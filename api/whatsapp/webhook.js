/**
 * WhatsApp Webhook — تحقق + استقبال + Idempotency + طابور خلفي + Retry.
 * GET  → Webhook Verification (hub.challenge) وفق Meta.
 * POST → استقبال الأحداث: تحقق التوقيع عند توفر App Secret، تسجيل الحدث،
 *        معالجة غير محجوبة (fire-and-forget) مع إعادة محاولة عند الفشل.
 */
import crypto from 'node:crypto';
import supabase from '../db-client.js';
import { getWhatsAppProvider, decryptSecret } from '../../engine/whatsapp/provider.js';
import { processInboundMessage } from '../../engine/whatsapp/engine.js';
import { applyCors } from '../../engine/cors.js';

function cors(req, res) {
  applyCors(req, res);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Hub-Signature-256');
  return res;
}

async function findChannelByNumber(rawBody) {
  // تحديد القناة من رقم المرسل إليه (metadata.display_phone_number أو phone_number_id)
  try {
    const parsed = typeof rawBody === 'string' ? JSON.parse(rawBody) : rawBody;
    const entry = parsed?.entry?.[0];
    const changes = entry?.changes?.[0];
    const value = changes?.value || changes || {};
    const phoneId = value?.metadata?.phone_number_id;
    const display = value?.metadata?.display_phone_number;
    if (phoneId) {
      const { data } = await supabase.from('whatsapp_channels').select('*').eq('phone_number_id', String(phoneId)).maybeSingle();
      if (data) return data;
    }
    if (display) {
      const clean = String(display).replace(/[^\d]/g, '');
      const { data } = await supabase.from('whatsapp_channels').select('*').eq('whatsapp_number', clean).maybeSingle();
      if (data) return data;
    }
  } catch { /* تجاهل التحليل */ }
  return null;
}

