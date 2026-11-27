import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import {
  CalendarCheck, Check, Circle, CircleDashed, MessageSquareWarning, Package, PhoneForwarded,
  Play, Receipt, Search, Settings2, ShoppingBag, Star, Ticket, Trash2, UserPlus, Wand2, Zap,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Button, Card, CardHeader, Field, Input, Modal, Select, Skeleton, Switch, Tabs, Textarea } from '../components/ui';
import { ErrorState, PageHeader } from '../components/bits';
import { fmtDateTime, fmtNum } from '../lib/format';
import { cn } from '../lib/utils';

/* أيقونات الإضافات */
const EXT_ICONS: Record<string, typeof CalendarCheck> = {
  CalendarCheck, MessageSquareWarning, Ticket, ShoppingBag, UserPlus, PhoneForwarded, Star, Receipt, Wand2,
};

interface ExtPermission { key: string; label: string; sensitive?: boolean; required?: boolean; requires_external?: boolean; external_provider?: string; confirmation?: string }
interface ExtTool { name: string; description: string; inputs: string[] }
interface ExtensionRow {
  code: string; name: string; category: string; icon: string; description: string;
  supports_phone: boolean; supports_whatsapp: boolean; supports_widget: boolean;
  requires_external: boolean; external_provider?: string;
  fields: { key: string; label: string; type: string; required?: boolean; default?: string; help?: string; options?: string[] }[];
  permissions: ExtPermission[]; tools: ExtTool[];
  installed: boolean; status: 'enabled' | 'disabled' | 'needs_setup' | 'not_installed';
  agent_id: string | null; allowed_channels: string[]; external_status: string;
  config: Record<string, string>; permissionsList: string[];
}

interface ExtensionsData {
  extensions: ExtensionRow[];
  categories: Record<string, string>;
  future: { code: string; name: string; category: string; note: string }[];
  published_agents: { id: string; name: string }[];
  channel_labels: Record<string, string>;
}

interface ExtLog {
  id: string; extension_code: string; agent_id: string | null; channel: string | null;
  action: string; result: string; detail: any; error_message: string | null; created_at: string;
}

const STATUS_META: Record<string, { label: string; tone: 'brand' | 'amber' | 'slate' | 'sky' }> = {
  enabled: { label: 'مفعّلة', tone: 'brand' },
  disabled: { label: 'معطّلة', tone: 'slate' },
  needs_setup: { label: 'تحتاج إعداداً', tone: 'amber' },
  not_installed: { label: 'غير مثبتة', tone: 'sky' },
};

