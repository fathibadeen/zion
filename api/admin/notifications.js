import supabase from '../db-client.js';
import { withAdmin, adminAudit, AdminApiError } from '../../engine/admin-auth.js';

export default withAdmin(['super_admin', 'admin', 'support_agent', 'finance_manager', 'technical_operator'], async (req, res, { staff }) => {
  const q = req.query || {};

  if (req.method === 'GET') {
    const { data, error } = await supabase
      .from('notifications')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(80);
    if (error) throw new AdminApiError(500, error.message);
    return res.status(200).json({
      notifications: data || [],
      unread: (data || []).filter((n) => !n.is_read).length,
    });
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    if (!body.title || String(body.title).trim().length < 3) throw new AdminApiError(400, 'عنوان الإشعار مطلوب');
    const { data, error } = await supabase
      .from('notifications')
      .insert({
        title: String(body.title).trim(),
        body: body.body ? String(body.body) : null,
        kind: ['info', 'warning', 'critical'].includes(body.kind) ? body.kind : 'info',
        audience_role: body.audience_role || null,
        organization_id: body.organization_id || null,
        created_by: staff.email,
      })
      .select()
      .single();
    if (error) throw new AdminApiError(500, 'تعذر إنشاء الإشعار');
    await adminAudit(staff, 'notification.created', 'notification', data.id, { title: data.title, kind: data.kind });
    return res.status(201).json(data);
  }

  const id = q.id || (req.body && req.body.id);
  if (req.method === 'PUT') {
    if (req.body && req.body.mark_all) {
      await supabase.from('notifications').update({ is_read: true }).eq('is_read', false);
      return res.status(200).json({ ok: true });
    }
    if (!id) throw new AdminApiError(400, 'معرّف الإشعار مطلوب');
    await supabase.from('notifications').update({ is_read: true }).eq('id', id);
    return res.status(200).json({ ok: true });
  }

  if (req.method === 'DELETE' && id) {
    await supabase.from('notifications').delete().eq('id', id);
    await adminAudit(staff, 'notification.deleted', 'notification', id, null);
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
