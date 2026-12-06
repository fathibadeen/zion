/**
 * Sawti Voice Engine — نقطة التجميع.
 * خدمة مستقلة عن واجهة المنصة (لا يوجد أي منطق محرك داخل ملفات React).
 */
import { getLLMProvider } from './providers/llm.js';
import { getSTTProvider } from './providers/stt.js';
import { getTTSProvider, ORPHEUS_SA_VOICES, DEFAULT_VOICE } from './providers/tts.js';
import { getVADProvider } from './providers/vad.js';
import { getTelephonyAdapter } from './telephony.js';
import { getPlatformProvider } from './providers/platform-providers.js';

export const ENGINE_VERSION = '1.0.0';

/** تكلفة تقديرية بالريال (أسعار Groq المعلنة + سعر صرف 3.75). */
export const COST_RATES = {
  stt_per_minute: (0.04 / 60) * 3.75,
  tts_per_character: (40 / 1e6) * 3.75,
  llm_per_token: (0.6 / 1e6) * 3.75,
  telephony_per_minute: 0.12 * 3.75,
};

export function groqConfigured() {
  return Boolean(process.env.GROQ_API_KEY);
}

/**
 * تحديد وضع المحرك من المزودين المهيّئين فعلياً (ai_providers) — لا من متغير البيئة وحده.
 * يعيد الحالة الحقيقية لكل فئة + قائمة النواقص بأخطاء واضحة (بدون كشف المفاتيح).
 */
export async function resolveEngineStatus() {
  const [stt, llm, tts] = await Promise.all([getPlatformProvider('stt'), getPlatformProvider('llm'), getPlatformProvider('tts')]);
  const wrap = (conf, label) => ({
    category: conf.category,
    configured: Boolean(conf.isActive && conf.hasKey),
    provider: conf.provider,
    name: conf.name,
    model: conf.model,
    status: conf.status,
    key_masked: conf.keyMasked,
    error: conf.error,
    note: conf.isActive && conf.hasKey
      ? `${label} متصل بمفتاح مهيّأ (${conf.keyMasked})`
      : conf.hasKey
      ? `${label}: المفتاح موجود لكن المزود غير مفعّل من لوحة الإدارة`
      : `${label}: لا يوجد مفتاح مهيّأ — أضِفه من لوحة الإدارة ← مزودو AI`,
  });
  const providers = { stt: wrap(stt, 'STT'), llm: wrap(llm, 'LLM'), tts: wrap(tts, 'TTS') };
  const envKey = Boolean(process.env.GROQ_API_KEY);
  const core = [providers.llm, providers.stt, providers.tts];
  const ready = core.filter((c) => c.configured).length;
  const mode = ready === 3 ? 'production' : ready > 0 ? 'partial' : envKey ? 'production' : 'simulation';
  const missing = core.filter((c) => !c.configured).map((c) => c.note);
  return {
    mode,
    groq_configured: envKey || core.some((c) => c.configured),
    env_key: envKey,
    providers,
    missing,
    summary:
      mode === 'production'
        ? 'المحرك متصل فعلياً بمزودي Groq (LLM + STT + TTS) بمفاتيح مهيّأة'
        : mode === 'partial'
        ? `اتصال جزئي — ${ready} من 3 مزودين مهيّئين: ${missing.join(' · ')}`
        : 'لا توجد مفاتيح مزودين مهيّأة — الوكيل يعمل بالمحاكاة المحلية (وليس اتصالاً حقيقياً)',
  };
}

export function describeEngine(modeOverride) {
  return {
    name: 'Sawti Voice Engine',
    version: ENGINE_VERSION,
    mode: modeOverride || (groqConfigured() ? 'production' : 'simulation'),
    groq_configured: groqConfigured(),
    pipeline: [
      'المتصل → SIP Provider → Asterisk/PJSIP',
      'ARI Call Controller → External Media (WebSocket, slin16)',
      'Sawti Voice Engine → VAD → معالجة الصوت (µ-law→WAV 16kHz)',
      'STT (Groq Whisper Large V3 Turbo) → Conversation Manager',
      'LLM (Groq) + معرفة الشركة → Response Chunker (≤200 حرف)',
      'TTS (Groq Orpheus Arabic Saudi) → طابور تشغيل → Asterisk → المتصل',
    ],
    capabilities: {
      barge_in: true,
      transfer_to_human: true,
      sentence_level_streaming: true,
      // بث حقيقي للرموز عبر SSE (api/engine/stream) — والصوت يبقى تركيباً مقسّماً
      // لأن Orpheus العربية السعودية لا تقدّم بثاً صوتياً أصلياً وحدّها 200 حرف.
      token_streaming: true,
      chunked_tts_streaming: true,
      streaming_stt: 'deepgram (محوّل جاهز — يُختبر بمقبس وهمي)',
      multi_tenant: true,
      call_recording: true,
    },
    asterisk: {
      channel: 'PJSIP',
      control: 'ARI (Stasis app: sawti-engine)',
      media: 'External Media over WebSocket — format slin16/16000Hz',
      compatibility: 'Asterisk 20+ مع chan_websocket وExternal Media',
    },
    providers: {
      stt: 'Groq Whisper Large V3 Turbo',
      llm: 'Groq (openai/gpt-oss-120b)',
      tts: 'Groq Orpheus Arabic Saudi (canopylabs/orpheus-arabic-saudi)',
      tts_voices: ORPHEUS_SA_VOICES.map((v) => v.id),
      default_voice: DEFAULT_VOICE,
      vad: 'Silero VAD / WebRTC VAD',
    },
  };
}

/** يبني مجموعة المزودين من إعدادات الشركة — كلها قابلة للتبديل. */
export function createProviders(providerSettings = []) {
  const byCategory = {};
  for (const row of providerSettings || []) byCategory[row.category] = row;
  return {
    stt: getSTTProvider(byCategory.stt || {}),
    llm: getLLMProvider(byCategory.llm || {}),
    tts: getTTSProvider(byCategory.tts || {}),
    vad: getVADProvider((byCategory.vad || {}).provider || 'silero'),
    telephony: getTelephonyAdapter((byCategory.telephony || {}).config || {}),
  };
}

export async function providersHealth(providerSettings = []) {
  // حالة حقيقية للمزودين المهيّئين فعلياً (ai_providers) + حراسة آمنة لكل فئة
  const engineStatus = await resolveEngineStatus();
  const entries = [];
  for (const key of ['stt', 'llm', 'tts', 'vad', 'telephony']) {
    const conf = engineStatus.providers[key];
    if (conf) {
      entries.push([key, { provider: conf.provider, model: conf.model, status: conf.configured ? (conf.status || 'ready') : conf.status, configured: conf.configured, note: conf.note }]);
      continue;
    }
    const row = (providerSettings || []).find((s) => s.category === key) || {};
    entries.push([key, { provider: row.provider || null, model: row.model || null, status: row.is_active === false ? 'disabled' : 'not_configured', note: 'فئة بدون فحص خارجي — مهيّأة على مستوى الشركة' }]);
  }
  return Object.fromEntries(entries);
}

export default { describeEngine, createProviders, providersHealth, resolveEngineStatus, COST_RATES, ENGINE_VERSION };