export default async function handler(req, res) {
  cors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  /* ---------------------------- Webhook Verification ---------------------------- */
  if (req.method === 'GET') {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    if (mode !== 'subscribe' || !token) return res.status(400).send('Bad Request');
    // التوكن مُطابَق ضد أي قناة مُسجّلة (verify_token لكل قناة)
    const { data: channel } = await supabase.from('whatsapp_channels').select('id, organization_id, webhook_status').eq('verify_token', String(token)).maybeSingle();
    if (!channel) return res.status(403).send('Forbidden — verify_token غير مطابق لأي قناة');
    await supabase.from('whatsapp_channels').update({ webhook_status: 'verified' }).eq('id', channel.id);
    await supabase.from('whatsapp_webhook_events').insert({ organization_id: channel.organization_id, channel_id: channel.id, event_type: 'webhook.verification', status: 'processed', signature_valid: true, payload: { mode, challenge } });
    return res.status(200).send(String(challenge || ''));
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  /* ---------------------------- الاستقبال ---------------------------- */
  const rawBody = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
  const signature = req.headers['x-hub-signature-256'];
  const channel = await findChannelByNumber(rawBody);

  if (!channel) {
    // حدث لقناة غير مُسجّلة — يُسجل للتشخيص ويرفض بأمان
    await supabase.from('whatsapp_webhook_events').insert({ event_type: 'unknown_channel', status: 'failed', signature_valid: false, error: 'لا توجد قناة مطابقة لهذا الحدث', payload: { snippet: rawBody.slice(0, 300) } });
    return res.status(404).json({ error: 'no matching channel' });
  }

  // Signature Validation (X-Hub-Signature-256) عند توفر App Secret
  const provider = getWhatsAppProvider(channel.provider);
  const appSecret = decryptSecret(channel.app_secret_encrypted) || null;
  const check = provider.verifyWebhookSignature({ appSecret, rawBody, signatureHeader: signature });
  if (check.valid === false) {
    await supabase.from('whatsapp_webhook_events').insert({ organization_id: channel.organization_id, channel_id: channel.id, event_type: 'webhook.rejected', status: 'failed', signature_valid: false, error: check.note, payload: { snippet: rawBody.slice(0, 300) } });
    await supabase.from('whatsapp_channels').update({ webhook_status: 'failed', last_error: check.note }).eq('id', channel.id);
    return res.status(401).json({ error: check.note });
  }

  // Idempotency: معرّف الحدث من Meta (message.id / statuses.id) — لا معالجة مكررة
  const parsed = JSON.parse(rawBody);
  const value = parsed?.entry?.[0]?.changes?.[0]?.value;
  const messageId = value?.messages?.[0]?.id || null;
  const statusId = value?.statuses?.[0]?.id || null;
  const eventId = messageId || statusId || crypto.createHash('sha256').update(rawBody).digest('hex').slice(0, 40);

  const { data: existing } = await supabase.from('whatsapp_webhook_events').select('id, status').eq('event_id', eventId).maybeSingle();
  if (existing) {
    return res.status(200).json({ ok: true, duplicate: true, status: existing.status });
  }

  const { data: event } = await supabase
    .from('whatsapp_webhook_events')
    .insert({
      organization_id: channel.organization_id,
      channel_id: channel.id,
      event_id: eventId,
      event_type: statusId ? 'message.status' : 'message.inbound',
      payload: parsed,
      status: 'received',
      signature_valid: check.valid === true,
      error: check.valid === null ? 'التوقيع غير مُتحقق — App Secret غير مُكوّن' : null,
    })
    .select()
    .single();

  // المعالجة داخل عمر الطلب مع سقف زمني 8 ثوانٍ (Background Queue خفيفة داخل الطلب)
  // — الاستقبال لا يُحجب، وإن تجاوزت المعالجة السقف تستمر بمحاولة إعادة لاحقة (Retry)
  const timeout = new Promise((resolve) => setTimeout(() => resolve({ handled: 'timeout' }), 8000));
  let result;
  try {
    result = await Promise.race([processEvent({ channel, eventId: event.id, parsed, messageId, statusId, value }), timeout]);
  } catch (err) {
    console.error('[wa-webhook] processing error:', err.message);
    result = { handled: false, error: err.message };
  }
  return res.status(200).json({ ok: true, event_id: eventId, queued: true, handled: result && result.handled });
}

/* ---------------------- المعالجة الخلفية (Retry) ---------------------- */
async function processEvent({ channel, eventId, parsed, messageId, statusId, value }) {
  try {
    if (statusId) {
      // تحديث حالة التسليم/القراءة لرسالة صادرة
      const status = value.statuses[0];
      const { data: msg } = await supabase.from('whatsapp_messages').select('id').eq('provider_message_id', statusId).maybeSingle();
      if (msg) {
        await supabase.from('whatsapp_messages').update({ status: status.status }).eq('id', msg.id);
      }
      await supabase.from('whatsapp_webhook_events').update({ status: 'processed', error: null }).eq('id', eventId);
      return { handled: 'status_updated' };
    }

    const message = value?.messages?.[0];
    if (!message) {
      await supabase.from('whatsapp_webhook_events').update({ status: 'processed', error: 'لا رسالة في الحدث' }).eq('id', eventId);
      return { handled: 'ignored' };
    }

    const from = message.from;
    const text = message.text?.body || (message.type !== 'text' ? `[${message.type === 'image' ? 'صورة' : message.type === 'document' ? 'ملف' : message.type}]` : '');

    // 1) إيجاد/إنشاء المحادثة (عزل الشركة عبر القناة)
    let { data: conversation } = await supabase
      .from('whatsapp_conversations')
      .select('*')
      .eq('organization_id', channel.organization_id)
      .eq('channel_id', channel.id)
      .eq('customer_number', String(from))
      .maybeSingle();
    if (!conversation) {
      const profileName = value?.contacts?.[0]?.profile?.name || null;
      const settings = channel.settings || {};
      const welcome = settings.welcome_message || 'هلا وغلا فيك! كيف أقدر خدمك اليوم؟';
      const inserted = await supabase
        .from('whatsapp_conversations')
        .insert({
          organization_id: channel.organization_id,
          channel_id: channel.id,
          customer_name: profileName,
          customer_number: String(from),
          assigned_agent_id: channel.assigned_agent_id || null,
          status: 'ai_active',
          last_message: text,
          last_interaction_at: new Date().toISOString(),
          unread_count: 1,
        })
        .select()
        .single();
      conversation = inserted.data;
      // رسالة ترحيب (إن مُكنت) — تُرسل من المزود فعلياً أو تفشل بوضوح
      if (channel.ai_enabled !== false && welcome) {
        try {
          const { sendChannelMessage } = await import('../../engine/whatsapp/engine.js');
          await sendChannelMessage({ channel, conversation, text: welcome, sender: 'ai' });
        } catch (err) {
          await supabase.from('whatsapp_channels').update({ last_error: `welcome: ${String(err.message).slice(0, 150)}` }).eq('id', channel.id);
        }
      }
    } else {
      await supabase.from('whatsapp_conversations').update({ last_message: text, last_interaction_at: new Date().toISOString(), unread_count: (conversation.unread_count || 0) + 1, updated_at: new Date().toISOString() }).eq('id', conversation.id);
      conversation = { ...conversation, last_message: text, unread_count: (conversation.unread_count || 0) + 1 };
    }

    // 2) تسجيل الرسالة الواردة
    await supabase.from('whatsapp_messages').insert({
      conversation_id: conversation.id,
      organization_id: channel.organization_id,
      direction: 'in',
      sender: 'customer',
      body: text,
      media_type: message.type || 'text',
      provider_message_id: messageId,
      status: 'received',
      timestamp: new Date(Number(message.timestamp) * 1000 || Date.now()).toISOString(),
    });

    // 3) معالجة AI (بمنع الرد أثناء استلام الموظف)
    const result = await processInboundMessage({ channel, conversation: { ...conversation, last_message_direction: 'in' }, message: { body: text, event_id: eventId, retry_count: 0 } });
    return result;
  } catch (err) {
    const { data: ev } = await supabase.from('whatsapp_webhook_events').update({ status: 'failed', error: String(err.message || err).slice(0, 300) }).eq('id', eventId).select().single();
    // إعادة محاولة واحدة بعد 5 ثوانٍ (Retry Policy)
    if (ev && (ev.retry_count || 0) < 2) {
      await supabase.from('whatsapp_webhook_events').update({ retry_count: (ev.retry_count || 0) + 1 }).eq('id', eventId);
      setTimeout(() => {
        processEvent({ channel, eventId, parsed, messageId, statusId, value }).catch(() => {});
      }, 5000);
    }
    return { handled: false, error: err.message };
  }
}
