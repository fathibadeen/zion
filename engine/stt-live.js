/**
 * جلسات STT المتدفقة على الخادم — طبقة واحدة يشاركها الودجت العام ولوحة
 * المحادثة، والمفتاح لا يغادر الخادم أبدًا.
 *
 * التسلسل على السلك (HTTP بسيط، يعمل خلف أي مزوّد/بروكسي بلا WebSocket من
 * المتصفح):
 *   POST {action:'stt_open'}  → {stream_id, sample_rate}
 *   POST {action:'stt_chunk', stream_id, audio_base64} → {partial, finals, utterance_end}
 *   POST {action:'stt_close', stream_id} → {text}
 *
 * كل `stt_chunk` يعيد ما وصل من Deepgram منذ آخر قراءة (وسيط/نهائي/نهاية
 * كلام)، فيصل النص النهائي بعد endpointing (~400ms صمت) بدل مؤقّت الصمت
 * 750ms الذي كان يُبنى في المتصفح، ثم Whisper بعد رفع المقطع كاملًا.
 *
 * الاحتياط: أي فشل في Open (مفتاح/شبكة/رفض) → `available:false` ويرجع
 * المستدعي إلى مسار المقطع الواحد (Deepgram REST ثم Groq Whisper).
 */
import { createDeepgramStreaming, createDeepgramBatch, normalizeSampleRate } from './providers/deepgram.js';
import { GroqWhisperSTT, GROQ_STT_MODEL } from './providers/stt.js';

const STREAMS = new Map();
const MAX_STREAMS = 80;           // سقف عام للذاكرة (كل جلسة مقبس واحد)
const IDLE_TIMEOUT_MS = 120_000;  // جلسة بلا صوت تُغلق تلقائيًا (بعد كل مكالمة مقطوعة)
// الجلسة الواحدة تخدم المكالمة كلها: إعادة الفتح عند كل دور كانت تضيف
// 100–300ms قبل أول نص. KeepAlive يحميها من إغلاق Deepgram للصمت الطويل.
const MAX_SESSION_MS = 20 * 60_000;
const MAX_SESSION_BYTES = 48 * 1024 * 1024; // 16kHz أحادي ≈ 25 دقيقة سمع
const KEEPALIVE_MS = 4_000;
const MAX_PARTIAL_CHARS = 400;
const DEBUG = process.env.STT_DEBUG === '1';
const debug = (...args) => { if (DEBUG) console.log('[stt-live]', ...args); };

/** هل البث متاح في هذه البيئة؟ (مفتاح Deepgram فقط — لا مفاتيح للمتصفح) */
export function liveSttAvailable() {
  return Boolean(process.env.DEEPGRAM_API_KEY);
}

/**
 * نبضة حياة دورية: كل جلسة بلا صوت منذ 4 ثوانٍ تُرسل KeepAlive.
 * بلا هذا، يجلس الوكيل 12 ثانية يشرح → يُغلق Deepgram المقبس → يُعاد فتحه
 * في الدور التالي (زمن إضافي + أول كلمة قد تُفقد). المؤقّت unref كي لا يمنع
 * العملية من الخروج (اختبارات/دوال serverless).
 */
const keepAliveTimer = setInterval(() => {
  const now = Date.now();
  for (const state of STREAMS.values()) {
    if (state.closed) continue;
    if (now - state.lastAt < KEEPALIVE_MS) continue;
    try { state.stream.keepAlive?.(); } catch { /* الجلسة انتهت */ }
  }
}, KEEPALIVE_MS);
keepAliveTimer.unref?.();

