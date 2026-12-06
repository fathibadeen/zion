/**
 * Cartesia Sonic — محوّل TTS بثّي (اختياري، غير افتراضي).
 *
 * القرار المعماري في ZION: الصوت السعودي (Orpheus) هو الافتراضي لأنه متطلب منتج،
 * وهذا المحوّل موجود لتقييم زمن الوصول فقط، ويُفعَّل عبر VOICE_OUTPUT_PROVIDER=cartesia
 * أو إعداد المزود في ai_providers. لا يستبدل Orpheus تلقائياً ولا يُستخدم إن لم يكن
 * له مفتاح.
 *
 * يعرض واجهتين:
 *  - synthesizeStream(text) → مكرّر مقاطع صوت (PCM) فور وصولها.
 *  - synthesize(text) → يجمع المقطع كاملاً (نفس عقد TTSProvider) ليعمل مع
 *    ChunkedTtsPipeline نفسه بلا تغيير في المحرك.
 */
export const CARTESIA_VERSION = '2025-04-16';
export const CARTESIA_DEFAULT_MODEL = 'sonic-3';
export const CARTESIA_DEFAULT_VOICE = 'a0e99841-438c-4a64-b679-ae501e7d6091';

export class CartesiaStreamingTTS {
  constructor({ apiKey, voiceId = process.env.CARTESIA_VOICE_ID || CARTESIA_DEFAULT_VOICE, model = process.env.CARTESIA_MODEL || CARTESIA_DEFAULT_MODEL, fetchImpl = globalThis.fetch, baseUrl = 'https://api.cartesia.ai' } = {}) {
    this.apiKey = apiKey || process.env.CARTESIA_API_KEY || null;
    this.voiceId = voiceId;
    this.model_ = model;
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl;
    this.firstAudioAt = null;
    this.lastCallAt = null;
  }

  get name() {
    return 'cartesia';
  }
  get model() {
    return this.model_;
  }
  get isConfigured() {
    return Boolean(this.apiKey);
  }

  /** @returns {AsyncGenerator<Buffer>} مقاطع صوت PCM خام 16-bit */
  async *synthesizeStream(text, { signal, sampleRate = 16000 } = {}) {
    if (!this.apiKey) throw new Error('CARTESIA_API_KEY غير مهيّأ');
    const res = await this.fetchImpl(`${this.baseUrl}/tts/bytes`, {
      method: 'POST',
      signal,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Cartesia-Version': CARTESIA_VERSION,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model_id: this.model_,
        transcript: String(text || ''),
        voice: { mode: 'id', id: this.voiceId },
        output_format: { container: 'raw', encoding: 'pcm_s16le', sample_rate: sampleRate },
        language: 'ar',
      }),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 160);
      throw new Error(`Cartesia ${res.status}: ${detail}`);
    }
    if (!res.body) throw new Error('Cartesia: استجابة بلا جسم صوتي');
    this.lastCallAt = new Date().toISOString();
    for await (const chunk of res.body) {
      if (!chunk || !chunk.length) continue;
      if (!this.firstAudioAt) this.firstAudioAt = Date.now();
      yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    }
  }

  /** عقد TTSProvider: يعيد {audio, format, mode} ليعمل مع نفس خط المعالجة. */
  async synthesize(text, { signal } = {}) {
    const parts = [];
    for await (const chunk of this.synthesizeStream(text, { signal })) parts.push(chunk);
    return { audio: Buffer.concat(parts), format: 'pcm_s16le', mode: 'provider', provider: this.name };
  }
}

/** يختار مزوّد الصوت المهيّأ فعلياً — Orpheus يبقى الافتراضي. */
export function resolveTtsProvider({ settings = {}, orpheusFactory } = {}) {
  const preferred = String(settings.provider || process.env.VOICE_OUTPUT_PROVIDER || 'groq').toLowerCase();
  if (preferred === 'cartesia' && (settings.api_key || process.env.CARTESIA_API_KEY)) {
    return new CartesiaStreamingTTS({ apiKey: settings.api_key || process.env.CARTESIA_API_KEY, voiceId: settings.voice || process.env.CARTESIA_VOICE_ID });
  }
  return typeof orpheusFactory === 'function' ? orpheusFactory() : null;
}

export default { CartesiaStreamingTTS, resolveTtsProvider, CARTESIA_DEFAULT_MODEL };
