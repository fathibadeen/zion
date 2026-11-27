import supabase from './db-client.js';
/**
 * أصوات الوكلاء — مرتبطة بالمزودين المهيّئين فعلياً (ai_providers)
 * GET  ?organization_id → الأصوات المتاحة + حالة مزود TTS ومزود STT (مقنّنة، بدون كشف المفاتيح)
 * POST { organization_id, text, voice_id } → معاينة صوتية حقيقية عبر مزود TTS المهيّأ
 * التمييز الصريح: مفاتيح STT (التعرف على الكلام) منفصلة عن مفاتيح TTS (توليد الصوت).
 */
import { withApi, requireUser, requireMembership, getOrgId, ApiError, audit } from '../engine/api-helpers.js';
import { getPlatformProvider } from '../engine/providers/platform-providers.js';
import { ORPHEUS_SA_VOICES, DEFAULT_VOICE, ORPHEUS_SA_MODEL, GroqOrpheusTTS } from '../engine/providers/tts.js';
import { splitIntoSentences } from '../engine/chunker.js';
import { describeEngine } from '../engine/index.js';

export default withApi(async (req, res) => {
  // Website Call Widget: مسار عام بلا مصادقة — يُستنتج من رمز القناة (widget)
  if (req.method === 'POST' && req.body && req.body.token && !req.body.organization_id) {
    const body = req.body;
    const { data: channel } = await supabase
      .from('whatsapp_channels')
      .select('organization_id, assigned_agent_id, ai_enabled, provider')
      .eq('verify_token', String(body.token))
      .eq('provider', 'website')
      .maybeSingle();
    if (!channel || channel.ai_enabled === false) throw new ApiError(403, 'رمز الويدجت غير صالح');
    const { data: agent } = channel.assigned_agent_id
      ? await supabase.from('agents').select('voice_id, status').eq('id', channel.assigned_agent_id).maybeSingle()
      : { data: null };
    if (!agent || agent.status !== 'published') throw new ApiError(409, 'لا يوجد وكيل منشور مرتبط بالويدجت');
    const text = String(body.text || '').trim();
    if (!text) throw new ApiError(400, 'نص مطلوب');
    const voiceId = ORPHEUS_SA_VOICES.some((v) => v.id === agent.voice_id) ? agent.voice_id : DEFAULT_VOICE;
    const tts = await getPlatformProvider('tts');
    if (!tts.hasKey || !tts.isActive) throw new ApiError(400, 'لا يوجد مفتاح TTS مهيّأ — اطلب من إدارة المنصة تهيئته');
    const provider = new GroqOrpheusTTS({ apiKey: tts.apiKey, model: tts.model || ORPHEUS_SA_MODEL, voice: voiceId });
    try {
      const result = await provider.synthesize(text, { voice: voiceId });
      if (!result || !result.audio || !result.audio.length) throw new ApiError(502, 'استجابة المزود فارغة');
      return res.status(200).json({ ok: true, audio_base64: result.audio.toString('base64'), format: result.format || 'wav', voice: voiceId, provider: tts.provider, via: 'widget' });
    } catch (err) {
      throw new ApiError(502, String(err.message || err).slice(0, 180));
    }
  }

  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);

  /* ------------------------------ الحالة والأصوات ------------------------------ */
  if (req.method === 'GET') {
    const [tts, stt] = await Promise.all([getPlatformProvider('tts'), getPlatformProvider('stt')]);
    const providerReady = Boolean(tts.isActive && tts.hasKey);
    return res.status(200).json({
      voices: ORPHEUS_SA_VOICES.map((v) => ({ ...v, testable: providerReady })),
      default_voice: DEFAULT_VOICE,
      tts: {
        configured: providerReady,
        status: tts.status,
        provider: tts.provider,
        name: tts.name,
        model: tts.model || ORPHEUS_SA_MODEL,
        is_default: tts.isDefault,
        is_active: tts.isActive,
        key_masked: tts.keyMasked,
        has_key: tts.hasKey,
        error: tts.error,
        note: providerReady
          ? 'مزود توليد الصوت مهيّأ بمفتاح خاص — المعاينة تعمل من خلاله فعلياً'
          : tts.hasKey
          ? 'المزود غير مفعّل من لوحة الإدارة'
          : 'لا يوجد مفتاح TTS مهيّأ — اطلب من إدارة المنصة إضافته من لوحة الإدارة ← مزودو AI (فئة TTS)',
      },
      stt: {
        configured: Boolean(stt.isActive && stt.hasKey),
        status: stt.status,
        provider: stt.provider,
        name: stt.name,
        model: stt.model,
        is_default: stt.isDefault,
        is_active: stt.isActive,
        key_masked: stt.keyMasked,
        has_key: stt.hasKey,
        error: stt.error,
        note: 'مفتاح مستقل لمزود التعرف على الكلام (STT) — مختلف تماماً عن مفتاح توليد الصوت (TTS)',
      },
      engine_mode: process.env.GROQ_API_KEY || tts.hasKey ? 'production' : 'simulation',
    });
  }

  /* --------------------------- معاينة صوتية عبر المزود --------------------------- */
  if (req.method === 'POST') {
    const body = req.body || {};
    const text = String(body.text || '').trim();
    if (!text) throw new ApiError(400, 'اكتب نص المعاينة أولاً');

    if (text.length > 200) throw new ApiError(400, 'النص أطول من 200 حرف — حد الجملة الواحدة لدى Orpheus');
    const voiceId = ORPHEUS_SA_VOICES.some((v) => v.id === body.voice_id) ? body.voice_id : DEFAULT_VOICE;

    const tts = await getPlatformProvider('tts');
    if (!tts.isActive) throw new ApiError(400, 'مزود توليد الصوت معطّل من لوحة الإدارة — فعّله أولاً');
    if (!tts.hasKey) {
      throw new ApiError(400, 'لا يوجد مفتاح TTS مهيّأ بعد — أضِف مفتاح مزود توليد الصوت من لوحة الإدارة ← مزودو AI (فئة TTS). مفتاح STT الخاص بالتعرف على الكلام لا يُستخدم للتوليد');
    }

    const provider = new GroqOrpheusTTS({ apiKey: tts.apiKey, model: tts.model || ORPHEUS_SA_MODEL, voice: voiceId });
    try {
      const result = await provider.synthesize(text, { voice: voiceId });
      if (!result || !result.audio || !result.audio.length) {
        throw new ApiError(502, 'استجابة المزود فارغة — أعد المحاولة أو تحقق من المفتاح');
      }
      return res.status(200).json({
        ok: true,
        audio_base64: result.audio.toString('base64'),
        format: result.format || 'wav',
        bytes: result.audio.length,
        provider: tts.provider,
        model: tts.model || ORPHEUS_SA_MODEL,
        voice: voiceId,
        sentences: splitIntoSentences(text, 200).length,
        message: `تم توليد المعاينة عبر ${tts.name} بمفتاح ${tts.keyMasked} — المفتاح يبقى مشفّراً في الخادم`,
      });
    } catch (err) {
      const msg = String(err.message || '');
      const friendly = msg.includes('401') || /invalid.*key|unauthorized/i.test(msg)
        ? 'المفتاح المُهيّأ رفضه مزود توليد الصوت (401) — راجع صحته من لوحة الإدارة ← مزودو AI ثم «فحص»'
        : msg.includes('429')
        ? 'تم تجاوز حد الطلبات لدى المزود — انتظر قليلاً وأعد المحاولة'
        : `تعذر توليد الصوت من المزود: ${msg.slice(0, 160)}`;
      throw new ApiError(502, friendly);
    }
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
