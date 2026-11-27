import supabase from '../db-client.js';
import { withAdmin, adminAudit, AdminApiError } from '../../engine/admin-auth.js';

const WRITE_ROLES = ['super_admin', 'admin', 'support_agent'];

export default withAdmin(WRITE_ROLES, async (req, res, { staff }) => {
  const q = req.query || {};

  if (req.method === 'GET') {
    const page = Math.max(1, parseInt(q.page || '1', 10));
    const limit = Math.min(50, Math.max(5, parseInt(q.limit || '20', 10)));
    let query = supabase.from('users').select('*', { count: 'exact' });
    if (q.search) query = query.or(`email.ilike.%${q.search}%,full_name.ilike.%${q.search}%`);
    const { data, count, error } = await query.order('created_at', { ascending: false }).range((page - 1) * limit, page * limit - 1);
    if (error) throw new AdminApiError(500, error.message);

    const authIds = (data || []).map((u) => u.auth_user_id);
    const { data: authUsers } = authIds.length
      ? await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 })
      : { data: { users: [] } };
    const authMap = {};
    for (const au of authUsers?.users || []) authMap[au.id] = au;

    const members = await supabase.from('organization_members').select('auth_user_id, invited_email, organization_id, role, status').limit(2000);
    const orgs = await supabase.from('organizations').select('id, name, status').limit(1000);
    const orgMap = {};
    for (const o of orgs.data || []) orgMap[o.id] = o;

    return res.status(200).json({
      users: (data || []).map((u) => {
        const member = (members.data || []).find((m) => m.auth_user_id === u.auth_user_id);
        const auth = authMap[u.auth_user_id];
        return {
          ...u,
          organization: member && member.organization_id ? { id: member.organization_id, name: orgMap[member.organization_id]?.name || '—', status: orgMap[member.organization_id]?.status } : null,
          org_role: member?.role || null,
          auth_banned: auth ? Boolean(auth.banned_until) : false,
          last_sign_in_at: auth?.last_sign_in_at || null,
        };
      }),
      total: count || 0,
      page,
      limit,
    });
  }

  const { id, action } = req.body || {};
  if (!id) throw new AdminApiError(400, 'معرّف المستخدم مطلوب');
  const { data: user } = await supabase.from('users').select('id, auth_user_id, email, full_name').eq('id', id).maybeSingle();
  if (!user || !user.auth_user_id) throw new AdminApiError(404, 'المستخدم غير موجود');

  if (action === 'set_status') {
    const { data: authUser } = await supabase.auth.admin.getUserById(user.auth_user_id);
    const banned = body.status === 'disabled';
    const { error } = await supabase.auth.admin.updateUserById(user.auth_user_id, { ban_duration: banned ? '876000h' : 'none' });
    if (error) throw new AdminApiError(500, 'تعذر تغيير حالة الحساب: ' + error.message);
    await adminAudit(staff, 'user.status_changed', 'user', id, { status: body.status, email: user.email });
    return res.status(200).json({ ok: true, status: body.status });
  }

  if (action === 'reset_password') {
    const tempPassword = `Sawti-${Math.random().toString(36).slice(2, 8)}#${Date.now() % 100}`;
    const { error } = await supabase.auth.admin.updateUserById(user.auth_user_id, { password: tempPassword });
    if (error) throw new AdminApiError(500, 'تعذر إعادة تعيين كلمة المرور: ' + error.message);
    await adminAudit(staff, 'user.password_reset', 'user', id, { email: user.email });
    return res.status(200).json({ ok: true, temp_password: tempPassword, note: 'أظهر كلمة المرور المؤقتة مرة واحدة فقط — لن تظهر مجدداً' });
  }

  throw new AdminApiError(400, 'إجراء غير معروف');
});
