import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../engine/api-helpers.js';
import supabase from './db-client.js';

const TYPE_LABELS = {
  stt_minutes: 'تعرف على الكلام (دقيقة)',
  tts_characters: 'توليد الصوت (حرف)',
  llm_tokens: 'الذكاء الاصطناعي (توكن)',
  telephony_minutes: 'الاتصالات (دقيقة)',
};

function dayKey(date) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export default withApi(async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ error: 'الطريقة غير مدعومة' });
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);
  const q = req.query || {};
  const days = Math.min(90, Math.max(1, parseInt(q.days || '30', 10)));
  const since = new Date(); since.setDate(since.getDate() - days);

  let query = supabase
    .from('usage_records')
    .select('*')
    .eq('organization_id', organizationId)
    .gte('created_at', since.toISOString());
  if (q.usage_type) query = query.eq('usage_type', q.usage_type);
  if (q.provider) query = query.eq('provider', q.provider);
  const { data: records, error } = await query.order('created_at', { ascending: false }).limit(600);
  if (error) throw new ApiError(500, 'تعذر تحميل الاستهلاك: ' + error.message);

  const summary = { cost: 0 };
  for (const type of Object.keys(TYPE_LABELS)) summary[type] = 0;
  const byDay = {};
  const byProvider = {};
  for (const r of records || []) {
    summary.cost += r.estimated_cost || 0;
    if (summary[r.usage_type] != null) summary[r.usage_type] += r.quantity || 0;
    const key = dayKey(r.created_at);
    if (!byDay[key]) byDay[key] = { date: key, cost: 0 };
    byDay[key].cost += r.estimated_cost || 0;
    const p = r.provider || 'unknown';
    if (!byProvider[p]) byProvider[p] = { provider: p, cost: 0, records: 0 };
    byProvider[p].cost += r.estimated_cost || 0;
    byProvider[p].records += 1;
  }
  for (const k of Object.keys(byDay)) byDay[k].cost = Number(byDay[k].cost.toFixed(2));

  return res.status(200).json({
    records: (records || []).slice(0, 300),
    total_records: (records || []).length,
    days,
    summary: {
      ...summary,
      cost: Number(summary.cost.toFixed(2)),
    },
    type_labels: TYPE_LABELS,
    by_day: Object.keys(byDay).sort().map((k) => byDay[k]).slice(-14),
    by_provider: Object.values(byProvider).sort((a, b) => b.cost - a.cost),
  });
});
