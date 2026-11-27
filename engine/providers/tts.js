/**
 * TTS Provider Interface — Groq Orpheus Arabic Saudi (canopylabs/orpheus-arabic-saudi).
 * الأصوات الستة المتاحة: Abdullah, Fahad, Sultan, Lulwa, Noura, Aisha.
 * العميل الافتراضي: abdullah.
 * مهم: هذا الإصدار لا يقدّم Token Streaming حقيقياً — التشغيل يتم على مستوى
 * الجملة (≤200 حرف) عبر طابور صوت، مع منع تشغيل الردود القديمة بعد المقاطعة.
 */
import { splitIntoSentences } from '../chunker.js';

export const ORPHEUS_SA_MODEL = 'canopylabs/orpheus-arabic-saudi';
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
  constructor({ apiKey, model = ORPHEUS_SA_MODEL, voice = DEFAULT_VOICE, baseUrl = 'https://api.groq.com/openai/v1' } = {}) {
    super();
    this.apiKey = apiKey;
    this.model_ = model;
    this.defaultVoice = voice;
    this.baseUrl = baseUrl;
    this.cache = new Map();
  }
  get name() { return 'groq'; }
  get model() { return this.model_; }

  async synthesize(text, { voice = this.defaultVoice } = {}) {
    const sentence = splitIntoSentences(text, 200)[0] || String(text).slice(0, 200);
    const cacheKey = `${voice}:${sentence}`;
    if (this.cache.has(cacheKey)) return this.cache.get(cacheKey);
    const res = await fetch(`${this.baseUrl}/audio/speech`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: this.model_, voice, input: sentence, response_format: 'wav' }),
    });
    if (!res.ok) {
      const detail = (await res.text()).replace(/\s+/g, ' ').slice(0, 180);
      throw new Error(`Groq TTS ${res.status}: ${detail || 'لا توجد تفاصيل'}`);
    }
    const audio = Buffer.from(await res.arrayBuffer());
    const result = { audio, format: 'wav', mode: 'provider' };
    if (this.cache.size < 500) this.cache.set(cacheKey, result);
    return result;
  }

  async health() {
    return { provider: this.name, model: this.model_, voices: this.voices.length, status: this.apiKey ? 'ready' : 'missing-key' };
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
export default { TTSProvider, GroqOrpheusTTS, PreviewTTS, getTTSProvider, ORPHEUS_SA_VOICES, ORPHEUS_SA_MODEL, DEFAULT_VOICE };
