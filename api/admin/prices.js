/** أسعار الاستخدام — يديرها Super Admin فقط (لا أسعار ثابتة في الشيفرة). */
import supabase from '../db-client.js';
import { withAdmin, adminAudit, AdminApiError } from '../../engine/admin-auth.js';

const WRITE_ROLES = ['super_admin', 'finance_manager'];
const VALID_TYPES = ['stt_minutes', 'llm_tokens', 'tts_characters', 'telephony_minutes', 'storage_mb', 'whatsapp_messages'];

export default withAdmin(WRITE_ROLES, async (req, res, { staff }) => {
  if (req.method === 'GET') {
    const { data, error } = await supabase.from('provider_prices').select('*').order('usage_type');
    if (error) throw new AdminApiError(500, error.message);
    return res.status(200).json({ prices: data || [], valid_types: VALID_TYPES, note: 'الأسعار بالريال السعودي وتُطبق فوراً على Usage Ledger وتسجيل الاستهلاك' });
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    if (!VALID_TYPES.includes(body.usage_type)) throw new AdminApiError(400, 'نوع استخدام غير صحيح');
    const { data, error } = await supabase
      .from('provider_prices')
      .insert({ usage_type: body.usage_type, multiplier: Number(body.multiplier) || 1, price_per_unit: Number(body.price_per_unit) || 0, customer_fee_per_unit: Number(body.customer_fee_per_unit) || 0, updated_by: staff.email })
      .select()
      .single();
    if (error) throw new AdminApiError(500, error.message);
    await adminAudit(staff, 'provider_price.created', 'provider_prices', data.id, { usage_type: body.usage_type });
    return res.status(201).json(data);
  }

  const id = req.query.id || (req.body && req.body.id);
  if (!id) throw new AdminApiError(400, 'معرّف السعر مطلوب');

  if (req.method === 'PUT') {
    const patch = {};
    for (const key of ['price_per_unit', 'customer_fee_per_unit', 'multiplier']) if (req.body[key] != null) patch[key] = Number(req.body[key]);
    if (req.body.is_active != null) patch.is_active = Boolean(req.body.is_active);
    patch.updated_by = staff.email;
    patch.updated_at = new Date().toISOString();
    const { data, error } = await supabase.from('provider_prices').update(patch).eq('id', id).select().single();
    if (error || !data) throw new AdminApiError(500, 'تعذر تحديث السعر');
    await adminAudit(staff, 'provider_price.updated', 'provider_prices', id, patch);
    return res.status(200).json(data);
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
