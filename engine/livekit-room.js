/**
 * LiveKit — إدارة غرف الوكلاء (بدء/إيقاف) + تسجيل المكالمة في لوحة المكالمات.
 *
 * يستخدمه مساران: /api/livekit/agent (اختبار الوكيل) و/api/widget/public (الويدجت).
 * مفتاح واحد للغرفة: لا يبدأ وكيلان على نفس الغرفة، ولا يُترك وكيل يعمل بلا غرفة.
 */
import { LiveKitAgent } from './livekit-agent.js';
import { AgentDispatchClient, RoomServiceClient, DataPacket_Kind } from 'livekit-server-sdk';
import supabase from '../api/db-client.js';
import { loadKnowledge } from './knowledge.js';

const agents = new Map();

/** اسم الوكيل المسجّل في LiveKit Cloud للاستدعاء الصريح (explicit dispatch) */
export function cloudAgentName() {
  return process.env.LIVEKIT_AGENT_NAME || 'zion-voice';
}

/** في Worker: هل الوكيل الصوتي يعمل على LiveKit Cloud (استدعاء صريح)؟ */
export function cloudAgentMode() {
  return process.env.ZION_VOICE_AGENT_RUNTIME === 'cloud';
}

/**
 * هل المكالمة الصوتية المباشرة (LiveKit) متاحة؟
 * - داخل عملية Node (خادم مستقل / حاوية LiveKit Cloud): نعم ما لم تُعطَّل.
 * - داخل Sites Worker: نعم فقط في وضع 'cloud' حيث يُستدعى وكيل LiveKit Cloud
 *   المنشور عبر AgentDispatch API؛ لا يعمل rtc-node داخل Worker.
 */
export function agentRuntimeAvailable() {
  if (process.env.ZION_WORKER === '1') return cloudAgentMode();
  return process.env.ZION_VOICE_AGENT_RUNTIME !== 'off';
}

export function voiceRuntimeUnavailableError() {
  const err = new Error('الوكيل الصوتي المباشر (LiveKit) غير متاح الآن. استخدم المكالمة الصوتية المباشرة أو المحادثة النصية، أو أعد المحاولة لاحقاً.');
  err.statusCode = 503;
  err.code = 'voice_agent_unavailable';
  err.expose = true;
  return err;
}

function livekitHost() {
  const cfg = livekitConfig();
  return cfg ? cfg.url.replace(/^ws/i, 'http').replace(/\/$/, '') : '';
}

function dispatchClient() {
  const cfg = livekitConfig();
  if (!cfg) return null;
  return new AgentDispatchClient(livekitHost(), cfg.apiKey, cfg.apiSecret);
}

/** يستدعي وكيل LiveKit Cloud المنشور إلى غرفة (يبدأ الحاوية عند الحاجة). */
async function dispatchCloudAgent({ roomName, agentId, organizationId, identity, source, callId }) {
  const client = dispatchClient();
  if (!client) throw new Error('LiveKit غير مهيّأ (LIVEKIT_URL/API_KEY/API_SECRET)');
  const metadata = JSON.stringify({ roomName, agentId: agentId || null, organizationId: organizationId || null, identity: identity || 'visitor', source: source || 'agent_test', callId: callId || null });
  return client.createDispatch(roomName, cloudAgentName(), { metadata });
}

/**
 * هل الغرفة مملوكة لهذه الشركة؟ يمنع إصدار رمز أو تشغيل وكيل على غرفة شركة أخرى.
 * الأنماط الوحيدة المقبولة هي التي تنشئها المنصة فعلياً.
 */
export function roomBelongsToOrg(roomName, organizationId) {
  if (!roomName || !organizationId) return false;
  const room = String(roomName).trim();
  const org = String(organizationId).trim();
  if (!/^[\w.-]+$/.test(room)) return false;
  return (
    room.startsWith(`sawti-${org}-`) ||
    room.startsWith(`widget-${org}-`) ||
    room.startsWith(`org-${org}-`) ||
    room === `sawti-${org}`
  );
}

export function livekitConfig() {
  const url = process.env.LIVEKIT_URL;
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;
  if (!url || !apiKey || !apiSecret) return null;
  return { url, apiKey, apiSecret };
}

