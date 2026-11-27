import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Building2, CreditCard, MoreHorizontal, Eye, Pause, Play, Search, Timer, Users, Wallet, X,
} from 'lucide-react';
import { api } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { useAdmin, useAdminStaff } from '../hooks';
import {
  AButton, ACard, ACardHeader, AEmpty, AField, AInput, AModal, APagination, ASelect,
  ASkeleton, ATable, ABadge, AError, APageHeader,
} from '../ui';
import { fmtCost, fmtDate, fmtDateTime, fmtDuration, fmtNum } from '../../lib/format';

interface OrgRow {
  id: string; name: string; slug: string; status: string; plan: string | null; business_type: string | null;
  created_at: string; contact_email: string | null; agents_count: number; calls_count: number;
  usage_cost: number; subscription: { id: string; status: string; plan_id: string; current_period_end: string } | null;
}

export default function AdminOrganizations() {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [detailId, setDetailId] = useState<string | null>(null);
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { staff } = useAdminStaff();

  const { data, isLoading, isError, error, refetch } = useAdmin<{ organizations: OrgRow[]; total: number; page: number; limit: number }>(
    '/api/admin/organizations', { search, status, page }
  );
  const plans = useAdmin<{ plans: { id: string; name: string; price_monthly: number; max_agents: number; included_minutes: number }[] }>('/api/admin/plans');

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['admin'] });

  const act = async (id: string, action: string, extra: Record<string, unknown> = {}) => {
    try {
      const result = await api<{ ok?: boolean; organization_id?: string; granted_role?: string; expires_at?: string; status?: string }>('/api/admin/organizations', {
        method: 'POST', body: { id, action, ...extra },
      });
      if (action === 'impersonate' && result.organization_id) {
        localStorage.setItem('sawti.active_org', result.organization_id);
        push('تم منح صلاحية إدارية مؤقتة لمدة ساعة — العملية مسجّلة في سجل التدقيق', 'success');
        window.location.href = '/app';
        return;
      }
      push('تم تنفيذ العملية وتسجيلها في سجل العمليات', 'success');
      refresh();
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر تنفيذ العملية', 'error');
    }
  };

  if (isError) return <AError message={(error as Error).message} onRetry={refetch} />;

  const canManage = staff?.role === 'super_admin' || staff?.role === 'admin';

  return (
    <div>
      <APageHeader
        title="الشركات والعملاء"
        description="كل الشركات المسجّلة في المنصة مع باقاتها واستهلاكها وإجراءات الإدارة (التعليق، تغيير الباقة، التجربة، الدخول المؤقت)."
        actions={<ABadge tone="slate">{data ? `${fmtNum(data.total)} شركة` : '…'}</ABadge>}
      />

      <ACard className="mb-4 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-48 flex-1">
            <AField label="بحث"><div className="relative">
              <AInput value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="اسم الشركة أو الـ slug…" className="ps-9" />
              <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            </div></AField>
          </div>
          <div className="w-40"><AField label="الحالة">
            <ASelect value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">الكل</option><option value="active">نشطة</option><option value="suspended">موقوفة</option>
            </ASelect>
          </AField></div>
        </div>
      </ACard>

      <ACard>
        {isLoading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 6 }).map((_, i) => <ASkeleton key={i} className="h-12" />)}</div>
        ) : !data || data.organizations.length === 0 ? (
          <AEmpty icon={<Building2 className="h-8 w-8" />} title="لا توجد شركات مطابقة" description="جرّب تغيير البحث أو التصفية" />
        ) : (
          <>
            <ATable head={['الشركة', 'البريد', 'التسجيل', 'الباقة', 'الوكلاء', 'المكالمات', 'الاستهلاك', 'الحساب', 'الاشتراك', 'إجراءات']} minWidth={1050}>
              {data.organizations.map((org) => (
                <tr key={org.id} className="transition hover:bg-slate-50/70">
                  <td className="px-4 py-3">
                    <button onClick={() => setDetailId(org.id)} className="text-start">
                      <p className="font-semibold text-slate-900 hover:text-emerald-700">{org.name}</p>
                      <p className="font-mono text-[10.5px] text-slate-400">{org.slug}</p>
                    </button>
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-slate-500" dir="ltr">{org.contact_email || '—'}</td>
                  <td className="px-4 py-3 text-[12px] text-slate-500">{fmtDate(org.created_at)}</td>
                  <td className="px-4 py-3"><PlanBadge sub={org.subscription} plans={plans.data?.plans} /></td>
                  <td className="px-4 py-3 text-center font-mono text-[12.5px] text-slate-700">{fmtNum(org.agents_count)}</td>
                  <td className="px-4 py-3 text-center font-mono text-[12.5px] text-slate-700">{fmtNum(org.calls_count)}</td>
                  <td className="px-4 py-3 text-center font-mono text-[12.5px] text-amber-700">{fmtCost(org.usage_cost)}</td>
                  <td className="px-4 py-3"><ABadge tone={org.status === 'active' ? 'emerald' : 'red'}>{org.status === 'active' ? 'نشطة' : 'موقوفة'}</ABadge></td>
                  <td className="px-4 py-3"><SubBadge sub={org.subscription} /></td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1">
                      <AButton variant="ghost" size="sm" icon={<Eye className="h-3.5 w-3.5" />} onClick={() => setDetailId(org.id)} aria-label="عرض" />
                      {canManage && (
                        <AButton variant="ghost" size="sm" className={org.status === 'active' ? 'text-amber-600' : 'text-emerald-600'}
                          icon={org.status === 'active' ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                          onClick={() => act(org.id, 'set_status', { status: org.status === 'active' ? 'suspended' : 'active' })}
                          aria-label="تغيير الحالة" />
                      )}
                      <OrgActions org={org} act={act} plans={plans.data?.plans || []} canManage={canManage} staffRole={staff?.role || ''} />
                    </div>
                  </td>
                </tr>
              ))}
            </ATable>
            <APagination page={data.page} total={data.total} limit={data.limit} onPage={setPage} />
          </>
        )}
      </ACard>

      <OrgDetailDrawer orgId={detailId} onClose={() => setDetailId(null)} act={act} />
    </div>
  );
}

