import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity, AlertTriangle, ArrowLeft, Check, Copy, Cpu, Database, FileJson, Gauge, KeyRound,
  Package, Play, Plus, Search, Terminal, Trash2, Volume2, Webhook, X, Zap,
} from 'lucide-react';
import { api } from '../../lib/api';
import { useOrg } from '../../contexts/OrgContext';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Button, Card, CardHeader, Field, Input, Modal, Select, Skeleton, Textarea } from '../ui';
import { ErrorState, PageHeader } from '../bits';
import { fmtDateTime, fmtNum, timeAgo } from '../../lib/format';
import { cn } from '../../lib/utils';

/* ================================ Overview ================================ */
export function DeveloperOverview() {
  const { activeOrg } = useOrg();
  const { data, isLoading, error, refetch } = useQuery<any>({
    queryKey: ['dev-overview', activeOrg?.id],
    queryFn: () => api('/api/developer-portal?section=overview', { orgId: activeOrg?.id }),
    enabled: Boolean(activeOrg),
  });
  if (error) return <ErrorState message={(error as Error).message} onRetry={refetch} />;
  const max = Math.max(...(data?.requests_by_day || []).map((d: any) => d.count), 1);
  return (
    <div>
      <PageHeader title="نظرة عامة — Developer Portal" description="حالة الـ API والتكاملات المتاحة فعلياً، حجم الطلبات، النشاط الأخير، وحالة تسليم Webhooks." />
      {isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-20" />)}</div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: 'Active API Keys', value: `${data?.active_keys ?? 0}/${data?.keys_count ?? 0}`, icon: KeyRound },
              { label: 'API Requests (30d)', value: fmtNum(data?.total_requests ?? 0), icon: Activity },
              { label: 'Success Rate', value: data?.success_rate == null ? '—' : `${data.success_rate}%`, icon: Zap },
              { label: 'Avg Latency', value: data?.avg_latency_ms == null ? '—' : `${data.avg_latency_ms}ms`, icon: Gauge },
            ].map((m) => (
              <Card key={m.label} className="p-4"><div className="flex items-center gap-2 text-text-secondary"><m.icon className="h-4 w-4" /><p className="text-[11px]">{m.label}</p></div>
                <p className="mt-1.5 font-mono text-[20px] font-semibold text-brand-300">{m.value}</p></Card>
            ))}
          </div>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader title="Request Volume (14 days)" subtitle="من سجلات developer_api_logs الفعلية" icon={<Activity className="h-5 w-5" />} />
              <div className="flex h-32 items-end gap-1 p-4">
                {(data?.requests_by_day || []).length === 0 ? (
                  <p className="w-full py-8 text-center text-[12px] text-text-secondary">لا طلبات بعد — استخدم API Explorer لإرسال أول طلب</p>
                ) : (data?.requests_by_day || []).map((d: any) => (
                  <div key={d.date} className="flex flex-1 flex-col items-center gap-1" title={`${d.date}: ${d.count}`}>
                    <div className="w-full rounded-t bg-gradient-to-t from-glow-500/30 to-glow-500/80" style={{ height: `${(d.count / max) * 100}%` }} />
                    <span className="text-[8px] text-text-secondary">{d.date.slice(5)}</span>
                  </div>
                ))}
              </div>
            </Card>
            <Card>
              <CardHeader title="Webhook Delivery Status" subtitle="حالة تسليم فعلي من آخر اختبار" icon={<Webhook className="h-5 w-5" />} />
              <div className="divide-y divide-line/50">
                {(data?.webhooks || []).length === 0 ? (
                  <p className="p-5 text-center text-[12px] text-text-secondary">لا Webhooks — <Link to="/developers/webhooks" className="text-glow-300 underline">أضف واحداً</Link></p>
                ) : (data?.webhooks || []).map((w: any) => (
                  <div key={w.id} className="flex items-center gap-2 px-5 py-3">
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-text-muted" dir="ltr">{w.url}</span>
                    <Badge tone={w.last_delivery_status === 'success' ? 'brand' : w.last_delivery_status ? 'red' : 'slate'}>{w.last_delivery_status || 'لم يُختبر'}</Badge>
                    <span className="font-mono text-[10.5px] text-text-secondary">{w.delivery_count || 0}</span>
                  </div>
                ))}
              </div>
            </Card>
          </div>
          <Card className="mt-4">
            <CardHeader title="Recent API Activity" subtitle="آخر 10 طلبات" icon={<FileJson className="h-5 w-5" />} />
            <div className="divide-y divide-line/50">
              {(data?.recent_activity || []).length === 0 ? <p className="p-6 text-center text-[12px] text-text-secondary">لا نشاط بعد</p> :
                (data?.recent_activity || []).map((l: any) => (
                  <div key={l.id} className="flex items-center gap-3 px-5 py-2.5 text-[11.5px]">
                    <Badge tone={l.status_code < 400 ? 'brand' : 'red'}>{l.status_code || 'ERR'}</Badge>
                    <span className="font-mono text-text-main" dir="ltr">{l.endpoint}</span>
                    <span className="flex-1" />
                    <span className="font-mono text-text-secondary">{l.duration_ms}ms</span>
                    <span className="text-text-secondary">{timeAgo(l.created_at)}</span>
                  </div>
                ))}
            </div>
          </Card>
          <Card className="mt-4 p-4">
            <p className="text-[12px] leading-6 text-text-muted"><span className="font-medium text-text-main">Environment:</span> {data?.environment} ·
              <span className="font-medium text-text-main"> Sandbox:</span> غير متوفر في البنية الحالية (معروض بصدق) ·
              <span className="font-medium text-text-main"> SDK Downloads:</span> غير متوفر — أمثلة cURL/JS/Python فقط</p>
          </Card>
        </>
      )}
    </div>
  );
}

