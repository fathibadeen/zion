/**
 * STT Provider Interface — قابلة للاستبدال بمزود بث فوري لاحقاً.
 * الافتراضي: Groq Whisper Large V3 Turbo (تحويل مقاطع صوتية).
 * ملاحظة معمارية: واجهة Whisper الحالية تعمل على مقاطع (utterance) وليست
 * بثاً نصياً حياً — لذلك كل المقاطع تُجمّع عبر VAD ثم تُحوّل دفعة واحدة.
 */
import { ensureSttAudio } from '../audio.js';

export const GROQ_STT_MODEL = 'whisper-large-v3-turbo';

export class STTProvider {
  get name() { return 'stt-base'; }
  get model() { return null; }
  /** @returns {Promise<{text: string, confidence: number}>} */
  async transcribe(audio, options = {}) { throw new Error('STTProvider.transcribe غير منفذ'); }
  async health() { return { provider: this.name, model: this.model, status: 'unknown' }; }
}

export class GroqWhisperSTT extends STTProvider {
  constructor({ apiKey, model = GROQ_STT_MODEL, baseUrl = 'https://api.groq.com/openai/v1' } = {}) {
    super();
    this.apiKey = apiKey;
    this.model_ = model;
    this.baseUrl = baseUrl;
  }
  get name() { return 'groq'; }
  get model() { return this.model_; }

  async transcribe(audio, { language = 'ar', prompt, inputFormat = 'mulaw', inputRate = 8000 } = {}) {
    const prepared = Buffer.isBuffer(audio) ? ensureSttAudio(audio, { inputFormat, inputRate }) : { wav: audio };
    const form = new FormData();
    form.append('file', new Blob([prepared.wav], { type: 'audio/wav' }), 'utterance.wav');
    form.append('model', this.model_);
    form.append('language', language);
    form.append('response_format', 'verbose_json');
    if (prompt) form.append('prompt', prompt);
    const res = await fetch(`${this.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}` },
      body: form,
    });
    if (!res.ok) {
      const detail = (await res.text()).replace(/\s+/g, ' ').slice(0, 180);
      throw new Error(`Groq STT ${res.status}: ${detail || 'لا توجد تفاصيل'}`);
    }
    const data = await res.json();
    return { text: (data.text || '').trim(), confidence: data.segments && data.segments[0] ? Number(data.segments[0].avg_logprob || 0) : 0.92 };
  }

  async health() {
    return { provider: this.name, model: this.model_, status: this.apiKey ? 'ready' : 'missing-key' };
  }
}

/**
 * SimulatedSTT — يستخدم في وضع المحاكاة (اختبار المتصفح حيث يصل النص مباشرة
 * من Web Speech API أو من الإدخال النصي). يسجّل نفس أحداث وأعباء STT.
 */
export class SimulatedSTT extends STTProvider {
  get name() { return 'groq-simulated'; }
  get model() { return GROQ_STT_MODEL; }
  async transcribe(audio, options = {}) {
    if (options.text) return { text: options.text, confidence: 0.93 };
    return { text: '', confidence: 0 };
  }
  async health() { return { provider: this.name, model: this.model, status: 'simulated' }; }
}

export function getSTTProvider(settings = {}) {
  // مفتاح STT مستقل — يُقرأ من المزود المهيّأ (ai_providers) أو من متغير البيئة
  const apiKey = settings.api_key || process.env.GROQ_API_KEY;
  const model = settings.model || GROQ_STT_MODEL;
  if (apiKey) return new GroqWhisperSTT({ apiKey, model });
  return new SimulatedSTT();
}

/** تقدير مدة الكلام بالثواني من طول النص (متوسط 13 حرفاً/ثانية بالعربية). */
export function estimateSpeechSeconds(text) {
  const len = String(text || '').trim().length;
  return Math.min(45, Math.max(0.8, len / 13));
}

export default { STTProvider, GroqWhisperSTT, SimulatedSTT, getSTTProvider, estimateSpeechSeconds, GROQ_STT_MODEL };
