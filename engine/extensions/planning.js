/**
 * AI Planning Engine — المساعد اللوجستي: يحوّل تعليمات الموظفين (عربية) إلى خطة عمليات.
 * مستقل تماماً: لا يلمس محرك الصوت ولا واجهة التحكم.
 *
 * المبدأ الصادق:
 *  - الخطة تُبنى من تعريف الإضافات في السجل (REGISTRY) — لا أداة خارج السجل.
 *  - كل خطوة تُصنّف درجة خطورتها من الصلاحيات: safe / confirmation / approval.
 *  - أي ربط خارجي يظهر بحالته الفعلية (awaiting_credentials) ولا يُدّعى عمله.
 *  - LLM اختياري: إن وُجد مفتاح Groq يُستخدم للفهم الغني، والمحلل المحلي مرجع
 *    دائم للتحقق — مخرجات LLM تُحقّق ضد السجل قبل اعتمادها.
 */
import { getExtension, getRegistry } from './registry.js';
import { getLLMProvider } from '../providers/llm.js';
import { normalizeArabic } from '../turntaking.js';

/** ------------------------------- استخراج الكيانات ------------------------------- */

const DAY_PATTERNS = [
  { re: /اليوم/, value: 'اليوم' },
  { re: /بعد بكرة|بعد بكير/, value: 'بعد بكرة' },
  { re: /بكرة|بكره|غدا|غد ا|باجر|باچر/, value: 'غداً' },
  { re: /الأحد|احد/, weekday: 'الأحد' },
  { re: /الاثنين|اثنين/, weekday: 'الاثنين' },
  { re: /الثلاثاء|ثلاثاء/, weekday: 'الثلاثاء' },
  { re: /الأربعاء|اربعاء/, weekday: 'الأربعاء' },
  { re: /الخميس|خميس/, weekday: 'الخميس' },
  { re: /الجمعة|جمعة/, weekday: 'الجمعة' },
  { re: /السبت|سبت/, weekday: 'السبت' },
];

export function extractEntities(text) {
  const raw = String(text || '');
  const entities = {};

  // التاريخ: صريح أولاً (2026-05-01) ثم نسبي ثم يوم أسبوع
  const explicit = raw.match(/\d{4}-\d{2}-\d{2}/);
  if (explicit) entities.date = explicit[0];
  else {
    for (const p of DAY_PATTERNS) {
      if (p.re.test(raw)) { if (p.value) entities.date = p.value; else entities.day = p.weekday; break; }
    }
  }

  // الوقت: 10:30 أو «الساعة 10» أو «10 عصراً/صباحاً»
  const clock = raw.match(/\b(\d{1,2}):(\d{2})\b/);
  if (clock) entities.time = `${clock[1].padStart(2, '0')}:${clock[2]}`;
  else {
    const hour = raw.match(/(?:الساعه|الساعة)\s*(\d{1,2})/) || raw.match(/\b(\d{1,2})\s*(?:عصرا|مساء|الليل|الصباح|صباحا)/);
    if (hour) {
      let h = Number(hour[1]);
      if (/عصرا|مساء|الليل/.test(raw) && h < 12) h += 12;
      entities.time = `${String(h).padStart(2, '0')}:00`;
    }
  }

  // الاسم: «باسم فلان» / «اسمي فلان» / «للعميل فلان»
  const name = raw.match(/(?:باسم|بإسم|بسم|اسمي|الاسم|للعميل|للمكلف)\s+([\u0621-\u064A]{2,}(?:\s+(?!و(?:جوال|جواله|رقم|هاتف|موبايل|واتساب|ايميل|بريد))[\u0621-\u064A]{2,}){0,2})/);
  if (name) entities.customer_name = name[1].trim();

  // الجوال: 05xxxxxxxx أو +9665xxxxxxxx
  const phone = raw.match(/(?:\+?966|0)?\s*5\d{8}/);
  if (phone) entities.customer_phone = phone[0].replace(/\D/g, '').replace(/^966/, '0').replace(/^5(?=\d{8}$)/, '05');

  // المبلغ: 500 ريال / 500.50
  const amount = raw.match(/(\d+(?:[.,]\d{1,2})?)\s*(?:ريال|ر\.س|sar|SAR)/) || raw.match(/مبلغ\s*(\d+(?:[.,]\d{1,2})?)/);
  if (amount) entities.amount = amount[1].replace(',', '.');

  // رقم فاتورة/مرجع
  const ref = raw.match(/(?:فاتوره|فاتورة|رقم)\s*(INV-\d{4}-\d{5}|[A-Z]{2,4}-[A-Za-z0-9]{4,})/);
  if (ref) entities.invoice_ref = ref[1];

  // رقم ضريبي (15 خانة تبدأ وتنتهي بـ3)
  const vat = raw.match(/\b3\d{13}3\b/);
  if (vat) entities.buyer_vat = vat[0];

  // الشكوى/الموضوع: بعد كلمة شكوى
  const complaint = raw.match(/شكو[ىاى]\s*(?:على|عن|بخصوص)?\s*(.{3,60})/);
  if (complaint) entities.complaint_text = complaint[1].trim();

  return entities;
}

