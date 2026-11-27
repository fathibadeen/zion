import supabase from '../db-client.js';
import { withAdmin, adminAudit, AdminApiError } from '../../engine/admin-auth.js';

const WRITE_ROLES = ['super_admin', 'finance_manager'];

export default withAdmin(WRITE_ROLES, async (req, res, { staff }) => {
  const q = req.query || {};

  if (req.method === 'GET' && q.subscriptions === '1') {
    const page = Math.max(1, parseInt(q.page || '1', 10));
    let query = supabase.from('subscriptions').select('*', { count: 'exact' });
    if (q.status) query = query.eq('status', q.status);
    const { data, count } = await query.order('started_at', { ascending: false }).range((page - 1) * 20, page * 20);
    const orgIds = [...new Set((data || []).map((s) => s.organization_id))];
    const [orgs, plans] = await Promise.all([
      orgIds.length ? supabase.from('organizations').select('id, name, status').in('id', orgIds) : { data: [] },
      supabase.from('plans').select('*'),
    ]);
    const orgMap = {}; for (const o of orgs.data || []) orgMap[o.id] = o;
    const planMap = {}; for (const p of plans.data || []) planMap[p.id] = p;
    return res.status(200).json({
      subscriptions: (data || []).map((s) => ({
        ...s,
        organization: orgMap[s.organization_id] || null,
        plan: planMap[s.plan_id] || null,
      })),
      total: count || 0,
      page,
    });
  }

  if (req.method === 'GET') {
    const { data, error } = await supabase.from('plans').select('*').order('sort_order', { ascending: true });
    if (error) throw new AdminApiError(500, error.message);
    const { data: subsCount } = await supabase.from('subscriptions').select('plan_id, status');
    const counts = {};
    for (const s of subsCount || []) {
      if (!counts[s.plan_id]) counts[s.plan_id] = { active: 0, trial: 0, total: 0 };
      counts[s.plan_id].total += 1;
      if (s.status === 'active') counts[s.plan_id].active += 1;
      if (s.status === 'trial') counts[s.plan_id].trial += 1;
    }
    return res.status(200).json({ plans: (data || []).map((p) => ({ ...p, subscription_counts: counts[p.id] || { active: 0, trial: 0, total: 0 } })) });
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    if (!body.code || !body.name) throw new AdminApiError(400, 'رمز الباقة واسمها مطلوبان');
    const { data, error } = await supabase
      .from('plans')
      .insert({
        code: String(body.code).trim(),
        name: String(body.name).trim(),
        price_monthly: Number(body.price_monthly) || 0,
        price_yearly: Number(body.price_yearly) || 0,
        max_agents: Number(body.max_agents) || 1,
        included_minutes: Number(body.included_minutes) || 0,
        max_users: Number(body.max_users) || 1,
        knowledge_limit_mb: Number(body.knowledge_limit_mb) || 10,
        max_integrations: Number(body.max_integrations) || 0,
        features: body.features || [],
        is_active: body.is_active !== false,
        sort_order: Number(body.sort_order) || 99,
      })
      .select()
      .single();
    if (error) throw new AdminApiError(500, 'تعذر إنشاء الباقة: ' + error.message);
    await adminAudit(staff, 'plan.created', 'plan', data.id, { code: data.code, price: data.price_monthly });
    return res.status(201).json(data);
  }

  const id = q.id || (req.body && req.body.id);
  if (!id) throw new AdminApiError(400, 'معرّف الباقة مطلوب');

  if (req.method === 'PUT') {
    const body = req.body || {};
    const patch = {};
    for (const key of ['code', 'name']) if (body[key] != null) patch[key] = String(body[key]).trim();
    for (const key of ['price_monthly', 'price_yearly', 'max_agents', 'included_minutes', 'max_users', 'knowledge_limit_mb', 'max_integrations', 'sort_order']) {
      if (body[key] != null) patch[key] = Number(body[key]);
    }
    if (body.features != null) patch.features = body.features;
    if (body.is_active != null) patch.is_active = Boolean(body.is_active);
    const { data, error } = await supabase.from('plans').update(patch).eq('id', id).select().single();
    if (error || !data) throw new AdminApiError(500, 'تعذر تحديث الباقة');
    await adminAudit(staff, 'plan.updated', 'plan', id, patch);
    return res.status(200).json(data);
  }

  if (req.method === 'DELETE') {
    const { data: subs } = await supabase.from('subscriptions').select('id').eq('plan_id', id).limit(1);
    if (subs && subs.length) throw new AdminApiError(400, 'لا يمكن حذف باقة مرتبطة باشتراكات — عطّلها بدلاً من ذلك');
    await supabase.from('plans').delete().eq('id', id);
    await adminAudit(staff, 'plan.deleted', 'plan', id, null);
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
