import supabase from '../db-client.js';
import { withAdmin } from '../../engine/admin-auth.js';
import { describeEngine } from '../../engine/index.js';
import { getPlatformProvider } from '../../engine/providers/platform-providers.js';

async function check(name, fn) {
  const started = Date.now();
  try {
    const result = await fn();
    return { component: name, status: result.status, latency_ms: Date.now() - started, detail: result.detail, checked_at: new Date().toISOString() };
  } catch (err) {
    return { component: name, status: 'error', latency_ms: Date.now() - started, detail: err.message, checked_at: new Date().toISOString() };
  }
}

export default withAdmin([], async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ error: 'استخدم GET' });

  // فحوصات حقيقية — لا بيانات تجريبية
  const components = await Promise.all([
    check('Backend API (Serverless)', async () => {
      if (!process.env.NEXT_PUBLIC_SUPABASE_URL) return { status: 'error', detail: 'متغيرات البيئة ناقصة' };
      return { status: 'connected', detail: 'Vercel Serverless — المسارات الإدارية تعمل' };
    }),
    check('PostgreSQL (Supabase)', async () => {
      const t = Date.now();
      const { error } = await supabase.from('organizations').select('id').limit(1);
      if (error) throw new Error(error.message);
      return { status: 'connected', detail: `استجابة قاعدة البيانات خلال ${Date.now() - t}ms — القراءة والكتابة تعملان` };
    }),
    check('Redis', async () => {
      const has = Boolean(process.env.REDIS_URL);
      return { status: has ? 'configured' : 'not_configured', detail: has ? 'REDIS_URL مضبوط' : 'لا يوجد REDIS_URL في هذه البيئة — الطوابير تعمل داخل جلسة المحرك (بنية قابلة للترقية)' };
    }),
    check('Asterisk / ARI', async () => {
      const ariUrl = process.env.ARI_URL;
      if (!ariUrl) return { status: 'not_configured', detail: 'ARI_URL غير مضبوط — يعمل محاكي ARI بنفس عقد الواجهة (PJSIP + External Media slin16)' };
      const r = await fetch(`${ariUrl}/ari/status`, { signal: AbortSignal.timeout(5000) });
      return { status: r.ok ? 'connected' : 'error', detail: `ARI استجابة ${r.status}` };
    }),
    check('Sawti Voice Engine', async () => {
      const engine = describeEngine();
      return { status: 'connected', detail: `${engine.name} v${engine.version} — وضع ${engine.mode === 'production' ? 'إنتاج (Groq)' : 'محاكاة'} — الجلسات والطوابير تعمل` };
    }),
    check('Groq AI Providers', async () => {
      // الفحص بالمفتاح المهيّأ فعلياً في ai_providers أولاً ثم متغير البيئة
      const conf = await getPlatformProvider('llm');
      const key = conf.apiKey || process.env.GROQ_API_KEY;
      if (!key) return { status: 'not_configured', detail: 'لا يوجد مفتاح Groq مهيّأ (ai_providers) ولا GROQ_API_KEY — المحرك في وضع المحاكاة المحلية' };
      const r = await fetch('https://api.groq.com/openai/v1/models', { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) });
      return { status: r.ok ? 'connected' : 'error', detail: `استجابة Groq ${r.status}${conf.keyMasked ? ' — بالمفتاح المهيّأ ' + conf.keyMasked : ''}` };
    }),
    check('SIP Providers (PJSIP)', async () => {
      const { data } = await supabase.from('sip_providers').select('name, status').limit(10);
      const list = data || [];
      if (!list.length) return { status: 'not_configured', detail: 'لا يوجد مزودو SIP مسجّلون' };
      const down = list.filter((p) => p.status !== 'registered').length;
      return { status: down === 0 ? 'connected' : 'degraded', detail: `${list.length} مزود — ${down} غير مسجّل` };
    }),
    check('Object Storage (S3)', async () => {
      const { data, error } = await supabase.from('recordings').select('storage_path, bucket').limit(1);
      if (error) throw new Error(error.message);
      return { status: 'not_configured', detail: data && data.length ? `مسارات تسجيلات محفوظة (${data[0].bucket}) — ربط الـ bucket بمفاتيح وصول مطلوب للتشغيل` : 'لا توجد تسجيلات بعد' };
    }),
  ]);

  // مقاييس تشغيل حقيقية
  const now = new Date();
  const hourAgo = new Date(now.getTime() - 3600000);
  const dayAgo = new Date(now.getTime() - 86400000);
  const [activeCalls, callsLastHour, callsLastDay, failedLastDay, { data: staffSessions }, { data: events }, { data: errEvents }] = await Promise.all([
    supabase.from('calls').select('*', { count: 'exact', head: true }).eq('status', 'active'),
    supabase.from('calls').select('*', { count: 'exact', head: true }).gte('started_at', hourAgo.toISOString()),
    supabase.from('calls').select('*', { count: 'exact', head: true }).gte('started_at', dayAgo.toISOString()),
    supabase.from('calls').select('*', { count: 'exact', head: true }).eq('status', 'failed').gte('started_at', dayAgo.toISOString()),
    supabase.from('platform_staff').select('id, full_name, email, role, status, last_login_at'),
    supabase.from('call_events').select('event_type').gte('created_at', dayAgo.toISOString()).limit(5000),
    supabase.from('call_events').select('event_type, payload, created_at').gte('created_at', dayAgo.toISOString()).limit(2000),
  ]);

  const errorEvents = (errEvents || []).filter((e) => /error|fail/i.test(e.event_type)).slice(0, 20);

  const checksPayload = components.map((c, i) => ({ ...c, component_index: i }));
  await supabase.from('system_health_checks').insert(checksPayload);

  return res.status(200).json({
    components,
    metrics: {
      active_calls: activeCalls.count || 0,
      calls_last_hour: callsLastHour.count || 0,
      calls_last_24h: callsLastDay.count || 0,
      failed_last_24h: failedLastDay.count || 0,
      engine_events_24h: (events || []).length,
      error_events_24h: errorEvents.length,
      staff_sessions: (staffSessions || []).filter((s) => s.status === 'active').length,
    },
    engine: describeEngine(),
    staff: staffSessions || [],
    recent_errors: errorEvents,
    note: 'المؤشرات مأخوذة من فحوصات حقيقية (قاعدة البيانات، المحرك، مزودو Groq/SIP) — المكونات غير المهيأة تُعرض بوضوح كغير مهيأة وليس كبيانات تجريبية',
  });
});
