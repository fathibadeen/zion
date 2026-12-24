/**
 * POST /api/engine/stt — تحويل مقطع صوتي (PCM16 أحادي) إلى نص عبر Groq Whisper.
 *
 * لماذا: Web Speech API في المتصفح يعتمد خدمة خارجية قد تُحجب (network /
 * service-not-allowed)، ولا يعمل في Firefox. هذا المسار يعطي المكالمة «سمعاً»
 * حقيقياً على الخادم بنفس مزودي المنصة، مع نفس عقد المصادقة.
 *
 * المدخل: { organization_id, audio_base64 (PCM16 LE), sample_rate }.
 * المخرج: { text, confidence, provider, model } — بلا أي مفاتيح.
 */
import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../../engine/api-helpers.js';
import { getPlatformProvider } from '../../engine/providers/platform-providers.js';
import { transcribeUtterance, handleLiveSttAction } from '../../engine/stt-live.js';

const MAX_BYTES = 8 * 1024 * 1024; // ≈ 40 ثانية PCM16 @48k

export default withApi(async (req, res) => {
  if (req.method !== 'POST') throw new ApiError(405, 'استخدم POST');

  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);

  const body = req.body || {};

  /*
   * بث حي (Deepgram Nova-3) — نفس الصلاحيات أعلاه: مستخدم + عضوية شركة.
   * stt_open / stt_chunk / stt_close. المفتاح على الخادم فقط.
   */
  const live = await handleLiveSttAction(String(body.action || ''), body);
  if (live) return res.status(live.status).json(live.body);

  const audioBase64 = String(body.audio_base64 || '');
  if (!audioBase64) throw new ApiError(400, 'مقطع صوتي مطلوب (audio_base64)');

  let pcm;
  try {
    pcm = Buffer.from(audioBase64, 'base64');
  } catch {
    throw new ApiError(400, 'ترميز الصوت غير صالح');
  }
  if (pcm.length > MAX_BYTES) throw new ApiError(413, 'المقطع الصوتي أكبر من الحد المسموح');
  if (pcm.length < 6400) return res.status(200).json({ ok: true, text: '', confidence: 0, reason: 'too_short' });

  const provider = await getPlatformProvider('stt');
  const sampleRate = Number(body.sample_rate) || 48000;
  if (!provider.apiKey && !process.env.GROQ_API_KEY && !process.env.DEEPGRAM_API_KEY) {
    throw new ApiError(503, 'مزود التعرف على الكلام غير مهيأ — أضف مفتاح Deepgram أو Groq', { expose: true, code: 'stt_not_configured' });
  }

  // Deepgram REST أولًا (نص أفضل للهجة الخليجية وبلا تغليف WAV)، ثم Whisper.
  try {
    const result = await transcribeUtterance(pcm, {
      sampleRate,
      language: 'ar',
      sttSettings: { apiKey: provider.apiKey, model: provider.model },
    });
    return res.status(200).json({
      ok: true,
      text: result.text,
      confidence: result.confidence,
      provider: result.provider,
      model: result.model,
      fallback: Boolean(result.fallback),
    });
  } catch (err) {
    throw new ApiError(502, String((err && err.message) || err).slice(0, 180));
  }
});
