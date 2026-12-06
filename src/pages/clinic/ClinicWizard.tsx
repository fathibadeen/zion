import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import {
  ArrowLeft, ArrowRight, BadgeCheck, Building2, CalendarCheck, CheckCircle2, Clock,
  Coins, HeartPulse, Hospital, Loader2, MapPin, Save, ShieldCheck, Sparkles, Stethoscope,
  UserRound, Users,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../lib/api';
import { useOrg } from '../../contexts/OrgContext';
import { Badge, Button, Field, Input, Select, Skeleton, Switch } from '../../components/ui';
import { ErrorState, PageHeader } from '../../components/bits';

/* ═══ معالج إعداد العيادة (§6) — 7 خطوات، حفظ تلقائي، استكمال لاحق، رجوع، معاينة قبل التفعيل ═══ */

const STEPS = [
  { n: 1, ar: 'معلومات العيادة', icon: Hospital, hint: 'الحد الأدنى للبدء' },
  { n: 2, ar: 'الفروع وساعات العمل', icon: MapPin, hint: 'فرع واحد أو أكثر' },
  { n: 3, ar: 'الأطباء والتخصصات', icon: Stethoscope, hint: 'قابلة للتخطي مؤقتاً' },
  { n: 4, ar: 'الخدمات والأسعار', icon: Coins, hint: 'ثابت / يبدأ من / غير معلن' },
  { n: 5, ar: 'التأمين وسياسات المواعيد', icon: ShieldCheck, hint: 'لا تُفعّل عمليات بلا بيانات' },
  { n: 6, ar: 'صلاحيات الوكيل', icon: Users, hint: 'مرتبطة بعمليات حقيقية' },
  { n: 7, ar: 'المعاينة والتشغيل', icon: Sparkles, hint: 'تعليمات مبنية على بياناتك' },
];

const DEFAULT_PERMISSIONS = {
  answer_questions: true, show_services: true, show_prices: true,
  search_appointments: true, create_appointment: true, reschedule_appointment: true,
  cancel_appointment: true, accept_complaints: true, human_handoff: true,
};

const PERMISSION_LABELS: Record<string, string> = {
  answer_questions: 'الإجابة عن أسئلة العيادة', show_services: 'عرض الخدمات', show_prices: 'عرض الأسعار',
  search_appointments: 'بحث المواعيد', create_appointment: 'إنشاء موعد', reschedule_appointment: 'تعديل موعد',
  cancel_appointment: 'إلغاء موعد', accept_complaints: 'استقبال الشكاوى', human_handoff: 'التحويل لموظف',
  booking_needs_approval: 'الحجوزات تحتاج موافقة موظف (pending)',
};

const HOURS_PRESET = { sun: { from: '09:00', to: '21:00' }, mon: { from: '09:00', to: '21:00' }, tue: { from: '09:00', to: '21:00' }, wed: { from: '09:00', to: '21:00' }, thu: { from: '09:00', to: '21:00' }, fri: { from: '16:00', to: '21:00' }, sat: { from: '10:00', to: '20:00' } };

export default function ClinicWizard() {
  const navigate = useNavigate();
  const { activeOrg } = useOrg();
  const orgId = activeOrg?.id;
  const qc = useQueryClient();
  const [step, setStep] = useState(1);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['clinic-wizard', orgId],
    queryFn: () => api<any>(`/api/clinic?view=wizard&organization_id=${orgId}`),
    enabled: !!orgId,
  });

  const [profile, setProfile] = useState<any>(null);
  const [branches, setBranches] = useState<any[]>([]);
  const [doctors, setDoctors] = useState<any[]>([]);
  const [services, setServices] = useState<any[]>([]);
  const [insurers, setInsurers] = useState<any[]>([]);
  const [permissions, setPermissions] = useState<any>(DEFAULT_PERMISSIONS);
  const [loaded, setLoaded] = useState(false);

  if (data && !loaded) {
    setLoaded(true);
    setStep(data.clinic ? Math.min(Number(data.step) || 1, 7) : 1);
    if (data.clinic) {
      const c = data.clinic;
      setProfile({ name: c.name, display_name: c.display_name, facility_type: c.facility_type, primary_specialty: c.primary_specialty, description: c.description, phone: c.phone, whatsapp: c.whatsapp, email: c.email, website: c.website, city: c.city, address: c.address, maps_url: c.maps_url, license_id: c.license_id });
      if (c.permissions) setPermissions({ ...DEFAULT_PERMISSIONS, ...c.permissions });
      // نحتفظ بمعرّفات الصفوف: الحفظ يعمل upsert بالمُعرِّف فلا تُفقد روابط المواعيد
      setBranches((data.branches || []).map((b: any) => ({ id: b.id, name: b.name, city: b.city, address: b.address, maps_url: b.maps_url, phone: b.phone, working_hours: b.working_hours, breaks: b.breaks })));
      setDoctors((data.doctors || []).map((d: any) => ({ id: d.id, name: d.name, title: d.title, specialty: d.specialty, subspecialty: d.subspecialty, bio: d.bio, branch_id: d.branch_id, bookable: d.bookable })));
      setServices((data.services || []).map((s: any) => ({ id: s.id, department: s.department, name: s.name, description: s.description, duration_minutes: s.duration_minutes, price: s.price, price_type: s.price_type, booking_conditions: s.booking_conditions })));
      setInsurers((data.insurers || []).map((i: any) => ({ id: i.id, name: i.name, approval_required: i.approval_required, conditions: i.conditions, notes: i.notes })));
    }
  }

  const saveStep = useMutation({
    mutationFn: (payload: any) => api<any>('/api/clinic?view=wizard', { method: 'POST', body: { ...payload, organization_id: orgId, clinic_id: data?.clinic?.id } }),
    onSuccess: (r) => {
      setSavedAt(new Date().toLocaleTimeString('ar-SA'));
      setError(null);
      qc.invalidateQueries({ queryKey: ['clinic-wizard', orgId] });
      qc.invalidateQueries({ queryKey: ['clinic-workspace', orgId] });
      if (r.clinic_id && !data?.clinic?.id) { /* العيادة أُنشئت — نستمر في نفس المعالج */ }
    },
    onError: (e: any) => setError(e?.message || 'فشل الحفظ'),
  });

  /* يبني حمولة بيانات الخطوة الحالية برقمها الصحيح — الخادم يحفظ كل خطوة برقمها */
  const buildPayload = (targetStep: number) => {
    const payload: any = { step, clinic_id: data?.clinic?.id, permissions };
    if (step === 1) payload.profile = profile;
    if (step === 2) payload.branches = branches;
    if (step === 3) payload.doctors = doctors;
    if (step === 4) payload.services = services;
    if (step === 5) payload.insurers = insurers;
    if (step === 6) payload.permissions = permissions;
    if (step === 7 || targetStep === 7) payload.activate = true;
    return payload;
  };

  /* حفظ ومتابعة: يحفظ الخطوة الحالية فعلياً ثم ينتقل إليها عند نجاح الحفظ فقط */
  const goto = (n: number) => {
    saveStep.mutate(buildPayload(n), { onSuccess: () => setStep(n) });
  };

  /* حفظ الخطوة الحالية فقط (زر «حفظ») — بلا انتقال */
  const saveCurrent = () => saveStep.mutate(buildPayload(step));

  const [nameError, setNameError] = useState<string | null>(null);
  const canNext = () => {
    if (step === 1) return !!profile?.name;
    if (step === 2) return branches.length > 0 && branches.every((b: any) => b.name);
    if (step === 3) return doctors.every((d: any) => !d.name || d.name);
    if (step === 4) return services.length > 0;
    return true;
  };

  if (isLoading) return <div className="p-6"><Skeleton className="h-64 w-full" /></div>;

  const Cur = STEPS[step - 1].icon;
  return (
    <div className="mx-auto max-w-4xl p-4 md:p-6">
      <PageHeader
        title="معالج إعداد العيادة"
        description="7 خطوات — يُحفظ تلقائياً ويمكنك العودة لاحقاً لإكمال ما تبقى. لا تُفعّل أي ميزة قبل اكتمال بياناتها."
      />

      {/* شريط التقدم */}
      <div className="mt-4 flex items-center gap-1 overflow-x-auto rounded-2xl border border-border bg-surface p-2">
        {STEPS.map((s) => {
          const active = s.n === step;
          const done = data?.clinic && s.n < Number(data.clinic.setup_step || 1);
          return (
            <button key={s.n} onClick={() => setStep(s.n)}
              className={`flex min-w-[120px] flex-1 flex-col items-center gap-1 rounded-xl px-2 py-2 text-[11px] transition ${active ? 'bg-primary text-primary-foreground' : done ? 'bg-primary/10 text-primary' : 'text-text-muted hover:bg-surface-2'}`}>
              <s.icon className="h-4 w-4" />
              <span className="font-semibold">{s.n}. {s.ar}</span>
              <span className="text-[9px] opacity-70">{s.hint}</span>
            </button>
          );
        })}
      </div>

      <div className="mt-4 rounded-2xl border border-border bg-surface p-4 md:p-6">
        <div className="mb-4 flex items-center gap-2">
          <Cur className="h-5 w-5 text-primary" />
          <h2 className="text-base font-bold">{STEPS[step - 1].ar}</h2>
          {savedAt && <Badge tone="success" className="ms-auto"><Save className="h-3 w-3" /> حُفظ {savedAt}</Badge>}
        </div>

        {(error || nameError) && <div className="mb-3 rounded-lg bg-danger/10 px-3 py-2 text-[12px] text-danger">{error || nameError}</div>}

        {/* 1) معلومات العيادة */}
        {step === 1 && (
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="الاسم التجاري *" hint="مطلوب للبدء"><Input value={profile?.name || ''} onChange={(e: any) => setProfile({ ...profile, name: e.target.value })} placeholder="عيادة الرياض التخصصية" /></Field>
            <Field label="اسم العرض"><Input value={profile?.display_name || ''} onChange={(e: any) => setProfile({ ...profile, display_name: e.target.value })} placeholder="كما يظهر للمريض" /></Field>
            <Field label="نوع المنشأة"><Select value={profile?.facility_type || ''} onChange={(e: any) => setProfile({ ...profile, facility_type: e.target.value })}><option value="">—</option><option value="عيادة">عيادة</option><option value="مركز طبي">مركز طبي</option><option value="مستشفى">مستشفى</option><option value="عيادة أسنان">عيادة أسنان</option></Select></Field>
            <Field label="التخصص الرئيسي"><Input value={profile?.primary_specialty || ''} onChange={(e: any) => setProfile({ ...profile, primary_specialty: e.target.value })} placeholder="أسنان، جلدية، باطنة…" /></Field>
            <Field label="الجوال"><Input value={profile?.phone || ''} onChange={(e: any) => setProfile({ ...profile, phone: e.target.value })} placeholder="0111234567" dir="ltr" /></Field>
            <Field label="رقم واتساب"><Input value={profile?.whatsapp || ''} onChange={(e: any) => setProfile({ ...profile, whatsapp: e.target.value })} placeholder="9665xxxxxxxx" dir="ltr" /></Field>
            <Field label="البريد الإلكتروني"><Input value={profile?.email || ''} onChange={(e: any) => setProfile({ ...profile, email: e.target.value })} dir="ltr" /></Field>
            <Field label="المدينة"><Input value={profile?.city || ''} onChange={(e: any) => setProfile({ ...profile, city: e.target.value })} placeholder="الرياض" /></Field>
            <Field label="العنوان" ><Input value={profile?.address || ''} onChange={(e: any) => setProfile({ ...profile, address: e.target.value })} placeholder="الحي، الشارع، رقم المبنى" /></Field>
            <Field label="رابط خرائط Google" ><Input value={profile?.maps_url || ''} onChange={(e: any) => setProfile({ ...profile, maps_url: e.target.value })} dir="ltr" placeholder="https://maps.google.com/…" /></Field>
            <Field label="المنطقة الزمنية" hint="Asia/Riyadh افتراضياً للمنشآت السعودية"><Select value={profile?.timezone || 'Asia/Riyadh'} onChange={(e: any) => setProfile({ ...profile, timezone: e.target.value })}><option value="Asia/Riyadh">Asia/Riyadh</option><option value="Asia/Dubai">Asia/Dubai</option><option value="Asia/Qatar">Asia/Qatar</option></Select></Field>
            <Field label="رقم الترخيص" hint="يُخزن ولا يُدّعى التحقق منه تلقائياً"><Input value={profile?.license_id || ''} onChange={(e: any) => setProfile({ ...profile, license_id: e.target.value })} /></Field>
          </div>
        )}

        {/* 2) الفروع */}
        {step === 2 && (
          <div className="space-y-3">
            {branches.map((b: any, i: number) => (
              <div key={i} className="rounded-xl border border-border bg-surface-2 p-3">
                <div className="grid gap-2 md:grid-cols-3">
                  <Field label="اسم الفرع *"><Input value={b.name} onChange={(e: any) => setBranches(branches.map((x: any, j: number) => j === i ? { ...x, name: e.target.value } : x))} placeholder="فرع العليا" /></Field>
                  <Field label="المدينة"><Input value={b.city || ''} onChange={(e: any) => setBranches(branches.map((x: any, j: number) => j === i ? { ...x, city: e.target.value } : x))} /></Field>
                  <Field label="العنوان"><Input value={b.address || ''} onChange={(e: any) => setBranches(branches.map((x: any, j: number) => j === i ? { ...x, address: e.target.value } : x))} /></Field>
                </div>
                <div className="mt-2">
                  <p className="mb-1 text-[11px] font-semibold text-text-secondary">ساعات العمل (بتوقيت الرياض) — تُستخدم لحساب الأوقات المتاحة فعلياً</p>
                  <div className="grid grid-cols-4 gap-1.5 md:grid-cols-7">
                    {Object.keys(HOURS_PRESET).map((d) => (
                      <div key={d} className="rounded-lg border border-border bg-surface p-1.5">
                        <p className="mb-1 text-center text-[10px] font-bold">{{ sun: 'أحد', mon: 'اثنين', tue: 'ثلاثاء', wed: 'أربعاء', thu: 'خميس', fri: 'جمعة', sat: 'سبت' }[d]}</p>
                        <input type="time" value={b.working_hours?.[d]?.from || ''} onChange={(e: any) => setBranches(branches.map((x: any, j: number) => j === i ? { ...x, working_hours: { ...(x.working_hours || {}), [d]: { ...(x.working_hours?.[d] || { to: '' }), from: e.target.value } } } : x))} className="w-full rounded border border-border bg-surface px-1 text-[10px]" dir="ltr" />
                        <input type="time" value={b.working_hours?.[d]?.to || ''} onChange={(e: any) => setBranches(branches.map((x: any, j: number) => j === i ? { ...x, working_hours: { ...(x.working_hours || {}), [d]: { ...(x.working_hours?.[d] || { from: '' }), to: e.target.value } } } : x))} className="mt-1 w-full rounded border border-border bg-surface px-1 text-[10px]" dir="ltr" />
                      </div>
                    ))}
                  </div>
                </div>
                <Button variant="ghost" size="sm" className="mt-2 text-danger" onClick={() => setBranches(branches.filter((_: any, j: number) => j !== i))}>حذف الفرع</Button>
              </div>
            ))}
            <Button variant="outline" size="sm" onClick={() => setBranches([...branches, { name: '', city: '', address: '', working_hours: HOURS_PRESET }])}>+ إضافة فرع</Button>
          </div>
        )}

        {/* 3) الأطباء */}
        {step === 3 && (
          <div className="space-y-3">
            <p className="rounded-lg bg-info/10 px-3 py-2 text-[11.5px] text-text-secondary">لا تُختلق أسماء الأطباء — أدخل أطباءك الفعليين فقط. يمكن تخطي هذه الخطوة مؤقتاً وسيحوّل الوكيل للموظف عند سؤال الأطباء.</p>
            {doctors.map((d: any, i: number) => (
              <div key={i} className="grid gap-2 rounded-xl border border-border bg-surface-2 p-3 md:grid-cols-4">
                <Field label="الاسم *"><Input value={d.name} onChange={(e: any) => setDoctors(doctors.map((x: any, j: number) => j === i ? { ...x, name: e.target.value } : x))} placeholder="د. أحمد الشمري" /></Field>
                <Field label="اللقب"><Input value={d.title || ''} onChange={(e: any) => setDoctors(doctors.map((x: any, j: number) => j === i ? { ...x, title: e.target.value } : x))} placeholder="استشاري" /></Field>
                <Field label="التخصص"><Input value={d.specialty || ''} onChange={(e: any) => setDoctors(doctors.map((x: any, j: number) => j === i ? { ...x, specialty: e.target.value } : x))} placeholder="باطنة" /></Field>
                <Field label="الفرع"><Select value={d.branch_id || ''} onChange={(e: any) => setDoctors(doctors.map((x: any, j: number) => j === i ? { ...x, branch_id: e.target.value || null } : x))}><option value="">—</option>{branches.map((b: any) => <option key={b.id || b.name} value={b.id || ''}>{b.name}</option>)}</Select></Field>
                <Field label="قابل للحجز" ><div className="pt-1"><Switch checked={d.bookable !== false} onChange={(v: any) => setDoctors(doctors.map((x: any, j: number) => j === i ? { ...x, bookable: v } : x))} /></div></Field>
                <Field label="نبذة مهنية" ><Input value={d.bio || ''} onChange={(e: any) => setDoctors(doctors.map((x: any, j: number) => j === i ? { ...x, bio: e.target.value } : x))} /></Field>
                <Button variant="ghost" size="sm" className="md:col-span-4 text-danger" onClick={() => setDoctors(doctors.filter((_: any, j: number) => j !== i))}>حذف</Button>
              </div>
            ))}
            <Button variant="outline" size="sm" onClick={() => setDoctors([...doctors, { name: '', title: '', specialty: '', bookable: true }])}>+ إضافة طبيب</Button>
          </div>
        )}

        {/* 4) الخدمات */}
        {step === 4 && (
          <div className="space-y-3">
            {services.map((s: any, i: number) => (
              <div key={i} className="grid gap-2 rounded-xl border border-border bg-surface-2 p-3 md:grid-cols-5">
                <Field label="الخدمة *"><Input value={s.name} onChange={(e: any) => setServices(services.map((x: any, j: number) => j === i ? { ...x, name: e.target.value } : x))} placeholder="تنظيف أسنان" /></Field>
                <Field label="القسم"><Input value={s.department || ''} onChange={(e: any) => setServices(services.map((x: any, j: number) => j === i ? { ...x, department: e.target.value } : x))} placeholder="الأسنان" /></Field>
                <Field label="المدة (دقيقة)"><Input type="number" value={s.duration_minutes ?? 30} onChange={(e: any) => setServices(services.map((x: any, j: number) => j === i ? { ...x, duration_minutes: Number(e.target.value) } : x))} dir="ltr" /></Field>
                <Field label="السعر (ريال)"><Input type="number" value={s.price ?? ''} onChange={(e: any) => setServices(services.map((x: any, j: number) => j === i ? { ...x, price: e.target.value === '' ? null : Number(e.target.value) } : x))} dir="ltr" /></Field>
                <Field label="نوع السعر"><Select value={s.price_type || 'fixed'} onChange={(e: any) => setServices(services.map((x: any, j: number) => j === i ? { ...x, price_type: e.target.value } : x))}><option value="fixed">ثابت</option><option value="starts_from">يبدأ من</option><option value="unannounced">غير معلن — يُحوّل للموظف</option></Select></Field>
                <Field label="شروط الحجز" ><Input value={s.booking_conditions || ''} onChange={(e: any) => setServices(services.map((x: any, j: number) => j === i ? { ...x, booking_conditions: e.target.value } : x))} placeholder="يتطلب صيام 4 ساعات مثلاً" /></Field>
                <Button variant="ghost" size="sm" className="md:col-span-5 text-danger" onClick={() => setServices(services.filter((_: any, j: number) => j !== i))}>حذف</Button>
              </div>
            ))}
            <Button variant="outline" size="sm" onClick={() => setServices([...services, { name: '', department: '', duration_minutes: 30, price: null, price_type: 'fixed' }])}>+ إضافة خدمة</Button>
          </div>
        )}

        {/* 5) التأمين */}
        {step === 5 && (
          <div className="space-y-3">
            <p className="rounded-lg bg-warning/10 px-3 py-2 text-[11.5px] text-text-secondary">لا يؤكد الوكيل التغطية أو الأهلية إلا من بياناتك هذه — وإلا يحيل المريض للموظف أو شركة التأمين.</p>
            {insurers.map((ins: any, i: number) => (
              <div key={i} className="grid gap-2 rounded-xl border border-border bg-surface-2 p-3 md:grid-cols-4">
                <Field label="شركة التأمين *"><Input value={ins.name} onChange={(e: any) => setInsurers(insurers.map((x: any, j: number) => j === i ? { ...x, name: e.target.value } : x))} /></Field>
                <Field label="تتطلب موافقة مسبقة"><div className="pt-1"><Switch checked={!!ins.approval_required} onChange={(v: any) => setInsurers(insurers.map((x: any, j: number) => j === i ? { ...x, approval_required: v } : x))} /></div></Field>
                <Field label="شروط التغطية" ><Input value={ins.conditions || ''} onChange={(e: any) => setInsurers(insurers.map((x: any, j: number) => j === i ? { ...x, conditions: e.target.value } : x))} /></Field>
                <Button variant="ghost" size="sm" className="md:col-span-4 text-danger" onClick={() => setInsurers(insurers.filter((_: any, j: number) => j !== i))}>حذف</Button>
              </div>
            ))}
            <Button variant="outline" size="sm" onClick={() => setInsurers([...insurers, { name: '', approval_required: false }])}>+ إضافة شركة تأمين</Button>
          </div>
        )}

        {/* 6) الصلاحيات */}
        {step === 6 && (
          <div className="space-y-2">
            <p className="rounded-lg bg-info/10 px-3 py-2 text-[11.5px] text-text-secondary">كل خيار مربوط بعملية حقيقية في سجل العمليات — لا خيار شكلي. إيقاف «إنشاء موعد» يجعل الوكيل يسجّل طلباً بلا ادعاء حجز.</p>
            {Object.keys(PERMISSION_LABELS).map((k) => (
              <div key={k} className="flex items-center justify-between rounded-xl border border-border bg-surface-2 px-3 py-2">
                <span className="text-[12px] font-semibold">{PERMISSION_LABELS[k]}</span>
                <Switch checked={!!permissions[k]} onChange={(v: any) => setPermissions({ ...permissions, [k]: v })} />
              </div>
            ))}
          </div>
        )}

        {/* 7) المعاينة والتشغيل */}
        {step === 7 && (
          <div className="space-y-3">
            <div className="rounded-xl border border-primary/30 bg-primary/5 p-4">
              <p className="mb-2 flex items-center gap-1.5 text-[12px] font-bold text-primary"><Sparkles className="h-4 w-4" />تعليمات الوكيل ستُبنى من بياناتك الفعلية:</p>
              <ul className="space-y-1 text-[11.5px] text-text-secondary">
                <li>• العيادة: {profile?.name || '—'}{profile?.city ? ' — ' + profile.city : ''}</li>
                <li>• {branches.length} فرع مُضبوط بساعات عمل فعليّة</li>
                <li>• {doctors.filter((d: any) => d.name).length} طبيب — لا يُختلق أسماء غير مُدخلة</li>
                <li>• {services.filter((s: any) => s.name).length} خدمة{services.some((s: any) => s.price != null) ? ' بأسعار معلنة' : ' بلا أسعار معلنة'}</li>
                <li>• الحجوزات: {permissions.booking_needs_approval ? 'بانتظار موافقة موظف (pending)' : 'تأكيد مباشر (confirmed)'}</li>
              </ul>
            </div>
            <div className="rounded-xl border border-border bg-surface-2 p-3 text-[11.5px] text-text-secondary">
              <p className="font-bold text-text">ما يحدث عند التشغيل:</p>
              <p>١) تُفعّل إضافة «عمليات العيادات» على الوكيل بعملياتها الـ18 الحقيقية ٢) تُكتب تعليمات النظام من بياناتك ٣) تُبنى معرفة العيادة من الجداول ٤) يبدأ الوكيل بالرد من مصدر الحقيقة الفعلي.</p>
            </div>
            {data?.clinic?.setup_completed && <Badge tone="success"><CheckCircle2 className="h-3 w-3" /> المعالج مكتمل — يمكنك تعديل أي خطوة</Badge>}
          </div>
        )}

        {/* أزرار التنقل */}
        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-border pt-4">
          <Button variant="outline" size="sm" disabled={step === 1} onClick={() => setStep(step - 1)} icon={<ArrowRight className="h-3.5 w-3.5" />}>السابق</Button>
          <Button variant="ghost" size="sm" disabled={saveStep.isPending} onClick={saveCurrent} icon={<Save className="h-3.5 w-3.5" />}>حفظ</Button>
          {step < 7 ? (
            <Button size="sm" disabled={saveStep.isPending} onClick={() => { if (step === 1 && !profile?.name?.trim()) { setNameError('اكتب اسم العيادة هنا أولاً — هذا الحقل الوحيد المطلوب للبدء'); return; } goto(step + 1); }}>
              {saveStep.isPending && step === 1 ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              حفظ ومتابعة
            </Button>
          ) : (
            <Button size="sm" disabled={saveStep.isPending} onClick={() => goto(7)} icon={saveStep.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <BadgeCheck className="h-3.5 w-3.5" />}>
              تشغيل الوكيل
            </Button>
          )}
          <span className="ms-auto text-[10px] text-text-muted">حفظ تلقائي عند كل خطوة — استكمل لاحقاً من نفس الموضع</span>
        </div>
      </div>
    </div>
  );
}
