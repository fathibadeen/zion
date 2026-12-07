/**
 * Echo Guard — حماية من «الوكيل يسمع نفسه».
 *
 * المشكلة: ميكروفون الجهاز يلتقط صوت الوكيل من السماعة، فيُرسَل النص الناتج
 * كأنه كلام المتصل، ويرد الوكيل على نفسه في حلقة لا تنتهي.
 *
 * الحل على الخادم: طبقة أخيرة (defence in depth) — قبل معالجة أي جملة، نقارنها
 * بآخر ما نطقه الوكيل (آخر نص في transcripts). التشابه يُقاس بعد تطبيع عربي
 * (تشكيل/همزات/تاء مربوطة/علامات ترقيم) وبمعامل Jaccard على الكلمات:
 *  - الجملة واردة داخل نص الوكيل حرفيًا (≥ 12 حرفًا) → صدى.
 *  - تشابه ≥ 0.78 مع ≥ 4 كلمات → صدى.
 * العميل يمنع الصدى أساسًا (نصف-مزدوج)؛ هذه الطبقة تحمي أيضاً من عملاء قدامى
 * أو متصفحات لا تحترم الإيقاف.
 */

const DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;

export function normalizeArabic(text) {
  return String(text || '')
    .toLowerCase()
    .replace(DIACRITICS, '')
    .replace(/[إأآٱا]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenize(text) {
  const normalized = normalizeArabic(text);
  return normalized ? normalized.split(' ') : [];
}

export function similarity(a, b) {
  const left = new Set(tokenize(a));
  const right = new Set(tokenize(b));
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return shared / (left.size + right.size - shared);
}

/**
 * @param {string} utterance النص القادم من المتصفح
 * @param {Array<string|null|undefined>} agentTexts آخر ما نطقه الوكيل (الأحدث أولاً)
 * @param {{threshold?: number, minTokens?: number, verbatimChars?: number}} [options]
 */
export function isLikelyEcho(utterance, agentTexts = [], options = {}) {
  const threshold = Number(options.threshold ?? 0.78);
  const minTokens = Number(options.minTokens ?? 4);
  const verbatimChars = Number(options.verbatimChars ?? 12);
  const caller = normalizeArabic(utterance);
  if (!caller) return false;
  const callerTokens = caller.split(' ');
  if (callerTokens.length < minTokens && caller.length < verbatimChars) return false;

  for (const agentText of agentTexts) {
    const spoken = normalizeArabic(agentText);
    if (!spoken) continue;
    if (caller.length >= verbatimChars && spoken.includes(caller)) return true;
    if (callerTokens.length >= minTokens) {
      const score = similarity(caller, spoken);
      if (score >= threshold) return true;
    }
  }
  return false;
}

export default { normalizeArabic, tokenize, similarity, isLikelyEcho };
