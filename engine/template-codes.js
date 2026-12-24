/**
 * رموز القوالب الموحّدة — المصدر الواحد بين مساحة العمل (workspaces.template_code)
 * وكتالوج القوالب (sector_templates.code).
 *
 * الرموز القديمة (business_type مثل clinic أو logistics) تُحوَّل إلى رمز القالب
 * القياسي ولا تُخزَّن كما هي. أي رمز غير معروف يُرفض عند الكتابة بدل تخزين قيمة
 * لا تطابق أي قالب.
 */
export const TEMPLATE_CODES = [
  'healthcare-clinic',
  'realestate-viewings',
  'ecommerce-orders',
  'restaurants-reservations',
  'maintenance-dispatch',
  'education-enrollment',
  'tourism-desk',
  'retail-pos',
  'logistics-tracking',
];

export const TEMPLATE_CODE_ALIASES = {
  clinic: 'healthcare-clinic',
  clinics: 'healthcare-clinic',
  healthcare: 'healthcare-clinic',
  health: 'healthcare-clinic',
  realestate: 'realestate-viewings',
  'real-estate': 'realestate-viewings',
  real_estate: 'realestate-viewings',
  viewings: 'realestate-viewings',
  ecommerce: 'ecommerce-orders',
  'e-commerce': 'ecommerce-orders',
  ecom: 'ecommerce-orders',
  orders: 'ecommerce-orders',
  restaurants: 'restaurants-reservations',
  restaurant: 'restaurants-reservations',
  reservations: 'restaurants-reservations',
  maintenance: 'maintenance-dispatch',
  dispatch: 'maintenance-dispatch',
  education: 'education-enrollment',
  enrollment: 'education-enrollment',
  tourism: 'tourism-desk',
  travel: 'tourism-desk',
  retail: 'retail-pos',
  pos: 'retail-pos',
  logistics: 'logistics-tracking',
  shipping: 'logistics-tracking',
  tracking: 'logistics-tracking',
};

/**
 * يوحّد الرمز إلى رمز القالب القياسي (حروف صغيرة بلا فراغات).
 * مع تمرير `allowed` (رموز الكتالوج): يعيد null إذا لم يطابق الرمز أي قالب.
 */
export function normalizeTemplateCode(raw, { allowed = null } = {}) {
  const value = String(raw ?? '').trim().toLowerCase();
  if (!value) return null;
  const mapped = TEMPLATE_CODE_ALIASES[value] || value;
  if (Array.isArray(allowed) && allowed.length) {
    const list = allowed.map((code) => String(code || '').trim().toLowerCase()).filter(Boolean);
    if (list.includes(mapped)) return mapped;
    // كتالوج قديم يحمل الرمز الخام نفسه — نبقيه كما هو كي لا ينكسر
    if (list.includes(value)) return value;
    return null;
  }
  return mapped;
}

/** كل الصيغ (القياسية والقديمة) التي تعني نفس القالب. */
export function templateCodeAliasesFor(code) {
  const canonical = normalizeTemplateCode(code) || String(code || '').trim().toLowerCase();
  const aliases = Object.entries(TEMPLATE_CODE_ALIASES)
    .filter(([, target]) => target === canonical)
    .map(([alias]) => alias);
  return [...new Set([canonical, ...aliases])];
}

export default { TEMPLATE_CODES, TEMPLATE_CODE_ALIASES, normalizeTemplateCode, templateCodeAliasesFor };
