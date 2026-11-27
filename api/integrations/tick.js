/**
 * Logs + Tick API.
 *  GET /api/integrations/logs : سجلات التكامل (info/warn/error) — بلا أسرار
 *  GET|POST /api/integrations/tick : نبضة المجدول — يستدعيها vercel.json cron كل 15 دقيقة
 *    محمية بمفتاح CRON_SECRET (إن ضُبط) — وإلا ترفض التنفيذ.
 */
import supabase from '../db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../../engine/api-helpers.js';
import { runDueConnections } from '../../engine/integrations/sync-engine.js';

export default withApi(async (req, res) => {
  const url = String(req.url || '');

  /* ------------------------------ سجلات التكامل ------------------------------ */
  if (url.includes('/logs')) {
    if (req.method !== 'GET') return res.status(405).json({ error: 'استخدم GET' });
    const authUser = await requireUser(req);
    const organizationId = getOrgId(req);
    await requireMembership(authUser, organizationId);
    let q = supabase.from('integration_logs_v2').select('*')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: false }).limit(150);
    if (req.query.level) q = q.eq('level', req.query.level);
    if (req.query.connection_id) q = q.eq('connection_id', req.query.connection_id);
    const { data, error } = await q;
    if (error) throw new ApiError(500, 'تعذر تحميل السجلات');
    return res.status(200).json({ logs: data || [] });
  }

  /* ------------------------------ نبضة المجدول ------------------------------ */
  if (url.includes('/tick')) {
    const secret = process.env.CRON_SECRET;
    if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
    if (secret) {
      const provided = req.headers['x-cron-secret'] || req.query.secret;
      if (provided !== secret) return res.status(401).json({ error: 'مفتاح المجدول غير صحيح' });
    } else {
      // بلا مفتاح: يسمح فقط لمالك الجلسة (استدعاء يدوي من الواجهة)
      const authUser = await requireUser(req);
      const organizationId = getOrgId(req);
      await requireMembership(authUser, organizationId);
    }
    const started = Date.now();
    const out = await runDueConnections({ supabase });
    return res.status(200).json({ ok: true, tick: true, duration_ms: Date.now() - started, ...out });
  }

  return res.status(404).json({ error: 'المسار غير موجود' });
});
