import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import {
  Archive, ArrowLeft, Building2, CheckCircle2, Cpu, GraduationCap, HeartPulse,
  Home, Layers, Loader2, MessageCircle, Plane, Plus, ShoppingBag, Sparkles, Store, UtensilsCrossed, Wrench,
} from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../contexts/AuthContext';
import { useOrg } from '../contexts/OrgContext';
import { Button, Input, Modal, Select, Skeleton, Textarea } from '../components/ui';
import { ErrorState, PageHeader } from '../components/bits';

/* قوالب القطاعات — جاهزة لقطاعات رؤية 2030 */

interface Template {
  id: string;
  code: string;
  sector: string;
  sector_en: string;
  name_ar: string;
  tagline: string;
  vision2030_alignment: string;
  use_cases: string[];
  extensions: string[];
  kpis: { label: string; value: string }[];
  gradient_from: string;
  gradient_to: string;
  usage_count: number;
  current_version?: number | null;
  agent_config?: Record<string, unknown>;
}

const SECTOR_ICONS: Record<string, typeof HeartPulse> = {
  healthcare: HeartPulse,
  realestate: Home,
  ecommerce: ShoppingBag,
  restaurants: UtensilsCrossed,
  maintenance: Wrench,
  education: GraduationCap,
  tourism: Plane,
  retail: Store,
  logistics: Cpu,
};

const EXT_LABELS: Record<string, string> = {
  booking: 'الحجوزات والمواعيد',
  complaints: 'الشكاوى',
  tickets: 'تذاكر الدعم',
  orders: 'الطلبات',
  leads: 'العملاء المحتملون',
  human_transfer: 'التحويل البشري',
  feedback: 'التقييمات',
  crm: 'إدارة العملاء',
};

interface WorkspaceRow {
  id: string;
  name: string;
  template_code: string | null;
  description: string | null;
  status: string;
  agents_count: number;
  settings?: { template_version?: number | null } | null;
  created_at: string;
}

interface TemplateVersionRow {
  version: number;
  changelog: string | null;
  is_current: boolean;
  published_at?: string;
}

