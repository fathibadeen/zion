/**
 * Logistics Operations Core (ZION) — العمليات اللوجستية على المصدر الموحد.
 *
 * المبادئ (وفق المواصفات):
 *  - لا محرك موازٍ ولا قاعدة بيانات موازية: الشحنات عند العميل (نظامه/Sheets)
 *    وتُقرأ/تُكتب عبر اتصال Integration Hub الحالي (readPage/writeBack).
 *  - ZION يخزن فقط: إعدادات المصدر + مطابقة الحقول + السياسات + سجل التنفيذ
 *    (logistics_settings + logistics_records + extension_logs + operation_executions).
 *  - صدق تشغيلي: نجاح العملية = نتيجة المصدر. الفشل يُشرح ويُسجّل، ولا تُعاد
 *    بيانات قديمة على أنها حديثة.
 *  - سياسة مرنة لكل عملية: auto | approval | forbidden (قابلة للضبط، ليست hard-coded).
 *  - idempotency لمنع الإنشاء المكرر عند retry/timeout.
 */
import { createHash } from 'crypto';

export const SHIPMENT_FIELDS = [
  { key: 'reference', ar: 'رقم الشحنة', required: true },
  { key: 'order_ref', ar: 'رقم الطلب' },
  { key: 'sender_name', ar: 'اسم المرسل' },
  { key: 'sender_phone', ar: 'جوال المرسل' },
  { key: 'customer_name', ar: 'اسم المستلم' },
  { key: 'customer_phone', ar: 'جوال المستلم', required: true },
  { key: 'origin', ar: 'موقع الاستلام' },
  { key: 'destination', ar: 'عنوان التسليم' },
  { key: 'status', ar: 'حالة الشحنة' },
  { key: 'type', ar: 'نوع الشحنة' },
  { key: 'weight', ar: 'الوزن' },
  { key: 'pieces', ar: 'عدد القطع' },
  { key: 'cod_amount', ar: 'مبلغ التحصيل' },
  { key: 'fee', ar: 'رسوم الشحن' },
  { key: 'expected_delivery', ar: 'موعد التسليم المتوقع' },
  { key: 'driver', ar: 'السائق' },
  { key: 'tracking_url', ar: 'رابط التتبع' },
  { key: 'notes', ar: 'ملاحظات' },
  { key: 'last_updated', ar: 'آخر تحديث' },
];

/* مطابقة تلقائية عربية/إنجليزية — اقتراح يراجعه المستخدم (§6) */
export const MAPPING_HINTS = {
  reference: ['reference', 'shipment id', 'shipment_id', 'tracking', 'tracking number', 'رقم الشحنة', 'رقم شحنة', 'الشحنة', 'رقم البوليصة', 'رقم التتبع'],
  order_ref: ['order', 'order id', 'order_ref', 'رقم الطلب', 'طلب'],
  sender_name: ['sender', 'sender name', 'from', 'المرسل', 'اسم المرسل', 'مرسل'],
  sender_phone: ['sender phone', 'from phone', 'جوال المرسل', 'هاتف المرسل'],
  customer_name: ['recipient', 'receiver', 'customer', 'customer name', 'to', 'المستلم', 'اسم المستلم', 'العميل', 'اسم العميل'],
  customer_phone: ['recipient phone', 'receiver phone', 'customer phone', 'phone', 'mobile', 'جوال المستلم', 'هاتف المستلم', 'الجوال', 'جوال العميل'],
  origin: ['origin', 'from city', 'pickup', 'الاستلام', 'موقع الاستلام', 'مدينة الاستلام'],
  destination: ['destination', 'to city', 'dropoff', 'address', 'التسليم', 'عنوان التسليم', 'الوجهة', 'العنوان'],
  status: ['status', 'state', 'الحالة', 'حالة الشحنة', 'الوضع'],
  type: ['type', 'shipment type', 'النوع', 'نوع الشحنة'],
  weight: ['weight', 'kg', 'الوزن', 'الوزن كجم'],
  pieces: ['pieces', 'quantity', 'qty', 'count', 'عدد القطع', 'الكمية'],
  cod_amount: ['cod', 'cod amount', 'التحصيل', 'مبلغ التحصيل'],
  fee: ['fee', 'shipping fee', 'cost', 'price', 'الرسوم', 'رسوم الشحن', 'السعر'],
  expected_delivery: ['expected delivery', 'eta', 'delivery date', 'موعد التسليم', 'تاريخ التسليم', 'التسليم المتوقع'],
  driver: ['driver', 'driver name', 'السائق', 'اسم السائق'],
  tracking_url: ['tracking url', 'tracking link', 'url', 'link', 'رابط التتبع', 'الرابط'],
  notes: ['notes', 'note', 'comment', 'الملاحظات', 'ملاحظات'],
  last_updated: ['last updated', 'updated at', 'updated', 'آخر تحديث', 'تاريخ التحديث'],
};