/* ============================== API Explorer ============================== */
export function APIExplorer() {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const [method, setMethod] = useState('GET');
  const [path, setPath] = useState('/api/agents');
  const [body, setBody] = useState('');
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const ENDPOINTS = [
    'GET /api/agents', 'GET /api/calls', 'GET /api/usage-ledger', 'GET /api/knowledge',
    'GET /api/engine/status', 'POST /api/engine/session', 'POST /api/voices', 'GET /api/extension-workspace',
  ];
  const send = async () => {
    setBusy(true); setResult(null);
    try {
      const res = await api<any>('/api/developer-portal?section=explorer', {
        method: 'POST', orgId: activeOrg?.id,
        body: { method, path, body: body.trim() ? JSON.parse(body) : {} },
      });
      setResult(res);
      if (res.ok) push(`نجح الطلب (${res.status_code}) — ${res.duration_ms}ms`, 'success');
      else push(`فشل الطلب (${res.status_code || 'ERR'})`, 'error');
    } catch (err) {
      setResult({ ok: false, error: err instanceof Error ? err.message : 'خطأ' });
      push(err instanceof Error ? err.message : 'فشل الطلب', 'error');
    } finally { setBusy(false); }
  };
  return (
    <div>
      <PageHeader title="API Explorer" description="طلبات فعلية إلى مسارات البوطة المتاحة — الحالة والاستجابة وزمن التنفيذ حقيقية، لا نجاح محاكاة." />
      <Card className="p-5">
        <div className="flex flex-wrap gap-2">
          <Select value={`${method} ${path}`} onChange={(e) => { const [m, ...p] = e.target.value.split(' '); setMethod(m); setPath(p.join(' ')); }} className="min-w-64">
            {ENDPOINTS.map((e) => <option key={e} value={e}>{e}</option>)}
          </Select>
          <Button icon={<Play className="h-4 w-4" />} loading={busy} onClick={send}>إرسال الطلب</Button>
        </div>
        {method === 'POST' && (
          <Field label="Request Body (JSON)" hint="اختياري — يُرسل كما هو"><Textarea dir="ltr" className="mt-2 min-h-24 font-mono" value={body} onChange={(e) => setBody(e.target.value)} placeholder='{ "agent_id": "..." }' /></Field>
        )}
      </Card>
      {result && (
        <Card className="mt-4">
          <CardHeader title="الاستجابة الفعلية" subtitle={`${result.status_code ?? 'ERR'} · ${result.duration_ms ?? 0}ms · ${result.request_id || ''}`} icon={<Terminal className="h-5 w-5" />} />
          <div className="p-4">
            {result.error && <p className="mb-3 rounded-lg border border-red-500/20 bg-red-500/5 p-2.5 font-mono text-[11.5px] text-red-300" dir="ltr">{result.error}</p>}
            <pre className="max-h-80 overflow-auto rounded-xl border border-line/70 bg-ink-950 p-4 font-mono text-[11px] leading-6 text-glow-200" dir="ltr">{JSON.stringify(result.response ?? { note: 'لا استجابة' }, null, 2)}</pre>
          </div>
        </Card>
      )}
    </div>
  );
}

