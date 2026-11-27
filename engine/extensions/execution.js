/**
 * Execution Engine — تنفيذ خطط العمليات بأمان عبر الاتصالات المعتمدة.
 * مستقل تماماً عن محرك الصوت.
 *
 * ضمانات التنفيذ (كلها قابلة للتحقق في السجل):
 *  1) بوابات أمان: إضافة مفعّلة + قناة مصرّح بها + صلاحية ممنوحة + موافقة بشرية للعمليات الحساسة.
 *  2) موافقة بشرية: لا تنفيذ لخطوة تتطلب موافقة قبل تسجيل قرار الموافقة الفعلي.
 *  3) منع التكرار (Idempotency): مفتاح بصري لكل (خطة+خطوة) — التنفيذ المكتمل يُرجع نتيجته نفسها ولا يُعاد.
 *  4) المهل (Timeout): خطوة تتجاوز مهلتها تُسجل timeout ولا يُدّعى نجاحها.
 *  5) صدق السجل: السجل يكتب نتيجة التنفيذ الفعلية (نجاح/فشل/رفض/مهلة/مكرر) — لا تزيين.
 *  6) Sandbox: الربط الخارجي لا يُنفّذ بلا بيانات اعتماد — يظهر awaiting_credentials بصدق.
 */
import { createHash } from 'node:crypto';
import { getExtension, resolveToolCall, executeInternalTool } from './registry.js';
import { RISK } from './planning.js';

export const EXECUTION_DEFAULTS = {
  stepTimeoutMs: 20000,
  maxAttempts: 1,
};

