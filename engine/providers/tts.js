/**
 * TTS Provider Interface — Groq Orpheus Arabic Saudi (canopylabs/orpheus-arabic-saudi).
 * الأصوات الستة المتاحة: Abdullah, Fahad, Sultan, Lulwa, Noura, Aisha.
 * العميل الافتراضي: abdullah.
 * مهم: هذا الإصدار لا يقدّم Token Streaming حقيقياً — التشغيل يتم على مستوى
 * الجملة (≤200 حرف) عبر طابور صوت، مع منع تشغيل الردود القديمة بعد المقاطعة.
 */
import { splitIntoSentences } from '../chunker.js';
import { voiceCache, VoiceCache } from '../voice-cache.js';
import { wavToPcm16 } from '../realtime/orpheus-pipeline.js';
import { RateLimiter, sleep, parseRetryAfterHeader } from '../rate-limit.js';

export const ORPHEUS_SA_MODEL = 'canopylabs/orpheus-arabic-saudi';
/** حد Groq الصلب لكل طلب — لا يمكن تجاوزه مهما كان الطول المطلوب. */
export const ORPHEUS_SA_MAX_CHARS = 200;
/** معدل العينة الافتراضي للصوت الصادر (يُطلب من Groq مباشرة، فلا نعيد أخذ عينات). */
export const ORPHEUS_SA_SAMPLE_RATE = 24000;
export const DEFAULT_VOICE = 'abdullah';
export const ORPHEUS_SA_VOICES = [
  { id: 'abdullah', label: 'عبدالله', gender: 'male', style: 'رسمي ومطمئن', is_default: true },
  { id: 'fahad', label: 'فهد', gender: 'male', style: 'ودود وحيوي' },
  { id: 'sultan', label: 'سلطان', gender: 'male', style: 'عميق وهادئ' },
  { id: 'lulwa', label: 'لولوة', gender: 'female', style: 'لطيفة واحترافية' },
  { id: 'noura', label: 'نورة', gender: 'female', style: 'مرحّبة وواضحة' },
  { id: 'aisha', label: 'عائشة', gender: 'female', style: 'شبابية وسريعة' },
];

export class TTSProvider {
  get name() { return 'tts-base'; }
  get model() { return null; }
  get voices() { return ORPHEUS_SA_VOICES; }
  /** @returns {Promise<{audio: Buffer|null, format: string, mode: string}>} */
  async synthesize(text, options = {}) { throw new Error('TTSProvider.synthesize غير منفذ'); }
  async health() { return { provider: this.name, model: this.model, status: 'unknown' }; }
}

export class GroqOrpheusTTS extends TTSProvider {
  constructor({
    apiKey,
    model = ORPHEUS_SA_MODEL,
    voice = DEFAULT_VOICE,
    baseUrl = 'https://api.groq.com/openai/v1',
    sampleRate = ORPHEUS_SA_SAMPLE_RATE,
    speed = 1,
    cache = voiceCache,
    localCache = true,
    maxConcurrent = Number(process.env.GROQ_TTS_MAX_CONCURRENT) || 2,
  } = {}) {
    super();
    this.apiKey = apiKey;
    this.model_ = model;
    this.defaultVoice = voice;
    this.baseUrl = baseUrl;
    this.sampleRate = Number(sampleRate) || ORPHEUS_SA_SAMPLE_RATE;
    this.speed = Number(speed) > 0 ? Number(speed) : 1;
    this.cache = new Map();
    this.sharedCache = cache;
    // كاش الذاكرة المحلي: يُعطّل في القياس فقط (كي لا يخفي زمن المزود الحقيقي)
    this.localCacheEnabled = localCache !== false;
    // منظم الطلبات: حد Groq هو 100 طلب و1200 توكن في الدقيقة — التزامن الكبير يقتل المكالمة بـ429
    this.limiter = new RateLimiter({ maxConcurrent });
  }
  get name() { return 'groq'; }
  get model() { return this.model_; }
  /** Orpheus على Groq لا يقدّم بثاً — الواجهة صريحة كي يختار المنسّق الخط الصحيح. */
  get supportsStreaming() { return false; }
  get maxChars() { return ORPHEUS_SA_MAX_CHARS; }

  /**
   * توليد صوت مقطع واحد (≤200 حرف).
   * @returns {Promise<{audio: Buffer, format: string, mode: string}>}
   */
  async synthesize(text, { voice = this.defaultVoice, speed } = {}) {
    const sentence = splitIntoSentences(text, ORPHEUS_SA_MAX_CHARS)[0] || String(text).slice(0, ORPHEUS_SA_MAX_CHARS);
    const rate = Number(speed) > 0 ? Number(speed) : this.speed;
    const localKey = `${voice}:${rate}:${this.sampleRate}:${sentence}`;
    if (this.localCacheEnabled && this.cache.has(localKey)) return this.cache.get(localKey);

    // الكاش الدائم: الترحيب والعبارات المتكررة تُشغَّل بلا أي طلب للمزود
    const sharedKey = this.sharedCache
      ? VoiceCache.key({ text: sentence, voice, speed: rate, model: this.model_, sampleRate: this.sampleRate })
      : null;
    const shared = sharedKey ? this.sharedCache.get(sharedKey) : null;
    if (shared) {
      const hit = { audio: shared, format: 'wav', mode: 'cache' };
      this._remember(localKey, hit);
      return hit;
    }

    const payload = {
      model: this.model_,
      voice,
      input: sentence,
      response_format: 'wav',
      // نطلب العينة النهائية من المزود: يوفّر إعادة أخذ عينات ويسرّع فك الترميز
      sample_rate: this.sampleRate,
    };
    if (rate !== 1) payload.speed = rate;
    const res = await this._speech(payload);
    if (!res.ok) {
      const detail = (await res.text()).replace(/\s+/g, ' ').slice(0, 180);
      throw new Error(`Groq TTS ${res.status}: ${detail || 'لا توجد تفاصيل'}`);
    }
    const audio = Buffer.from(await res.arrayBuffer());
    const result = { audio, format: 'wav', mode: 'provider' };
    if (sharedKey && this.sharedCache) this.sharedCache.set(sharedKey, audio);
    this._remember(localKey, result);
    return result;
  }