function PlanBadge({ sub, plans }: { sub: OrgRow['subscription']; plans?: { id: string; name: string }[] }) {
  const plan = plans?.find((p) => p.id === sub?.plan_id);
  return <ABadge tone={plan?.name === 'Enterprise' ? 'violet' : plan?.name === 'Business' ? 'teal' : 'slate'}>{plan?.name || 'بدون باقة'}</ABadge>;
}

function SubBadge({ sub }: { sub: OrgRow['subscription'] }) {
  if (!sub) return <span className="text-[11.5px] text-slate-400">—</span>;
  const tone = sub.status === 'active' ? 'emerald' : sub.status === 'trial' ? 'sky' : sub.status === 'past_due' ? 'red' : 'slate';
  const label = sub.status === 'active' ? 'نشط' : sub.status === 'trial' ? 'تجريبي' : sub.status === 'past_due' ? 'متأخر' : sub.status;
  return <ABadge tone={tone}>{label}{sub.current_period_end ? ` · ${fmtDate(sub.current_period_end)}` : ''}</ABadge>;
}

function OrgActions({ org, act, plans, canManage, staffRole }: { org: OrgRow; act: (id: string, action: string, extra?: Record<string, unknown>) => void; plans: { id: string; name: string; price_monthly: number }[]; canManage: boolean; staffRole: string }) {
  const [open, setOpen] = useState(false);
  const [planId, setPlanId] = useState(plans[0]?.id || '');
  const [days, setDays] = useState('30');
  const canFinance = ['super_admin', 'finance_manager', 'admin'].includes(staffRole);

  return (
    <>
      <AButton variant="ghost" size="sm" icon={<MoreHorizontal className="h-3.5 w-3.5" />} onClick={() => setOpen(true)} aria-label="المزيد" />
      <AModal open={open} onClose={() => setOpen(false)} title={`إدارة: ${org.name}`} subtitle="كل العمليات مسجّلة في سجل التدقيق مع الدور والبريد" wide
        footer={<AButton variant="ghost" onClick={() => setOpen(false)}>إغلاق</AButton>}>
        <div className="space-y-4">
          {canManage && (
            <ActionRow title="الدخول المؤقت لمساحة الشركة" desc="صلاحية إدارية مؤقتة لمدة ساعة — مسجّلة إلزامياً" icon={<Users className="h-4 w-4" />}
              action={<AButton variant="secondary" size="sm" onClick={() => { act(org.id, 'impersonate'); setOpen(false); }}>دخول مؤقت</AButton>} />
          )}
          {canFinance && (
            <>
              <ActionRow title="تغيير الباقة" desc="تُطبّق حدود الوكلاء والدقائق فوراً في الخادم" icon={<CreditCard className="h-4 w-4" />}
                action={
                  <div className="flex items-center gap-2">
                    <div className="w-40"><ASelect value={planId} onChange={(e) => setPlanId(e.target.value)}>
                      {plans.map((p) => <option key={p.id} value={p.id}>{p.name} — {fmtNum(p.price_monthly)} ر.س</option>)}
                    </ASelect></div>
                    <AButton size="sm" onClick={() => { act(org.id, 'change_plan', { plan_id: planId, days: Number(days) }); setOpen(false); }}>تطبيق</AButton>
                  </div>
                } />
              <ActionRow title="تمديد الاشتراك" desc="إضافة أيام للفترة الحالية" icon={<Timer className="h-4 w-4" />}
                action={
                  <div className="flex items-center gap-2">
                    <div className="w-24"><AInput dir="ltr" value={days} onChange={(e) => setDays(e.target.value)} /></div>
                    <AButton size="sm" onClick={() => { act(org.id, 'extend_subscription', { days: Number(days) }); setOpen(false); }}>تمديد</AButton>
                  </div>
                } />
              <ActionRow title="منح فترة تجريبية" desc="تحويل الحالة إلى تجريبي مع مدة محددة" icon={<Timer className="h-4 w-4" />}
                action={<AButton variant="outline" size="sm" onClick={() => { act(org.id, 'grant_trial', { days: 14 }); setOpen(false); }}>14 يوماً</AButton>} />
            </>
          )}
          <ActionRow title="حدود الاستهلاك" desc="تجاوز حدود الباقة لوكلاء/دقائق إضافية لهذه الشركة" icon={<Wallet className="h-4 w-4" />}
            action={<LimitsForm orgId={org.id} onDone={() => setOpen(false)} />} />
        </div>
      </AModal>
    </>
  );
}

