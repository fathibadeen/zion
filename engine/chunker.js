/**
 * Response Chunker — تقسيم رد الوكيل إلى جمل قصيرة للتشغيل الصوتي.
 * Groq Orpheus يقبل نصاً حتى 200 حرف لكل طلب، والتشغيل الحقيقي
 * يتم على مستوى الجملة (sentence-level streaming) مع طابور صوت.
 */
const DEFAULT_MAX = 200;

const SPLIT_RE = /(?<=[.!؟?\n\u06D4])\s+|(?<=[،,;؛])\s+/;

function normalize(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

/** يقسم النص إلى جمل لا تتجاوز maxLen حرفاً. */
export function splitIntoSentences(text, maxLen = DEFAULT_MAX) {
  const clean = normalize(text);
  if (!clean) return [];
  const rawParts = clean
    .split(SPLIT_RE)
    .map((p) => p.trim())
    .filter(Boolean);

  const sentences = [];
  let buffer = '';
  for (const part of rawParts) {
    if (part.length > maxLen) {
      if (buffer) { sentences.push(buffer.trim()); buffer = ''; }
      sentences.push(...splitLongPart(part, maxLen));
      continue;
    }
    if ((buffer + ' ' + part).trim().length <= maxLen) {
      buffer = (buffer + ' ' + part).trim();
    } else {
      if (buffer) sentences.push(buffer.trim());
      buffer = part;
    }
  }
  if (buffer) sentences.push(buffer.trim());
  return sentences.filter((s) => s.length > 0);
}

function splitLongPart(part, maxLen) {
  const words = part.split(' ');
  const out = [];
  let line = '';
  for (const w of words) {
    if ((line + ' ' + w).trim().length > maxLen) {
      if (line) out.push(line.trim());
      line = w.length > maxLen ? w.slice(0, maxLen) : w;
    } else {
      line = (line + ' ' + w).trim();
    }
  }
  if (line) out.push(line.trim());
  return out;
}

export default { splitIntoSentences };
