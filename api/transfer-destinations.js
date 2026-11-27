import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';
import supabase from './db-client.js';

function validSaudiNumber(number) {
  const clean = String(number || '').replace(/[\s-]/g, '');
  return /^(\+?966|0)?(5\d{8}|1\d{7,8}|9200\d{5,6}|800\d{6,7}|8\d{8})$/.test(clean);
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);

  if (req.method === 'GET') {
    await requireMembership(authUser, organizationId);
    const { data, error } = await supabase
      .from('transfer_destinations')
      .select('*')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: true });
    if (error) throw new ApiError(500, error.message);
    return res.status(200).json(data || []);
  }

  const membership = await requireMembership(authUser, organizationId);
  if (membership.role === 'member') throw new ApiError(403, 'إدارة أرقام التحويل تتطلب صلاحية أعلى');

  if (req.method === 'POST') {
    const { label, number, strategy, is_authorized, notes } = req.body || {};
    if (!label || String(label).trim().length < 2) throw new ApiError(400, 'اسم جهة التحويل مطلوب');
    if (!validSaudiNumber(number)) throw new ApiError(400, 'رقم غير صحيح — استخدم رقماً سعودياً مثل 05XXXXXXXX أو 9200XXXXX');
    const { data, error } = await supabase
      .from('transfer_destinations')
      .insert({
        organization_id: organizationId,
        label: String(label).trim(),
        number: String(number).replace(/[\s-]/g, ''),
        strategy: strategy === 'attended' ? 'attended' : 'blind',
        is_authorized: Boolean(is_authorized),
        notes: notes ? String(notes).trim() : null,
      })
      .select()
      .single();
    if (error) throw new ApiError(500, 'تعذر إضافة جهة التحويل: ' + error.message);
    await audit(organizationId, authUser, 'transfer_destination.created', 'transfer_destination', data.id, { label, number });
    return res.status(201).json(data);
  }

  const id = req.query.id || (req.body && req.body.id);
  if (!id) throw new ApiError(400, 'معرّف جهة التحويل مطلوب');

  if (req.method === 'PUT') {
    const body = req.body || {};
    const patch = {};
    if (body.label != null) patch.label = String(body.label).trim();
    if (body.number != null) {
      if (!validSaudiNumber(body.number)) throw new ApiError(400, 'رقم غير صحيح');
      patch.number = String(body.number).replace(/[\s-]/g, '');
    }
    if (body.strategy != null) patch.strategy = body.strategy === 'attended' ? 'attended' : 'blind';
    if (body.is_authorized != null) patch.is_authorized = Boolean(body.is_authorized);
    if (body.notes != null) patch.notes = String(body.notes).trim() || null;
    const { data, error } = await supabase
      .from('transfer_destinations')
      .update(patch)
      .eq('id', id)
      .eq('organization_id', organizationId)
      .select()
      .single();
    if (error || !data) throw new ApiError(500, 'تعذر تحديث جهة التحويل');
    await audit(organizationId, authUser, 'transfer_destination.updated', 'transfer_destination', id, patch);
    return res.status(200).json(data);
  }

  if (req.method === 'DELETE') {
    const { error } = await supabase.from('transfer_destinations').delete().eq('id', id).eq('organization_id', organizationId);
    if (error) throw new ApiError(500, 'تعذر حذف جهة التحويل');
    await audit(organizationId, authUser, 'transfer_destination.deleted', 'transfer_destination', id, null);
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
