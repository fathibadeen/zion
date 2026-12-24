/**
 * Invitations API — قبول/رفض دعوة الفريق برابط يحمل توكن الدعوة.
 *  GET    ?token=  : معلومات الدعوة (اسم الشركة، البريد المدعو، الدور، الصلاحية)
 *  POST   {token}  : قبول الدعوة (يتطلب تسجيل الدخول بنفس البريد المدعو)
 *  DELETE ?token=  : رفض الدعوة (يتطلب تسجيل الدخول بنفس البريد المدعو)
 */
import { withApi, requireUser, ApiError } from '../engine/api-helpers.js';
import supabase from './db-client.js';

async function findInvite(token) {
  const clean = String(token || '').trim();
  if (!clean || clean.length < 20) throw new ApiError(400, 'رابط الدعوة غير صالح');
  const { data: row, error } = await supabase
    .from('organization_members')
    .select('*')
    .eq('invite_token', clean)
    .maybeSingle();
  if (error) throw new ApiError(500, 'تعذر قراءة الدعوة: ' + error.message);
  if (!row) throw new ApiError(404, 'الدعوة غير موجودة أو استُخدمت مسبقاً');
  const expired = row.invite_expires_at && new Date(row.invite_expires_at).getTime() < Date.now();
  return { row, expired };
}

export default withApi(async (req, res) => {
  const token = req.query.token || (req.body && req.body.token);

  if (req.method === 'GET') {
    const { row, expired } = await findInvite(token);
    const { data: org } = await supabase.from('organizations').select('name').eq('id', row.organization_id).maybeSingle();
    const valid = row.status === 'invited' && !expired;
    return res.status(200).json({
      valid,
      status: expired ? 'expired' : row.status,
      organization_name: org ? org.name : 'الشركة',
      email: row.invited_email || null,
      role: row.role || 'member',
      expires_at: row.invite_expires_at || null,
    });
  }

  const authUser = await requireUser(req);
  const { row, expired } = await findInvite(token);
  if (row.status !== 'invited') throw new ApiError(409, 'هذه الدعوة لم تعد صالحة');
  if (expired) throw new ApiError(410, 'انتهت صلاحية الدعوة — اطلب دعوة جديدة من مسؤول الشركة');
  const userEmail = String(authUser.email || '').trim().toLowerCase();
  const invitedEmail = String(row.invited_email || '').trim().toLowerCase();
  if (!userEmail || userEmail !== invitedEmail) {
    throw new ApiError(403, `هذه الدعوة موجهة إلى ${invitedEmail || 'بريد آخر'} — سجّل الدخول بنفس البريد لقبولها`);
  }

  if (req.method === 'POST') {
    const { data: userRow } = await supabase
      .from('users')
      .select('id')
      .eq('auth_user_id', authUser.id)
      .maybeSingle();
    const { data: updated, error } = await supabase
      .from('organization_members')
      .update({
        auth_user_id: authUser.id,
        user_id: userRow ? userRow.id : row.user_id || null,
        email: userEmail,
        status: 'active',
        accepted_at: new Date().toISOString(),
        invite_token: null,
        invite_expires_at: null,
      })
      .eq('id', row.id)
      .select()
      .single();
    if (error || !updated) throw new ApiError(500, 'تعذر قبول الدعوة: ' + (error ? error.message : 'رد غير متوقع'));
    await supabase.from('audit_logs').insert({
      organization_id: row.organization_id,
      actor_id: authUser.id,
      actor_email: userEmail,
      action: 'member.invite_accepted',
      entity_type: 'organization_member',
      entity_id: row.id,
      detail: { role: row.role },
    }).then(() => {}, () => {});
    return res.status(200).json({ ok: true, organization_id: row.organization_id, role: row.role });
  }

  if (req.method === 'DELETE') {
    const { error } = await supabase
      .from('organization_members')
      .update({ status: 'revoked', invite_token: null, invite_expires_at: null })
      .eq('id', row.id);
    if (error) throw new ApiError(500, 'تعذر رفض الدعوة');
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