export default function Extensions() {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [modal, setModal] = useState<ExtensionRow | null>(null);
  const [logsExt, setLogsExt] = useState<string | null>(null);

  const { data, isLoading, isError, error, refetch } = useQuery<ExtensionsData>({
    queryKey: ['extensions', activeOrg?.id],
    queryFn: () => api('/api/extensions', { orgId: activeOrg?.id }),
    enabled: Boolean(activeOrg),
  });
  const logsQuery = useQuery<{ extension: any; config: any; logs: ExtLog[] }>({
    queryKey: ['extension-detail', logsExt, activeOrg?.id],
    queryFn: () => api(`/api/extensions?code=${logsExt}`, { orgId: activeOrg?.id }),
    enabled: Boolean(logsExt && activeOrg),
  });

  if (isError) return <ErrorState message={(error as Error).message} onRetry={refetch} />;

  const filtered = (data?.extensions || []).filter((e) => {
    const matchCat = category === 'all' || e.category === category;
    const matchSearch = !search || e.name.includes(search) || e.description.includes(search) || e.code.includes(search);
    return matchCat && matchSearch;
  });

  const act = async (code: string, action: string, extra: Record<string, unknown> = {}) => {
    try {
      const result = await api<{ ok?: boolean; note?: string; message?: string; status?: string }>('/api/extensions', {
        method: 'POST', orgId: activeOrg?.id, body: { code, action, ...extra },
      });
      push(result.note || result.message || 'تم التنفيذ', 'success');
      queryClient.invalidateQueries({ queryKey: ['extensions'] });
      queryClient.invalidateQueries({ queryKey: ['extension-detail'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر التنفيذ', 'error');
    }
  };

  return (
    <div>
      <PageHeader
        title="مركز الإضافات"
        description="وسّع قدرات وكلائك بأدوات جاهزة — الحجوزات، الشكاوى، التذاكر، العملاء المحتملون، التحويل البشري والتقييمات. كل إضافة تعمل ضمن بنية Extensions Engine مستقلة عن محرك الصوت."
      />

      {/* بحث وتصفية */}
      <Card className="mb-4 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-52 flex-1">
            <Search className="absolute inset-inline-start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" />
            <Input className="ps-9" placeholder="ابحث بالإضافة أو الوصف…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <Select value={category} onChange={(e) => setCategory(e.target.value)} className="w-44">
            <option value="all">كل المجالات</option>
            {Object.entries(data?.categories || {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </Select>
          <Badge tone="slate">{fmtNum(filtered.length)} إضافة</Badge>
        </div>
      </Card>

      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-52" />)}</div>
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {filtered.map((ext) => {
              const Icon = EXT_ICONS[ext.icon] || Package;
              const statusMeta = STATUS_META[ext.status] || STATUS_META.not_installed;
              const notConnected = ext.requires_external && ext.external_status !== 'connected';
              return (
                <Card key={ext.code} className="flex flex-col p-5">
                  <div className="flex items-start gap-3">
                    <div className="rounded-2xl border border-brand-500/20 bg-brand-500/[0.08] p-2.5 text-brand-400">
                      <Icon className="h-5 w-5" />
                    </div>
                    <div className="flex-1">
                      <div className="flex items-center gap-2">
                        <p className="text-[14.5px] font-semibold text-text-main">{ext.name}</p>
                        <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
                      </div>
                      <p className="mt-0.5 text-[11px] text-text-secondary">{data?.categories?.[ext.category] || ext.category}</p>
                    </div>
                  </div>
                  <p className="mt-3 flex-1 text-[12px] leading-6 text-text-muted">{ext.description}</p>

                  {/* القنوات */}
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {(['phone', 'whatsapp', 'widget'] as const).map((ch) => {
                      const supported = ch === 'phone' ? ext.supports_phone : ch === 'whatsapp' ? ext.supports_whatsapp : ext.supports_widget;
                      return (
                        <span key={ch} className={cn('rounded-md border px-2 py-0.5 text-[10.5px]',
                          supported ? 'border-glow-500/25 bg-glow-500/[0.06] text-glow-300' : 'border-line/60 text-text-secondary line-through')}>
                          {data?.channel_labels?.[ch]}
                        </span>
                      );
                    })}
                  </div>

                  {notConnected && (
                    <div className="mt-3 rounded-xl border border-amber-500/25 bg-amber-500/[0.05] px-3 py-2 text-[11px] leading-5 text-amber-300/90">
                      <span className="font-medium">Not Connected</span> — يتطلب {ext.external_provider}؛ لا تعمل هذه الخدمة حتى الربط.
                    </div>
                  )}

                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    {ext.code === 'ops_assistant' && (
                      <Button size="sm" variant="outline" icon={<Wand2 className="h-3.5 w-3.5" />} onClick={() => { window.history.pushState({}, '', '/app/ops'); window.dispatchEvent(new PopStateEvent('popstate')); }}>
                        افتح المساعد اللوجستي
                      </Button>
                    )}
                    {ext.installed ? (
                      <>
                        <Button size="sm" variant="outline" icon={<Settings2 className="h-3.5 w-3.5" />} onClick={() => setModal(ext)}>الإعدادات</Button>
                        <Button size="sm" variant="ghost" onClick={() => setLogsExt(ext.code)}>سجل العمليات</Button>
                        {ext.status === 'enabled' ? (
                          <Button size="sm" variant="ghost" className="text-amber-300" onClick={() => act(ext.code, 'disable')}>تعطيل</Button>
                        ) : (
                          <Button size="sm" onClick={() => act(ext.code, 'enable', { agent_id: ext.agent_id, allowed_channels: ext.allowed_channels })}>تفعيل</Button>
                        )}
                      </>
                    ) : (
                      <Button size="sm" icon={<Zap className="h-3.5 w-3.5" />} onClick={() => setModal(ext)}>تثبيت الإضافة</Button>
                    )}
                  </div>
                </Card>
              );
            })}
            {filtered.length === 0 && (
              <Card className="col-span-full p-10 text-center text-[13px] text-text-secondary">لا توجد إضافات مطابقة للبحث</Card>
            )}
          </div>

          {/* إضافات مستقبلية (Design-Ready) */}
          <Card className="mt-6">
            <CardHeader title="قابلة للإضافة مستقبلاً — دون تعديل محرك الصوت" subtitle="بنية Extension Registry + API Adapters + Webhooks جاهزة لاستقبالها" icon={<CircleDashed className="h-5 w-5" />} />
            <div className="grid gap-2 p-5 sm:grid-cols-2 lg:grid-cols-3">
              {(data?.future || []).map((f) => (
                <div key={f.code} className="rounded-xl border border-line/60 bg-secondary/40 px-3.5 py-3">
                  <div className="flex items-center justify-between">
                    <p className="text-[13px] text-text-main">{f.name}</p>
                    <Badge tone="slate">مستقبلية</Badge>
                  </div>
                  <p className="mt-1 text-[11px] leading-5 text-text-secondary">{f.note}</p>
                </div>
              ))}
            </div>
          </Card>
        </>
      )}

      {/* نافذة الإعدادات */}
      {modal && (
        <ExtensionSettings
          ext={modal}
          agents={data?.published_agents || []}
          onClose={() => setModal(null)}
          onSaved={() => { setModal(null); queryClient.invalidateQueries({ queryKey: ['extensions'] }); }}
        />
      )}

      {/* نافذة سجل العمليات */}
      <Modal open={Boolean(logsExt)} onClose={() => setLogsExt(null)} title={`سجل عمليات: ${logsExt ? data?.extensions.find((e) => e.code === logsExt)?.name : ''}`}
        subtitle="Success / Failed / Pending / Requires Human Approval — لا يُسجّل النجاح قبل تأكيد النظام">
        {logsQuery.isLoading ? (
          <div className="space-y-2">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
        ) : (logsQuery.data?.logs || []).length === 0 ? (
          <p className="py-8 text-center text-[12.5px] text-text-secondary">لا توجد عمليات بعد — اختبر الإضافة من إعداداتها</p>
        ) : (
          <div className="space-y-2">
            {(logsQuery.data?.logs || []).map((log) => (
              <div key={log.id} className="rounded-xl border border-line/60 bg-secondary/40 px-3.5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[11px] text-text-main" dir="ltr">{log.action}</span>
                  <Badge tone={log.result === 'success' ? 'brand' : log.result === 'failed' ? 'red' : 'amber'}>
                    {log.result === 'success' ? 'Success' : log.result === 'failed' ? 'Failed' : log.result === 'pending' ? 'Pending' : 'Requires Approval'}
                  </Badge>
                </div>
                <p className="mt-1 text-[11px] text-text-secondary">{fmtDateTime(log.created_at)} · {log.channel || '—'}</p>
                {log.error_message && <p className="mt-1 text-[11px] text-red-300">{log.error_message}</p>}
                {log.detail?.output && <p className="mt-1 text-[11px] text-glow-300/80">{log.detail.output}</p>}
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}

/* ------------------------------- إعدادات إضافة ------------------------------- */
function ExtensionSettings({ ext, agents, onClose, onSaved }: { ext: ExtensionRow; agents: { id: string; name: string }[]; onClose: () => void; onSaved: () => void }) {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const [agentId, setAgentId] = useState(ext.agent_id || agents[0]?.id || '');
  const [channels, setChannels] = useState<string[]>(ext.allowed_channels?.length ? ext.allowed_channels : ['phone']);
  const [perms, setPerms] = useState<string[]>(ext.permissionsList?.length ? ext.permissionsList : ext.permissions?.map((p: any) => p.key) || []);
  const [config, setConfig] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const f of ext.fields || []) {
      const raw = (ext.config || {})[f.key];
      init[f.key] = raw != null ? String(raw) : (f.default || '');
    }
    return init;
  });
  const [busy, setBusy] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);

  const toggle = (list: string[], setList: (v: string[]) => void, val: string) => {
    setList(list.includes(val) ? list.filter((v) => v !== val) : [...list, val]);
  };

  const save = async (enable: boolean) => {
    if (!agentId) { push('اختر الوكيل المرتبط بالإضافة', 'error'); return; }
    if (channels.length === 0) { push('حدد قناة واحدة على الأقل', 'error'); return; }
    const requiredPerms = ext.permissions.filter((p) => p.required).map((p) => p.key);
    const missing = requiredPerms.filter((p) => !perms.includes(p));
    if (missing.length) { push('امنح الصلاحيات المطلوبة أولاً', 'error'); return; }
    setBusy(true);
    try {
      const result = await api<{ ok?: boolean; note?: string }>('/api/extensions', {
        method: 'POST', orgId: activeOrg?.id,
        body: { code: ext.code, action: enable ? 'enable' : 'save', agent_id: agentId, allowed_channels: channels, permissions: perms, config },
      });
      push(result.note || 'تم الحفظ', 'success');
      onSaved();
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر الحفظ', 'error');
    } finally { setBusy(false); }
  };

  const test = async () => {
    setBusy(true); setTestResult(null);
    try {
      await save(false).catch(() => {});
      const result = await api<{ ok: boolean; message?: string; ref?: string; code?: string }>('/api/extensions', {
        method: 'POST', orgId: activeOrg?.id,
        body: { code: ext.code, action: 'test', channel: channels[0], tool: ext.tools[0]?.name, input: { date: 'غداً', time: '10:30', customer_name: 'اختبار', customer_phone: '0500000000', category: 'خدمة', priority: 'normal', subject: 'اختبار', type: 'عام', name: 'اختبار', interest: 'استفسار', source: 'مكالمة', rating: '5', note: 'اختبار', items: 'اختبار', customer: 'اختبار', order_ref: 'T1', booking_ref: 'B1', reason: 'اختبار', new_date: 'غداً', new_time: '11:00', ref: 'R1', status: 'متابعة', note_2: '', ticket_ref: 'T1', lead_ref: 'L1', destination: 'الاستقبال', range: '7d', description: 'اختبار' } },
      });
      setTestResult(result.ok ? `✓ نجح الاختبار — ${result.ref || result.message || 'الأداة تعمل'}` : `✗ ${result.message || 'فشل الاختبار'}`);
    } catch (err) {
      setTestResult(`✗ ${err instanceof Error ? err.message : 'فشل الاختبار'}`);
    } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} wide title={`إعدادات: ${ext.name}`} subtitle={ext.description.slice(0, 90) + '…'}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex gap-2">
            {ext.installed && <Button variant="ghost" className="text-red-300" icon={<Trash2 className="h-4 w-4" />} onClick={() => { void save(false).then(() => act0(ext.code)); }}>حذف الإعدادات</Button>}
          </div>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={test} loading={busy}>اختبار الإضافة</Button>
            <Button loading={busy} onClick={() => save(true)}>{ext.installed ? 'حفظ وتفعيل' : 'تثبيت وتفعيل'}</Button>
          </div>
        </div>
      }>
      <div className="space-y-5">
        {/* الوكيل */}
        <div>
          <p className="mb-2 text-[13px] font-semibold text-text-main">الوكيل المرتبط</p>
          <Select value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <option value="">— بدون ربط —</option>
            {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
          <p className="mt-1.5 text-[11px] text-text-secondary">الإضافات تُفعّل لوكلاء منشورين فقط — يظهر هنا المنشورون من وكلائك.</p>
        </div>

        {/* القنوات */}
        <div>
          <p className="mb-2 text-[13px] font-semibold text-text-main">القنوات المسموح بها</p>
          <div className="space-y-2">
            {(['phone', 'whatsapp', 'widget'] as const).map((ch) => {
              const supported = ch === 'phone' ? ext.supports_phone : ch === 'whatsapp' ? ext.supports_whatsapp : ext.supports_widget;
              return (
                <label key={ch} className={cn('flex items-center justify-between rounded-xl border px-4 py-2.5',
                  supported ? 'border-line/70 bg-secondary/40' : 'border-line/50 opacity-50')}>
                  <span className="text-[12.5px] text-text-main">
                    {ch === 'phone' ? 'المكالمات (Asterisk/SIP)' : ch === 'whatsapp' ? 'WhatsApp' : 'Website Widget'}
                    {!supported && <span className="text-text-secondary"> — غير مدعومة</span>}
                  </span>
                  <Switch checked={channels.includes(ch) && supported} onChange={(v) => v && supported && toggle(channels, setChannels, ch)} disabled={!supported} />
                </label>
              );
            })}
          </div>
        </div>

        {/* حقول الإعداد */}
        {(ext.fields || []).length > 0 && (
          <div>
            <p className="mb-2 text-[13px] font-semibold text-text-main">إعدادات الخدمة</p>
            <div className="grid gap-3 sm:grid-cols-2">
              {ext.fields.map((f) => (
                <Field key={f.key} label={f.label} hint={f.help} required={f.required}>
                  {f.type === 'secret' ? (
                    <Input dir="ltr" type="password" value={config[f.key] || ''} onChange={(e) => setConfig((c) => ({ ...c, [f.key]: e.target.value }))} placeholder="يُخزّن مشفّراً ولا يُعرض" />
                  ) : f.type === 'select' ? (
                    <Select value={config[f.key] || f.default || ''} onChange={(e) => setConfig((c) => ({ ...c, [f.key]: e.target.value }))}>
                      {(f.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
                    </Select>
                  ) : f.type === 'readonly' ? (
                    <Input disabled value={f.default || ''} />
                  ) : (
                    <Input dir={f.type === 'url' ? 'ltr' : 'rtl'} type={f.type === 'number' ? 'number' : 'text'} value={config[f.key] || ''} onChange={(e) => setConfig((c) => ({ ...c, [f.key]: e.target.value }))} />
                  )}
                </Field>
              ))}
            </div>
            {ext.requires_external && (
              <div className="mt-3 rounded-xl border border-amber-500/25 bg-amber-500/[0.05] px-3.5 py-2.5 text-[11.5px] leading-6 text-amber-300/90">
                ربط {ext.external_provider}: أدخل عنوان API ومفتاحه — حتى إتمام الربط تظهر الحالة <span className="font-semibold">Not Connected</span> ولا تعمل الأدوات الخارجية.
              </div>
            )}
          </div>
        )}

        {/* الصلاحيات */}
        <div>
          <p className="mb-2 text-[13px] font-semibold text-text-main">صلاحيات الوكيل</p>
          <div className="space-y-2">
            {ext.permissions.map((p) => {
              const active = perms.includes(p.key);
              return (
                <label key={p.key} className="flex items-start justify-between gap-3 rounded-xl border border-line/70 bg-secondary/40 px-4 py-3">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 text-[12.5px] text-text-main">
                      {p.label}
                      {p.required && <Badge tone="brand">مطلوبة</Badge>}
                      {p.sensitive && <Badge tone="amber">حساسة</Badge>}
                      {p.requires_external && <Badge tone="slate">خارجية</Badge>}
                    </p>
                    {p.confirmation && <p className="mt-0.5 text-[11px] text-text-secondary">{p.confirmation}</p>}
                  </div>
                  <Switch checked={active} onChange={(v) => toggle(perms, setPerms, p.key)} />
                </label>
              );
            })}
          </div>
        </div>

        {/* الأدوات */}
        <div>
          <p className="mb-2 text-[13px] font-semibold text-text-main">أدوات الوكيل (Tool Calling)</p>
          <div className="space-y-2">
            {ext.tools.map((t) => (
              <div key={t.name} className="rounded-xl border border-line/60 bg-secondary/40 px-3.5 py-2.5">
                <p className="font-mono text-[11.5px] text-glow-300" dir="ltr">{t.name}</p>
                <p className="mt-0.5 text-[11.5px] text-text-muted">{t.description}</p>
                <p className="mt-1 text-[10.5px] text-text-secondary">البيانات المطلوبة: {t.inputs.join('، ')}</p>
              </div>
            ))}
          </div>
        </div>

        {testResult && (
          <div className={cn('rounded-xl border px-4 py-3 text-[12.5px]', testResult.startsWith('✓') ? 'border-brand-500/25 bg-brand-500/[0.06] text-brand-300' : 'border-red-500/25 bg-red-500/[0.05] text-red-300')}>
            {testResult}
          </div>
        )}
      </div>
    </Modal>
  );

  async function act0(code: string) {
    await api('/api/extensions', { method: 'POST', orgId: activeOrg?.id, body: { code, action: 'delete' } });
    push('حُذفت إعدادات الإضافة — بقي سجل العمليات للأرشفة', 'info');
    onSaved();
  }
}

export { Package };
