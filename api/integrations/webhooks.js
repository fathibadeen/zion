/**
 * Outbound Webhooks + إدارة النقاط.
 *  GET  ?action=endpoint&connection_id=…  : نقطة Webhook لاتصال (بلا أسرار)
 *  POST ?action=rotate&connection_id=…     : تدوير السر (يعاد السر الجديد مرة واحدة)
 *  POST ?action=subscribe&…&events=…      : ضبط اشتراكات الأحداث الخارجة + target_url
 *  POST ?action=emit&…&event=…             : إصدار حدث خارجي موقّع (تسليم + تراجع أسّي)
 *  GET  ?action=deliveries&…              : سجل التسليم وحالاته
 *  POST ?action=retry_pending              : نبضة إعادة محاولة المستحق
 */
import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../../engine/api-helpers.js';
import supabase from '../db-client.js';
import { rotateSecret, deliverOutbound, retryPendingDeliveries, WEBHOOK_DEFAULTS } from '../../engine/integrations/webhooks.js';
import { logIntegration } from '../../engine/integrations/sync-engine.js';

async function getEndpoint(supabase, organizationId, connectionId) {
  const { data } = await supabase
    .from('webhook_endpoints_v2').select('*')
    .eq('organization_id', organizationId).eq('connection_id', connectionId)
    .maybeSingle();
  return data || null;
}

