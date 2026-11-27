import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import {
  Activity, AlertTriangle, BarChart3, Bot, CheckCircle2, ClipboardList, Link2, Loader2,
  LayoutDashboard, Package, RefreshCw, Search, Settings as SettingsIcon, ShieldCheck, Truck,
  UserRound, Users, Wand2, X,
} from 'lucide-react';
import { api } from '../../lib/api';
import { useOrg } from '../../contexts/OrgContext';
import { Badge, Button, Card, CardHeader, EmptyState, Field, Input, Select, Skeleton } from '../../components/ui';
import { ErrorState, KpiCard, PageHeader } from '../../components/bits';

const TABS = [
  { id: 'overview', ar: 'الرئيسية', icon: LayoutDashboard },
  { id: 'shipments', ar: 'الشحنات', icon: Truck },
  { id: 'customers', ar: 'العملاء', icon: Users },
  { id: 'drivers', ar: 'التوصيل والسائقون', icon: ClipboardList },
  { id: 'agent', ar: 'الوكيل الذكي', icon: Bot },
  { id: 'automation', ar: 'الأتمتة', icon: Wand2 },
  { id: 'logs', ar: 'سجل العمليات', icon: Activity },
  { id: 'reports', ar: 'التقارير', icon: BarChart3 },
  { id: 'settings', ar: 'إعدادات مساحة العمل', icon: SettingsIcon },
];

const STATUS_TONES: Record<string, { ar: string; tone: string }> = {
  new: { ar: 'جديد', tone: 'info' }, pending: { ar: 'بانتظار الاستلام', tone: 'warning' },
  picked_up: { ar: 'تم الاستلام', tone: 'info' }, in_transit: { ar: 'قيد التوصيل', tone: 'info' },
  out_for_delivery: { ar: 'خرجت للتوصيل', tone: 'info' }, delivered: { ar: 'تم التسليم', tone: 'success' },
  failed: { ar: 'تعذّر التسليم', tone: 'danger' }, delayed: { ar: 'متأخرة', tone: 'danger' },
  returned: { ar: 'مُرجعة', tone: 'neutral' }, canceled: { ar: 'ملغاة', tone: 'neutral' },
  cancelled: { ar: 'ملغاة', tone: 'neutral' }, on_hold: { ar: 'موقوفة', tone: 'warning' },
};
const statusOf = (raw: string) => {
  const k = String(raw || '').toLowerCase().replace(/[\s-]/g, '_');
  return STATUS_TONES[k] || { ar: raw || 'غير محددة', tone: 'neutral' };
};

const POLICY_OPS = [
  { key: 'shipment_search', ar: 'الاستعلام عن الشحنات' },
  { key: 'shipment_create', ar: 'إنشاء شحنة جديدة' },
  { key: 'shipment_update', ar: 'تعديل بيانات شحنة' },
  { key: 'shipment_cancel', ar: 'إلغاء شحنة' },
  { key: 'shipment_reschedule', ar: 'تغيير موعد التوصيل' },
  { key: 'shipment_note', ar: 'تسجيل ملاحظة' },
];
const POLICY_LEVELS = [
  { value: 'auto', ar: 'تنفيذ تلقائي' },
  { value: 'approval', ar: 'يتطلب موافقة موظف' },
  { value: 'forbidden', ar: 'ممنوع' },
];

