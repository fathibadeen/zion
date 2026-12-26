/**
 * Health Check — فحص صحي بلا مصادقة لمراقبة الأجهزة الخارجية (uptime).
 * يقيس زمن استجابة قاعدة البيانات الفعلي ويتحقق من إعداد الخدمات الأساسية.
 * لا يكشف أي قيمة سرية — أعلام نعم/لا فقط. يعيد 503 عند تعطل قاعدة البيانات.
 */
import supabase from './db-client.js';
import { applyCors } from '../engine/cors.js';

export default async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  const started = Date.now();
  let db = 'ok';
  let dbError = null;
  try {
    let query = supabase.from('platform_settings').select('key').limit(1);
    if (typeof query.abortSignal === 'function' && typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      query = query.abortSignal(AbortSignal.timeout(5000));
    }
    const { error } = await query;
    if (error) {
      db = 'error';
      dbError = String(error.message || 'unknown database error').slice(0, 160);
    }
  } catch (e) {
    db = 'error';
    dbError = String((e && e.message) || e).slice(0, 160);
  }
  const dbLatency = Date.now() - started;

  const isWorker = process.env.ZION_WORKER === '1';
  const checks = {
    db: db === 'ok' ? 'ok' : 'error',
    supabase_config: Boolean(serviceKeyPresent() && supabaseUrlPresent()),
    groq_config: Boolean(process.env.GROQ_API_KEY),
    deepgram_config: Boolean(process.env.DEEPGRAM_API_KEY),
    livekit_config: Boolean(process.env.LIVEKIT_URL && process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET),
    encryption_key_config: Boolean(process.env.SAWTI_ENCRYPTION_KEY || process.env.ENCRYPTION_KEY),
    voice_agent_runtime: isWorker ? (process.env.ZION_VOICE_AGENT_RUNTIME === 'cloud' ? 'livekit_cloud' : 'unavailable_in_worker') : 'node_process',
  };
  const ok = checks.db === 'ok' && checks.supabase_config;
  if (!ok) console.error(`[health] db=${db}${dbError ? ` detail=${dbError}` : ''}`);

  res.setHeader('Cache-Control', 'no-store');
  return res.status(ok ? 200 : 503).json({
    ok,
    service: 'zion-voice-platform',
    runtime: isWorker ? 'sites-worker' : 'node',
    db,
    db_latency_ms: dbLatency,
    checks,
    ...(ok ? {} : { error: 'تعذّر الاتصال بقاعدة البيانات حالياً. أعد المحاولة بعد قليل.', code: 'db_unavailable', retryable: true }),
    uptime_check: true,
    at: new Date().toISOString(),
  });
}

function serviceKeyPresent() {
  return Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY);
}
function supabaseUrlPresent() {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL);
}
