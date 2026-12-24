/**
 * Analytics API — تقارير أعمال للشركة:
 *  - التحويلات بمرور الوقت (من المكالمات الحقيقية، بلا مكالمات الاختبار)
 *  - الحجوزات بمرور الوقت (مواعيد العيادة المهيكلة + حجوزات إضافة booking)
 *  - التكلفة لكل وكيل (من سجلات الاستخدام الفعلية) مع التكلفة لكل مكالمة
 */
import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../engine/api-helpers.js';
import supabase from './db-client.js';

function dayKey(date) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function resolveRange(query = {}) {
  const range = query.range || '30d';
  const now = new Date();
  let since = new Date(now);
  let until = new Date(now);
  if (range === '7d') since.setDate(now.getDate() - 7);
  else if (range === '30d') since.setDate(now.getDate() - 30);
  else if (range === '90d') since.setDate(now.getDate() - 90);
  else if (range === 'custom' && (query.from || query.to)) {
    since = query.from ? new Date(query.from) : new Date(now.getTime() - 30 * 86400000);
    if (query.to) { until = new Date(query.to); until.setHours(23, 59, 59, 999); }
  } else since.setDate(now.getDate() - 30);
  if (isNaN(since.getTime())) since = new Date(now.getTime() - 30 * 86400000);
  if (isNaN(until.getTime())) until = new Date(now);
  // حد أقصى 180 يوماً لتفادي استعلامات ضخمة
  const maxSpan = 180 * 86400000;
  if (until - since > maxSpan) since = new Date(until.getTime() - maxSpan);
  return { range, since, until };
}

function buildDayBuckets(since, until) {
  const buckets = {};
  const cursor = new Date(since);
  cursor.setHours(0, 0, 0, 0);
  const end = new Date(until);
  end.setHours(23, 59, 59, 999);
  let guard = 0;
  while (cursor <= end && guard < 200) {
    buckets[dayKey(cursor)] = { date: dayKey(cursor), total: 0, transferred: 0, completed: 0, bookings: 0, cost: 0 };
    cursor.setDate(cursor.getDate() + 1);
    guard += 1;
  }
  return buckets;
}

