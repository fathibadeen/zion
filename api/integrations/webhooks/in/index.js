/**
 * Inbound Webhook Receiver — نقطة نهاية فريدة لكل اتصال.
 * GET  /api/integrations/webhooks/in/[endpoint_id] : معلومات النقطة (بلا أسرار)
 * POST /api/integrations/webhooks/in/[endpoint_id] : استقبال حدث موقّع
 * الأمان: تحقق توقيع HMAC + نافذة إعادة تشغيل + كشف تكرار + ملكية المستأجر.
 */
import { withApi, requireUser, requireMembership, ApiError } from '../../../../engine/api-helpers.js';
import supabase from '../../../db-client.js';
import { validateInbound, processInboundEvent, WEBHOOK_DEFAULTS } from '../../../../engine/integrations/webhooks.js';
import { logIntegration } from '../../../../engine/integrations/sync-engine.js';

export default withApi(async (req, res) => {
  // نقطة النهاية الفريدة لكل اتصال — من المسار أو معامل endpoint_id
  const endpointId = req.query.endpoint_id || null;
  if (!endpointId) return res.status(400).json({ error: 'معرّف نقطة Webhook مطلوب: ?endpoint_id=<uuid>' });

  /* ------------------------------ معلومات النقطة ------------------------------ */
  if (req.method === 'GET') {
    const authUser = await requireUser(req);
    const organizationId = req.query.organization_id;
    if (!organizationId) throw new ApiError(400, 'organization_id مطلوب');
    await requireMembership(authUser, organizationId);
    const { data: endpoint } = await supabase
      .from('webhook_endpoints_v2').select('id, connection_id, status, secret_version, events, last_rotated_at')
      .eq('id', endpointId).eq('organization_id', organizationId).maybeSingle();
    if (!endpoint) throw new ApiError(404, 'نقطة Webhook غير موجودة في شركتك');
    return res.status(200).json({
      endpoint_id: endpoint.id,
      url_path: `/api/integrations/webhooks/in/${endpoint.id}`,
      connection_id: endpoint.connection_id,
      status: endpoint.status,
      subscribed_events: endpoint.events || [],
      secret_version: endpoint.secret_version,
      signature_header: WEBHOOK_DEFAULTS.signatureHeader,
      timestamp_header: WEBHOOK_DEFAULTS.timestampHeader,
      replay_window_minutes: WEBHOOK_DEFAULTS.replayWindowMs / 60000,
      how_to_sign: `HMAC-SHA256: sha256=hex(hmac(secret, timestamp + '.' + raw_body))`,
    });
  }

  /* ------------------------------ استقبال حدث ------------------------------ */
  if (req.method === 'POST') {
    const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
    const signature = req.headers[WEBHOOK_DEFAULTS.signatureHeader]
      || req.headers[WEBHOOK_DEFAULTS.signatureHeader.replace(/-/g, '_')]
      || req.headers['x-hub-signature-256'];
    const timestamp = req.headers[WEBHOOK_DEFAULTS.timestampHeader]
      || req.headers[WEBHOOK_DEFAULTS.timestampHeader.replace(/-/g, '_')]
      || String(Date.now());
    const eventType = String(req.headers['x-sawti-event'] || req.query.event_type || 'record.updated');

    const validation = await validateInbound(supabase, { endpointId, signature, timestamp, rawBody, payload: req.body, eventType });
    if (!validation.ok) {
      await supabase.from('webhook_events').insert({
        organization_id: null, connection_id: null, endpoint_id: endpointId,
        direction: 'inbound', event_type: eventType, payload: {},
        status: 'rejected', error_message: `${validation.code}: ${validation.reason}`,
      }).then(() => {}, () => {});
      return res.status(validation.code === 'duplicate_event' ? 409 : 401).json({
        error: validation.reason, code: validation.code,
      });
    }

    // قبول الحدث — يُعالج خلفياً (سجل فوري ثم معالجة، بلا حجب للمرسل)
    const { data: event, error: insertErr } = await supabase.from('webhook_events').insert({
      organization_id: validation.organization_id,
      connection_id: validation.connection_id,
      endpoint_id: validation.endpoint_id,
      direction: 'inbound',
      event_type: eventType,
      payload: req.body || {},
      signature: String(signature || '').slice(0, 200),
      event_id: validation.fingerprint,
      status: 'processing',
    }).select().single();
    if (insertErr) {
      return res.status(500).json({ error: 'تعذر تسجيل الحدث: ' + insertErr.message });
    }

    // المعالجة الخلفية: خفيفة هنا (upsert + ربط عمليات) — السجل يوثق النتيجة
    const result = await processInboundEvent(supabase, { event });
    return res.status(result.ok ? 200 : 202).json({
      ok: result.ok,
      event_id: event.id,
      upsert_action: result.upsert_action,
      needs_review: result.needs_review,
      message: result.message,
    });
  }

  return res.status(405).json({ error: 'استخدم GET أو POST' });
});
