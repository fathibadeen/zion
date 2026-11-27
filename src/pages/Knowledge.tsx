import { useEffect, useState } from 'react';
import { BookOpen, FileUp, Plus, Save, Trash2 } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { useToast } from '../contexts/ToastContext';
import { useKnowledge } from '../hooks/queries';
import { Badge, Button, Card, CardHeader, Field, Input, Skeleton, Textarea } from '../components/ui';
import { ErrorState, PageHeader } from '../components/bits';

interface FaqDraft {
  question: string;
  answer: string;
}

export default function Knowledge() {
  const { activeOrg } = useOrg();
  const { data, isLoading, isError, error, refetch } = useKnowledge(activeOrg?.id);
  const { push } = useToast();
  const queryClient = useQueryClient();

  const [profile, setProfile] = useState({
    company_name: '', working_hours: '', address: '', phone: '', services: '', pricing: '', policies: '',
  });
  const [faqs, setFaqs] = useState<FaqDraft[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (data) {
      setProfile({
        company_name: data.profile?.company_name || activeOrg?.name || '',
        working_hours: data.profile?.working_hours || '',
        address: data.profile?.address || '',
        phone: data.profile?.phone || '',
        services: data.profile?.services || '',
        pricing: data.profile?.pricing || '',
        policies: data.profile?.policies || '',
      });
      setFaqs((data.faqs || []).map((f) => ({ question: f.question, answer: f.answer })));
      setDirty(false);
    }
  }, [data, activeOrg?.name]);

  const setProfileField = (key: keyof typeof profile) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setProfile((prev) => ({ ...prev, [key]: e.target.value }));
    setDirty(true);
  };

  const save = async () => {
    if (!activeOrg) return;
    if (profile.working_hours.trim().length < 3) { push('ساعات العمل مهمة — اكتبها ليجيب الوكيل بدقة', 'error'); return; }
    setSaving(true);
    try {
      await api('/api/knowledge', {
        method: 'PUT',
        orgId: activeOrg.id,
        body: { profile, faqs: faqs.filter((f) => f.question.trim() && f.answer.trim()) },
      });
      push('تم حفظ معرفة الشركة — الوكيل يستخدمها فوراً في الردود', 'success');
      setDirty(false);
      queryClient.invalidateQueries({ queryKey: ['knowledge'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر حفظ المعرفة', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (isError) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  return (
    <div>
      <PageHeader
        title="معرفة الشركة"
        description="كل ما يعرفه وكيلك عن شركتك — لا يختلق معلومة غير موجودة هنا، بل يعرض التحويل لموظف."
        actions={
          <Button onClick={save} loading={saving} disabled={!dirty} icon={<Save className="h-4 w-4" />}>
            {dirty ? 'حفظ التغييرات' : 'محفوظ'}
          </Button>
        }
      />

      {isLoading || !data ? (
        <div className="grid gap-4 lg:grid-cols-2">{Array.from({ length: 2 }).map((_, i) => <Skeleton key={i} className="h-[420px]" />)}</div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader
              title="معلومات الشركة"
              subtitle="الأساس الذي يبني عليه الوكيل كل روده"
              icon={<BookOpen className="h-5 w-5" />}
              action={dirty ? <Badge tone="amber">تغييرات غير محفوظة</Badge> : <Badge tone="brand">متزامن</Badge>}
            />
            <div className="space-y-4 px-5 py-5">
              <Field label="اسم الشركة">
                <Input value={profile.company_name} disabled />
              </Field>
              <Field label="ساعات العمل" hint="أهم حقل — أكثر سؤال يتكرر">
                <Input value={profile.working_hours} onChange={setProfileField('working_hours')} placeholder="الأحد–الخميس 9ص–9م، السبت 10ص–6م" />
              </Field>
              <Field label="العنوان">
                <Input value={profile.address} onChange={setProfileField('address')} placeholder="الرياض — حي النرجس" />
              </Field>
              <Field label="جوال الشركة">
                <Input dir="ltr" value={profile.phone} onChange={setProfileField('phone')} placeholder="0112345678" />
              </Field>
              <Field label="الخدمات" hint="مفصولة بفواصل">
                <Textarea value={profile.services} onChange={setProfileField('services')} placeholder="استشارات عامة، طب أسنان، تنظيف…" />
              </Field>
              <Field label="الأسعار" hint="الأسعار المعلنة فقط">
                <Textarea value={profile.pricing} onChange={setProfileField('pricing')} placeholder="الكشف 150 ر.س…" />
              </Field>
              <Field label="السياسات">
                <Textarea value={profile.policies} onChange={setProfileField('policies')} placeholder="إلغاء الموعد قبل 4 ساعات بدون رسوم…" />
              </Field>
            </div>
          </Card>

          <Card className="h-fit">
            <CardHeader
              title="الأسئلة الشائعة"
              subtitle="أسئلة/أجوبة دقيقة — تُسترجع في الردود تلقائياً"
              icon={<FileUp className="h-5 w-5" />}
              action={
                <Button variant="outline" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => { setFaqs((prev) => [...prev, { question: '', answer: '' }]); setDirty(true); }}>
                  إضافة
                </Button>
              }
            />
            <div className="space-y-3 px-5 py-5">
              {faqs.length === 0 && (
                <p className="rounded-xl border border-dashed border-line p-5 text-center text-[12.5px] leading-6 text-text-secondary">
                  أضف الأسئلة التي تتكرر من عملائك — كل سؤال بجوابه الدقيق يجعل الوكيل أدق.
                </p>
              )}
              {faqs.map((faq, index) => (
                <div key={index} className="rounded-xl border border-line/70 bg-ink-900/50 p-3.5">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="font-mono text-[10px] text-text-secondary">سؤال #{index + 1}</span>
                    <button
                      onClick={() => { setFaqs((prev) => prev.filter((_, i) => i !== index)); setDirty(true); }}
                      className="text-text-secondary transition hover:text-red-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                  <Input
                    value={faq.question}
                    onChange={(e) => { setFaqs((prev) => prev.map((f, i) => (i === index ? { ...f, question: e.target.value } : f))); setDirty(true); }}
                    placeholder="هل تقبلون تأمين بوبا؟"
                    className="mb-2"
                  />
                  <Textarea
                    value={faq.answer}
                    onChange={(e) => { setFaqs((prev) => prev.map((f, i) => (i === index ? { ...f, answer: e.target.value } : f))); setDirty(true); }}
                    placeholder="نعم، بوبا من الشركات المعتمدة عندنا مع تغطية 80% للفحوصات."
                  />
                </div>
              ))}
              <div className="rounded-xl border border-line/60 bg-secondary/40 p-3.5 text-[11.5px] leading-6 text-text-secondary">
                <p className="mb-1 font-medium text-text-muted">قريباً في إصدارات لاحقة</p>
                رفع ملفات PDF وWord مع تقطيعها وRAG متقدم — بنية الجداول (knowledge_documents + knowledge_chunks) جاهزة لذلك دون إعادة بناء.
              </div>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
