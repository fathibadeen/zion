/**
 * تسخين مزود الصوت عند بدء المكالمة.
 *
 * السبب: أول طلب إلى Groq في العملية يدفع TLS handshake + تهيئة النموذج،
 * وقياسنا الحقيقي أظهر 1.85s للطلب البارد مقابل ~0.8s لطلب بعد اتصال مسخّن.
 * طلب واحد قصير («أهلاً») عند فتح الجلسة يجعل أول عبارة حقيقية تدفع زمن
 * التوليد فقط. يُستدعى دائماً بـ`void` — لا يحجب بدء المكالمة ولا يفشلها.
 */
import { getPlatformProvider } from './providers/platform-providers.js';
import { GroqOrpheusTTS, ORPHEUS_SA_MODEL, DEFAULT_VOICE } from './providers/tts.js';

/**
 * @param {string} [voice]
 * @returns {Promise<{ok: boolean, ms?: number, status?: number, reason?: string, error?: string}>}
 */
export async function warmTtsProvider(voice) {
  try {
    const conf = await getPlatformProvider('tts');
    const apiKey = conf.apiKey || process.env.GROQ_API_KEY;
    if (!apiKey) return { ok: false, reason: 'missing-key' };
    const tts = new GroqOrpheusTTS({
      apiKey,
      model: conf.model || ORPHEUS_SA_MODEL,
      voice: voice || DEFAULT_VOICE,
    });
    return await tts.warm();
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error).slice(0, 160) };
  }
}

export default { warmTtsProvider };
