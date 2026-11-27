import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CreditCard, FileText, Search, Wallet, Plus, CheckCircle2, Ban, Send } from 'lucide-react';
import { api } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { useAdmin, useAdminStaff } from '../hooks';
import {
  ABadge, AButton, ACard, ACardHeader, AEmpty, AField, AInput, AModal, APagination,
  ASelect, ASkeleton, ATable, AError, APageHeader, AKpi,
} from '../ui';
import { fmtCost, fmtDate, fmtNum } from '../../lib/format';

interface Plan {
  id: string; code: string; name: string; price_monthly: number; price_yearly: number;
  max_agents: number; included_minutes: number; max_users: number; knowledge_limit_mb: number;
  max_integrations: number; features: string[]; is_active: boolean; sort_order: number;
  subscription_counts: { active: number; trial: number; total: number };
}

/* ============================== الباقات ============================== */

export function AdminPlans() {
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { staff } = useAdminStaff();
  const [modal, setModal] = useState<Plan | 'new' | null>(null);
  const [form, setForm] = useState({ code: '', name: '', price_monthly: '199', price_yearly: '1990', max_agents: '2', included_minutes: '500', max_users: '3', knowledge_limit_mb: '25', max_integrations: '1', features: '', sort_order: '10' });
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const { data, isLoading, isError, error, refetch } = useAdmin<{ plans: Plan[] }>('/api/admin/plans');
  const subs = useAdmin<{ subscriptions: { id: string; organization: { name: string } | null; plan: { name: string } | null; status: string; billing_cycle: string; current_period_end: string }[]; total: number }>('/api/admin/plans', { subscriptions: 1 });

  const canManage = staff && ['super_admin', 'finance_manager'].includes(staff.role);

  const openModal = (plan: Plan | 'new') => {
    setModal(plan); setFormError(null);
    if (plan === 'new') {
      setForm({ code: '', name: '', price_monthly: '199', price_yearly: '1990', max_agents: '2', included_minutes: '500', max_users: '3', knowledge_limit_mb: '25', max_integrations: '1', features: '', sort_order: '10' });
    } else {
      setForm({
        code: plan.code, name: plan.name, price_monthly: String(plan.price_monthly), price_yearly: String(plan.price_yearly),
        max_agents: String(plan.max_agents), included_minutes: String(plan.included_minutes), max_users: String(plan.max_users),
        knowledge_limit_mb: String(plan.knowledge_limit_mb), max_integrations: String(plan.max_integrations),
        features: (plan.features || []).join('، '), sort_order: String(plan.sort_order),
      });
    }
  };

  const save = async () => {
    setBusy(true); setFormError(null);
    try {
      const payload = {
        ...form,
        price_monthly: Number(form.price_monthly), price_yearly: Number(form.price_yearly),
        max_agents: Number(form.max_agents), included_minutes: Number(form.included_minutes),
        max_users: Number(form.max_users), knowledge_limit_mb: Number(form.knowledge_limit_mb),
        max_integrations: Number(form.max_integrations), sort_order: Number(form.sort_order),
        features: form.features.split('،').map((f) => f.trim()).filter(Boolean),
      };
      if (modal === 'new') {
        await api('/api/admin/plans', { method: 'POST', body: payload });
        push('تم إنشاء الباقة', 'success');
      } else if (modal) {
        await api('/api/admin/plans', { method: 'PUT', body: { ...payload, id: (modal as Plan).id } });
        push('تم تحديث الباقة — تُطبّق على الاشتراكات الجديدة', 'success');
      }
      setModal(null);
      queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'تعذر الحفظ');
    } finally { setBusy(false); }
  };

  if (isError) return <AError message={(error as Error).message} onRetry={refetch} />;

  return (
    <div>
      <APageHeader
        title="الاشتراكات والباقات"
        description="إدارة كاملة للباقات: الأسعار، حدود الوكلاء والدقائق والمستخدمين والمعرفة والتكاملات — حدود مطبّقة فعلياً في الخادم عند إنشاء الوكلاء."
        actions={canManage ? <AButton size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => openModal('new')}>باقة جديدة</AButton> : undefined}
      />

      <div className="grid gap-4 lg:grid-cols-3">
        {(data?.plans || []).map((plan) => (
          <ACard key={plan.id} className={plan.is_active ? '' : 'opacity-60'}>
            <div className="border-b border-slate-100 p-5">
              <div className="flex items-start justify-between">
                <div>
                  <h3 className="text-[16px] font-bold text-slate-900">{plan.name}</h3>
                  <p className="font-mono text-[10.5px] text-slate-400">{plan.code}</p>
                </div>
                <ABadge tone={plan.name === 'Enterprise' ? 'violet' : plan.name === 'Business' ? 'teal' : 'slate'}>
                  {plan.subscription_counts.active} مشترك
                </ABadge>
              </div>
              <p className="mt-3"><span className="font-mono text-2xl font-bold text-emerald-700">{fmtNum(plan.price_monthly)}</span>
                <span className="text-[12px] text-slate-400"> ر.س / شهرياً</span></p>
              <p className="text-[11px] text-slate-400">سنوياً: {fmtNum(plan.price_yearly)} ر.س</p>
            </div>
            <div className="space-y-1.5 p-5 text-[12px]">
              <LimitRow label="الوكلاء" value={`${plan.max_agents} وكيل`} />
              <LimitRow label="الدقائق المشمولة" value={`${fmtNum(plan.included_minutes)} دقيقة`} />
              <LimitRow label="المستخدمون" value={`${plan.max_users} مستخدم`} />
              <LimitRow label="حجم المعرفة" value={`${plan.knowledge_limit_mb} MB`} />
              <LimitRow label="التكاملات" value={`${plan.max_integrations}`} />
              {(plan.features || []).slice(0, 3).map((f) => (
                <p key={f} className="flex items-center gap-1.5 text-slate-500"><CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />{f}</p>
              ))}
            </div>
            {canManage && (
              <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3">
                <AButton variant="outline" size="sm" onClick={() => openModal(plan)}>تعديل الأسعار والحدود</AButton>
                <AButton variant="ghost" size="sm" className={plan.is_active ? 'text-amber-600' : 'text-emerald-600'}
                  onClick={async () => {
                    try {
                      await api('/api/admin/plans', { method: 'PUT', body: { id: plan.id, is_active: !plan.is_active } });
                      push(plan.is_active ? 'تم إيقاف الباقة' : 'تم تفعيل الباقة', 'success');
                      queryClient.invalidateQueries({ queryKey: ['admin'] });
                    } catch (err) { push(err instanceof Error ? err.message : 'خطأ', 'error'); }
                  }}>
                  {plan.is_active ? 'إيقاف' : 'تفعيل'}
                </AButton>
              </div>
            )}
          </ACard>
        ))}
        {isLoading && Array.from({ length: 3 }).map((_, i) => <ASkeleton key={i} className="h-[320px]" />)}
      </div>

      <ACard className="mt-4">
        <ACardHeader title="الاشتراكات الحالية" subtitle={`${subs.data ? fmtNum(subs.data.total) : '…'} اشتراك`} icon={<CreditCard className="h-5 w-5" />} />
        {subs.isLoading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 4 }).map((_, i) => <ASkeleton key={i} className="h-12" />)}</div>
        ) : (
          <ATable head={['الشركة', 'الباقة', 'الدورة', 'الحالة', 'نهاية الفترة']} minWidth={700}>
            {(subs.data?.subscriptions || []).map((s) => (
              <tr key={s.id} className="hover:bg-slate-50/70">
                <td className="px-4 py-3 text-[12.5px] font-medium text-slate-800">{s.organization?.name || '—'}</td>
                <td className="px-4 py-3"><ABadge tone="slate">{s.plan?.name || 'بدون'}</ABadge></td>
                <td className="px-4 py-3 text-[12px] text-slate-600">{s.billing_cycle === 'yearly' ? 'سنوي' : 'شهري'}</td>
                <td className="px-4 py-3"><ABadge tone={s.status === 'active' ? 'emerald' : s.status === 'trial' ? 'sky' : 'red'}>
                  {s.status === 'active' ? 'نشط' : s.status === 'trial' ? 'تجريبي' : s.status === 'past_due' ? 'متأخر' : s.status}
                </ABadge></td>
                <td className="px-4 py-3 text-[12px] text-slate-500">{s.current_period_end ? fmtDate(s.current_period_end) : '—'}</td>
              </tr>
            ))}
          </ATable>
        )}
      </ACard>

      <AModal open={modal !== null} onClose={() => setModal(null)} title={modal === 'new' ? 'باقة جديدة' : `تعديل: ${(modal as Plan)?.name}`}
        subtitle="الحدود تُطبّق فعلياً في الخادم عند إنشاء الوكلاء والمستخدمين" wide
        footer={<><AButton variant="ghost" onClick={() => setModal(null)}>إلغاء</AButton><AButton loading={busy} onClick={save}>حفظ الباقة</AButton></>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <AField label="الرمز" required error={formError || undefined}><AInput dir="ltr" value={form.code} onChange={(e) => setForm((f) => ({ ...f, code: e.target.value }))} placeholder="starter" /></AField>
          <AField label="الاسم" required><AInput value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="Starter" /></AField>
          <AField label="السعر الشهري (ر.س)" required><AInput dir="ltr" value={form.price_monthly} onChange={(e) => setForm((f) => ({ ...f, price_monthly: e.target.value }))} /></AField>
          <AField label="السعر السنوي (ر.س)"><AInput dir="ltr" value={form.price_yearly} onChange={(e) => setForm((f) => ({ ...f, price_yearly: e.target.value }))} /></AField>
          <AField label="حد الوكلاء"><AInput dir="ltr" value={form.max_agents} onChange={(e) => setForm((f) => ({ ...f, max_agents: e.target.value }))} /></AField>
          <AField label="الدقائق المشمولة"><AInput dir="ltr" value={form.included_minutes} onChange={(e) => setForm((f) => ({ ...f, included_minutes: e.target.value }))} /></AField>
          <AField label="حد المستخدمين"><AInput dir="ltr" value={form.max_users} onChange={(e) => setForm((f) => ({ ...f, max_users: e.target.value }))} /></AField>
          <AField label="حجم المعرفة (MB)"><AInput dir="ltr" value={form.knowledge_limit_mb} onChange={(e) => setForm((f) => ({ ...f, knowledge_limit_mb: e.target.value }))} /></AField>
          <AField label="حد التكاملات"><AInput dir="ltr" value={form.max_integrations} onChange={(e) => setForm((f) => ({ ...f, max_integrations: e.target.value }))} /></AField>
          <AField label="الترتيب"><AInput dir="ltr" value={form.sort_order} onChange={(e) => setForm((f) => ({ ...f, sort_order: e.target.value }))} /></AField>
          <div className="sm:col-span-2"><AField label="الميزات" hint="مفصولة بفواصل عربية">
            <AInput value={form.features} onChange={(e) => setForm((f) => ({ ...f, features: e.target.value }))} placeholder="تقارير أساسية، دعم بريدي" />
          </AField></div>
        </div>
      </AModal>
    </div>
  );
}

function LimitRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-1.5">
      <span className="text-slate-500">{label}</span><span className="font-mono text-slate-800">{value}</span>
    </div>
  );
}

/* ============================== الفواتير ============================== */

interface Invoice {
  id: string; number: string; organization_name: string; amount: number; currency: string;
  status: string; issued_at: string; due_at: string | null; paid_at: string | null;
  plan_name: string | null; gateway_ref: string | null; confirmed_by: string | null;
}

export function AdminInvoices() {
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { staff } = useAdminStaff();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [payTarget, setPayTarget] = useState<Invoice | null>(null);
  const [gatewayRef, setGatewayRef] = useState('');
  const [payError, setPayError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const { data, isLoading, isError, error, refetch } = useAdmin<{ invoices: Invoice[]; total: number; page: number; limit: number }>(
    '/api/admin/invoices', { page, status, search }
  );
  const summary = useAdmin<{
    total_revenue: number; monthly_revenue: number; paid_count: number; open_count: number;
    overdue_count: number; refunded_total: number;
    by_plan: { plan: string; amount: number }[];
    payment_gateway: { configured: boolean; note: string };
  }>('/api/admin/invoices', { summary: 1 });

  const markPaid = async () => {
    if (!payTarget) return;
    setBusy(true); setPayError(null);
    try {
      await api('/api/admin/invoices', { method: 'POST', body: { id: payTarget.id, action: 'mark_paid', gateway_ref: gatewayRef } });
      push('تم تأكيد الدفع وتسجيل مرجع البوابة', 'success');
      setPayTarget(null); setGatewayRef('');
      queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      setPayError(err instanceof Error ? err.message : 'تعذر التأكيد');
    } finally { setBusy(false); }
  };

  const act = async (invoice: Invoice, action: string) => {
    try {
      await api('/api/admin/invoices', { method: 'POST', body: { id: invoice.id, action } });
      push('تم تنفيذ العملية', 'success');
      queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر التنفيذ', 'error');
    }
  };

  if (isError) return <AError message={(error as Error).message} onRetry={refetch} />;

  const canManage = staff && ['super_admin', 'finance_manager'].includes(staff.role);

  return (
    <div>
      <APageHeader
        title="الفواتير والمدفوعات"
        description="إدارة مالية كاملة — الفاتورة لا تُعتبر مدفوعة إلا بعد مرجع تأكيد من بوابة الدفع أو تسوية موثقة. لا توجد مدفوعات وهمية."
        actions={<ABadge tone="amber">بوابة الدفع غير مربوطة بعد</ABadge>}
      />

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {summary.isLoading || !summary.data ? Array.from({ length: 5 }).map((_, i) => <ASkeleton key={i} className="h-[100px]" />) : (
          <>
            <AKpi title="إجمالي الإيرادات" value={fmtCost(summary.data.total_revenue)} sub={`${summary.data.paid_count} فاتورة مدفوعة`} icon={<Wallet className="h-5 w-5" />} />
            <AKpi title="إيرادات الشهر" value={fmtCost(summary.data.monthly_revenue)} sub="فواتير مدفوعة هذا الشهر" icon={<Wallet className="h-5 w-5" />} tone="teal" />
            <AKpi title="غير مدفوعة" value={fmtNum(summary.data.open_count)} sub="فواتير مفتوحة" icon={<FileText className="h-5 w-5" />} tone="amber" />
            <AKpi title="متأخرة" value={fmtNum(summary.data.overdue_count)} sub="تجاوزت تاريخ الاستحقاق" icon={<FileText className="h-5 w-5" />} tone="violet" />
            <AKpi title="مسترد" value={fmtCost(summary.data.refunded_total)} sub="إجمالي الاستردادات" icon={<Wallet className="h-5 w-5" />} tone="slate" />
          </>
        )}
      </div>

      <ACard className="mb-4 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-40 flex-1"><AField label="بحث برقم الفاتورة">
            <div className="relative">
              <AInput value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="INV-202611-1234" className="ps-9" />
              <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            </div>
          </AField></div>
          <div className="w-40"><AField label="الحالة">
            <ASelect value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">الكل</option><option value="draft">مسودة</option><option value="open">مفتوحة</option>
              <option value="paid">مدفوعة</option><option value="overdue">متأخرة</option><option value="void">ملغاة</option>
            </ASelect>
          </AField></div>
        </div>
      </ACard>

      <ACard>
        {isLoading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 6 }).map((_, i) => <ASkeleton key={i} className="h-12" />)}</div>
        ) : !data || data.invoices.length === 0 ? (
          <AEmpty icon={<FileText className="h-8 w-8" />} title="لا توجد فواتير مطابقة" />
        ) : (
          <>
            <ATable head={['الفاتورة', 'الشركة', 'المبلغ', 'الحالة', 'الإصدار', 'الاستحقاق', 'التأكيد', 'إجراءات']} minWidth={980}>
              {data.invoices.map((inv) => (
                <tr key={inv.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-mono text-[12px] text-slate-700" dir="ltr">{inv.number}</td>
                  <td className="px-4 py-3 text-[12.5px] font-medium text-slate-800">{inv.organization_name}</td>
                  <td className="px-4 py-3 font-mono text-[12.5px] font-bold text-slate-900">{fmtCost(inv.amount)}</td>
                  <td className="px-4 py-3"><ABadge tone={inv.status === 'paid' ? 'emerald' : inv.status === 'overdue' ? 'red' : inv.status === 'open' ? 'amber' : 'slate'}>
                    {inv.status === 'paid' ? 'مدفوعة' : inv.status === 'overdue' ? 'متأخرة' : inv.status === 'open' ? 'مفتوحة' : inv.status === 'draft' ? 'مسودة' : inv.status}
                  </ABadge></td>
                  <td className="px-4 py-3 text-[12px] text-slate-500">{fmtDate(inv.issued_at)}</td>
                  <td className="px-4 py-3 text-[12px] text-slate-500">{inv.due_at ? fmtDate(inv.due_at) : '—'}</td>
                  <td className="px-4 py-3">
                    {inv.gateway_ref ? (
                      <div><p className="font-mono text-[10.5px] text-emerald-700" dir="ltr">{inv.gateway_ref}</p><p className="text-[10px] text-slate-400">{inv.confirmed_by}</p></div>
                    ) : <span className="text-[11px] text-slate-400">—</span>}
                  </td>
                  <td className="px-4 py-3">
                    {canManage && (
                      <div className="flex items-center gap-1">
                        {inv.status !== 'paid' && <AButton variant="outline" size="sm" onClick={() => { setPayTarget(inv); setPayError(null); setGatewayRef(''); }}>تأكيد دفع</AButton>}
                        {inv.status === 'draft' && <AButton variant="ghost" size="sm" icon={<Send className="h-3.5 w-3.5" />} onClick={() => act(inv, 'send')} aria-label="إرسال" />}
                        {inv.status !== 'paid' && inv.status !== 'void' && <AButton variant="ghost" size="sm" className="text-red-600" icon={<Ban className="h-3.5 w-3.5" />} onClick={() => act(inv, 'void')} aria-label="إلغاء" />}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </ATable>
            <APagination page={data.page} total={data.total} limit={data.limit} onPage={setPage} />
          </>
        )}
      </ACard>

      <AModal open={Boolean(payTarget)} onClose={() => setPayTarget(null)} title="تأكيد دفع فاتورة"
        subtitle={payTarget ? `${payTarget.number} — ${fmtCost(payTarget.amount)}` : ''}
        footer={<><AButton variant="ghost" onClick={() => setPayTarget(null)}>إلغاء</AButton><AButton loading={busy} onClick={markPaid} icon={<CheckCircle2 className="h-4 w-4" />}>تأكيد الدفع</AButton></>}>
        <div className="space-y-3">
          <p className="text-[12.5px] leading-7 text-slate-600">
            لا تُعتبر الفاتورة مدفوعة تلقائياً — يجب إدخال مرجع عملية من بوابة الدفع أو تسوية مالية موثقة.
            العملية تُسجّل في سجل التدقيق باسمك وبمرجع التأكيد.
          </p>
          <AField label="مرجع التأكيد (بوابة الدفع / التسوية)" required error={payError || undefined}>
            <AInput dir="ltr" value={gatewayRef} onChange={(e) => setGatewayRef(e.target.value)} placeholder="ch_3P9xxxxx أو TRF-2026-114" />
          </AField>
        </div>
      </AModal>
    </div>
  );
}
