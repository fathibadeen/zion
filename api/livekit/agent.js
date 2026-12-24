/**
 * تشغيل/إيقاف وكيل LiveKit لغرفة اختبار — يتطلب مستخدماً عضواً في الشركة،
 * ويقبل فقط الغرف التابعة لها. قبل هذا كان مفتوحاً لأي طالب.
 */
import { withApi, requireUser, requireMembership, ApiError } from '../../engine/api-helpers.js';
import { startAgent, stopAgent, livekitConfig, roomBelongsToOrg, agentRuntimeAvailable, voiceRuntimeUnavailableError } from '../../engine/livekit-room.js';
import { enforceRateLimit } from '../../engine/api-rate-limit.js';
import supabase from '../db-client.js';
import { assertCallAllowed } from '../../engine/usage-limits.js';

export default withApi(async (req, res) => {
  if (req.method !== 'POST') throw new ApiError(405, 'method not allowed');

  const authUser = await requireUser(req);
  enforceRateLimit(req, { scope: 'livekit-agent', identity: authUser.id, limit: 30, windowMs: 60_000 });

  const body = typeof req.body === 'string' ? safeJson(req.body) : (req.body || {});
  const action = String(body.action || 'start').toLowerCase();
  const roomName = String(body.roomName || '').trim();
  const agentId = String(body.agentId || body.agent_id || '').trim();
  const organizationId = String(body.organizationId || body.organization_id || '').trim();

  if (!roomName) throw new ApiError(400, 'roomName مطلوب');
  if (!organizationId) throw new ApiError(400, 'organization_id مطلوب');
  await requireMembership(authUser, organizationId);
  if (!roomBelongsToOrg(roomName, organizationId)) {
    throw new ApiError(403, 'اسم الغرفة لا يخص هذه الشركة');
  }
  if (!livekitConfig()) throw new ApiError(503, 'LiveKit غير مهيّأ', { expose: true, code: 'voice_agent_unavailable' });

  if (agentId) {
    const { data: agent } = await supabase
      .from('agents')
      .select('id')
      .eq('id', agentId)
      .eq('organization_id', organizationId)
      .maybeSingle();
    if (!agent) throw new ApiError(404, 'الوكيل غير موجود في هذه الشركة');
  }

  if (action === 'stop') {
    const result = await stopAgent(roomName);
    return res.status(200).json({ ok: true, stopped: result.stopped });
  }

  // وكيل LiveKit عملية طويلة التشغيل لا تعمل داخل Worker: رفض واضح قبل أي خصم حصة
  if (!agentRuntimeAvailable()) throw voiceRuntimeUnavailableError();

  // فرض حصة الخطة قبل تشغيل وكيل صوتي جديد
  await assertCallAllowed(organizationId);
  const result = await startAgent({ roomName, agentId, organizationId });
  if (result.already) return res.status(200).json({ ok: true, already: true, roomName });
  return res.status(200).json({ ok: true, started: true, roomName, call_id: result.callId || null });
});

function safeJson(value) {
  try { return JSON.parse(value); } catch { return {}; }
}