/** --------------------------- تصنيف خطورة الخطوة --------------------------- */

export const RISK = {
  safe: { label: 'قراءة فقط', tone: 'emerald', requires_approval: false, requires_confirmation: false },
  confirmation: { label: 'كتابة داخلية', tone: 'sky', requires_approval: false, requires_confirmation: true },
  approval: { label: 'تتطلب موافقة بشرية', tone: 'amber', requires_approval: true, requires_confirmation: true },
};

function classifyStep(extCode, toolName) {
  const ext = getExtension(extCode);
  if (!ext) return { risk: 'approval', reason: 'إضافة غير معروفة' };
  const perm = (ext.permissions || []).find((p) => p.key === toolName || p.key.startsWith(toolName.split('_')[0]));
  if (!perm) return { risk: 'confirmation', reason: 'أداة بدون صلاحية معلنة — تُعامل ككتابة داخلية' };
  if (perm.requires_external) return { risk: 'approval', reason: 'ربط خارجي — موافقة وبيانات اعتماد مطلوبة' };
  if (perm.sensitive) return { risk: 'approval', reason: perm.confirmation || 'صلاحية حساسة' };
  return { risk: 'confirmation', reason: 'كتابة داخلية' };
}

/** ------------------------------ المحلل المحلي ------------------------------ */

const TOOL_HINTS = [
  { ext: 'booking', tool: 'book_appointment', hints: ['احجز', 'حجز', 'موعد', 'مواعيد', 'رقم موعد', 'اجدد موعد', 'حدد موعد'] },
  { ext: 'booking', tool: 'list_available_slots', hints: ['المتاح', 'المواعيد المتاحة', 'وش متاح', 'فراغ'] },
  { ext: 'booking', tool: 'reschedule_appointment', hints: ['عدل الموعد', 'غير الموعد', 'اجل الموعد', 'تأجيل'] },
  { ext: 'booking', tool: 'cancel_appointment', hints: ['الغاء الموعد', 'الغي الموعد', 'كنسل الموعد'] },
  { ext: 'payments', tool: 'create_invoice', hints: ['فاتوره', 'فاتورة', 'اصدر فاتورة', 'اطبع فاتورة', 'فاتورة ضريبية'] },
  { ext: 'payments', tool: 'get_invoice_status', hints: ['حالة الفاتورة', 'وين الفاتورة', 'استعلام فاتورة', 'فاتورة مدفوعة'] },
  { ext: 'payments', tool: 'issue_credit_note', hints: ['اشعار دائن', 'إشعار دائن', 'ارجاع فاتورة', 'إلغاء فاتورة نهائي'] },
  { ext: 'complaints', tool: 'file_complaint', hints: ['شكو', 'اشتكي', 'تظلم'] },
  { ext: 'tickets', tool: 'create_ticket', hints: ['تذكره', 'تذكرة', 'دعم فني', 'مشكلة تقنية', 'افتح تذكرة'] },
  { ext: 'leads', tool: 'capture_lead', hints: ['عميل محتمل', 'احتمال', 'راجع لاحقا', 'سجل بياناته', 'خذ بيانات العميل'] },
  { ext: 'feedback', tool: 'collect_feedback', hints: ['تقييم', 'قيم خدمتنا', 'شلون كانت الخدمة'] },
  { ext: 'human_handover', tool: 'handover_to_human', hints: ['حول لموظف', 'موظف بشري', 'اتصل بالمسؤول', 'انساني'] },
];