function LimitsForm({ orgId, onDone }: { orgId: string; onDone: () => void }) {
  const { push } = useToast();
  const [maxAgents, setMaxAgents] = useState('');
  const [minutes, setMinutes] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await api('/api/admin/organizations', {
        method: 'POST',
        body: { id: orgId, action: 'set_limits', max_agents: maxAgents ? Number(maxAgents) : undefined, included_minutes: minutes ? Number(minutes) : undefined, note: 'تعديل من لوحة الإدارة' },
      });
      push('تم تحديث حدود الاستهلاك', 'success');
      onDone();
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر التحديث', 'error');
    } finally { setBusy(false); }
  };
  return (
    <div className="flex items-end gap-2">
      <div className="w-24"><AField label="حد الوكلاء"><AInput dir="ltr" value={maxAgents} onChange={(e) => setMaxAgents(e.target.value)} placeholder="—" /></AField></div>
      <div className="w-24"><AField label="حد الدقائق"><AInput dir="ltr" value={minutes} onChange={(e) => setMinutes(e.target.value)} placeholder="—" /></AField></div>
      <AButton size="sm" loading={busy} onClick={submit}>حفظ</AButton>
    </div>
  );
}

function ActionRow({ title, desc, icon, action }: { title: string; desc: string; icon: React.ReactNode; action: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50/60 p-4">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 rounded-lg bg-white p-2 text-emerald-600 shadow-sm">{icon}</span>
        <div><p className="text-[13.5px] font-semibold text-slate-800">{title}</p><p className="mt-0.5 text-[11.5px] text-slate-500">{desc}</p></div>
      </div>
      {action}
    </div>
  );
}

