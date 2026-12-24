import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useFieldArray, useForm } from 'react-hook-form';
import { z } from 'zod';
import {
  AudioLines, Bot, Building2, Check, CheckCircle2, Clock, Languages, MessageSquareText,
  Plus, Save, Sparkles, Trash2,
} from 'lucide-react';
import { api } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { Button, Card, Field, Input, Select, Switch, Textarea } from '../ui';
import VoicePicker from './VoicePicker';
import { cn } from '../../lib/utils';
import type { Agent, KnowledgeData } from '../../types';

/* -------------------------------- Schemas --------------------------------- */
const stepSchemas: Record<number, z.ZodTypeAny> = {
  1: z.object({ name: z.string().min(2, 'اسم الوكيل حرفان على الأقل') }).passthrough(),
  2: z.object({ business_type: z.string().min(1, 'اختر طبيعة النشاط') }).passthrough(),
  3: z.object({ system_prompt: z.string().min(10, 'اكتب شخصية الوكيل (10 أحرف على الأقل)') }).passthrough(),
  4: z.object({ dialect: z.string().min(1) }).passthrough(),
  5: z.object({ voice_id: z.string().min(1) }).passthrough(),
  6: z.object({ greeting: z.string().min(6, 'رسالة الترحيب مطلوبة (6 أحرف على الأقل)') }).passthrough(),
  7: z.object({}).passthrough(),
  8: z.object({}).passthrough(),
  9: z.object({}).passthrough(),
};

const DAYS = [
  { key: 'sun', label: 'الأحد' }, { key: 'mon', label: 'الاثنين' }, { key: 'tue', label: 'الثلاثاء' },
  { key: 'wed', label: 'الأربعاء' }, { key: 'thu', label: 'الخميس' }, { key: 'fri', label: 'الجمعة' },
  { key: 'sat', label: 'السبت' },
];

export interface EscalationRuleDraft {
  type: 'keyword' | 'intent' | 'repeated_failures';
  keywords: string;
  intents: string;
  after_failures: number;
  action: 'transfer' | 'message';
  message: string;
  destination: string;
}

export interface AgentFormValues {
  name: string;
  description: string;
  business_type: string;
  personality: string;
  system_prompt: string;
  dialect: string;
  voice_id: string;
  greeting: string;
  profile: {
    working_hours: string;
    address: string;
    phone: string;
    services: string;
    pricing: string;
    policies: string;
  };
  faqs: { question: string; answer: string }[];
  working_hours_enabled: boolean;
  working_hours_timezone: string;
  working_hours_days: Record<string, { start: string; end: string }[]>;
  after_hours_mode: 'normal' | 'message' | 'transfer' | 'voicemail';
  after_hours_message: string;
  after_hours_transfer_to: string;
  escalation_rules: EscalationRuleDraft[];
}

const STEPS = [
  { id: 1, title: 'اسم الوكيل', icon: Bot, fields: ['name'] },
  { id: 2, title: 'طبيعة الشركة', icon: Building2, fields: ['business_type'] },
  { id: 3, title: 'شخصية الوكيل', icon: Sparkles, fields: ['system_prompt'] },
  { id: 4, title: 'اللهجة', icon: Languages, fields: ['dialect'] },
  { id: 5, title: 'الصوت', icon: AudioLines, fields: ['voice_id'] },
  { id: 6, title: 'رسالة الترحيب', icon: MessageSquareText, fields: ['greeting'] },
  { id: 7, title: 'معلومات الشركة', icon: Building2, fields: [] },
  { id: 8, title: 'دورة الحياة', icon: Clock, fields: [] },
  { id: 9, title: 'الحفظ والاختبار', icon: CheckCircle2, fields: [] },
];

const PERSONALITY_PROMPTS: Record<string, string> = {
  professional: 'مهني، واثق، مختصر، يستخدم عبارات تعاطف قصيرة عند الحاجة، ولا يبالغ في الود.',
  friendly: 'ودود وقريب من العميل، يستخدم عبارات ترحيب دافئة مثل «هلا وغلا» دون مبالغة.',
  concise: 'عملي جداً، يذهب للهدف مباشرة، جمل قصيرة جداً لا تتجاوز جملة واحدة في الغالب.',
  playful: 'مرح وخفيف الظل مع الحفاظ على الاحترام المهني الكامل.',
};