/* مساحات العمل (P1-1) — قائمة مساحات الشركة وإنشاؤها وأرشفتها من نفس الصفحة */
function WorkspacesSection({ orgId, templates }: { orgId: string | null; templates: Template[] }) {
  const [modalOpen, setModalOpen] = useState(false);
  const [name, setName] = useState('');
  const [templateCode, setTemplateCode] = useState('');
  const { data, refetch } = useQuery<{ workspaces: WorkspaceRow[]; migration_required?: boolean; can_manage?: boolean }>({
    queryKey: ['workspaces', orgId],
    queryFn: () => api('/api/workspaces', { orgId }),
    enabled: Boolean(orgId),
  });
  const createMutation = useMutation({
    mutationFn: () => api('/api/workspaces', { method: 'POST', orgId, body: { name: name.trim(), template_code: templateCode || null } }),
    onSuccess: () => { setModalOpen(false); setName(''); setTemplateCode(''); refetch(); },
  });
  const archiveMutation = useMutation({
    mutationFn: (id: string) => api(`/api/workspaces?id=${id}`, { method: 'DELETE', orgId }),
    onSuccess: () => refetch(),
  });
  const rows = data?.workspaces || [];

  return (
    <div className="rounded-2xl border border-line bg-surface p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <Layers className="mt-0.5 h-5 w-5 text-accent" />
          <div>
            <p className="text-[13px] font-bold text-text-main">مساحات العمل</p>
            <p className="mt-1 text-[11.5px] text-text-secondary">كل مساحة تجمع وكيلاً واحداً أو أكثر ومعرفته وإعداداته وفق القالب.</p>
          </div>
        </div>
        {data?.can_manage && !data?.migration_required && (
          <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setModalOpen(true)}>مساحة عمل جديدة</Button>
        )}
      </div>

      {data?.migration_required ? (
        <p className="mt-3 rounded-xl border border-amber-400/30 bg-amber-400/[0.06] px-3.5 py-2.5 text-[11.5px] leading-6 text-amber-500">
          مساحات العمل تحتاج تطبيق migration 0015_workspaces.sql على قاعدة البيانات أولاً.
        </p>
      ) : rows.length === 0 ? (
        <p className="mt-3 text-[11.5px] text-text-muted">لا توجد مساحات عمل بعد — طبّق قالباً أو أنشئ مساحة يدوياً.</p>
      ) : (
        <div className="mt-3 space-y-2">
          {rows.map((w) => (
            <div key={w.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-secondary/30 px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-[12.5px] font-semibold text-text-main">{w.name}</p>
                <p className="mt-0.5 text-[10.5px] text-text-muted">
                  {w.template_code ? `القالب: ${w.template_code}${w.settings?.template_version ? ` (v${w.settings.template_version})` : ''}` : 'بلا قالب'} — {w.agents_count} وكيل
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className={w.status === 'active' ? 'rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-400' : 'rounded-full border border-line bg-surface px-2 py-0.5 text-[10px] text-text-muted'}>
                  {w.status === 'active' ? 'نشطة' : 'مؤرشفة'}
                </span>
                {data?.can_manage && w.status === 'active' && (
                  <Button variant="ghost" size="sm" icon={<Archive className="h-3.5 w-3.5" />} loading={archiveMutation.isPending} onClick={() => archiveMutation.mutate(w.id)} aria-label="أرشفة">أرشفة</Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="مساحة عمل جديدة" subtitle="اختر اسماً وقطاعاً — يمكنك ربط الوكلاء بها لاحقاً.">
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-text-secondary">اسم مساحة العمل</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="مثال: عيادة النخبة — فرع العليا" />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-text-secondary">القالب (اختياري)</label>
            <Select value={templateCode} onChange={(e) => setTemplateCode(e.target.value)}>
              <option value="">بلا قالب</option>
              {templates.map((t) => <option key={t.code} value={t.code}>{t.name_ar}</option>)}
            </Select>
          </div>
          {createMutation.isError && (
            <p className="text-[11.5px] text-red-400">{(createMutation.error as Error)?.message || 'تعذر إنشاء مساحة العمل'}</p>
          )}
          <div className="flex justify-end gap-2 border-t border-line/60 pt-3">
            <Button variant="ghost" size="sm" onClick={() => setModalOpen(false)}>إلغاء</Button>
            <Button size="sm" loading={createMutation.isPending} disabled={name.trim().length < 2} onClick={() => createMutation.mutate()}>إنشاء</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

export default function Templates() {
  const { user } = useAuth();
  const { activeOrg } = useOrg();
  const qc = useQueryClient();
  const orgId = activeOrg?.id || null;
  const [sector, setSector] = useState('all');
  const [applied, setApplied] = useState<{ agent_name: string; next_steps: string[]; template_version?: number | null } | null>(null);
  const [applyingCode, setApplyingCode] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery<Template[]>({
    queryKey: ['sector-templates'],
    queryFn: () => api<Template[]>('/api/sector-templates'),
  });

  const templates = data || [];
  const sectors = useMemo(() => {
    const unique = new Map<string, string>();
    templates.forEach((t) => unique.set(t.sector_en || t.sector, t.sector));
    return Array.from(unique.entries());
  }, [templates]);

  const filtered = sector === 'all' ? templates : templates.filter((t) => t.sector === sector);

  const applyMutation = useMutation({
    mutationFn: (input: { code: string; template_version?: number | null; agent_name?: string; greeting?: string; personality?: string; clinic?: Record<string, string> }) =>
      api<{ agent_name: string; next_steps: string[]; agent_id?: string; template_version?: number | null }>('/api/sector-templates', {
        method: 'POST',
        body: { code: input.code, template_version: input.template_version, agent_name: input.agent_name, greeting: input.greeting, personality: input.personality, clinic: input.clinic },
        orgId,
      }),
    onSuccess: (result) => {
      setApplied(result);
      setApplyingCode(null);
      setCustomizing(null);
      qc.invalidateQueries({ queryKey: ['workspaces'] });
      qc.invalidateQueries({ queryKey: ['workflows'] });
      qc.invalidateQueries({ queryKey: ['sector-templates'] });
    },
    onError: () => setApplyingCode(null),
  });

  /* (القسم الثاني) معاينة الإعداد قبل التطبيق: كل شيء قابل للتخصيص من الواجهة نفسها */
  const [customizing, setCustomizing] = useState<null | {
    code: string; nameAr: string; agentName: string; greeting: string; personality: string;
    versions: TemplateVersionRow[]; selectedVersion: number | '';
    workflows: { id: string; name: string; steps: string[] }[];
    safety: Record<string, string | string[]>;
    tools: Record<string, string>;
    scenarios: { id: string; name: string; script: string; expects: string; must_not: string }[];
    knowledgeFields: string[]; extensions: string[];
    /* بيانات عيادتك: تُدخل هنا وتُحفظ فعلياً في معرفة الشركة — الوكيل يجيب بها ولا يختلق */
    clinic: { name: string; branches: string; doctors: string; specialties: string; working_hours: string; slots: string; fees: string; insurance: string; cancellation_policy: string };
  }>(null);

  if (isLoading) {
    return (
      <div className="space-y-4">
        <PageHeader title="قوالب القطاعات" description="قوالب جاهزة لقطاعات رؤية 2030" />
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-64 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return <ErrorState message="تعذر تحميل القوالب" onRetry={() => window.location.reload()} />;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="قوالب القطاعات — رؤية 2030"
        description="قوالب وكلاء جاهزة لكل قطاع: شخصية، معرفة، إضافات، وأمثلة محادثات — تطبيق واحد يبني الوكيل كاملاً."
        actions={
          <Select value={sector} onChange={(e) => setSector(e.target.value)} className="w-56">
            <option value="all">كل القطاعات</option>
            {sectors.map(([en, ar]) => (
              <option key={en} value={ar}>{ar}</option>
            ))}
          </Select>
        }
      />

      <WorkspacesSection orgId={orgId} templates={templates} />

      {applied && (
        <motion.div initial={{ opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }}
          className="rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-5">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 h-5 w-5 text-emerald-400" />
            <div className="flex-1">
              <p className="text-sm font-bold text-text-main">تم تطبيق القالب — {applied.agent_name}{applied.template_version ? ` (الإصدار v${applied.template_version})` : ''}</p>
              <ul className="mt-2 space-y-1 text-[12px] text-text-secondary">
                {applied.next_steps.map((step) => (
                  <li key={step} className="flex items-center gap-1.5"><Sparkles className="h-3 w-3 text-accent" />{step}</li>
                ))}
              </ul>
            </div>
            <Button size="sm" onClick={() => setApplied(null)}>إغلاق</Button>
          </div>
        </motion.div>
      )}

      <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
        {filtered.map((t, i) => {
          const Icon = SECTOR_ICONS[t.code.split('-')[0]] || Building2;
          const busy = applyingCode === t.code;
          return (
            <motion.div
              key={t.id}
              initial={{ opacity: 0, y: 16 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ delay: i * 0.05 }}
              className="group flex flex-col overflow-hidden rounded-2xl border border-line bg-surface transition-all hover:border-accent/40 hover:shadow-[var(--shadow-md)]"
            >
              <div className="relative p-5" style={{ background: `linear-gradient(135deg, ${t.gradient_from}22, ${t.gradient_to}22)` }}>
                <div className="flex items-start justify-between">
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-surface">
                    <Icon className="h-5 w-5" style={{ color: t.gradient_to }} />
                  </div>
                  <div className="flex items-center gap-1.5">
                    {t.current_version != null && (
                      <span className="rounded-full border border-accent/30 bg-accent/[0.06] px-2 py-1 text-[9.5px] font-medium text-accent">v{t.current_version}</span>
                    )}
                    <span className="rounded-full border border-line bg-surface px-2.5 py-1 text-[9.5px] font-medium text-text-secondary">
                      {t.usage_count} تطبيق
                    </span>
                  </div>
                </div>
                <p className="mt-3 text-[10px] font-medium tracking-wide text-text-muted" dir="ltr">{t.sector_en}</p>
                <h3 className="text-[16px] font-bold text-text-main">{t.name_ar}</h3>
                <p className="mt-1 text-[12px] leading-6 text-text-secondary">{t.tagline}</p>
              </div>

              <div className="flex flex-1 flex-col gap-4 p-5">
                <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-3 py-2">
                  <p className="text-[9.5px] font-medium text-emerald-500">رؤية 2030</p>
                  <p className="mt-0.5 text-[11px] leading-5 text-text-secondary">{t.vision2030_alignment}</p>
                </div>

                <div>
                  <p className="text-[10px] font-semibold text-text-muted">حالات الاستخدام</p>
                  <ul className="mt-1.5 space-y-1">
                    {(t.use_cases || []).slice(0, 3).map((u) => (
                      <li key={u} className="flex items-start gap-1.5 text-[11.5px] text-text-secondary">
                        <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-accent" />{u}
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {(t.extensions || []).map((e) => (
                    <span key={e} className="rounded-full border border-line bg-secondary/50 px-2 py-0.5 text-[9.5px] text-text-secondary">
                      {EXT_LABELS[e] || e}
                    </span>
                  ))}
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {(t.kpis || []).map((k) => (
                    <div key={k.label} className="rounded-lg border border-line bg-secondary/30 px-2 py-1.5 text-center">
                      <p className="text-[13px] font-bold text-text-main">{k.value}</p>
                      <p className="text-[8.5px] text-text-muted">{k.label}</p>
                    </div>
                  ))}
                </div>

                <div className="mt-auto">
                  {user ? (
                    <Button
                      size="sm" className="w-full"
                      onClick={() => {
                        const a = (t.agent_config as Record<string, unknown>) || {};
                        setCustomizing({
                          code: t.code, nameAr: t.name_ar,
                          versions: [], selectedVersion: '',
                          agentName: `${t.name_ar} — ${t.sector}`,
                          greeting: String(a.greeting || 'مرحباً بك، كيف أقدر أساعدك؟'),
                          personality: String(a.personality || a.persona_prompt || ''),
                          workflows: (a.workflows as { id: string; name: string; steps: string[] }[]) || [],
                          safety: (a.safety_policy as Record<string, string | string[]>) || {},
                          tools: (a.tool_instructions as Record<string, string>) || {},
                          scenarios: (a.test_scenarios as { id: string; name: string; script: string; expects: string; must_not: string }[]) || [],
                          knowledgeFields: ((a.knowledge_setup as { required_fields?: string[] })?.required_fields) || [],
                          extensions: (t.extensions as string[]) || [],
                          clinic: { name: '', branches: '', doctors: '', specialties: '', working_hours: '', slots: '', fees: '', insurance: '', cancellation_policy: '' },
                        });
                        // إصدارات القالب المتاحة (P1-3) — إن لم يُطبّق 0017 نكمل بلا قائمة إصدارات
                        api<{ versions: TemplateVersionRow[]; migration_required?: boolean }>(`/api/sector-templates?code=${encodeURIComponent(t.code)}&versions=1`)
                          .then((res) => {
                            const versions = Array.isArray(res.versions) ? res.versions : [];
                            if (!versions.length) return;
                            const current = versions.find((v) => v.is_current) || versions[0];
                            setCustomizing((prev) => (prev && prev.code === t.code ? { ...prev, versions, selectedVersion: current.version } : prev));
                          })
                          .catch(() => { /* جدول الإصدارات غير متاح بعد */ });
                      }}
                      icon={<Sparkles className="h-3.5 w-3.5" />}
                    >
                      إعداد وتطبيق القالب
                    </Button>
                  ) : (
                    <Button size="sm" variant="outline" className="w-full" onClick={() => (window.location.href = '/signup')}>
                      أنشئ حساباً لتطبيق القالب
                    </Button>
                  )}
                </div>
              </div>
            </motion.div>
          );
        })}
      </div>

      {/* (القسم الثاني) نافذة إعداد وتطبيق القالب — معاينة كاملة قابلة للتخصيص قبل التنفيذ */}
      <Modal open={Boolean(customizing)} onClose={() => setCustomizing(null)} wide
        title={customizing ? `إعداد قالب: ${customizing.nameAr}` : ''}
        subtitle="راجع الإعداد وعدّل ما تحتاجه — لا يُطبق شيء قبل موافقتك، ولا يُختلق أي بيان: املأ معرفة شركتك لاحقاً من صفحة «معرفة الشركة».">
        {customizing && (
          <div className="space-y-5">
            {/* إعدادات قابلة للتخصيص */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-text-secondary">اسم الوكيل</label>
                <Input value={customizing.agentName}
                  onChange={(e) => setCustomizing({ ...customizing, agentName: e.target.value })} />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-text-secondary">صوت الوكيل</label>
                <Select value="lulwa" onChange={() => { /* الصوت الافتراضي للقالب — يُعدّل لاحقاً من محرر الوكيل */ }}>
                  <option value="lulwa">lulwa (أنثى — استقبال)</option>
                  <option value="abdullah">abdullah (ذكر)</option>
                </Select>
              </div>
            </div>
            {customizing.versions.length > 0 && (
              <div className="rounded-xl border border-line bg-secondary/30 p-3.5">
                <label className="mb-1 block text-[11px] font-medium text-text-secondary">إصدار القالب</label>
                <Select
                  value={String(customizing.selectedVersion)}
                  onChange={(e) => setCustomizing({ ...customizing, selectedVersion: Number(e.target.value) })}
                >
                  {customizing.versions.map((v) => (
                    <option key={v.version} value={v.version}>v{v.version}{v.is_current ? ' — الحالي' : ''}</option>
                  ))}
                </Select>
                {(() => {
                  const selected = customizing.versions.find((v) => v.version === customizing.selectedVersion);
                  return selected?.changelog ? (
                    <p className="mt-1.5 text-[10.5px] leading-5 text-text-muted">ملاحظات الإصدار: {selected.changelog}</p>
                  ) : null;
                })()}
                <p className="mt-1.5 text-[10.5px] leading-5 text-text-muted">تطبيق الإصدار ينسخ محتواه إلى شركتك — لا تؤثر تعديلات القالب اللاحقة على ما طُبّق.</p>
              </div>
            )}
            <div>
              <label className="mb-1 block text-[11px] font-medium text-text-secondary">رسالة الترحيب</label>
              <Textarea rows={2} value={customizing.greeting}
                onChange={(e) => setCustomizing({ ...customizing, greeting: e.target.value })} />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-text-secondary">شخصية الوكيل</label>
              <Textarea rows={3} value={customizing.personality}
                onChange={(e) => setCustomizing({ ...customizing, personality: e.target.value })} />
            </div>

            {/* بيانات عيادتك — تُحفظ في معرفة الشركة، والوكيل لا يجيب عن حقل فارغ بل يحوّل */}
            <div className="rounded-xl border border-accent/30 bg-accent/[0.06] p-3.5">
              <p className="text-[12px] font-bold text-text-main">بيانات عيادتك (اختيارية الآن — قابلة للإكمال لاحقاً من «معرفة الشركة»)</p>
              <p className="mt-1 text-[10.5px] leading-6 text-text-secondary">كل حقل تملؤه هنا يُحفظ في معرفة شركتك ويجيب به الوكيل فوراً. الحقل الفارغ لا يُختلق له رد — يحوّل للموظف.</p>
              <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                {([
                  ['name', 'اسم العيادة', 'مثال: عيادات النخبة'],
                  ['branches', 'الفروع', 'فرع العليا: طريق الملك عبدالعزيز | فرع الملز: شارع الستين'],
                  ['doctors', 'الأطباء', 'د. أحمد:باطنة:العليا | د. نورة:جلدية:الملز'],
                  ['specialties', 'التخصصات', 'باطنة، جلدية، أسنان، أطفال'],
                  ['working_hours', 'ساعات العمل', 'السبت–الخميس: 9 صباحاً–9 مساءً'],
                  ['slots', 'الأوقات المتاحة للحجز', '9:00، 9:30، 10:00 … (تُستخدم فعلياً في الحجز)'],
                  ['fees', 'أسعار الاستشارات (اختياري)', 'كشف عام 150 ريال | متابعة 80 ريال'],
                  ['insurance', 'التأمينات المقبولة', 'بوبا، التعاونية، ملاذ'],
                  ['cancellation_policy', 'سياسة الإلغاء', 'الإلغاء قبل 3 ساعات بدون رسوم'],
                ] as const).map(([key, label, ph]) => (
                  <div key={key} className={key === 'cancellation_policy' ? 'sm:col-span-2' : ''}>
                    <label className="mb-1 block text-[10.5px] font-medium text-text-secondary">{label}</label>
                    <Input value={(customizing.clinic as Record<string, string>)[key] || ''}
                      onChange={(e) => setCustomizing({ ...customizing, clinic: { ...customizing.clinic, [key]: e.target.value } })}
                      placeholder={ph} className="text-[11.5px]" />
                  </div>
                ))}
              </div>
            </div>

            {/* سير العمل */}
            {customizing.workflows.length > 0 && (
              <div>
                <p className="mb-2 text-[12px] font-bold text-text-main">سير العمل ({customizing.workflows.length})</p>
                <div className="space-y-2">
                  {customizing.workflows.map((w) => (
                    <div key={w.id} className="rounded-lg border border-line bg-secondary/30 px-3 py-2">
                      <p className="text-[11.5px] font-semibold text-text-main">{w.name}</p>
                      <p className="mt-0.5 text-[10px] text-text-muted">{(w.steps || []).join(' ← ')}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* سياسة السلامة */}
            {Object.keys(customizing.safety).length > 0 && (
              <div className="rounded-xl border border-amber-400/30 bg-amber-400/[0.06] p-3.5">
                <p className="text-[12px] font-bold text-amber-500">سياسة السلامة (تُطبَّق حرفياً في تعليمات النظام)</p>
                <ul className="mt-2 space-y-1.5">
                  {Object.entries(customizing.safety).map(([k, v]) => (
                    <li key={k} className="text-[11px] leading-6 text-text-secondary">
                      <span className="font-semibold text-text-main">{k}:</span>{' '}
                      {Array.isArray(v) ? v.join('، ') : String(v)}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* تعليمات الأدوات */}
            {Object.keys(customizing.tools).length > 0 && (
              <div>
                <p className="mb-2 text-[12px] font-bold text-text-main">تعليمات الأدوات</p>
                <div className="space-y-1.5">
                  {Object.entries(customizing.tools).map(([k, v]) => (
                    <p key={k} className="text-[11px] leading-6 text-text-secondary">
                      <span className="font-semibold text-text-main">{k}:</span> {String(v)}
                    </p>
                  ))}
                </div>
              </div>
            )}

            {/* الإضافات */}
            <div>
              <p className="mb-2 text-[12px] font-bold text-text-main">الإضافات التي ستُفعّل ({customizing.extensions.length})</p>
              <div className="flex flex-wrap gap-1.5">
                {customizing.extensions.map((x) => (
                  <span key={x} className="rounded-full border border-glow-500/25 bg-glow-500/[0.06] px-2.5 py-0.5 text-[10.5px] text-glow-300">{x}</span>
                ))}
              </div>
            </div>

            {/* سيناريوهات الاختبار */}
            {customizing.scenarios.length > 0 && (
              <div>
                <p className="mb-2 text-[12px] font-bold text-text-main">سيناريوهات اختبار الوكيل ({customizing.scenarios.length})</p>
                <div className="space-y-2">
                  {customizing.scenarios.map((sc) => (
                    <div key={sc.id} className="rounded-lg border border-line bg-surface px-3 py-2.5">
                      <p className="text-[11.5px] font-semibold text-text-main">{sc.name}</p>
                      <p className="mt-1 text-[10.5px] text-text-secondary">المتصل: <span dir="auto">{sc.script}</span></p>
                      <p className="mt-0.5 text-[10.5px] text-glow-300">يتوقع: {sc.expects}</p>
                      <p className="text-[10.5px] text-amber-500">ممنوع: {sc.must_not}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* المعرفة المطلوبة */}
            {customizing.knowledgeFields.length > 0 && (
              <div className="rounded-xl border border-line bg-secondary/30 p-3.5">
                <p className="text-[12px] font-bold text-text-main">معرفة شركتك المطلوبة (تُملأ بعد التطبيق)</p>
                <p className="mt-1 text-[10.5px] leading-6 text-text-secondary">
                  الوكيل لا يجيب عن أي حقل فارغ — بل يحوّل للموظف. املأها من صفحة «معرفة الشركة»:
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {customizing.knowledgeFields.map((f) => (
                    <span key={f} className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-[10.5px] text-text-secondary">{f}</span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-4">
          <p className="text-[10px] text-text-muted">لن يُنشأ شيء قبل الضغط على «تطبيق الآن» — ويمكنك تعديل كل الإعدادات لاحقاً من محرر الوكيل.</p>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => setCustomizing(null)}>إلغاء</Button>
            <Button size="sm"
              disabled={applyMutation.isPending || !customizing}
              icon={applyMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
              onClick={() => {
                if (!customizing) return;
                const c = customizing;
                setApplyingCode(c.code);
                applyMutation.mutate({
                  code: c.code,
                  template_version: c.selectedVersion === '' ? null : c.selectedVersion,
                  agent_name: c.agentName,
                  greeting: c.greeting,
                  personality: c.personality,
                  clinic: c.clinic,
                });
              }}>
              {applyMutation.isPending ? 'جارٍ التطبيق…' : 'تطبيق الآن'}
            </Button>
          </div>
        </div>
      </Modal>

      <div className="rounded-2xl border border-line bg-surface p-5">
        <div className="flex items-start gap-3">
          <MessageCircle className="mt-0.5 h-5 w-5 text-accent" />
          <div>
            <p className="text-[13px] font-bold text-text-main">تحتاج قالباً لقطاع آخر؟</p>
            <p className="mt-1 text-[12px] text-text-secondary">
              كل قالب يبني: وكيل بشخصية القطاع + معرفة الشركة + الإضافات المناسبة. تواصل معنا واتساب لبناء قالب مخصص لقطاعك مجاناً.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