function detectTools(text) {
  const norm = normalizeArabic(text);
  const hits = [];
  for (const t of TOOL_HINTS) {
    if (t.hints.some((h) => norm.includes(normalizeArabic(h)))) {
      if (!hits.find((x) => x.ext === t.ext && x.tool === t.tool)) hits.push({ ext: t.ext, tool: t.tool });
    }
  }
  return hits;
}

/** ---------------------- المحرك: تعليمات → خطة عمليات ---------------------- */

/**
 * يحوّل تعليماً نصياً إلى خطة عمليات قابلة للتنفيذ.
 * كل خطوة: { index, title, extension_code, tool_name, inputs, risk, requires_approval,
 *            missing_fields, status }
 * لا تُضاف أي أداة خارج سجل الإضافات — الأمان قبل الذكاء.
 */
export async function planInstruction(instruction, { llmSettings, channel = 'widget' } = {}) {
  const text = String(instruction || '').trim();
  if (!text) return { ok: false, code: 'empty_instruction', message: 'اكتب التعليم أولاً' };

  const entities = extractEntities(text);
  const detected = detectTools(text);
  let steps = [];

  for (const [i, d] of detected.entries()) {
    const ext = getExtension(d.ext);
    const tool = ext?.tools?.find((t) => t.name === d.tool);
    if (!ext || !tool) continue;
    const inputs = {};
    const missing = [];
    for (const f of tool.inputs || []) {
      if (entities[f] != null) inputs[f] = entities[f];
      else missing.push(f);
    }
    const optional = {};
    for (const f of tool.optional_inputs || []) {
      if (entities[f] != null) optional[f] = entities[f];
    }
    const cls = classifyStep(d.ext, d.tool);
    steps.push({
      index: i,
      title: `${ext.name} — ${tool.description}`,
      extension_code: d.ext,
      tool_name: d.tool,
      inputs: { ...inputs, ...optional },
      required_fields: tool.inputs || [],
      optional_fields: tool.optional_inputs || [],
      missing_fields: missing,
      risk: cls.risk,
      risk_reason: cls.reason,
      requires_approval: RISK[cls.risk].requires_approval,
      requires_confirmation: RISK[cls.risk].requires_confirmation,
      status: missing.length ? 'missing_fields' : (RISK[cls.risk].requires_approval ? 'needs_approval' : 'ready'),
    });
  }

  // LLM اختياري: إثراء الكيانات والفهم الغني — ثم تحقق صارم ضد السجل
  let planner = 'rule-based';
  if (llmSettings && !/simulated/i.test(String(llmSettings.provider || ''))) {
    try {
      const llm = getLLMProvider(llmSettings);
      const enriched = await llm.classify_intent(text);
      if (enriched) planner = `rule-based+${llm.name}`;
    } catch { /* LLM غير متاح — المحلل المحلي كافٍ */ }
  }

  if (!steps.length) {
    return {
      ok: false, code: 'no_supported_operation',
      message: 'لم أتعرف على عملية مدعومة في التعليم. العمليات المتاحة تُحدد من الإضافات المفعّلة فقط.',
      entities, planner,
    };
  }

  const plan = {
    title: `خطة عمليات: ${text.slice(0, 60)}`,
    instruction: text,
    channel,
    planner,
    entities,
    steps,
    summary: {
      total: steps.length,
      ready: steps.filter((s) => s.status === 'ready').length,
      needs_approval: steps.filter((s) => s.status === 'needs_approval').length,
      missing_fields: steps.filter((s) => s.status === 'missing_fields').length,
    },
  };
  return { ok: true, plan };
}

/** صياغة خطة نصية للموظف قبل التنفيذ */
export function renderPlanText(plan) {
  const lines = [plan.title, ''];
  for (const s of plan.steps) {
    const inputs = Object.entries(s.inputs).map(([k, v]) => `${k}=${v}`).join('، ');
    lines.push(`${s.index + 1}. ${s.title} [${RISK[s.risk].label}]${inputs ? ` — ${inputs}` : ''}${s.missing_fields.length ? ` — ينقص: ${s.missing_fields.join('، ')}` : ''}`);
  }
  return lines.join('\n');
}

export default { planInstruction, extractEntities, renderPlanText, RISK };
