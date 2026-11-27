import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Activity, BarChart3, Bot, Coins, Cpu, KeyRound, Mic2, Plus, Server, ShieldCheck, TestTube2, Trash2,
} from 'lucide-react';
import { api } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { useAdmin, useAdminStaff } from '../hooks';
import {
  ABadge, AButton, ACard, ACardHeader, AEmpty, AField, AInput, AModal, APagination,
  ASelect, ASkeleton, ATable, AError, APageHeader, AKpi, ASwitch,
} from '../ui';
import { fmtCost, fmtCompact, fmtDayLabel, fmtNum } from '../../lib/format';
import { LightBarChart, LightHBars } from '../ui';

/* ============================== مركز تكاليف الذكاء الاصطناعي ============================== */

interface CostsData {
  days: number;
  summary: { total_cost: number; daily_cost_today: number; monthly_cost: number; avg_cost_per_call: number; avg_cost_per_minute: number; calls: number; minutes: number };
  providers: {
    stt: { requests: number; minutes: number; cost: number; failure_rate: number };
    tts: { requests: number; characters: number; cost: number; failure_rate: number };
    llm: { model: string; requests: number; tokens: number; cost: number };
  };
  by_provider: { provider: string; cost: number; requests: number; types: string[] }[];
  by_organization: { organization_id: string; name: string; cost: number; stt_minutes: number; tts_characters: number; llm_tokens: number; telephony_minutes: number; calls: number }[];
  by_day: { date: string; cost: number }[];
  top_calls: { call_id: string; organization_name: string; duration_seconds: number; cost: number }[];
  rates: { unit_costs: Record<string, number>; note: string };
}

