import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, Bot, Check, MessageCircle, Plus, RefreshCw, Settings2, ShieldCheck, TestTube2, Trash2,
} from 'lucide-react';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Button, Card, CardHeader, Field, Input, Modal, Select, Skeleton, Switch, Textarea, Tabs } from '../components/ui';
import { ErrorState, PageHeader } from '../components/bits';
import { fmtDateTime } from '../lib/format';

interface Channel {
  id: string; name: string; whatsapp_number: string; business_name: string | null; provider: string;
  waba_id: string | null; phone_number_id: string | null; connection_status: string; webhook_status: string;
  assigned_agent_id: string | null; assigned_agent: { id: string; name: string; status: string } | null;
  ai_enabled: boolean; verify_token: string | null; access_token_masked: string | null; has_app_secret: boolean;
  last_sync_at: string | null; last_error: string | null; created_at: string;
  conversations_count: number; unread_total: number;
  effective_settings: Record<string, unknown>;
}

type Tab = 'connect' | 'settings';

const CONNECTION_LABELS: Record<string, { label: string; tone: 'brand' | 'red' | 'amber' | 'slate' }> = {
  connected: { label: 'متصل', tone: 'brand' }, error: { label: 'خطأ', tone: 'red' },
  pending: { label: 'بانتظار التحقق', tone: 'amber' }, disconnected: { label: 'غير متصل', tone: 'slate' },
};
const WEBHOOK_LABELS: Record<string, { label: string; tone: 'brand' | 'red' | 'slate' }> = {
  verified: { label: 'الويبهوك مُحقّق', tone: 'brand' }, failed: { label: 'الويبهوك فاشل', tone: 'red' }, not_configured: { label: 'الويبهوك غير مهيأ', tone: 'slate' },
};

