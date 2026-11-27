import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';
import supabase from './db-client.js';

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  const membership = await requireMembership(authUser, organizationId);

  if (req.method === 'GET') {
    const { data: members, error } = await supabase
      .from('organization_members')
      .select('*')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: true });
    if (error) throw new ApiError(500, error.message);

    const userIds = (members || []).map((m) => m.user_id).filter(Boolean);
    const { data: users } = userIds.length
      ? await supabase.from('users').select('id, full_name, email, avatar_url').in('id', userIds)
      : { data: [] };
    const userMap = {};
    for (const u of users || []) userMap[u.id] = u;

    const { data: logs } = await supabase
      .from('audit_logs')
      .select('*')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false })
      .limit(60);

    return res.status(200).json({
      members: (members || []).map((m) => ({
        ...m,
        full_name: m.user_id && userMap[m.user_id] ? userMap[m.user_id].full_name : (m.invited_email || 'عضو مدعو'),
        email: m.invited_email || (m.user_id && userMap[m.user_id] ? userMap[m.user_id].email : null),
      })),
      audit_logs: logs || [],
      my_role: membership.role,
    });
  }

  if (membership.role !== 'owner' && membership.role !== 'admin') {
    throw new ApiError(403, 'إدارة الفريق تتطلب صلاحية مالك أو مسؤول');
  }

  if (req.method === 'POST') {
    const { email, role } = req.body || {};
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ApiError(400, 'بريد إلكتروني غير صحيح');
    const cleanRole = ['admin', 'member'].includes(role) ? role : 'member';
    const { data: existing } = await supabase
      .from('organization_members')
      .select('id')
      .eq('organization_id', organizationId)
      .eq('invited_email', email)
      .maybeSingle();
    if (existing) throw new ApiError(409, 'هذا البريد مدعو بالفعل');
    const { data, error } = await supabase
      .from('organization_members')
      .insert({ organization_id: organizationId, invited_email: email, role: cleanRole, status: 'invited' })
      .select()
      .single();
    if (error) throw new ApiError(500, 'تعذر إرسال الدعوة: ' + error.message);
    await audit(organizationId, authUser, 'member.invited', 'organization_member', data.id, { email, role: cleanRole });
    return res.status(201).json(data);
  }

  const id = req.query.id || (req.body && req.body.id);
  if (!id) throw new ApiError(400, 'معرّف العضو مطلوب');

  if (req.method === 'PUT') {
    const { role, status } = req.body || {};
    const patch = {};
    if (role && ['owner', 'admin', 'member'].includes(role)) patch.role = role;
    if (status && ['active', 'invited', 'revoked'].includes(status)) patch.status = status;
    const { data, error } = await supabase
      .from('organization_members')
      .update(patch)
      .eq('id', id)
      .eq('organization_id', organizationId)
      .select()
      .single();
    if (error || !data) throw new ApiError(500, 'تعذر تحديث العضو');
    await audit(organizationId, authUser, 'member.updated', 'organization_member', id, patch);
    return res.status(200).json(data);
  }

  if (req.method === 'DELETE') {
    const { data: target } = await supabase.from('organization_members').select('role').eq('id', id).eq('organization_id', organizationId).maybeSingle();
    if (!target) throw new ApiError(404, 'العضو غير موجود');
    if (target.role === 'owner') throw new ApiError(400, 'لا يمكن إزالة مالك الشركة');
    const { error } = await supabase.from('organization_members').delete().eq('id', id).eq('organization_id', organizationId);
    if (error) throw new ApiError(500, 'تعذر إزالة العضو');
    await audit(organizationId, authUser, 'member.removed', 'organization_member', id, null);
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
