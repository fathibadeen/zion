import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Activity, Building2, CheckCircle2, ClipboardList, Copy, Cpu, KeyRound, Network,
  Pencil, PhoneForwarded, Plus, Server, ShieldCheck, Trash2, Users,
} from 'lucide-react';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { useToast } from '../contexts/ToastContext';
import {
  useEngineStatus, usePhoneNumbers, useProviderSettings, useSipTrunks, useTeam, useTransferDestinations,
} from '../hooks/queries';
import {
  Badge, Button, Card, CardHeader, Field, Input, Modal, Select, Skeleton, Switch, Tabs, Textarea,
} from '../components/ui';
import { ErrorState, PageHeader } from '../components/bits';
import { fmtDateTime } from '../lib/format';
import { cn } from '../lib/utils';
import type { PhoneNumber, SipTrunk, TransferDestination } from '../types';

type SettingsTab = 'providers' | 'transfer' | 'sip' | 'numbers' | 'team' | 'audit';

export default function Settings() {
  const [tab, setTab] = useState<SettingsTab>('providers');

  return (
    <div>
      <PageHeader
        title="الإعدادات"
        description="مزودو المحرك، أرقام التحويل، خطوط SIP، الأرقام الواردة، الفريق، وسجل التدقيق."
      />
      <div className="mb-4">
        <Tabs<SettingsTab>
          tabs={[
            { id: 'providers', label: 'المزودون', icon: <Cpu className="h-3.5 w-3.5" /> },
            { id: 'transfer', label: 'أرقام التحويل', icon: <PhoneForwarded className="h-3.5 w-3.5" /> },
            { id: 'sip', label: 'خطوط SIP', icon: <Network className="h-3.5 w-3.5" /> },
            { id: 'numbers', label: 'الأرقام', icon: <Building2 className="h-3.5 w-3.5" /> },
            { id: 'team', label: 'الفريق', icon: <Users className="h-3.5 w-3.5" /> },
            { id: 'audit', label: 'سجل التدقيق', icon: <ClipboardList className="h-3.5 w-3.5" /> },
          ]}
          active={tab}
          onChange={setTab}
        />
      </div>

      {tab === 'providers' && <ProvidersSection />}
      {tab === 'transfer' && <TransferSection />}
      {tab === 'sip' && <SipSection />}
      {tab === 'numbers' && <NumbersSection />}
      {tab === 'team' && <TeamSection />}
      {tab === 'audit' && <AuditSection />}
    </div>
  );
}

/* ================================ المزودون ================================ */

