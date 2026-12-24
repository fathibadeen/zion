/**
 * تشغيل مسارات العمل الحيّ — ينفّذ المسار النشط المطابق للقناة داخل جلسة المكالمة
 * أو محادثة واتساب، ويحفظ كل تشغيل في `workflow_runs` (migration 0018).
 *
 * - لا شبكة ولا كود مستخدم: الخطوات تُنفَّذ بمحرك workflows.js الحتمي.
 * - collect يوقف التشغيل بحالة waiting، ثم يُستأنف من كلام المتصل/الرسالة التالية
 *   بنفس المتغير (variables + resume_step محفوظان في صف التشغيل).
 * - action: منفّذات آمنة مدمجة (notify / send_notification / create_notification)
 *   وخطوة transfer تُنفَّذ عبر handlers.transfer. أي إجراء آخر يفشل التشغيل
 *   ويعود الحوار تلقائياً إلى الوكيل العادي (لا رد صامت ولا خطأ للمستخدم).
 * - عند غياب أعمدة 0018 يعمل التشغيل ويعود الحفظ جزئياً بلا تعطيل المحادثة.
 */
import supabase from '../api/db-client.js';
import { runWorkflow, interpolate } from './workflows.js';
import { resolveToolCall, executeInternalTool } from './extensions/registry.js';
import { assertSafeUrl, safeFetch } from './integrations/ssrf.js';

/** خطوة إيقاف بعد collect بلا خطوة تالية — تعني «اكتمل التشغيل». */
export const END_SENTINEL = '__end__';

/** مشغّل سير العمل المناسب لمصدر المكالمة. */
export function triggerForCallSource(source) {
  return source === 'website_widget' ? 'widget' : 'inbound_call';
}