/** مفتاح منع التكرار: (شركة + خطة + خطوة + مدخلات) → أي إعادة لنفس المفتاح لا تنفّذ مرتين */
export function idempotencyKey({ organizationId, planId, stepIndex, extensionCode, toolName, inputs }) {
  const canonical = JSON.stringify({
    o: organizationId, p: planId, s: stepIndex, e: extensionCode, t: toolName,
    i: Object.fromEntries(Object.entries(inputs || {}).sort(([a], [b]) => a.localeCompare(b))),
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** تنفيذ مهلة آمنة — لا نجاح بعد انقضائها */
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const e = new Error(`${label} تجاوزت المهلة ${ms}ms`);
      e.name = 'TimeoutError';
      reject(e);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** هل توجد موافقة بشرية مقبولة لهذه الخطوة؟ (قرار فعلي — لا افتراض) */
async function hasApproval(supabase, { organizationId, planId, stepIndex }) {
  const { data } = await supabase
    .from('operation_approvals')
    .select('id, decision, decided_by, created_at')
    .eq('organization_id', organizationId)
    .eq('plan_id', planId)
    .eq('step_index', stepIndex)
    .eq('decision', 'approved')
    .order('created_at', { ascending: false })
    .limit(1);
  return (data || [])[0] || null;
}

/**
 * تنفيذ خطوة واحدة — المرجع الوحيد للتنفيذ.
 * يُرجع نتيجة فعلية ويكتب سجل operation_executions بنفس النتيجة.
 */
export async function executeStep({ supabase, plan, step, organizationId, userId, userEmail, channel, timeoutMs = EXECUTION_DEFAULTS.stepTimeoutMs, dryRun = false, executor }) {
  const startedAt = Date.now();
  const ext = getExtension(step.extension_code);

  const base = {
    organization_id: organizationId,
    plan_id: plan.id || null,
    step_index: step.index,
    extension_code: step.extension_code,
    tool_name: step.tool_name,
    input: step.inputs || {},
    channel: channel || plan.channel || 'widget',
    attempted_by: userEmail || userId || null,
  };

  const log = async (status, extra = {}) => {
    const row = {
      ...base,
      status,
      duration_ms: Date.now() - startedAt,
      idempotency_key: extra.idempotency_key || null,
      output: extra.output || null,
      error: extra.error || null,
      approval_id: extra.approval_id || null,
      dedup_of: extra.dedup_of || null,
    };
    const { data, error } = await supabase.from('operation_executions').insert(row).select().single();
    if (error) console.error('[exec:log]', error.message);
    return data;
  };

  // 1) الإضافة موجودة في السجل؟
  if (!ext) return { ok: false, status: 'rejected', message: 'إضافة غير معروفة — لا تنفيذ', record: await log('rejected', { error: 'unknown extension' }) };

  // 1.5) الحقول الناقصة — قبل أي بوابة حتى تكون رسالة الموظف دقيقة
  if ((step.missing_fields || []).length) {
    return { ok: false, status: 'missing_fields', message: `حقول ناقصة: ${step.missing_fields.join('، ')}`, record: await log('missing_fields', { error: `missing: ${step.missing_fields.join(',')}` }) };
  }

  // 2) بوابات الصلاحيات عبر السجل (إضافة مفعّلة + قناة + صلاحية + تأكيد)
  const { data: cfg } = await supabase
    .from('extension_settings')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('extension_code', step.extension_code)
    .maybeSingle();
  if (!cfg || cfg.status !== 'enabled') {
    return { ok: false, status: 'rejected', message: `إضافة ${ext.name} غير مفعّلة لهذه الشركة — لا تنفيذ`, record: await log('rejected', { error: 'extension_disabled' }) };
  }

  const resolution = resolveToolCall({
    config: { ...cfg, extension_code: step.extension_code },
    agentId: cfg.agent_id || null,
    channel: channel || plan.channel || 'widget',
    toolName: step.tool_name,
    toolInput: step.inputs || {},
    confirmed: true, // التأكيد مضمّن عبر موافقة بشرية أو كون العملية غير حساسة
  });
  if (!resolution.ok) {
    return { ok: false, status: 'rejected', message: resolution.message, code: resolution.code, record: await log('rejected', { error: `${resolution.code}: ${resolution.message}` }) };
  }

  // 3) منع التكرار: إن نُفذت الخطوة نفسها مكتملة → أرجع نتيجتها نفسها ولا تعيد
  const key = idempotencyKey({ organizationId, planId: plan.id || 'adhoc', stepIndex: step.index, extensionCode: step.extension_code, toolName: step.tool_name, inputs: step.inputs });
  const { data: previous } = await supabase
    .from('operation_executions')
    .select('id, status, output')
    .eq('organization_id', organizationId)
    .eq('idempotency_key', key)
    .in('status', ['executed'])
    .order('created_at', { ascending: false })
    .limit(1);
  if (previous && previous.length) {
    return {
      ok: true, status: 'deduplicated',
      message: 'العملية نُفذت مسبقاً بنفس المدخلات — أُعيدت نتيجتها الفعلية ولم تُكرر',
      output: previous[0].output,
      idempotency_key: key,
      record: await log('deduplicated', { idempotency_key: key, output: previous[0].output, dedup_of: previous[0].id }),
    };
  }

  // 4) موافقة بشرية إلزامية للعمليات التي تتطلبها
  let approvalId = null;
  if (step.requires_approval || (ext.requires_external && !dryRun)) {
    const approval = await hasApproval(supabase, { organizationId, planId: plan.id, stepIndex: step.index });
    if (!approval) {
      return {
        ok: false, status: 'awaiting_approval', requires_approval: true,
        message: `العملية «${step.title}» تتطلب موافقة بشرية قبل التنفيذ — لم تُنفذ`,
        idempotency_key: key,
        record: await log('awaiting_approval', { idempotency_key: key, error: 'human approval required' }),
      };
    }
    approvalId = approval.id;
  }

  // 5) Sandbox الصادق: ربط خارجي بلا بيانات اعتماد → لا تنفيذ
  if (ext.requires_external) {
    const cfgApi = cfg.config || {};
    const hasCreds = Boolean(cfgApi.api_base_url && cfgApi.api_key);
    if (!hasCreds) {
      return {
        ok: false, status: 'awaiting_credentials', requires_approval: true,
        message: `العملية «${step.title}» تتطلب ربطاً خارجياً (${ext.external_provider || 'مزود خارجي'}) — بيانات الاعتماد غير مضبوطة، لم تُنفذ`,
        idempotency_key: key,
        record: await log('awaiting_credentials', { idempotency_key: key, error: 'external credentials not configured', approval_id: approvalId }),
      };
    }
  }

  if (dryRun) {
    return {
      ok: true, status: 'dry_run',
      message: `تمرير آمن: «${step.title}» ستنفّذ بعد ${step.requires_approval ? 'الموافقة و' : ''}التنفيذ الفعلي`,
      idempotency_key: key,
      record: await log('dry_run', { idempotency_key: key, approval_id: approvalId }),
    };
  }

  // 6) التنفيذ الفعلي داخل مهلة — مهلة/فشل يُسجلان بصدق
  try {
    const result = await withTimeout(
      (executor || executeInternalTool)({
        extCode: step.extension_code,
        toolName: step.tool_name,
        toolInput: step.inputs || {},
        // confirmed: بوابات الموافقة/التأكيد عبرها محرَّقة (resolveToolCall + موافقة بشرية عند الحاجة)
        ctx: { organization_id: organizationId, agent_id: cfg.agent_id || null, channel: channel || plan.channel || 'widget', confirmed: true },
        supabase,
        log: async () => { /* السجل يُكتب في executeInternalTool أو المنفّذ المحقون */ },
      }),
      timeoutMs,
      `الخطوة ${step.index + 1}`,
    );
    const okNow = Boolean(result && result.ok);
    const record = await log(okNow ? 'executed' : 'failed', {
      idempotency_key: key, output: result || null, error: okNow ? null : (result?.message || 'unknown failure'), approval_id: approvalId,
    });
    return {
      ...(result || {}),           // ref, invoice_number, total_amount… في المستوى الأعلى
      ok: okNow,
      status: okNow ? 'executed' : 'failed',
      message: result?.message || '',
      output: result,
      idempotency_key: key,
      approval_id: approvalId,
      record,
    };
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError';
    const record = await log(timedOut ? 'timeout' : 'failed', {
      idempotency_key: key, error: err?.message, approval_id: approvalId,
    });
    return {
      ok: false, status: timedOut ? 'timeout' : 'failed',
      message: timedOut ? `أُلغيت الخطوة بعد ${timeoutMs}ms — لم يُدّعَ نجاحها` : `فشل التنفيذ: ${err?.message}`,
      idempotency_key: key,
      record,
    };
  }
}

/**
 * تنفيذ خطة كاملة — يُنفذ ما يُمكن تنفيذه بأمان، ويتوقف عند ما يحتاج موافقة، ولا يتوقف عن البقية.
 */
export async function runPlan({ supabase, plan, organizationId, userId, userEmail, channel, timeoutMs, dryRun = false }) {
  const results = [];
  for (const step of plan.steps || []) {
    const r = await executeStep({ supabase, plan, step, organizationId, userId, userEmail, channel, timeoutMs, dryRun });
    results.push({ step_index: step.index, title: step.title, risk: step.risk, ...r, record_id: r.record?.id || null });
  }
  const summary = {
    total: results.length,
    executed: results.filter((r) => r.status === 'executed').length,
    deduplicated: results.filter((r) => r.status === 'deduplicated').length,
    awaiting_approval: results.filter((r) => r.status === 'awaiting_approval').length,
    awaiting_credentials: results.filter((r) => r.status === 'awaiting_credentials').length,
    rejected: results.filter((r) => r.status === 'rejected').length,
    failed: results.filter((r) => r.status === 'failed').length,
    timeout: results.filter((r) => r.status === 'timeout').length,
    missing_fields: results.filter((r) => r.status === 'missing_fields').length,
  };
  return { results, summary };
}

export default { executeStep, runPlan, idempotencyKey, EXECUTION_DEFAULTS };
