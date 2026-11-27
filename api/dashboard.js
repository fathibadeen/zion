import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../engine/api-helpers.js';
import supabase from './db-client.js';
import { resolveEngineStatus } from '../engine/index.js';

function dayKey(date) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** كاش خادمي للوحة التحكم: 30 ثانية لكل شركة (سقف 500 شركة). */
const dashboardCache = new Map();
const DASHBOARD_CACHE_MAX = 500;
function cacheStore(orgId, range, payload) {
  if (dashboardCache.size >= DASHBOARD_CACHE_MAX) {
    const oldest = dashboardCache.keys().next().value;
    dashboardCache.delete(oldest);
  }
  dashboardCache.set(orgId, { range, payload, at: Date.now() });
}

export default withApi(async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ error: 'الطريقة غير مدعومة' });
  const engineStatus = await resolveEngineStatus();
  // فلاتر زمنية: today | 7d | 30d | custom (from/to) + إدراج/استثناء المكالمات التجريبية
  const q = req.query || {};
  const range = q.range || '7d';

  const now = new Date();
  let since = new Date(now);
  if (range === 'today') since.setHours(0, 0, 0, 0);
  else if (range === '7d') since.setDate(now.getDate() - 7);
  else if (range === '30d') since.setDate(now.getDate() - 30);
  else if (range === 'custom' && (q.from || q.to)) {
    since = q.from ? new Date(q.from) : new Date(0);
    if (q.to) { const end = new Date(q.to); end.setHours(23, 59, 59, 999); now.setTime(end.getTime()); }
  }
  const includeTests = q.include_tests === 'true';
  const sinceIso = since.toISOString();
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);

  /* كاش خادمي قصير المدى (30 ثانية لكل شركة+نطاق): لوحة التحكم أثقل مسار لأنها
     تجمع من 7 جداول دفعة واحدة، وجداولنا بلا فهارس مركبة بعد — الكاش يقلب
     كل فحوص التسلسل المتكررة إلى استعلام واحد لكل نصف دقيقة لكل شركة. */
  const CACHE_TTL_MS = 30_000;
  const __cache = dashboardCache.get(organizationId);
  if (__cache && Date.now() - __cache.at < CACHE_TTL_MS && __cache.range === range) {
    res.setHeader('X-Sawti-Cache', 'HIT');
    return res.status(200).json(__cache.payload);
  }

  const todayStart = new Date(now); todayStart.setHours(0, 0, 0, 0);
  const yesterdayStart = new Date(todayStart); yesterdayStart.setDate(yesterdayStart.getDate() - 1);
  const weekAgo = new Date(now); weekAgo.setDate(weekAgo.getDate() - 7);
  const twoWeeksAgo = new Date(now); twoWeeksAgo.setDate(twoWeeksAgo.getDate() - 14);
  const monthAgo = new Date(now); monthAgo.setDate(monthAgo.getDate() - 30);

  const [todayCount, yesterdayCount, activeCount, recentCalls, usageRows, agents, testCalls] = await Promise.all([
    supabase.from('calls').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).gte('started_at', sinceIso).neq('source', 'browser_test'),
    supabase.from('calls').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).gte('started_at', yesterdayStart.toISOString()).lt('started_at', todayStart.toISOString()),
    supabase.from('calls').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('status', 'active'),
    supabase.from('calls')
      .select('id, agent_id, status, outcome, duration_seconds, started_at, barge_in_count, turn_count, source, direction, caller_number')
      .eq('organization_id', organizationId)
      .gte('started_at', sinceIso).neq('source', 'browser_test')
      .order('started_at', { ascending: false })
      .limit(400),
    supabase.from('usage_records')
      .select('usage_type, quantity, estimated_cost, provider, created_at')
      .eq('organization_id', organizationId)
      .gte('created_at', sinceIso)
      .limit(400),
    supabase.from('agents').select('id, name, status, voice_id, dialect, personality').eq('organization_id', organizationId),
    supabase.from('calls').select('id, status, outcome, duration_seconds, started_at', { count: 'exact' }).eq('organization_id', organizationId).eq('source', 'browser_test').gte('started_at', sinceIso),
  ]);

  const calls = recentCalls.data || [];
  const testCallsCount = testCalls.count || 0;
  const todayCalls = calls.filter((c) => new Date(c.started_at) >= todayStart);
  const weekCalls = calls.filter((c) => new Date(c.started_at) >= since);

  const completed = calls.filter((c) => c.status === 'completed');
  const transferred = calls.filter((c) => c.outcome === 'transferred');
  const abandoned = calls.filter((c) => c.status === 'abandoned');
  const failed = calls.filter((c) => c.status === 'failed');
  const withDuration = completed.concat(transferred).filter((c) => (c.duration_seconds || 0) > 0);
  const avgDuration = withDuration.length ? Math.round(withDuration.reduce((s, c) => s + c.duration_seconds, 0) / withDuration.length) : 0;
  const resolved = completed.filter((c) => c.outcome === 'resolved' || c.outcome === 'answered');

  // مكالمات لكل يوم (آخر 14 يوم)
  const daySpan = range === 'today' ? 1 : Math.min(90, Math.max(1, Math.round((now - since) / 86400000)));
  const byDay = {};
  for (let i = daySpan - 1; i >= 0; i--) {
    const d = new Date(now); d.setDate(d.getDate() - i);
    byDay[dayKey(d)] = { date: dayKey(d), total: 0, transferred: 0, completed: 0, abandoned: 0 };
  }
  for (const c of calls) {
    const key = dayKey(c.started_at);
    if (byDay[key]) {
      byDay[key].total += 1;
      if (c.outcome === 'transferred') byDay[key].transferred += 1;
      if (c.status === 'completed') byDay[key].completed += 1;
      if (c.status === 'abandoned') byDay[key].abandoned += 1;
    }
  }

  // الاستهلاك
  const usage = { stt_minutes: 0, tts_characters: 0, llm_tokens: 0, telephony_minutes: 0, cost: 0, by_day: {} };
  for (const u of usageRows.data || []) {
    usage.cost += u.estimated_cost || 0;
    if (usage[u.usage_type] != null) usage[u.usage_type] += u.quantity || 0;
    const key = dayKey(u.created_at);
    if (!usage.by_day[key]) usage.by_day[key] = { date: key, cost: 0, stt_minutes: 0, tts_characters: 0, llm_tokens: 0 };
    usage.by_day[key].cost += u.estimated_cost || 0;
    if (usage.by_day[key][u.usage_type] != null) usage.by_day[key][u.usage_type] += u.quantity || 0;
  }
  const usageDays = Object.keys(usage.by_day).sort().slice(-14).map((k) => usage.by_day[k]);

  // أداء الوكلاء
  const agentStats = (agents.data || []).map((a) => {
    const aCalls = calls.filter((c) => c.agent_id === a.id);
    const aCompleted = aCalls.filter((c) => c.status === 'completed');
    const aTransferred = aCalls.filter((c) => c.outcome === 'transferred');
    return {
      id: a.id,
      name: a.name,
      status: a.status,
      voice_id: a.voice_id,
      calls: aCalls.length,
      completed: aCompleted.length,
      transferred: aTransferred.length,
      avg_duration: aCompleted.length ? Math.round(aCompleted.reduce((s, c) => s + (c.duration_seconds || 0), 0) / aCompleted.length) : 0,
      barge_ins: aCalls.reduce((s, c) => s + (c.barge_in_count || 0), 0),
    };
  }).sort((x, y) => y.calls - x.calls);

  res.setHeader('X-Sawti-Cache', 'MISS');
  const __payload = {
    calls_today: todayCount.count || 0,
    test_calls: testCallsCount,
    range,
    range_since: sinceIso,
    calls_yesterday: yesterdayCount.count || 0,
    active_calls: activeCount.count || 0,
    calls_in_range: calls.length,
    calls_since_week: weekCalls.length,
    avg_duration_seconds: avgDuration,
    resolved_count: resolved.length,
    transfer_rate: calls.length ? Number(((transferred.length / calls.length) * 100).toFixed(1)) : 0,
    resolution_rate: calls.length ? Number(((resolved.length / calls.length) * 100).toFixed(1)) : 0,
    abandoned_rate: calls.length ? Number(((abandoned.length / calls.length) * 100).toFixed(1)) : 0,
    barge_ins_14d: calls.reduce((s, c) => s + (c.barge_in_count || 0), 0),
    avg_turns: calls.length ? Number((calls.reduce((s, c) => s + (c.turn_count || 0), 0) / calls.length).toFixed(1)) : 0,
    outcome_distribution: [
      { key: 'resolved', label: 'حل ذاتي', value: resolved.length, color: '#10B981' },
      { key: 'transferred', label: 'تحويل لموظف', value: transferred.length, color: '#2DD4BF' },
      { key: 'abandoned', label: 'مكالمة مهجورة', value: abandoned.length, color: '#F59E0B' },
      { key: 'failed', label: 'فشل اتصال', value: failed.length, color: '#F87171' },
    ],
    calls_by_day: Object.values(byDay),
    cost_per_call: calls.length ? Number((usage.cost / calls.length).toFixed(4)) : 0,
    usage: {
      stt_minutes: Number(usage.stt_minutes.toFixed(1)),
      tts_characters: Math.round(usage.tts_characters),
      llm_tokens: Math.round(usage.llm_tokens),
      telephony_minutes: Number(usage.telephony_minutes.toFixed(1)),
      cost: Number(usage.cost.toFixed(2)),
      by_day: usageDays,
    },
    agents: agentStats,
    recent_calls: calls.slice(0, 8).map((c) => ({
      id: c.id, agent_id: c.agent_id, caller_number: c.caller_number, status: c.status,
      outcome: c.outcome, duration_seconds: c.duration_seconds, started_at: c.started_at, source: c.source,
    })),
    engine_mode: engineStatus.mode,
    engine_summary: engineStatus.summary,
    metric_definitions: {
      calls_today: 'المكالمات الحقيقية (SIP) التي بدأت اليوم — تستثنى مكالمات الاختبار من المتصفح',
      test_calls: 'مكالمات اختبار المتصفح في نفس الفترة (معروضة منفصلة ولا تدخل في أي مؤشر)',
      avg_duration_seconds: 'متوسط مدة المكالمات المكتملة والمحوّلة = مجموع المدد ÷ عددها',
      transfer_rate: 'المكالمات المحوّلة لموظف ÷ إجمالي مكالمات الفترة × 100',
      resolution_rate: 'المكالمات المكتملة بحل ذاتي (resolved) ÷ الإجمالي × 100',
      abandoned_rate: 'المكالمات المهجورة ÷ الإجمالي × 100',
      ai_cost: 'مجموع تكاليف المزودين من سجلات الاستخدام الفعلية في الفترة',
      cost_per_call: 'تكلفة المزودين ÷ عدد مكالمات الفترة',
    },
    engine_missing: engineStatus.missing,
  };
  cacheStore(organizationId, range, __payload);
  return res.status(200).json(__payload);
});
