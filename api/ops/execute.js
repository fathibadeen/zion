/**
 * Execute + Approve API — التنفيذ الفعلي والموافقة البشرية.
 * POST /api/ops/execute  { plan_id, dry_run? } : تنفيذ ما يُمكن تنفيذه بأمان (الخطوات الجاهزة).
 * POST /api/ops/approve { plan_id, step_index, decision, note } : قرار الموافقة البشرية —
 *        الموافقة المقبولة تُفعّل تنفيذ الخطوة فوراً (تنفيذ واحد، لا تكرار).
 */
import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../../engine/api-helpers.js';
import { executeStep, runPlan } from '../../engine/extensions/execution.js';

const loadPlan = async (supabase, organizationId, planId) => {
  const { data: plan, error } = await supabase
    .from('operation_plans')
    .select('*')
    .eq('id', planId)
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (error) throw new ApiError(500, 'تعذر تحميل الخطة: ' + error.message);
  if (!plan) throw new ApiError(404, 'الخطة غير موجودة في هذه الشركة');
  return plan;
};

const decidePlanStatus = (summary) => {
  if (summary.failed || summary.timeout) return 'partially_executed';
  if (summary.awaiting_approval) return 'awaiting_approval';
  if (summary.awaiting_credentials) return 'awaiting_credentials';
  if (summary.executed || summary.deduplicated) return 'executed';
  if (summary.missing_fields) return 'missing_fields';
  return 'ready';
};

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);
  const supabase = (await import('../../api/db-client.js')).default;

  /* ------------------------------ موافقة بشرية ------------------------------ */
  if (req.url && req.url.includes('/approve')) {
    if (req.method !== 'POST') return res.status(405).json({ error: 'استخدم POST للموافقة' });
    const { plan_id, step_index, decision, note } = req.body || {};
    if (!plan_id || step_index == null) throw new ApiError(400, 'معرّف الخطة ورقم الخطوة مطلوبان');
    if (!['approved', 'rejected'].includes(String(decision || ''))) throw new ApiError(400, 'القرار يجب أن يكون approved أو rejected');

    const plan = await loadPlan(supabase, organizationId, plan_id);
    const step = ((plan.plan && plan.plan.steps) || []).find((s) => s.index === Number(step_index));
    if (!step) throw new ApiError(404, 'الخطوة غير موجودة في الخطة');

    // قرار الموافقة يُسجل فعلياً باسم الموظف — لا موافقة افتراضية
    const { data: approval, error } = await supabase
      .from('operation_approvals')
      .insert({
        organization_id: organizationId,
        plan_id: plan_id,
        step_index: Number(step_index),
        decision: String(decision),
        note: String(note || '').slice(0, 300) || null,
        decided_by: authUser.email || authUser.id,
      })
      .select()
      .single();
    if (error) throw new ApiError(500, 'تعذر تسجيل القرار: ' + error.message);

    if (decision === 'rejected') {
      await supabase.from('operation_executions').insert({
        organization_id: organizationId, plan_id, step_index: Number(step_index),
        extension_code: step.extension_code, tool_name: step.tool_name,
        input: step.inputs || {}, channel: plan.channel || 'widget',
        status: 'rejected', output: null, error: note || 'رفض الموظف التنفيذ',
        approval_id: approval.id, duration_ms: 0, idempotency_key: null,
      });
      await supabase.from('operation_plans').update({ status: 'rejected', updated_at: new Date().toISOString() }).eq('id', plan_id);
      return res.status(200).json({
        ok: true, decision: 'rejected', approval_id: approval.id,
        message: `رُفض تنفيذ «${step.title}» — لم تُنفذ أي عملية`,
      });
    }

    // موافقة مقبولة → تنفيذ الخطوة فوراً (تنفيذ واحد؛ Idempotency يمنع أي تكرار)
    const result = await executeStep({
      supabase, plan: { ...plan.plan, id: plan.id, channel: plan.channel || 'widget' },
      step, organizationId, userId: authUser.id, userEmail: authUser.email,
      channel: plan.channel || 'widget',
    });
    await supabase
      .from('operation_plans')
      .update({ status: result.ok ? 'executed' : result.status, updated_at: new Date().toISOString() })
      .eq('id', plan_id);

    return res.status(200).json({
      ok: result.ok, approval_id: approval.id, status: result.status,
      message: result.message, output: result.output || null,
      record_id: result.record?.id || null,
    });
  }

  /* -------------------------------- تنفيذ -------------------------------- */
  if (req.method !== 'POST') return res.status(405).json({ error: 'استخدم POST للتنفيذ' });
  const { plan_id, dry_run } = req.body || {};
  if (!plan_id) throw new ApiError(400, 'معرّف الخطة مطلوب');

  const plan = await loadPlan(supabase, organizationId, plan_id);
  if (['executed', 'rejected'].includes(plan.status)) {
    return res.status(200).json({ ok: false, code: 'plan_closed', message: `الخطة ${plan.status === 'executed' ? 'نُفذت بالكامل' : 'رُفضت'} — أنشئ خطة جديدة بدلاً من إعادة التنفيذ` });
  }

  const run = await runPlan({
    supabase, plan: { ...plan.plan, id: plan.id, channel: plan.channel || 'widget' },
    organizationId, userId: authUser.id, userEmail: authUser.email,
    channel: plan.channel || 'widget', dryRun: Boolean(dry_run),
  });

  const status = decidePlanStatus(run.summary);
  await supabase.from('operation_plans').update({ status, updated_at: new Date().toISOString() }).eq('id', plan_id);

  return res.status(200).json({
    ok: true, plan_id, status, summary: run.summary, results: run.results,
    message: `نُفذ ${run.summary.executed} — بانتظار موافقة ${run.summary.awaiting_approval} — مرفوضة ${run.summary.rejected} — فشلت ${run.summary.failed}`,
  });
});
