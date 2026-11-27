import supabase from '../db-client.js';
import { withAdmin, AdminApiError } from '../../engine/admin-auth.js';

function dayKey(d) {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

function toCsv(rows, headers) {
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.join(',')];
  for (const row of rows) lines.push(headers.map((h) => esc(row[h])).join(','));
  return '\uFEFF' + lines.join('\n');
}

export default withAdmin([], async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ error: 'استخدم GET' });
  const q = req.query || {};
  const days = Math.min(90, Math.max(1, parseInt(q.days || '30', 10)));
  const since = new Date(); since.setDate(since.getDate() - days);

  let callQuery = supabase.from('calls').select('id, organization_id, agent_id, caller_number, status, outcome, duration_seconds, started_at, barge_in_count, turn_count, source').gte('started_at', since.toISOString());
  if (q.organization_id) callQuery = callQuery.eq('organization_id', q.organization_id);
  if (q.status) callQuery = callQuery.eq('status', q.status);
  if (q.outcome) callQuery = callQuery.eq('outcome', q.outcome);
  if (q.agent_id) callQuery = callQuery.eq('agent_id', q.agent_id);
  const { data: calls, error } = await callQuery.order('started_at', { ascending: false }).limit(4000);
  if (error) throw new AdminApiError(500, error.message);

  const orgIds = [...new Set((calls || []).map((c) => c.organization_id))];
  const agentIds = [...new Set((calls || []).map((c) => c.agent_id).filter(Boolean))];
  const [orgs, agents, plans, subs, usage] = await Promise.all([
    orgIds.length ? supabase.from('organizations').select('id, name, plan').in('id', orgIds) : { data: [] },
    agentIds.length ? supabase.from('agents').select('id, name, voice_id').in('id', agentIds) : { data: [] },
    supabase.from('plans').select('id, name'),
    supabase.from('subscriptions').select('organization_id, plan_id'),
    supabase.from('usage_records').select('organization_id, usage_type, quantity, estimated_cost, provider').gte('created_at', since.toISOString()).limit(4000),
  ]);
  const orgMap = {}; for (const o of orgs.data || []) orgMap[o.id] = o;
  const agentMap = {}; for (const a of agents.data || []) agentMap[a.id] = a;
  const planMap = {}; for (const p of plans.data || []) planMap[p.id] = p.name;
  const subMap = {}; for (const s of subs.data || []) subMap[s.organization_id] = planMap[s.plan_id] || '—';
  const usageByCall = {};
  for (const u of usage.data || []) {
    if (!u.organization_id) continue;
    if (!usageByCall[u.organization_id]) usageByCall[u.organization_id] = { cost: 0, byType: {} };
    usageByCall[u.organization_id].cost += u.estimated_cost || 0;
    if (usageByCall[u.organization_id].byType[u.usage_type] != null) usageByCall[u.organization_id].byType[u.usage_type] += u.quantity;
  }

  let filtered = calls || [];
  if (q.plan) filtered = filtered.filter((c) => subMap[c.organization_id] === q.plan);

  const rows = filtered.map((c) => ({
    date: dayKey(c.started_at),
    organization: orgMap[c.organization_id]?.name || '—',
    plan: subMap[c.organization_id] || '—',
    agent: c.agent_id ? agentMap[c.agent_id]?.name || '—' : '—',
    caller: c.caller_number || '—',
    status: c.status,
    outcome: c.outcome || '—',
    duration_seconds: c.duration_seconds || 0,
    turns: c.turn_count || 0,
    barge_ins: c.barge_in_count || 0,
    source: c.source,
  }));

  if (q.format === 'csv') {
    const csv = toCsv(rows, ['date', 'organization', 'plan', 'agent', 'caller', 'status', 'outcome', 'duration_seconds', 'turns', 'barge_ins', 'source']);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="sawti-report-${dayKey(new Date())}.csv"`);
    return res.status(200).send(csv);
  }

  // ملخصات للتقرير
  const byDay = {};
  for (const r of rows) {
    if (!byDay[r.date]) byDay[r.date] = { date: r.date, total: 0, completed: 0, failed: 0, transferred: 0 };
    byDay[r.date].total += 1;
    if (r.status === 'completed') byDay[r.date].completed += 1;
    if (r.status === 'failed') byDay[r.date].failed += 1;
    if (r.outcome === 'transferred') byDay[r.date].transferred += 1;
  }
  const byOrg = {};
  for (const r of rows) {
    if (!byOrg[r.organization]) byOrg[r.organization] = { organization: r.organization, plan: r.plan, calls: 0, completed: 0, avg_duration: 0, usage_cost: 0, duration_sum: 0 };
    byOrg[r.organization].calls += 1;
    if (r.status === 'completed') byOrg[r.organization].completed += 1;
    byOrg[r.organization].duration_sum += r.duration_seconds;
  }
  const orgUsage = {};
  for (const [orgId, u] of Object.entries(usageByCall)) orgUsage[orgMap[orgId]?.name || orgId.slice(0, 8)] = u;
  for (const org of Object.values(byOrg)) {
    org.avg_duration = org.calls ? Math.round(org.duration_sum / org.calls) : 0;
    org.usage_cost = Number(((orgUsage[org.organization] || {}).cost || 0).toFixed(2));
  }

  return res.status(200).json({
    days,
    filters: { organization_id: q.organization_id || null, plan: q.plan || null, status: q.status || null, outcome: q.outcome || null, agent_id: q.agent_id || null },
    totals: {
      calls: rows.length,
      completed: rows.filter((r) => r.status === 'completed').length,
      failed: rows.filter((r) => r.status === 'failed').length,
      transferred: rows.filter((r) => r.outcome === 'transferred').length,
      avg_duration: rows.length ? Math.round(rows.reduce((s, r) => s + r.duration_seconds, 0) / rows.length) : 0,
    },
    by_day: Object.values(byDay).sort((a, b) => a.date.localeCompare(b.date)),
    by_organization: Object.values(byOrg).sort((a, b) => b.calls - a.calls),
    rows: rows.slice(0, 200),
    csv_url: `/api/admin/reports?format=csv&days=${days}${q.organization_id ? `&organization_id=${q.organization_id}` : ''}${q.status ? `&status=${q.status}` : ''}${q.outcome ? `&outcome=${q.outcome}` : ''}${q.plan ? `&plan=${q.plan}` : ''}${q.agent_id ? `&agent_id=${q.agent_id}` : ''}`,
    export_note: 'تصدير CSV متاح الآن (بترميز UTF-8 BOM للعربية) — تصدير PDF مجدول لإصدار لاحق',
    definitions: {
      calls: 'مجموع المكالمات في الفترة (كل الشركات أو المفلترة)',
      completed: 'مكالمات انتهت بحل ذاتي دون تحويل',
      transferred: 'مكالمات حُوّلت لموظف بشري',
      failed: 'مكالمات فشلت (اتصال/محرك)',
      avg_duration: 'مجموع المدد ÷ عدد المكالمات',
      csv_columns: 'date, organization, plan, agent, caller, status, outcome, duration_seconds, turns, barge_ins, source',
    },
  });
});