/**
 * يغلق المكالمات المعلّقة: صف «active» بلا مدة انتهى فعلياً (انقطاع/إعادة تشغيل).
 * بلا هذا تظل اللوحة تعرض مكالمات جارية لا وجود لها.
 */
export async function sweepStaleCalls({ organizationId = null, olderThanMinutes = 30 } = {}) {
  const cutoff = new Date(Date.now() - olderThanMinutes * 60_000).toISOString();
  try {
    let query = supabase
      .from('calls')
      .select('id, duration_seconds')
      .eq('status', 'active')
      .lte('started_at', cutoff)
      .limit(500);
    if (organizationId) query = query.eq('organization_id', organizationId);
    const { data, error } = await query;
    if (error) {
      console.error('[livekit-room] stale sweep select failed', error.message);
      return 0;
    }
    // مدة صفر أو بلا مدة = لم يبدأ الحديث فعلاً
    const ids = (data || []).filter((c) => !c.duration_seconds).map((c) => c.id);
    if (!ids.length) return 0;
    const { error: updateError } = await supabase
      .from('calls')
      .update({ status: 'abandoned', outcome: 'abandoned', ended_at: new Date().toISOString(), hangup_cause: 'stale_no_participant' })
      .in('id', ids);
    if (updateError) {
      console.error('[livekit-room] stale sweep update failed', updateError.message);
      return 0;
    }
    return ids.length;
  } catch (e) {
    console.error('[livekit-room] stale sweep error', e && e.message);
    return 0;
  }
}

/**
 * تسجيل المكالمة في calls + transcripts + call_events + إشعارات الحجز.
 * إن مُرّر `callId` (سجل أنشأه Sites Worker قبل استدعاء وكيل LiveKit Cloud) يُستكمل نفس السجل بلا صف جديد.
 */
