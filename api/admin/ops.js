/**
 * Admin Ops API — رؤية المرحلة الثانية (AI والتنفيذ) في لوحة المدير:
 * الخطط عبر كل الشركات + قرارات الموافقة + سجل التنفيذ الفعلي + التشخيص.
 * لا يُزوَّق شيء: السجل يعرض النتائج الفعلية بما فيها الرفض والمهل والتكرار.
 */
import supabase from '../db-client.js';
import { applyCors } from '../../engine/cors.js';
import { enforceRateLimit } from '../../engine/api-rate-limit.js';
import { authServiceUnavailable } from '../../engine/api-helpers.js';

async function requireStaff(req) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return { authorized: false, status: 401, error: 'يجب تسجيل الدخول' };
  const { data: { user }, error } = await supabase.auth.getUser(token).catch((e) => ({ data: { user: null }, error: e }));
  if (error && authServiceUnavailable(error)) return { authorized: false, status: 503, error: 'تعذّر التحقق من الجلسة حالياً. أعد المحاولة بعد قليل.' };
  if (error || !user) return { authorized: false, status: 401, error: 'جلسة غير صالحة' };
  const { data: staff } = await supabase
    .from('platform_staff').select('role').eq('email', user.email).maybeSingle();
  if (!staff || !['super_admin', 'admin', 'support_agent', 'technical_operator'].includes(staff.role)) {
    return { authorized: false, status: 403, error: 'صلاحية لوحة الإدارة مطلوبة' };
  }
  return { authorized: true, user, role: staff.role };
}

export default async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  enforceRateLimit(req, { scope: 'admin-ops', limit: 120, windowMs: 60_000 });

  try {
    const auth = await requireStaff(req);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });
    if (req.method !== 'GET') return res.status(405).json({ error: 'استخدم GET للقراءة' });

    const limit = Math.min(Number(req.query.limit) || 30, 100);

    // الخطط عبر كل الشركات
    const { data: plans, error: plansErr } = await supabase
      .from('operation_plans')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (plansErr) throw plansErr;

    const orgIds = [...new Set((plans || []).map((p) => p.organization_id))];
    const orgNames = {};
    if (orgIds.length) {
      const { data: orgs } = await supabase.from('organizations').select('id, name').in('id', orgIds);
      for (const o of orgs || []) orgNames[o.id] = o.name;
    }

    // سجل التنفيذ الفعلي
    const { data: executions } = await supabase
      .from('operation_executions')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(200);

    // قرارات الموافقة البشرية — من اتخذها ومتى
    const { data: approvals } = await supabase
      .from('operation_approvals')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);

    const byStatus = (executions || []).reduce((acc, e) => { acc[e.status] = (acc[e.status] || 0) + 1; return acc; }, {});
    const durations = (executions || []).map((e) => Number(e.duration_ms || 0)).filter((n) => n > 0);

    return res.status(200).json({
      plans: (plans || []).map((p) => ({
        id: p.id,
        organization_name: orgNames[p.organization_id] || '—',
        instruction: p.instruction,
        status: p.status,
        created_by: p.created_by,
        created_at: p.created_at,
        steps_count: (p.plan && p.plan.steps ? p.plan.steps.length : 0),
        needs_approval: (p.plan && p.plan.steps ? p.plan.steps.filter((s) => s.requires_approval).length : 0),
        summary: (p.plan && p.plan.summary) || null,
      })),
      executions: executions || [],
      approvals: approvals || [],
      diagnostics: {
        plans_total: (plans || []).length,
        plans_by_status: (plans || []).reduce((acc, p) => { acc[p.status] = (acc[p.status] || 0) + 1; return acc; }, {}),
        attempts: (executions || []).length,
        by_status: byStatus,
        executed: byStatus.executed || 0,
        deduped: byStatus.deduplicated || 0,
        timeouts: byStatus.timeout || 0,
        failed: byStatus.failed || 0,
        rejected: byStatus.rejected || 0,
        awaiting_approval: byStatus.awaiting_approval || 0,
        human_gates: ((byStatus.awaiting_approval || 0) + (byStatus.rejected || 0) + (approvals || []).length),
        avg_duration_ms: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0,
        max_duration_ms: durations.length ? Math.max(...durations) : 0,
        note: 'السجل يكتب نتيجة كل محاولة فعلياً — بما فيها الرفض والمهل والتكرار الممنوع. الربط الخارجي بلا بيانات اعتماد يظهر awaiting_credentials ولا يُنفّذ.',
      },
    });
  } catch (err) {
    console.error('admin ops API error:', err);
    res.status(500).json({ error: err.message });
  }
}