export function autoSuggestMapping(columns = []) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[\s_\-\.]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
  const used = new Set();
  const mapping = {};
  for (const [field, hints] of Object.entries(MAPPING_HINTS)) {
    const hit = columns.find((c) => !used.has(c) && hints.some((h) => { const n1 = norm(c), n2 = norm(h); return n1 === n2 || n1.includes(n2) || n2.includes(n1); }));
    if (hit) { mapping[field] = hit; used.add(hit); }
  }
  return mapping; // مقترح فقط — يراجعه المستخدم ويصححه (§6)
}

export const DEFAULT_POLICIES = {
  shipment_search: 'auto',
  shipment_get_details: 'auto',
  shipment_create: 'approval',
  shipment_update: 'approval',
  shipment_cancel: 'approval',
  shipment_reschedule: 'approval',
  shipment_note: 'auto',
  human_handoff: 'auto',
};

export const POLICY_LABELS = { auto: 'تنفيذ تلقائي', approval: 'يتطلب موافقة موظف', forbidden: 'ممنوع' };

/* حالة الشحنة الموحدة وتصنيفها لعرض صادق (§7) */
const STATUS_AL = {
  new: 'جديد', pending: 'بانتظار الاستلام', created: 'تم الإنشاء', prepared: 'قيد التجهيز',
  picked_up: 'تم الاستلام', in_transit: 'قيد التوصيل', out_for_delivery: 'خرجت للتوصيل',
  delivered: 'تم التسليم', failed: 'تعذّر التسليم', returned: 'مُرجعة', delayed: 'متأخرة',
  canceled: 'ملغاة', cancelled: 'ملغاة', on_hold: 'موقوفة',
};

export function shipmentStatusInfo(raw) {
  const key = String(raw || '').toLowerCase().replace(/[\s\-]/g, '_');
  return { key, ar: STATUS_AL[key] || String(raw || 'غير محددة'), bucket: key === 'delivered' ? 'done' : ['canceled', 'cancelled', 'returned'].includes(key) ? 'closed' : ['failed', 'delayed', 'on_hold'].includes(key) ? 'attention' : ['out_for_delivery', 'in_transit', 'picked_up'].includes(key) ? 'moving' : 'open' };
}

export async function getLogisticsSettings(supabase, organizationId) {
  const { data } = await supabase.from('logistics_settings').select('*').eq('organization_id', organizationId).order('created_at').limit(1).maybeSingle();
  return data || null;
}

function applyMapping(row, mapping = {}) {
  const out = {};
  for (const [field, col] of Object.entries(mapping || {})) {
    if (!col) continue;
    out[field] = row?.[col] ?? row?.[String(col).toLowerCase()] ?? null;
  }
  // بديل شائع: بعض المصادر ترجع معرفاً موحداً
  if (!out.reference) out.reference = row?.id ?? row?.['رقم الشحنة'] ?? null;
  return out;
}

