/**
 * Executions API — سجل التنفيذ والتشخيص الفعلي لكل خطوة.
 * GET /api/ops/executions : السجل الكامل (نجاح/رفض/مهلة/مكرر/فشل) بمدد التنفيذ.
 * GET ?plan_id=… : سجل خطة بعينها.
 */
import { withApi, requireUser, requireMembership, getOrgId } from '../../engine/api-helpers.js';

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);
  const supabase = (await import('../../api/db-client.js')).default;

  if (req.method !== 'GET') return res.status(405).json({ error: 'استخدم GET لقراءة السجل' });

  let query = supabase
    .from('operation_executions')
    .select('*')
    .eq('organization_id', organizationId)
    .order('created_at', { ascending: false })
    .limit(200);
  if (req.query.plan_id) query = query.eq('plan_id', req.query.plan_id);
  const { data: executions, error } = await query;
  if (error) return res.status(500).json({ error: 'تعذر تحميل السجل: ' + error.message });

  // تشخيص تجميعي — يعكس الحقيقة لا التمني
  const byStatus = (executions || []).reduce((acc, e) => { acc[e.status] = (acc[e.status] || 0) + 1; return acc; }, {});
  const durations = (executions || []).filter((e) => e.duration_ms != null).map((e) => Number(e.duration_ms));
  const diagnostics = {
    total: (executions || []).length,
    by_status: byStatus,
    avg_duration_ms: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0,
    max_duration_ms: durations.length ? Math.max(...durations) : 0,
    deduped: byStatus.deduplicated || 0,
    timeouts: byStatus.timeout || 0,
    human_gates: (byStatus.awaiting_approval || 0) + (byStatus.rejected || 0),
    note: 'السجل يكتب نتيجة كل محاولة فعلياً — بما فيها الرفض والمهل والتكرار الممنوع',
  };

  return res.status(200).json({ executions: executions || [], diagnostics });
});