export function AdminCosts() {
  const [days, setDays] = useState(30);
  const { data, isLoading, isError, error, refetch } = useAdmin<CostsData>('/api/admin/costs', { days });

  if (isError) return <AError message={(error as Error).message} onRetry={refetch} />;

  return (
    <div>
      <APageHeader
        title="مركز تكاليف الذكاء الاصطناعي AI Cost Center"
        description="استهلاك Groq Orpheus (TTS) وWhisper (STT) وLLM والاتصالات لكل شركة وكل مكالمة — محسوب من سجلات استخدام فعلية بأسعار المزودين المهيأة."
        actions={
          <div className="w-32"><ASelect value={String(days)} onChange={(e) => setDays(Number(e.target.value))}>
            <option value="7">آخر 7 أيام</option><option value="14">آخر 14 يوم</option><option value="30">آخر 30 يوم</option>
          </ASelect></div>
        }
      />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
        {isLoading || !data ? Array.from({ length: 6 }).map((_, i) => <ASkeleton key={i} className="h-[100px]" />) : (
          <>
            <AKpi title="تكلفة التشغيل (الفترة)" value={fmtCost(data.summary.total_cost)} sub={`${fmtNum(data.summary.calls)} مكالمة`} icon={<Coins className="h-5 w-5" />} />
            <AKpi title="تكلفة اليوم" value={fmtCost(data.summary.daily_cost_today)} sub="تشغيل حقيقي" icon={<Activity className="h-5 w-5" />} tone="teal" />
            <AKpi title="تكلفة الشهر" value={fmtCost(data.summary.monthly_cost)} sub="تراكمية" icon={<BarChart3 className="h-5 w-5" />} tone="violet" />
            <AKpi title="متوسط تكلفة المكالمة" value={fmtCost(data.summary.avg_cost_per_call)} sub="من السجلات" icon={<Coins className="h-5 w-5" />} tone="slate" />
            <AKpi title="متوسط تكلفة الدقيقة" value={fmtCost(data.summary.avg_cost_per_minute)} sub={`${fmtNum(data.summary.minutes)} دقيقة`} icon={<Mic2 className="h-5 w-5" />} tone="teal" />
            <AKpi title="إجمالي الدقائق" value={fmtNum(data.summary.minutes)} sub="صوت معالج" icon={<Activity className="h-5 w-5" />} tone="emerald" />
          </>
        )}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <ACard>
          <ACardHeader title="STT — Groq Whisper" subtitle="طلبات، دقائق، تكلفة" icon={<Mic2 className="h-5 w-5" />} />
          <div className="space-y-2 px-5 py-4">
            {isLoading || !data ? <ASkeleton className="h-24" /> : (
              <>
                <Row l="الطلبات" v={fmtNum(data.providers.stt.requests)} />
                <Row l="الدقائق" v={fmtNum(data.providers.stt.minutes)} />
                <Row l="التكلفة" v={fmtCost(data.providers.stt.cost)} tone="emerald" />
                <Row l="معدل الفشل" v={`${data.providers.stt.failure_rate}%`} />
                <p className="text-[10.5px] leading-5 text-slate-400">النموذج: whisper-large-v3-turbo — 0.04$/ساعة</p>
              </>
            )}
          </div>
        </ACard>
        <ACard>
          <ACardHeader title="TTS — Groq Orpheus" subtitle="أحرف، طلبات، تكلفة" icon={<Bot className="h-5 w-5" />} />
          <div className="space-y-2 px-5 py-4">
            {isLoading || !data ? <ASkeleton className="h-24" /> : (
              <>
                <Row l="الطلبات" v={fmtNum(data.providers.tts.requests)} />
                <Row l="الأحرف" v={fmtNum(data.providers.tts.characters)} />
                <Row l="التكلفة" v={fmtCost(data.providers.tts.cost)} tone="emerald" />
                <Row l="معدل الفشل" v={`${data.providers.tts.failure_rate}%`} />
                <p className="text-[10.5px] leading-5 text-slate-400">النموذج: canopylabs/orpheus-arabic-saudi — 40$/مليون حرف</p>
              </>
            )}
          </div>
        </ACard>
        <ACard>
          <ACardHeader title="LLM — Groq" subtitle="توكنات الإدخال والإخراج" icon={<Cpu className="h-5 w-5" />} />
          <div className="space-y-2 px-5 py-4">
            {isLoading || !data ? <ASkeleton className="h-24" /> : (
              <>
                <Row l="الطلبات" v={fmtNum(data.providers.llm.requests)} />
                <Row l="التوكنات" v={fmtCompact(data.providers.llm.tokens)} />
                <Row l="التكلفة" v={fmtCost(data.providers.llm.cost)} tone="emerald" />
                <p className="text-[10.5px] leading-5 text-slate-400" dir="ltr">{data.providers.llm.model}</p>
              </>
            )}
          </div>
        </ACard>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <ACard className="lg:col-span-2">
          <ACardHeader title="التكلفة اليومية" subtitle={`آخر ${days} يوماً — بالريال`} icon={<Coins className="h-5 w-5" />} />
          <div className="px-5 pb-4 pt-5">
            {isLoading || !data ? <ASkeleton className="h-[170px]" /> : (
              <LightBarChart data={data.by_day.map((d) => ({ label: fmtDayLabel(d.date), value: d.cost }))} height={160} format={(v) => fmtCost(v)} />
            )}
          </div>
        </ACard>
        <ACard>
          <ACardHeader title="التكلفة حسب المزود" subtitle="مبالغ فعلية" icon={<Server className="h-5 w-5" />} />
          <div className="px-5 py-5">
            {isLoading || !data ? <ASkeleton className="h-[170px]" /> : (
              <LightHBars data={data.by_provider.map((p) => ({ label: p.provider, value: p.cost, hint: `${fmtNum(p.requests)} طلب` }))} format={(v) => fmtCost(v)} />
            )}
          </div>
        </ACard>
      </div>

      <ACard className="mt-4">
        <ACardHeader title="التكلفة لكل شركة" subtitle="STT + LLM + TTS + الاتصالات — مجمعة" icon={<BarChart3 className="h-5 w-5" />} />
        {isLoading || !data ? (
          <div className="space-y-2 p-5">{Array.from({ length: 3 }).map((_, i) => <ASkeleton key={i} className="h-12" />)}</div>
        ) : (
          <ATable head={['الشركة', 'مكالمات', 'دقائق STT', 'أحرف TTS', 'توكن LLM', 'دقائق اتصال', 'التكلفة الإجمالية']} minWidth={860}>
            {data.by_organization.map((org) => (
              <tr key={org.organization_id} className="hover:bg-slate-50/70">
                <td className="px-4 py-3 text-[12.5px] font-semibold text-slate-800">{org.name}</td>
                <td className="px-4 py-3 text-center font-mono text-[12px] text-slate-600">{fmtNum(org.calls)}</td>
                <td className="px-4 py-3 text-center font-mono text-[12px] text-slate-600">{org.stt_minutes}</td>
                <td className="px-4 py-3 text-center font-mono text-[12px] text-slate-600">{fmtCompact(org.tts_characters)}</td>
                <td className="px-4 py-3 text-center font-mono text-[12px] text-slate-600">{fmtCompact(org.llm_tokens)}</td>
                <td className="px-4 py-3 text-center font-mono text-[12px] text-slate-600">{org.telephony_minutes}</td>
                <td className="px-4 py-3 text-center font-mono text-[13px] font-bold text-amber-700">{fmtCost(org.cost)}</td>
              </tr>
            ))}
          </ATable>
        )}
      </ACard>

      <ACard className="mt-4">
        <ACardHeader title="أعلى 10 مكالمات تكلفة" subtitle="توزيع التكلفة على مستوى المكالمة" icon={<Coins className="h-5 w-5" />} />
        {isLoading || !data ? (
          <div className="space-y-2 p-5">{Array.from({ length: 3 }).map((_, i) => <ASkeleton key={i} className="h-10" />)}</div>
        ) : data.top_calls.length === 0 ? (
          <AEmpty title="لا توجد بيانات" />
        ) : (
          <ATable head={['المكالمة', 'الشركة', 'المدة', 'التكلفة']} minWidth={520}>
            {data.top_calls.map((c) => (
              <tr key={c.call_id} className="hover:bg-slate-50/70">
                <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500" dir="ltr">{c.call_id.slice(0, 12)}</td>
                <td className="px-4 py-2.5 text-[12.5px] text-slate-700">{c.organization_name}</td>
                <td className="px-4 py-2.5 text-center font-mono text-[12px] text-slate-600">{c.duration_seconds}ث</td>
                <td className="px-4 py-2.5 text-center font-mono text-[12px] text-amber-700">{fmtCost(c.cost)}</td>
              </tr>
            ))}
          </ATable>
        )}
        {data && (
          <p className="border-t border-slate-100 px-5 py-3 text-[11px] leading-6 text-slate-400">
            {data.rates.note} — هامش الربح التقديري = إيرادات الاشتراكات (صفحة الفواتير) − {fmtCost(data.summary.total_cost)} تكلفة تشغيل الفترة.
          </p>
        )}
      </ACard>
    </div>
  );
}