const BUSINESS_TYPES = [
  { value: 'clinic', label: 'عيادة / مركز طبي', services: 'استشارات عامة، طب أسنان، تنظيف وتبييض، أشعة، تحاليل' },
  { value: 'restaurant', label: 'مطعم / كافيه', services: 'حجز طاولات، توصيل، مناسبات، قائمة الطعام' },
  { value: 'retail', label: 'متجر / تجزئة', services: 'استفسار عن المنتجات، الطلبات، الإرجاع والاستبدال' },
  { value: 'services', label: 'شركة خدمات', services: 'خدمة العملاء، طلب خدمة، متابعة تذاكر' },
  { value: 'realestate', label: 'عقارات', services: 'حجز معاينات، استفسار عن الوحدات، الأسعار' },
  { value: 'other', label: 'أخرى', services: '' },
];

const GREETING_SUGGESTIONS = [
  'هلا وغلا فيك، أنا {name}. كيف أقدر خدمك اليوم؟',
  'السلام عليكم، معك {name} من {company}. وش نقدر نخدمك فيه؟',
  'أهلاً فيك! أنا {name}، جاهز أساعدك في حجوزاتك واستفساراتك.',
];

const DIALECTS = [
  { value: 'saudi', label: 'سعودية عامية (خليجي مهني)', hint: 'الأكثر طبيعية لمكالمات العملاء' },
  { value: 'saudi_formal', label: 'فصحى مبسطة بلمسة سعودية', hint: 'مناسبة للقطاعات الرسمية' },
  { value: 'hijazi', label: 'حجازية', hint: 'قريبة لعملاء الغرب' },
  { value: 'najdi', label: 'نجدية', hint: 'قريبة لعملاء الوسط' },
  { value: 'msa', label: 'فصحى', hint: 'عربية فصحى كاملة' },
];