/* ---------------------------- تفاصيل الشركة ---------------------------- */
interface DetailData {
  organization: OrgRow & { business_type: string | null };
  members: { id: string; role: string; status: string; invited_email: string | null; user: { full_name: string; email: string } | null }[];
  agents: { id: string; name: string; status: string; voice_id: string; dialect: string }[];
  phone_numbers: { id: string; number: string; number_type: string; status: string }[];
  subscription: { id: string; status: string; current_period_end: string; plan_id: string } | null;
  plan: { id: string; name: string; max_agents: number; included_minutes: number; price_monthly: number } | null;
  invoices: { id: string; number: string; amount: number; status: string; issued_at: string }[];
  usage: { total_cost: number; by_type: Record<string, number> };
  calls_summary: { total: number; completed: number; transferred: number; failed: number; avg_duration: number };
}

function OrgDetailDrawer({ orgId, onClose, act }: { orgId: string | null; onClose: () => void; act: (id: string, action: string, extra?: Record<string, unknown>) => void }) {
  const detail = useAdmin<DetailData>('/api/admin/organizations', { id: orgId || '' }, { enabled: Boolean(orgId) });
  return (
    <AnimatePresence>
      {orgId && (
        <>
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-40 bg-slate-900/50 backdrop-blur-sm" onClick={onClose} />
          <motion.aside initial={{ x: '-100%' }} animate={{ x: 0 }} exit={{ x: '-100%' }} transition={{ type: 'spring', damping: 30, stiffness: 300 }}
            className="fixed inset-y-0 end-0 z-50 flex w-full max-w-[560px] flex-col border-s border-slate-200 bg-white">
            <div className="flex items-start justify-between border-b border-slate-100 px-5 py-4">
              <div>
                <h3 className="text-[16px] font-bold text-slate-900">{detail.data?.organization?.name || '…'}</h3>
                <p className="mt-0.5 text-[11.5px] text-slate-500">
                  {detail.data ? `${detail.data.members.length} مستخدم · ${detail.data.agents.length} وكيل · ${fmtNum(detail.data.calls_summary.total)} مكالمة` : 'جارٍ التحميل…'}
                </p>
              </div>
              <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"><X className="h-5 w-5" /></button>
            </div>
            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
              {detail.isLoading ? (
                <div className="space-y-3">{Array.from({ length: 5 }).map((_, i) => <ASkeleton key={i} className="h-20" />)}</div>
              ) : detail.data ? (
                <>
                  <InfoGrid items={[
                    { label: 'الحالة', value: detail.data.organization.status === 'active' ? 'نشطة' : 'موقوفة' },
                    { label: 'النشاط', value: detail.data.organization.business_type || '—' },
                    { label: 'الباقة', value: detail.data.plan?.name || 'بدون' },
                    { label: 'حد الوكلاء', value: String(detail.data.plan?.max_agents ?? '—') },
                    { label: 'الدقائق المشمولة', value: String(detail.data.plan?.included_minutes ?? '—') },
                    { label: 'نهاية الفترة', value: detail.data.subscription?.current_period_end ? fmtDate(detail.data.subscription.current_period_end) : '—' },
                    { label: 'متوسط المدة', value: fmtDuration(detail.data.calls_summary.avg_duration) },
                    { label: 'تكلفة الاستهلاك', value: fmtCost(detail.data.usage.total_cost) },
                  ]} />

                  <Section title="مكالمات" >
                    <div className="grid grid-cols-4 gap-2">
                      {[
                        { l: 'الإجمالي', v: detail.data.calls_summary.total },
                        { l: 'مكتملة', v: detail.data.calls_summary.completed },
                        { l: 'محوّلة', v: detail.data.calls_summary.transferred },
                        { l: 'فاشلة', v: detail.data.calls_summary.failed },
                      ].map((x) => (
                        <div key={x.l} className="rounded-xl border border-slate-100 bg-slate-50 p-2.5 text-center">
                          <p className="text-[10px] text-slate-400">{x.l}</p><p className="font-mono text-[15px] font-bold text-slate-800">{fmtNum(x.v)}</p>
                        </div>
                      ))}
                    </div>
                  </Section>

                  <Section title="المستخدمون">
                    <div className="space-y-1.5">
                      {detail.data.members.map((m) => (
                        <div key={m.id} className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2 text-[12.5px]">
                          <span className="text-slate-700">{m.user?.full_name || m.invited_email || 'عضو'}</span>
                          <div className="flex items-center gap-1.5">
                            <ABadge tone={m.role === 'owner' ? 'emerald' : 'slate'}>{m.role === 'owner' ? 'مالك' : m.role}</ABadge>
                            <ABadge tone={m.status === 'active' ? 'teal' : 'amber'}>{m.status === 'active' ? 'نشط' : 'مدعو'}</ABadge>
                          </div>
                        </div>
                      ))}
                    </div>
                  </Section>

                  <Section title="الوكلاء">
                    <div className="space-y-1.5">
                      {detail.data.agents.map((a) => (
                        <div key={a.id} className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2 text-[12.5px]">
                          <span className="text-slate-700">{a.name}</span>
                          <div className="flex items-center gap-1.5">
                            <ABadge tone="slate">{a.voice_id}</ABadge>
                            <ABadge tone={a.status === 'active' ? 'emerald' : 'amber'}>{a.status === 'active' ? 'يعمل' : 'موقوف'}</ABadge>
                          </div>
                        </div>
                      ))}
                      {detail.data.agents.length === 0 && <p className="text-[12px] text-slate-400">لا يوجد وكلاء</p>}
                    </div>
                  </Section>

                  <Section title="الأرقام">
                    <div className="flex flex-wrap gap-2">
                      {detail.data.phone_numbers.map((n) => (
                        <ABadge key={n.id} tone="slate"><span dir="ltr" className="font-mono">{n.number}</span></ABadge>
                      ))}
                      {detail.data.phone_numbers.length === 0 && <p className="text-[12px] text-slate-400">لا توجد أرقام</p>}
                    </div>
                  </Section>

                  <Section title="الفواتير">
                    <div className="space-y-1.5">
                      {detail.data.invoices.slice(0, 6).map((inv) => (
                        <div key={inv.id} className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2 text-[12.5px]">
                          <span className="font-mono text-slate-600" dir="ltr">{inv.number}</span>
                          <span className="font-mono text-slate-800">{fmtCost(inv.amount)}</span>
                          <ABadge tone={inv.status === 'paid' ? 'emerald' : inv.status === 'overdue' ? 'red' : 'slate'}>
                            {inv.status === 'paid' ? 'مدفوعة' : inv.status === 'overdue' ? 'متأخرة' : inv.status === 'open' ? 'مفتوحة' : inv.status}
                          </ABadge>
                          <span className="text-[11px] text-slate-400">{fmtDate(inv.issued_at)}</span>
                        </div>
                      ))}
                      {detail.data.invoices.length === 0 && <p className="text-[12px] text-slate-400">لا توجد فواتير</p>}
                    </div>
                  </Section>
                </>
              ) : null}
            </div>
            {detail.data && (
              <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50 px-5 py-3">
                <AButton variant="secondary" size="sm" onClick={() => { act(orgId, 'impersonate'); }}>دخول مؤقت لمساحة الشركة</AButton>
                <AButton variant="outline" size="sm" onClick={() => window.open(`/app/calls`, '_self')}>عرض المكالمات</AButton>
              </div>
            )}
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="mb-2 text-[12.5px] font-bold text-slate-700">{title}</p>
      {children}
    </div>
  );
}

function InfoGrid({ items }: { items: { label: string; value: string }[] }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {items.map((item) => (
        <div key={item.label} className="rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2.5">
          <p className="text-[10.5px] text-slate-400">{item.label}</p>
          <p className="mt-0.5 text-[13px] font-semibold text-slate-800">{item.value}</p>
        </div>
      ))}
    </div>
  );
}

export { fmtDateTime };
