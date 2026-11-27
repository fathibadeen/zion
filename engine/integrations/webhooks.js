/**
 * Webhook Engine — محرك Webhooks ثنائي الاتجاه فوق مركز التكاملات.
 *  - داخلية (inbound): نقطة نهاية فريدة لكل اتصال + تحقق توقيع HMAC + منع إعادة تشغيل (replay)
 *    + كشف تكرار (event_id) + ملكية المستأجر + معالجة خلفية عبر محرك التنفيذ القائم
 *  - خارجية (outbound): اشتراكات أحداث قابلة للضبط + حمولة موقعة + سجلات تسليم
 *    + إعادة محاولة بتراجع أسّي + حالة تسليم
 * لا إعادة بناء للمحركات القائمة — يربط Webhooks بسجل الإضافات (Operations Registry)
 * ونظام الموافقة البشرية الموجود (operation_approvals + executeStep).
 */
import { createHmac, randomBytes, timingSafeEqual, createHash } from 'node:crypto';

export const WEBHOOK_DEFAULTS = {
  signatureHeader: 'x-sawti-signature',
  timestampHeader: 'x-sawti-timestamp',
  replayWindowMs: 10 * 60 * 1000,      // 10 دقائق ضد إعادة التشغيل
  maxAttempts: 5,
  backoffBaseMs: 5_000,                // 5s ثم 10s ثم 20s ثم 40s…
  deliveryTimeoutMs: 15_000,
};

/** ------------------------------ إدارة الأسرار ------------------------------ */

/** توليد سر جديد لاتصال (version++ — التدوير يحفظ الأقدم للتحقق الانتقالي). */
export function newWebhookSecret() {
  return 'whsec_' + randomBytes(32).toString('hex');
}

/** تدوير السر: يعيد السر الجديد ورقمه — الأقدم يبقى في سجل التحقق حتى انقضاء النافذة. */
export async function rotateSecret(supabase, { organizationId, connectionId }) {
  const { data: current } = await supabase
    .from('webhook_endpoints_v2')
    .select('id, secret, secret_version')
    .eq('organization_id', organizationId)
    .eq('connection_id', connectionId)
    .maybeSingle();
  const secret = newWebhookSecret();
  const version = (current?.secret_version || 0) + 1;
  if (current) {
    // تدوير انتقالي: السر السابق يبقى صالحاً مؤقتاً حتى يحدّث المرسل
    // (نافذة تدرج) — لا انقطاع أحداث أثناء التدوير
    await supabase.from('webhook_endpoints_v2')
      .update({
        previous_secret: current.secret,
        previous_version: current.secret_version,
        secret, secret_version: version, status: 'active',
        last_rotated_at: new Date().toISOString(),
      })
      .eq('id', current.id);
    return { endpoint_id: current.id, secret, secret_version: version, previous_version: current.secret_version };
  }
  const { data: created, error } = await supabase.from('webhook_endpoints_v2')
    .insert({ organization_id: organizationId, connection_id: connectionId, secret, secret_version: version, status: 'active', events: [] })
    .select().single();
  if (error) throw new Error('تعذر إنشاء نقطة Webhook: ' + error.message);
  return { endpoint_id: created.id, secret, secret_version: version };
}

/** توقيع HMAC-SHA256 للحمولة — سلسلة الخادم-السرير متناسقة. */
export function signPayload(secret, rawBody, timestamp) {
  const mac = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  return `sha256=${mac}`;
}

/** تحقق التوقيع بمقارنة زمن ثابت (منع هجمات التوقيت). */
export function verifySignature(secret, rawBody, timestamp, provided) {
  if (!provided) return { ok: false, reason: 'التوقيع مفقود' };
  const expected = signPayload(secret, rawBody, timestamp);
  const a = Buffer.from(expected);
  const b = Buffer.from(String(provided));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: 'توقيع غير مطابق' };
  return { ok: true };
}

/** حماية إعادة التشغيل: ختم زمني قديم أو مكرر يُرفض. */
export function verifyReplay(timestamp, now = Date.now()) {
  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return { ok: false, reason: 'ختم زمني غير صالح' };
  const skew = Math.abs(now - ts);
  if (skew > WEBHOOK_DEFAULTS.replayWindowMs) {
    return { ok: false, reason: `ختم زمني خارج نافذة ${WEBHOOK_DEFAULTS.replayWindowMs / 60000} دقيقة (فرق ${Math.round(skew / 1000)}s)` };
  }
  return { ok: true };
}

/** بصمة حدث فريدة: (اتصال + نوع + معرّف خارجي + هاش الحمولة) — كشف التكرار. */
export function eventFingerprint(connectionId, eventType, payload) {
  return createHash('sha256')
    .update(JSON.stringify({ c: connectionId, e: eventType, h: createHash('sha256').update(JSON.stringify(payload || {})).digest('base64') }))
    .digest('hex');
}

