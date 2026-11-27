import supabase from '../db-client.js';
import { withAdmin } from '../../engine/admin-auth.js';

function dayKey(d) {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

export default withAdmin([], async (req, res) => {
  const now = new Date();
  const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0);
  const monthAgo = new Date(now); monthAgo.setDate(monthAgo.getDate() - 30);
  const twoWeeksAgo = new Date(now); twoWeeksAgo.setDate(twoWeeksAgo.getDate() - 14);

  const [orgsRes, subsRes, plansRes, callsToday, activeCalls, calls14, usageRes, invoicesRes, usersCount, staffRes] = await Promise.all([
    supabase.from('organizations').select('id, name, status, plan, created_at').limit(1000),
    supabase.from('subscriptions').select('id, organization_id, plan_id, status, billing_cycle, started_at, current_period_end').limit(1000),
    supabase.from('plans').select('*').limit(50),
    supabase.from('calls').select('*', { count: 'exact', head: true }).gte('started_at', todayStart.toISOString()),
    supabase.from('calls').select('*', { count: 'exact', head: true }).eq('status', 'active'),
    supabase.from('calls').select('id, status, outcome, duration_seconds, started_at, agent_id, organization_id, barge_in_count, turn_count').gte('started_at', twoWeeksAgo.toISOString()).order('started_at', { ascending: false }).limit(1000),
    supabase.from('usage_records').select('organization_id, usage_type, quantity, estimated_cost, provider, created_at').gte('created_at', monthAgo.toISOString()).limit(1000),
    supabase.from('invoices').select('id, organization_id, amount, status, issued_at, paid_at, period_start').limit(1000),
    supabase.from('users').select('id', { count: 'exact', head: true }),
    supabase.from('platform_staff').select('id, role, status', { count: 'exact' }),
  ]);

  const orgs = orgsRes.data || [];
  const subs = subsRes.data || [];
  const plans = plansRes.data || [];
  const calls = calls14.data || [];
  const usage = usageRes.data || [];
  const invoices = invoicesRes.data || [];
  const planMap = {};
  for (const p of plans) planMap[p.id] = p;

  const subByOrg = {};
  for (const s of subs) subByOrg[s.organization_id] = s;
  const paidSubs = subs.filter((s) => s.status === 'active' && s.plan_id);
  const mrr = paidSubs.reduce((sum, s) => {
    const plan = planMap[s.plan_id];
    if (!plan) return sum;
    return sum + (s.billing_cycle === 'yearly' ? plan.price_monthly : plan.price_monthly);
  }, 0);
  const overdueSubs = subs.filter((s) => s.status === 'past_due').length;

  const completed = calls.filter((c) => c.status === 'completed');
  const transferred = calls.filter((c) => c.outcome === 'transferred');
  const failed = calls.filter((c) => c.status === 'failed');
  const withDur = calls.filter((c) => c.duration_seconds > 0);

  // متوسط استجابة الوكيل: الفرق بين مقطع المتصل ورد الوكيل التالي (عينة آخر 60 مكالمة)
  const sampleIds = calls.slice(0, 60).map((c) => c.id);
  let responseTotal = 0, responseCount = 0;
  if (sampleIds.length) {
    const { data: transcripts } = await supabase.from('transcripts').select('call_id, speaker, starts_at').in('call_id', sampleIds).order('starts_at', { ascending: true }).limit(800);
    for (const callId of sampleIds) {
      const rows = (transcripts || []).filter((t) => t.call_id === callId);
      for (let i = 0; i < rows.length - 1; i++) {
        if (rows[i].speaker === 'caller' && rows[i + 1].speaker === 'agent') {
          responseTotal += Math.max(0.5, (rows[i + 1].starts_at || 0) - (rows[i].starts_at || 0));
          responseCount += 1;
        }
      }
    }
  }

  const ai = { stt_minutes: 0, tts_characters: 0, llm_tokens: 0, telephony_minutes: 0, cost: 0, stt_requests: 0, tts_requests: 0, llm_requests: 0 };
  const costByProvider = {};
  const usageByOrg = {};
  for (const u of usage) {
    ai.cost += u.estimated_cost || 0;
    if (ai[u.usage_type] != null) ai[u.usage_type] += u.quantity || 0;
    const reqKey = u.usage_type === 'stt_minutes' ? 'stt_requests' : u.usage_type === 'tts_characters' ? 'tts_requests' : 'llm_requests';
    ai[reqKey] += 1;
    costByProvider[u.provider] = (costByProvider[u.provider] || 0) + (u.estimated_cost || 0);
    usageByOrg[u.organization_id] = (usageByOrg[u.organization_id] || 0) + (u.estimated_cost || 0);
  }

  const orgNameMap = {};
  for (const o of orgs) orgNameMap[o.id] = o.name;

  const callsByDay = {};
  for (let i = 13; i >= 0; i--) {
    const d = new Date(now); d.setDate(d.getDate() - i);
    callsByDay[dayKey(d)] = { date: dayKey(d), total: 0, completed: 0, failed: 0 };
  }
  for (const c of calls) {
    const k = dayKey(c.started_at);
    if (callsByDay[k]) {
      callsByDay[k].total += 1;
      if (c.status === 'completed') callsByDay[k].completed += 1;
      if (c.status === 'failed') callsByDay[k].failed += 1;
    }
  }

  const orgGrowth = {};
  for (const o of orgs) {
    const d = new Date(o.created_at);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    orgGrowth[k] = (orgGrowth[k] || 0) + 1;
  }

  const revenueByMonth = {};
  for (const inv of invoices) {
    if (inv.status !== 'paid' || !inv.paid_at) continue;
    const d = new Date(inv.paid_at);
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    revenueByMonth[k] = (revenueByMonth[k] || 0) + (inv.amount || 0);
  }

  const revenueTotal = invoices.filter((i) => i.status === 'paid').reduce((s, i) => s + (i.amount || 0), 0);
  const paidInvoices = invoices.filter((i) => i.status === 'paid').length;
  const openInvoices = invoices.filter((i) => i.status === 'open').length;
  const overdueInvoices = invoices.filter((i) => i.status === 'overdue').length;

  return res.status(200).json({
    business: {
      organizations_total: orgs.length,
      organizations_active: orgs.filter((o) => o.status === 'active').length,
      organizations_trial: subs.filter((s) => s.status === 'trial').length,
      organizations_suspended: orgs.filter((o) => o.status === 'suspended').length,
      users_total: usersCount.count || 0,
      staff_total: staffRes.count || 0,
      paid_subscriptions: paidSubs.length,
      overdue_subscriptions: overdueSubs,
      mrr: Number(mrr.toFixed(0)),
      arr: Number((mrr * 12).toFixed(0)),
    },
    telephony: {
      calls_today: callsToday.count || 0,
      active_now: activeCalls.count || 0,
      completed_14d: completed.length,
      failed_14d: failed.length,
      transferred_14d: transferred.length,
      avg_duration_seconds: withDur.length ? Math.round(withDur.reduce((s, c) => s + c.duration_seconds, 0) / withDur.length) : 0,
      avg_agent_response_seconds: responseCount ? Number((responseTotal / responseCount).toFixed(1)) : 0,
    },
    ai: {
      active_agents: 0,
      stt_minutes: Number(ai.stt_minutes.toFixed(1)),
      tts_characters: Math.round(ai.tts_characters),
      llm_tokens: Math.round(ai.llm_tokens),
      stt_requests: ai.stt_requests,
      tts_requests: ai.tts_requests,
      llm_requests: ai.llm_requests,
      provider_cost: Number(ai.cost.toFixed(2)),
      avg_cost_per_call: calls.length ? Number((ai.cost / calls.length).toFixed(4)) : 0,
    },
    finance: {
      revenue_total: Number(revenueTotal.toFixed(2)),
      paid_invoices: paidInvoices,
      open_invoices: openInvoices,
      overdue_invoices: overdueInvoices,
    },
    charts: {
      orgs_growth: Object.keys(orgGrowth).sort().slice(-12).map((k) => ({ label: k, value: orgGrowth[k] })),
      revenue_monthly: Object.keys(revenueByMonth).sort().slice(-12).map((k) => ({ label: k, value: Number(revenueByMonth[k].toFixed(0)) })),
      calls_daily: Object.values(callsByDay),
      usage_by_org: Object.entries(usageByOrg).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([id, cost]) => ({ label: orgNameMap[id] || id.slice(0, 8), value: Number(cost.toFixed(2)) })),
      cost_by_provider: Object.entries(costByProvider).map(([p, c]) => ({ label: p, value: Number(c.toFixed(2)) })),
      success_rate: [
        { key: 'completed', label: 'مكتملة', value: completed.length, color: '#059669' },
        { key: 'transferred', label: 'محوّلة لموظف', value: transferred.length, color: '#0D9488' },
        { key: 'abandoned', label: 'مهجورة', value: calls.filter((c) => c.status === 'abandoned').length, color: '#D97706' },
        { key: 'failed', label: 'فاشلة', value: failed.length, color: '#DC2626' },
      ],
    },
  });
});
