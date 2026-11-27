/**
 * Developer Access — صلاحيات بوابة المطورين منفصلة عن ملكية الشركة.
 * الـ Backend هو مصدر الحقيقة: لا يفتح البوابة إلا من يملك developer_access.
 */
import supabase from './db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';

const GRANTER_ROLES = ['owner'];

async function getDeveloperAccess(authUser, organizationId) {
  const { data } = await supabase
    .from('developer_access')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('auth_user_id', authUser.id)
    .maybeSingle();
  return data || null;
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);

  /* هوية المطور (لا تحتاج developer_access — تحدد الوصول) */
  if (req.method === 'GET' && req.query.me === '1') {
    const membership = await requireMembership(authUser, organizationId);
    const access = await getDeveloperAccess(authUser, organizationId);
    const isOwner = GRANTER_ROLES.includes(membership.role);
    return res.status(200).json({
      email: authUser.email,
      name: authUser.user_metadata?.full_name || authUser.email,
      business_role: membership.role,
      is_owner: isOwner,
      developer_access: access
        ? {
            can_view_docs: access.can_view_docs !== false,
            can_manage_keys: Boolean(access.can_manage_keys) || isOwner,
            can_manage_webhooks: Boolean(access.can_manage_webhooks) || isOwner,
            can_use_explorer: access.can_use_explorer !== false,
            environment: access.environment || 'production',
          }
        : isOwner
          ? { can_view_docs: true, can_manage_keys: true, can_manage_webhooks: true, can_use_explorer: true, environment: 'production' }
          : null,
    });
  }

  const membership = await requireMembership(authUser, organizationId);
  if (!GRANTER_ROLES.includes(membership.role)) {
    throw new ApiError(403, 'منح صلاحيات البوابة متاح لمالك الشركة فقط');
  }

  /* قائمة المستفيدين */
  if (req.method === 'GET') {
    const { data, error } = await supabase
      .from('developer_access')
      .select('*')
      .eq('organization_id', organizationId)
      .order('created_at');
    if (error) throw new ApiError(500, error.message);
    return res.status(200).json({ access: data || [] });
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    const action = body.action;

    if (action === 'grant') {
      const email = String(body.email || '').trim().toLowerCase();
      if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ApiError(400, 'بريد إلكتروني غير صحيح');
      // يجب أن يكون عضواً في الشركة
      const { data: member } = await supabase
        .from('organization_members')
        .select('id, user_id, auth_user_id')
        .eq('organization_id', organizationId)
        .or(`auth_user_id.eq.${authUser.id},invited_email.eq.${email}`)
        .limit(5);
      const { data: members } = await supabase
        .from('organization_members')
        .select('id, auth_user_id, invited_email, user_id')
        .eq('organization_id', organizationId);
      const target = (members || []).find((m) => m.auth_user_id === authUser.id ? false : (m.invited_email === email));
      // نمنح بالبريد — ربط auth_user_id عند أول دخول للبوابة
      const { data: existing } = await supabase
        .from('developer_access')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('email', email)
        .maybeSingle();
      if (existing) throw new ApiError(409, 'هذا البريد ممنوح له الوصول مسبقاً');
      // جلب auth_user_id من جدول users إن وُجد عضو بهذا البريد
      let authUserId = target?.auth_user_id || null;
      if (!authUserId) {
        const { data: memberRow } = await supabase
          .from('organization_members')
          .select('auth_user_id, invited_email, user_id')
          .eq('organization_id', organizationId)
          .eq('invited_email', email)
          .maybeSingle();
        if (memberRow?.auth_user_id) authUserId = memberRow.auth_user_id;
      }
      if (!authUserId) {
        const { data: userRow } = await supabase.from('users').select('id, auth_user_id, email').ilike('email', email).limit(1);
        if (userRow && userRow[0]) authUserId = userRow[0].auth_user_id;
      }
      if (!authUserId) throw new ApiError(400, 'هذا البريد ليس عضواً في شركتك — أضفه أولاً من صفحة الفريق');
      const { data: created, error: insertError } = await supabase
        .from('developer_access')
        .insert({
          organization_id: organizationId,
          auth_user_id: authUserId,
          email,
          granted_by: authUser.email,
          can_view_docs: body.can_view_docs !== false,
          can_manage_keys: Boolean(body.can_manage_keys),
          can_manage_webhooks: Boolean(body.can_manage_webhooks),
          can_use_explorer: body.can_use_explorer !== false,
          environment: body.environment === 'sandbox' ? 'sandbox' : 'production',
        })
        .select()
        .single();
      if (insertError) throw new ApiError(500, insertError.message);
      await audit(organizationId, authUser, 'developer_access.granted', 'developer_access', created.id, { email, scopes: body });
      return res.status(201).json(created);
    }

    if (action === 'revoke') {
      const id = body.id;
      if (!id) throw new ApiError(400, 'المعرّف مطلوب');
      const { data: existing } = await supabase.from('developer_access').select('id, email').eq('id', id).eq('organization_id', organizationId).maybeSingle();
      if (!existing) throw new ApiError(404, 'الصلاحية غير موجودة');
      await supabase.from('developer_access').delete().eq('id', id);
      await audit(organizationId, authUser, 'developer_access.revoked', 'developer_access', id, { email: existing.email });
      return res.status(200).json({ ok: true });
    }

    if (action === 'update') {
      const id = body.id;
      if (!id) throw new ApiError(400, 'المعرّف مطلوب');
      const patch = {};
      if (body.can_manage_keys != null) patch.can_manage_keys = Boolean(body.can_manage_keys);
      if (body.can_manage_webhooks != null) patch.can_manage_webhooks = Boolean(body.can_manage_webhooks);
      if (body.can_view_docs != null) patch.can_view_docs = Boolean(body.can_view_docs);
      if (body.can_use_explorer != null) patch.can_use_explorer = Boolean(body.can_use_explorer);
      if (body.environment) patch.environment = body.environment === 'sandbox' ? 'sandbox' : 'production';
      const { data, error } = await supabase.from('developer_access').update(patch).eq('id', id).eq('organization_id', organizationId).select().single();
      if (error) throw new ApiError(500, error.message);
      await audit(organizationId, authUser, 'developer_access.updated', 'developer_access', id, patch);
      return res.status(200).json(data);
    }
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
