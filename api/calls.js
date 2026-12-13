import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../engine/api-helpers.js';
import supabase from './db-client.js';
import { sweepStaleCalls } from '../engine/livekit-room.js';

const INSIGHT_EVENTS = ['metrics.voice_turn', 'response.empty', 'booking.saved', 'callback.saved', 'stt.low_confidence'];

/** متوسطات آخر 7 أيام: زمن أول صوت/أول رمز، الردود الفارغة، الحجوزات، طلبات التواصل. */
async function buildInsights(organizationId) {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  const { data: events } = await supabase
    .from('call_events')
    .select('event_type, payload')
    .eq('organization_id', organizationId)
    .gte('created_at', since)
    .in('event_type', INSIGHT_EVENTS)
    .limit(4000);
  const firstAudio = [];
  const firstToken = [];
  let emptyReplies = 0;
  let bookings = 0;
  let callbacks = 0;
  let lowConfidence = 0;
  for (const ev of events || []) {
    if (ev.event_type === 'metrics.voice_turn') {
      const p = ev.payload || {};
      if (Number.isFinite(p.first_audio_ms)) firstAudio.push(p.first_audio_ms);
      if (Number.isFinite(p.first_token_ms)) firstToken.push(p.first_token_ms);
    } else if (ev.event_type === 'response.empty') emptyReplies += 1;
    else if (ev.event_type === 'booking.saved') bookings += 1;
    else if (ev.event_type === 'callback.saved') callbacks += 1;
    else if (ev.event_type === 'stt.low_confidence') lowConfidence += 1;
  }
  const avg = (arr) => (arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : null);
  return {
    window_days: 7,
    turns: firstAudio.length,
    first_audio_ms: avg(firstAudio),
    first_token_ms: avg(firstToken),
    empty_replies: emptyReplies,
    bookings,
    callbacks,
    low_confidence: lowConfidence,
  };
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  const q = req.query || {};

  // تفاصيل مكالمة واحدة
  if (req.method === 'GET' && q.id) {
    await requireMembership(authUser, organizationId);
    const { data: call, error } = await supabase
      .from('calls')
      .select('*')
      .eq('id', q.id)
      .eq('organization_id', organizationId)
      .maybeSingle();
    if (error) throw new ApiError(500, error.message);
    if (!call) throw new ApiError(404, 'المكالمة غير موجودة في هذه الشركة');

    const [transcripts, events, recordings, usage, agent] = await Promise.all([
      supabase.from('transcripts').select('*').eq('call_id', call.id).order('starts_at', { ascending: true }).order('created_at', { ascending: true }),
      supabase.from('call_events').select('*').eq('call_id', call.id).order('sequence', { ascending: true }).limit(200),
      supabase.from('recordings').select('*').eq('call_id', call.id).limit(5),
      supabase.from('usage_records').select('*').eq('call_id', call.id).order('created_at', { ascending: true }),
      call.agent_id ? supabase.from('agents').select('id, name, voice_id, dialect, personality').eq('id', call.agent_id).maybeSingle() : Promise.resolve({ data: null }),
    ]);

    return res.status(200).json({
      call,
      agent: agent.data || null,
      transcripts: transcripts.data || [],
      events: events.data || [],
      recordings: recordings.data || [],
      usage: usage.data || [],
    });
  }

  if (req.method === 'GET') {
    await requireMembership(authUser, organizationId);
    // أغلق أي مكالمة «نشطة» انتهت فعلياً (انقطاع/إعادة تشغيل) قبل عرض القائمة
    await sweepStaleCalls({ organizationId });
    const page = Math.max(1, parseInt(q.page || '1', 10));
    const limit = Math.min(50, Math.max(5, parseInt(q.limit || '20', 10)));
    let query = supabase
      .from('calls')
      .select('*', { count: 'exact' })
      .eq('organization_id', organizationId);
    if (q.status) query = query.eq('status', q.status);
    if (q.outcome) query = query.eq('outcome', q.outcome);
    if (q.agent_id) query = query.eq('agent_id', q.agent_id);
    if (q.source) query = query.eq('source', q.source);
    if (q.from) query = query.gte('started_at', q.from);
    if (q.to) query = query.lte('started_at', q.to);
    if (q.search) query = query.or(`caller_number.ilike.%${q.search}%,destination_number.ilike.%${q.search}%,provider_call_id.ilike.%${q.search}%`);
    query = query.order('started_at', { ascending: false }).range((page - 1) * limit, page * limit - 1);

    const { data, count, error } = await query;
    if (error) throw new ApiError(500, 'تعذر تحميل المكالمات: ' + error.message);

    const agentIds = [...new Set((data || []).map((c) => c.agent_id).filter(Boolean))];
    const { data: agents } = agentIds.length
      ? await supabase.from('agents').select('id, name, voice_id').in('id', agentIds)
      : { data: [] };
    const agentMap = {};
    for (const a of agents || []) agentMap[a.id] = a;

    const insights = await buildInsights(organizationId);
    return res.status(200).json({
      calls: (data || []).map((c) => ({ ...c, agent_name: c.agent_id && agentMap[c.agent_id] ? agentMap[c.agent_id].name : 'غير معيّن' })),
      total: count || 0,
      page,
      limit,
      insights,
    });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
