import supabase from '../db-client.js';
import { withAdmin, AdminApiError } from '../../engine/admin-auth.js';

export default withAdmin(['super_admin', 'admin'], async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ error: 'استخدم GET' });
  const q = req.query || {};
  const page = Math.max(1, parseInt(q.page || '1', 10));
  let query = supabase.from('platform_audit_logs').select('*', { count: 'exact' }).order('created_at', { ascending: false }).range((page - 1) * 25, page * 25);
  if (q.action) query = query.ilike('action', `%${q.action}%`);
  if (q.role) query = query.eq('role', q.role);
  if (q.search) query = query.or(`staff_email.ilike.%${q.search}%,entity_type.ilike.%${q.search}%`);
  const { data, count, error } = await query;
  if (error) throw new AdminApiError(500, error.message);

  const { data: counts } = await supabase.from('platform_audit_logs').select('action');
  const byAction = {};
  for (const r of counts || []) byAction[r.action] = (byAction[r.action] || 0) + 1;

  return res.status(200).json({
    logs: data || [],
    total: count || 0,
    page,
    by_action: byAction,
    retention_note: 'سجلات التدقيق محفوظة ولا تُحذف — سياسة الاحتفاظ تُدار من إعدادات المنصة',
  });
});
