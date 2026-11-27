/**
 * WhatsApp Provider Adapter — قابل للتبديل (Meta Cloud API أو BSP).
 * الواجهة: sendMessage / verifyConnection / verifyWebhookSignature / markRead.
 * Access Token وApp Secret مشفّران AES-256 في الخادم ولا يخرجان أبداً.
 */
import crypto from 'node:crypto';
import { encryptSecret, decryptSecret } from '../admin-auth.js';

const GRAPH = 'https://graph.facebook.com/v21.0';

export class WhatsAppProvider {
  get name() { return 'whatsapp-base'; }
  async sendMessage({ phoneNumberId, accessToken, to, text, type = 'text' }) { throw new Error('sendMessage غير منفذ'); }
  async verifyConnection({ phoneNumberId, accessToken }) { throw new Error('verifyConnection غير منفذ'); }
}

/** Meta WhatsApp Business Platform / Cloud API */
export class MetaCloudProvider extends WhatsAppProvider {
  get name() { return 'meta_cloud'; }

  async sendMessage({ phoneNumberId, accessToken, to, text, previewUrl = false }) {
    const res = await fetch(`${GRAPH}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { body: text, preview_url: previewUrl } }),
      signal: AbortSignal.timeout(15000),
    });
    const body = await res.text();
    if (!res.ok) {
      const detail = body.replace(/\s+/g, ' ').slice(0, 200);
      throw new Error(`WhatsApp Cloud API ${res.status}: ${detail}`);
    }
    const data = JSON.parse(body);
    return { provider_message_id: data.messages?.[0]?.id || null, status: 'sent', raw: data };
  }

  async sendTemplate({ phoneNumberId, accessToken, to, templateName, language = 'ar', components = [] }) {
    const res = await fetch(`${GRAPH}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'template', template: { name: templateName, language: { code: language }, components } }),
      signal: AbortSignal.timeout(15000),
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`WhatsApp Template ${res.status}: ${body.replace(/\s+/g, ' ').slice(0, 200)}`);
    const data = JSON.parse(body);
    return { provider_message_id: data.messages?.[0]?.id || null, status: 'sent' };
  }

  async markRead({ phoneNumberId, accessToken, messageId }) {
    try {
      await fetch(`${GRAPH}/${phoneNumberId}/messages`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', status: 'read', message_id: messageId }),
        signal: AbortSignal.timeout(10000),
      });
    } catch { /* القراءة اختيارية */ }
  }

  async verifyConnection({ phoneNumberId, accessToken }) {
    const res = await fetch(`${GRAPH}/${phoneNumberId}?fields=verified_name,display_phone_number,quality_rating`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(12000),
    });
    const body = await res.text();
    if (!res.ok) {
      const detail = body.replace(/\s+/g, ' ').slice(0, 200);
      // 401/400 — بيانات اعتماد غير صالحة؛ الفشل يُعاد بوضوح ولا يُطمر
      const err = new Error(`WhatsApp ${res.status}: ${detail}`);
      err.status = res.status;
      throw err;
    }
    const data = JSON.parse(body);
    return { connected: true, verified_name: data.verified_name, display_phone_number: data.display_phone_number, quality_rating: data.quality_rating };
  }

  /** X-Hub-Signature-256 (HMAC SHA1? لا — SHA256) — يُتحقق فقط عند تكوين App Secret */
  verifyWebhookSignature({ appSecret, rawBody, signatureHeader }) {
    if (!appSecret) return { valid: null, note: 'App Secret غير مُكوّن — التحقق من التوقيع متعذر ويُعلّم كذلك (لا يُدّعى أنه مُحقّق)' };
    if (!signatureHeader) return { valid: false, note: 'لا يوجد ترويسة توقيع' };
    const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex');
    const valid = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(String(signatureHeader)));
    return { valid, note: valid ? 'التوقيع مُحقّق (HMAC-SHA256)' : 'توقيع غير صالح — مرفوض' };
  }
}

/** BSP احتياطي بنفس العقد (يُفعّل لاحقاً بربط مزود بديل) */
export class BspProvider extends MetaCloudProvider {
  get name() { return 'bsp'; }
}

export function getWhatsAppProvider(provider) {
  return provider === 'bsp' ? new BspProvider() : new MetaCloudProvider();
}

export { encryptSecret, decryptSecret };
export default { MetaCloudProvider, BspProvider, getWhatsAppProvider };