async function ownedConnection(supabase, organizationId, connectionId) {
  const { data } = await supabase
    .from('integration_connections').select('id, name, status, config')
    .eq('id', connectionId).eq('organization_id', organizationId).maybeSingle();
  if (!data) throw new ApiError(404, 'الاتصال غير موجود في شركتك');
  return data;
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);
  const action = req.query.action;

  if (req.method === 'GET') {
    /* نقطة Webhook لاتصال — بلا سر أبداً */
    if (action === 'endpoint') {
      const connectionId = req.query.connection_id;
      if (!connectionId) throw new ApiError(400, 'connection_id مطلوب');
      await ownedConnection(supabase, organizationId, connectionId);
      const endpoint = await getEndpoint(supabase, organizationId, connectionId);
      if (!endpoint) return res.status(200).json({ endpoint: null, message: 'لا نقطة Webhook بعد — أنشئها بـ rotate' });
      return res.status(200).json({
        endpoint: {
          id: endpoint.id,
          connection_id: endpoint.connection_id,
          status: endpoint.status,
          events: endpoint.events || [],
          target_url: endpoint.target_url || null,
          secret_version: endpoint.secret_version,
          last_rotated_at: endpoint.last_rotated_at,
          inbound_path: `/api/integrations/webhooks/in?endpoint_id=${endpoint.id}`,
          signature_header: WEBHOOK_DEFAULTS.signatureHeader,
        },
      });
    }

    /* سجل التسليمات */
    if (action === 'deliveries') {
      let q = supabase.from('webhook_events').select('*')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false }).limit(100);
      if (req.query.connection_id) q = q.eq('connection_id', req.query.connection_id);
      if (req.query.direction) q = q.eq('direction', req.query.direction);
      const { data, error } = await q;
      if (error) throw new ApiError(500, 'تعذر تحميل سجل التسليم: ' + error.message);
      return res.status(200).json({
        deliveries: (data || []).map((e) => ({
          id: e.id, direction: e.direction, event_type: e.event_type, status: e.status,
          attempts: e.attempts, response_status: e.response_status, error_message: e.error_message,
          payload: e.payload, event_id: e.event_id, created_at: e.created_at, processed_at: e.processed_at,
        })),
      });
    }
    return res.status(400).json({ error: 'إجراء غير معروف' });
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const body = req.body || {};

  /* إنشاء/تدوير السر — يُعاد السر الجديد مرة واحدة فقط ثم لا يُرى ثانية */
  if (action === 'rotate') {
    const connectionId = body.connection_id;
    if (!connectionId) throw new ApiError(400, 'connection_id مطلوب');
    await ownedConnection(supabase, organizationId, connectionId);
    const out = await rotateSecret(supabase, { organizationId, connectionId });
    await logIntegration(supabase, { organizationId, connectionId, level: 'info', event: 'webhook.secret_rotated', detail: { version: out.secret_version } });
    return res.status(200).json({
      ok: true,
      endpoint_id: out.endpoint_id,
      secret: out.secret,               // يُعرض مرة واحدة فقط
      secret_version: out.secret_version,
      inbound_path: `/api/integrations/webhooks/in/${out.endpoint_id}`,
      message: `أُنشئ/دُوّر السر (v${out.secret_version}) — احفظه الآن، لن يُعرض مجدداً`,
    });
  }

  /* اشتراكات الأحداث الخارجة + عنوان التسليم */
  if (action === 'subscribe') {
    const { connection_id, events = [], target_url } = body;
    if (!connection_id) throw new ApiError(400, 'connection_id مطلوب');
    await ownedConnection(supabase, organizationId, connection_id);
    const endpoint = await getEndpoint(supabase, organizationId, connection_id);
    if (!endpoint) throw new ApiError(400, 'أنشئ نقطة Webhook أولاً (action=rotate)');
    if (target_url && !/^https:\/\//.test(String(target_url))) throw new ApiError(400, 'عنوان التسليم يجب أن يكون HTTPS');
    const { error } = await supabase.from('webhook_endpoints_v2')
      .update({ events: (events || []).filter(Boolean).slice(0, 30), target_url: target_url || endpoint.target_url })
      .eq('id', endpoint.id);
    if (error) throw new ApiError(500, 'تعذر ضبط الاشتراكات');
    await logIntegration(supabase, { organizationId, connectionId: connection_id, level: 'info', event: 'webhook.subscribed', detail: { events: events?.length || 0, target: Boolean(target_url) } });
    return res.status(200).json({ ok: true, message: `ضُبطت الاشتراكات: ${(events || []).join('، ') || '—'}` });
  }

  /* إصدار حدث خارجي — تسليم فوري + إعادة محاولة تلقائية عند الفشل */
  if (action === 'emit') {
    const { connection_id, event: eventType = 'record.updated', payload = {} } = body;
    if (!connection_id) throw new ApiError(400, 'connection_id مطلوب');
    await ownedConnection(supabase, organizationId, connection_id);
    const endpoint = await getEndpoint(supabase, organizationId, connection_id);
    if (!endpoint?.target_url) throw new ApiError(400, 'لا عنوان تسليم مضبوط — استخدم action=subscribe أولاً');
    if ((endpoint.events || []).length && !(endpoint.events || []).includes(eventType)) {
      throw new ApiError(400, `الحدث ${eventType} غير مشترك لهذه النقطة`);
    }
    const { data: event } = await supabase.from('webhook_events').insert({
      organization_id: organizationId, connection_id, endpoint_id: endpoint.id,
      direction: 'outbound', event_type: eventType, payload, status: 'pending', attempts: 0,
    }).select().single();
    const result = await deliverOutbound(supabase, { event });
    return res.status(result.ok ? 200 : 502).json({
      ok: result.ok, event_id: event.id, status: result.ok ? 'delivered' : result.status,
      attempts: result.attempts, response_status: result.status || null,
      error: result.error || null,
      message: result.ok ? 'سُلّم الحدث الخارجي الموقّع' : `فشل التسليم — سيعاد تلقائياً بتراجع أسّي (${result.error || result.status})`,
    });
  }

  /* نبضة إعادة المحاولة — تُدمج مع tick المجدول */
  if (action === 'retry_pending') {
    const out = await retryPendingDeliveries(supabase);
    return res.status(200).json({ ok: true, attempted: out.attempted, results: out.results });
  }

  return res.status(400).json({ error: 'إجراء غير معروف' });
});
