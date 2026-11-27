/**
 * Unified Logistics Data Model — مستودع موحد لسجلات اللوجستيات.
 * جدول واحد logistics_records مع entity_type بدل 10 جداول — يخزن:
 *   external_id (معرّف السجل في النظام الخارجي) + tenant + connection +
 *   synchronized_at + content_hash (كشف التغير) + origin (منع حلقات المزامنة).
 * لا يُبنى TMS/WMS — تخزين ومزامنة فقط.
 */
import { createHash } from 'node:crypto';

export const ENTITY_TYPES = {
  shipment: 'شحنات',
  transport_request: 'طلبات نقل',
  trip: 'رحلات',
  vehicle: 'مركبات',
  driver: 'سائقين',
  customer: 'عملاء',
  delivery: 'تسليمات',
  tracking_event: 'أحداث تتبع',
  delivery_exception: 'استثناءات تسليم',
  logistics_task: 'مهام لوجستية',
};

export const ENTITY_FIELDS = {
  shipment: ['reference', 'status', 'customer_name', 'customer_phone', 'plate_number', 'expected_delivery', 'origin', 'destination'],
  transport_request: ['reference', 'status', 'pickup', 'dropoff', 'requested_at'],
  trip: ['reference', 'status', 'driver', 'vehicle', 'started_at', 'ended_at'],
  vehicle: ['reference', 'plate_number', 'type', 'capacity', 'status'],
  driver: ['reference', 'name', 'phone', 'license', 'status'],
  customer: ['reference', 'name', 'phone', 'email', 'address'],
  delivery: ['reference', 'shipment_id', 'status', 'delivered_at', 'receiver'],
  tracking_event: ['event', 'location', 'occurred_at', 'shipment_id'],
  delivery_exception: ['type', 'reason', 'resolved', 'occurred_at', 'shipment_id'],
  logistics_task: ['title', 'status', 'assignee', 'due_at', 'priority'],
};

/** هاش محتوى لاكتشاف التغير (SHA-256 للحقول المطابقة مرتبة). */
export function contentHash(record) {
  const canonical = JSON.stringify(record, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.keys(v).sort().reduce((a, k) => { a[k] = v[k]; return a; }, {})
    : v));
  return createHash('sha256').update(canonical).digest('base64');
}

/**
 * Upsert موحد مع منع التكرار: المفتاح (شركة + اتصال + نوع + external_id).
 * @returns {{ action: 'created'|'updated'|'unchanged'|'conflict', record?: object, conflict?: object }}
 */
export async function upsertRecord({ supabase, organizationId, connectionId, entityType, externalId, data, origin = 'external', skipIfConflict = true }) {
  const hash = contentHash(data);
  const { data: existing } = await supabase
    .from('logistics_records')
    .select('id, content_hash, data, origin, needs_review, synchronized_at')
    .eq('organization_id', organizationId)
    .eq('connection_id', connectionId)
    .eq('entity_type', entityType)
    .eq('external_id', externalId)
    .maybeSingle();

  if (!existing) {
    const { data: created, error } = await supabase
      .from('logistics_records')
      .insert({
        organization_id: organizationId, connection_id: connectionId, entity_type: entityType,
        external_id: externalId, data, content_hash: hash, origin, synchronized_at: new Date().toISOString(),
      })
      .select().single();
    if (error) throw new Error('فشل حفظ السجل: ' + error.message);
    return { action: 'created', record: created };
  }

  if (existing.content_hash === hash) return { action: 'unchanged', record: existing };

  // كشف تعارض: تغيير خارجي على سجل عدّلناه داخلياً (origin=sawti) ولم يُحل
  const externalChanged = origin === 'external';
  const sawtiChanged = existing.origin === 'sawti' && !existing.needs_review;
  if (skipIfConflict && externalChanged && sawtiChanged) {
    await supabase.from('logistics_records').update({
      needs_review: true,
      conflict: { external: data, sawti: existing.data, detected_at: new Date().toISOString() },
    }).eq('id', existing.id);
    return { action: 'conflict', conflict: { record_id: existing.id, external: data, sawti: existing.data } };
  }

  const { data: updated, error } = await supabase
    .from('logistics_records')
    .update({ data, content_hash: hash, origin, needs_review: false, conflict: null, synchronized_at: new Date().toISOString() })
    .eq('id', existing.id)
    .select().single();
  if (error) throw new Error('فشل تحديث السجل: ' + error.message);
  return { action: 'updated', record: updated };
}

/** حل تعارض بقرار صريح (source_of_truth = external | sawti) — لا كتم صامت. */
export async function resolveConflict({ supabase, organizationId, recordId, choose }) {
  const { data: rec } = await supabase
    .from('logistics_records').select('id, conflict, data, organization_id')
    .eq('id', recordId).eq('organization_id', organizationId).maybeSingle();
  if (!rec) throw new Error('السجل غير موجود');
  if (!rec.conflict) return { ok: false, message: 'لا تعارض على هذا السجل' };
  const chosen = choose === 'external' ? rec.conflict.external : rec.conflict.sawti;
  const hash = contentHash(chosen);
  await supabase.from('logistics_records').update({
    data: chosen, content_hash: hash, needs_review: false, conflict: null,
    origin: choose, synchronized_at: new Date().toISOString(),
  }).eq('id', recordId);
  return { ok: true, chosen, message: `حُل التعارض لصالح ${choose === 'external' ? 'النظام الخارجي' : 'Sawti'}` };
}

export default { ENTITY_TYPES, ENTITY_FIELDS, contentHash, upsertRecord, resolveConflict };