function Row({ l, v, tone }: { l: string; v: string; tone?: string }) {
  return (
    <div className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-[12px]">
      <span className="text-slate-500">{l}</span>
      <span className={`font-mono font-semibold ${tone === 'emerald' ? 'text-emerald-700' : 'text-slate-800'}`}>{v}</span>
    </div>
  );
}

/* ============================== مزودو الخدمات AI ============================== */

interface ProviderRow {
  id: string; category: string; provider: string; name: string; model: string | null;
  is_default: boolean; is_fallback: boolean; is_active: boolean; status: string;
  rate_limit_per_min: number; api_key_masked: string | null; last_check_at: string | null;
  last_check_latency_ms: number | null; success_rate: number | null; pricing: Record<string, number> | null;
}

export function AdminAIProviders() {
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { staff } = useAdminStaff();
  const [modal, setModal] = useState<'new' | null>(null);
  const [form, setForm] = useState({ category: 'llm', provider: 'groq', name: '', model: '', api_key: '', rate_limit_per_min: '60', is_default: false, is_fallback: false });
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [testResult, setTestResult] = useState<{ id: string; status: string; latency: number | null; detail: string } | null>(null);
  const [keyModal, setKeyModal] = useState(false);
  const [keyTarget, setKeyTarget] = useState<ProviderRow | null>(null);
  const [newKey, setNewKey] = useState('');
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);

  const { data, isLoading, isError, error, refetch } = useAdmin<{ providers: ProviderRow[]; categories: string[]; secret_store: { note: string } }>('/api/admin/ai-providers');

  const canManage = staff && ['super_admin', 'technical_operator'].includes(staff.role);

  const create = async () => {
    setBusy(true); setFormError(null);
    try {
      if (!form.name.trim() || !form.provider.trim()) { setFormError('اسم المزود والمعرّف مطلوبان'); return; }
      if (form.api_key && form.api_key.trim().length < 10) { setFormError('مفتاح API قصير جداً (10 أحرف على الأقل)'); return; }
      const result = await api<{ key_saved?: boolean; message?: string; api_key_masked?: string }>('/api/admin/ai-providers', {
        method: 'POST',
        body: { ...form, api_key: form.api_key.trim(), rate_limit_per_min: Number(form.rate_limit_per_min) },
      });
      push(result.message || 'تمت إضافة المزود', 'success');
      setModal(null);
      setForm({ category: 'llm', provider: 'groq', name: '', model: '', api_key: '', rate_limit_per_min: '60', is_default: false, is_fallback: false });
      queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'تعذر إنشاء المزود — تحقق من الحقول وأعد المحاولة');
    } finally { setBusy(false); }
  };

  // تحديث/تدوير مفتاح مزود قائم — يُحفظ مشفّراً ولا يُعاد أبداً
  const rotateKey = async () => {
    if (!keyTarget) return;
    setKeyBusy(true); setKeyError(null);
    try {
      if (newKey.trim().length < 10) { setKeyError('المفتاح الجديد 10 أحرف على الأقل'); return; }
      const result = await api<{ api_key_masked?: string; message?: string }>('/api/admin/ai-providers', {
        method: 'POST',
        body: { id: keyTarget.id, action: 'rotate_key', api_key: newKey.trim() },
      });
      push(result.message || `تم حفظ المفتاح لمزود ${keyTarget.name} — يُعرض كـ ${result.api_key_masked}`, 'success');
      setKeyModal(false); setNewKey('');
      queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      setKeyError(err instanceof Error ? err.message : 'تعذر حفظ المفتاح');
    } finally { setKeyBusy(false); }
  };

  const act = async (provider: ProviderRow, action: string, extra: Record<string, unknown> = {}) => {
    try {
      const result = await api<{ status?: string; latency?: number | null; detail?: string; ok?: boolean; enabled?: boolean; api_key_masked?: string }>('/api/admin/ai-providers', {
        method: 'POST', body: { id: provider.id, action, ...extra },
      });
      if (action === 'test') {
        setTestResult({ id: provider.id, status: result.status || 'unknown', latency: result.latency ?? null, detail: result.detail || '' });
      }
      push('تم تنفيذ العملية', 'success');
      queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر التنفيذ', 'error');
    }
  };

  if (isError) return <AError message={(error as Error).message} onRetry={refetch} />;

  const CATEGORY_LABELS: Record<string, string> = { llm: 'LLM — الذكاء الاصطناعي', stt: 'STT — التعرف على الكلام', tts: 'TTS — توليد الصوت', telephony: 'Telephony — الاتصالات', storage: 'Storage — التخزين' };
  const STATUS_TONES: Record<string, 'emerald' | 'amber' | 'red' | 'slate' | 'sky'> = { connected: 'emerald', not_checked: 'slate', missing_key: 'amber', error: 'red', unreachable: 'red', not_applicable: 'sky', not_configured: 'slate' };

  return (
    <div>
      <APageHeader
        title="مزودو الخدمات AI Providers"
        description="إدارة مزودي LLM وSTT وTTS وTelephony وStorage: الفحص، الافتراضي والاحتياطي، الحدود، الأسعار — المفاتيح مشفّرة AES-256 ولا تُرجع قيمها للمتصفح."
        actions={canManage ? <AButton size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => { setModal('new'); setFormError(null); }}>إضافة مزود</AButton> : undefined}
      />

      <ACard className="mb-4 flex items-start gap-3 border-emerald-200 bg-emerald-50 p-4">
        <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
        <p className="text-[12px] leading-6 text-emerald-800">{data?.secret_store?.note || 'المفاتيح مشفّرة في خزنة أسرار الخادم'}</p>
      </ACard>

      <ACard>
        <ACardHeader title="المزودون المُهيّؤون" subtitle={`${data ? fmtNum(data.providers.length) : '…'} مزود`} icon={<Cpu className="h-5 w-5" />} />
        {isLoading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 4 }).map((_, i) => <ASkeleton key={i} className="h-14" />)}</div>
        ) : !data || data.providers.length === 0 ? (
          <AEmpty icon={<Cpu className="h-8 w-8" />} title="لا يوجد مزودون مُهيّؤون" description="أضف Groq كمزود STT/LLM/TTS مع مفتاح API مشفّر" />
        ) : (
          <ATable head={['الفئة', 'المزود', 'النموذج', 'الدور', 'الحالة', 'آخر فحص', 'الحد/د', 'المفتاح', 'إجراءات']} minWidth={1020}>
            {data.providers.map((p) => (
              <tr key={p.id} className={p.is_active ? 'hover:bg-slate-50/70' : 'opacity-60 hover:bg-slate-50/70'}>
                <td className="px-4 py-3 text-[12px] font-medium text-slate-700">{CATEGORY_LABELS[p.category] || p.category}</td>
                <td className="px-4 py-3">
                  <p className="text-[12.5px] font-semibold text-slate-900">{p.name}</p>
                  <p className="font-mono text-[10.5px] text-slate-400" dir="ltr">{p.provider}</p>
                </td>
                <td className="px-4 py-3 font-mono text-[11px] text-slate-600" dir="ltr">{p.model || '—'}</td>
                <td className="px-4 py-3">
                  <div className="flex flex-col gap-1">
                    {p.is_default && <ABadge tone="emerald">افتراضي</ABadge>}
                    {p.is_fallback && <ABadge tone="sky">احتياطي</ABadge>}
                    {!p.is_default && !p.is_fallback && <span className="text-[11px] text-slate-400">—</span>}
                  </div>
                </td>
                <td className="px-4 py-3">
                  <ABadge tone={STATUS_TONES[p.status] || 'slate'}>{p.status}</ABadge>
                  {p.success_rate != null && <p className="mt-0.5 text-[10px] text-slate-400">نجاح {p.success_rate}%</p>}
                </td>
                <td className="px-4 py-3 text-[11px] text-slate-500">
                  {p.last_check_at ? new Date(p.last_check_at).toLocaleString('ar-SA-u-ca-gregory-nu-latn', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'لم يُفحص'}
                  {p.last_check_latency_ms != null && <p className="font-mono text-[10px] text-slate-400">{p.last_check_latency_ms}ms</p>}
                  {testResult?.id === p.id && <p className={`mt-0.5 text-[10px] ${testResult.status === 'connected' ? 'text-emerald-600' : 'text-amber-600'}`}>{testResult.detail}</p>}
                </td>
                <td className="px-4 py-3 text-center font-mono text-[12px] text-slate-600">{p.rate_limit_per_min}</td>
                <td className="px-4 py-3">
                  {p.api_key_masked ? <span className="font-mono text-[11px] text-slate-500" dir="ltr">{p.api_key_masked}</span> : <ABadge tone="amber">بدون مفتاح</ABadge>}
                </td>
                <td className="px-4 py-3">
                  {canManage && (
                    <div className="flex items-center gap-1">
                      <AButton variant="outline" size="sm" icon={<TestTube2 className="h-3.5 w-3.5" />} onClick={() => act(p, 'test')}>فحص</AButton>
                      <AButton variant="ghost" size="sm" icon={<KeyRound className="h-3.5 w-3.5" />} onClick={() => { setKeyTarget(p); setKeyModal(true); setKeyError(null); setNewKey(''); }} aria-label="تحديث المفتاح">المفتاح</AButton>
                      {!p.is_default && <AButton variant="ghost" size="sm" onClick={() => act(p, 'set_default', { category: p.category })}>افتراضي</AButton>}
                      <AButton variant="ghost" size="sm" className={p.is_active ? 'text-amber-600' : 'text-emerald-600'} onClick={() => act(p, p.is_active ? 'disable' : 'enable')}>
                        {p.is_active ? 'تعطيل' : 'تفعيل'}
                      </AButton>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </ATable>
        )}
      </ACard>

      <AModal open={modal === 'new'} onClose={() => setModal(null)} title="إضافة مزود AI"
        subtitle="المفتاح يُشفّر AES-256-GCM ويُخزن في الخادم — لن يُعاد للمتصفح أبداً"
        footer={<><AButton variant="ghost" onClick={() => setModal(null)}>إلغاء</AButton><AButton loading={busy} onClick={create}>إضافة المزود</AButton></>}>
        {formError && (
          <div className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-[12.5px] leading-6 text-red-700">{formError}</div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <AField label="الفئة" required>
            <ASelect value={form.category} onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}>
              {(data?.categories || ['llm', 'stt', 'tts', 'telephony', 'storage']).map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c] || c}</option>)}
            </ASelect>
          </AField>
          <AField label="المعرّف" required><AInput dir="ltr" value={form.provider} onChange={(e) => setForm((f) => ({ ...f, provider: e.target.value }))} placeholder="groq" /></AField>
          <AField label="الاسم المعروض" required><AInput value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="Groq Production" /></AField>
          <AField label="النموذج الافتراضي"><AInput dir="ltr" value={form.model} onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))} placeholder="llama-3.3-70b-versatile" /></AField>
          <div className="sm:col-span-2"><AField label="API Key" hint="اختياري — يُشفّر فور الحفظ ويُعرض مقنّعاً فقط">
            <AInput dir="ltr" type="password" value={form.api_key} onChange={(e) => setForm((f) => ({ ...f, api_key: e.target.value }))} placeholder="gsk_..." />
          </AField></div>
          <AField label="حد الطلبات/دقيقة"><AInput dir="ltr" value={form.rate_limit_per_min} onChange={(e) => setForm((f) => ({ ...f, rate_limit_per_min: e.target.value }))} /></AField>
          <div className="space-y-2 pt-2">
            <label className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-4 py-2.5">
              <span className="text-[12.5px] text-slate-700">تعيين كافتراضي للفئة</span>
              <ASwitch checked={form.is_default} onChange={(v) => setForm((f) => ({ ...f, is_default: v }))} />
            </label>
            <label className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-4 py-2.5">
              <span className="text-[12.5px] text-slate-700">تعيين كاحتياطي</span>
              <ASwitch checked={form.is_fallback} onChange={(v) => setForm((f) => ({ ...f, is_fallback: v }))} />
            </label>
          </div>
        </div>
        </AModal>

      <AModal open={keyModal} onClose={() => setKeyModal(false)}
        title={`تحديث مفتاح API — ${keyTarget?.name || ''}`}
        subtitle="المفتاح الجديد يُشفّر AES-256-GCM في الخادم — لن تُعرض القيمة الأصلية مجدداً"
        footer={<><AButton variant="ghost" onClick={() => setKeyModal(false)}>إلغاء</AButton><AButton loading={keyBusy} icon={<KeyRound className="h-4 w-4" />} onClick={rotateKey}>حفظ المفتاح المشفّر</AButton></>}>
        <div className="space-y-4">
          {keyTarget && (
            <div className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-4 py-2.5 text-[12.5px]">
              <span className="text-slate-600">{keyTarget.name} · {keyTarget.category}</span>
              <span className="font-mono text-slate-500" dir="ltr">{keyTarget.api_key_masked || 'بدون مفتاح حالياً'}</span>
            </div>
          )}
          <AField label="المفتاح الجديد" required error={keyError || undefined} hint="مثال: gsk_xxxxxxxxxxxxxxxxxxxx">
            <AInput dir="ltr" type="password" value={newKey} onChange={(e) => setNewKey(e.target.value)} placeholder="gsk_..." />
          </AField>
          <p className="rounded-xl border border-amber-100 bg-amber-50 p-3 text-[11.5px] leading-6 text-amber-800">
            بعد الحفظ يعود حالة الفحص إلى «غير مفحوص» — اضغط «فحص» للتحقق من صلاحية المفتاح لدى المزود.
          </p>
        </div>
      </AModal>
    </div>
  );
}