const CATEGORY_META: Record<string, { label: string; desc: string; models: string[] }> = {
  stt: { label: 'التعرف على الكلام (STT)', desc: 'تحويل كلام المتصل إلى نص', models: ['whisper-large-v3-turbo', 'whisper-large-v3'] },
  llm: { label: 'الذكاء الاصطناعي (LLM)', desc: 'فهم الطلب وتوليد الردود', models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'] },
  tts: { label: 'توليد الصوت (TTS)', desc: 'تحويل الرد إلى صوت سعودي', models: ['canopylabs/orpheus-arabic-saudi'] },
  vad: { label: 'كشف النشاط الصوتي (VAD)', desc: 'تحديد بداية ونهاية الكلام والمقاطعة', models: ['silero-vad-v5', 'energy-vad'] },
  telephony: { label: 'الاتصالات', desc: 'Asterisk ARI + External Media', models: ['ari-external-media'] },
};

function ProvidersSection() {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading, isError, error, refetch } = useProviderSettings(activeOrg?.id);
  const [savingCategory, setSavingCategory] = useState<string | null>(null);

  if (isError) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  const updateProvider = async (category: string, provider: string, model: string) => {
    if (!activeOrg) return;
    setSavingCategory(category);
    try {
      await api('/api/provider-settings', {
        method: 'PUT',
        orgId: activeOrg.id,
        body: { category, provider, model },
      });
      push('تم تحديث المزود — المحرك يستخدمه في المكالمات القادمة', 'success');
      queryClient.invalidateQueries({ queryKey: ['provider-settings'] });
      queryClient.invalidateQueries({ queryKey: ['engine-status'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر تحديث المزود', 'error');
    } finally {
      setSavingCategory(null);
    }
  };

  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-3">
          <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-2.5 text-amber-300"><KeyRound className="h-5 w-5" /></div>
          <div>
            <p className="text-[13.5px] font-semibold text-text-main">
              {data?.groq_key_configured ? 'مفاتيح Groq مفعّلة' : 'وضع المحاكاة — بدون مفاتيح Groq'}
            </p>
            <p className="text-[11.5px] leading-5 text-text-secondary">
              {data?.groq_key_configured
                ? 'المحرك يستدعي Groq فعلياً في STT وLLM وTTS'
                : 'أضف متغير البيئة GROQ_API_KEY في الخادم لتحويل المحرك لوضع الإنتاج — البنية نفسها لا تتغير'}
            </p>
          </div>
        </div>
        <Badge tone={data?.groq_key_configured ? 'brand' : 'amber'}>{data?.engine?.mode === 'production' ? 'إنتاج' : 'محاكاة'}</Badge>
      </Card>

      <Card>
        <CardHeader
          title="مسار المكالمة في المحرك"
          subtitle={data?.engine?.version ? `Zion Voice Engine v${data.engine.version} — خدمة مستقلة عن واجهة المنصة` : ''}
          icon={<Activity className="h-5 w-5" />}
        />
        <ol className="space-y-2 px-5 py-4">
          {(data?.engine?.pipeline || []).map((step, i) => (
            <li key={i} className="flex items-start gap-2.5 text-[12.5px] leading-6 text-text-muted">
              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md bg-ink-700 font-mono text-[9px] text-text-muted">{i + 1}</span>
              {step}
            </li>
          ))}
        </ol>
      </Card>

      {isLoading || !data ? (
        <div className="grid gap-4 lg:grid-cols-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[180px]" />)}</div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {data.settings.map((setting) => {
            const meta = CATEGORY_META[setting.category] || { label: setting.category, desc: '', models: [setting.model] };
            const health = data.health[setting.category];
            return (
              <Card key={setting.id} className="p-5">
                <div className="mb-4 flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[14px] font-semibold text-text-main">{meta.label}</p>
                    <p className="mt-0.5 text-[11.5px] text-text-secondary">{meta.desc}</p>
                  </div>
                  <Badge tone={setting.status === 'ready' ? 'brand' : 'amber'}>
                    {setting.status === 'ready' ? 'جاهز' : 'محاكاة'}
                  </Badge>
                </div>
                <div className="space-y-3">
                  <Field label="المزود">
                    <Select value={setting.provider} onChange={(e) => updateProvider(setting.category, e.target.value, setting.model)}>
                      <option value="groq">Groq</option>
                      {setting.category === 'vad' && <option value="silero">Silero</option>}
                      {setting.category === 'vad' && <option value="energy">Energy (WebRTC)</option>}
                      {setting.category === 'telephony' && <option value="asterisk">Asterisk ARI</option>}
                    </Select>
                  </Field>
                  <Field label="النموذج" hint={health ? `حالة الاتصال: ${health.status}` : undefined}>
                    <Select
                      value={setting.model}
                      disabled={savingCategory === setting.category}
                      onChange={(e) => updateProvider(setting.category, setting.provider, e.target.value)}
                    >
                      {(meta.models.includes(setting.model) ? meta.models : [setting.model, ...meta.models]).map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </Select>
                  </Field>
                  <div className="flex items-center justify-between rounded-xl border border-line/60 bg-ink-900/50 px-3.5 py-2.5">
                    <span className="text-[12px] text-text-muted">مفعّل</span>
                    <Switch checked={setting.is_active} onChange={() => updateProvider(setting.category, setting.provider, setting.model)} />
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ============================ أرقام التحويل ============================ */

function TransferSection() {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading, isError, error, refetch } = useTransferDestinations(activeOrg?.id);
  const [modal, setModal] = useState<TransferDestination | 'new' | null>(null);
  const [form, setForm] = useState({ label: '', number: '', strategy: 'blind', is_authorized: false, notes: '' });
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const openModal = (dest: TransferDestination | 'new') => {
    setModal(dest);
    setFormError(null);
    setForm(
      dest === 'new'
        ? { label: '', number: '', strategy: 'blind', is_authorized: false, notes: '' }
        : { label: dest.label, number: dest.number, strategy: dest.strategy, is_authorized: dest.is_authorized, notes: dest.notes || '' }
    );
  };

  const save = async () => {
    if (!activeOrg) return;
    if (form.label.trim().length < 2) { setFormError('اسم جهة التحويل مطلوب'); return; }
    if (!/^(\+?966|0)?(5\d{8}|1\d{7,8}|9200\d{5,6}|800\d{6,7}|8\d{8})$/.test(form.number.replace(/[\s-]/g, ''))) {
      setFormError('رقم سعودي غير صحيح — مثال: 0555123456 أو 920001234');
      return;
    }
    setBusy(true);
    try {
      const body = { ...form, number: form.number.replace(/[\s-]/g, '') };
      if (modal === 'new') {
        await api('/api/transfer-destinations', { method: 'POST', orgId: activeOrg.id, body });
        push('تمت إضافة جهة التحويل', 'success');
      } else if (modal) {
        await api('/api/transfer-destinations', { method: 'PUT', orgId: activeOrg.id, body: { ...body, id: modal.id } });
        push('تم تحديث جهة التحويل', 'success');
      }
      setModal(null);
      queryClient.invalidateQueries({ queryKey: ['transfer-destinations'] });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'تعذر الحفظ');
    } finally {
      setBusy(false);
    }
  };

  const toggleAuthorize = async (dest: TransferDestination) => {
    if (!activeOrg) return;
    try {
      await api('/api/transfer-destinations', {
        method: 'PUT',
        orgId: activeOrg.id,
        body: { id: dest.id, is_authorized: !dest.is_authorized },
      });
      queryClient.invalidateQueries({ queryKey: ['transfer-destinations'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر التحديث', 'error');
    }
  };

  const remove = async (dest: TransferDestination) => {
    if (!activeOrg) return;
    try {
      await api(`/api/transfer-destinations?organization_id=${activeOrg.id}&id=${dest.id}`, { method: 'DELETE', orgId: activeOrg.id });
      push('تم حذف جهة التحويل', 'success');
      queryClient.invalidateQueries({ queryKey: ['transfer-destinations'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر الحذف', 'error');
    }
  };

  if (isError) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  return (
    <Card>
      <CardHeader
        title="أرقام التحويل لموظف بشري"
        subtitle="الأرقام المصرّح بها فقط تُستخدم عند طلب المتصل التحويل — عبر Asterisk ARI"
        icon={<PhoneForwarded className="h-5 w-5" />}
        action={
          <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => openModal('new')}>إضافة</Button>
        }
      />
      {isLoading ? (
        <div className="space-y-2 p-5">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
      ) : !data || data.length === 0 ? (
        <div className="p-8 text-center">
          <p className="text-[13.5px] text-text-main">لا توجد أرقام تحويل بعد</p>
          <p className="mx-auto mt-1 max-w-md text-[12px] leading-6 text-text-secondary">
            عند طلب المتصل «أبغى موظف» يوقف الوكيل صوته ويحوّل المكالمة لأحد هذه الأرقام المصرّح بها.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-line/50">
          {data.map((dest) => (
            <div key={dest.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-medium text-text-main">{dest.label}</p>
                <p className="font-mono text-[12px] text-text-muted" dir="ltr">{dest.number}</p>
                {dest.notes && <p className="mt-0.5 text-[11px] text-text-secondary">{dest.notes}</p>}
              </div>
              <Badge tone={dest.strategy === 'attended' ? 'teal' : 'slate'}>{dest.strategy === 'attended' ? 'تحويل بإشراف' : 'تحويل مباشر'}</Badge>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-text-secondary">مصرّح</span>
                <Switch checked={dest.is_authorized} onChange={() => toggleAuthorize(dest)} label="مصرح" />
              </div>
              <Button variant="ghost" size="sm" icon={<Pencil className="h-4 w-4" />} onClick={() => openModal(dest)} aria-label="تعديل" />
              <Button variant="ghost" size="sm" className="text-text-secondary hover:text-red-400" icon={<Trash2 className="h-4 w-4" />} onClick={() => remove(dest)} aria-label="حذف" />
            </div>
          ))}
        </div>
      )}

      <Modal
        open={modal !== null}
        onClose={() => setModal(null)}
        title={modal === 'new' ? 'إضافة جهة تحويل' : 'تعديل جهة التحويل'}
        subtitle="الرقم يجب أن يكون مصرّحاً به قبل استخدامه في المكالمات"
        footer={
          <>
            <Button variant="ghost" onClick={() => setModal(null)}>إلغاء</Button>
            <Button loading={busy} onClick={save} icon={<CheckCircle2 className="h-4 w-4" />}>حفظ</Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="اسم الجهة" required error={formError || undefined}>
            <Input value={form.label} onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))} placeholder="الاستقبال / شؤون المرضى" />
          </Field>
          <Field label="الرقم" required>
            <Input dir="ltr" value={form.number} onChange={(e) => setForm((f) => ({ ...f, number: e.target.value }))} placeholder="0555123456" />
          </Field>
          <Field label="استراتيجية التحويل" hint="مباشر (blind) أو بإشراف (attended) حسب السياسة المعتمدة">
            <Select value={form.strategy} onChange={(e) => setForm((f) => ({ ...f, strategy: e.target.value }))}>
              <option value="blind">تحويل مباشر</option>
              <option value="attended">تحويل بإشراف</option>
            </Select>
          </Field>
          <Field label="ملاحظات">
            <Textarea value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} placeholder="متاح من 8ص إلى 8م" />
          </Field>
          <div className="flex items-center justify-between rounded-xl border border-line/70 bg-ink-900/50 px-4 py-3">
            <div>
              <p className="text-[13px] font-medium text-text-main">مصرّح به للتحويل</p>
              <p className="text-[11px] text-text-secondary">غير المصرّح لا يستخدمه المحرك أبداً</p>
            </div>
            <Switch checked={form.is_authorized} onChange={(v) => setForm((f) => ({ ...f, is_authorized: v }))} />
          </div>
        </div>
      </Modal>
    </Card>
  );
}

/* =============================== خطوط SIP =============================== */

function SipSection() {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading, isError, error, refetch } = useSipTrunks(activeOrg?.id);
  const [modal, setModal] = useState<SipTrunk | 'new' | null>(null);
  const [form, setForm] = useState({ name: '', host: '', port: '5060', username: '', transport: 'tls', codec: 'opus', max_concurrent: '10' });
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const openModal = (trunk: SipTrunk | 'new') => {
    setModal(trunk);
    setFormError(null);
    setForm(
      trunk === 'new'
        ? { name: '', host: '', port: '5060', username: '', transport: 'tls', codec: 'opus', max_concurrent: '10' }
        : { name: trunk.name, host: trunk.host, port: String(trunk.port), username: trunk.username || '', transport: trunk.transport, codec: trunk.codec, max_concurrent: String(trunk.max_concurrent) }
    );
  };

  const save = async () => {
    if (!activeOrg) return;
    if (form.name.trim().length < 2) { setFormError('اسم الخط مطلوب'); return; }
    if (!/^[a-zA-Z0-9.\\-_]+$/.test(form.host)) { setFormError('عنوان host غير صحيح'); return; }
    setBusy(true);
    try {
      const body = { ...form, port: Number(form.port), max_concurrent: Number(form.max_concurrent) };
      if (modal === 'new') {
        await api('/api/sip-trunks', { method: 'POST', orgId: activeOrg.id, body });
        push('تمت إضافة الخط', 'success');
      } else if (modal) {
        await api('/api/sip-trunks', { method: 'PUT', orgId: activeOrg.id, body: { ...body, id: modal.id } });
        push('تم تحديث الخط', 'success');
      }
      setModal(null);
      queryClient.invalidateQueries({ queryKey: ['sip-trunks'] });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'تعذر الحفظ');
    } finally {
      setBusy(false);
    }
  };

  if (isError) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  return (
    <>
      <Card>
        <CardHeader
          title="خطوط SIP الواردة"
          subtitle="Asterisk 20+ مع PJSIP وARI وExternal Media (slin16/16000Hz)"
          icon={<Network className="h-5 w-5" />}
          action={
            <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => openModal('new')}>إضافة خط</Button>
          }
        />
        {isLoading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 2 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
        ) : !data || data.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-[13.5px] text-text-main">لا توجد خطوط بعد</p>
            <p className="mx-auto mt-1 max-w-lg text-[12px] leading-6 text-text-secondary">
              أضف خط SIP من مزودك المحلي — يستقبله Asterisk عبر PJSIP ويسلم الصوت للمحرك عبر External Media.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-line/50">
            {data.map((trunk) => (
              <div key={trunk.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <p className="text-[13.5px] font-medium text-text-main">{trunk.name}</p>
                  <p className="font-mono text-[12px] text-text-muted" dir="ltr">{trunk.host}:{trunk.port} · {trunk.transport} · {trunk.codec}</p>
                </div>
                <Badge tone={trunk.status === 'registered' ? 'brand' : trunk.status === 'down' ? 'red' : 'slate'}>
                  {trunk.status === 'registered' ? 'مسجّل' : trunk.status === 'down' ? 'متوقف' : 'معطّل'}
                </Badge>
                <span className="font-mono text-[11px] text-text-secondary">{trunk.max_concurrent} قناة</span>
                <Button variant="ghost" size="sm" icon={<Pencil className="h-4 w-4" />} onClick={() => openModal(trunk)} aria-label="تعديل" />
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-text-secondary hover:text-red-400"
                  icon={<Trash2 className="h-4 w-4" />}
                  onClick={async () => {
                    if (!activeOrg) return;
                    try {
                      await api(`/api/sip-trunks?organization_id=${activeOrg.id}&id=${trunk.id}`, { method: 'DELETE', orgId: activeOrg.id });
                      push('تم حذف الخط', 'success');
                      queryClient.invalidateQueries({ queryKey: ['sip-trunks'] });
                    } catch (err) {
                      push(err instanceof Error ? err.message : 'تعذر الحذف', 'error');
                    }
                  }}
                  aria-label="حذف"
                />
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card className="mt-4 p-5">
        <div className="flex items-start gap-3">
          <Server className="mt-0.5 h-5 w-5 shrink-0 text-brand-400" />
          <div className="text-[12.5px] leading-7 text-text-muted">
            <p className="font-medium text-text-main">تكامل Asterisk المطلوب</p>
            <p dir="ltr" className="mt-1 font-mono text-[11px] leading-6 text-text-secondary">
              [general] · PJSIP transport (TLS) · ARI: app=sawti-engine, user=sawti · External Media: external_host=sawti-engine:9096, format=slin16
            </p>
            <p className="mt-2">
              في بيئة النشر الحالية يعمل محاكي ARI بنفس عقد واجهة التحويل — عند توفير خادم Asterisk مع ARI_URL وARI_USERNAME وARI_PASSWORD يتحول المحرك تلقائياً للوضع الفعلي دون أي تعديل في المنصة.
            </p>
          </div>
        </div>
      </Card>

      <Modal
        open={modal !== null}
        onClose={() => setModal(null)}
        title={modal === 'new' ? 'إضافة خط SIP' : 'تعديل الخط'}
        footer={
          <>
            <Button variant="ghost" onClick={() => setModal(null)}>إلغاء</Button>
            <Button loading={busy} onClick={save}>حفظ</Button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="اسم الخط" required error={formError || undefined}>
            <Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="sawti-primary" />
          </Field>
          <Field label="العنوان (host)" required>
            <Input dir="ltr" value={form.host} onChange={(e) => setForm((f) => ({ ...f, host: e.target.value }))} placeholder="sbc.provider.sa" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="المنفذ">
              <Input dir="ltr" value={form.port} onChange={(e) => setForm((f) => ({ ...f, port: e.target.value }))} placeholder="5061" />
            </Field>
            <Field label="المستخدم">
              <Input dir="ltr" value={form.username} onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))} placeholder="trunk-user" />
            </Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="النقل">
              <Select value={form.transport} onChange={(e) => setForm((f) => ({ ...f, transport: e.target.value }))}>
                <option value="tls">TLS</option>
                <option value="tcp">TCP</option>
                <option value="udp">UDP</option>
              </Select>
            </Field>
            <Field label="الترميز">
              <Select value={form.codec} onChange={(e) => setForm((f) => ({ ...f, codec: e.target.value }))}>
                <option value="opus">Opus</option>
                <option value="g722">G.722</option>
                <option value="alaw">G.711 a-law</option>
                <option value="ulaw">G.711 µ-law</option>
              </Select>
            </Field>
          </div>
          <Field label="أقصى عدد قنوات متزامنة">
            <Input dir="ltr" value={form.max_concurrent} onChange={(e) => setForm((f) => ({ ...f, max_concurrent: e.target.value }))} />
          </Field>
        </div>
      </Modal>
    </>
  );
}

/* ================================ الأرقام ================================ */

function NumbersSection() {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading, isError, error, refetch } = usePhoneNumbers(activeOrg?.id);
  const [newNumber, setNewNumber] = useState({ number: '', number_type: 'saudi_local' });
  const [formError, setFormError] = useState<string | null>(null);

  const add = async () => {
    if (!activeOrg) return;
    if (!/^(\\+?966|0)?(1\\d{7,8}|5\\d{8}|9200\\d{5,6}|800\\d{6,7})$/.test(newNumber.number.replace(/[\\s-]/g, ''))) {
      setFormError('رقم غير صحيح — مثال: 0112345678 أو 920001234');
      return;
    }
    try {
      await api('/api/phone-numbers', {
        method: 'POST',
        orgId: activeOrg.id,
        body: { ...newNumber, number: newNumber.number.replace(/[\\s-]/g, '') },
      });
      push('تمت إضافة الرقم', 'success');
      setNewNumber({ number: '', number_type: 'saudi_local' });
      setFormError(null);
      queryClient.invalidateQueries({ queryKey: ['phone-numbers'] });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'تعذر الإضافة');
    }
  };

  const assign = async (phoneNumber: PhoneNumber, agentId: string) => {
    if (!activeOrg) return;
    try {
      await api('/api/phone-numbers', {
        method: 'PUT',
        orgId: activeOrg.id,
        body: { id: phoneNumber.id, assigned_agent_id: agentId || null },
      });
      push(agentId ? 'تم ربط الرقم بالوكيل' : 'تم إلغاء الربط', 'success');
      queryClient.invalidateQueries({ queryKey: ['phone-numbers'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر الربط', 'error');
    }
  };

  if (isError) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  return (
    <>
      <Card>
        <CardHeader
          title="الأرقام الواردة"
          subtitle="اربط كل رقم بوكيل — المكالمات على الرقم تُسلّم لذلك الوكيل"
          icon={<Building2 className="h-5 w-5" />}
        />
        {isLoading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 2 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
        ) : !data || data.numbers.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-[13.5px] text-text-main">لا توجد أرقام مضافة</p>
            <p className="mx-auto mt-1 max-w-md text-[12px] leading-6 text-text-secondary">
              لاحظ: بيع وتخصيص أرقام 05/9200/800 خارج نطاق V1 — أدخل رقماً تملكه من مزودك.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-line/50">
            {data.numbers.map((phoneNumber) => (
              <div key={phoneNumber.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-[13.5px] text-text-main" dir="ltr">{phoneNumber.number}</p>
                  <p className="text-[11px] text-text-secondary">
                    {phoneNumber.number_type === 'toll_free_9200' ? 'رقم موحد 9200'
                      : phoneNumber.number_type === 'toll_free_800' ? 'مجاني 800'
                      : phoneNumber.number_type === 'mobile' ? 'جوال'
                      : 'أرضي محلي'}
                    {phoneNumber.agent_name ? ` · مرتبط بـ ${phoneNumber.agent_name}` : ' · غير مرتبط'}
                  </p>
                </div>
                <div className="w-44">
                  <Select value={phoneNumber.assigned_agent_id || ''} onChange={(e) => assign(phoneNumber, e.target.value)}>
                    <option value="">— بدون وكيل —</option>
                    {(data.agents || []).map((a) => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                  </Select>
                </div>
                <Badge tone={phoneNumber.status === 'active' ? 'brand' : 'slate'}>{phoneNumber.status === 'active' ? 'فعّال' : 'معطّل'}</Badge>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card className="mt-4 p-5">
        <p className="mb-3 text-[13.5px] font-semibold text-text-main">إضافة رقم تملكه</p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-44 flex-1">
            <Field label="الرقم" error={formError || undefined}>
              <Input dir="ltr" value={newNumber.number} onChange={(e) => setNewNumber((f) => ({ ...f, number: e.target.value }))} placeholder="0112345678" />
            </Field>
          </div>
          <div className="w-44">
            <Field label="النوع">
              <Select value={newNumber.number_type} onChange={(e) => setNewNumber((f) => ({ ...f, number_type: e.target.value }))}>
                <option value="saudi_local">أرضي محلي</option>
                <option value="mobile">جوال</option>
                <option value="toll_free_9200">موحد 9200</option>
                <option value="toll_free_800">مجاني 800</option>
              </Select>
            </Field>
          </div>
          <Button icon={<Plus className="h-4 w-4" />} onClick={add}>إضافة</Button>
        </div>
      </Card>
    </>
  );
}

/* ================================= الفريق ================================= */

function TeamSection() {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading, isError, error, refetch } = useTeam(activeOrg?.id);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('member');
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [lastInvite, setLastInvite] = useState<{ email: string; url: string; email_sent: boolean; email_reason?: string | null } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const copyLink = async (id: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      push('نُسخ رابط الدعوة', 'success');
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    } catch {
      push('تعذر النسخ — انسخ الرابط يدوياً', 'error');
    }
  };

  const invite = async () => {
    if (!activeOrg) return;
    if (!/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(email)) { setInviteError('بريد إلكتروني غير صحيح'); return; }
    try {
      const res = await api<{ invite_url?: string; email_sent?: boolean; email_reason?: string | null }>('/api/team', {
        method: 'POST', orgId: activeOrg.id, body: { email: email.trim(), role },
      });
      push(
        res.email_sent
          ? `أُرسلت الدعوة بالبريد إلى ${email.trim()}`
          : 'أُنشئت الدعوة — البريد غير مهيّأ حالياً، انسخ رابط الدعوة وأرسله لزميلك',
        res.email_sent ? 'success' : 'info' as 'success',
      );
      setLastInvite(res.invite_url ? { email: email.trim(), url: res.invite_url, email_sent: Boolean(res.email_sent), email_reason: res.email_reason } : null);
      setEmail('');
      setInviteError(null);
      queryClient.invalidateQueries({ queryKey: ['team'] });
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : 'تعذر إرسال الدعوة');
    }
  };

  if (isError) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  return (
    <>
      <Card>
        <CardHeader
          title="أعضاء مساحة العمل"
          subtitle="كل عضو يصل فقط لبيانات هذه الشركة — العزل على مستوى قاعدة البيانات"
          icon={<Users className="h-5 w-5" />}
        />
        {isLoading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 2 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
        ) : (
          <div className="divide-y divide-line/50">
            {(data?.members || []).map((member) => (
              <div key={member.id} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <p className="text-[13.5px] font-medium text-text-main">{member.full_name}</p>
                  <p className="font-mono text-[11.5px] text-text-secondary" dir="ltr">{member.email}</p>
                </div>
                <Badge tone={member.role === 'owner' ? 'brand' : member.role === 'admin' ? 'teal' : 'slate'}>
                  {member.role === 'owner' ? 'مالك' : member.role === 'admin' ? 'مسؤول' : 'عضو'}
                </Badge>
                <Badge tone={member.status === 'active' ? 'brand' : member.status === 'revoked' ? 'red' : 'amber'}>
                  {member.status === 'active' ? 'نشط' : member.status === 'revoked' ? 'مرفوض' : member.invite_expired ? 'منتهية' : 'مدعو'}
                </Badge>
                {member.invite_url && (
                  <Button
                    variant="outline"
                    size="sm"
                    icon={copiedId === member.id ? <CheckCircle2 className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                    onClick={() => copyLink(member.id, member.invite_url as string)}
                  >
                    نسخ رابط الدعوة
                  </Button>
                )}
                {member.role !== 'owner' && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-text-secondary hover:text-red-400"
                    icon={<Trash2 className="h-4 w-4" />}
                    onClick={async () => {
                      if (!activeOrg) return;
                      try {
                        await api(`/api/team?organization_id=${activeOrg.id}&id=${member.id}`, { method: 'DELETE', orgId: activeOrg.id });
                        push('تم إزالة العضو', 'success');
                        queryClient.invalidateQueries({ queryKey: ['team'] });
                      } catch (err) {
                        push(err instanceof Error ? err.message : 'تعذر إزالة العضو', 'error');
                      }
                    }}
                    aria-label="إزالة"
                  />
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card className="mt-4 p-5">
        <p className="mb-1 text-[13.5px] font-semibold text-text-main">دعوة عضو</p>
        <p className="mb-3 text-[11.5px] text-text-secondary">
          أضف بريد زميلك — تُرسل له دعوة بالبريد برابط قبول/رفض صالح 7 أيام. إن لم يكن مزود البريد مهيّأً نعرض لك الرابط لنسخه.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-52 flex-1">
            <Field label="البريد الإلكتروني" error={inviteError || undefined}>
              <Input dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="colleague@company.sa" />
            </Field>
          </div>
          <div className="w-36">
            <Field label="الصلاحية">
              <Select value={role} onChange={(e) => setRole(e.target.value)}>
                <option value="member">عضو</option>
                <option value="admin">مسؤول</option>
              </Select>
            </Field>
          </div>
          <Button icon={<Plus className="h-4 w-4" />} onClick={invite}>إرسال الدعوة</Button>
        </div>
        {lastInvite && (
          <div className="mt-4 rounded-xl border border-line/70 bg-ink-900/50 p-3.5">
            <p className="mb-1.5 text-[12px] font-medium text-text-main">
              {lastInvite.email_sent ? `أُرسلت الدعوة إلى ${lastInvite.email}` : `الدعوة إلى ${lastInvite.email} جاهزة — أرسل الرابط يدوياً`}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <code dir="ltr" className="min-w-0 flex-1 truncate rounded-lg border border-line bg-surface px-2.5 py-1.5 font-mono text-[10.5px] text-text-secondary">{lastInvite.url}</code>
              <Button size="sm" variant="outline" icon={<Copy className="h-3.5 w-3.5" />} onClick={() => copyLink('last', lastInvite.url)}>نسخ</Button>
            </div>
            {!lastInvite.email_sent && (
              <p className="mt-1.5 text-[10.5px] text-text-muted">
                إرسال البريد يحتاج ضبط RESEND_API_KEY على الخادم — الرابط يعمل بدون ذلك.
              </p>
            )}
          </div>
        )}
      </Card>
    </>
  );
}

/* ============================= سجل التدقيق ============================= */

const ACTION_LABELS: Record<string, string> = {
  'organization.created': 'إنشاء الشركة',
  'organization.updated': 'تحديث الشركة',
  'agent.created': 'إنشاء وكيل',
  'agent.updated': 'تحديث وكيل',
  'agent.deleted': 'حذف وكيل',
  'knowledge.updated': 'تحديث المعرفة',
  'provider_settings.updated': 'تحديث مزود',
  'transfer_destination.created': 'إضافة جهة تحويل',
  'transfer_destination.updated': 'تحديث جهة تحويل',
  'transfer_destination.deleted': 'حذف جهة تحويل',
  'sip_trunk.created': 'إضافة خط SIP',
  'sip_trunk.updated': 'تحديث خط SIP',
  'sip_trunk.deleted': 'حذف خط SIP',
  'phone_number.created': 'إضافة رقم',
  'phone_number.updated': 'تحديث رقم',
  'phone_number.deleted': 'حذف رقم',
  'member.invited': 'دعوة عضو',
  'member.updated': 'تحديث عضو',
  'member.removed': 'إزالة عضو',
  'engine.test_session_started': 'بدء جلسة اختبار',
  'engine.test_session_ended': 'إنهاء جلسة اختبار',
  'engine.transfer_requested': 'طلب تحويل لموظف',
};

function AuditSection() {
  const { activeOrg } = useOrg();
  const { data, isLoading, isError, error, refetch } = useTeam(activeOrg?.id);

  if (isError) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  return (
    <Card>
      <CardHeader
        title="سجل التدقيق"
        subtitle="كل عملية حساسة داخل مساحة عملك — من أنجزها ومتى"
        icon={<ShieldCheck className="h-5 w-5" />}
      />
      {isLoading ? (
        <div className="space-y-2 p-5">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div>
      ) : !data || data.audit_logs.length === 0 ? (
        <p className="p-8 text-center text-[13px] text-text-secondary">لا توجد عمليات مسجلة بعد</p>
      ) : (
        <div className="divide-y divide-line/50">
          {data.audit_logs.map((log) => (
            <div key={log.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <div className={cn('flex h-8 w-8 items-center justify-center rounded-lg border',
                log.action.includes('deleted') || log.action.includes('removed')
                  ? 'border-red-500/20 bg-red-500/10 text-red-300'
                  : log.action.includes('created')
                  ? 'border-brand-500/20 bg-brand-500/10 text-brand-300'
                  : 'border-line bg-ink-800 text-text-muted')}>
                <ClipboardList className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] text-text-main">{ACTION_LABELS[log.action] || log.action}</p>
                <p className="text-[11px] text-text-secondary">
                  {log.user_email || 'النظام'} · {fmtDateTime(log.created_at)}
                  {log.entity_type ? ` · ${log.entity_type}` : ''}
                </p>
              </div>
              {log.details && Object.keys(log.details).length > 0 && (
                <span className="max-w-48 truncate font-mono text-[10px] text-text-secondary" dir="ltr">
                  {JSON.stringify(log.details)}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
