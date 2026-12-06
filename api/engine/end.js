/**
 * إنهاء جلسة الاختبار — يغلق المكالمة ويحسب المدة والنتيجة والاستهلاك.
 */
import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../../engine/api-helpers.js';
import supabase from '../db-client.js';
import { CallSession } from '../../engine/session.js';
import { realtimeRegistry } from '../../engine/realtime/session.js';

export default withApi(async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'استخدم POST للإنهاء' });
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);

  const { call_id, outcome } = req.body || {};
  if (!call_id) throw new ApiError(400, 'معرّف الجلسة مطلوب');
  const validOutcomes = ['resolved', 'transferred', 'failed', 'abandoned'];
  const finalOutcome = validOutcomes.includes(outcome) ? outcome : 'resolved';

  let session;
  try {
    session = await CallSession.load({ organizationId, callId: call_id });
  } catch (err) {
    // الجلسة ربما انتهت بتحويل — نعيد ملخصها من السجل
    const { data: call } = await supabase.from('calls').select('*').eq('id', call_id).eq('organization_id', organizationId).maybeSingle();
    if (!call) throw new ApiError(404, 'المكالمة غير موجودة');
    const { data: usage } = await supabase.from('usage_records').select('usage_type, quantity, estimated_cost').eq('call_id', call_id);
    return res.status(200).json({
      call_id,
      outcome: call.outcome,
      status: call.status,
      duration_seconds: call.duration_seconds,
      turns: call.turn_count,
      barge_ins: call.barge_in_count,
      usage: {
        stt_minutes: (usage || []).filter((u) => u.usage_type === 'stt_minutes').reduce((s, u) => s + u.quantity, 0),
        tts_characters: (usage || []).filter((u) => u.usage_type === 'tts_characters').reduce((s, u) => s + u.quantity, 0),
        llm_tokens: (usage || []).filter((u) => u.usage_type === 'llm_tokens').reduce((s, u) => s + u.quantity, 0),
        cost: (usage || []).reduce((s, u) => s + (u.estimated_cost || 0), 0),
      },
      already_ended: true,
    });
  }

  const summary = await session.endCall({ outcome: finalOutcome, hangupCause: 'browser-test' });
  realtimeRegistry.endByConversation(call_id, organizationId, 'call_ended');
  await audit(organizationId, authUser, 'engine.test_session_ended', 'call', call_id, { outcome: finalOutcome });
  return res.status(200).json(summary);
});
