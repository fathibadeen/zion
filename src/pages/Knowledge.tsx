import { useEffect, useRef, useState } from 'react';
import { BookOpen, FileText, FileUp, Globe, Link2, Loader2, Plus, Save, Trash2, Upload } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { useToast } from '../contexts/ToastContext';
import { useKnowledge } from '../hooks/queries';
import { Badge, Button, Card, CardHeader, Field, Input, Skeleton, Textarea } from '../components/ui';
import { ErrorState, PageHeader } from '../components/bits';
import type { KnowledgeDocument } from '../types';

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
  const [webUrl, setWebUrl] = useState('');
  const [importing, setImporting] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const webPages = data?.web_pages || [];

  // مستندات المعرفة (RAG): رفع ملف نصي أو لصق نص → تقسيم + تضمين + بحث دلالي
  const [docTitle, setDocTitle] = useState('');
  const [docText, setDocText] = useState('');
  const [docFile, setDocFile] = useState<File | null>(null);
  const [uploadingDoc, setUploadingDoc] = useState(false);
  const [removingDocId, setRemovingDocId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const docsQuery = useQuery<{ documents: KnowledgeDocument[]; embedding_configured: boolean; embedding_model: string | null; supported: string }>({
    queryKey: ['knowledge-documents', activeOrg?.id],
    queryFn: () => api('/api/knowledge-documents', { orgId: activeOrg?.id }),
    enabled: Boolean(activeOrg?.id),
  });
  const documents = docsQuery.data?.documents || [];

  const uploadDocument = async () => {
    if (!activeOrg) return;
    let text = docText.trim();
    let filename = docTitle.trim() || 'document.txt';
    let mime = 'text/plain';
    if (docFile) {
      if (docFile.size > 1_500_000) { push('حجم الملف أكبر من 1.5MB — قسّمه أو ألصق جزءاً منه', 'error'); return; }
      text = await docFile.text();
      filename = docFile.name;
      mime = docFile.type || 'text/plain';
    }
    if (text.length < 20) { push('ألصق نصاً أطول أو اختر ملفاً نصياً', 'error'); return; }
    setUploadingDoc(true);
    try {
      const res = await api<{ document: { title: string; chunks: number; embedded: boolean } }>('/api/knowledge-documents', {
        method: 'POST',
        orgId: activeOrg.id,
        body: { title: docTitle.trim() || filename, filename, mime_type: mime, text },
      });
      push(
        res.document.embedded
          ? `تم رفع «${res.document.title}» — ${res.document.chunks} مقطعاً مع بحث دلالي`
          : `تم رفع «${res.document.title}» — ${res.document.chunks} مقطعاً (بحث نصي؛ أضف مزود تضمين للبحث الدلالي)`,
        'success',
      );
      setDocTitle(''); setDocText(''); setDocFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      queryClient.invalidateQueries({ queryKey: ['knowledge-documents'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر رفع المستند', 'error');
    } finally {
      setUploadingDoc(false);
    }
  };

  const removeDocument = async (id: string) => {
    if (!activeOrg) return;
    setRemovingDocId(id);
    try {
      await api(`/api/knowledge-documents?id=${encodeURIComponent(id)}`, { method: 'DELETE', orgId: activeOrg.id });
      push('تم حذف المستند ومقاطعه', 'success');
      queryClient.invalidateQueries({ queryKey: ['knowledge-documents'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر حذف المستند', 'error');
    } finally {
      setRemovingDocId(null);
    }
  };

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

  const importWebsite = async () => {
    if (!activeOrg) return;
    const value = webUrl.trim();
    if (!value) { push('اكتب رابط الصفحة أولاً', 'error'); return; }
    setImporting(true);
    try {
      const result = await api<{ source: { title: string; chunks: number } }>('/api/knowledge-website', {
        method: 'POST',
        orgId: activeOrg.id,
        body: { url: value },
      });
      push(`تم سحب ${result.source.chunks} مقطع من «${result.source.title}» — الوكيل يستخدمها الآن`, 'success');
      setWebUrl('');
      queryClient.invalidateQueries({ queryKey: ['knowledge'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر سحب معلومات الرابط', 'error');
    } finally {
      setImporting(false);
    }
  };

  const removeWebsite = async (id: string) => {
    if (!activeOrg) return;
    setRemovingId(id);
    try {
      await api(`/api/knowledge-website?id=${encodeURIComponent(id)}`, { method: 'DELETE', orgId: activeOrg.id });
      push('تم حذف مصدر الموقع من معرفة الوكيل', 'success');
      queryClient.invalidateQueries({ queryKey: ['knowledge'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر حذف المصدر', 'error');
    } finally {
      setRemovingId(null);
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
        <div className="space-y-4">
          <Card>
            <CardHeader
              title="معلومات من موقعك أو رابط"
              subtitle="ألصق رابط صفحة عامة (خدمات، أسعار، أسئلة شائعة) — نسحب النص ونستخدمه في مكالمات الوكيل وواتساب"
              icon={<Globe className="h-5 w-5" />}
              action={webPages.length ? <Badge tone="brand">{webPages.length} مصدر</Badge> : null}
            />
            <div className="space-y-3 px-5 py-5">
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  dir="ltr"
                  value={webUrl}
                  onChange={(e) => setWebUrl(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') importWebsite(); }}
                  placeholder="https://example.com/services"
                />
                <Button onClick={importWebsite} loading={importing} icon={<Link2 className="h-4 w-4" />}>
                  سحب المعلومات
                </Button>
              </div>

              {webPages.length === 0 ? (
                <p className="rounded-xl border border-dashed border-line p-4 text-center text-[12px] leading-6 text-text-secondary">
                  لا توجد مصادر مواقع بعد. الصفحة الواحدة تُحفظ كمقاطع يستخدمها الوكيل في الردود — بلا اختلاق معلومات.
                </p>
              ) : (
                <ul className="space-y-2">
                  {webPages.map((page) => (
                    <li key={page.id} className="flex items-start justify-between gap-3 rounded-xl border border-line/70 bg-ink-900/50 p-3">
                      <div className="min-w-0">
                        <p className="truncate text-[12.5px] font-medium text-text-primary">{page.title}</p>
                        <p dir="ltr" className="truncate font-mono text-[10.5px] text-text-secondary">{page.url}</p>
                      </div>
                      <button
                        onClick={() => removeWebsite(page.id)}
                        disabled={removingId === page.id}
                        aria-label="حذف المصدر"
                        className="shrink-0 text-text-secondary transition hover:text-red-400 disabled:opacity-60"
                      >
                        {removingId === page.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-[11px] leading-5 text-text-secondary">
                نقرأ الصفحات العامة فقط، بلا تسجيل دخول، وبحد 10 روابط في الدقيقة. الصفحات المحمية أو التي تعتمد على JavaScript لعرض محتواها قد تُرجع نصاً قليلاً.
              </p>
            </div>
          </Card>

          <Card>
            <CardHeader
              title="مستندات المعرفة (بحث دلالي)"
              subtitle="ارفع ملفاً نصياً أو ألصق محتوى — يُقسَّم إلى مقاطع ويُسترجع منه أفضل ما يطابق سؤال المتصل فقط"
              icon={<FileText className="h-5 w-5" />}
              action={documents.length ? <Badge tone="brand">{documents.length} مستند</Badge> : null}
            />
            <div className="space-y-3 px-5 py-5">
              <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                <Input value={docTitle} onChange={(e) => setDocTitle(e.target.value)} placeholder="عنوان المستند (مثال: سياسة التأمين)" />
                <div className="flex items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".txt,.md,.markdown,.csv,.tsv,.json,.html,.htm,.xml,.log"
                    onChange={(e) => setDocFile(e.target.files?.[0] || null)}
                    className="hidden"
                    id="knowledge-doc-file"
                  />
                  <Button type="button" variant="outline" onClick={() => fileInputRef.current?.click()} icon={<Upload className="h-4 w-4" />}>
                    {docFile ? docFile.name.slice(0, 24) : 'اختيار ملف نصي'}
                  </Button>
                </div>
              </div>
              <Textarea
                value={docText}
                onChange={(e) => setDocText(e.target.value)}
                placeholder="أو ألصق نص المستند هنا (سياسات، خدمات، تفاصيل أسعار، إجراءات…) — يُقسَّم تلقائياً إلى مقاطع"
                className="min-h-[110px]"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] leading-5 text-text-secondary">
                  الملفات المدعومة: {docsQuery.data?.supported || 'txt, md, csv, json, html'} · الحد 400 ألف حرف.
                  {docsQuery.data?.embedding_configured
                    ? ` التضمين الدلالي مفعّل (${docsQuery.data.embedding_model || 'embeddings'}).`
                    : ' التضمين الدلالي غير مهيّأ حالياً — البحث يعمل بالترتيب المعجمي العربي.'}
                </p>
                <Button onClick={uploadDocument} loading={uploadingDoc} icon={<FileUp className="h-4 w-4" />}>
                  رفع المستند
                </Button>
              </div>
              {documents.length > 0 && (
                <ul className="space-y-2">
                  {documents.map((doc) => (
                    <li key={doc.id} className="flex items-start justify-between gap-3 rounded-xl border border-line/70 bg-ink-900/50 p-3">
                      <div className="min-w-0">
                        <p className="truncate text-[12.5px] font-medium text-text-primary">{doc.title}</p>
                        <p className="truncate text-[10.5px] text-text-secondary">
                          {doc.filename || 'مستند'}{doc.chunk_count ? ` · ${doc.chunk_count} مقطع` : ''}{doc.size_bytes ? ` · ${Math.round(doc.size_bytes / 1024)}KB` : ''}
                        </p>
                      </div>
                      <button
                        onClick={() => removeDocument(doc.id)}
                        disabled={removingDocId === doc.id}
                        aria-label="حذف المستند"
                        className="shrink-0 text-text-secondary transition hover:text-red-400 disabled:opacity-60"
                      >
                        {removingDocId === doc.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Card>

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
                <p className="mb-1 font-medium text-text-muted">ملفات PDF وWord</p>
                تحتاج هذه الملفات استخراج نص خارجي — حوّلها إلى نص (txt/md) وارفعها من بطاقة «مستندات المعرفة» أعلاه، أو ألصق محتواها مباشرة.
              </div>
            </div>
          </Card>
          </div>
        </div>
      )}
    </div>
  );
}
