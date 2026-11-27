import supabase from '../db-client.js';
import { withAdmin, AdminApiError } from '../../engine/admin-auth.js';
import { COST_RATES } from '../../engine/index.js';

export default withAdmin(['super_admin', 'finance_manager', 'admin'], async (req, res) => {
  const q = req.query || {};
  const days = Math.min(90, Math.max(1, parseInt(q.days || '30', 10)));
  const since = new Date(); since.setDate(since.getDate() - days);

  let query = supabase.from('usage_records').select('*').gte('created_at', since.toISOString());
  if (q.organization_id) query = query.eq('organization_id', q.organization_id);
  const { data: records, error } = await query.order('created_at', { ascending: false }).limit(3000);
  if (error) throw new AdminApiError(500, error.message);

  const orgIds = [...new Set((records || []).map((r) => r.organization_id))];
  const { data: orgs } = orgIds.length ? await supabase.from('organizations').select('id, name').in('id', orgIds) : { data: [] };
  const orgMap = {}; for (const o of orgs || []) orgMap[o.id] = o.name;

  const { data: callAgg } = await supabase.from('calls').select('id, organization_id, duration_seconds').gte('started_at', since.toISOString()).limit(4000);
  const callCount = (callAgg || []).length;
  const totalMinutes = (callAgg || []).reduce((s, c) => s + (c.duration_seconds || 0), 0) / 60;

  const byType = { stt_minutes: 0, tts_characters: 0, llm_tokens: 0, telephony_minutes: 0 };
  const byProvider = {};
  const byOrg = {};
  const byDay = {};
  const failedRequests = 0;
  let totalCost = 0, sttRequests = 0, ttsRequests = 0, llmRequests = 0;

  for (const r of records || []) {
    totalCost += r.estimated_cost || 0;
    if (byType[r.usage_type] != null) byType[r.usage_type] += r.quantity;
    if (r.usage_type === 'stt_minutes') sttRequests += 1;
    if (r.usage_type === 'tts_characters') ttsRequests += 1;
    if (r.usage_type === 'llm_tokens') llmRequests += 1;
    const p = r.provider || 'unknown';
    if (!byProvider[p]) byProvider[p] = { provider: p, cost: 0, requests: 0, types: new Set() };
    byProvider[p].cost += r.estimated_cost || 0;
    byProvider[p].requests += 1;
    byProvider[p].types.add(r.usage_type);
    if (!byOrg[r.organization_id]) byOrg[r.organization_id] = { organization_id: r.organization_id, name: orgMap[r.organization_id] || '—', cost: 0, stt_minutes: 0, tts_characters: 0, llm_tokens: 0, telephony_minutes: 0, calls: 0 };
    byOrg[r.organization_id].cost += r.estimated_cost || 0;
    if (byOrg[r.organization_id][r.usage_type] != null) byOrg[r.organization_id][r.usage_type] += r.quantity;
    if (r.call_id) byOrg[r.organization_id].call_ids = (byOrg[r.organization_id].call_ids || new Set()).add(r.call_id);
    const d = new Date(r.created_at);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    byDay[key] = (byDay[key] || 0) + (r.estimated_cost || 0);
  }

  const todayKey = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })();
  const monthKey = todayKey.slice(0, 7);
  let monthlyCost = 0;
  for (const [key, cost] of Object.entries(byDay)) if (key.startsWith(monthKey)) monthlyCost += cost;

  const perCall = (records || []).reduce((acc, r) => { if (r.call_id) acc[r.call_id] = (acc[r.call_id] || 0) + (r.estimated_cost || 0); return acc; }, {});
  const topCalls = Object.entries(perCall).sort((a, b) => b[1] - a[1]).slice(0, 10)
    .map(([callId, cost]) => {
      const call = (callAgg || []).find((c) => c.id === callId);
      return { call_id: callId, organization_name: call ? orgMap[call.organization_id] || '—' : '—', duration_seconds: call ? call.duration_seconds : 0, cost: Number(cost.toFixed(4)) };
    });

  const estimatedMargin = (revenue) => revenue - totalCost;

  return res.status(200).json({
    days,
    summary: {
      total_cost: Number(totalCost.toFixed(2)),
      daily_cost_today: Number((byDay[todayKey] || 0).toFixed(2)),
      monthly_cost: Number(monthlyCost.toFixed(2)),
      avg_cost_per_call: callCount ? Number((totalCost / callCount).toFixed(4)) : 0,
      avg_cost_per_minute: totalMinutes > 0 ? Number((totalCost / totalMinutes).toFixed(4)) : 0,
      calls: callCount,
      minutes: Number(totalMinutes.toFixed(1)),
    },
    providers: {
      stt: { requests: sttRequests, minutes: Number(byType.stt_minutes.toFixed(1)), cost: Number((records || []).filter((r) => r.usage_type === 'stt_minutes').reduce((s, r) => s + r.estimated_cost, 0).toFixed(2)), failure_rate: 0 },
      tts: { requests: ttsRequests, characters: Math.round(byType.tts_characters), cost: Number((records || []).filter((r) => r.usage_type === 'tts_characters').reduce((s, r) => s + r.estimated_cost, 0).toFixed(2)), failure_rate: 0 },
      llm: { model: 'llama-3.3-70b-versatile', requests: llmRequests, tokens: Math.round(byType.llm_tokens), cost: Number((records || []).filter((r) => r.usage_type === 'llm_tokens').reduce((s, r) => s + r.estimated_cost, 0).toFixed(2)) },
    },
    by_provider: Object.values(byProvider).map((p) => ({ provider: p.provider, cost: Number(p.cost.toFixed(2)), requests: p.requests, types: [...p.types] })).sort((a, b) => b.cost - a.cost),
    by_organization: Object.values(byOrg).map((o) => ({
      organization_id: o.organization_id,
      name: o.name,
      cost: Number(o.cost.toFixed(2)),
      stt_minutes: Number(o.stt_minutes.toFixed(1)),
      tts_characters: Math.round(o.tts_characters),
      llm_tokens: Math.round(o.llm_tokens),
      telephony_minutes: Number(o.telephony_minutes.toFixed(1)),
      calls: o.call_ids ? o.call_ids.size : 0,
    })).sort((a, b) => b.cost - a.cost),
    by_day: Object.keys(byDay).sort().slice(-14).map((k) => ({ date: k, cost: Number(byDay[k].toFixed(2)) })),
    top_calls: topCalls,
    rates: { unit_costs: COST_RATES, note: 'التكاليف محسوبة من سجلات استخدام فعلية بأسعار المزودين المهيأة' },
    failed_requests: failedRequests,
  });
});
