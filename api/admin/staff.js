import supabase from '../db-client.js';
import { withAdmin, adminAudit, AdminApiError, STAFF_ROLES } from '../../engine/admin-auth.js';

const WRITE_ROLES = ['super_admin'];

export default withAdmin(WRITE_ROLES, async (req, res, { staff: me, mfaSetupPending }) => {
  // هوية الموظف الحالي — متاح لأي موظف مسجّل (يستخدمه الـ Shell)
  if (req.method === 'GET' && req.query.me === '1') {
    const { data: { user } } = await supabase.auth.getUser((req.headers.authorization || '').replace('Bearer ', ''));
    return res.status(200).json({
      staff: {
        id: me.id, full_name: me.full_name, email: me.email, role: me.role,
        mfa_enabled: me.mfa_enabled, mfa_required: me.mfa_required,
        mfa_setup_pending: Boolean(mfaSetupPending),
        last_login_at: me.last_login_at,
      },
      auth_user: { id: user.id, email: user.email },
    });
  }

  if (req.method === 'GET') {
    const page = Math.max(1, parseInt(req.query.page || '1', 10));
    const limit = Math.min(50, Math.max(5, parseInt(req.query.limit || '20', 10)));
    const { data, count, error } = await supabase
      .from('platform_staff')
      .select('*', { count: 'exact' })
      .order('created_at', { ascending: true })
      .range((page - 1) * limit, page * limit - 1);
    if (error) throw new AdminApiError(500, error.message);
    return res.status(200).json({ staff: data || [], total: count || 0, page, limit, roles: STAFF_ROLES });
  }

  if (req.method === 'POST') {
    const { email, full_name, role } = req.body || {};
    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AdminApiError(400, 'بريد إلكتروني غير صحيح');
    if (!STAFF_ROLES.includes(role)) throw new AdminApiError(400, 'دور غير صحيح');
    if (!full_name || String(full_name).trim().length < 2) throw new AdminApiError(400, 'الاسم مطلوب');
    const { data: existing } = await supabase.from('platform_staff').select('id').eq('email', email).maybeSingle();
    if (existing) throw new AdminApiError(409, 'هذا البريد مسجّل كموظف بالفعل');

    // يُنشأ حساب Auth ثم يُربط — كلمة مرور مؤقتة تُعاد مرة واحدة
    const tempPassword = `Sawti-${Math.random().toString(36).slice(2, 8)}#${Date.now() % 100}`;
    const { data: created, error: createError } = await supabase.auth.admin.createUser({
      email: email.trim(),
      password: tempPassword,
      email_confirm: true,
      user_metadata: { full_name: String(full_name).trim(), platform_staff: true },
    });
    if (createError) throw new AdminApiError(500, 'تعذر إنشاء حساب الموظف: ' + createError.message);
    const { data: row, error: insertError } = await supabase
      .from('platform_staff')
      .insert({ auth_user_id: created.user.id, email: email.trim(), full_name: String(full_name).trim(), role, status: 'active', mfa_required: role === 'super_admin' })
      .select()
      .single();
    if (insertError) throw new AdminApiError(500, insertError.message);
    await adminAudit(me, 'staff.created', 'platform_staff', row.id, { email, role });
    return res.status(201).json({ staff: row, temp_password: tempPassword, note: 'احفظ كلمة المرور المؤقتة الآن — لن تظهر مرة أخرى' });
  }

  const id = req.query.id || (req.body && req.body.id);
  if (!id) throw new AdminApiError(400, 'معرّف الموظف مطلوب');

  if (req.method === 'PUT') {
    const body = req.body || {};
    const patch = {};
    if (body.role && STAFF_ROLES.includes(body.role)) patch.role = body.role;
    if (body.status && ['active', 'disabled'].includes(body.status)) patch.status = body.status;
    if (body.mfa_enabled != null) patch.mfa_enabled = Boolean(body.mfa_enabled);
    if (body.full_name) patch.full_name = String(body.full_name).trim();
    const { data, error } = await supabase.from('platform_staff').update(patch).eq('id', id).select().single();
    if (error || !data) throw new AdminApiError(500, 'تعذر تحديث الموظف');
    await adminAudit(me, 'staff.updated', 'platform_staff', id, patch);
    return res.status(200).json(data);
  }

  if (req.method === 'DELETE') {
    const { data: target } = await supabase.from('platform_staff').select('role').eq('id', id).maybeSingle();
    if (!target) throw new AdminApiError(404, 'الموظف غير موجود');
    if (target.role === 'super_admin') throw new AdminApiError(400, 'لا يمكن حذف Super Admin — عدّل الدور أولاً');
    const { data: full } = await supabase.from('platform_staff').select('auth_user_id').eq('id', id).maybeSingle();
    if (full && full.auth_user_id) await supabase.auth.admin.deleteUser(full.auth_user_id);
    await supabase.from('platform_staff').delete().eq('id', id);
    await adminAudit(me, 'staff.deleted', 'platform_staff', id, null);
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
