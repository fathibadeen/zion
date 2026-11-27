/**
 * Mapping Engine — مطابقة الحقول بمساعدة AI + تحقق أنواع + معاينة.
 * لا تُفعّل مطابقة غير مُتحققة يمكن أن تسبب تحديثات مدمرة.
 */
import { ENTITY_TYPES, ENTITY_FIELDS } from './model.js';
import { getLLMProvider } from '../providers/llm.js';
import { normalizeArabic } from '../turntaking.js';

/** كشف الأعمدة من صف رأس (أول صف) — عربي/إنجليزي. */
export function detectColumns(headerRow = []) {
  return (headerRow || []).map((h, i) => ({
    index: i,
    name: String(h == null ? '' : h).trim(),
    name_norm: normalizeArabic(h),
  })).filter((c) => c.name);
}

/** أسماء أعمدة عربية شائعة → حقول النموذج الموحد (مرجع دائم بلا LLM). */
const AR_HINTS = [
  // الأكثر تحديداً أولاً — الترتيب يحدد الأولوية عند التداخل
  { keys: ['رقم الشحنه', 'رقم شحنه', 'مرجع شحنه', 'shipment_id', 'reference'], field: 'reference', type: 'string' },
  { keys: ['جوال العميل', 'رقم جوال العميل', 'رقم الجوال', 'جوال', 'هاتف', 'موبايل', 'phone', 'mobile'], field: 'customer_phone', type: 'phone' },
  { keys: ['رقم اللوكب', 'رقم المركبه', 'رقم اللوحه', 'لوكب', 'vehicle_number', 'plate'], field: 'plate_number', type: 'string' },
  { keys: ['اسم العميل', 'اسم الزبون', 'customer_name'], field: 'customer_name', type: 'string' },
  { keys: ['حاله الشحنه', 'الحاله', 'حاله التسليم', 'status', 'delivery_status'], field: 'status', type: 'string' },
  { keys: ['وقت التسليم المتوقع', 'التاريخ المتوقع', 'موعد التسليم', 'expected_delivery', 'eta'], field: 'expected_delivery', type: 'datetime' },
  { keys: ['المدينه', 'الوجهه', 'وجهه التسليم', 'destination'], field: 'destination', type: 'string' },
  { keys: ['نقطة الانطلاق', 'المصدر', 'origin'], field: 'origin', type: 'string' },
  { keys: ['السائق', 'اسم السائق', 'driver'], field: 'driver', type: 'string' },
  { keys: ['البريد', 'ايميل', 'email'], field: 'email', type: 'email' },
];

export const TYPE_VALIDATORS = {
  string: (v) => ({ ok: true, value: v == null ? '' : String(v) }),
  number: (v) => ({ ok: /^-?\d+(\.\d+)?$/.test(String(v ?? '').replace(/[%,\s]/g, '')), value: Number(String(v ?? '').replace(/[%,\s]/g, '')) || 0 }),
  phone: (v) => ({ ok: /^[+0-9][0-9\s-]{7,15}$/.test(String(v ?? '')), value: String(v ?? '') }),
  email: (v) => ({ ok: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(v ?? '')), value: String(v ?? '') }),
  datetime: (v) => ({ ok: !Number.isNaN(Date.parse(String(v ?? ''))), value: String(v ?? '') }),
  boolean: (v) => ({ ok: ['true', 'false', '1', '0', 'yes', 'no', 'نعم', 'لا'].includes(String(v ?? '').toLowerCase()), value: String(v ?? '') }),
};

/** اقتراح مطابقة محلي (دقيق ودائم) — ثم إثراء LLM إن توفر. */
export function suggestLocally(columns, entityType) {
  const fields = ENTITY_FIELDS[entityType] || [];
  const used = new Set();
  const suggestions = columns.map((col) => {
    const hint = AR_HINTS.find((h) => h.keys.some((k) => col.name_norm === normalizeArabic(k) || col.name_norm.includes(normalizeArabic(k))));
    let field = hint && fields.includes(hint.field) ? hint.field : null;
    if (field && used.has(field)) field = null;
    if (field) used.add(field);
    return { column: col.name, column_index: col.index, field, type: hint ? hint.type : 'string', confidence: field ? (hint ? 0.9 : 0.6) : 0.2 };
  });
  return suggestions;
}

