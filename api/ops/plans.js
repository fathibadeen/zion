/**
 * Plans API — المساعد اللوجستي: تعليمات الموظفين → خطط عمليات.
 * GET  : قائمة الخطط مع حالة الخطوات والموافقات والسجل.
 * POST : تعليم نصي → خطة (لا تُنفذ أي عملية هنا — التنفيذ عبر /api/ops/execute).
 */
import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../../engine/api-helpers.js';
import { planInstruction } from '../../engine/extensions/planning.js';

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);

  /* ------------------------------ قائمة الخطط ------------------------------ */
  if (req.method === 'GET') {
    const supabase = (await import('../../api/db-client.js')).default;
    const { data: plans, error } = await supabase
      .from('operation_plans')
      .select('*')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false })
      .limit(30);
    if (error) throw new ApiError(500, 'تعذر تحميل الخطط: ' + error.message);

    const { data: executions } = await supabase
      .from('operation_executions')
      .select('plan_id, step_index, status, created_at, error')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false })
      .limit(500);
    const { data: approvals } = await supabase
      .from('operation_approvals')
      .select('plan_id, step_index, decision, decided_by, created_at')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false })
      .limit(300);

    const enriched = (plans || []).map((p) => {
      const steps = (p.plan && p.plan.steps) || [];
      return {
        ...p,
        steps: steps.map((s) => ({
          ...s,
          latest_execution: (executions || []).find((e) => e.plan_id === p.id && e.step_index === s.index) || null,
          approval: (approvals || []).find((a) => a.plan_id === p.id && a.step_index === s.index && a.decision === 'approved') || null,
        })),
        summary: (p.plan && p.plan.summary) || null,
      };
    });

    return res.status(200).json({ plans: enriched });
  }

  /* --------------------- تعليم → خطة (بلا تنفيذ) --------------------- */
  if (req.method === 'POST') {
    const { instruction, channel } = req.body || {};
    if (!instruction || !String(instruction).trim()) throw new ApiError(400, 'اكتب التعليم أولاً');

    const planned = await planInstruction(String(instruction).trim(), { channel: channel || 'widget' });
    if (!planned.ok) {
      // حتى الفشل يُسجل — الموظف يرى لماذا لم تُبنى خطة
      const supabase = (await import('../../api/db-client.js')).default;
      await supabase.from('operation_plans').insert({
        organization_id: organizationId,
        instruction: String(instruction).slice(0, 500),
        plan: { steps: [], summary: { total: 0, error: planned.code }, entities: planned.entities || {}, planner: planned.planner || 'rule-based' },
        status: 'failed',
        created_by: authUser.email || authUser.id,
      });
      return res.status(200).json({ ok: false, code: planned.code, message: planned.message });
    }

    const supabase = (await import('../../api/db-client.js')).default;
    const status = planned.plan.summary.needs_approval
      ? 'awaiting_approval'
      : planned.plan.summary.missing_fields
        ? 'missing_fields'
        : 'ready';

    const { data: saved, error } = await supabase
      .from('operation_plans')
      .insert({
        organization_id: organizationId,
        instruction: String(instruction).slice(0, 500),
        plan: planned.plan,
        status,
        created_by: authUser.email || authUser.id,
      })
      .select()
      .single();
    if (error) throw new ApiError(500, 'تعذر حفظ الخطة: ' + error.message);

    return res.status(201).json({
      ok: true,
      plan_id: saved.id,
      status: saved.status,
      plan: planned.plan,
      message: planned.plan.summary.needs_approval
        ? `بُنيت خطة بـ${planned.plan.summary.total} خطوات — ${planned.plan.summary.needs_approval} منها تتطلب موافقتك قبل التنفيذ`
        : `بُنيت خطة بـ${planned.plan.summary.total} خطوات — جاهزة للتنفيذ`,
    });
  }

  return res.status(405).json({ error: 'Method not allowed' });
});