export default function WhatsAppChannels() {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>('connect');
  const [modal, setModal] = useState<'new' | Channel | null>(null);
  const [form, setForm] = useState({ name: '', whatsapp_number: '', business_name: '', provider: 'meta_cloud', waba_id: '', phone_number_id: '', access_token: '', app_secret: '' });
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tokenModal, setTokenModal] = useState<Channel | null>(null);
  const [newToken, setNewToken] = useState('');
  const [settingsForm, setSettingsForm] = useState<Record<string, string>>({});

  const { data, isLoading, isError, error, refetch } = useQuery<{ channels: Channel[]; agents: { id: string; name: string; status: string }[] }>({
    queryKey: ['wa-channels', activeOrg?.id],
    queryFn: () => api(`/api/whatsapp/channels`, { orgId: activeOrg?.id }),
    enabled: Boolean(activeOrg),
    refetchInterval: 30000,
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['wa-channels'] });

  const create = async () => {
    setBusy(true); setFormError(null);
    try {
      await api('/api/whatsapp/channels', { method: 'POST', orgId: activeOrg?.id, body: form });
      push('تمت إضافة القناة — أكمل التحقق من الاتصال', 'success');
      setModal(null);
      refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'تعذر الإنشاء');
    } finally { setBusy(false); }
  };

  const act = async (channel: Channel, action: string, extra: Record<string, unknown> = {}) => {
    try {
      const result = await api<{ ok?: boolean; connected?: boolean; verified_name?: string; error?: string; ai_enabled?: boolean; settings?: Record<string, unknown> }>('/api/whatsapp/channels', {
        method: 'POST', orgId: activeOrg?.id, body: { id: channel.id, action, ...extra },
      });
      if (action === 'verify_connection' && result.connected === false) {
        push(result.error || 'تعذر التحقق من الاتصال', 'error');
      } else {
        push(action === 'verify_connection' ? `متصل — ${result.verified_name || ''}` : 'تم تنفيذ العملية', 'success');
      }
      refresh();
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر التنفيذ', 'error');
    }
  };

  const saveSettings = async (channel: Channel) => {
    setBusy(true);
    try {
      await api('/api/whatsapp/channels', { method: 'POST', orgId: activeOrg?.id, body: { id: channel.id, action: 'update_settings', settings: settingsForm } });
      push('تم حفظ إعدادات القناة', 'success');
      refresh();
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر الحفظ', 'error');
    } finally { setBusy(false); }
  };

  if (isError) return <ErrorState message={(error as Error).message} onRetry={refetch} />;

  return (
    <div>
      <PageHeader
        title="قنوات WhatsApp"
        description="اربط أرقام WhatsApp Business عبر Meta Cloud API (أو مزود BSP قابل للتبديل) — الرسائل تُعالج بوكلائك المنشورين مع معرفة شركتك."
        actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => { setModal('new'); setFormError(null); }}>ربط قناة</Button>}
      />

      <div className="mb-4"><Tabs<Tab> tabs={[{ id: 'connect', label: 'القنوات والاتصال', icon: <MessageCircle className="h-3.5 w-3.5" /> }, { id: 'settings', label: 'إعدادات المحادثة', icon: <Settings2 className="h-3.5 w-3.5" />}]} active={tab} onChange={setTab} /></div>

      {tab === 'connect' && (
        <>
          <Card className="mb-4 flex items-start gap-3 p-4">
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-brand-400" />
            <p className="text-[12px] leading-6 text-text-muted">
              ربط القناة يتم من هنا مباشرة (Phone Number ID + Access Token من Meta) — لا حاجة لدخول Meta Developer Dashboard في الرحلة الأساسية.
              Access Token وApp Secret يُشفّران AES-256 في الخادم ولا يظهران في الواجهة أبداً.
              نافذة خدمة 24 ساعة وقوالب الرسائل تُطبق تلقائياً وفق سياسات WhatsApp.
            </p>
          </Card>

          {isLoading ? (
            <div className="space-y-2">{Array.from({ length: 2 }).map((_, i) => <Skeleton key={i} className="h-32" />)}</div>
          ) : !data || data.channels.length === 0 ? (
            <Card className="p-10 text-center">
              <MessageCircle className="mx-auto h-8 w-8 text-text-secondary" />
              <p className="mt-3 text-[14px] text-text-main">لا توجد قنوات WhatsApp بعد</p>
              <p className="mt-1 max-w-md mx-auto text-[12.5px] leading-6 text-text-secondary">اربط رقم WhatsApp Business لشركتك ليبدأ وكيلك المنشور باستقبال الرسائل والرد عليها.</p>
              <Button className="mt-4" icon={<Plus className="h-4 w-4" />} onClick={() => setModal('new')}>ربط أول قناة</Button>
            </Card>
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {data.channels.map((channel) => (
                <Card key={channel.id} className="p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-glow-500/25 bg-glow-500/10 text-glow-300">
                        <MessageCircle className="h-5 w-5" />
                      </div>
                      <div>
                        <p className="text-[15px] font-semibold text-text-main">{channel.name}</p>
                        <p className="font-mono text-[11.5px] text-text-muted" dir="ltr">+{channel.whatsapp_number}</p>
                      </div>
                    </div>
                    <Badge tone={CONNECTION_LABELS[channel.connection_status]?.tone || 'slate'}>{CONNECTION_LABELS[channel.connection_status]?.label || channel.connection_status}</Badge>
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2 text-[11.5px]">
                    <Info label="اسم النشاط" value={channel.business_name || '—'} />
                    <Info label="المزوّد" value={channel.provider === 'meta_cloud' ? 'Meta Cloud API' : 'BSP'} />
                    <Info label="WABA ID" value={channel.waba_id || '—'} mono />
                    <Info label="Phone Number ID" value={channel.phone_number_id || '—'} mono />
                    <Info label="Token" value={channel.access_token_masked || 'بدون'} mono />
                    <Info label="آخر مزامنة" value={channel.last_sync_at ? fmtDateTime(channel.last_sync_at) : '—'} />
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Badge tone={WEBHOOK_LABELS[channel.webhook_status]?.tone || 'slate'}>{WEBHOOK_LABELS[channel.webhook_status]?.label || channel.webhook_status}</Badge>
                    <Badge tone={channel.ai_enabled ? 'brand' : 'amber'}>{channel.ai_enabled ? 'AI يعمل' : 'AI موقوف'}</Badge>
                    {channel.assigned_agent ? <Badge tone="teal">الوكيل: {channel.assigned_agent.name}</Badge> : <Badge tone="amber">بلا وكيل مرتبط</Badge>}
                    {channel.conversations_count > 0 && <Badge tone="slate">{channel.conversations_count} محادثة · {channel.unread_total} غير مقروء</Badge>}
                  </div>

                  {channel.last_error && (
                    <p className="mt-2.5 flex items-start gap-2 rounded-xl border border-red-500/20 bg-red-500/[0.05] px-3 py-2 text-[11px] leading-5 text-red-300">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{channel.last_error}
                    </p>
                  )}

                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <Button size="sm" icon={<TestTube2 className="h-3.5 w-3.5" />} onClick={() => act(channel, 'verify_connection')}>تحقق من الاتصال</Button>
                    <Button size="sm" variant="outline" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => { setTokenModal(channel); setNewToken(''); }}>تحديث Token</Button>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-text-secondary">AI</span>
                      <Switch checked={channel.ai_enabled} onChange={(v) => act(channel, 'toggle_ai', { ai_enabled: v })} />
                    </div>
                    <div className="w-44">
                      <Select value={channel.assigned_agent_id || ''} onChange={(e) => act(channel, 'set_agent', { assigned_agent_id: e.target.value })}>
                        <option value="">— اختر وكيلاً منشوراً —</option>
                        {(data.agents || []).filter((a) => a.status === 'published').map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </Select>
                    </div>
                    <Button size="sm" variant="ghost" className="text-text-secondary hover:text-red-400" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={async () => {
                      try { await api(`/api/whatsapp/channels?organization_id=${activeOrg?.id}&id=${channel.id}`, { method: 'DELETE', orgId: activeOrg?.id }); push('تم حذف القناة', 'success'); refresh(); } catch (err) { push((err as Error).message, 'error'); }
                    }} aria-label="حذف" />
                  </div>

                  {channel.webhook_status === 'not_configured' && channel.phone_number_id && (
                    <p className="mt-3 rounded-xl border border-line/70 bg-secondary/40 p-3 text-[11px] leading-6 text-text-secondary">
                      زبط الويبهوك في Meta: Webhook URL = <span className="font-mono text-text-muted" dir="ltr">/api/whatsapp/webhook</span> · Verify Token = <span className="font-mono text-text-muted" dir="ltr">{channel.verify_token}</span>
                    </p>
                  )}
                </Card>
              ))}
            </div>
          )}
        </>
      )}

      {tab === 'settings' && (
        <div className="grid gap-4 lg:grid-cols-2">
          {(data?.channels || []).map((channel) => (
            <ChannelSettings key={channel.id} channel={channel} onSave={saveSettings} busy={busy} />
          ))}
          {(!data || data.channels.length === 0) && (
            <Card className="p-8 text-center text-[13px] text-text-secondary">اربط قناة أولاً لضبط إعدادات المحادثة</Card>
          )}
        </div>
      )}

      <Modal open={modal === 'new'} onClose={() => setModal(null)} title="ربط قناة WhatsApp" wide
        subtitle="Meta Cloud API — بيانات الاعتماد تُشفّر ولا تُعرض لاحقاً"
        footer={<><Button variant="ghost" onClick={() => setModal(null)}>إلغاء</Button><Button loading={busy} onClick={create}>إضافة القناة</Button></>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="اسم القناة" required error={formError || undefined}><Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="واتساب النخبة" /></Field>
          <Field label="رقم WhatsApp" required hint="مع رمز الدولة، مثال 9665XXXXXXXX"><Input dir="ltr" value={form.whatsapp_number} onChange={(e) => setForm((f) => ({ ...f, whatsapp_number: e.target.value }))} placeholder="966512345678" /></Field>
          <Field label="اسم النشاط"><Input value={form.business_name} onChange={(e) => setForm((f) => ({ ...f, business_name: e.target.value }))} placeholder="عيادة النخبة" /></Field>
          <Field label="المزوّد">
            <Select value={form.provider} onChange={(e) => setForm((f) => ({ ...f, provider: e.target.value }))}>
              <option value="meta_cloud">Meta Cloud API</option><option value="bsp">مزود BSP</option>
            </Select>
          </Field>
          <Field label="WABA ID" hint="WhatsApp Business Account ID"><Input dir="ltr" value={form.waba_id} onChange={(e) => setForm((f) => ({ ...f, waba_id: e.target.value }))} placeholder="102345678901234" /></Field>
          <Field label="Phone Number ID" hint="من Meta — رقم القناة في Cloud API"><Input dir="ltr" value={form.phone_number_id} onChange={(e) => setForm((f) => ({ ...f, phone_number_id: e.target.value }))} placeholder="55667788990011" /></Field>
          <div className="sm:col-span-2"><Field label="Access Token" hint="يُشفّر AES-256 في الخادم — لن يُعرض مجدداً"><Input dir="ltr" type="password" value={form.access_token} onChange={(e) => setForm((f) => ({ ...f, access_token: e.target.value }))} placeholder="EAAG…" /></Field></div>
          <div className="sm:col-span-2"><Field label="App Secret (اختياري — للتحقق من توقيع الويبهوك)" hint="يُشفّر أيضاً — بدونه يُعلّم الحدث كغير مُتحقق التوقيع"><Input dir="ltr" type="password" value={form.app_secret} onChange={(e) => setForm((f) => ({ ...f, app_secret: e.target.value }))} placeholder="…" /></Field></div>
        </div>
      </Modal>

      <Modal open={Boolean(tokenModal)} onClose={() => setTokenModal(null)} title={`تحديث Access Token — ${tokenModal?.name || ''}`}
        subtitle="Token جديد يُشفّر فوراً ولا يُعرض"
        footer={<><Button variant="ghost" onClick={() => setTokenModal(null)}>إلغاء</Button><Button loading={busy} onClick={async () => {
          try { await api('/api/whatsapp/channels', { method: 'POST', orgId: activeOrg?.id, body: { id: tokenModal?.id, action: 'rotate_token', access_token: newToken } }); push('تم تحديث الـ Token', 'success'); setTokenModal(null); refresh(); } catch (err) { push((err as Error).message, 'error'); }
        }}>حفظ</Button></>}>
        <Field label="Access Token الجديد" hint="20 حرفاً على الأقل"><Input dir="ltr" type="password" value={newToken} onChange={(e) => setNewToken(e.target.value)} placeholder="EAAG…" /></Field>
      </Modal>
    </div>
  );
}