function newId() {
  return `stt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function sweep(now = Date.now()) {
  for (const [id, state] of STREAMS) {
    const expired = now - state.lastAt > IDLE_TIMEOUT_MS || now - state.createdAt > MAX_SESSION_MS;
    if (!expired) continue;
    state.closed = true;
    try { state.stream.close('idle timeout'); } catch { /* ok */ }
    STREAMS.delete(id);
  }
  while (STREAMS.size > MAX_STREAMS) {
    const oldest = STREAMS.keys().next().value;
    const state = STREAMS.get(oldest);
    if (state) { try { state.stream.close('max streams'); } catch { /* ok */ } }
    STREAMS.delete(oldest);
  }
}

/** يجمع النص النهائي المكتوب حتى الآن. */
export function collectedText(state) {
  if (!state) return '';
  return state.allText.join(' ').replace(/\s+/g, ' ').trim();
}

/** حلقة استهلاك أحداث المزود — تُحدّث حالة الجلسة فقط (بلا شبكة). */
async function consumeEvents(state) {
  try {
    for await (const event of state.stream.events()) {
      if (event.type === 'partial') {
        state.partial = String(event.text || '').slice(0, MAX_PARTIAL_CHARS);
        state.lastAt = Date.now();
        debug('partial', state.partial);
      } else if (event.type === 'final') {
        const clean = String(event.text || '').trim();
        state.partial = '';
        if (clean) {
          state.finals.push(clean);
          state.allText.push(clean);
          state.lastAt = Date.now();
          debug('final', clean, event.speech_final ? '(speech_final)' : '');
        }
        // مهم: speech_final يعني «توقف قصير بعد endpointing (300ms)» — وقد
        // يكون فاصلاً داخل الجملة («أهلاً بك في…» ثم «معك عبدالله»). إعلانه
        // نهاية دور يقطع كلام المتصل. نُرسله منفصلاً، ونهاية الدور تبقى
        // UtteranceEnd الحقيقية (صمت ~1s منذ آخر كلمة).
        if (event.speech_final) state.speechPause = true;
      } else if (event.type === 'utterance_end') {
        state.utteranceEnd = true;
        state.lastAt = Date.now();
        debug('utterance_end');
      } else if (event.type === 'error') {
        state.error = String(event.text || 'خطأ Deepgram').slice(0, 200);
        debug('error', state.error);
      } else if (event.type === 'closed') {
        state.closed = true;
        debug('closed');
        return;
      }
    }
  } catch (err) {
    state.error = String((err && err.message) || err).slice(0, 160);
    state.closed = true;
  }
}

/**
 * يفتح بثًا جديدًا (ينتظر فتح المقبس فعلًا — فشل الاتصال يُرمى للمستدعي).
 * @returns {Promise<{stream_id: string, sample_rate: number, language: string, provider: string, model: string}>}
 */
export async function openLiveStream({ sampleRate = 48000, language = 'ar-SA', organizationId = null, WebSocketImpl } = {}) {
  const provider = createDeepgramStreaming(WebSocketImpl ? { WebSocketImpl } : {});
  if (!provider) throw new Error('STT المتدفق غير مهيأ — أضف DEEPGRAM_API_KEY على الخادم');
  const rate = normalizeSampleRate(sampleRate);
  provider.sampleRate = rate;
  provider.language = language;
  await provider.open();

  const id = newId();
  const state = {
    id,
    organizationId,
    sampleRate: rate,
    language,
    createdAt: Date.now(),
    lastAt: Date.now(),
    finals: [],
    allText: [],
    partial: '',
    utteranceEnd: false,
    speechPause: false,
    error: null,
    closed: false,
    bytes: 0,
    stream: provider,
  };
  STREAMS.set(id, state);
  void consumeEvents(state);
  sweep();
  return {
    stream_id: id,
    sample_rate: rate,
    language,
    provider: 'deepgram',
    model: provider.modelName,
    // للتشخيص من العميل: هل اللهجة مُعزَّزة بمصطلحات؟ وكم ms ينتظر نهاية الدور؟
    keyterms: Array.isArray(provider.keyterms) ? provider.keyterms.length : 0,
    endpointing_ms: provider.endpointing || null,
  };
}

function drain(state) {
  const payload = {
    partial: state.partial,
    finals: state.finals.slice(),
    utterance_end: state.utteranceEnd,
    speech_pause: state.speechPause,
    text: collectedText(state),
    error: state.error,
    closed: state.closed,
  };
  state.finals = [];
  state.utteranceEnd = false;
  state.speechPause = false;
  state.error = null;
  return payload;
}

/** يمرّر PCM16 إلى الجلسة ويعيد ما وصل من نتائج منذ آخر قراءة. */
export function pushLiveAudio(id, pcm) {
  const state = STREAMS.get(id);
  if (!state) return { missing: true };
  state.lastAt = Date.now();
  if (state.closed) return { ...drain(state), closed: true };
  if (pcm && pcm.length) {
    state.bytes += pcm.length;
    if (state.bytes > MAX_SESSION_BYTES) {
      state.error = 'تجاوزت الجلسة الحد الأقصى للصوت';
      try { state.stream.close('byte cap'); } catch { /* ok */ }
      return { ...drain(state), closed: true };
    }
    state.stream.sendAudio(pcm);
  }
  return drain(state);
}

/** يقرأ النتائج بلا إرسال صوت. */
export function readLiveResults(id) {
  const state = STREAMS.get(id);
  if (!state) return { missing: true };
  return drain(state);
}

/** يغلق الجلسة ويعيد النص النهائي الكامل. */
export function closeLiveStream(id) {
  const state = STREAMS.get(id);
  if (!state) return { missing: true, text: '' };
  const text = collectedText(state);
  state.closed = true;
  STREAMS.delete(id);
  try { state.stream.close('client closed'); } catch { /* ok */ }
  return { text, provider: 'deepgram' };
}

export function activeStreamCount() {
  sweep();
  return STREAMS.size;
}

/**
 * تحويل مقطع كامل: Deepgram REST أولًا (نص أفضل للهجة الخليجية وبلا WAV)،
 * ثم Groq Whisper حرفيًا كما كان، ثم فشل واضح. لا مفتاح يصل العميل.
 */
export async function transcribeUtterance(pcm, { sampleRate = 48000, language = 'ar', prompt, sttSettings = {} } = {}) {
  const deepgram = createDeepgramBatch({ language });
  if (deepgram) {
    try {
      const result = await deepgram.transcribe(pcm, { sampleRate, language });
      return { ...result, fallback: false };
    } catch (err) {
      console.error('[stt] Deepgram batch:', String((err && err.message) || err).slice(0, 160));
    }
  }
  const groqKey = sttSettings.apiKey || process.env.GROQ_API_KEY;
  if (!groqKey) throw new Error('مزود التعرف على الكلام غير مهيأ');
  const whisper = new GroqWhisperSTT({ apiKey: groqKey, model: sttSettings.model || GROQ_STT_MODEL });
  const result = await whisper.transcribe(pcm, { language, inputFormat: 'linear16', inputRate: sampleRate, prompt });
  return { ...result, provider: 'groq', model: whisper.model, fallback: Boolean(deepgram) };
}

/** معالج مشترك لإجراءات البث — يستدعيه المسار العام والمصادَق بنفس الشكل. */
export async function handleLiveSttAction(action, body = {}) {
  if (action === 'stt_open') {
    if (!liveSttAvailable()) return { status: 503, body: { error: 'STT المتدفق غير مهيأ على الخادم', available: false } };
    // في Sites Worker لا تبقى جلسة مقبس Deepgram بين الطلبات: نعلن عدم الدعم
    // صراحةً كي ينتقل العميل فوراً إلى التعرّف بالمقطع (Deepgram REST ثم Groq).
    if (process.env.ZION_WORKER === '1') {
      return { status: 503, body: { error: 'التعرّف المتدفق غير متاح على خادم الموقع — يُستخدم التعرّف بالمقطع تلقائياً', available: false, unsupported: true } };
    }
    try {
      const opened = await openLiveStream({ sampleRate: body.sample_rate, language: body.language || 'ar-SA' });
      return { status: 200, body: { ok: true, available: true, ...opened } };
    } catch (err) {
      console.error('[stt-live] open:', String((err && err.message) || err).slice(0, 160));
      return { status: 503, body: { error: 'تعذّر فتح بث التعرف على الكلام', available: false } };
    }
  }
  if (action === 'stt_chunk') {
    const id = String(body.stream_id || '');
    if (!id) return { status: 400, body: { error: 'stream_id مطلوب' } };
    const audio = body.audio_base64 ? Buffer.from(String(body.audio_base64), 'base64') : null;
    const result = pushLiveAudio(id, audio);
    if (result.missing) return { status: 410, body: { error: 'جلسة البث منتهية', expired: true } };
    return { status: 200, body: { ok: true, ...result } };
  }
  if (action === 'stt_close') {
    const id = String(body.stream_id || '');
    if (!id) return { status: 400, body: { error: 'stream_id مطلوب' } };
    const result = closeLiveStream(id);
    if (result.missing) return { status: 200, body: { ok: true, text: '', expired: true } };
    return { status: 200, body: { ok: true, ...result } };
  }
  return null;
}

export default {
  liveSttAvailable,
  openLiveStream,
  pushLiveAudio,
  readLiveResults,
  closeLiveStream,
  transcribeUtterance,
  handleLiveSttAction,
  activeStreamCount,
};
