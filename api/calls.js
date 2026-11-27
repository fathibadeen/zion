import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../engine/api-helpers.js';
import supabase from './db-client.js';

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

    return res.status(200).json({
      calls: (data || []).map((c) => ({ ...c, agent_name: c.agent_id && agentMap[c.agent_id] ? agentMap[c.agent_id].name : 'غير معيّن' })),
      total: count || 0,
      page,
      limit,
    });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