export default function LogisticsWorkspace() {
  const { activeOrg } = useOrg();
  const orgId = activeOrg?.id;
  const qc = useQueryClient();
  const [tab, setTab] = useState('overview');
  const [q, setQ] = useState('');
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [sourceModal, setSourceModal] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: ['logistics-ws', orgId],
    queryFn: () => api<any>(`/api/logistics?view=workspace&organization_id=${orgId}`),
    enabled: !!orgId,
  });

  const { data: sources } = useQuery({
    queryKey: ['logistics-sources', orgId],
    queryFn: () => api<any>(`/api/logistics?view=sources&organization_id=${orgId}`),
    enabled: !!orgId && tab === 'settings',
  });

  const refresh = () => qc.invalidateQueries({ queryKey: ['logistics-ws', orgId] });

  const discover = useMutation({
    mutationFn: (body: any) => api<any>(`/api/logistics?view=discover&organization_id=${orgId}`, { method: 'POST', body }),
    onSuccess: (r: any) => { setMapping(r.suggested_mapping || {}); },
  });
  const saveSource = useMutation({
    mutationFn: (body: any) => api<any>(`/api/logistics?view=source&organization_id=${orgId}`, { method: 'POST', body }),
    onSuccess: () => { refresh(); setSourceModal(false); },
  });
  const savePolicy = useMutation({
    mutationFn: (policies: any) => api<any>(`/api/logistics?view=policies&organization_id=${orgId}`, { method: 'POST', body: { policies } }),
    onSuccess: refresh,
  });

  if (isLoading) return <div className="p-6 space-y-3"><Skeleton className="h-20 w-full" /><Skeleton className="h-64 w-full" /></div>;
  if (error) return <div className="p-6"><ErrorState message={(error as any)?.message || 'تعذر التحميل'} onRetry={refresh} /></div>;

  const S = data || {};
  const connected = S.data_source?.status === 'connected';
  const shipments = (S.shipments || []).filter((s: any) => !q || JSON.stringify(s).toLowerCase().includes(q.toLowerCase()));

  if (!S.data_source?.configured) {
    return (
      <div className="p-6">
        <PageHeader title="مساحة اللوجستيات" description="قالب النقل والشحن — استعلام وتتبع وإنشاء وتعديل وإلغاء الشحنات عبر نظامك المرتبط" />
        <EmptyState
          icon={<Truck className="h-8 w-8" />}
          title="اربط مصدر بيانات الشحن أولاً"
          description="لا تعرض هذه المساحة أرقاماً تجريبية. اختر اتصالاً موجوداً من قسم «التكاملات» (نظام شحنك عبر API، Google Sheets، أو Webhooks) ليقرأ الوكيل وينفّذ على بياناتك الحقيقية."
          action={<Button onClick={() => { setTab('settings'); setSourceModal(true); }} icon={<Link2 className="h-4 w-4" />}>ربط مصدر البيانات</Button>}
        />
      </div>
    );
  }

  return (
    <div className="p-4 md:p-6">
      <PageHeader
        title={S.settings?.workspace_name || 'مساحة اللوجستيات'}
        description={`قالب النقل والشحن · المصدر: ${S.connection?.name || 'مرتبط'} · ${S.data_source?.stale_notice || ''}`}
      />

      <div className="mt-4 flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-surface p-3 text-[11.5px]">
        <Badge tone={connected ? 'success' : 'danger'}>{connected ? 'متصل' : 'غير متصل'}</Badge>
        {S.data_source?.last_read_at && <span className="text-text-secondary">آخر قراءة ناجحة: {new Date(S.data_source.last_read_at).toLocaleString('ar-SA')}</span>}
        {S.data_source?.last_error && <span className="text-danger">آخر خطأ: {String(S.data_source.last_error).slice(0, 80)}</span>}
        <span className="ms-auto text-text-muted">لا تُعرض بيانات الكاش على أنها لحظية</span>
      </div>

      <div className="mt-4 flex flex-col gap-3 lg:flex-row">
        <nav className="flex shrink-0 gap-1.5 overflow-x-auto rounded-2xl border border-border bg-surface p-2 lg:w-48 lg:flex-col lg:overflow-visible">
          {TABS.map((t) => (
            <button key={t.id} onClick={() => setTab(t.id)}
              className={`flex w-full items-center gap-2 whitespace-nowrap rounded-xl px-3 py-2 text-start text-[11.5px] font-semibold transition ${tab === t.id ? 'bg-primary text-primary-foreground' : 'text-text-secondary hover:bg-surface-2'}`}>
              <t.icon className="h-3.5 w-3.5 shrink-0" />{t.ar}
            </button>
          ))}
        </nav>
        <div className="min-w-0 flex-1">

          {tab === 'overview' && (
            <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="space-y-4">
              <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                <KpiCard title="إجمالي الشحنات" value={String(S.kpis?.total ?? 0)} sub="من مصدر البيانات المرتبط" icon={<Truck className="h-4 w-4" />} />
                <KpiCard title="قيد التوصيل" value={String(S.kpis?.moving ?? 0)} sub="استُلمت أو خرجت للتوصيل" icon={<Package className="h-4 w-4" />} />
                <KpiCard title="متأخرة" value={String(S.kpis?.delayed ?? 0)} sub="حالة متأخرة في المصدر" icon={<AlertTriangle className="h-4 w-4" />} />
                <KpiCard title="تحتاج تدخلاً" value={String(S.kpis?.attention ?? 0)} sub="تعذّر/موقوفة" icon={<ShieldCheck className="h-4 w-4" />} />
                <KpiCard title="بانتظار موافقة" value={String((S.approvals || []).length)} sub="عمليات الوكيل بانتظار قرار موظف" icon={<Users className="h-4 w-4" />} />
              </div>
              <div className="grid gap-4 lg:grid-cols-2">
                <Card>
                  <CardHeader title="أحدث الشحنات" subtitle="من آخر مزامنة/قراءة للمصدر" />
                  <div className="max-h-64 overflow-y-auto p-3 text-[12px]">
                    {shipments.slice(0, 8).map((s: any) => (
                      <div key={s.external_id} className="flex items-center justify-between border-b border-border/60 py-2">
                        <div><p className="font-semibold">{s.reference || s.external_id}</p><p className="text-[10.5px] text-text-muted">{s.customer_name || '—'} · {s.destination || '—'}</p></div>
                        <Badge tone={statusOf(s.status).tone}>{statusOf(s.status).ar}</Badge>
                      </div>
                    ))}
                    {!shipments.length && <p className="py-4 text-center text-[11px] text-text-muted">لا شحنات في المصدر — شغّل المزامنة من التكاملات</p>}
                  </div>
                </Card>
                <Card>
                  <CardHeader title="نشاط الوكيل والأخطاء" subtitle="من سجل تنفيذ ZION" />
                  <div className="max-h-64 overflow-y-auto p-3 text-[12px]">
                    {(S.logs || []).slice(0, 8).map((l: any, i: number) => (
                      <div key={i} className="flex items-center gap-2 border-b border-border/60 py-1.5">
                        <Badge tone={l.result === 'success' ? 'success' : l.result === 'awaiting_approval' ? 'warning' : 'danger'}>{l.result}</Badge>
                        <span className="text-text-secondary">{l.action}</span>
                        <span className="ms-auto text-[10px] text-text-muted">{new Date(l.created_at).toLocaleString('ar-SA')}</span>
                      </div>
                    ))}
                    {!(S.logs || []).length && <p className="py-4 text-center text-[11px] text-text-muted">لا عمليات وكيل بعد</p>}
                  </div>
                </Card>
              </div>
              {(S.approvals || []).length > 0 && (
                <Card>
                  <CardHeader title="عمليات تنتظر موافقتك" subtitle="الوكيل رفعها ولم ينفذها بعد" />
                  <div className="p-3 text-[12px]">
                    {(S.approvals || []).map((a: any) => (
                      <div key={a.id} className="flex items-center gap-2 border-b border-border/60 py-2">
                        <Badge tone="warning">بانتظار موافقة</Badge>
                        <span className="font-semibold">{a.subject || a.ref}</span>
                        <span className="ms-auto text-[10px] text-text-muted">{new Date(a.created_at).toLocaleString('ar-SA')}</span>
                      </div>
                    ))}
                  </div>
                </Card>
              )}
            </motion.div>
          )}

          {tab === 'shipments' && (
            <Card>
              <CardHeader title="الشحنات" subtitle="بحث وتصفية من بيانات المصدر — لا سجلات وهمية"
                action={<div className="flex items-center gap-2"><Input value={q} onChange={(e: any) => setQ(e.target.value)} placeholder="رقم الشحنة / العميل / الجوال" className="w-44" /><Button size="sm" variant="outline" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={refresh}>تحديث</Button></div>} />
              <div className="overflow-x-auto p-3">
                <table className="w-full text-[12px]">
                  <thead><tr className="border-b border-border text-[10.5px] text-text-muted"><th className="p-2 text-start">الشحنة</th><th className="p-2 text-start">المستلم</th><th className="p-2 text-start">الوجهة</th><th className="p-2 text-start">الحالة</th><th className="p-2 text-start">التسليم المتوقع</th></tr></thead>
                  <tbody>
                    {shipments.map((s: any) => (
                      <tr key={s.external_id} className="border-b border-border/50">
                        <td className="p-2 font-semibold">{s.reference || s.external_id}</td>
                        <td className="p-2">{s.customer_name || '—'}<span className="block text-[10px] text-text-muted" dir="ltr">{s.customer_phone || ''}</span></td>
                        <td className="p-2">{s.destination || s.origin || '—'}</td>
                        <td className="p-2"><Badge tone={statusOf(s.status).tone}>{statusOf(s.status).ar}</Badge></td>
                        <td className="p-2" dir="auto">{s.expected_delivery || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!shipments.length && <EmptyState icon={<Truck className="h-7 w-7" />} title="لا شحنات مطابقة" description="جرّب بحثاً آخر أو شغّل المزامنة من قسم التكاملات." />}
              </div>
            </Card>
          )}

          {tab === 'customers' && (
            <Card>
              <CardHeader title="العملاء" subtitle="من بيانات المصدر المرتبط" />
              <div className="grid gap-2 p-3 md:grid-cols-3">
                {(S.customers || []).map((c: any) => (
                  <div key={c.external_id} className="rounded-xl border border-border bg-surface-2 p-3">
                    <p className="text-[12.5px] font-bold">{c.name || c.customer_name || '—'}</p>
                    <p className="text-[11px] text-text-secondary" dir="ltr">{c.phone || c.customer_phone || '—'}</p>
                  </div>
                ))}
                {!(S.customers || []).length && <EmptyState icon={<UserRound className="h-7 w-7" />} title="لا سجلات عملاء في المصدر" description="تظهر تلقائياً عند مزامنة بيانات نظامك." />}
              </div>
            </Card>
          )}
          {tab === 'drivers' && (
            <Card>
              <CardHeader title="التوصيل والسائقون" subtitle="تظهر فقط إن كانت بيانات السائقين متاحة في مصدرك" />
              <div className="grid gap-2 p-3 md:grid-cols-3">
                {(S.drivers || []).map((d: any) => (
                  <div key={d.external_id} className="rounded-xl border border-border bg-surface-2 p-3">
                    <p className="text-[12.5px] font-bold">{d.name || '—'}</p>
                    <p className="text-[11px] text-text-secondary" dir="ltr">{d.phone || '—'}</p>
                    {d.plate_number && <Badge tone="neutral">{d.plate_number}</Badge>}
                  </div>
                ))}
                {!(S.drivers || []).length && <EmptyState icon={<ClipboardList className="h-7 w-7" />} title="لا بيانات سائقين" description="إن كان نظامك يتضمن السائقين ستظهر هنا بعد المزامنة — وإلا فالقسم لا يعرض بيانات مفتعلة." />}
              </div>
            </Card>
          )}

          {tab === 'agent' && (
            <Card>
              <CardHeader title="مهارات وكيل اللوجستيات" subtitle="كل مهارة مربوطة بعملية فعلية في سجل العمليات المركزي" />
              <div className="grid gap-2 p-3 md:grid-cols-2">
                {[
                  ['الاستعلام عن الشحنات', 'shipment.search'], ['تتبع الشحنة وشرح حالتها', 'shipment.get_details'],
                  ['إنشاء شحنة جديدة', 'shipment.create'], ['تعديل بيانات شحنة', 'shipment.update'],
                  ['إلغاء شحنة', 'shipment.cancel'], ['طلب تغيير موعد التوصيل', 'shipment.reschedule'],
                  ['تسجيل ملاحظة على شحنة', 'shipment.note'], ['التحويل لموظف', 'handoff.create'],
                ].map(([label, op]) => {
                  const policy = (S.policies || {})[op.replace('.', '_')] || (S.policies || {})[op] || 'approval';
                  const policyAr = POLICY_LEVELS.find((p) => p.value === policy)?.ar || policy;
                  return (
                    <div key={op} className="flex items-center justify-between rounded-xl border border-border bg-surface-2 px-3 py-2">
                      <div><p className="text-[12px] font-semibold">{label}</p><p className="text-[10px] text-text-muted" dir="ltr">{op}</p></div>
                      <Badge tone={policy === 'auto' ? 'success' : policy === 'approval' ? 'warning' : 'danger'}>{policyAr}</Badge>
                    </div>
                  );
                })}
              </div>
              <p className="px-3 pb-3 text-[10.5px] text-text-muted">القنوات: المكالمات الصوتية · WhatsApp · ودجت الموقع — حسب إعدادات الوكيل الحالية. تُضبط المهارات والسياسات من «إعدادات مساحة العمل».</p>
            </Card>
          )}

          {tab === 'automation' && (
            <Card>
              <CardHeader title="الأتمتة اللوجستية" subtitle="تعمل عبر محرك العمليات والأتمتة المركزي — لا محرك موازٍ" />
              <div className="space-y-2 p-3 text-[12px]">
                {['إشعار العميل عند تحديث حالة الشحنة', 'إشعار عند خروج الشحنة للتوصيل', 'إشعار عند التأخير', 'تنبيه الموظف عند فشل التسليم', 'متابعة شحنات لم تتحدث منذ مدة', 'طلب موافقة على إلغاء/تعديل', 'إرسال رابط التتبع', 'ملخص يومي للشحنات المتعثرة'].map((a) => (
                  <div key={a} className="flex items-center justify-between rounded-xl bg-surface-2 px-3 py-2">
                    <span>{a}</span>
                    <Badge tone="info">قوالب محرك الأتمتة المركزي</Badge>
                  </div>
                ))}
                <p className="pt-1 text-[10.5px] text-text-muted">تُنشأ قوالب الأتمتة من محرك العمليات القائم (شروط + تنفيذ + سجل) — دون إنشاء Automation Engine ثانٍ. تفعيلها يتبع اشتراكك وصلاحيات مساحة العمل.</p>
              </div>
            </Card>
          )}

          {tab === 'logs' && (
            <Card>
              <CardHeader title="سجل النشاط والتنفيذ" subtitle="العملية · الشحنة · القناة · النتيجة — بلا أسرار أو بيانات حساسة" />
              <div className="max-h-96 overflow-y-auto p-3 text-[12px]">
                {(S.logs || []).map((l: any, i: number) => (
                  <div key={i} className="flex flex-wrap items-center gap-2 border-b border-border/60 py-2">
                    <Badge tone={l.result === 'success' ? 'success' : l.result === 'awaiting_approval' ? 'warning' : l.result === 'denied' ? 'neutral' : 'danger'}>{l.result}</Badge>
                    <span className="font-semibold" dir="ltr">{l.action}</span>
                    {l.detail?.reference && <span className="text-text-secondary">شحنة {l.detail.reference}</span>}
                    <span className="ms-auto text-[10px] text-text-muted">{new Date(l.created_at).toLocaleString('ar-SA')}</span>
                  </div>
                ))}
                {!(S.logs || []).length && <EmptyState icon={<Activity className="h-7 w-7" />} title="لا عمليات بعد" description="ستظهر هنا كل عمليات الوكيل مع نتيجتها وسبب الفشل إن حدث." />}
              </div>
            </Card>
          )}

          {tab === 'reports' && (
            <Card>
              <CardHeader title="التقارير" subtitle="مؤشرات فعلية من بيانات المصدر" />
              <div className="grid grid-cols-2 gap-3 p-3 md:grid-cols-4">
                <KpiCard title="إجمالي الشحنات" value={String(S.kpis?.total ?? 0)} sub="جميع السجلات في المصدر" icon={<Truck className="h-4 w-4" />} />
                <KpiCard title="تم تسليمها" value={String(S.kpis?.delivered ?? 0)} sub="حالة مكتملة" icon={<CheckCircle2 className="h-4 w-4" />} />
                <KpiCard title="نسبة التسليم" value={(S.kpis?.total ? Math.round(((S.kpis?.delivered || 0) / S.kpis.total) * 100) : 0) + '%'} sub="مُسلّمة ÷ الإجمالي" icon={<BarChart3 className="h-4 w-4" />} />
                <KpiCard title="تحتاج تدخلاً" value={String(S.kpis?.attention ?? 0)} sub="تعذّر أو موقوفة" icon={<AlertTriangle className="h-4 w-4" />} />
              </div>
            </Card>
          )}

          {tab === 'settings' && (
            <div className="space-y-4">
              <Card>
                <CardHeader title="مصدر بيانات الشحن / Shipment Data Source" subtitle="واجهة ربط عبر التكاملات القائمة — لا محرك تكامل جديد"
                  action={<Button size="sm" onClick={() => setSourceModal(true)}>{S.settings?.connection_id ? 'تغيير/مراجعة الربط' : 'ربط المصدر'}</Button>} />
                <div className="space-y-2 p-3 text-[12px]">
                  <div className="flex flex-wrap items-center gap-2 rounded-xl bg-surface-2 px-3 py-2">
                    <Badge tone={connected ? 'success' : 'danger'}>{connected ? 'متصل' : 'غير متصل'}</Badge>
                    <span className="font-semibold">{S.connection?.name || 'لا اتصال مربوط'}</span>
                    <span className="text-text-secondary">المزود: {S.connection?.provider || '—'}</span>
                    {S.data_source?.last_read_at && <span className="ms-auto text-[10px] text-text-muted">آخر قراءة: {new Date(S.data_source.last_read_at).toLocaleString('ar-SA')}</span>}
                  </div>
                  <p className="text-[11px] text-text-muted">لا نطلب منك إعادة إدخال بيانات الاعتماد — تُدار من قسم «التكاملات» بتخزين آمن ولا تُعرض الأسرار بعد الحفظ. المزامنة تعمل بآلية التكامل الحالية وبياناتها قد تكون غير لحظية.</p>
                  {Object.keys(S.settings?.mapping || {}).length > 0 && (
                    <div className="rounded-xl border border-border p-2">
                      <p className="mb-1 text-[11px] font-bold">مطابقة الحقول المحفوظة</p>
                      <div className="grid gap-1 md:grid-cols-2">
                        {Object.entries(S.settings.mapping).map(([f, col]: any) => (
                          <div key={f} className="flex items-center justify-between rounded-lg bg-surface px-2 py-1 text-[11px]">
                            <span>{(S.fields || []).find((x: any) => x.key === f)?.ar || f}</span>
                            <span className="text-text-muted" dir="ltr">← {col}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </Card>
              <Card>
                <CardHeader title="سياسة التنفيذ المرنة" subtitle="لكل عملية: تنفيذ تلقائي / موافقة موظف / ممنوع — قابلة للضبط وليست مبرمجة في الوكيل" />
                <div className="space-y-1.5 p-3">
                  {POLICY_OPS.map((op) => {
                    const current = (S.policies || {})[op.key] || 'approval';
                    return (
                      <div key={op.key} className="flex items-center justify-between rounded-xl border border-border bg-surface-2 px-3 py-2">
                        <span className="text-[12px] font-semibold">{op.ar}</span>
                        <Select value={current} className="w-44" disabled={savePolicy.isPending}
                          onChange={(e: any) => savePolicy.mutate({ [op.key]: e.target.value })}>
                          {POLICY_LEVELS.map((p) => <option key={p.value} value={p.value}>{p.ar}</option>)}
                        </Select>
                      </div>
                    );
                  })}
                  <p className="pt-1 text-[10.5px] text-text-muted">بعد التسليم تُمنع عمليات التعديل والإلغاء افتراضياً ولو كانت السياسة تلقائية (حماية حالة الشحنة)، والتعديلات المالية تتطلب موافقة خاصة.</p>
                </div>
              </Card>
            </div>
          )}
        </div>
      </div>

      {sourceModal && (
        <SourceBindModal
          sources={sources}
          discover={discover}
          mapping={mapping}
          setMapping={setMapping}
          fields={S.fields || []}
          onClose={() => setSourceModal(false)}
          onSave={(connectionId: string, resourcePath: string) => saveSource.mutate({ connection_id: connectionId, resource_path: resourcePath, mapping, policies: S.policies || undefined })}
          saving={saveSource.isPending}
        />
      )}
    </div>
  );
}

function SourceBindModal({ sources, discover, mapping, setMapping, fields, onClose, onSave, saving }: any) {
  const [connId, setConnId] = useState('');
  const [resourcePath, setResourcePath] = useState('');
  const list = sources?.connections || [];
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-border bg-surface p-5" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center gap-2">
          <Link2 className="h-5 w-5 text-primary" />
          <h3 className="text-base font-bold">ربط مصدر بيانات الشحن</h3>
          <button onClick={onClose} className="ms-auto rounded-lg p-1 text-text-muted hover:bg-surface-2"><X className="h-4 w-4" /></button>
        </div>
        <Field label="اختر اتصالاً من التكاملات" hint="اتصالات شركتك القائمة — أنشئ جديداً من قسم التكاملات عند الحاجة">
          <Select value={connId} onChange={(e: any) => setConnId(e.target.value)}>
            <option value="">— اختر —</option>
            {list.map((c: any) => <option key={c.id} value={c.id} disabled={!c.ready}>{c.name} ({c.provider}) {c.ready ? '' : ' — غير جاهز'}</option>)}
          </Select>
        </Field>
        {!list.length && <p className="mt-1 rounded-lg bg-warning/10 px-3 py-2 text-[11.5px] text-text-secondary">لا اتصالات جاهزة بعد — جهّز اتصال Google Sheets أو API نظامك من قسم «التكاملات» ثم عُد هنا.</p>}
        <div className="mt-3">
        <Field label="الجدول/الورقة/Endpoint" hint="حسب نوع الاتصال — مثال: Sheet1 أو /shipments">
          <Input value={resourcePath} onChange={(e: any) => setResourcePath(e.target.value)} placeholder="Sheet1" dir="ltr" />
        </Field>
        </div>
        <div className="mt-3 flex gap-2">
          <Button size="sm" variant="outline" disabled={!connId || discover.isPending}
            onClick={() => discover.mutate({ connection_id: connId, resource_path: resourcePath || null })}
            icon={discover.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}>
            اكتشاف الحقول واختبار القراءة
          </Button>
        </div>
        {discover.data?.columns && (
          <div className="mt-3 rounded-xl border border-border p-3">
            <p className="mb-2 text-[11.5px] font-bold">مطابقة الحقول — اقتراح تلقائي (عربي/إنجليزي) قابل للتصحيح</p>
            <div className="grid max-h-64 gap-1.5 overflow-y-auto md:grid-cols-2">
              {fields.map((f: any) => (
                <div key={f.key} className="flex items-center gap-2">
                  <span className="w-28 shrink-0 truncate text-[11px] font-semibold" title={f.ar}>{f.ar}{f.required ? ' *' : ''}</span>
                  <Select value={mapping[f.key] || ''} onChange={(e: any) => setMapping({ ...mapping, [f.key]: e.target.value || null })} className="flex-1">
                    <option value="">— غير مطابق —</option>
                    {discover.data.columns.map((c: string) => <option key={c} value={c}>{c}</option>)}
                  </Select>
                </div>
              ))}
            </div>
            <p className="mt-2 text-[10.5px] text-text-muted">اقتراح المطابقة آلي ويراجعه المستخدم — الحقول غير المعروفة تبقى اختيارية ولا يُفترض وجودها في كل نظام.</p>
          </div>
        )}
        {discover.data?.rows_found != null && <p className="mt-2 text-[11px] text-text-secondary">تمت قراءة {discover.data.rows_found} سجلاً من المصدر بنجاح.</p>}
        {discover.isError && <p className="mt-2 rounded-lg bg-danger/10 px-3 py-2 text-[11.5px] text-danger">{(discover.error as any)?.message || 'تعذّرت القراءة'}</p>}
        <div className="mt-4 flex gap-2 border-t border-border pt-4">
          <Button size="sm" disabled={!connId || saving} onClick={() => onSave(connId, resourcePath)}>{saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : 'حفظ الربط والمطابقة'}</Button>
          <Button size="sm" variant="outline" onClick={onClose}>إلغاء</Button>
        </div>
      </motion.div>
    </div>
  );
}