/* ================================ API Logs ================================ */
export function DeveloperLogs() {
  const { activeOrg } = useOrg();
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState('');
  const [errorOnly, setErrorOnly] = useState(false);
  const qs = `section=logs&page=${page}${filter ? `&endpoint=${encodeURIComponent(filter)}` : ''}${errorOnly ? '&error_only=true' : ''}`;
  const { data, isLoading } = useQuery<any>({ queryKey: ['dev-logs', qs, activeOrg?.id], queryFn: () => api(`/api/developer-portal?${qs}`, { orgId: activeOrg?.id }), enabled: Boolean(activeOrg) });
  return (
    <div>
      <PageHeader title="API Logs" description="سجل الطلبات الفعلية: المسار، الحالة، الزمن، الطابع الزمني، معرّف الطلب، والأخطاء." />
      <Card>
        <div className="flex flex-wrap items-center gap-3 border-b border-line/60 p-4">
          <div className="relative min-w-48 flex-1"><Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" /><Input className="ps-9" placeholder="تصفية بالمسار…" value={filter} onChange={(e) => { setFilter(e.target.value); setPage(1); }} /></div>
          <Button variant={errorOnly ? 'primary' : 'outline'} size="sm" onClick={() => setErrorOnly(!errorOnly)}>الأخطاء فقط</Button>
          <Badge tone="slate">{fmtNum(data?.total ?? 0)} طلب</Badge>
        </div>
        {isLoading ? <div className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div> : (
          <div className="divide-y divide-line/50">
            {(data?.logs || []).length === 0 ? <p className="p-10 text-center text-[12.5px] text-text-secondary">لا سجلات — أرسل طلباً من API Explorer</p> :
              (data?.logs || []).map((l: any) => (
                <div key={l.id} className="flex flex-wrap items-center gap-3 px-5 py-2.5 text-[11.5px]">
                  <Badge tone={l.status_code < 400 ? 'brand' : 'red'}>{l.status_code || 'ERR'}</Badge>
                  <span className="font-mono text-text-main" dir="ltr">{l.method} {l.endpoint}</span>
                  <span className="font-mono text-text-secondary" dir="ltr">{l.request_id}</span>
                  <span className="flex-1" />
                  {l.error && <span className="max-w-52 truncate text-red-300" title={l.error}>{l.error}</span>}
                  <span className="font-mono text-text-secondary">{l.duration_ms}ms</span>
                  <span className="text-text-secondary">{fmtDateTime(l.created_at)}</span>
                </div>
              ))}
            <div className="flex items-center justify-between p-4">
              <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>السابق</Button>
              <span className="font-mono text-[12px] text-text-secondary">{page} / {Math.ceil((data?.total || 0) / 25)}</span>
              <Button variant="secondary" size="sm" disabled={page >= Math.ceil((data?.total || 0) / 25)} onClick={() => setPage((p) => p + 1)}>التالي</Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

/* ============================ Usage & Limits ============================ */
export function DeveloperUsage() {
  const { activeOrg } = useOrg();
  const { data, isLoading } = useQuery<any>({ queryKey: ['dev-usage', activeOrg?.id], queryFn: () => api('/api/developer-portal?section=usage', { orgId: activeOrg?.id }), enabled: Boolean(activeOrg) });
  return (
    <div>
      <PageHeader title="Usage & Limits" description="الاستهلاك الفعلي لهذا الشهر من سجلات الاستخدام، وحدود المعدل، وتسليم Webhooks." />
      {isLoading ? <Skeleton className="h-40" /> : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="p-4"><p className="text-[11px] text-text-secondary">API Requests (شهر)</p><p className="mt-1 font-mono text-[20px] font-semibold text-brand-300">{fmtNum(data?.api_requests ?? 0)}</p></Card>
            <Card className="p-4"><p className="text-[11px] text-text-secondary">Rate Limit / key / min</p><p className="mt-1 font-mono text-[20px] font-semibold text-glow-300">{data?.rate_limits?.per_key_per_minute ?? '—'}</p></Card>
            <Card className="p-4"><p className="text-[11px] text-text-secondary">Webhook Deliveries</p><p className="mt-1 font-mono text-[20px] font-semibold text-text-main">{fmtNum(data?.webhook_deliveries ?? 0)}</p></Card>
            <Card className="p-4"><p className="text-[11px] text-text-secondary">Total Cost (SAR)</p><p className="mt-1 font-mono text-[20px] font-semibold text-text-main">{data?.total_cost ?? 0}</p></Card>
          </div>
          <Card className="mt-4">
            <CardHeader title="الاستهلاك حسب النوع" subtitle="من usage_records الفعلية" icon={<Gauge className="h-5 w-5" />} />
            <div className="divide-y divide-line/50">
              {(data?.usage_by_type || []).map((u: any) => (
                <div key={u.usage_type} className="flex items-center gap-3 px-5 py-3">
                  <span className="flex-1 font-mono text-[12px] text-text-main" dir="ltr">{u.usage_type}</span>
                  <span className="font-mono text-[12px] text-glow-300">{fmtNum(u.quantity)}</span>
                  <span className="font-mono text-[11.5px] text-text-secondary">{u.cost} ر.س</span>
                </div>
              ))}
              {(data?.usage_by_type || []).length === 0 && <p className="p-8 text-center text-[12px] text-text-secondary">لا استهلاك مسجل هذا الشهر</p>}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

/* ============================== Webhooks ============================== */
export function DeveloperWebhooks() {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>(['call.ended']);
  const [modal, setModal] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [testResult, setTestResult] = useState<any>(null);
  const { data, isLoading } = useQuery<any>({ queryKey: ['dev-webhooks', activeOrg?.id], queryFn: () => api('/api/developer-portal?section=webhooks', { orgId: activeOrg?.id }), enabled: Boolean(activeOrg) });
  const supported: { event: string; note: string }[] = data?.supported_events || [];

  const create = async () => {
    setBusy(true);
    try {
      const res = await api<any>('/api/developer-portal?section=webhooks', { method: 'POST', orgId: activeOrg?.id, body: { action: 'create', url, events } });
      setSecret(res.secret); push('أُنشئ Webhook — احفظ سر التوقيع الآن', 'success');
      queryClient.invalidateQueries({ queryKey: ['dev-webhooks'] });
    } catch (err) { push(err instanceof Error ? err.message : 'فشل الإنشاء', 'error'); }
    finally { setBusy(false); }
  };
  const test = async (id: string) => {
    setTestResult(null);
    try {
      const res = await api<any>('/api/developer-portal?section=webhooks', { method: 'POST', orgId: activeOrg?.id, body: { action: 'test', id } });
      setTestResult(res); push(res.ok ? `نجح التسليم (${res.status_code})` : 'فشل التسليم', res.ok ? 'success' : 'error');
      queryClient.invalidateQueries({ queryKey: ['dev-webhooks'] });
    } catch (err) { push(err instanceof Error ? err.message : 'فشل الاختبار', 'error'); }
  };
  const del = async (id: string) => {
    await api('/api/developer-portal?section=webhooks', { method: 'POST', orgId: activeOrg?.id, body: { action: 'delete', id } });
    push('حُذف', 'success'); queryClient.invalidateQueries({ queryKey: ['dev-webhooks'] });
  };

  return (
    <div>
      <PageHeader title="Webhooks" description="تهيئة النقاط والأحداث، تاريخ التسليم الفعلي، أحداث اختبار، وسر توقيع HMAC-SHA256 يظهر مرة واحدة."
        actions={data?.can_manage !== false ? <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setModal(true)}>إنشاء Webhook</Button> : undefined} />
      {isLoading ? <Skeleton className="h-40" /> : (
        <>
          <Card>
            <CardHeader title="الأحداث المدعومة فعلياً" subtitle="تنبع من المحرك والقنوات الموجودة" icon={<Webhook className="h-5 w-5" />} />
            <div className="grid gap-2 p-5 sm:grid-cols-2">
              {supported.map((s) => <div key={s.event} className="rounded-xl border border-line/60 bg-secondary/40 px-3.5 py-2.5">
                <p className="font-mono text-[11.5px] text-glow-300" dir="ltr">{s.event}</p><p className="mt-0.5 text-[11px] text-text-secondary">{s.note}</p></div>)}
            </div>
          </Card>
          <Card className="mt-4">
            <CardHeader title="نقاط الاستلام" subtitle="حالة التسليم من آخر اختبار فعلي" icon={<Webhook className="h-5 w-5" />} />
            <div className="divide-y divide-line/50">
              {(data?.webhooks || []).length === 0 ? <p className="p-8 text-center text-[12.5px] text-text-secondary">لا Webhooks بعد</p> :
                (data?.webhooks || []).map((w: any) => (
                  <div key={w.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                    <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-text-main" dir="ltr">{w.url}</span>
                    <span className="font-mono text-[10.5px] text-text-secondary" dir="ltr">{w.secret_masked}</span>
                    <Badge tone={w.last_delivery_status === 'success' ? 'brand' : w.last_delivery_status ? 'red' : 'slate'}>{w.last_delivery_status || 'لم يُختبر'}</Badge>
                    <span className="font-mono text-[10.5px] text-text-secondary">{w.delivery_count || 0}/{w.failure_count || 0}</span>
                    <Button size="sm" variant="outline" onClick={() => test(w.id)}>اختبار</Button>
                    {data?.can_manage !== false && <Button size="sm" variant="ghost" className="text-red-300" onClick={() => del(w.id)}><Trash2 className="h-3.5 w-3.5" /></Button>}
                  </div>
                ))}
            </div>
            {testResult && (
              <div className="border-t border-line/60 p-4">
                <p className={cn('rounded-lg p-3 font-mono text-[11.5px]', testResult.ok ? 'border border-brand-500/25 bg-brand-500/[0.06] text-brand-300' : 'border border-red-500/25 bg-red-500/5 text-red-300')} dir="ltr">
                  {testResult.status_code || 'ERR'} · {testResult.latency_ms}ms · {testResult.error || 'Delivered'}
                </p>
              </div>
            )}
          </Card>
        </>
      )}
      <Modal open={modal} onClose={() => { setModal(false); setSecret(null); }} title="إنشاء Webhook"
        footer={<div className="flex justify-end gap-2">{secret ? <Button onClick={() => { setModal(false); setSecret(null); }}>تم</Button> : <>
          <Button variant="ghost" onClick={() => setModal(false)}>إلغاء</Button>
          <Button loading={busy} onClick={create}>إنشاء</Button></>}</div>}>
        {secret ? (
          <div>
            <p className="mb-2 text-[12.5px] text-amber-300">سر التوقيع — يظهر مرة واحدة فقط:</p>
            <div className="flex items-center gap-2 rounded-lg border border-line bg-ink-950 p-3">
              <code className="flex-1 break-all font-mono text-[11px] text-glow-200" dir="ltr">{secret}</code>
              <Button size="sm" onClick={() => { navigator.clipboard?.writeText(secret); push('نُسخ', 'success'); }}><Copy className="h-3.5 w-3.5" /></Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <Field label="Endpoint URL (https)" required><Input dir="ltr" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/sawti/webhook" /></Field>
            <div><p className="mb-1.5 text-[12.5px] font-medium text-text-main">الأحداث</p>
              <div className="space-y-1.5">{supported.map((s) => (
                <label key={s.event} className="flex items-center justify-between rounded-lg border border-line/60 px-3 py-2">
                  <span className="font-mono text-[11.5px] text-text-main" dir="ltr">{s.event}</span>
                  <input type="checkbox" checked={events.includes(s.event)} onChange={(e) => setEvents((ev) => e.target.checked ? [...ev, s.event] : ev.filter((x) => x !== s.event))} className="h-4 w-4 accent-emerald-500" />
                </label>))}</div></div>
          </div>
        )}
      </Modal>
    </div>
  );
}

export { Copy, Play, Terminal, FileJson, Gauge, Volume2, Database, Cpu, Package, KeyRound, Webhook, ArrowLeft, AlertTriangle, Check, X, Zap, Activity };