export { Trash2, KeyRound };

function PriceRow({ row, canManage, onSave }: { row: { id: string; usage_type: string; price_per_unit: number; customer_fee_per_unit: number }; canManage: boolean; onSave: (r: { id: string; usage_type: string; price_per_unit: number; customer_fee_per_unit: number }) => void }) {
  const [price, setPrice] = useState(String(row.price_per_unit));
  const [fee, setFee] = useState(String(row.customer_fee_per_unit));
  return (
    <tr className="hover:bg-slate-50/70">
      <td className="px-4 py-2.5 font-mono text-[11.5px] text-slate-600" dir="ltr">{row.usage_type}</td>
      <td className="px-4 py-2.5"><AInput dir="ltr" disabled={!canManage} value={price} onChange={(e) => setPrice(e.target.value)} className="h-8 w-32" /></td>
      <td className="px-4 py-2.5"><AInput dir="ltr" disabled={!canManage} value={fee} onChange={(e) => setFee(e.target.value)} className="h-8 w-32" /></td>
      <td className="px-4 py-2.5 text-end">{canManage && <AButton size="sm" onClick={() => onSave({ ...row, price_per_unit: Number(price), customer_fee_per_unit: Number(fee) })}>حفظ</AButton>}</td>
    </tr>
  );
}
