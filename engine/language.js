/**
 * توحيد لغة الوكيل — القيمة الوحيدة المقبولة في agents.language هي 'ar' أو 'en'.
 * كانت واجهة القوالب تكتب 'ar-SA' بينما api/agents.js يقبل 'ar|en' فقط، فأي تعديل
 * لاحق للوكيل كان يعيد اللغة إلى 'ar' ويخفي الاختيار الحقيقي.
 */
export const SUPPORTED_LANGUAGES = ['ar', 'en'];

export function normalizeLanguage(input, fallback = 'ar') {
  if (input == null) return fallback;
  const raw = String(input).trim().toLowerCase().replace(/_/g, '-');
  if (!raw) return fallback;
  if (raw === 'en' || raw.startsWith('en-')) return 'en';
  if (raw === 'ar' || raw.startsWith('ar-')) return 'ar';
  return fallback;
}

export default { normalizeLanguage, SUPPORTED_LANGUAGES };
