import supabase from '../db-client.js';
import { withAdmin, adminAudit, AdminApiError } from '../../engine/admin-auth.js';

const WRITE_ROLES = ['super_admin', 'admin', 'support_agent'];
const SENSITIVE_ROLES = ['super_admin', 'admin'];

export default withAdmin(WRITE_ROLES, async (req, res, { staff }) => {
  const q = req.query || {};

  // تفاصيل شركة واحدة
  if (req.method === 'GET' && q.id) {
    const { data: org } = await supabase.from('organizations').select('*').eq('id', q.id).maybeSingle();
    if (!org) throw new AdminApiError(404, 'الشركة غير موجودة');
    const [members, agents, numbers, subs, invoices, usage, callsAgg, plans] = await Promise.all([
      supabase.from('organization_members').select('*').eq('organization_id', org.id),
      supabase.from('agents').select('id, name, status, voice_id, dialect, created_at').eq('organization_id', org.id),
      supabase.from('phone_numbers').select('*').eq('organization_id', org.id),
      supabase.from('subscriptions').select('*').eq('organization_id', org.id).maybeSingle(),
      supabase.from('invoices').select('*').eq('organization_id', org.id).order('issued_at', { ascending: false }).limit(24),
      supabase.from('usage_records').select('usage_type, quantity, estimated_cost').eq('organization_id', org.id).limit(1000),
      supabase.from('calls').select('id, status, outcome, duration_seconds').eq('organization_id', org.id).limit(2000),
      supabase.from('plans').select('*'),
    ]);
    const userIds = (members.data || []).map((m) => m.user_id).filter(Boolean);
    const { data: users } = userIds.length ? await supabase.from('users').select('id, full_name, email, auth_user_id').in('id', userIds) : { data: [] };
    const userMap = {};
    for (const u of users || []) userMap[u.id] = u;
    const callRows = callsAgg.data || [];
    return res.status(200).json({
      organization: org,
      members: (members.data || []).map((m) => ({ ...m, user: m.user_id ? userMap[m.user_id] : null })),
      agents: agents.data || [],
      phone_numbers: numbers.data || [],
      subscription: subs.data || null,
      plan: (subs.data && plans.data ? plans.data.find((p) => p.id === subs.data.plan_id) : null) || null,
      plans: plans.data || [],
      invoices: invoices.data || [],
      usage: {
        total_cost: Number((usage.data || []).reduce((s, u) => s + (u.estimated_cost || 0), 0).toFixed(2)),
        by_type: (usage.data || []).reduce((acc, u) => { acc[u.usage_type] = (acc[u.usage_type] || 0) + u.quantity; return acc; }, {}),
      },
      calls_summary: {
        total: callRows.length,
        completed: callRows.filter((c) => c.status === 'completed').length,
        transferred: callRows.filter((c) => c.outcome === 'transferred').length,
        failed: callRows.filter((c) => c.status === 'failed').length,
        avg_duration: callRows.length ? Math.round(callRows.reduce((s, c) => s + c.duration_seconds, 0) / callRows.length) : 0,
      },
    });
  }

  if (req.method === 'GET') {
    const page = Math.max(1, parseInt(q.page || '1', 10));
    const limit = Math.min(50, Math.max(5, parseInt(q.limit || '20', 10)));
    let query = supabase.from('organizations').select('*', { count: 'exact' });
    if (q.search) query = query.or(`name.ilike.%${q.search}%,slug.ilike.%${q.search}%`);
    if (q.status) query = query.eq('status', q.status);
    if (q.plan) query = query.eq('plan', q.plan);
    const { data, count, error } = await query.order('created_at', { ascending: false }).range((page - 1) * limit, page * limit - 1);
    if (error) throw new AdminApiError(500, error.message);

    const orgIds = (data || []).map((o) => o.id);
    const [subs, agents, members, calls, usage] = orgIds.length ? await Promise.all([
      supabase.from('subscriptions').select('organization_id, plan_id, status, current_period_end').in('organization_id', orgIds),
      supabase.from('agents').select('id, organization_id, status').in('organization_id', orgIds),
      supabase.from('organization_members').select('organization_id, invited_email, status').in('organization_id', orgIds),
      supabase.from('calls').select('organization_id, status').in('organization_id', orgIds).limit(3000),
      supabase.from('usage_records').select('organization_id, estimated_cost').in('organization_id', orgIds).limit(3000),
    ]) : [{ data: [] }, { data: [] }, { data: [] }, { data: [] }, { data: [] }];

    return res.status(200).json({
      organizations: (data || []).map((org) => ({
        ...org,
        agents_count: (agents.data || []).filter((a) => a.organization_id === org.id).length,
        calls_count: (calls.data || []).filter((c) => c.organization_id === org.id).length,
        usage_cost: Number(((usage.data || []).filter((u) => u.organization_id === org.id).reduce((s, u) => s + (u.estimated_cost || 0), 0)).toFixed(2)),
        subscription: (subs.data || []).find((s) => s.organization_id === org.id) || null,
        contact_email: (members.data || []).find((m) => m.organization_id === org.id && m.invited_email)?.invited_email || null,
      })),
      total: count || 0,
      page,
      limit,
    });
  }

  // ---- عمليات الإدارة ----
  const body = req.body || {};
  const { id, action } = body;
  if (!id) throw new AdminApiError(400, 'معرّف الشركة مطلوب');
  const { data: org } = await supabase.from('organizations').select('id, name, status').eq('id', id).maybeSingle();
  if (!org) throw new AdminApiError(404, 'الشركة غير موجودة');

  if (action === 'set_status') {
    if (!SENSITIVE_ROLES.includes(staff.role)) throw new AdminApiError(403, 'تغيير حالة الشركة يتطلب Super Admin أو Admin');
    const status = ['active', 'suspended'].includes(body.status) ? body.status : 'active';
    await supabase.from('organizations').update({ status }).eq('id', id);
    await adminAudit(staff, 'organization.status_changed', 'organization', id, { from: org.status, to: status });
    return res.status(200).json({ ok: true, status });
  }

  if (action === 'change_plan' || action === 'extend_subscription' || action === 'grant_trial' || action === 'set_limits') {
    if (!['super_admin', 'finance_manager', 'admin'].includes(staff.role)) throw new AdminApiError(403, 'عمليات الاشتراك تتطلب صلاحية مالية أو إدارية عليا');
    const { data: sub } = await supabase.from('subscriptions').select('*').eq('organization_id', id).maybeSingle();
    const today = new Date();
    const addDays = (d) => { const x = new Date(today); x.setDate(x.getDate() + d); return x.toISOString(); };

    if (action === 'change_plan') {
      const { data: plan } = await supabase.from('plans').select('id').eq('id', body.plan_id).maybeSingle();
      if (!plan) throw new AdminApiError(400, 'الباقة غير موجودة');
      if (sub) {
        await supabase.from('subscriptions').update({ plan_id: body.plan_id, status: 'active', billing_cycle: body.billing_cycle || sub.billing_cycle, current_period_end: addDays(body.days || 30) }).eq('id', sub.id);
      } else {
        await supabase.from('subscriptions').insert({ organization_id: id, plan_id: body.plan_id, status: 'active', billing_cycle: body.billing_cycle || 'monthly', current_period_end: addDays(body.days || 30), started_at: today.toISOString() });
      }
      await adminAudit(staff, 'subscription.plan_changed', 'organization', id, { plan_id: body.plan_id });
      return res.status(200).json({ ok: true });
    }

    if (action === 'extend_subscription') {
      const days = Math.min(365, Math.max(1, Number(body.days) || 30));
      if (sub) {
        const base = sub.current_period_end ? new Date(sub.current_period_end) : today;
        const next = new Date(base); next.setDate(next.getDate() + days);
        await supabase.from('subscriptions').update({ current_period_end: next.toISOString(), status: 'active' }).eq('id', sub.id);
      }
      await adminAudit(staff, 'subscription.extended', 'organization', id, { days });
      return res.status(200).json({ ok: true });
    }

    if (action === 'grant_trial') {
      const days = Math.min(90, Math.max(3, Number(body.days) || 14));
      if (sub) {
        await supabase.from('subscriptions').update({ status: 'trial', trial_ends_at: addDays(days), current_period_end: addDays(days) }).eq('id', sub.id);
      } else {
        await supabase.from('subscriptions').insert({ organization_id: id, plan_id: body.plan_id || null, status: 'trial', trial_ends_at: addDays(days), current_period_end: addDays(days), started_at: today.toISOString() });
      }
      await adminAudit(staff, 'subscription.trial_granted', 'organization', id, { days });
      return res.status(200).json({ ok: true });
    }

    if (action === 'set_limits') {
      const overrides = {
        max_agents: body.max_agents != null ? Number(body.max_agents) : undefined,
        included_minutes: body.included_minutes != null ? Number(body.included_minutes) : undefined,
        extra_note: body.note || undefined,
      };
      if (sub) await supabase.from('subscriptions').update({ usage_limit_overrides: overrides }).eq('id', sub.id);
      await adminAudit(staff, 'subscription.limits_updated', 'organization', id, overrides);
      return res.status(200).json({ ok: true });
    }
  }

  // الدخول المؤقت لمساحة الشركة (بصلاحية إدارية مؤقتة ومسجّلة)
  if (action === 'impersonate') {
    if (!['super_admin', 'admin'].includes(staff.role)) throw new AdminApiError(403, 'الدخول المؤقت يتطلب Super Admin أو Admin');
    const { data: existing } = await supabase
      .from('organization_members')
      .select('id')
      .eq('organization_id', id)
      .eq('auth_user_id', staff.auth_user_id)
      .maybeSingle();
    const expires = new Date(); expires.setHours(expires.getHours() + 1);
    if (!existing) {
      await supabase.from('organization_members').insert({
        organization_id: id,
        auth_user_id: staff.auth_user_id,
        invited_email: staff.email,
        role: 'admin',
        status: 'active',
      });
    }
    await adminAudit(staff, 'organization.impersonated', 'organization', id, { granted_role: 'admin', expires_at: expires.toISOString(), note: 'صلاحية إدارية مؤقتة لمدة ساعة — مراجعة إلزامية' });
    return res.status(200).json({ ok: true, organization_id: id, granted_role: 'admin', expires_at: expires.toISOString() });
  }

  throw new AdminApiError(400, 'إجراء غير معروف');
});
