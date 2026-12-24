/** Usage Ledger — لكل شركة/مكالمة: استخدام + تكلفة المزود + الإجمالي + رسوم العميل من جدول أسعار مُدار. */
import supabase from './db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../engine/api-helpers.js';
import { getRates } from '../engine/whatsapp/usage.js';

export default withApi(async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ error: 'الطريقة غير مدعومة' });
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);

  const days = Math.min(90, Math.max(1, parseInt(req.query.days || '30', 10)));
  const since = new Date(); since.setDate(since.getDate() - days);

  const [usage, calls, ratesRows] = await Promise.all([
    supabase.from('usage_records').select('*').eq('organization_id', organizationId).gte('created_at', since.toISOString()).limit(4000),
    supabase.from('calls').select('id, duration_seconds, started_at, source').eq('organization_id', organizationId).gte('started_at', since.toISOString()).limit(4000),
    supabase.from('provider_prices').select('*'),
  ]);

  const rates = await getRates();
  const priceMeta = {};
  for (const row of ratesRows.data || []) priceMeta[row.usage_type] = row;

  const usageRows = usage.data || [];
  const callRows = calls.data || [];

  // تجميع لكل مكالمة/محادثة
  const byEntry = {};
  for (const u of usageRows) {
    const key = u.call_id || `wa-${u.id.slice(0, 8)}`;
    if (!byEntry[key]) byEntry[key] = { entry_id: key, organization_id: u.organization_id, usage: {}, provider_cost: 0, customer_fee: 0, types: new Set(), created_at: u.created_at };
    const qty = u.quantity || 0;
    if (byEntry[key].usage[u.usage_type] == null) byEntry[key].usage[u.usage_type] = 0;
    byEntry[key].usage[u.usage_type] += qty;
    byEntry[key].provider_cost += u.estimated_cost || 0;
    const rate = rates[u.usage_type];
    byEntry[key].customer_fee += rate ? qty * (rate.customer_fee_per_unit || 0) : 0;
    byEntry[key].types.add(u.usage_type);
    byEntry[key].created_at = u.created_at;
  }

  // تجميع كلي حسب النوع + التخزين التقديري من التسجيلات
  const { data: recordings } = await supabase.from('recordings').select('file_size_bytes, call_id').eq('organization_id', organizationId).limit(3000);
  const storageMb = ((recordings || []).reduce((s, r) => s + (r.file_size_bytes || 0), 0)) / 1024 / 1024;
  const storageProviderCost = storageMb * (rates.storage_mb?.price_per_unit || 0);
  const storageCustomerFee = storageMb * (rates.storage_mb?.customer_fee_per_unit || 0);

  const totalsByType = {};
  for (const u of usageRows) {
    if (!totalsByType[u.usage_type]) totalsByType[u.usage_type] = { quantity: 0, provider_cost: 0, customer_fee: 0, requests: 0 };
    totalsByType[u.usage_type].quantity += u.quantity || 0;
    totalsByType[u.usage_type].provider_cost += u.estimated_cost || 0;
    totalsByType[u.usage_type].customer_fee += (u.quantity || 0) * (rates[u.usage_type]?.customer_fee_per_unit || 0);
    totalsByType[u.usage_type].requests += 1;
  }
  totalsByType.storage_mb = { quantity: Number(storageMb.toFixed(2)), provider_cost: Number(storageProviderCost.toFixed(4)), customer_fee: Number(storageCustomerFee.toFixed(2)), requests: (recordings || []).length };
  // قد لا توجد أي سجلات telephony_minutes بعد — لا تفترض وجود المفتاح
  if (!totalsByType.telephony_minutes) totalsByType.telephony_minutes = { quantity: 0, provider_cost: 0, customer_fee: 0, requests: 0 };
  totalsByType.telephony_minutes.quantity = callRows.reduce((s, c) => s + (c.duration_seconds || 0), 0) / 60;

  const entries = Object.values(byEntry)
    .map((e) => ({
      entry_id: e.entry_id,
      usage: e.usage,
      types: [...e.types],
      provider_cost: Number(e.provider_cost.toFixed(4)),
      customer_fee: Number(e.customer_fee.toFixed(2)),
      total: Number((e.provider_cost + e.customer_fee).toFixed(2)),
      created_at: e.created_at,
    }))
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, 100);

  const providerCostTotal = usageRows.reduce((s, u) => s + (u.estimated_cost || 0), 0) + storageProviderCost;
  const customerFeeTotal = usageRows.reduce((s, u) => s + (u.quantity || 0) * (rates[u.usage_type]?.customer_fee_per_unit || 0), 0) + storageCustomerFee;

  return res.status(200).json({
    days,
    entries,
    totals_by_type: Object.fromEntries(
      Object.entries(totalsByType).map(([k, v]) => [k, {
        quantity: Number(Number(v.quantity).toFixed(2)),
        requests: v.requests,
        provider_cost: Number(v.provider_cost.toFixed(4)),
        customer_fee: Number(v.customer_fee.toFixed(2)),
        unit_price_sar: rates[k] ? Number(rates[k].price_per_unit) : null,
        customer_unit_price_sar: rates[k] ? Number(rates[k].customer_fee_per_unit) : null,
        managed_by: 'provider_prices (Super Admin)',
      }])
    ),
    summary: {
      provider_cost: Number(providerCostTotal.toFixed(4)),
      customer_fee: Number(customerFeeTotal.toFixed(2)),
      total: Number((providerCostTotal + customerFeeTotal).toFixed(2)),
      calls: callRows.length,
      avg_cost_per_call: callRows.length ? Number((providerCostTotal / callRows.length).toFixed(4)) : 0,
    },
    definitions: {
      provider_cost: 'تكلفة المزود من سجلات استخدام فعلية × سعر الجدول المُدار',
      customer_fee: 'الكمية × رسوم العميل للوحدة من الجدول المُدار',
      storage_mb: 'حجم التسجيلات المخزنة (تقدير من أحجام الملفات)',
      avg_cost_per_call: 'تكلفة المزود الكلية ÷ عدد المكالمات في الفترة',
    },
  });
});
