import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import {
  Activity, BarChart3, CalendarCheck, CheckCircle2, Clock, Coins, Hospital, Inbox, LayoutGrid, Loader2, MapPin,
  MessageCircle, PhoneCall, Plus, Rows3, ShieldCheck, Sparkles, Stethoscope, Trash2, UserRound, Users, Wrench,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../lib/api';
import { useOrg } from '../../contexts/OrgContext';
import { Badge, Button, Card, CardHeader, EmptyState, Field, Input, Modal, Select, Skeleton } from '../../components/ui';
import { ErrorState, KpiCard, PageHeader } from '../../components/bits';

/* ═══ مساحة عمل العيادة (§7) — أقسام داخل الصفحة، لا عناصر جديدة في القائمة الجانبية ═══ */

const TABS = [
  { id: 'overview', ar: 'نظرة عامة', icon: Activity },
  { id: 'appointments', ar: 'المواعيد', icon: CalendarCheck },
  { id: 'patients', ar: 'المرضى', icon: UserRound },
  { id: 'doctors', ar: 'الأطباء', icon: Stethoscope },
  { id: 'services', ar: 'الخدمات والأسعار', icon: Coins },
  { id: 'branches', ar: 'الفروع', icon: MapPin },
  { id: 'insurance', ar: 'التأمين', icon: ShieldCheck },
  { id: 'conversations', ar: 'المحادثات', icon: Inbox },
  { id: 'complaints', ar: 'الشكاوى والتحويلات', icon: Wrench },
  { id: 'analytics', ar: 'التحليلات', icon: BarChart3 },
  { id: 'settings', ar: 'الإعدادات', icon: Users },
];

const APPT_STATUS: Record<string, { ar: string; tone: string }> = {
  confirmed: { ar: 'مؤكد', tone: 'success' }, pending: { ar: 'بانتظار التأكيد', tone: 'warning' },
  inquiry: { ar: 'استفسار', tone: 'info' }, failed: { ar: 'فشل', tone: 'danger' },
  cancelled: { ar: 'ملغى', tone: 'neutral' }, rescheduled: { ar: 'مُعدّل', tone: 'info' },
  completed: { ar: 'مكتمل', tone: 'neutral' }, no_show: { ar: 'لم يحضر', tone: 'danger' },
};

const fmtWhen = (iso: string) => {
  const d = new Date(new Date(iso).getTime() + 3 * 3600_000);
  const days = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  return `${days[d.getUTCDay()]} ${d.toISOString().slice(0, 10)} — ${d.toISOString().slice(11, 16)}`;
};

const dayAr: Record<string, string> = { sun: 'أحد', mon: 'اثنين', tue: 'ثلاثاء', wed: 'أربعاء', thu: 'خميس', fri: 'جمعة', sat: 'سبت' };


export default function ClinicWorkspace() {
  const navigate = useNavigate();
  const { activeOrg } = useOrg();
  const orgId = activeOrg?.id;
  const qc = useQueryClient();
  const [tab, setTab] = useState('overview');
  const [modal, setModal] = useState<string | null>(null);
  /* وضع العرض: «modern» الجديد الأنظف — و«classic» التخطيط الحالي نفسه (استرجاع بضغطة) */
  const [layoutMode, setLayoutMode] = useState<'modern' | 'classic'>(() =>
    (localStorage.getItem('zion-clinic-layout') as 'modern' | 'classic') || 'modern');
  useEffect(() => { localStorage.setItem('zion-clinic-layout', layoutMode); }, [layoutMode]);
  const isModern = layoutMode === 'modern';

  const { data, isLoading, error } = useQuery({
    queryKey: ['clinic-workspace', orgId],
    queryFn: () => api<any>(`/api/clinic?view=workspace&organization_id=${orgId}`),
    enabled: !!orgId,
  });

  const { data: ovData } = useQuery({
    queryKey: ['clinic-overview', orgId],
    queryFn: () => api<any>(`/api/clinic-overview?organization_id=${orgId}`),
    enabled: !!orgId,
  });

  const invalidate = () => { qc.invalidateQueries({ queryKey: ['clinic-workspace', orgId] }); qc.invalidateQueries({ queryKey: ['clinic-overview', orgId] }); };

  const crud = useMutation({
    mutationFn: ({ method, resource, body, id }: any) =>
      api<any>(`/api/clinic?resource=${resource}&organization_id=${orgId}${id ? `&id=${id}` : ''}`, { method, body }),
    onSuccess: invalidate,
  });

  if (isLoading) return <div className="p-6 space-y-3"><Skeleton className="h-20 w-full" /><Skeleton className="h-64 w-full" /></div>;
  if (error) return <div className="p-6"><ErrorState message={(error as any)?.message || "تعذر التحميل"} onRetry={() => invalidate()} /></div>;

  const clinic = data?.clinic;
  const S = data?.sections || {};
  const OV = ovData?.overview;
  const AN = ovData?.analytics;

  if (!clinic) {
    return (
      <div className="p-6">
        <PageHeader title="مساحة عمل العيادات" description="لم تُنشأ عيادة مهيكلة لهذه الشركة بعد" />
        <EmptyState
          icon={<Hospital className="h-8 w-8" />}
          title="ابدأ بمعالج إعداد العيادة"
          description="7 خطوات: معلومات العيادة، الفروع وساعات العمل، الأطباء، الخدمات والأسعار، التأمين، صلاحيات الوكيل، ثم التشغيل. يُحفظ تلقائياً ويمكن استكماله لاحقاً."
          action={<Button onClick={() => navigate('/app/clinic/setup')} icon={<Sparkles className="h-4 w-4" />}>فتح معالج الإعداد</Button>}
        />
      </div>
    );
  }

  const upcoming = (S.appointments || []).filter((a: any) => ['confirmed', 'pending'].includes(a.status) && new Date(a.starts_at) >= new Date());

  return (
    <div className="p-4 md:p-6">
      <PageHeader
        title={clinic.display_name || clinic.name}
        description={`مساحة عمل العيادة — ${TABS.length} قسماً تشغيلياً · ${clinic.setup_completed ? 'المعالج مكتمل' : 'المعالج غير مكتمل (الخطوة ' + (clinic.setup_step || 1) + '/7)'}`}
      />

      {isModern ? (
        /* ═══ العرض الجديد: رأس موحّد + مؤشر إنجاز المعالج + مفتاح استرجاع العرض السابق ═══ */
        <div className="mt-4 rounded-2xl border border-border bg-gradient-to-bl from-primary/8 via-surface to-surface p-4 md:p-5">
          <div className="flex flex-wrap items-start gap-3">
            <div className="flex-1 min-w-[220px]">
              <div className="flex items-center gap-2">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/15 text-primary"><Hospital className="h-4.5 w-4.5" /></span>
                <div>
                  <h1 className="text-[15px] font-bold text-text-main">{clinic.display_name || clinic.name}</h1>
                  <p className="text-[10.5px] text-text-muted">{clinic.primary_specialty || 'عيادة'}{clinic.city ? ' · ' + clinic.city : ''}{clinic.phone ? ' · ' + clinic.phone : ''}</p>
                </div>
              </div>
              {/* مؤشر خطوات المعالج */}
              <div className="mt-3 flex items-center gap-1.5">
                <CheckCircle2 className={`h-3.5 w-3.5 ${clinic.setup_completed ? 'text-primary' : 'text-text-muted'}`} />
                <p className="text-[10.5px] text-text-secondary">{clinic.setup_completed ? 'الإعداد مكتمل — الوكيل يعمل ببياناتك' : 'الإعداد غير مكتمل (الخطوة ' + (clinic.setup_step || 1) + ' من 7)'}</p>
                {!clinic.setup_completed && <button onClick={() => navigate('/app/clinic/setup')} className="rounded-lg bg-primary/15 px-2 py-0.5 text-[10px] font-bold text-primary">أكمل الإعداد ←</button>}
              </div>
            </div>
            {/* مفتاح استرجاع التخطيط الحالي */}
            <button onClick={() => setLayoutMode('classic')}
              className="flex items-center gap-1.5 rounded-xl border border-border bg-surface px-3 py-2 text-[10.5px] font-semibold text-text-secondary transition hover:bg-surface-2">
              <Rows3 className="h-3.5 w-3.5" />العرض السابق
            </button>
          </div>
        </div>
      ) : (
        <button onClick={() => setLayoutMode('modern')}
          className="mt-4 flex items-center gap-1.5 rounded-xl border border-primary/40 bg-primary/10 px-3 py-2 text-[10.5px] font-bold text-primary">
          <LayoutGrid className="h-3.5 w-3.5" />تجربة العرض الجديد
        </button>
      )}

      {/* أقسام داخل الصفحة — ليست قائمة جانبية. الحاوية واحدة والفرق في وضع الأقسام فقط */}
      <div className={isModern ? 'mt-4 flex flex-col gap-3 lg:flex-row' : 'mt-4 flex flex-col gap-3'}>
        <nav className={isModern
          ? 'flex shrink-0 gap-1.5 overflow-x-auto rounded-2xl border border-border bg-surface p-2 lg:w-44 lg:flex-col lg:overflow-visible'
          : 'flex gap-1 overflow-x-auto rounded-2xl border border-border bg-surface p-2'}>
          {TABS.map((t) => (
            <button key={t.id} onClick={() => setTab(t.id)}
              className={`flex w-full items-center gap-2 whitespace-nowrap rounded-xl px-3 py-2 text-[11.5px] font-semibold transition ${tab === t.id ? 'bg-primary text-primary-foreground' : 'text-text-secondary hover:bg-surface-2'} ${isModern ? 'text-start' : 'min-w-[110px] justify-center'}`}>
              <t.icon className="h-3.5 w-3.5 shrink-0" />{t.ar}
            </button>
          ))}
        </nav>
        <div className="min-w-0 flex-1">

      {/* ═══ نظرة عامة ═══ */}
      {tab === 'overview' && (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <KpiCard title="مواعيد اليوم" value={OV?.today_count ?? 0} sub="مواعيد مؤكدة/معلقة تبدأ اليوم" icon={<CalendarCheck className="h-4 w-4" />} />
            <KpiCard title="طلبات بانتظار التأكيد" value={(S.appointments || []).filter((a: any) => a.status === 'pending').length} sub="طلبات حجز لم تُؤكد بعد" icon={<Clock className="h-4 w-4" />} />
            <KpiCard title="شكاوى مفتوحة" value={(OV?.open_complaints || []).length} sub="شكاوى بحالة غير مكتملة" icon={<Wrench className="h-4 w-4" />} />
            <KpiCard title="تحويلات بانتظار موظف" value={(S.handoffs || []).filter((h: any) => h.status === 'pending_staff').length} sub="طلبات تحويل لم يستلمها موظف بعد" icon={<Users className="h-4 w-4" />} />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader title="المواعيد القادمة" subtitle="من جدول clinic_appointments" />
              <div className="max-h-64 overflow-y-auto p-3 text-[12px]">
                {upcoming.slice(0, 8).map((a: any) => (
                  <div key={a.id} className="flex items-center justify-between border-b border-border/60 py-2">
                    <div><p className="font-semibold">{a.patient_name}</p><p className="text-[10.5px] text-text-muted">{fmtWhen(a.starts_at)}</p></div>
                    <Badge tone={APPT_STATUS[a.status]?.tone || 'neutral'}>{APPT_STATUS[a.status]?.ar || a.status}</Badge>
                  </div>
                ))}
                {!upcoming.length && <p className="py-4 text-center text-[11px] text-text-muted">لا مواعيد قادمة بعد</p>}
              </div>
            </Card>

            <Card>
              <CardHeader title="حالة القنوات ومصدر المواعيد" subtitle="بلا ادعاء جاهزية غير مربوطة" />
              <div className="space-y-2 p-3 text-[12px]">
                <div className="flex items-center justify-between rounded-xl bg-surface-2 px-3 py-2">
                  <span className="flex items-center gap-1.5"><PhoneCall className="h-3.5 w-3.5" />المكالمات الصوتية</span>
                  <Badge tone={OV?.channel_status?.voice?.configured ? 'success' : 'warning'}>
                    {OV?.channel_status?.voice?.configured ? 'رقم مربوط' : 'لا رقم مربوط'}
                  </Badge>
                </div>
                <div className="flex items-center justify-between rounded-xl bg-surface-2 px-3 py-2">
                  <span className="flex items-center gap-1.5"><MessageCircle className="h-3.5 w-3.5" />واتساب</span>
                  <Badge tone={OV?.channel_status?.whatsapp?.configured ? 'success' : 'warning'}>
                    {OV?.channel_status?.whatsapp?.configured ? 'قناة مفعّلة' : 'بانتظار ربط القناة'}
                  </Badge>
                </div>
                <div className="flex items-center justify-between rounded-xl bg-surface-2 px-3 py-2">
                  <span className="flex items-center gap-1.5"><CalendarCheck className="h-3.5 w-3.5" />مصدر المواعيد</span>
                  <Badge tone="info">جدول داخلي (clinic_appointments)</Badge>
                </div>
                <div className="rounded-xl bg-surface-2 px-3 py-2">
                  <p className="mb-1 flex items-center gap-1.5 font-semibold"><Activity className="h-3.5 w-3.5" />نشاط الوكيل (عمليات clinic)</p>
                  <p className="text-[11px] text-text-secondary">ناجحة: {OV?.agent_activity?.ops_success ?? 0} · فاشلة: {OV?.agent_activity?.ops_failed ?? 0}{OV?.agent_activity?.failure_reasons?.length ? ' · أسباب: ' + OV.agent_activity.failure_reasons.join('، ') : ''}</p>
                </div>
              </div>
            </Card>
          </div>

          <Card>
            <CardHeader title="سجل أحداث دورة حياة المواعيد" subtitle="كل حدث بالجهة المنفذة والنتيجة — قابل للتدقيق" />
            <div className="max-h-56 overflow-y-auto p-3">
              {(S.events || []).slice(0, 12).map((e: any) => (
                <div key={e.id} className="flex items-center gap-2 border-b border-border/60 py-1.5 text-[11.5px]">
                  <Badge tone={e.result === 'error' || e.result === 'denied' ? 'danger' : e.result === 'compensated' ? 'warning' : 'success'}>{e.event_type}</Badge>
                  <span className="text-text-secondary">{e.actor_type === 'staff' ? 'موظف' : 'وكيل'} · {e.result}</span>
                  <span className="ms-auto text-[10px] text-text-muted">{new Date(e.created_at).toLocaleString('ar-SA')}</span>
                </div>
              ))}
              {!(S.events || []).length && <p className="py-4 text-center text-[11px] text-text-muted">لا أحداث بعد — ستظهر مع أول حجز/تعديل/إلغاء</p>}
            </div>
          </Card>
        </motion.div>
      )}

      {/* ═══ المواعيد ═══ */}
      {tab === 'appointments' && (
        <Card className="mt-4">
          <CardHeader title="إدارة المواعيد" subtitle="دورة الحياة كاملة — كل تغيير يسجّل حدثاً ويدخل سجل التدقيق"
            action={<Button size="sm" onClick={() => setModal('appointment')} icon={<Plus className="h-3.5 w-3.5" />}>موعد يدوي</Button>} />
          <div className="overflow-x-auto p-3">
            <table className="w-full text-[12px]">
              <thead><tr className="border-b border-border text-[10.5px] text-text-muted"><th className="p-2 text-start">المريض</th><th className="p-2 text-start">الوقت</th><th className="p-2 text-start">القناة</th><th className="p-2 text-start">الحالة</th><th className="p-2 text-start">إجراءات</th></tr></thead>
              <tbody>
                {(S.appointments || []).map((a: any) => (
                  <tr key={a.id} className="border-b border-border/50">
                    <td className="p-2"><p className="font-semibold">{a.patient_name}</p><p className="text-[10px] text-text-muted" dir="ltr">{a.patient_phone}</p></td>
                    <td className="p-2">{fmtWhen(a.starts_at)}</td>
                    <td className="p-2">{a.channel || '—'}</td>
                    <td className="p-2"><Badge tone={APPT_STATUS[a.status]?.tone}>{APPT_STATUS[a.status]?.ar || a.status}</Badge></td>
                    <td className="p-2">
                      <div className="flex gap-1">
                        {a.status === 'pending' && <Button size="sm" variant="outline" disabled={crud.isPending} onClick={() => crud.mutate({ method: 'PUT', resource: 'appointments', body: { id: a.id, status: 'confirmed' } })}>تأكيد</Button>}
                        {!['cancelled', 'failed'].includes(a.status) && <Button size="sm" variant="ghost" className="text-danger" disabled={crud.isPending} onClick={() => crud.mutate({ method: 'PUT', resource: 'appointments', body: { id: a.id, status: 'cancelled' } })}>إلغاء</Button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!(S.appointments || []).length && <EmptyState icon={<CalendarCheck className="h-7 w-7" />} title="لا مواعيد بعد" description="تظهر المواعيد هنا عند حجزها عبر الوكيل أو يدوياً." />}
          </div>
        </Card>
      )}

      {/* ═══ المرضى ═══ */}
      {tab === 'patients' && (
        <Card className="mt-4">
          <CardHeader title="سجلات المرضى" subtitle="الحد الأدنى اللازم لتشغيل الحجز فقط — بلا بيانات صحية حساسة"
            action={<Button size="sm" onClick={() => setModal('patient')} icon={<Plus className="h-3.5 w-3.5" />}>إضافة</Button>} />
          <div className="grid gap-2 p-3 md:grid-cols-3">
            {(S.patients || []).map((p: any) => (
              <div key={p.id} className="rounded-xl border border-border bg-surface-2 p-3">
                <p className="text-[12.5px] font-bold">{p.full_name}</p>
                <p className="text-[11px] text-text-secondary" dir="ltr">{p.phone}</p>
                <div className="mt-1 flex items-center gap-1">
                  {p.internal_id && <Badge tone="neutral">{p.internal_id}</Badge>}
                  <button className="ms-auto text-danger" onClick={() => crud.mutate({ method: 'DELETE', resource: 'patients', id: p.id })}><Trash2 className="h-3.5 w-3.5" /></button>
                </div>
              </div>
            ))}
          </div>
          {!(S.patients || []).length && <EmptyState icon={<UserRound className="h-7 w-7" />} title="لا سجلات مرضى بعد" description="يُنشأ سجل المريض تلقائياً عند أول حجز عبر الوكيل." />}
        </Card>
      )}

      {/* ═══ الأطباء ═══ */}
      {tab === 'doctors' && (
        <Card className="mt-4">
          <CardHeader title="الأطباء والممارسون" subtitle="من جدول clinic_doctors — الوكيل لا يختلق أسماء غير مُدخلة هنا"
            action={<Button size="sm" onClick={() => setModal('doctor')} icon={<Plus className="h-3.5 w-3.5" />}>إضافة طبيب</Button>} />
          <div className="grid gap-2 p-3 md:grid-cols-3">
            {(S.doctors || []).map((d: any) => (
              <div key={d.id} className="rounded-xl border border-border bg-surface-2 p-3">
                <p className="text-[12.5px] font-bold">{d.title ? d.title + ' ' : ''}{d.name}</p>
                <p className="text-[11px] text-text-secondary">{d.specialty || '—'}{d.subspecialty ? ' · ' + d.subspecialty : ''}</p>
                <div className="mt-1.5 flex items-center gap-1">
                  <Badge tone={d.bookable === false ? 'warning' : 'success'}>{d.bookable === false ? 'غير متاح للحجز' : 'قابل للحجز'}</Badge>
                  <button className="ms-auto text-danger" onClick={() => crud.mutate({ method: 'DELETE', resource: 'doctors', id: d.id })}><Trash2 className="h-3.5 w-3.5" /></button>
                </div>
              </div>
            ))}
          </div>
          {!(S.doctors || []).length && <EmptyState icon={<Stethoscope className="h-7 w-7" />} title="لا أطباء مُدخلين" description="أدخل أطباءك الفعليين — الأسماء غير المُدخلة لا يذكرها الوكيل أبداً." />}
        </Card>
      )}

      {/* ═══ الخدمات ═══ */}
      {tab === 'services' && (
        <Card className="mt-4">
          <CardHeader title="الخدمات والأقسام والأسعار" subtitle="سعر «غير معلن» يجعل الوكيل يحوّل للموظف بدل الاختلاق"
            action={<Button size="sm" onClick={() => setModal('service')} icon={<Plus className="h-3.5 w-3.5" />}>إضافة خدمة</Button>} />
          <div className="grid gap-2 p-3 md:grid-cols-3">
            {(S.services || []).map((s: any) => (
              <div key={s.id} className="rounded-xl border border-border bg-surface-2 p-3">
                <p className="text-[12.5px] font-bold">{s.name}</p>
                <p className="text-[11px] text-text-secondary">{s.department || '—'} · {s.duration_minutes || 30} دقيقة</p>
                <div className="mt-1.5 flex items-center gap-1">
                  {s.price != null && s.price_type !== 'unannounced'
                    ? <Badge tone="info">{s.price_type === 'starts_from' ? 'يبدأ من ' : ''}{s.price} ريال</Badge>
                    : <Badge tone="warning">سعر غير معلن</Badge>}
                  <button className="ms-auto text-danger" onClick={() => crud.mutate({ method: 'DELETE', resource: 'services', id: s.id })}><Trash2 className="h-3.5 w-3.5" /></button>
                </div>
              </div>
            ))}
          </div>
          {!(S.services || []).length && <EmptyState icon={<Coins className="h-7 w-7" />} title="لا خدمات مُدخلة" description="أدخل خدماتك وأسعارها الفعلية ليجيب بها الوكيل." />}
        </Card>
      )}

      {/* ═══ الفروع ═══ */}
      {tab === 'branches' && (
        <Card className="mt-4">
          <CardHeader title="الفروع وساعات العمل" subtitle="ساعات العمل هنا هي مصدر حساب الأوقات المتاحة فعلياً"
            action={<Button size="sm" onClick={() => setModal('branch')} icon={<Plus className="h-3.5 w-3.5" />}>إضافة فرع</Button>} />
          <div className="grid gap-2 p-3 md:grid-cols-2">
            {(S.branches || []).map((b: any) => (
              <div key={b.id} className="rounded-xl border border-border bg-surface-2 p-3">
                <div className="flex items-center gap-1.5"><p className="text-[12.5px] font-bold">{b.name}</p><Badge tone={b.is_active === false ? 'neutral' : 'success'}>{b.is_active === false ? 'غير نشط' : 'نشط'}</Badge>
                  <button className="ms-auto text-danger" onClick={() => crud.mutate({ method: 'DELETE', resource: 'branches', id: b.id })}><Trash2 className="h-3.5 w-3.5" /></button></div>
                <p className="mt-1 text-[11px] text-text-secondary">{b.city || ''}{b.address ? ' — ' + b.address : ''}</p>
                <p className="mt-1 text-[10.5px] text-text-muted">{Object.entries(b.working_hours || {}).filter(([, v]: any) => v?.from).map(([d, v]: any) => `${dayAr[d] || d} ${v.from}–${v.to}`).join('، ') || 'بلا ساعات مضبوطة'}</p>
              </div>
            ))}
          </div>
          {!(S.branches || []).length && <EmptyState icon={<MapPin className="h-7 w-7" />} title="لا فروع مُدخلة" description="بدون فروع وساعات عمل لا يعرض الوكيل أوقاتاً — بل يحوّل للموظف بصدق." />}
        </Card>
      )}

      {/* ═══ التأمين ═══ */}
      {tab === 'insurance' && (
        <Card className="mt-4">
          <CardHeader title="شركات التأمين وشروطها" subtitle="الوكيل لا يؤكد التغطية إلا من هنا — وإلا يحيل للموظف"
            action={<Button size="sm" onClick={() => setModal('insurer')} icon={<Plus className="h-3.5 w-3.5" />}>إضافة</Button>} />
          <div className="grid gap-2 p-3 md:grid-cols-2">
            {(S.insurers || []).map((i: any) => (
              <div key={i.id} className="rounded-xl border border-border bg-surface-2 p-3">
                <div className="flex items-center gap-1.5"><p className="text-[12.5px] font-bold">{i.name}</p>
                  <Badge tone={i.approval_required ? 'warning' : 'info'}>{i.approval_required ? 'تتطلب موافقة مسبقة' : 'مشمولة'}</Badge>
                  <button className="ms-auto text-danger" onClick={() => crud.mutate({ method: 'DELETE', resource: 'insurers', id: i.id })}><Trash2 className="h-3.5 w-3.5" /></button></div>
                {i.conditions && <p className="mt-1 text-[11px] text-text-secondary">{i.conditions}</p>}
              </div>
            ))}
          </div>
          {!(S.insurers || []).length && <EmptyState icon={<ShieldCheck className="h-7 w-7" />} title="لا شركات تأمين مُدخلة" description="عند سؤال التأمين سيحوّل الوكيل للموظف بدل تخمين التغطية." />}
        </Card>
      )}

      {/* ═══ المحادثات ═══ */}
      {tab === 'conversations' && (
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader title="آخر المكالمات" subtitle="سجل فعلي من جدول calls" />
            <div className="max-h-72 overflow-y-auto p-3 text-[12px]">
              {(S.conversations?.calls || []).map((c: any) => (
                <div key={c.id} className="flex items-center justify-between border-b border-border/60 py-2">
                  <span>{new Date(c.started_at).toLocaleString('ar-SA')}</span>
                  <Badge tone={c.status === 'completed' ? 'success' : c.status === 'failed' ? 'danger' : 'info'}>{c.status}</Badge>
                </div>
              ))}
              {!(S.conversations?.calls || []).length && <p className="py-4 text-center text-[11px] text-text-muted">لا مكالمات بعد</p>}
            </div>
          </Card>
          <Card>
            <CardHeader title="آخر رسائل واتساب" subtitle="بانتظار ربط القناة — لا يُدّعى إرسال رسائل" />
            <div className="max-h-72 overflow-y-auto p-3 text-[12px]">
              {(S.conversations?.whatsapp || []).map((m: any) => (
                <div key={m.id} className="flex items-center justify-between border-b border-border/60 py-2">
                  <span className="line-clamp-1">{m.body || '—'}</span>
                  <Badge tone={m.direction === 'inbound' ? 'info' : 'neutral'}>{m.direction === 'inbound' ? 'واردة' : 'صادرة'}</Badge>
                </div>
              ))}
              {!(S.conversations?.whatsapp || []).length && <p className="py-4 text-center text-[11px] text-text-muted">لا رسائل — القناة غير مربوطة</p>}
            </div>
          </Card>
        </div>
      )}

      {/* ═══ الشكاوى والتحويلات ═══ */}
      {tab === 'complaints' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader title="الشكاوى" subtitle="extension_operations — بحالة صادقة" />
            <div className="max-h-72 overflow-y-auto p-3 text-[12px]">
              {(S.complaints || []).map((c: any) => (
                <div key={c.ref} className="border-b border-border/60 py-2">
                  <div className="flex items-center gap-1.5"><Badge tone={c.status === 'completed' ? 'success' : 'warning'}>{c.status === 'completed' ? 'مغلقة' : 'قيد المعالجة'}</Badge><span className="text-[10.5px]" dir="ltr">{c.ref}</span></div>
                  <p className="mt-1 text-[11px] text-text-secondary">{c.subject}</p>
                </div>
              ))}
              {!(S.complaints || []).length && <p className="py-4 text-center text-[11px] text-text-muted">لا شكاوى مسجلة</p>}
            </div>
          </Card>
          <Card>
            <CardHeader title="طلبات التحويل للموظفين" subtitle="لا يُدّعى استلام الموظف قبل قبوله" />
            <div className="max-h-72 overflow-y-auto p-3 text-[12px]">
              {(S.handoffs || []).map((h: any) => (
                <div key={h.ref} className="border-b border-border/60 py-2">
                  <div className="flex items-center gap-1.5">
                    <Badge tone={h.status === 'accepted' ? 'success' : 'warning'}>{h.status === 'accepted' ? 'استلمها الموظف' : 'بانتظار موظف'}</Badge>
                    <Badge tone={h.priority === 'high' ? 'danger' : 'neutral'}>{h.priority === 'high' ? 'أولوية عالية' : 'عادية'}</Badge>
                    <span className="ms-auto text-[10px]" dir="ltr">{h.ref}</span>
                  </div>
                  <p className="mt-1 text-[11px] text-text-secondary">{h.subject}</p>
                </div>
              ))}
              {!(S.handoffs || []).length && <p className="py-4 text-center text-[11px] text-text-muted">لا طلبات تحويل</p>}
            </div>
          </Card>
        </div>
      )}

      {/* ═══ التحليلات ═══ */}
      {tab === 'analytics' && (
        <Card>
          <CardHeader title="مؤشرات الأداء" subtitle={`نافذة ${AN?.window_days || 30} يوماً — من سجلات فعلية فقط`} />
          <div className="grid grid-cols-2 gap-3 p-3 md:grid-cols-4">
            <KpiCard title="طلبات الحجز" value={AN?.booking_requests ?? 0} sub={AN?.definitions?.booking_requests} icon={<CalendarCheck className="h-4 w-4" />} />
            <KpiCard title="نسبة التأكيد" value={(AN?.confirmed_rate ?? 0) + '%'} sub={AN?.definitions?.confirmed_rate} icon={<Activity className="h-4 w-4" />} />
            <KpiCard title="الإلغاءات" value={AN?.cancellations ?? 0} sub={AN?.definitions?.cancellations} icon={<Wrench className="h-4 w-4" />} />
            <KpiCard title="التحويلات البشرية" value={AN?.human_handoffs ?? 0} sub={AN?.definitions?.human_handoffs} icon={<Users className="h-4 w-4" />} />
            <KpiCard title="أحداث الفشل" value={AN?.failure_events ?? 0} sub={AN?.definitions?.failure_events} icon={<ShieldCheck className="h-4 w-4" />} />
            <KpiCard title="المكالمات" value={AN?.calls_in_window ?? 0} sub={AN?.definitions?.calls_in_window} icon={<PhoneCall className="h-4 w-4" />} />
            <KpiCard title="نسبة الرد" value={(AN?.answer_rate ?? 0) + '%'} sub="مكالمات بنتيجة ≠ failed ÷ الكل" icon={<PhoneCall className="h-4 w-4" />} />
            <KpiCard title="الشكاوى" value={AN?.complaints ?? 0} sub="شكاوى أُنشئت في النافذة" icon={<Wrench className="h-4 w-4" />} />
          </div>
        </Card>
      )}

      {/* ═══ الإعدادات ═══ */}
      {tab === 'settings' && (
        <Card>
          <CardHeader title="إعدادات المنشأة والوكيل" subtitle="الملف التعريفي والصلاحيات — كلها مرتبطة بعمليات حقيقية" />
          <div className="space-y-2 p-3 text-[12px]">
            <div className="grid gap-2 md:grid-cols-2">
              <Field label="اسم العيادة"><Input defaultValue={clinic.name} /></Field>
              <Field label="الجوال"><Input defaultValue={clinic.phone || ''} dir="ltr" /></Field>
              <Field label="العنوان"><Input defaultValue={clinic.address || ''} /></Field>
              <Field label="رابط الخريطة"><Input defaultValue={clinic.maps_url || ''} dir="ltr" /></Field>
            </div>
            <div className="mt-2 rounded-xl border border-border bg-surface-2 p-3">
              <p className="mb-2 font-bold">صلاحيات الوكيل (من المعالج — خطوة 6)</p>
              <div className="grid gap-1.5 md:grid-cols-2">
                {Object.entries(clinic.permissions || {}).map(([k, v]: any) => (
                  <div key={k} className="flex items-center justify-between rounded-lg bg-surface px-2 py-1.5">
                    <span className="text-[11px]">{k}</span><Badge tone={v ? 'success' : 'neutral'}>{v ? 'مفعّل' : 'موقوف'}</Badge>
                  </div>
                ))}
                {!Object.keys(clinic.permissions || {}).length && <p className="text-[11px] text-text-muted">لم تُضبط بعد — أكمل خطوة 6 من المعالج</p>}
              </div>
            </div>
            <p className="text-[10.5px] text-text-muted">تعديل الصلاحيات يتم من المعالج (خطوة 6) لارتباطها بعمليات سجل العمليات الفعلية. لفتح المعالج: مسار /app/clinic/setup.</p>
          </div>
        </Card>
      )}
        </div>
      </div>

      {modal && (
        <QuickAddModal
          kind={modal}
          doctors={S.doctors || []}
          branches={S.branches || []}
          onClose={() => setModal(null)}
          saving={crud.isPending}
          onSave={(resource: string, body: any) => { crud.mutate({ method: 'POST', resource, body }); setModal(null); }}
        />
      )}
    </div>
  );
}

function QuickAddModal({ kind, doctors, branches, onClose, onSave, saving }: any) {
  const [form, setForm] = useState<any>({});
  const titles: Record<string, string> = { appointment: 'موعد يدوي', patient: 'سجل مريض', doctor: 'طبيب', service: 'خدمة', branch: 'فرع', insurer: 'شركة تأمين' };
  const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const dayAr2: Record<string, string> = { sun: 'أحد', mon: 'اثنين', tue: 'ثلاثاء', wed: 'أربعاء', thu: 'خميس', fri: 'جمعة', sat: 'سبت' };
  return (
    <Modal open title={titles[kind] || kind} onClose={onClose}>
      <div className="grid gap-3 md:grid-cols-2">
        {kind === 'appointment' && (<>
          <Field label="اسم المريض *"><Input value={form.patient_name || ''} onChange={(e: any) => setForm({ ...form, patient_name: e.target.value })} /></Field>
          <Field label="جوال المريض *"><Input value={form.patient_phone || ''} onChange={(e: any) => setForm({ ...form, patient_phone: e.target.value })} dir="ltr" /></Field>
          <Field label="التاريخ"><Input type="date" value={form.date || ''} onChange={(e: any) => setForm({ ...form, date: e.target.value })} dir="ltr" /></Field>
          <Field label="الوقت"><Input type="time" value={form.time || ''} onChange={(e: any) => setForm({ ...form, time: e.target.value })} dir="ltr" /></Field>
          <Field label="الطبيب"><Select value={form.doctor_id || ''} onChange={(e: any) => setForm({ ...form, doctor_id: e.target.value || null })}><option value="">—</option>{doctors.map((d: any) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
          <Field label="الفرع"><Select value={form.branch_id || ''} onChange={(e: any) => setForm({ ...form, branch_id: e.target.value || null })}><option value="">—</option>{branches.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        </>)}
        {kind === 'patient' && (<>
          <Field label="الاسم *"><Input value={form.full_name || ''} onChange={(e: any) => setForm({ ...form, full_name: e.target.value })} /></Field>
          <Field label="الجوال *"><Input value={form.phone || ''} onChange={(e: any) => setForm({ ...form, phone: e.target.value })} dir="ltr" /></Field>
          <Field label="المعرف الداخلي"><Input value={form.internal_id || ''} onChange={(e: any) => setForm({ ...form, internal_id: e.target.value })} /></Field>
        </>)}
        {kind === 'doctor' && (<>
          <Field label="الاسم *"><Input value={form.name || ''} onChange={(e: any) => setForm({ ...form, name: e.target.value })} placeholder="د. أحمد" /></Field>
          <Field label="التخصص"><Input value={form.specialty || ''} onChange={(e: any) => setForm({ ...form, specialty: e.target.value })} /></Field>
          <Field label="اللقب"><Input value={form.title || ''} onChange={(e: any) => setForm({ ...form, title: e.target.value })} placeholder="استشاري" /></Field>
          <Field label="الفرع"><Select value={form.branch_id || ''} onChange={(e: any) => setForm({ ...form, branch_id: e.target.value || null })}><option value="">—</option>{branches.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        </>)}
        {kind === 'service' && (<>
          <Field label="الخدمة *"><Input value={form.name || ''} onChange={(e: any) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="القسم"><Input value={form.department || ''} onChange={(e: any) => setForm({ ...form, department: e.target.value })} /></Field>
          <Field label="المدة (د)"><Input type="number" value={form.duration_minutes ?? 30} onChange={(e: any) => setForm({ ...form, duration_minutes: Number(e.target.value) })} dir="ltr" /></Field>
          <Field label="السعر"><Input type="number" value={form.price ?? ''} onChange={(e: any) => setForm({ ...form, price: e.target.value === '' ? null : Number(e.target.value) })} dir="ltr" /></Field>
          <Field label="نوع السعر"><Select value={form.price_type || 'fixed'} onChange={(e: any) => setForm({ ...form, price_type: e.target.value })}><option value="fixed">ثابت</option><option value="starts_from">يبدأ من</option><option value="unannounced">غير معلن</option></Select></Field>
        </>)}
        {kind === 'branch' && (<>
          <Field label="اسم الفرع *"><Input value={form.name || ''} onChange={(e: any) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="المدينة"><Input value={form.city || ''} onChange={(e: any) => setForm({ ...form, city: e.target.value })} /></Field>
          <Field label="العنوان" ><Input value={form.address || ''} onChange={(e: any) => setForm({ ...form, address: e.target.value })} /></Field>
          <div >
            <p className="mb-1 text-[11px] font-semibold">ساعات العمل</p>
            <div className="grid grid-cols-4 gap-1 md:grid-cols-7">
              {days.map((d) => (
                <div key={d} className="rounded-lg border border-border p-1.5">
                  <p className="mb-1 text-center text-[10px] font-bold">{dayAr2[d]}</p>
                  <input type="time" value={form.working_hours?.[d]?.from || ''} onChange={(e: any) => setForm({ ...form, working_hours: { ...(form.working_hours || {}), [d]: { ...(form.working_hours?.[d] || { to: '21:00' }), from: e.target.value } } })} className="w-full rounded border border-border bg-surface px-1 text-[10px]" dir="ltr" />
                  <input type="time" value={form.working_hours?.[d]?.to || ''} onChange={(e: any) => setForm({ ...form, working_hours: { ...(form.working_hours || {}), [d]: { ...(form.working_hours?.[d] || { from: '09:00' }), to: e.target.value } } })} className="mt-1 w-full rounded border border-border bg-surface px-1 text-[10px]" dir="ltr" />
                </div>
              ))}
            </div>
          </div>
        </>)}
        {kind === 'insurer' && (<>
          <Field label="الشركة *"><Input value={form.name || ''} onChange={(e: any) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="شروط التغطية"><Input value={form.conditions || ''} onChange={(e: any) => setForm({ ...form, conditions: e.target.value })} /></Field>
        </>)}
      </div>
      <div className="mt-4 flex gap-2">
        <Button size="sm" disabled={saving} onClick={() => {
          if (kind === 'appointment') {
            const starts = form.date && form.time ? new Date(new Date(form.date + 'T00:00:00Z').getTime() - 3 * 3600_000 + (Number(form.time.slice(0, 2)) * 60 + Number(form.time.slice(3))) * 60_000).toISOString() : null;
            onSave('appointments', { patient_name: form.patient_name, patient_phone: form.patient_phone, starts_at: starts, status: 'confirmed', channel: 'staff', doctor_id: form.doctor_id, branch_id: form.branch_id });
          } else onSave(kind === 'patient' ? 'patients' : kind === 'doctor' ? 'doctors' : kind === 'service' ? 'services' : kind === 'branch' ? 'branches' : 'insurers', form);
        }}>{saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'حفظ'}</Button>
        <Button size="sm" variant="outline" onClick={onClose}>إلغاء</Button>
      </div>
    </Modal>
  );
}