export default withApi(async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ error: 'الطريقة غير مدعومة' });
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);

  const { range, since, until } = resolveRange(req.query || {});
  const sinceIso = since.toISOString();
  const untilIso = until.toISOString();

  const safe = (promise) => promise.then((r) => r).catch(() => ({ data: [], error: null }));

  const [callsRes, agentsRes, usageRes, clinicRes, bookingOpsRes] = await Promise.all([
    safe(supabase
      .from('calls')
      .select('id, agent_id, status, outcome, duration_seconds, started_at')
      .eq('organization_id', organizationId)
      .gte('started_at', sinceIso)
      .lte('started_at', untilIso)
      .neq('source', 'browser_test')
      .limit(5000)),
    safe(supabase.from('agents').select('id, name, status').eq('organization_id', organizationId)),
    safe(supabase
      .from('usage_records')
      .select('agent_id, usage_type, quantity, estimated_cost, created_at')
      .eq('organization_id', organizationId)
      .gte('created_at', sinceIso)
      .lte('created_at', untilIso)
      .limit(5000)),
    safe(supabase
      .from('clinic_appointments')
      .select('id, status, starts_at, created_at')
      .eq('organization_id', organizationId)
      .gte('created_at', sinceIso)
      .lte('created_at', untilIso)
      .limit(5000)),
    safe(supabase
      .from('extension_operations')
      .select('id, status, created_at')
      .eq('organization_id', organizationId)
      .eq('extension_code', 'booking')
      .gte('created_at', sinceIso)
      .lte('created_at', untilIso)
      .limit(5000)),
  ]);

  const calls = callsRes.data || [];
  const agents = agentsRes.data || [];
  const usageRows = usageRes.data || [];
  const clinicAppointments = clinicRes.data || [];
  const bookingOps = bookingOpsRes.data || [];

  const buckets = buildDayBuckets(since, until);
  const ensureBucket = (key) => {
    if (!buckets[key]) buckets[key] = { date: key, total: 0, transferred: 0, completed: 0, bookings: 0, cost: 0 };
    return buckets[key];
  };

  let transfers = 0;
  let completed = 0;
  for (const call of calls) {
    const bucket = ensureBucket(dayKey(call.started_at));
    bucket.total += 1;
    if (call.outcome === 'transferred') { bucket.transferred += 1; transfers += 1; }
    if (call.status === 'completed') { bucket.completed += 1; completed += 1; }
  }

  // الحجوزات: مواعيد العيادة + حجوزات إضافة booking (بلا المكرر: العيادة المهيكلة مصدرها clinic_appointments)
  const clinicBookings = clinicAppointments.filter((a) => !['canceled', 'cancelled'].includes(String(a.status || '').toLowerCase()));
  const cancelledClinic = clinicAppointments.length - clinicBookings.length;
  const hasClinic = clinicAppointments.length > 0;
  const bookingRows = hasClinic ? clinicBookings : bookingOps.filter((b) => !['canceled', 'cancelled'].includes(String(b.status || '').toLowerCase()));
  for (const booking of bookingRows) {
    const bucket = ensureBucket(dayKey(booking.created_at));
    bucket.bookings += 1;
  }

  // التكلفة لكل وكيل
  const agentMap = new Map(agents.map((a) => [a.id, { id: a.id, name: a.name, status: a.status }]));
  const costByAgentMap = new Map();
  const ensureAgent = (id) => {
    const key = id || 'unassigned';
    if (!costByAgentMap.has(key)) {
      const info = agentMap.get(key);
      costByAgentMap.set(key, {
        agent_id: id || null,
        name: info ? info.name : (id ? 'وكيل محذوف' : 'غير مرتبط بوكيل'),
        calls: 0,
        cost: 0,
        stt_minutes: 0,
        tts_characters: 0,
        llm_tokens: 0,
        cost_per_call: 0,
      });
    }
    return costByAgentMap.get(key);
  };
  for (const agent of agents) ensureAgent(agent.id);
  for (const row of usageRows) {
    const entry = ensureAgent(row.agent_id || null);
    const cost = Number(row.estimated_cost) || 0;
    entry.cost += cost;
    if (row.usage_type === 'stt_minutes') entry.stt_minutes += Number(row.quantity) || 0;
    if (row.usage_type === 'tts_characters') entry.tts_characters += Number(row.quantity) || 0;
    if (row.usage_type === 'llm_tokens') entry.llm_tokens += Number(row.quantity) || 0;
    const bucket = ensureBucket(dayKey(row.created_at));
    bucket.cost += cost;
  }
  for (const call of calls) {
    const entry = ensureAgent(call.agent_id || null);
    entry.calls += 1;
  }
  const costByAgent = [...costByAgentMap.values()].map((entry) => ({
    ...entry,
    cost: Number(entry.cost.toFixed(2)),
    stt_minutes: Number(entry.stt_minutes.toFixed(1)),
    tts_characters: Math.round(entry.tts_characters),
    llm_tokens: Math.round(entry.llm_tokens),
    cost_per_call: entry.calls ? Number((entry.cost / entry.calls).toFixed(4)) : 0,
  })).sort((a, b) => b.cost - a.cost);

  const totalCost = usageRows.reduce((sum, row) => sum + (Number(row.estimated_cost) || 0), 0);
  const series = Object.values(buckets)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((bucket) => ({
      ...bucket,
      transfer_rate: bucket.total ? Number(((bucket.transferred / bucket.total) * 100).toFixed(1)) : 0,
      cost: Number(bucket.cost.toFixed(2)),
    }));

  return res.status(200).json({
    range,
    since: sinceIso,
    until: untilIso,
    totals: {
      calls: calls.length,
      completed,
      transfers,
      transfer_rate: calls.length ? Number(((transfers / calls.length) * 100).toFixed(1)) : 0,
      bookings: bookingRows.length,
      cancelled_bookings: hasClinic ? cancelledClinic : 0,
      booking_source: hasClinic ? 'clinic_appointments' : 'extension_operations',
      cost: Number(totalCost.toFixed(2)),
      cost_per_call: calls.length ? Number((totalCost / calls.length).toFixed(4)) : 0,
    },
    series,
    cost_by_agent: costByAgent,
    metric_definitions: {
      transfers: 'المكالمات الحقيقية التي انتهت بتحويل لموظف (تستثنى مكالمات اختبار المتصفح)',
      bookings: 'المواعيد غير الملغاة المنشأة في الفترة — من جدول مواعيد العيادة إن وُجد، وإلا من حجوزات إضافة الحجز',
      cost_by_agent: 'مجموع تكاليف المزودين من سجلات الاستخدام الفعلية لكل وكيل، والتكلفة لكل مكالمة = التكلفة ÷ عدد المكالمات',
    },
  });
});
