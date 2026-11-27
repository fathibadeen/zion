/**
 * Sync API — المزامنة اليدوية والسجل:
 *  POST ?action=now&connection_id=… : مزامنة يدوية الآن (Sync Now)
 *  GET  ?action=jobs&connection_id=… : تاريخ المزامنة (نجاح/فشل/إحصاءات)
 *  GET  ?action=records&entity_type=…&needs_review=… : السجلات الموحدة والتعارضات
 *  POST ?action=retry&job_id=…        : إعادة محاولة مهمة فاشلة بأمان
 */
import supabase from '../db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../../engine/api-helpers.js';
import { runConnectionSync, nextSyncAt, SYNC_DEFAULTS } from '../../engine/integrations/sync-engine.js';
import { decryptSecret } from '../../engine/admin-auth.js';

async function loadConnection(id, organizationId) {
  const { data } = await supabase
    .from('integration_connections').select('*').eq('id', id).eq('organization_id', organizationId).maybeSingle();
  if (!data) throw new ApiError(404, 'الاتصال غير موجود في شركتك');
  // فك تشفير بيانات الاعتماد داخل الخادم فقط — المحرك يحتاجها للمزوّدين الحقيقيين
  let credentials = {};
  try { credentials = data.credentials_encrypted ? JSON.parse(decryptSecret(data.credentials_encrypted) || '{}') : {}; } catch { /* فك فاشل */ }
  return { ...data, credentials };
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);
  const action = req.query.action;

  if (req.method === 'POST') {
    /* مزامنة الآن — يدوية */
    if (action === 'now') {
      const connection = await loadConnection(req.body?.connection_id, organizationId);
      const out = await runConnectionSync({
        supabase, connection, organizationId, trigger: 'manual', actorEmail: authUser.email,
      });
      return res.status(out.ok ? 200 : (out.code === 'job_locked' ? 200 : 400)).json(out);
    }

    /* إعادة محاولة مهمة فاشلة بأمان — تكمل من نقطة التفتيش */
    if (action === 'retry') {
      const { data: job } = await supabase
        .from('integration_sync_jobs').select('id, connection_id, status')
        .eq('id', req.body?.job_id).eq('organization_id', organizationId).maybeSingle();
      if (!job) throw new ApiError(404, 'المهمة غير موجودة في شركتك');
      if (job.status !== 'failed') return res.status(400).json({ error: 'إعادة المحاولة متاحة للمهام الفاشلة فقط' });
      await supabase.from('integration_sync_jobs').update({ status: 'retry_scheduled', error: null }).eq('id', job.id);
      const connection = await loadConnection(job.connection_id, organizationId);
      const out = await runConnectionSync({ supabase, connection, organizationId, trigger: 'retry', actorEmail: authUser.email });
      return res.status(out.ok ? 200 : 400).json(out);
    }
    return res.status(400).json({ error: 'إجراء غير معروف' });
  }

  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  /* تاريخ المزامنة لكل اتصال (أو الكل) */
  if (action === 'jobs') {
    let q = supabase.from('integration_sync_jobs').select('*')
      .eq('organization_id', organizationId)
      .order('started_at', { ascending: false }).limit(50);
    if (req.query.connection_id) q = q.eq('connection_id', req.query.connection_id);
    const { data, error } = await q;
    if (error) throw new ApiError(500, 'تعذر تحميل تاريخ المزامنة');
    return res.status(200).json({
      jobs: (data || []).map((j) => ({
        id: j.id, connection_id: j.connection_id, status: j.status, trigger: j.trigger,
        started_at: j.started_at, finished_at: j.finished_at, duration_ms: (j.stats || {}).duration_ms || null,
        error: j.error, stats: j.stats, checkpoint: j.checkpoint, started_by: j.started_by,
      })),
    });
  }

  /* السجلات الموحدة — مع التعارضات المحتاجة مراجعة */
  if (action === 'records') {
    let q = supabase.from('logistics_records').select('*')
      .eq('organization_id', organizationId)
      .order('synchronized_at', { ascending: false }).limit(100);
    if (req.query.entity_type) q = q.eq('entity_type', req.query.entity_type);
    if (req.query.connection_id) q = q.eq('connection_id', req.query.connection_id);
    if (req.query.needs_review === 'true') q = q.eq('needs_review', true);
    const { data, error } = await q;
    if (error) throw new ApiError(500, 'تعذر تحميل السجلات');
    return res.status(200).json({ records: data || [] });
  }

  if (action === 'overview') {
    const [{ data: conns }, { data: jobs }, { data: records }] = await Promise.all([
      supabase.from('integration_connections').select('id, provider, name, status, config').eq('organization_id', organizationId).order('id'),
      supabase.from('integration_sync_jobs').select('id, connection_id, status, started_at, stats').eq('organization_id', organizationId).order('started_at', { ascending: false }).limit(200),
      supabase.from('logistics_records').select('id, entity_type, needs_review, write_state, origin').eq('organization_id', organizationId),
    ]);
    const byStatus = {};
    for (const j of jobs || []) byStatus[j.status] = (byStatus[j.status] || 0) + 1;
    const decorate = (c) => ({ ...c,
      permissions: (c.config || {})._meta?.permissions || [],
      last_sync_at: (c.config || {})._meta?.last_sync_at || null,
      next_sync_at: (c.config || {})._meta?.next_sync_at || null,
      last_sync_status: (c.config || {})._meta?.last_sync_status || null,
      last_error: (c.config || {})._meta?.last_error || null,
      sync_interval_minutes: (c.config || {})._meta?.interval_minutes || 15,
    });
    return res.status(200).json({
      connections: (conns || []).map(decorate),
      summary: {
        connections_total: (conns || []).length,
        connections_enabled: (conns || []).filter((c) => c.status === 'enabled').length,
        records_total: (records || []).length,
        needs_review: (records || []).filter((r) => r.needs_review).length,
        pending_writes: (records || []).filter((r) => r.write_state === 'pending').length,
        jobs_total: (jobs || []).length,
        jobs_by_status: byStatus,
        default_interval_minutes: SYNC_DEFAULTS.intervalMinutes,
        next_syncs: (conns || []).filter((c) => c.status === 'enabled' && c.next_sync_at).map((c) => ({ id: c.id, name: c.name, next_sync_at: c.next_sync_at })),
      },
    });
  }

  return res.status(400).json({ error: 'إجراء غير معروف' });
});