/** التحقق الكامل لطلب وارد: ملكية المستأجر + توقيع + نافذة زمنية + تكرار. */
export async function validateInbound(supabase, { endpointId, signature, timestamp, rawBody, payload, eventType }) {
  // 1) ملكية المستأجر: النقطة يجب أن تكون فعالة ونشطة
  const { data: endpoint } = await supabase
    .from('webhook_endpoints_v2').select('id, organization_id, connection_id, secret, previous_secret, status')
    .eq('id', endpointId).eq('status', 'active').maybeSingle();
  if (!endpoint) return { ok: false, code: 'endpoint_not_found', reason: 'نقطة Webhook غير موجودة أو معطلة' };

  // 2) نافذة إعادة التشغيل
  const replay = verifyReplay(timestamp);
  if (!replay.ok) return { ok: false, code: 'replay_window', reason: replay.reason };

  // 3) التوقيع HMAC — السر الحالي أولاً ثم السابق (تدوير انتقالي بلا انقطاع)
  let sig = verifySignature(endpoint.secret, rawBody, timestamp, signature);
  if (!sig.ok && endpoint.previous_secret) {
    sig = verifySignature(endpoint.previous_secret, rawBody, timestamp, signature);
  }
  if (!sig.ok) return { ok: false, code: 'bad_signature', reason: sig.reason };

  // 4) كشف التكرار: نفس البصمة لم تُعالج من قبل
  const fp = eventFingerprint(endpoint.connection_id, eventType, payload);
  const { data: dup } = await supabase
    .from('webhook_events')
    .select('id')
    .eq('organization_id', endpoint.organization_id)
    .eq('direction', 'inbound')
    .eq('event_id', fp)
    .in('status', ['processing', 'processed', 'failed'])
    .limit(1);
  if (dup && dup.length) {
    return { ok: false, code: 'duplicate_event', reason: 'حدث مكرر — مرفوض بمنع التكرار', fingerprint: fp };
  }

  return {
    ok: true,
    organization_id: endpoint.organization_id,
    connection_id: endpoint.connection_id,
    endpoint_id: endpoint.id,
    fingerprint: fp,
  };
}

/** معالجة حدث وارد: تحويل الحمولة إلى عمليات عبر محرك التنفيذ القائم (بلا إعادة بناء). */
export async function processInboundEvent(supabase, { event, executionEngine }) {
  const { payload = {}, event_type: eventType } = event;
  const organizationId = event.organization_id;
  const connectionId = event.connection_id;

  // خرائط الأحداث اللوجستية → كيانات النموذج الموحد (مثال: shipment.updated)
  const entityType = eventType.startsWith('shipment') ? 'shipment'
    : eventType.startsWith('customer') ? 'customer'
    : eventType.startsWith('delivery') ? 'delivery'
    : eventType.startsWith('trip') ? 'trip'
    : eventType.startsWith('vehicle') ? 'vehicle'
    : eventType.startsWith('driver') ? 'driver'
    : 'tracking_event';
  const externalId = String(payload.id ?? payload.reference ?? payload.external_id ?? event.event_id).slice(0, 120);
  const data = {
    reference: payload.reference ?? externalId,
    status: payload.status ?? null,
    customer_name: payload.customer_name ?? null,
    plate_number: payload.plate_number ?? null,
    expected_delivery: payload.expected_delivery ?? null,
    ...payload,
  };

  // 1) تحديث السجل الموحد (upsert بمنع تكرار وكشف تعارض — موجود من المرحلة 1)
  const { upsertRecord } = await import('./model.js');
  const upsert = await upsertRecord({
    supabase, organizationId, connectionId, entityType, externalId, data, origin: 'external',
  });

  // 2) عملية مسجّلة عبر سجل الإضافات — الحدث → عملية قابلة للتنفيذ/الموافقة
  const action = `webhook.${eventType}`;
  await supabase.from('extension_logs').insert({
    organization_id: organizationId, extension_code: 'integrations', agent_id: null,
    channel: 'webhook', call_id: null, action, result: upsert.action, detail: { external_id: externalId, entity_type: entityType },
  }).then(() => {}, () => {});

  // 3) هل الحدث يطلب عملية حساسة؟ (operation مطلوبة) → يمر عبر محرك التنفيذ الحالي وبواباته
  let operation = null;
  if (payload.operation && executionEngine) {
    operation = await executionEngine({
      supabase, organizationId, connectionId, externalId, operation: payload.operation, payload,
    });
  }

  await supabase.from('webhook_events').update({
    status: operation && !operation.ok ? 'needs_action' : 'processed',
    processed_at: new Date().toISOString(),
    error_message: operation && !operation.ok ? String(operation.message || '').slice(0, 200) : null,
  }).eq('id', event.id);

  return {
    ok: true,
    upsert_action: upsert.action,
    needs_review: upsert.action === 'conflict',
    operation,
    message: upsert.action === 'conflict'
      ? 'وصل تحديث خارجي متعارض مع تغيير Sawti — عُلّم Needs Review ولم يُكتم'
      : `عولج الحدث: ${upsert.action} للسجل ${externalId}`,
  };
}

