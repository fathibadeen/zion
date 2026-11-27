import supabase from '../db-client.js';
import { withAdmin, adminAudit, AdminApiError } from '../../engine/admin-auth.js';

const FORCE_END_ROLES = ['super_admin', 'technical_operator'];

export default withAdmin(['super_admin', 'admin', 'support_agent', 'technical_operator', 'finance_manager'], async (req, res, { staff }) => {
  const q = req.query || {};

  // مكالمات مباشرة (جارية)
  if (req.method === 'GET' && q.mode === 'live') {
    const { data: calls, error } = await supabase
      .from('calls')
      .select('*')
      .eq('status', 'active')
      .order('started_at', { ascending: false })
      .limit(60);
    if (error) throw new AdminApiError(500, error.message);
    const agentIds = [...new Set((calls || []).map((c) => c.agent_id).filter(Boolean))];
    const orgIds = [...new Set((calls || []).map((c) => c.organization_id))];
    const [agents, orgs, trunks] = await Promise.all([
      agentIds.length ? supabase.from('agents').select('id, name, voice_id, dialect').in('id', agentIds) : { data: [] },
      orgIds.length ? supabase.from('organizations').select('id, name, status').in('id', orgIds) : { data: [] },
      supabase.from('sip_providers').select('name, status, type'),
    ]);
    const agentMap = {};
    for (const a of agents.data || []) agentMap[a.id] = a;
    const orgMap = {};
    for (const o of orgs.data || []) orgMap[o.id] = o;
    const sipProvider = (trunks.data || [])[0] || null;

    return res.status(200).json({
      calls: (calls || []).map((c) => {
        const agent = c.agent_id ? agentMap[c.agent_id] : null;
        return {
          ...c,
          agent_name: agent ? agent.name : '—',
          voice: agent ? agent.voice_id : '—',
          organization_name: orgMap[c.organization_id]?.name || '—',
          sip_status: c.source === 'browser_test' ? 'WebRTC (اختبار)' : sipProvider ? `PJSIP/${sipProvider.name} — ${sipProvider.status}` : 'PJSIP — غير مهيأ',
          engine_status: c.session_state ? 'متصلة بالمحرك' : 'بدون جلسة',
        };
      }),
      sip_provider: sipProvider,
    });
  }

  // تفاصيل مكالمة (مراحل المحادثة) — بدون تسجيلات أو نصوص حساسة إلا بصلاحية
  if (req.method === 'GET' && q.id) {
    const { data: call } = await supabase.from('calls').select('*').eq('id', q.id).maybeSingle();
    if (!call) throw new AdminApiError(404, 'المكالمة غير موجودة');
    const [agent, org, events, usage, transcriptsReq] = await Promise.all([
      call.agent_id ? supabase.from('agents').select('id, name, voice_id').eq('id', call.agent_id).maybeSingle() : { data: null },
      supabase.from('organizations').select('id, name').eq('id', call.organization_id).maybeSingle(),
      supabase.from('call_events').select('*').eq('call_id', call.id).order('sequence', { ascending: true }).limit(200),
      supabase.from('usage_records').select('*').eq('call_id', call.id),
      staff.role === 'super_admin' || staff.role === 'admin'
        ? supabase.from('transcripts').select('speaker, content, starts_at, confidence').eq('call_id', call.id).order('starts_at', { ascending: true })
        : Promise.resolve({ data: null }),
    ]);

    const stageTimings = {};
    for (const e of events.data || []) {
      if (/^stt\./.test(e.event_type)) stageTimings.stt = stageTimings.stt || e.payload;
      if (/^llm\./.test(e.event_type)) stageTimings.llm = stageTimings.llm || e.payload;
      if (/^tts\./.test(e.event_type)) stageTimings.tts = stageTimings.tts || e.payload;
    }
    const errors = (events.data || []).filter((e) => /error|fail/i.test(e.event_type));

    return res.status(200).json({
      call,
      agent: agent.data || null,
      organization: org.data || null,
      events: events.data || [],
      stage_timings: stageTimings,
      errors,
      usage: usage.data || [],
      transcripts: transcriptsReq.data,
      transcripts_restricted: transcriptsReq.data === null,
    });
  }

  // سجل المكالمات
  if (req.method === 'GET') {
    const page = Math.max(1, parseInt(q.page || '1', 10));
    const limit = Math.min(50, Math.max(5, parseInt(q.limit || '20', 10)));
    let query = supabase.from('calls').select('*', { count: 'exact' });
    if (q.status) query = query.eq('status', q.status);
    if (q.outcome) query = query.eq('outcome', q.outcome);
    if (q.organization_id) query = query.eq('organization_id', q.organization_id);
    if (q.agent_id) query = query.eq('agent_id', q.agent_id);
    if (q.source) query = query.eq('source', q.source);
    if (q.from) query = query.gte('started_at', q.from);
    if (q.to) query = query.lte('started_at', q.to);
    if (q.search) query = query.or(`caller_number.ilike.%${q.search}%,session_id.ilike.%${q.search}%`);
    const { data, count, error } = await query.order('started_at', { ascending: false }).range((page - 1) * limit, page * limit - 1);
    if (error) throw new AdminApiError(500, error.message);
    const orgIds = [...new Set((data || []).map((c) => c.organization_id))];
    const agentIds = [...new Set((data || []).map((c) => c.agent_id).filter(Boolean))];
    const [orgs, agents] = await Promise.all([
      orgIds.length ? supabase.from('organizations').select('id, name').in('id', orgIds) : { data: [] },
      agentIds.length ? supabase.from('agents').select('id, name').in('id', agentIds) : { data: [] },
    ]);
    const orgMap = {}; for (const o of orgs.data || []) orgMap[o.id] = o.name;
    const agentMap = {}; for (const a of agents.data || []) agentMap[a.id] = a.name;
    return res.status(200).json({
      calls: (data || []).map((c) => ({ ...c, organization_name: orgMap[c.organization_id] || '—', agent_name: c.agent_id ? agentMap[c.agent_id] || '—' : '—' })),
      total: count || 0,
      page,
      limit,
    });
  }

  // إنهاء مكالمة جارية — صلاحية خاصة
  if (req.method === 'POST') {
    if (!FORCE_END_ROLES.includes(staff.role)) throw new AdminApiError(403, 'إنهاء مكالمة جارية يتطلب Super Admin أو Technical Operator');
    const { call_id, reason } = req.body || {};
    if (!call_id) throw new AdminApiError(400, 'معرّف المكالمة مطلوب');
    const { data: call } = await supabase.from('calls').select('id, status, organization_id').eq('id', call_id).maybeSingle();
    if (!call) throw new AdminApiError(404, 'المكالمة غير موجودة');
    if (call.status !== 'active') throw new AdminApiError(400, 'المكالمة ليست جارية');
    const now = new Date().toISOString();
    await supabase.from('calls').update({ status: 'completed', outcome: 'failed', ended_at: now, hangup_cause: 'admin_force_end' }).eq('id', call_id);
    await supabase.from('call_events').insert({
      call_id: call_id,
      organization_id: call.organization_id,
      event_type: 'session.force_ended_by_admin',
      payload: { by: staff.email, role: staff.role, reason: reason || 'إنهاء إداري' },
    });
    await adminAudit(staff, 'call.force_ended', 'call', call_id, { reason: reason || 'إنهاء إداري', organization_id: call.organization_id });
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
