import supabase from '../db-client.js';
import { withAdmin, adminAudit, AdminApiError } from '../../engine/admin-auth.js';

const WRITE_ROLES = ['super_admin', 'admin', 'technical_operator'];

export default withAdmin(WRITE_ROLES, async (req, res, { staff }) => {
  const q = req.query || {};

  if (req.method === 'GET' && q.id) {
    const { data: agent } = await supabase.from('agents').select('*').eq('id', q.id).maybeSingle();
    if (!agent) throw new AdminApiError(404, 'الوكيل غير موجود');
    const [org, calls, events, usage] = await Promise.all([
      supabase.from('organizations').select('id, name').eq('id', agent.organization_id).maybeSingle(),
      supabase.from('calls').select('id, status, outcome, duration_seconds, started_at, barge_in_count').eq('agent_id', agent.id).order('started_at', { ascending: false }).limit(200),
      supabase.from('call_events').select('event_type, payload, created_at, call_id').order('created_at', { ascending: false }).limit(400),
      supabase.from('usage_records').select('usage_type, quantity, estimated_cost, provider').eq('agent_id', agent.id).limit(1000),
    ]);
    const agentCallIds = new Set((calls.data || []).map((c) => c.id));
    const diagnostics = (events.data || []).filter((e) => e.call_id && agentCallIds.has(e.call_id) && /error|fail|cancel/i.test(e.event_type)).slice(0, 20);
    return res.status(200).json({
      agent,
      organization: org.data || null,
      calls: calls.data || [],
      diagnostics,
      usage_summary: (usage.data || []).reduce((acc, u) => {
        acc[u.usage_type] = (acc[u.usage_type] || 0) + u.quantity;
        acc.cost = (acc.cost || 0) + (u.estimated_cost || 0);
        return acc;
      }, {}),
    });
  }

  if (req.method === 'GET') {
    const page = Math.max(1, parseInt(q.page || '1', 10));
    const limit = Math.min(60, Math.max(5, parseInt(q.limit || '25', 10)));
    let query = supabase.from('agents').select('*', { count: 'exact' });
    if (q.search) query = query.ilike('name', `%${q.search}%`);
    if (q.status) query = query.eq('status', q.status);
    const { data, count, error } = await query.order('created_at', { ascending: false }).range((page - 1) * limit, page * limit - 1);
    if (error) throw new AdminApiError(500, error.message);

    const agentIds = (data || []).map((a) => a.id);
    const orgIds = [...new Set((data || []).map((a) => a.organization_id))];
    const [orgs, calls, usage, providerSettings] = await Promise.all([
      orgIds.length ? supabase.from('organizations').select('id, name, status').in('id', orgIds) : { data: [] },
      agentIds.length ? supabase.from('calls').select('agent_id, status, outcome, duration_seconds, turn_count').in('agent_id', agentIds).limit(4000) : { data: [] },
      agentIds.length ? supabase.from('usage_records').select('agent_id, usage_type, quantity, estimated_cost').in('agent_id', agentIds).limit(4000) : { data: [] },
      supabase.from('ai_providers').select('category, name, model').eq('is_default', true),
    ]);
    const orgMap = {};
    for (const o of orgs.data || []) orgMap[o.id] = o;
    const providerMap = {};
    for (const p of providerSettings.data || []) providerMap[p.category] = p;

    return res.status(200).json({
      agents: (data || []).map((agent) => {
        const aCalls = (calls.data || []).filter((c) => c.agent_id === agent.id);
        const aCompleted = aCalls.filter((c) => c.status === 'completed');
        const aUsage = (usage.data || []).filter((u) => u.agent_id === agent.id);
        const minutes = aUsage.filter((u) => u.usage_type === 'stt_minutes' || u.usage_type === 'telephony_minutes').reduce((s, u) => s + u.quantity, 0);
        return {
          ...agent,
          organization: orgMap[agent.organization_id] || null,
          llm_model: providerMap.llm ? providerMap.llm.model : null,
          calls_count: aCalls.length,
          completed: aCompleted.length,
          transferred: aCalls.filter((c) => c.outcome === 'transferred').length,
          failed: aCalls.filter((c) => c.status === 'failed').length,
          success_rate: aCalls.length ? Number(((aCompleted.length / aCalls.length) * 100).toFixed(1)) : 0,
          minutes: Number(minutes.toFixed(1)),
          avg_duration: aCompleted.length ? Math.round(aCompleted.reduce((s, c) => s + c.duration_seconds, 0) / aCompleted.length) : 0,
          cost: Number(aUsage.reduce((s, u) => s + (u.estimated_cost || 0), 0).toFixed(2)),
        };
      }),
      total: count || 0,
      page,
      limit,
    });
  }

  const { id, action } = req.body || {};
  if (!id) throw new AdminApiError(400, 'معرّف الوكيل مطلوب');

  if (action === 'set_status') {
    const status = ['active', 'paused', 'draft'].includes(body.status) ? body.status : 'paused';
    const { error } = await supabase.from('agents').update({ status, updated_at: new Date().toISOString() }).eq('id', id);
    if (error) throw new AdminApiError(500, 'تعذر تحديث حالة الوكيل');
    await adminAudit(staff, 'agent.status_changed', 'agent', id, { to: status });
    return res.status(200).json({ ok: true, status });
  }

  throw new AdminApiError(400, 'إجراء غير معروف');
});