/** بحث الشحنات من ذاكرة المزامنة الموحدة (logistics_records) — بلا أرقام وهمية */
export async function searchShipments(supabase, { organizationId, query, status, limit = 25 }) {
  const { data: rows, error } = await supabase.from('logistics_records')
    .select('*').eq('organization_id', organizationId).eq('entity_type', 'shipment').order('synchronized_at', { ascending: false }).limit(400);
  if (error) return { ok: false, code: 'read_failed', message: error.message };
  let list = rows || [];
  const q = String(query || '').trim().toLowerCase();
  if (q) {
    list = list.filter((r) => {
      const d = r.data || {};
      return [r.external_id, d.reference, d.order_ref, d.customer_name, d.customer_phone, d.sender_name, d.sender_phone]
        .some((v) => v && String(v).toLowerCase().includes(q));
    });
  }
  if (status) list = list.filter((r) => String((r.data || {}).status || '').toLowerCase().includes(String(status).toLowerCase()));
  return { ok: true, total: list.length, shipments: list.slice(0, limit).map((r) => ({
    id: r.id, external_id: r.external_id, ...(r.data || {}), synchronized_at: r.synchronized_at,
  })) };
}

/** تفاصيل شحنة — تحقق هوية العميل قبل الكشف (§7.3، §17) */
export async function getShipmentForCaller(supabase, { organizationId, reference, phone }) {
  if (!reference) return { ok: false, code: 'missing_input', honest_reply: 'أحتاج رقم الشحنة للبحث' };
  const { data: rows } = await supabase.from('logistics_records')
    .select('*').eq('organization_id', organizationId).eq('entity_type', 'shipment').limit(500);
  const q = String(reference).trim().toLowerCase();
  const hit = (rows || []).find((r) => [r.external_id, (r.data || {}).reference, (r.data || {}).order_ref]
    .some((v) => v && String(v).toLowerCase().includes(q)));
  if (!hit) return { ok: false, code: 'not_found', honest_reply: 'ما لقيت شحنة بهذا الرقم — تأكد من رقم الشحنة أو أحوّلك لموظف' };
  const d = hit.data || {};
  // تحقق الهوية: إذا طُلب جوال المستلم وكان مسجلاً — وجب تطابقه
  if (phone && d.customer_phone && String(d.customer_phone).replace(/\D/g, '').slice(-9) !== String(phone).replace(/\D/g, '').slice(-9)) {
    return { ok: false, code: 'identity_mismatch', honest_reply: 'رقم الجوال لا يطابق بيانات الشحنة — للتحقق أتحتاج الرقم المسجل مع الشحنة', disclosure_blocked: true };
  }
  const st = shipmentStatusInfo(d.status);
  const when = d.expected_delivery ? `موعد التسليم المتوقع: ${d.expected_delivery}` : '';
  const track = d.tracking_url ? ` ورابط التتبع: ${d.tracking_url}` : '';
  return {
    ok: true, shipment: { external_id: hit.external_id, ...d, status_ar: st.ar },
    honest_reply: `شحنتك رقم ${d.reference || hit.external_id} حالتها: ${st.ar}${when ? ' — ' + when : ''}${track}`,
  };
}

/** قرار السياسة المرنة (§11): auto | approval | forbidden بحسب العملية/الحالة/الضبط */
export function decidePolicy(settings, operation, shipment) {
  const policies = (settings?.policies || {});
  let level = policies[operation] || DEFAULT_POLICIES[operation] || 'approval';
  // بعد التسليم: الإلغاء/التعديل ممنوع إلا لو صرّحت السياسة بغير ذلك
  if (shipment) {
    const bucket = shipmentStatusInfo(shipment.status).bucket;
    if (bucket === 'done' && ['shipment_cancel', 'shipment_update', 'shipment_reschedule'].includes(operation)) {
      level = policies.delivered_operations || 'forbidden';
    }
    if (bucket === 'moving' && operation === 'shipment_cancel') level = policies.cancel_in_transit || 'approval';
  }
  return level; // auto | approval | forbidden
}

export function idemKeyFor(parts) {
  return createHash('sha1').update(parts.filter((x) => x != null).join('|')).digest('hex').slice(0, 32);
}