async function createCallRecorder({ organizationId, agentId, identity, source, callId: existingCallId = null }) {
  if (!organizationId) return null;
  const sessionId = `lk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    let callId = existingCallId || null;
    let startedAt = Date.now();
    if (callId) {
      const { data, error } = await supabase
        .from('calls')
        .select('id, started_at')
        .eq('id', callId)
        .eq('organization_id', organizationId)
        .maybeSingle();
      if (error || !data) {
        console.error('[livekit-room] existing call record not found', callId, error && error.message);
        callId = null;
      } else if (data.started_at) {
        startedAt = Date.parse(data.started_at) || startedAt;
      }
    }
    if (!callId) {
      const now = new Date(startedAt).toISOString();
      const { data, error } = await supabase
        .from('calls')
        .insert({
          organization_id: organizationId,
          agent_id: agentId || null,
          provider_call_id: `lk_${Math.random().toString(36).slice(2, 10)}`,
          session_id: sessionId,
          caller_number: `WEB-${String(identity || 'visitor').slice(0, 18)}`,
          destination_number: 'website-widget',
          direction: 'inbound',
          source,
          status: 'active',
          started_at: now,
          answered_at: now,
          session_state: { generation_id: 1, cancelled_generations: [], transport: 'livekit-webrtc' },
        })
        .select('id')
        .single();
      if (error || !data) {
        console.error('[livekit-room] call log insert failed', error && error.message);
        return null;
      }
      callId = data.id;
    }
    let turns = 0;
    let sequence = 0;
    return {
      callId,
      async transcript(speaker, content) {
        const text = String(content || '').trim();
        if (!text) return;
        if (speaker === 'caller') turns += 1;
        await supabase.from('transcripts').insert({
          call_id: callId,
          organization_id: organizationId,
          speaker: speaker === 'caller' ? 'caller' : 'agent',
          content: text,
          starts_at: Math.round((Date.now() - startedAt) / 1000),
        });
      },
      async event(type, payload = {}) {
        const name = String(type || '').trim();
        if (!name) return;
        sequence += 1;
        if (name === 'barge_in') turns = Math.max(turns, 0);
        await supabase.from('call_events').insert({
          call_id: callId,
          organization_id: organizationId,
          agent_id: agentId || null,
          sequence,
          event_type: name,
          payload: payload || {},
          created_at: new Date().toISOString(),
        });
      },
      /** حجز أو طلب تواصل: حدث + إشعار للفريق. */
      async booking(booking = {}) {
        const isCallback = booking.kind === 'callback';
        const title = isCallback ? 'طلب تواصل مع موظف من مكالمة صوتية' : 'حجز موعد جديد من مكالمة صوتية';
        const parts = [];
        if (booking.service) parts.push(`الخدمة: ${booking.service}`);
        if (booking.date) parts.push(`اليوم: ${booking.date}`);
        if (booking.time) parts.push(`الوقت: ${booking.time}`);
        if (booking.phone) parts.push(`الجوال: ${booking.phone}`);
        if (booking.code) parts.push(`المرجع: ${booking.code}`);
        await supabase.from('notifications').insert({
          organization_id: organizationId,
          audience_role: 'admin',
          kind: isCallback ? 'callback_request' : 'booking',
          title,
          body: parts.join(' · ') || 'تفاصيل في سجل المكالمة',
          created_by: 'voice_agent',
        });
        sequence += 1;
        await supabase.from('call_events').insert({
          call_id: callId,
          organization_id: organizationId,
          agent_id: agentId || null,
          sequence,
          event_type: isCallback ? 'callback.saved' : 'booking.saved',
          payload: booking,
          created_at: new Date().toISOString(),
        });
      },
      async end(reason = 'livekit_disconnected') {
        await supabase
          .from('calls')
          .update({
            status: 'completed',
            outcome: 'resolved',
            ended_at: new Date().toISOString(),
            duration_seconds: Math.round((Date.now() - startedAt) / 1000),
            hangup_cause: reason,
            turn_count: turns,
          })
          .eq('id', callId);
        await supabase.from('call_events').insert({
          call_id: callId,
          organization_id: organizationId,
          agent_id: agentId || null,
          sequence: sequence + 1,
          event_type: 'session.ended',
          payload: { reason, duration_seconds: Math.round((Date.now() - startedAt) / 1000), turns },
          created_at: new Date().toISOString(),
        });
      },
    };
  } catch (e) {
    console.error('[livekit-room] call log failed', e && e.message);
    return null;
  }
}

/**
 * يبدأ وكيل LiveKit على الغرفة (مرة واحدة). يعيد { started, already }.
 * `log` يفعّل تسجيل المكالمة في لوحة المكالمات (مسار الويدجت فقط).
 */
export async function startAgent({ roomName, agentId, organizationId, identity = 'visitor', source = 'website_widget', log = false, callId = null }) {
  const cfg = livekitConfig();
  if (!cfg) throw new Error('LiveKit غير مهيّأ (LIVEKIT_URL/API_KEY/API_SECRET)');
  if (!roomName) throw new Error('roomName مطلوب');
  // فحص البيئة قبل أي كتابة في قاعدة البيانات أو إنشاء سجل مكالمة
  if (!agentRuntimeAvailable()) {
    console.error('[livekit-room] startAgent refused: voice agent runtime is not available in the Sites worker');
    throw voiceRuntimeUnavailableError();
  }

  // Sites Worker + وكيل LiveKit Cloud: ينشئ سجل المكالمة أولاً كي يعرف الويدجت معرّفه
  // فوراً (لبث النصوص)، ثم يستدعي الوكيل المنشور ويمرّر المعرّف في metadata؛
  // الحاوية تكتب المقاطع والأحداث في نفس السجل عبر startAgent المحلي.
  if (process.env.ZION_WORKER === '1') {
    if (log) void sweepStaleCalls({ organizationId });
    const recorder = log ? await createCallRecorder({ organizationId, agentId, identity, source, callId }) : null;
    try {
      const dispatch = await dispatchCloudAgent({ roomName, agentId, organizationId, identity, source: source || 'agent_test', callId: recorder ? recorder.callId : null });
      return { started: true, already: false, roomName, dispatched: true, dispatchId: dispatch.id || null, callId: recorder ? recorder.callId : null };
    } catch (e) {
      if (recorder) { try { await recorder.end('dispatch_failed'); } catch { /* best effort */ } }
      throw e;
    }
  }

  if (agents.has(roomName)) return { started: false, already: true, roomName };

  let agent = null;
  let organization = null;
  let knowledge = null;
  if (agentId && organizationId) {
    try {
      const { data: a } = await supabase.from('agents').select('*').eq('id', agentId).eq('organization_id', organizationId).maybeSingle();
      agent = a || null;
      const { data: o } = await supabase.from('organizations').select('id, name').eq('id', organizationId).maybeSingle();
      organization = o || null;
      knowledge = await loadKnowledge(organizationId, agentId);
    } catch (e) {
      console.error('[livekit-room] load agent/knowledge failed', e && e.message);
    }
  }

  if (log) void sweepStaleCalls({ organizationId });
  const recorder = log ? await createCallRecorder({ organizationId, agentId, identity, source, callId }) : null;

  let resolveDone;
  const done = new Promise((resolve) => { resolveDone = resolve; });
  let ag;
  try {
    ag = new LiveKitAgent({
      ...cfg,
      roomName,
      agent,
      organization,
      knowledge,
      callId: recorder ? recorder.callId : null,
      source,
      onTranscript: recorder ? (speaker, text) => { void recorder.transcript(speaker, text).catch(() => {}); } : null,
      onEvent: recorder ? (type, payload) => { void recorder.event(type, payload).catch(() => {}); } : null,
      onBooking: recorder ? (booking) => recorder.booking(booking) : null,
      onEnd: async (reason = 'livekit_disconnected') => {
        agents.delete(roomName);
        if (recorder) {
          try { await recorder.end(reason); } catch { /* best effort */ }
        }
        resolveDone();
      },
    });
  } catch (e) {
    console.error('[livekit-room] voice runtime unavailable:', e && e.message);
    if (recorder) void recorder.end('agent_runtime_unavailable');
    throw voiceRuntimeUnavailableError();
  }
  agents.set(roomName, ag);
  ag.start().catch(async (e) => {
    console.error('[livekit-room] agent start failed', e && e.message);
    await ag.stop('agent_failed').catch(() => {});
  });
  return { started: true, already: false, roomName, callId: recorder ? recorder.callId : null, done };
}

export async function stopAgent(roomName) {
  // Worker + وكيل سحابي: احذف الاستدعاء الصريح كي تنتهي مهمة الوكيل
  if (process.env.ZION_WORKER === '1') {
    const client = dispatchClient();
    if (!client || !roomName) return { stopped: false };
    try {
      const list = await client.listDispatch(roomName);
      for (const d of list || []) {
        if (d && d.id) await client.deleteDispatch(d.id, roomName);
      }
      return { stopped: (list || []).length > 0 };
    } catch (e) {
      console.error('[livekit-room] cloud dispatch stop failed', e && e.message);
      return { stopped: false };
    }
  }
  const ag = agents.get(roomName);
  if (!ag) return { stopped: false };
  agents.delete(roomName);
  try { await ag.stop(); } catch { /* ok */ }
  return { stopped: true };
}

/** نص مكتوب من المتصفح → نفس دورة محادثة الوكيل الصوتية. */
export async function sendAgentText(roomName, text) {
  const content = String(text || '').trim();
  if (!roomName || !content) return false;
  // Sites Worker + وكيل سحابي: لا وكيل محلي في الخريطة، أرسل النص عبر قناة بيانات الغرفة
  if (process.env.ZION_WORKER === '1') {
    const cfg = livekitConfig();
    if (!cfg) return false;
    try {
      const svc = new RoomServiceClient(livekitHost(), cfg.apiKey, cfg.apiSecret);
      const payload = new TextEncoder().encode(JSON.stringify({ type: 'text', text: content }));
      await svc.sendData(roomName, payload, DataPacket_Kind.RELIABLE, { topic: 'sawti.text' });
      return true;
    } catch (e) {
      console.error('[livekit-room] cloud text send failed', e && e.message);
      return false;
    }
  }
  const ag = agents.get(roomName);
  if (!ag) return false;
  void ag.processTurn(content);
  return true;
}
