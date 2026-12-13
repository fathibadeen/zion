/**
 * LiveKit — إصدار رمز وصول (JWT) لغرفة WebRTC.
 *
 * المفاتيح تُقرأ في الخادم فقط (LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET).
 * الواجهة لا ترى إلا الرمز قصير الأجل.
 */
import { AccessToken } from 'livekit-server-sdk';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'method not allowed' });

  const url = process.env.LIVEKIT_URL;
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;
  if (!url || !apiKey || !apiSecret) {
    return res.status(503).json({ error: 'LiveKit غير مهيّأ (LIVEKIT_URL/API_KEY/API_SECRET)' });
  }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  body = body || {};
  const roomName = String(body.roomName || body.room || '').trim();
  const identity = String(body.identity || body.participant || '').trim();
  if (!roomName) return res.status(400).json({ error: 'roomName مطلوب' });
  if (!identity) return res.status(400).json({ error: 'identity مطلوب' });

  try {
    const token = new AccessToken(apiKey, apiSecret, {
      identity,
      name: body.name || identity,
      ttl: '2h',
    });
    token.addGrant({
      room: roomName,
      roomJoin: true,
      canPublish: body.canPublish !== false,
      canSubscribe: body.canSubscribe !== false,
      canPublishData: true,
    });
    const jwt = await token.toJwt();
    return res.status(200).json({ token: jwt, url, roomName, identity });
  } catch (e) {
    return res.status(500).json({ error: String((e && e.message) || e).slice(0, 200) });
  }
}