  /**
   * نفس التوليد مع PCM16 جاهز للتسليم (بلا فك WAV في المتصفح).
   * @returns {Promise<{audio: Buffer, pcm: Buffer, sample_rate: number, format: string, mode: string}>}
   */
  async synthesizePcm(text, opts = {}) {
    const result = await this.synthesize(text, opts);
    if (!result || !result.audio) return result || {};
    const { pcm, sampleRate } = wavToPcm16(result.audio, this.sampleRate);
    return { ...result, pcm, sample_rate: sampleRate };
  }

  /**
   * إرسال طلب صوت داخل منظم المعدل، مع إعادة محاولة واحدة عند 429.
   * لا نرمي الخطأ للمتصل قبل أن نستنفد فرصة الانتظار القصيرة.
   */
  async _speech(payload, attempt = 0) {
    const res = await this.limiter.run(() => fetch(`${this.baseUrl}/audio/speech`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }));
    if (res.status === 429 && attempt < 2) {
      this.limiter.rejected += 1;
      const retryAfter = res.headers.get('retry-after');
      const resetTokens = res.headers.get('x-ratelimit-reset-tokens');
      const waitMs = Math.min(5000, parseRetryAfterHeader(retryAfter, 0) || parseRetryAfterHeader(resetTokens, 700));
      await sleep(waitMs || 700);
      return this._speech(payload, attempt + 1);
    }
    return res;
  }

  /**
   * تسخين الاتصال والمزوّد قبل أول دورة حقيقية بتوليد واحد قصير جداً.
   * يُستدعى عند بدء المكالمة (fire-and-forget): يقصّر أول صوت 0.8–1.5s
   * لأن أول طلب بارد يدفع TLS + تهيئة النموذج، وليس زمن التوليد نفسه.
   */
  async warm() {
    if (!this.apiKey) return { ok: false, reason: 'missing-key' };
    const started = Date.now();
    try {
      const res = await this._speech({
        model: this.model_,
        voice: this.defaultVoice,
        input: 'أهلاً',
        response_format: 'wav',
        sample_rate: this.sampleRate,
      });
      await res.arrayBuffer();
      if (res.ok) this.warmedAt = Date.now();
      return { ok: res.ok, ms: Date.now() - started, status: res.status };
    } catch (error) {
      return { ok: false, ms: Date.now() - started, error: String((error && error.message) || error).slice(0, 120) };
    }
  }

  _remember(key, result) {
    if (!this.localCacheEnabled) return;
    if (this.cache.size >= 500) {
      const oldest = this.cache.keys().next().value;
      if (oldest) this.cache.delete(oldest);
    }
    this.cache.set(key, result);
  }

  async health() {
    return {
      provider: this.name,
      model: this.model_,
      voices: this.voices.length,
      status: this.apiKey ? 'ready' : 'missing-key',
      supports_streaming: this.supportsStreaming,
      sample_rate: this.sampleRate,
      speed: this.speed,
    };
  }
}

/**
 * PreviewTTS — وضع المعاينة: الصوت يُركّب في المتصفح (Web Speech API) بينما
 * يُنتج Groq Orpheus الصوت الإنتاجي في مسار SIP. يحافظ على نفس العقد.
 */
export class PreviewTTS extends TTSProvider {
  get name() { return 'groq-preview'; }
  get model() { return ORPHEUS_SA_MODEL; }
  async synthesize(text, options = {}) {
    return { audio: null, format: 'browser-speech', mode: 'browser-preview', voice: options.voice || this.defaultVoice || DEFAULT_VOICE };
  }
  async health() { return { provider: this.name, model: this.model_, status: 'simulated' }; }
}

export function getTTSProvider(settings = {}) {
  // الأولوية للمفتاح المهيّأ فعلياً في لوحة الإدارة (ai_providers) ثم متغير البيئة
  const apiKey = settings.api_key || process.env.GROQ_API_KEY;
  const model = settings.model || ORPHEUS_SA_MODEL;
  const voice = (settings.config && settings.config.voice) || DEFAULT_VOICE;
  if (apiKey) return new GroqOrpheusTTS({ apiKey, model, voice });
  return new PreviewTTS({ model, voice });
}

export { splitIntoSentences };
export default {
  TTSProvider,
  GroqOrpheusTTS,
  PreviewTTS,
  getTTSProvider,
  ORPHEUS_SA_VOICES,
  ORPHEUS_SA_MODEL,
  ORPHEUS_SA_MAX_CHARS,
  ORPHEUS_SA_SAMPLE_RATE,
  DEFAULT_VOICE,
};
