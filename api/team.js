import { randomBytes } from 'node:crypto';
import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';
import supabase from './db-client.js';
import { sendEmail, buildInviteEmail, isEmailConfigured } from '../engine/email.js';

const INVITE_TTL_DAYS = 7;

function frontendOrigin(req) {
  const configured = process.env.SAWTI_FRONTEND_ORIGIN;
  if (configured) return configured.replace(/\/$/, '');
  const origin = req.headers.origin;
  if (origin && /^https?:\/\//.test(origin)) return origin.replace(/\/$/, '');
  // لا خادم محلي في الإنتاج: استخدم مضيف الطلب نفسه (Worker/Reverse proxy).
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (host) {
    const proto = String(req.headers['x-forwarded-proto'] || 'https').split(',')[0].trim() || 'https';
    return `${proto}://${host}`;
  }
  return '';
}

function inviteUrlFor(req, token) {
  const base = frontendOrigin(req);
  return `${base}/invite?token=${encodeURIComponent(token)}`;
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  const membership = await requireMembership(authUser, organizationId);
  const canManage = membership.role === 'owner' || membership.role === 'admin';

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
      members: (members || []).map((m) => {
        const pending = m.status === 'invited';
        const expired = pending && m.invite_expires_at && new Date(m.invite_expires_at).getTime() < Date.now();
        return {
          ...m,
          full_name: m.user_id && userMap[m.user_id] ? userMap[m.user_id].full_name : (m.invited_email || 'عضو مدعو'),
          email: m.invited_email || (m.user_id && userMap[m.user_id] ? userMap[m.user_id].email : null),
          invite_expired: Boolean(expired),
          // رابط الدعوة يُكشف للمالك/المسؤول فقط (لإعادة النسخ إن لم يُرسل البريد)
          invite_url: canManage && pending && m.invite_token && !expired ? inviteUrlFor(req, m.invite_token) : null,
        };
      }),
      audit_logs: logs || [],
      my_role: membership.role,
      email_configured: isEmailConfigured(),
    });
  }

  if (!canManage) {
    throw new ApiError(403, 'إدارة الفريق تتطلب صلاحية مالك أو مسؤول');
  }

  if (req.method === 'POST') {
    const { email, role } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanEmail)) throw new ApiError(400, 'بريد إلكتروني غير صحيح');
    const cleanRole = ['admin', 'member'].includes(role) ? role : 'member';
    const { data: existing } = await supabase
      .from('organization_members')
      .select('id, status')
      .eq('organization_id', organizationId)
      .eq('invited_email', cleanEmail)
      .maybeSingle();
    if (existing) throw new ApiError(409, 'هذا البريد مدعو بالفعل');

    const token = randomBytes(24).toString('base64url');
    const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await supabase
      .from('organization_members')
      .insert({
        organization_id: organizationId,
        invited_email: cleanEmail,
        role: cleanRole,
        status: 'invited',
        invited: true,
        invited_by: authUser.email || authUser.id,
        invite_token: token,
        invite_expires_at: expiresAt,
      })
      .select()
      .single();
    if (error) throw new ApiError(500, 'تعذر إنشاء الدعوة: ' + error.message);

    const inviteUrl = inviteUrlFor(req, token);
    const { data: org } = await supabase.from('organizations').select('name').eq('id', organizationId).maybeSingle();
    const mail = buildInviteEmail({
      organizationName: org ? org.name : 'الشركة',
      inviterName: authUser.email || 'أحد المسؤولين',
      role: cleanRole,
      inviteUrl,
      expiresAt,
    });
    const delivery = await sendEmail({ to: cleanEmail, ...mail });
    await audit(organizationId, authUser, 'member.invited', 'organization_member', data.id, {
      email: cleanEmail, role: cleanRole, email_sent: delivery.sent,
    });
    return res.status(201).json({
      ...data,
      invite_url: inviteUrl,
      email_sent: delivery.sent,
      email_reason: delivery.sent ? null : (delivery.reason || 'not_configured'),
      email_error: delivery.sent ? null : (delivery.error || null),
    });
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