export default function AgentBuilder({
  organizationName, agent, knowledge, organizationId, editing,
}: {
  organizationName: string;
  agent?: Agent | null;
  knowledge?: KnowledgeData | null;
  organizationId: string;
  editing?: boolean;
}) {
  const navigate = useNavigate();
  const { push } = useToast();
  const [step, setStep] = useState(1);
  const [saving, setSaving] = useState(false);
  const [promptTouched, setPromptTouched] = useState(Boolean(agent?.system_prompt));

  const defaults: AgentFormValues = useMemo(
    () => ({
      name: agent?.name || '',
      description: agent?.description || '',
      business_type: agent?.business_type || 'clinic',
      personality: agent?.personality || 'professional',
      system_prompt: agent?.system_prompt || PERSONALITY_PROMPTS.professional,
      dialect: agent?.dialect || 'saudi',
      voice_id: agent?.voice_id || 'abdullah',
      greeting: agent?.greeting || '',
      profile: {
        working_hours: knowledge?.profile?.working_hours || '',
        address: knowledge?.profile?.address || '',
        phone: knowledge?.profile?.phone || '',
        services: knowledge?.profile?.services || '',
        pricing: knowledge?.profile?.pricing || '',
        policies: knowledge?.profile?.policies || '',
      },
      faqs: (knowledge?.faqs || []).map((f) => ({ question: f.question, answer: f.answer })),
      working_hours_enabled: Boolean(agent?.working_hours?.enabled),
      working_hours_timezone: agent?.working_hours?.timezone || 'Asia/Riyadh',
      working_hours_days: agent?.working_hours?.days || {},
      after_hours_mode: agent?.after_hours_behavior?.mode || 'normal',
      after_hours_message: agent?.after_hours_behavior?.message || '',
      after_hours_transfer_to: agent?.after_hours_behavior?.transfer_to || '',
      escalation_rules: (agent?.escalation_rules || []).map((r) => ({
        type: r.type || 'keyword',
        keywords: (r.keywords || []).join('، '),
        intents: (r.intents || []).join(', '),
        after_failures: r.after_failures || 2,
        action: r.action || 'transfer',
        message: r.message || '',
        destination: r.destination || '',
      })),
    }),
    [agent, knowledge]
  );

  const { register, handleSubmit, watch, setValue, getValues, setError, formState: { errors }, control } = useForm<AgentFormValues>({ defaultValues: defaults });
  const { fields, append, remove } = useFieldArray({ control, name: 'faqs' });

  const values = watch();
  const currentStep = STEPS.find((s) => s.id === step)!;
  const rules = values.escalation_rules || [];
  const updateRule = (index: number, patch: Partial<EscalationRuleDraft>) => {
    setValue('escalation_rules', rules.map((r, i) => (i === index ? { ...r, ...patch } : r)), { shouldDirty: true });
  };
  const appendRule = () => setValue('escalation_rules', [
    ...rules,
    { type: 'keyword', keywords: '', intents: '', after_failures: 2, action: 'transfer', message: '', destination: '' },
  ], { shouldDirty: true });
  const removeRule = (index: number) => setValue('escalation_rules', rules.filter((_, i) => i !== index), { shouldDirty: true });
  const setDayRange = (key: string, start: string, end: string) => {
    const days = { ...(values.working_hours_days || {}) };
    if (!start || !end) delete days[key];
    else days[key] = [{ start, end }];
    setValue('working_hours_days', days, { shouldDirty: true });
  };
  const clearDay = (key: string) => {
    const days = { ...(values.working_hours_days || {}) };
    delete days[key];
    setValue('working_hours_days', days, { shouldDirty: true });
  };

  const goNext = () => {
    const parsed = stepSchemas[step].safeParse(getValues());
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        setError(issue.path[0] as never, { message: issue.message });
      }
      push('أكمل الحقول المطلوبة في هذه الخطوة', 'error');
      return;
    }
    setStep((s) => Math.min(STEPS.length, s + 1));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const goBack = () => {
    setStep((s) => Math.max(1, s - 1));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const autoPrompt = (personality: string) => {
    if (!promptTouched) setValue('system_prompt', PERSONALITY_PROMPTS[personality] || PERSONALITY_PROMPTS.professional);
  };

  const autoServices = (type: string) => {
    const bt = BUSINESS_TYPES.find((b) => b.value === type);
    if (bt && bt.services && !values.profile.services) setValue('profile.services', bt.services);
  };

  const onSubmit = async (form: AgentFormValues) => {
    for (let s = 1; s <= STEPS.length; s++) {
      const parsed = stepSchemas[s].safeParse(form);
      if (!parsed.success) {
        setStep(s);
        push('بعض الخطوات تحتاج إكمالاً قبل الحفظ', 'error');
        return;
      }
    }
    setSaving(true);
    try {
      const payload = {
        id: editing ? agent?.id : undefined,
        name: form.name.trim(),
        description: form.description.trim() || null,
        business_type: form.business_type,
        personality: form.personality,
        system_prompt: form.system_prompt.trim(),
        dialect: form.dialect,
        language: 'ar',
        voice_provider: 'groq',
        voice_id: form.voice_id,
        greeting: form.greeting.trim(),
        status: agent?.status === 'active' ? 'active' : 'draft',
        working_hours: form.working_hours_enabled
          ? { enabled: true, timezone: form.working_hours_timezone || 'Asia/Riyadh', days: form.working_hours_days || {} }
          : null,
        after_hours_behavior: form.after_hours_mode === 'normal'
          ? null
          : { mode: form.after_hours_mode, message: form.after_hours_message || '', transfer_to: form.after_hours_transfer_to || null },
        escalation_rules: (form.escalation_rules || []).map((r, i) => ({
          id: `rule_${i + 1}`,
          enabled: true,
          type: r.type,
          keywords: r.keywords ? r.keywords.split(/[،,\n]/).map((k) => k.trim()).filter(Boolean) : [],
          intents: r.intents ? r.intents.split(/[،,\s]+/).map((k) => k.trim()).filter(Boolean) : [],
          after_failures: Number(r.after_failures) || 2,
          action: r.action,
          message: r.message || '',
          destination: r.destination || null,
        })),
        knowledge: {
          profile: {
            ...form.profile,
            company_name: organizationName,
          },
          faqs: form.faqs.filter((f) => f.question.trim() && f.answer.trim()),
        },
      };
      const saved = editing
        ? await api<Agent>('/api/agents', { method: 'PUT', orgId: organizationId, body: payload })
        : await api<Agent>('/api/agents', { method: 'POST', orgId: organizationId, body: payload });
      push(editing ? 'تم حفظ تعديلات الوكيل' : `تم إنشاء الوكيل «${saved.name}» بنجاح`, 'success');
      navigate(`/app/agents/test?id=${saved.id}`);
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر حفظ الوكيل', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="grid gap-5 lg:grid-cols-[260px_1fr]">
      {/* Steps rail */}
      <Card className="h-fit p-3 lg:sticky lg:top-24">
        <div className="mb-3 px-2 pt-1">
          <p className="text-[12px] font-medium text-text-muted">خطوات الإنشاء</p>
          <p className="mt-0.5 text-[11px] text-text-secondary">{editing ? 'تعديل الوكيل' : 'وكيل جديد'}</p>
        </div>
        <ol className="space-y-1">
          {STEPS.map((s) => {
            const done = s.id < step;
            const active = s.id === step;
            return (
              <li key={s.id}>
                <button
                  type="button"
                  onClick={() => s.id <= step && setStep(s.id)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-start transition',
                    active ? 'bg-brand-500/10 text-brand-300' : done ? 'text-text-main hover:bg-secondary/50' : 'text-text-secondary hover:bg-secondary/40'
                  )}
                >
                  <span className={cn(
                    'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border text-[11px] font-semibold',
                    active ? 'border-brand-500/40 bg-brand-500/15 text-brand-300'
                      : done ? 'border-brand-500/25 bg-brand-500/[0.08] text-brand-400'
                      : 'border-line bg-ink-800 text-text-secondary'
                  )}>
                    {done ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : s.id}
                  </span>
                  <s.icon className="h-4 w-4 opacity-70" />
                  <span className="text-[13px] font-medium">{s.title}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </Card>

      {/* Step content */}
      <div className="min-w-0">
        <Card className="p-6">
          <div className="mb-6 flex items-center gap-3 border-b border-line/60 pb-5">
            <div className="rounded-xl border border-brand-500/25 bg-brand-500/10 p-2.5 text-brand-400">
              <currentStep.icon className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-[16px] font-semibold text-text-main">
                الخطوة {step} من {STEPS.length} — {currentStep.title}
              </h2>
              <p className="mt-0.5 text-[12px] text-text-secondary">{STEP_HINTS[step]}</p>
            </div>
          </div>

          <div className="space-y-5">
            {step === 1 && (
              <>
                <Field label="اسم الوكيل" required error={errors.name?.message} hint="هذا الاسم يظهر في لوحة التحكم ويستخدمه الوكيل عند التعريف بنفسه">
                  <Input {...register('name')} placeholder="مثال: سارة — موظفة الاستقبال" />
                </Field>
                <Field label="وصف مختصر" hint="لمن؟ وماذا يخدم؟ (اختياري لكن يساعدك عند إنشاء عدة وكلاء)">
                  <Textarea {...register('description')} placeholder="مسؤولة الحجوزات والاستفسارات العامة للعيادة" />
                </Field>
              </>
            )}

            {step === 2 && (
              <>
                <Field label="طبيعة نشاط شركتك" required error={errors.business_type?.message}>
                  <Select {...register('business_type', { onChange: (e) => autoServices(e.target.value) })}>
                    {BUSINESS_TYPES.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}
                  </Select>
                </Field>
                <Field label="اسم الشركة كما ينطقه الوكيل" hint="يُستخدم في الترحيب والردود">
                  <Input value={organizationName} disabled />
                </Field>
              </>
            )}

            {step === 3 && (
              <>
                <Field label="نمط الشخصية">
                  <div className="grid gap-2 sm:grid-cols-2">
                    {Object.entries(PERSONALITY_PROMPTS).map(([key, text]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => { setValue('personality', key); autoPrompt(key); }}
                        className={cn(
                          'rounded-xl border p-3.5 text-start transition',
                          values.personality === key
                            ? 'border-brand-500/50 bg-brand-500/[0.07]'
                            : 'border-line bg-ink-900/50 hover:border-line-strong'
                        )}
                      >
                        <p className="text-[13.5px] font-semibold text-text-main">{PERSONALITY_LABELS[key]}</p>
                        <p className="mt-1 text-[11.5px] leading-5 text-text-secondary">{text}</p>
                      </button>
                    ))}
                  </div>
                </Field>
                <Field label="تعليمات الشخصية (System Prompt)" required error={errors.system_prompt?.message} hint="تُولّد تلقائياً حسب النمط — يمكنك تعديلها بحرية">
                  <Textarea
                    {...register('system_prompt', { onChange: () => setPromptTouched(true) })}
                    className="min-h-[120px]"
                    placeholder="مهني، واثق، مختصر…"
                  />
                </Field>
              </>
            )}

            {step === 4 && (
              <Field label="لهجة الرد">
                <div className="space-y-2">
                  {DIALECTS.map((d) => (
                    <button
                      key={d.value}
                      type="button"
                      onClick={() => setValue('dialect', d.value)}
                      className={cn(
                        'flex w-full items-center justify-between rounded-xl border p-3.5 text-start transition',
                        values.dialect === d.value
                          ? 'border-brand-500/50 bg-brand-500/[0.07]'
                          : 'border-line bg-ink-900/50 hover:border-line-strong'
                      )}
                    >
                      <div>
                        <p className="text-[13.5px] font-medium text-text-main">{d.label}</p>
                        <p className="mt-0.5 text-[11px] text-text-secondary">{d.hint}</p>
                      </div>
                      {values.dialect === d.value && <Check className="h-4 w-4 text-brand-400" />}
                    </button>
                  ))}
                </div>
              </Field>
            )}

            {step === 5 && <VoicePicker value={values.voice_id} onChange={(v) => setValue('voice_id', v)} />}

            {step === 6 && (
              <>
                <Field label="رسالة الترحيب" required error={errors.greeting?.message} hint="أول ما يسمعه المتصل عند الرد — اجعلها قصيرة وودودة">
                  <Textarea {...register('greeting')} placeholder="هلا وغلا فيك، أنا سارة من عيادة النخبة. كيف أقدر خدمك اليوم؟" />
                </Field>
                <div>
                  <p className="mb-2 text-[12px] text-text-secondary">اقتراحات جاهزة (اضغط للاستخدام):</p>
                  <div className="space-y-2">
                    {GREETING_SUGGESTIONS.map((g, i) => {
                      const text = g.replace('{name}', values.name || 'الوكيل').replace('{company}', organizationName);
                      return (
                        <button
                          key={i}
                          type="button"
                          onClick={() => setValue('greeting', text)}
                          className="block w-full rounded-xl border border-line bg-ink-900/50 px-4 py-3 text-start text-[13px] leading-6 text-text-main transition hover:border-brand-500/30 hover:text-text-main"
                        >
                          «{text}»
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}

            {step === 7 && (
              <div className="space-y-5">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="ساعات العمل" hint="مثال: من الأحد للخميس 9 صباحاً حتى 9 مساءً">
                    <Input {...register('profile.working_hours')} placeholder="الأحد–الخميس 9ص–9م، السبت 10ص–6م" />
                  </Field>
                  <Field label="جوال الشركة">
                    <Input {...register('profile.phone')} dir="ltr" placeholder="0112345678" />
                  </Field>
                </div>
                <Field label="العنوان" hint="يستخدمه الوكيل عند سؤال العميل عن الموقع">
                  <Input {...register('profile.address')} placeholder="الرياض — حي النرجس، طريق الملك عبدالعزيز" />
                </Field>
                <Field label="الخدمات" hint="اكتب الخدمات مفصولة بفواصل">
                  <Textarea {...register('profile.services')} placeholder="استشارات عامة، طب أسنان، تنظيف وتبييض، أشعة" />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="الأسعار" hint="المعلن منها فقط — الوكيل لا يختلق أسعاراً">
                    <Textarea {...register('profile.pricing')} placeholder="الكشف 150 ر.س، تنظيف الأسنان 400 ر.س" />
                  </Field>
                  <Field label="السياسات" hint="سياسة الإلغاء، التعديل، الضمان…">
                    <Textarea {...register('profile.policies')} placeholder="إلغاء الموعد قبل 4 ساعات بدون رسوم" />
                  </Field>
                </div>

                <div className="rounded-xl border border-line/70 bg-ink-900/40 p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <div>
                      <p className="text-[13.5px] font-semibold text-text-main">الأسئلة الشائعة</p>
                      <p className="text-[11px] text-text-secondary">أسئلة/أجوبة دقيقة يجيب منها الوكيل — لا يختلق معلومة غير موجودة</p>
                    </div>
                    <Button type="button" variant="outline" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => append({ question: '', answer: '' })}>
                      إضافة سؤال
                    </Button>
                  </div>
                  {fields.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-line p-4 text-center text-[12px] text-text-secondary">
                      لا توجد أسئلة بعد — أضف الأسئلة التي تتكرر من عملائك
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {fields.map((field, index) => (
                        <div key={field.id} className="rounded-xl border border-line/70 bg-ink-850/60 p-3.5">
                          <div className="mb-2 flex items-center justify-between">
                            <span className="font-mono text-[10px] text-text-secondary">سؤال #{index + 1}</span>
                            <button type="button" onClick={() => remove(index)} className="text-text-secondary transition hover:text-red-400">
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                          <Input {...register(`faqs.${index}.question`)} placeholder="السؤال — مثال: هل تقبلون تأمين بوبا؟" className="mb-2" />
                          <Textarea {...register(`faqs.${index}.answer`)} placeholder="الجواب — مثال: نعم، بوبا من الشركات المعتمدة عندنا مع تغطية 80%" />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {step === 8 && (
              <div className="space-y-5">
                <div className="rounded-xl border border-line/70 bg-ink-900/40 p-4">
                  <div className="mb-3 flex items-center justify-between gap-3">
                    <div>
                      <p className="text-[13.5px] font-semibold text-text-main">ساعات العمل</p>
                      <p className="text-[11px] text-text-secondary">خارجها يتبع الوكيل السلوك البديل أدناه</p>
                    </div>
                    <Switch checked={Boolean(values.working_hours_enabled)} onChange={(v) => setValue('working_hours_enabled', v, { shouldDirty: true })} />
                  </div>
                  {values.working_hours_enabled && (
                    <>
                      <Field label="المنطقة الزمنية">
                        <Input dir="ltr" {...register('working_hours_timezone')} placeholder="Asia/Riyadh" />
                      </Field>
                      <div className="mt-3 space-y-2">
                        {DAYS.map((d) => {
                          const range = (values.working_hours_days || {})[d.key]?.[0];
                          return (
                            <div key={d.key} className="flex items-center gap-2">
                              <span className="w-16 text-[12px] text-text-secondary">{d.label}</span>
                              <Input type="time" value={range?.start || ''} onChange={(e) => setDayRange(d.key, e.target.value, range?.end || '18:00')} className="w-28" />
                              <span className="text-text-muted">—</span>
                              <Input type="time" value={range?.end || ''} onChange={(e) => setDayRange(d.key, range?.start || '09:00', e.target.value)} className="w-28" />
                              {range && (
                                <button type="button" onClick={() => clearDay(d.key)} className="text-text-secondary transition hover:text-red-400" aria-label="مسح اليوم">
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}
                </div>

                <div className="space-y-3 rounded-xl border border-line/70 bg-ink-900/40 p-4">
                  <p className="text-[13.5px] font-semibold text-text-main">السلوك خارج ساعات العمل</p>
                  <Field label="الوضع">
                    <Select {...register('after_hours_mode')}>
                      <option value="normal">يعمل كالمعتاد (بلا تغيير)</option>
                      <option value="message">رسالة فقط</option>
                      <option value="transfer">رسالة ثم تحويل لموظف</option>
                      <option value="voicemail">رسالة تسجيل رسالة</option>
                    </Select>
                  </Field>
                  {values.after_hours_mode !== 'normal' && (
                    <>
                      <Field label="نص الرسالة" hint="اتركه فارغاً لاستخدام الرسالة الافتراضية">
                        <Textarea {...register('after_hours_message')} placeholder="حالياً خارج ساعات العمل، يرجى التواصل معنا خلال ساعات الدوام." />
                      </Field>
                      {values.after_hours_mode === 'transfer' && (
                        <Field label="رقم/معرّف جهة التحويل (اختياري)" hint="من أرقام التحويل المصرّح بها في الإعدادات">
                          <Input dir="ltr" {...register('after_hours_transfer_to')} placeholder="0555123456" />
                        </Field>
                      )}
                    </>
                  )}
                </div>

                <div className="rounded-xl border border-line/70 bg-ink-900/40 p-4">
                  <div className="mb-3 flex items-center justify-between gap-3">
                    <div>
                      <p className="text-[13.5px] font-semibold text-text-main">قواعد التصعيد</p>
                      <p className="text-[11px] text-text-secondary">كلمات مفتاحية أو نية أو تكرار عدم الفهم ← تحويل أو رسالة</p>
                    </div>
                    <Button type="button" variant="outline" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={appendRule}>
                      إضافة قاعدة
                    </Button>
                  </div>
                  {rules.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-line p-4 text-center text-[12px] text-text-secondary">لا قواعد بعد</p>
                  ) : (
                    <div className="space-y-3">
                      {rules.map((rule, index) => (
                        <div key={index} className="space-y-2 rounded-xl border border-line/70 bg-ink-850/60 p-3.5">
                          <div className="flex items-center justify-between">
                            <span className="font-mono text-[10px] text-text-secondary">قاعدة #{index + 1}</span>
                            <button type="button" onClick={() => removeRule(index)} className="text-text-secondary transition hover:text-red-400" aria-label="حذف القاعدة">
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                          <div className="grid gap-2 sm:grid-cols-2">
                            <Select value={rule.type} onChange={(e) => updateRule(index, { type: e.target.value as EscalationRuleDraft['type'] })}>
                              <option value="keyword">كلمات مفتاحية</option>
                              <option value="intent">نية (intent)</option>
                              <option value="repeated_failures">تكرار عدم الفهم</option>
                            </Select>
                            <Select value={rule.action} onChange={(e) => updateRule(index, { action: e.target.value as EscalationRuleDraft['action'] })}>
                              <option value="transfer">تحويل لموظف</option>
                              <option value="message">رسالة فقط</option>
                            </Select>
                          </div>
                          {rule.type === 'keyword' && (
                            <Input value={rule.keywords} onChange={(e) => updateRule(index, { keywords: e.target.value })} placeholder="كلمات مفصولة بفاصلة: شكوى، مدير، موظف" />
                          )}
                          {rule.type === 'intent' && (
                            <Input dir="ltr" value={rule.intents} onChange={(e) => updateRule(index, { intents: e.target.value })} placeholder="transfer, complaint" />
                          )}
                          {rule.type === 'repeated_failures' && (
                            <Field label="بعد كم رد غير مفهوم؟">
                              <Input type="number" min={1} max={10} value={rule.after_failures} onChange={(e) => updateRule(index, { after_failures: Number(e.target.value) || 2 })} />
                            </Field>
                          )}
                          <Input value={rule.message} onChange={(e) => updateRule(index, { message: e.target.value })} placeholder="رسالة الرد (اختياري)" />
                          {rule.action === 'transfer' && (
                            <Input dir="ltr" value={rule.destination} onChange={(e) => updateRule(index, { destination: e.target.value })} placeholder="رقم جهة التحويل (اختياري)" />
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {step === 9 && <ReviewStep values={values} organizationName={organizationName} />}
          </div>

          <div className="mt-8 flex items-center justify-between gap-3 border-t border-line/60 pt-5">
            <Button type="button" variant="ghost" onClick={goBack} disabled={step === 1}>
              السابق
            </Button>
            <div className="flex items-center gap-2">
              {step < STEPS.length ? (
                <Button type="button" onClick={goNext}>التالي</Button>
              ) : (
                <Button type="submit" loading={saving} icon={<Save className="h-4 w-4" />}>
                  {editing ? 'حفظ التعديلات' : 'حفظ الوكيل وابدأ الاختبار'}
                </Button>
              )}
            </div>
          </div>
        </Card>
      </div>
    </form>
  );
}

const STEP_HINTS: Record<number, string> = {
  1: 'من هو الوكيل؟ اسمه ووصفه في مساحة عملك',
  2: 'مجال شركتك يساعدنا على توليد شخصية مناسبة تلقائياً',
  3: 'كيف يتكلم وكيلك؟ اختر نمطاً جاهزاً أو اكتب تعليماتك الخاصة',
  4: 'اللهجة التي يرد بها الوكيل على عملائك',
  5: 'اختر صوتاً من أصوات Groq Orpheus السعودية الستة',
  6: 'أول جملة يسمعها المتصل — الأهم في انطباع المكالمة',
  7: 'معلومات شركتك: كل ما يحتاجه الوكيل للإجابة بدقة دون اختلاق',
  8: 'ساعات العمل والسلوك خارجها وقواعد التصعيد — يقرأها المحرك في كل مكالمة',
  9: 'راجع كل شيء ثم احفظ — بعدها تختبر الوكيل مباشرة من المتصفح',
};

const PERSONALITY_LABELS: Record<string, string> = {
  professional: 'مهني رسمي',
  friendly: 'ودود دافئ',
  concise: 'عملي مختصر',
  playful: 'مرح خفيف',
};

function ReviewStep({ values, organizationName }: { values: AgentFormValues; organizationName: string }) {
  const rows: { label: string; value: string }[] = [
    { label: 'الاسم', value: values.name || '—' },
    { label: 'طبيعة النشاط', value: BUSINESS_TYPES.find((b) => b.value === values.business_type)?.label || '—' },
    { label: 'الشخصية', value: PERSONALITY_LABELS[values.personality] || '—' },
    { label: 'اللهجة', value: DIALECTS.find((d) => d.value === values.dialect)?.label || '—' },
    { label: 'الصوت', value: values.voice_id },
    { label: 'الترحيب', value: values.greeting || '—' },
    { label: 'ساعات العمل', value: values.profile.working_hours || '—' },
    { label: 'الخدمات', value: values.profile.services || '—' },
    { label: 'الأسعار', value: values.profile.pricing || '—' },
    { label: 'عدد الأسئلة الشائعة', value: String(values.faqs.filter((f) => f.question && f.answer).length) },
    { label: 'ساعات العمل', value: values.working_hours_enabled ? `مفعّلة (${Object.keys(values.working_hours_days || {}).length} أيام)` : 'غير محددة — يعمل دائماً' },
    { label: 'السلوك خارج الدوام', value: { normal: 'يعمل كالمعتاد', message: 'رسالة فقط', transfer: 'رسالة ثم تحويل', voicemail: 'تسجيل رسالة' }[values.after_hours_mode] || '—' },
    { label: 'قواعد التصعيد', value: String((values.escalation_rules || []).length) },
  ];
  return (
    <div>
      <div className="mb-4 flex items-center gap-3 rounded-xl border border-brand-500/20 bg-brand-500/[0.05] p-4">
        <Bot className="h-8 w-8 text-brand-400" />
        <div>
          <p className="text-[14px] font-semibold text-text-main">{values.name || 'وكيل جديد'} — {organizationName}</p>
          <p className="text-[12px] text-text-secondary">جاهز للحفظ. بعد الحفظ سينقلك مباشرة لاختبار المكالمة من المتصفح.</p>
        </div>
      </div>
      <dl className="divide-y divide-line/50 overflow-hidden rounded-xl border border-line/70">
        {rows.map((row) => (
          <div key={row.label} className="grid grid-cols-[160px_1fr] gap-3 bg-ink-900/40 px-4 py-3 text-[13px]">
            <dt className="text-text-secondary">{row.label}</dt>
            <dd className="text-text-main">{row.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
