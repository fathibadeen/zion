/**
 * Health Check — فحص صحي خفيف بلا مصادقة لمراقبة الأجهزة الخارجية (uptime).
 * يقيس زمن استجابة قاعدة البيانات الفعلي ويقول الحقيقة فقط.
 */
import supabase from './db-client.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const started = Date.now();
  let db = 'ok';
  try {
    await supabase.from('platform_settings').select('key').limit(1);
  } catch (e) {
    db = 'error: ' + String(e.message).slice(0, 80);
  }
  const dbLatency = Date.now() - started;
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).json({
    ok: db === 'ok',
    service: 'sawti-voice-platform',
    db,
    db_latency_ms: dbLatency,
    uptime_check: true,
    at: new Date().toISOString(),
  });
}
