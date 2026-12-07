/**
 * خط صوت Orpheus السعودي منخفض الزمن.
 *
 * المشكلة: Groq لا يقدّم بثاً لـ`canopylabs/orpheus-arabic-saudi` — كل طلب يعيد
 * WAV كاملاً، بحد 200 حرف، فكل حد جملة = انتظار كامل جديد + فك ترميز في المتصفح.
 *
 * الحل هنا (بلا تغيير المزوّد):
 *  - تقسيم على مستوى **العبارة** (70–110 حرفاً) لا الجملة: أول صوت يصل أسرع
 *    لأن أول طلب أصغر، والبقية تُجلب بالتوازي.
 *  - تحويل WAV → **PCM16 24kHz على الخادم** مرة واحدة: يوفّر فك ترميز WAV في
 *    المتصفح لكل مقطع، ويلغي تضخّم base64 للـWAV.
 *  - جلب متوازٍ مرتّب عبر ChunkedTtsPipeline (الترتيب مضمون عند التسليم فقط).
 *
 * القيود المحفوظة: لا مقطع يتجاوز 200 حرف (حد Groq)، ولا يتجاوز الافتراضي 110
 * كي لا ينتظر المتصل نهاية جملة طويلة قبل أن يسمع شيئاً.
 */
import { ChunkedTtsPipeline } from './tts-pipeline.js';
import { decodeWav, resample } from '../audio.js';

/** معدل العينة الموحّد للصوت الصادر إلى المتصفح/الهاتف. */
export const ORPHEUS_PCM_RATE = 24000;
/** الهدف الافتراضي لطول العبارة (الحد الأقصى الصلب 200 لدى Groq). */
export const CLAUSE_MAX_CHARS = 110;
/** أقصر عبارة تُرسل وحدها (عدا الأولى — انظر FIRST_CLAUSE_MIN_CHARS). */
export const CLAUSE_MIN_CHARS = 4;
/** أول عبارة يمكن أن تكون قصيرة جداً («أبشر»، «ولا يهمك») لتسريع أول صوت. */
export const FIRST_CLAUSE_MIN_CHARS = 2;
/** حد Groq الصلب لكل طلب. */
export const ORPHEUS_HARD_LIMIT = 200;

const STRONG_END = /[.!?؟۔\n]/;
const SOFT_END = /[،,;؛:]/;

function splitAtWordBoundary(text, maxChars) {
  const out = [];
  let rest = String(text || '').trim();
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf(' ', maxChars);
    if (cut < Math.floor(maxChars * 0.5)) cut = maxChars;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out.filter(Boolean);
}

/**
 * يقسّم نصاً إلى عبارات قابلة للنطق فوراً.
 * - يقطع عند علامة نهاية قوية أو فاصلة متبوعة بمسافة.
 * - يدمج العبارات القصيرة حتى maxChars (لا نرسل «نعم.» وحدها كل مرة).
 * - يقصّ أي عبارة أطول من maxChars عند حدود الكلمات.
 * @returns {string[]}
 */
export function splitIntoClauses(text, { maxChars = CLAUSE_MAX_CHARS } = {}) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const limit = Math.max(20, Math.min(ORPHEUS_HARD_LIMIT, Number(maxChars) || CLAUSE_MAX_CHARS));

  const raw = [];
  let buffer = '';
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    buffer += ch;
    const strong = STRONG_END.test(ch);
    const soft = SOFT_END.test(ch) && (clean[i + 1] === ' ' || i === clean.length - 1);
    if (strong || soft) {
      const piece = buffer.trim();
      if (piece) raw.push(piece);
      buffer = '';
    }
  }
  if (buffer.trim()) raw.push(buffer.trim());

  // المقدمة: أول عبارة تنتهي بوقف قوي وقصيرة (≤45) تُرسل وحدها فوراً
  // («أبشر.»، «ولا يهمك.») — دمجها مع بقية الرد يؤجّل أول صوت بلا داعٍ.
  const hasOpener = raw.length > 1 && STRONG_END.test(raw[0].slice(-1)) && raw[0].length <= 45;
  const opener = hasOpener ? raw[0] : null;
  const body = hasOpener ? raw.slice(1) : raw;

  const merged = [];
  let acc = '';
  for (const piece of body) {
    if (!acc) { acc = piece; continue; }
    if ((acc.length + 1 + piece.length) <= limit) acc = `${acc} ${piece}`;
    else { merged.push(acc); acc = piece; }
  }
  if (acc) merged.push(acc);

  const out = opener ? [opener] : [];
  for (const piece of merged) {
    if (piece.length <= limit) out.push(piece);
    else out.push(...splitAtWordBoundary(piece, limit));
  }
  return out.filter((s) => s.length >= FIRST_CLAUSE_MIN_CHARS);
}

/**
 * WAV (أو PCM16 خام) → PCM16 بمعدل موحّد.
 * @returns {{pcm: Buffer, sampleRate: number, sourceRate: number|null}}
 */
export function wavToPcm16(audio, targetRate = ORPHEUS_PCM_RATE) {
  const buf = Buffer.isBuffer(audio) ? audio : Buffer.from(audio || []);
  if (!buf.length) return { pcm: Buffer.alloc(0), sampleRate: targetRate, sourceRate: null };
  const wav = decodeWav(buf);
  if (!wav) {
    // ليس WAV (mp3/opus/وسيط آخر): لا نخمّن — نترك pcm فارغاً كي يبقى المسار القديم.
    return { pcm: null, sampleRate: targetRate, sourceRate: null };
  }
  const pcm = wav.sampleRate === targetRate ? wav.pcm : resample(wav.pcm, wav.sampleRate || targetRate, targetRate);
  return {
    pcm: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength),
    sampleRate: targetRate,
    sourceRate: wav.sampleRate || null,
  };
}

/**
 * ينشئ خط TTS السعودي بنفس عقد ChunkedTtsPipeline تماماً، مع PCM جاهز للتسليم.
 * @param {{tts: object, voice?: string, maxChars?: number, prefetch?: number,
 *          maxQueued?: number, onEvent?: Function, now?: Function}} options
 */
export function createOrpheusPipeline({
  tts,
  voice,
  maxChars = CLAUSE_MAX_CHARS,
  prefetch = 3,
  maxQueued = 8,
  onEvent,
  now,
} = {}) {
  if (!tts || typeof tts.synthesize !== 'function') {
    throw new Error('createOrpheusPipeline يحتاج مزود TTS بدالة synthesize');
  }
  return new ChunkedTtsPipeline({
    synthesize: async (text, opts = {}) => {
      const result = await tts.synthesize(text, {
        voice: voice || opts.voice,
        generation: opts.generation,
      });
      if (!result || !result.audio || !result.audio.length) return result || {};
      const { pcm, sampleRate } = wavToPcm16(result.audio);
      if (!pcm || !pcm.length) return result;
      return { ...result, pcm, sample_rate: sampleRate };
    },
    voice,
    // حد التقسيم في الطابور هو حد Groq الصلب، لا هدف طول العبارة
    maxChars: ORPHEUS_HARD_LIMIT,
    prefetch,
    maxQueued,
    onEvent,
    now,
  });
}

export default {
  createOrpheusPipeline,
  splitIntoClauses,
  wavToPcm16,
  ORPHEUS_PCM_RATE,
  CLAUSE_MAX_CHARS,
  CLAUSE_MIN_CHARS,
  FIRST_CLAUSE_MIN_CHARS,
  ORPHEUS_HARD_LIMIT,
};