/** نص الرد من أثر الخطوات المنفَّذة في هذه الدورة (say + سؤال collect + رسالة end). */
export function buildLiveReply(trace = [], result = null) {
  const parts = [];
  for (const step of Array.isArray(trace) ? trace : []) {
    if (!step || typeof step !== 'object') continue;
    const text = step.type === 'say' ? step.message
      : step.type === 'collect' ? step.prompt
      : step.type === 'end' ? step.message
      : null;
    if (text && String(text).trim()) parts.push(String(text).trim());
  }
  if (!parts.length && result && result.output && result.output.message) {
    parts.push(String(result.output.message).trim());
  }
  if (!parts.length && result && result.status === 'transferred' && result.reason) {
    parts.push(String(result.reason).trim());
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

/** قناة الأداة من مشغّل المسار. */
function channelForTrigger(trigger) {
  if (trigger === 'whatsapp_message') return 'whatsapp';
  if (trigger === 'widget') return 'widget';
  return 'phone';
}

/**
 * تنفيذ أداة إضافة فعلية (حجز/تذكرة/شكوى/عميل محتمل/تقييم/فاتورة) عبر سجل الإضافات.
 * يتحقق أولاً أن الإضافة مفعّلة للشركة وأن الأداة مصرّح بها، ثم ينفّذ الحفظ الفعلي.
 * أي فشل يرمي خطأ فيُسجَّل التشغيل failed ويعود الحوار للوكيل.
 */
async function runExtensionAction({ extCode, toolName, toolInput, organizationId, agentId, channel }) {
  const { data: cfg, error: cfgError } = await supabase
    .from('extension_settings')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('extension_code', extCode)
    .maybeSingle();
  if (cfgError) throw new Error('تعذر قراءة إعداد الإضافة: ' + cfgError.message);
  if (!cfg || cfg.status === 'disabled') throw new Error(`الإضافة «${extCode}» غير مفعّلة لهذه الشركة`);
  const resolved = resolveToolCall({
    config: { ...cfg, extension_code: extCode },
    agentId,
    channel,
    toolName,
    toolInput,
    confirmed: true,
  });
  if (!resolved.ok) throw new Error(resolved.message || 'تعذر التحقق من الأداة');
  const result = await executeInternalTool({
    extCode,
    toolName,
    toolInput,
    ctx: { organization_id: organizationId, agent_id: agentId, channel, confirmed: true },
    supabase,
  });
  if (!result || result.ok === false) {
    throw new Error((result && (result.message || result.honest_reply)) || 'فشل تنفيذ الإجراء');
  }
  return result;
}

/**
 * منفّذات الإجراءات المتاحة للمسارات الحيّة:
 *  - إشعارات داخلية (notify / send_notification / create_notification)
 *  - أدوات إضافات فعلية: book_appointment / create_booking، create_ticket، file_complaint،
 *    capture_lead، collect_feedback، create_invoice
 *  - طلب HTTP آمن (http_request / webhook) عبر حارس SSRF
 *  - transfer (تحويل لموظف)
 */
export function buildLiveHandlers({ organizationId, agentId = null, callId = null, conversationId = null, trigger = 'inbound_call' } = {}) {
  const handlers = {};
  const channel = channelForTrigger(trigger);
  const notify = async (params = {}, { variables = {} } = {}) => {
    const title = interpolate(params.title || 'إشعار من سير العمل', variables).trim().slice(0, 200) || 'إشعار من سير العمل';
    const body = interpolate(params.body || params.message || '', variables).trim().slice(0, 1000);
    const { data, error } = await supabase
      .from('notifications')
      .insert({
        organization_id: organizationId,
        audience_role: params.audience_role || 'admin',
        kind: params.kind || 'workflow',
        title,
        body: body || null,
        created_by: 'workflow',
      })
      .select('id')
      .single();
    if (error) throw new Error('تعذر حفظ الإشعار: ' + error.message);
    return { ok: true, notification_id: data ? data.id : null };
  };
  handlers.notify = notify;
  handlers.send_notification = notify;
  handlers.create_notification = notify;

  const interpolateParams = (params = {}, variables = {}) => {
    const out = {};
    for (const [key, value] of Object.entries(params || {})) {
      out[key] = typeof value === 'string' ? interpolate(value, variables).trim() : value;
    }
    return out;
  };

  const extensionHandler = (extCode, toolName, mapInput) => async (params = {}, { variables = {} } = {}) => {
    const p = interpolateParams(params, variables);
    const toolInput = mapInput ? mapInput(p) : p;
    const result = await runExtensionAction({ extCode, toolName, toolInput, organizationId, agentId, channel });
    return {
      ok: true,
      ref: result.ref || null,
      message: result.message || result.honest_reply || null,
      result,
    };
  };

  handlers.book_appointment = extensionHandler('booking', 'book_appointment', (p) => ({
    date: p.date || p.day || 'غداً',
    time: p.time || '10:00',
    customer_name: p.customer_name || p.name || 'عميل',
    customer_phone: p.customer_phone || p.phone || '0500000000',
    ...(p.branch ? { branch: p.branch } : {}),
    ...(p.doctor ? { doctor: p.doctor } : {}),
    ...(p.service ? { service: p.service } : {}),
    ...(p.idempotency_key ? { idempotency_key: p.idempotency_key } : {}),
  }));
  handlers.create_booking = handlers.book_appointment;
  handlers.create_ticket = extensionHandler('tickets', 'create_ticket', (p) => ({
    subject: p.subject || 'طلب من سير العمل',
    type: p.type || 'general',
    priority: p.priority || 'normal',
    ...(p.description ? { description: p.description } : {}),
    ...(p.customer_phone ? { customer_phone: p.customer_phone } : {}),
  }));
  handlers.file_complaint = extensionHandler('complaints', 'file_complaint', (p) => ({
    category: p.category || 'عام',
    priority: p.priority || 'normal',
    description: p.description || p.message || 'شكوى من سير العمل',
    customer_phone: p.customer_phone || p.phone || '',
  }));
  handlers.capture_lead = extensionHandler('leads', 'capture_lead', (p) => ({
    name: p.name || p.customer_name || 'عميل محتمل',
    phone: p.phone || p.customer_phone || '',
    interest: p.interest || p.service || '',
    source: p.source || channel,
  }));
  handlers.collect_feedback = extensionHandler('feedback', 'collect_feedback', (p) => ({
    rating: Number(p.rating) || 5,
    note: p.note || p.comment || '',
  }));
  handlers.create_invoice = extensionHandler('payments', 'create_invoice', (p) => ({
    customer_name: p.customer_name || p.name || 'عميل',
    amount: p.amount,
    ...(p.description ? { description: p.description } : {}),
    ...(p.buyer_vat ? { buyer_vat: p.buyer_vat } : {}),
  }));

  const httpRequest = async (params = {}, { variables = {} } = {}) => {
    const p = interpolateParams(params, variables);
    const url = String(p.url || '').trim();
    if (!url) throw new Error('رابط الطلب (url) مطلوب');
    const guard = await assertSafeUrl(url);
    if (!guard.ok) throw new Error('رابط غير آمن: ' + guard.reason);
    const method = String(p.method || 'POST').toUpperCase();
    if (!['GET', 'POST', 'PUT', 'PATCH'].includes(method)) throw new Error('طريقة HTTP غير مدعومة');
    const headers = { ...(p.headers && typeof p.headers === 'object' ? p.headers : {}) };
    let body;
    if (method !== 'GET' && p.body !== undefined) {
      headers['Content-Type'] = headers['Content-Type'] || 'application/json';
      body = typeof p.body === 'string' ? p.body : JSON.stringify(p.body);
    }
    const res = await safeFetch(url, { method, headers, body }, { timeoutMs: 10000 });
    const text = await res.text().catch(() => '');
    if (!res.ok) throw new Error(`طلب HTTP فشل (${res.status}): ${text.slice(0, 120)}`);
    return { ok: true, status: res.status, body: text.slice(0, 500) };
  };
  handlers.http_request = httpRequest;
  handlers.webhook = httpRequest;

  handlers.transfer = async ({ reason } = {}) => ({
    ok: true,
    transferred: true,
    reason: reason || null,
    call_id: callId,
    conversation_id: conversationId,
  });
  return handlers;
}

function isMissingColumn(error) {
  const text = `${error?.code || ''} ${error?.message || ''}`;
  return /42703|PGRST204/i.test(text) || /column .* does not exist|could not find .* column/i.test(text);
}

async function loadWaitingRun({ organizationId, callId, conversationId }) {
  try {
    if (!callId && !conversationId) return null;
    let query = supabase
      .from('workflow_runs')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('status', 'waiting');
    query = callId ? query.eq('call_id', callId) : query.eq('conversation_id', conversationId);
    const { data, error } = await query.order('started_at', { ascending: false }).limit(1);
    if (error) return null;
    return Array.isArray(data) && data.length ? data[0] : null;
  } catch {
    return null;
  }
}

async function findWorkflow({ organizationId, agentId, trigger }) {
  try {
    let query = supabase
      .from('workflows')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('status', 'active')
      .eq('trigger', trigger);
    query = agentId ? query.or(`agent_id.is.null,agent_id.eq.${agentId}`) : query.is('agent_id', null);
    const { data, error } = await query.order('created_at', { ascending: true }).limit(10);
    if (error || !Array.isArray(data) || !data.length) return null;
    // الأولوية لمسار مخصص للوكيل على المسار العام للشركة
    const preferred = agentId ? data.filter((row) => row.agent_id === agentId) : [];
    return preferred[0] || data[0];
  } catch {
    return null;
  }
}

async function createRun({ organizationId, workflow, agentId, trigger, variables, callId, conversationId, startedAt }) {
  const base = {
    organization_id: organizationId,
    workflow_id: workflow.id,
    agent_id: agentId || workflow.agent_id || null,
    status: 'waiting',
    trigger,
    is_test: false,
    input: { ...variables },
    steps: [],
    waiting_for: null,
    started_at: new Date(startedAt).toISOString(),
  };
  const full = {
    ...base,
    variables,
    call_id: callId || null,
    conversation_id: conversationId || null,
    resume_step: null,
    updated_at: new Date(startedAt).toISOString(),
  };
  try {
    const { data, error } = await supabase.from('workflow_runs').insert(full).select('id').single();
    if (!error && data) return data.id;
    if (error && isMissingColumn(error)) {
      const { data: fallback } = await supabase.from('workflow_runs').insert(base).select('id').single();
      return fallback ? fallback.id : null;
    }
  } catch (e) {
    console.warn('[workflow-runtime] run not persisted:', e.message);
  }
  return null;
}

async function updateRun(runId, patch) {
  if (!runId) return;
  try {
    const { error } = await supabase
      .from('workflow_runs')
      .update({ ...patch, updated_at: new Date().toISOString() })
      .eq('id', runId);
    if (error && isMissingColumn(error)) {
      const { variables, resume_step, updated_at, call_id, conversation_id, ...minimal } = patch;
      await supabase.from('workflow_runs').update(minimal).eq('id', runId);
    }
  } catch (e) {
    console.warn('[workflow-runtime] run update failed:', e.message);
  }
}

/**
 * دورة تشغيل حيّ واحدة لمكالمة أو محادثة.
 * @returns {Promise<{handled: boolean, reply?: string, status?: string, waiting_for?: string,
 *   transferred?: boolean, reason?: string, workflow_id?: string, run_id?: string|null, error?: string}>}
 *   handled=true يعني: استخدم `reply` كرد جاهز بدل الوكيل (LLM).
 */
export async function runLiveWorkflowTurn({
  organizationId,
  agentId = null,
  trigger,
  text = '',
  input = {},
  context = {},
  callId = null,
  conversationId = null,
  handlers = null,
} = {}) {
  if (!organizationId || !trigger) return { handled: false };
  try {
    const startedAt = Date.now();
    const waitingRun = await loadWaitingRun({ organizationId, callId, conversationId });
    let workflow = null;
    let runId = null;
    let variables = { ...(input && typeof input === 'object' ? input : {}) };
    let traceSoFar = [];
    let startAt = null;
    let resumed = false;

    if (waitingRun && waitingRun.waiting_for) {
      const { data: wfRow } = await supabase
        .from('workflows')
        .select('*')
        .eq('id', waitingRun.workflow_id)
        .eq('organization_id', organizationId)
        .eq('status', 'active')
        .maybeSingle();
      if (wfRow) {
        workflow = wfRow;
        runId = waitingRun.id;
        resumed = true;
        const savedVars = waitingRun.variables && typeof waitingRun.variables === 'object' ? waitingRun.variables : {};
        const inputVars = waitingRun.input && typeof waitingRun.input === 'object' ? waitingRun.input : {};
        variables = { ...inputVars, ...savedVars, ...(input || {}) };
        const value = String(text || '').trim();
        if (value) variables[waitingRun.waiting_for] = value;
        startAt = waitingRun.resume_step || END_SENTINEL;
        traceSoFar = Array.isArray(waitingRun.steps) ? waitingRun.steps : [];
      } else {
        // المسار لم يعد نشطاً — أغلق التشغيل المعلّق وتابع بمسار نشط آخر إن وُجد
        await updateRun(waitingRun.id, { status: 'failed', error: 'سير العمل لم يعد نشطاً', finished_at: new Date().toISOString() });
      }
    }

    if (!workflow) workflow = await findWorkflow({ organizationId, agentId, trigger });
    if (!workflow) return { handled: false };

    if (!resumed) {
      const value = String(text || '').trim();
      if (value) {
        variables.message = variables.message ?? value;
        variables.text = variables.text ?? value;
      }
      runId = await createRun({ organizationId, workflow, agentId, trigger, variables, callId, conversationId, startedAt });
    }

    const liveHandlers = { ...(handlers || buildLiveHandlers({ organizationId, agentId, callId, conversationId, trigger })) };
    const result = await runWorkflow(workflow, {
      input: variables,
      context: {
        ...(context || {}),
        organization_id: organizationId,
        agent_id: agentId || workflow.agent_id || null,
        call_id: callId,
        conversation_id: conversationId,
        channel_trigger: trigger,
      },
      handlers: liveHandlers,
      startAt,
    });

    const newTrace = Array.isArray(result.steps) ? result.steps : [];
    const fullTrace = [...traceSoFar, ...newTrace];
    const durationMs = Date.now() - startedAt;
    const reply = result.status === 'failed' ? '' : buildLiveReply(newTrace, result);
    const common = {
      workflow_id: workflow.id,
      workflow_name: workflow.name || null,
      run_id: runId,
      status: result.status,
      resumed,
      steps: newTrace,
      variables: result.variables || variables,
    };

    if (result.status === 'waiting') {
      const waitingFor = result.waiting_for || null;
      const resumeStep = result.next_step || END_SENTINEL;
      if (waitingFor && (common.variables[waitingFor] === undefined || common.variables[waitingFor] === null)) {
        common.variables[waitingFor] = '';
      }
      await updateRun(runId, {
        status: 'waiting',
        waiting_for: waitingFor,
        resume_step: resumeStep,
        steps: fullTrace,
        variables: common.variables,
        input: { ...common.variables },
        error: null,
        duration_ms: durationMs,
        finished_at: null,
      });
      return { ...common, handled: Boolean(reply), reply, waiting_for: waitingFor };
    }

    const finishedAt = new Date().toISOString();

    if (result.status === 'failed') {
      await updateRun(runId, {
        status: 'failed',
        error: result.error || 'فشل تنفيذ سير العمل',
        steps: fullTrace,
        variables: common.variables,
        input: { ...common.variables },
        waiting_for: null,
        resume_step: null,
        duration_ms: durationMs,
        finished_at: finishedAt,
      });
      return { ...common, handled: false, reply: '', error: result.error || null };
    }

    if (result.status === 'transferred') {
      const reason = result.reason || 'تحويل لموظف بشري';
      await updateRun(runId, {
        status: 'transferred',
        output: { outcome: 'transferred', reason },
        steps: fullTrace,
        variables: common.variables,
        input: { ...common.variables },
        waiting_for: null,
        resume_step: null,
        error: null,
        duration_ms: durationMs,
        finished_at: finishedAt,
      });
      return { ...common, handled: Boolean(reply), reply, transferred: true, reason };
    }

    await updateRun(runId, {
      status: 'completed',
      output: result.output || null,
      steps: fullTrace,
      variables: common.variables,
      input: { ...common.variables },
      waiting_for: null,
      resume_step: null,
      error: null,
      duration_ms: durationMs,
      finished_at: finishedAt,
    });
    return { ...common, handled: Boolean(reply), reply, transferred: false, output: result.output || null };
  } catch (err) {
    console.error('[workflow-runtime] live turn failed:', (err && err.message) || err);
    return { handled: false, error: (err && err.message) || String(err) };
  }
}

export default {
  runLiveWorkflowTurn, buildLiveReply, buildLiveHandlers, triggerForCallSource, END_SENTINEL,
};