function Info({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-xl border border-line/60 bg-ink-900/50 px-3 py-2">
      <p className="text-[10px] text-text-secondary">{label}</p>
      <p className={`mt-0.5 truncate ${mono ? 'font-mono text-[10.5px]' : 'text-[12px]'} text-text-main`} dir={mono ? 'ltr' : 'rtl'}>{value}</p>
    </div>
  );
}

function ChannelSettings({ channel, onSave, busy }: { channel: Channel; onSave: (c: Channel) => void; busy: boolean }) {
  const s = channel.effective_settings || {};
  const [form, setForm] = useState<Record<string, string>>({
    welcome_message: String(s.welcome_message || ''),
    tone_of_voice: String(s.tone_of_voice || ''),
    dialect: String(s.dialect || 'saudi'),
    business_hours: String(s.business_hours || ''),
    out_of_office_message: String(s.out_of_office_message || ''),
    handover_note: String((s.human_handover as { note?: string })?.note || ''),
    escalation_keywords: ((s.escalation_rules as { keywords?: string[] })?.keywords || []).join('، '),
  });
  return (
    <Card className="p-5">
      <CardHeader title={`إعدادات: ${channel.name}`} subtitle="تُطبق على ردود AI في هذه القناة فقط" icon={<Settings2 className="h-5 w-5" />} />
      <div className="space-y-4 px-1 py-4">
        <Field label="رسالة الترحيب" hint="تُرسل مرة واحدة عند أول رسالة من العميل"><Textarea value={form.welcome_message} onChange={(e) => setForm((f) => ({ ...f, welcome_message: e.target.value }))} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="نبرة الحديث"><Input value={form.tone_of_voice} onChange={(e) => setForm((f) => ({ ...f, tone_of_voice: e.target.value }))} placeholder="ودود مهني" /></Field>
          <Field label="اللهجة">
            <Select value={form.dialect} onChange={(e) => setForm((f) => ({ ...f, dialect: e.target.value }))}>
              <option value="saudi">سعودية</option><option value="saudi_formal">فصحى بلمسة سعودية</option><option value="hijazi">حجازية</option><option value="najdi">نجدية</option><option value="msa">فصحى</option>
            </Select>
          </Field>
        </div>
        <Field label="ساعات العمل" hint="مثال: 9-21 — خارجها تُرسل رسالة خارج الدوام"><Input value={form.business_hours} onChange={(e) => setForm((f) => ({ ...f, business_hours: e.target.value }))} placeholder="9-21" /></Field>
        <Field label="رسالة خارج الدوام"><Textarea value={form.out_of_office_message} onChange={(e) => setForm((f) => ({ ...f, out_of_office_message: e.target.value }))} /></Field>
        <Field label="كلمات التصعيد للموظف" hint="مفصولة بفواصل — تُحوّل المحادثة لموظف فوراً"><Input value={form.escalation_keywords} onChange={(e) => setForm((f) => ({ ...f, escalation_keywords: e.target.value }))} placeholder="موظف، شكوى، اشتكي" /></Field>
        <Field label="رسالة التحويل البشري"><Input value={form.handover_note} onChange={(e) => setForm((f) => ({ ...f, handover_note: e.target.value }))} placeholder="سيتم تحويلك لموظفنا الآن" /></Field>
        <Button loading={busy} onClick={() => onSave({ ...channel, __settings: form } as Channel)}>حفظ إعدادات القناة</Button>
      </div>
    </Card>
  );
}
