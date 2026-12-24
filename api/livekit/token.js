/**
 * LiveKit — إصدار رمز وصول (JWT) لغرفة WebRTC.
 *
 * الأمان: يتطلب جلسة مستخدم + عضوية في الشركة + أن تكون الغرفة باسمها
 * المعياري لهذه الشركة. قبل هذا كان أي شخص يستطيع طلب رمز لأي غرفة.
 * المفاتيح تُقرأ في الخادم فقط ولا تظهر في الواجهة.
 */
import { AccessToken } from 'livekit-server-sdk';
import { withApi, requireUser, requireMembership, ApiError } from '../../engine/api-helpers.js';
import { roomBelongsToOrg, livekitConfig } from '../../engine/livekit-room.js';
import { enforceRateLimit } from '../../engine/api-rate-limit.js';

export default withApi(async (req, res) => {
  if (req.method !== 'POST') throw new ApiError(405, 'method not allowed');

  const authUser = await requireUser(req);
  enforceRateLimit(req, { scope: 'livekit-token', identity: authUser.id, limit: 30, windowMs: 60_000 });

  const cfg = livekitConfig();
  if (!cfg) throw new ApiError(503, 'LiveKit غير مهيّأ (LIVEKIT_URL/API_KEY/API_SECRET)', { expose: true, code: 'livekit_not_configured' });

  const body = typeof req.body === 'string' ? safeJson(req.body) : (req.body || {});
  const roomName = String(body.roomName || body.room || '').trim();
  const identity = String(body.identity || body.participant || '').trim();
  const organizationId = String(body.organization_id || body.organizationId || req.query.organization_id || '').trim();

  if (!roomName) throw new ApiError(400, 'roomName مطلوب');
  if (!identity) throw new ApiError(400, 'identity مطلوب');
  if (!organizationId) throw new ApiError(400, 'organization_id مطلوب');

  await requireMembership(authUser, organizationId);
  if (!roomBelongsToOrg(roomName, organizationId)) {
    throw new ApiError(403, 'اسم الغرفة لا يخص هذه الشركة');
  }

  const token = new AccessToken(cfg.apiKey, cfg.apiSecret, {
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
  return res.status(200).json({ token: jwt, url: cfg.url, roomName, identity });
});

function safeJson(value) {
  try { return JSON.parse(value); } catch { return {}; }
}
