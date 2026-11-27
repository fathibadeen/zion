import supabase from '../db-client.js';
import { withAdmin, adminAudit, AdminApiError } from '../../engine/admin-auth.js';

const WRITE_ROLES = ['super_admin'];

export default withAdmin(WRITE_ROLES, async (req, res, { staff }) => {
  if (req.method === 'GET') {
    const { data, error } = await supabase.from('platform_settings').select('*').order('category').order('key');
    if (error) throw new AdminApiError(500, error.message);
    return res.status(200).json({ settings: data || [] });
  }

  if (req.method === 'PUT') {
    const body = req.body || {};
    const { key, value, category } = body;
    if (!key) throw new AdminApiError(400, 'مفتاح الإعداد مطلوب');
    const { data: existing } = await supabase.from('platform_settings').select('id').eq('key', key).maybeSingle();
    let row;
    if (existing) {
      const { data, error } = await supabase.from('platform_settings').update({ value, category: category || 'general', updated_at: new Date().toISOString() }).eq('id', existing.id).select().single();
      if (error) throw new AdminApiError(500, 'تعذر تحديث الإعداد');
      row = data;
    } else {
      const { data, error } = await supabase.from('platform_settings').insert({ key, value, category: category || 'general' }).select().single();
      if (error) throw new AdminApiError(500, 'تعذر إنشاء الإعداد');
      row = data;
    }
    await adminAudit(staff, 'platform_setting.updated', 'platform_setting', row.id, { key, value });
    return res.status(200).json(row);
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
