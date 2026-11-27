import supabase from '../db-client.js';
import { withAdmin, adminAudit, AdminApiError } from '../../engine/admin-auth.js';

const WRITE_ROLES = ['super_admin', 'finance_manager'];

function invoiceNumber() {
  const now = new Date();
  return `INV-${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}-${Math.floor(1000 + Math.random() * 9000)}`;
}

export default withAdmin(WRITE_ROLES, async (req, res, { staff }) => {
  const q = req.query || {};

  if (req.method === 'GET' && q.summary === '1') {
    const { data: invoices } = await supabase.from('invoices').select('amount, status, plan_name, issued_at, paid_at').limit(2000);
    const rows = invoices || [];
    const paid = rows.filter((i) => i.status === 'paid');
    const byPlan = {};
    for (const i of rows) {
      if (i.status !== 'paid') continue;
      byPlan[i.plan_name || 'غير محدد'] = (byPlan[i.plan_name || 'غير محدد'] || 0) + i.amount;
    }
    const thisMonth = new Date(); thisMonth.setDate(1); thisMonth.setHours(0, 0, 0, 0);
    return res.status(200).json({
      total_revenue: Number(paid.reduce((s, i) => s + i.amount, 0).toFixed(2)),
      monthly_revenue: Number(paid.filter((i) => i.paid_at && new Date(i.paid_at) >= thisMonth).reduce((s, i) => s + i.amount, 0).toFixed(2)),
      paid_count: paid.length,
      open_count: rows.filter((i) => i.status === 'open').length,
      overdue_count: rows.filter((i) => i.status === 'overdue').length,
      refunded_total: Number(rows.filter((i) => i.status === 'refunded').reduce((s, i) => s + i.amount, 0).toFixed(2)),
      by_plan: Object.entries(byPlan).map(([plan, amount]) => ({ plan, amount: Number(amount.toFixed(2)) })),
      payment_gateway: { configured: false, note: 'بوابة الدفع غير مربوطة بعد — الفواتير تُعلّم كمدفوعة فقط بعد تأكيد البوابة أو تسوية مالية موثقة' },
    });
  }

  if (req.method === 'GET') {
    const page = Math.max(1, parseInt(q.page || '1', 10));
    const limit = Math.min(50, Math.max(5, parseInt(q.limit || '20', 10)));
    let query = supabase.from('invoices').select('*', { count: 'exact' });
    if (q.status) query = query.eq('status', q.status);
    if (q.organization_id) query = query.eq('organization_id', q.organization_id);
    if (q.search) query = query.ilike('number', `%${q.search}%`);
    const { data, count, error } = await query.order('issued_at', { ascending: false }).range((page - 1) * limit, page * limit - 1);
    if (error) throw new AdminApiError(500, error.message);
    const orgIds = [...new Set((data || []).map((i) => i.organization_id))];
    const { data: orgs } = orgIds.length ? await supabase.from('organizations').select('id, name').in('id', orgIds) : { data: [] };
    const orgMap = {}; for (const o of orgs || []) orgMap[o.id] = o.name;
    return res.status(200).json({
      invoices: (data || []).map((i) => ({ ...i, organization_name: orgMap[i.organization_id] || '—' })),
      total: count || 0, page, limit,
    });
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    if (!body.organization_id) throw new AdminApiError(400, 'الشركة مطلوبة');
    const { data: sub } = await supabase.from('subscriptions').select('plan_id, billing_cycle').eq('organization_id', body.organization_id).maybeSingle();
    const { data: plan } = sub && sub.plan_id ? await supabase.from('plans').select('*').eq('id', sub.plan_id).maybeSingle() : { data: null };
    const periodStart = new Date();
    const periodEnd = new Date(); periodEnd.setDate(periodEnd.getDate() + 30);
    const { data, error } = await supabase
      .from('invoices')
      .insert({
        organization_id: body.organization_id,
        subscription_id: sub ? sub.id : null,
        number: invoiceNumber(),
        amount: Number(body.amount) || (plan ? (sub.billing_cycle === 'yearly' ? plan.price_yearly : plan.price_monthly) : 0),
        currency: 'SAR',
        status: 'draft',
        plan_name: plan ? plan.name : (body.plan_name || null),
        period_start: periodStart.toISOString(),
        period_end: periodEnd.toISOString(),
        due_at: new Date(Date.now() + 14 * 86400000).toISOString(),
        notes: body.notes || null,
        issued_at: new Date().toISOString(),
      })
      .select()
      .single();
    if (error) throw new AdminApiError(500, 'تعذر إنشاء الفاتورة: ' + error.message);
    await adminAudit(staff, 'invoice.created', 'invoice', data.id, { number: data.number, amount: data.amount });
    return res.status(201).json(data);
  }

  const id = q.id || (req.body && req.body.id);
  const body = req.body || {};
  if (!id) throw new AdminApiError(400, 'معرّف الفاتورة مطلوب');

  if (body.action === 'mark_paid') {
    // لا تُعتبر الفاتورة مدفوعة إلا بعد مرجع تأكيد (بوابة دفع / تسوية موثقة)
    if (!body.gateway_ref || String(body.gateway_ref).trim().length < 4) {
      throw new AdminApiError(400, 'مرجع تأكيد الدفع مطلوب (رقم عملية البوابة أو التسوية) — لا تُعلّم فاتورة كمدفوعة بدون تأكيد');
    }
    const { data, error } = await supabase
      .from('invoices')
      .update({ status: 'paid', paid_at: new Date().toISOString(), gateway_ref: String(body.gateway_ref).trim(), confirmed_by: staff.email })
      .eq('id', id)
      .select()
      .single();
    if (error || !data) throw new AdminApiError(500, 'تعذر تحديث الفاتورة');
    await adminAudit(staff, 'invoice.marked_paid', 'invoice', id, { gateway_ref: body.gateway_ref, amount: data.amount });
    return res.status(200).json(data);
  }

  if (body.action === 'void') {
    const { data: target } = await supabase.from('invoices').select('status, amount').eq('id', id).maybeSingle();
    if (target && target.status === 'paid') throw new AdminApiError(400, 'لا يمكن إلغاء فاتورة مدفوعة — استخدم الاسترداد عبر البوابة');
    await supabase.from('invoices').update({ status: 'void' }).eq('id', id);
    await adminAudit(staff, 'invoice.voided', 'invoice', id, { amount: target?.amount });
    return res.status(200).json({ ok: true });
  }

  if (body.action === 'send') {
    await supabase.from('invoices').update({ status: 'open', issued_at: new Date().toISOString() }).eq('id', id);
    await adminAudit(staff, 'invoice.sent', 'invoice', id, null);
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