/** اقتراح بمساعدة AI (Groq إن توفر مفتاحه) — يُتحقق منه ضد النموذج قبل الاعتماد. */
export async function suggestWithAI(columns, entityType, { llm } = {}) {
  const local = suggestLocally(columns, entityType);
  const fields = ENTITY_FIELDS[entityType] || [];
  if (!llm) return { suggestions: local, planner: 'rule-based' };
  try {
    const prompt = [
      'أنت مساعد مطابقة حقول. اربط كل عمود من مصدر خارجي بحقل من النموذج الموحد.',
      `الحقول المتاحة لـ${entityType}: ${fields.join(', ')}.`,
      `الأعمدة: ${columns.map((c) => c.name).join(', ')}.`,
      'أعد JSON فقط: {"mappings":[{"column":"...","field":"..."}]} — استخدم null للحقول غير القابلة للمطابقة.',
    ].join('\n');
    const out = await llm.classify_intent(prompt);
    const parsed = JSON.parse(out);
    const byCol = new Map((parsed.mappings || []).map((m) => [m.column, m.field]));
    const enriched = local.map((s) => {
      const aiField = byCol.get(s.column);
      if (aiField && fields.includes(aiField) && ![...usedFields(local)].includes(aiField)) {
        return { ...s, field: aiField, confidence: 0.85, source: 'ai' };
      }
      return s;
    });
    return { suggestions: enriched, planner: 'rule-based+ai' };
  } catch {
    return { suggestions: local, planner: 'rule-based (AI غير متاح)' };
  }
}
function usedFields(suggestions) { return new Set(suggestions.map((s) => s.field).filter(Boolean)); }

/** تحقق صحة المطابقة: تغطية المفاتيح، عدم التكرار، أنواع صحيحة، ونية الكتابة آمنة. */
export function validateMapping({ entityType, mappings = [], sampleRows = [], writeEnabled = false }) {
  const fields = ENTITY_FIELDS[entityType] || [];
  const issues = [];
  const active = mappings.filter((m) => m.field);
  const dupes = active.filter((m, i) => active.findIndex((x) => x.field === m.field) !== i);
  if (dupes.length) issues.push({ level: 'error', message: `حقول مكررة: ${[...new Set(dupes.map((d) => d.field))].join('، ')}` });
  for (const m of active) {
    if (!fields.includes(m.field)) issues.push({ level: 'error', message: `حقل غير معروف: ${m.field}` });
    if (m.write_back && !writeEnabled) issues.push({ level: 'error', message: `الكتابة مطلوبة لـ${m.field} لكن الاتصال للقراءة فقط` });
  }
  // أنواع البيانات على عينة فعلية
  let typeErrors = 0;
  for (const row of sampleRows.slice(0, 10)) {
    for (const m of active) {
      const check = (TYPE_VALIDATORS[m.type || 'string'] || TYPE_VALIDATORS.string)(row[m.column_index]);
      if (!check.ok) typeErrors += 1;
    }
  }
  if (typeErrors) issues.push({ level: 'warning', message: `${typeErrors} قيم من العينة لا تطابق الأنواع المتوقعة` });
  const hasId = active.some((m) => ['reference', 'external_id', 'id'].includes(m.field));
  if (!hasId) issues.push({ level: 'error', message: 'لا يوجد حقل معرّف (reference/id) — لا يمكن منع التكرار بدونه' });
  if (writeEnabled && active.some((m) => m.write_back) && !hasId) {
    issues.push({ level: 'error', message: 'الكتابة للمصدر تتطلب معرّفاً خارجياً' });
  }
  const verified = issues.every((i) => i.level !== 'error');
  return {
    verified,
    issues,
    /** ممنوع تفعيل مطابقة غير مُتحققة — يمكن أن تسبب تحديثات مدمرة */
    can_activate: verified,
    summary: {
      mapped: active.length,
      total_columns: mappings.length,
      type_errors: typeErrors,
      verified,
    },
  };
}

/** معاينة نتيجة المطابقة قبل التفعيل — تحويل عينة صفوف إلى سجلات النموذج. */
export function previewMapping({ mappings = [], sampleRows = [], limit = 5 }) {
  const active = mappings.filter((m) => m.field);
  return sampleRows.slice(0, limit).map((row) => {
    const out = {};
    for (const m of active) out[m.field] = row[m.column_index];
    return out;
  });
}

export default { detectColumns, suggestLocally, suggestWithAI, validateMapping, previewMapping, TYPE_VALIDATORS };