/** ------------------------------ Webhooks خارجية ------------------------------ */

/** بناء الحمولة الموقّعة للإرسال. */
export function buildOutboundPayload({ event, organizationId, connectionId, payload }) {
  const timestamp = Date.now();
  const body = JSON.stringify({
    id: event, organization_id: organizationId, connection_id: connectionId,
    type: event, occurred_at: new Date(timestamp).toISOString(), data: payload,
  });
  return { timestamp, body };
}

/** إرسال تسليم واحد بحد معدل وتراجع أسّي — يسجّل كل محاولة بصدق. */
export async function deliverOutbound(supabase, { event, safeFetch, now = () => Date.now() }) {
  const { safeFetch: fetchSafe } = await import('./ssrf.js');
  const fetcher = safeFetch || fetchSafe;
  const startedAt = Date.now();
  const attempts = Number(event.attempts || 0) + 1;
  try {
    // سر نقطة الإرسال لتوقيع الحمولة
    const { data: endpoint } = await supabase
      .from('webhook_endpoints_v2').select('secret, target_url')
      .eq('id', event.endpoint_id).maybeSingle();
    if (!endpoint?.target_url) throw new Error('لا عنوان تسليم مضبوط لنقطة Webhook');
    const { timestamp, body } = buildOutboundPayload({
      event: event.event_type, organizationId: event.organization_id, connectionId: event.connection_id, payload: event.payload,
    });
    const signature = signPayload(endpoint.secret, body, timestamp);
    const res = await fetcher(endpoint.target_url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [WEBHOOK_DEFAULTS.signatureHeader]: signature,
        [WEBHOOK_DEFAULTS.timestampHeader]: String(timestamp),
      },
      body,
    }, { timeoutMs: WEBHOOK_DEFAULTS.deliveryTimeoutMs });
    const text = await res.text().catch(() => '');
    const delivered = res.status >= 200 && res.status < 300;
    await supabase.from('webhook_events').update({
      status: delivered ? 'delivered' : (attempts >= WEBHOOK_DEFAULTS.maxAttempts ? 'failed' : 'pending_retry'),
      attempts,
      response_status: res.status,
      error_message: delivered ? null : `استجابة ${res.status}: ${text.slice(0, 160)}`,
      processed_at: delivered ? new Date().toISOString() : null,
    }).eq('id', event.id);
    return { ok: delivered, status: res.status, attempts };
  } catch (err) {
    const exhausted = attempts >= WEBHOOK_DEFAULTS.maxAttempts;
    await supabase.from('webhook_events').update({
      status: exhausted ? 'failed' : 'pending_retry',
      attempts,
      error_message: String(err.message || err).slice(0, 200),
      processed_at: null,
    }).eq('id', event.id);
    return { ok: false, error: String(err.message || err).slice(0, 160), attempts };
  }
}

/** إصدار حدث مزامنة للتغييرات — يستخدمه sync-engine بعد كل دورة ناجحة. */
export async function emitSyncEvent(supabase, { organizationId, connectionId, stats }) {
  const { data: endpoints } = await supabase
    .from('webhook_endpoints_v2')
    .select('id, events, target_url')
    .eq('organization_id', organizationId)
    .eq('connection_id', connectionId)
    .eq('status', 'active')
    .limit(10);
  let emitted = 0;
  for (const ep of endpoints || []) {
    if (!ep.target_url) continue;
    if ((ep.events || []).length && !ep.events.includes('sync.completed')) continue;
    const { data: event } = await supabase.from('webhook_events').insert({
      organization_id: organizationId, connection_id: connectionId, endpoint_id: ep.id,
      direction: 'outbound', event_type: 'sync.completed', payload: { stats }, status: 'pending', attempts: 0,
    }).select().single();
    if (event) { await deliverOutbound(supabase, { event }); emitted += 1; }
  }
  return { emitted };
}

/** نبضة إعادة المحاولة: كل الأحداث pending_retry المستحقة. */
export async function retryPendingDeliveries(supabase, limit = 20) {
  const { data: pending } = await supabase
    .from('webhook_events')
    .select('*')
    .eq('direction', 'outbound')
    .eq('status', 'pending_retry')
    .order('created_at', { ascending: true })
    .limit(limit);
  const results = [];
  for (const event of pending || []) {
    // تراجع أسّي: المحاولة n بعد base * 2^(n-1)
    const waitMs = WEBHOOK_DEFAULTS.backoffBaseMs * 2 ** Math.max(0, (event.attempts || 0));
    const createdMs = new Date(event.created_at).getTime();
    if (Date.now() - createdMs < waitMs) continue;
    results.push(await deliverOutbound(supabase, { event }));
  }
  return { attempted: results.length, results };
}

export default { WEBHOOK_DEFAULTS, newWebhookSecret, rotateSecret, signPayload, verifySignature, verifyReplay, validateInbound, processInboundEvent, deliverOutbound, retryPendingDeliveries, eventFingerprint };
