import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import {
  AlertTriangle, Bell, CalendarDays, CheckCircle2, Clock, Database, ExternalLink, FileSpreadsheet, FolderOpen, Globe, Loader2, Play, RotateCw, Webhook,
  RefreshCw, ScrollText, Settings2, ShieldCheck, Table2, Trash2, Users, Wand2, XCircle,
} from 'lucide-react';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { useAuth } from '../contexts/AuthContext';
import { Badge, Button, Card, CardHeader, Modal, Select, Skeleton } from '../components/ui';
import { ErrorState, PageHeader } from '../components/bits';

/* مركز التكاملات — Zion Integration Hub (المرحلة 1)
   8 أقسام: نظرة عامة · الاتصالات · Google Sheets · Excel Online · Custom API · مطابقة البيانات · تاريخ المزامنة · السجلات */

interface Connection {
  id: string; provider: string; name: string; status: string;
  permissions: string[]; config: Record<string, unknown>;
  last_sync_at: string | null; next_sync_at: string | null;
  last_sync_status: string | null; last_error: string | null;
  sync_interval_minutes: number; entity_type: string | null;
  credentials_preview?: { connected: boolean; access_token: string | null; auth_type: string | null };
}
interface Job {
  id: string; connection_id: string; status: string; trigger: string | null;
  started_at: string; finished_at: string | null; duration_ms: number | null;
  error: string | null; stats: Record<string, number>;
}
interface LogRow { id: string; level: string; event: string; detail: Record<string, unknown>; created_at: string }
interface MapSuggestion { column: string; column_index?: number; field: string | null; type?: string; confidence?: number }

const PROVIDER_META: Record<string, { label: string; icon: typeof Globe; note: string }> = {
  google_sheets: { label: 'Google Sheets', icon: FileSpreadsheet, note: 'OAuth — جداول متعددة لكل شركة' },
  google_drive: { label: 'Google Drive', icon: FolderOpen, note: 'OAuth — سرد وقراءة الملفات النصية ومستندات Google' },
  google_calendar: { label: 'Google Calendar', icon: CalendarDays, note: 'OAuth — قراءة الأحداث وإنشاء مواعيد' },
  excel_online: { label: 'Microsoft Excel Online', icon: Table2, note: 'OAuth — Microsoft Graph' },
  microsoft_calendar: { label: 'Microsoft Outlook Calendar', icon: CalendarDays, note: 'OAuth — Microsoft Graph Calendar' },
  hubspot: { label: 'HubSpot CRM', icon: Users, note: 'Private App Token — جهات الاتصال' },
  custom_api: { label: 'Custom REST API', icon: Globe, note: 'API Key / Bearer / OAuth — قراءة وكتابة' },
};
const STATUS_TONES: Record<string, string> = {
  enabled: 'text-emerald-400 bg-emerald-400/10 border-emerald-400/30',
  needs_setup: 'text-amber-400 bg-amber-400/10 border-amber-400/30',
  needs_attention: 'text-red-400 bg-red-400/10 border-red-400/30',
  disabled: 'text-text-muted bg-secondary',
};
const STATUS_AR: Record<string, string> = {
  enabled: 'مفعّل', needs_setup: 'يحتاج إعداداً', needs_attention: 'يحتاج انتباهاً', disabled: 'معطّل',
  completed: 'مكتملة', failed: 'فشلت', running: 'تعمل', retry_scheduled: 'إعادة مجدولة', stale_lock_released: 'قفل متبقٍ أُلغي',
};
const ENTITY_AR: Record<string, string> = {
  shipment: 'شحنات', transport_request: 'طلبات نقل', trip: 'رحلات', vehicle: 'مركبات', driver: 'سائقون',
  customer: 'عملاء', delivery: 'تسليمات', tracking_event: 'أحداث تتبع', delivery_exception: 'استثناءات تسليم', logistics_task: 'مهام لوجستية',
};

const withOrg = (orgId: string | null, params?: Record<string, string>) =>
  `${orgId ? '?organization_id=' + orgId + (params ? '&' + Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&') : '') : ''}`;

interface ProviderDiagnostic {
  error_code: string;
  project_number?: string;
  recovery_url?: string | null;
  steps?: string[];
}

function extractDiagnosticFromText(text: string): ProviderDiagnostic | null {
  try {
    const m = String(text).match(/\[\[SAWTI_DIAG::([^\]]+)\]\]/);
    if (!m) return null;
    return JSON.parse(decodeURIComponent(m[1]));
  } catch { return null; }
}

export default function IntegrationsHub({ tab: tabProp = 'overview' }: { tab?: string; connectionId?: string | null }) {
  const { activeOrg } = useOrg();
  const [searchParams] = useSearchParams();
  // المعرف القانوني الموحّد للمزوّدين عبر الواجهة والخادم (excel_online = تبويب فقط)
  const CANONICAL_PROVIDER: Record<string, string> = {
    google_sheets: 'google_sheets', google_drive: 'google_drive', google_calendar: 'google_calendar',
    excel_online: 'microsoft_excel', microsoft_calendar: 'microsoft_calendar',
  };
  // اللسان الفعلي من ?tab= (روابط الألسنة تعمل بلا إعادة تحميل) — والـprop احتياطي
  const tab = (searchParams.get('tab') as string) || tabProp;
  const { user } = useAuth();
  const qc = useQueryClient();
  const orgId = activeOrg?.id || null;
  const [diagnostic, setDiagnostic] = useState<ProviderDiagnostic | null>(null);
  // كل رسالة من التبويبات قد تحمل تشخيص إصلاح من المزوّد
  const handleMessage = (m: string, d?: ProviderDiagnostic | null) => { setMessage(m); setDiagnostic(d || extractDiagnosticFromText(m)); };
  const [message, setMessage] = useState<string | null>(() => {
    // رسالة عودة المستخدم من مزوّد OAuth (نجاح/فشل) من معاملي الاستدعاء
    const params = new URLSearchParams(window.location.search);
    const oauth = params.get('oauth');
    const msg = params.get('message');
    return oauth && msg ? `${oauth === 'success' ? '✓ ' : '⚠ '}${msg}` : null;
  });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['integrations'] });
  };

  const { data: overview, isLoading } = useQuery<{ connections: Connection[]; summary: Record<string, unknown> }>({
    queryKey: ['integrations', 'overview', orgId],
    queryFn: () => api(`/api/integrations/sync?action=overview${withOrg(orgId).replace('?', '&')}`),
    enabled: !!orgId,
  });
  const { data: connectionsData } = useQuery<{ connections: Connection[] }>({
    queryKey: ['integrations', 'connections', orgId],
    queryFn: () => api(`/api/integrations/connections${withOrg(orgId)}`),
    enabled: !!orgId,
  });

  const connections = connectionsData?.connections || [];
  const summary = (overview?.summary || {}) as Record<string, unknown>;

  return (
    <div className="space-y-6">
      <PageHeader
        title="مركز التكاملات"
        description="اربط مصادر بياناتك (Google Sheets · Excel Online · REST API) وزامنها تلقائياً كل 15 دقيقة — بمطابقة حقول بمساعدة AI وسجل يعكس النتائج فعلياً."
        actions={
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-surface p-1">
            {[
              ['overview', 'نظرة عامة'], ['connections', 'الاتصالات'], ['google_sheets', 'Google Sheets'],
              ['google_drive', 'Google Drive'], ['google_calendar', 'Google Calendar'],
              ['excel_online', 'Excel Online'], ['microsoft_calendar', 'Outlook Calendar'],
              ['hubspot', 'HubSpot CRM'], ['custom_api', 'Custom API'], ['mapping', 'مطابقة البيانات'],
              ['webhooks', 'Webhooks'], ['history', 'تاريخ المزامنة'], ['logs', 'سجلات التكامل'],
            ].map(([k, label]) => (
              <Link key={k} to={`/app/integrations?tab=${k}`}
                className={`rounded-lg px-3 py-1.5 text-[11px] font-medium transition ${tab === k ? 'bg-accent text-surface' : 'text-text-secondary hover:text-text-main'}`}>
                {label}
              </Link>
            ))}
          </div>
        }
      />

      {message && (
        <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }}
          className="rounded-xl border border-accent/30 bg-accent/10 px-4 py-3 text-[12.5px] text-text-secondary">{message}</motion.div>
      )}

      {/* خطوات الإصلاح من المزوّد (مثل: تفعيل Google Sheets API في مشروع Cloud) */}
      {diagnostic && (
        <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }}
          className="rounded-xl border border-amber-400/40 bg-amber-400/[0.07] px-4 py-3.5">
          <p className="text-[12.5px] font-bold text-amber-500">خطوات الإصلاح</p>
          <ol className="mt-2 space-y-1 text-[12px] leading-6 text-text-secondary">
            {(diagnostic.steps || []).map((st, i) => (
              <li key={i} className="flex gap-2">
                <span className="mt-0.5 flex h-4 w-4 flex-none items-center justify-center rounded-full bg-amber-400/20 text-[9px] font-bold text-amber-500">{i + 1}</span>
                <span>{st}</span>
              </li>
            ))}
          </ol>
          {diagnostic.recovery_url && (
            <a href={diagnostic.recovery_url} target="_blank" rel="noreferrer"
              className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-amber-400/20 px-3 py-1.5 text-[11.5px] font-semibold text-amber-500 transition hover:bg-amber-400/30">
              <ExternalLink className="h-3.5 w-3.5" />فتح صفحة تفعيل الـAPI في Google Cloud
            </a>
          )}
          {diagnostic.project_number && (
            <p className="mt-2 text-[10px] text-text-muted">رقم مشروع Google Cloud: <span dir="ltr">{diagnostic.project_number}</span> — نفس المشروع الذي أنشأت منه بيانات تطبيق OAuth.</p>
          )}
        </motion.div>
      )}

      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-3">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-28" />)}</div>
      ) : (
        <>
          {tab === 'overview' && <OverviewTab summary={summary} connections={connections} onMessage={handleMessage} />}
          {(tab === 'connections') && <ConnectionsTab connections={connections} orgId={orgId} onMessage={handleMessage} />}
          {(tab === 'google_sheets' || tab === 'excel_online') && (
            <OAuthProviderTab provider={tab} connections={connections.filter((c) => c.provider === tab)} orgId={orgId} user={user?.email || ''} onMessage={handleMessage} />
          )}
          {['google_drive', 'google_calendar', 'microsoft_calendar', 'hubspot'].includes(tab) && (
            <ExtendedProviderTab provider={tab} connections={connections.filter((c) => c.provider === tab)} orgId={orgId} onMessage={handleMessage} />
          )}
          {tab === 'custom_api' && <CustomApiTab connections={connections.filter((c) => c.provider === 'custom_api')} orgId={orgId} onMessage={handleMessage} />}
          {tab === 'mapping' && <MappingTab connections={connections} orgId={orgId} onMessage={handleMessage} />}
          {tab === 'history' && <HistoryTab connections={connections} orgId={orgId} onMessage={handleMessage} />}
          {tab === 'webhooks' && <WebhooksTab connections={connections} orgId={orgId} onMessage={handleMessage} />}
          {tab === 'logs' && <LogsTab orgId={orgId} />}
        </>
      )}
    </div>
  );
}

/* ================= نظرة عامة ================= */
function OverviewTab({ summary, connections, onMessage }: { summary: Record<string, unknown>; connections: Connection[]; onMessage: (m: string) => void }) {
  const { activeOrg } = useOrg();
  const orgId = activeOrg?.id || null;
  const tick = useMutation({
    mutationFn: () => api<{ due_count: number }>(`/api/integrations/tick${orgId ? '?organization_id=' + orgId : ''}`, { method: 'POST' }),
    onSuccess: (r: { due_count: number }) => onMessage(`شُغّلت نبضة المجدول — ${r.due_count} اتصال مستحق`),
    onError: (e: Error) => onMessage(e.message),
  });
  const needsReview = Number(summary.needs_review || 0);
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {[
          { label: 'اتصالات', value: summary.connections_total, icon: Globe },
          { label: 'مفعّلة', value: summary.connections_enabled, icon: CheckCircle2 },
          { label: 'سجلات موحدة', value: summary.records_total, icon: Database },
          { label: 'تحتاج مراجعة', value: needsReview, icon: AlertTriangle, tone: needsReview ? 'text-amber-400' : '' },
          { label: 'كتابات معلقة', value: summary.pending_writes, icon: Clock },
        ].map((k) => (
          <Card key={String(k.label)} className="p-4 text-center">
            <k.icon className="mx-auto h-4 w-4 text-accent" />
            <p className={`mt-1.5 text-xl font-bold ${k.tone || 'text-text-main'}`}>{Number(k.value || 0)}</p>
            <p className="text-[10px] text-text-muted">{String(k.label)}</p>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader title="حالة الاتصالات والجدولة" subtitle="آخر/تالي مزامنة لكل اتصال — الافتراضي كل 15 دقيقة" icon={<Clock className="h-4 w-4" />}
          action={<Button size="sm" variant="outline" disabled={tick.isPending} onClick={() => tick.mutate()} icon={tick.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}>تشغيل المستحق الآن</Button>} />
        <div className="divide-y divide-line/60">
          {connections.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
              <div>
                <p className="text-[13px] font-semibold text-text-main">{c.name}</p>
                <p className="text-[10.5px] text-text-muted">{PROVIDER_META[c.provider]?.label} · {c.permissions.includes('write') ? 'قراءة وكتابة' : 'قراءة فقط'} · كل {c.sync_interval_minutes} دقيقة</p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="text-end">
                  <p className="text-[10.5px] text-text-secondary">آخر مزامنة: {c.last_sync_at ? new Date(c.last_sync_at).toLocaleString('ar-SA') : '—'}</p>
                  <p className="text-[10.5px] text-text-muted">التالية: {c.next_sync_at ? new Date(c.next_sync_at).toLocaleString('ar-SA') : '—'}</p>
                </div>
                <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-medium ${STATUS_TONES[c.status] || STATUS_TONES.disabled}`}>{STATUS_AR[c.status] || c.status}</span>
              </div>
            </div>
          ))}
          {!connections.length && <p className="px-5 py-8 text-center text-[12px] text-text-muted">لا اتصالات بعد — أنشئ اتصالاً من تبويب Google Sheets أو Excel Online أو Custom API.</p>}
        </div>
      </Card>

      {needsReview > 0 && (
        <div className="rounded-2xl border border-amber-400/30 bg-amber-400/[0.06] p-4 text-[12px] text-amber-300">
          <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle className="h-4 w-4" />{needsReview} تعارض تحتاج مراجعتك</p>
          <p className="mt-1 text-amber-300/80">النظام الخارجي هو مصدر الحقيقة — لكن تغييرات زيون غير المُرسلة على سجل تغيّر خارجياً تُعلّم «تحتاج مراجعة» ولا تُكتم بصمت. راجعها من تبويب مطابقة البيانات.</p>
        </div>
      )}
    </div>
  );
}

/* ================= الاتصالات ================= */
function ConnectionsTab({ connections, onMessage }: { connections: Connection[]; orgId: string | null; onMessage: (m: string) => void }) {
  const { activeOrg } = useOrg();
  const orgId = activeOrg?.id || null;
  const del = useMutation({
    mutationFn: (id: string) => api(`/api/integrations/connections?id=${id}${orgId ? '&organization_id=' + orgId : ''}`, { method: 'DELETE' }),
    onSuccess: () => onMessage('حُذف الاتصال ومطابقاته'),
    onError: (e: Error) => onMessage(e.message),
  });
  return (
    <Card>
      <CardHeader title="كل الاتصالات" subtitle="عزل صارم بين الشركات — بيانات الاعتماد مشفّرة داخل الخادم ولا تُعرض" icon={<Globe className="h-4 w-4" />} />
      <div className="divide-y divide-line/60">
        {connections.map((c) => {
          const Icon = PROVIDER_META[c.provider]?.icon || Globe;
          return (
            <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div className="flex items-start gap-3">
                <div className="mt-0.5 rounded-xl border border-line bg-secondary/50 p-2 text-accent"><Icon className="h-4 w-4" /></div>
                <div>
                  <p className="text-[13px] font-semibold text-text-main">{c.name}</p>
                  <p className="text-[10.5px] text-text-muted">{PROVIDER_META[c.provider]?.note}</p>
                  {c.last_error && <p className="mt-1 max-w-md text-[10px] text-red-400">{c.last_error}</p>}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {c.credentials_preview?.connected
                  ? <span className="flex items-center gap-1 text-[10px] text-emerald-400"><ShieldCheck className="h-3 w-3" />مربوط ({c.credentials_preview.auth_type})</span>
                  : <span className="text-[10px] text-amber-400">غير مربوط</span>}
                <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-medium ${STATUS_TONES[c.status] || STATUS_TONES.disabled}`}>{STATUS_AR[c.status] || c.status}</span>
                <a href={`/app/integrations?tab=${['excel_online', 'google_sheets', 'google_drive', 'google_calendar', 'microsoft_calendar', 'hubspot', 'custom_api'].includes(c.provider) ? c.provider : 'custom_api'}`}><Button size="sm" variant="outline" icon={<Settings2 className="h-3.5 w-3.5" />}>إعداد</Button></a>
                <Button size="sm" variant="ghost" className="text-red-300" onClick={() => del.mutate(c.id)} icon={<Trash2 className="h-3.5 w-3.5" />} />
              </div>
            </div>
          );
        })}
        {!connections.length && <p className="px-5 py-8 text-center text-[12px] text-text-muted">لا اتصالات بعد.</p>}
      </div>
    </Card>
  );
}

/* ================= Google Sheets / Excel Online ================= */
function OAuthProviderTab({ provider, connections, onMessage }: { provider: string; connections: Connection[]; orgId: string | null; user: string; onMessage: (m: string) => void }) {
  const { activeOrg } = useOrg();
  const orgId = activeOrg?.id || null;
  const meta = PROVIDER_META[provider];
  const [name, setName] = useState('');
  const start = useMutation({
    mutationFn: () => api<{ ok: boolean; auth_url?: string; message?: string }>(`/api/integrations/oauth?provider=${provider}${orgId ? '&organization_id=' + orgId : ''}`, { method: 'POST', body: { name } }),
    onSuccess: (r) => {
      if (r.auth_url) {
        onMessage('فُتحت صفحة تفويض المزوّد في نافذة جديدة — أكمل الربط هناك');
        window.open(r.auth_url, provider === 'google_sheets' ? 'google-oauth' : 'microsoft-oauth', 'width=520,height=680');
      } else onMessage(r.message || 'بيانات التطبيق غير مضبوطة بعد');
    },
    onError: (e: Error) => onMessage(e.message),
  });
  const test = useMutation({
    mutationFn: (connectionId: string) => api<{ [k: string]: unknown }>(`/api/integrations/providers?action=${provider === 'google_sheets' ? 'spreadsheets' : 'workbooks'}&connection_id=${connectionId}${orgId ? '&organization_id=' + orgId : ''}`),
    onSuccess: (r, connectionId) => {
      const items = ((r.spreadsheets || r.workbooks || []) as { id: string; name: string }[]);
      onMessage(items.length ? `نجح الاتصال — ${items.length} ${provider === 'google_sheets' ? 'جدول' : 'ملف عمل'} متاح` : 'نجح الاتصال — لا توجد ملفات متاحة لهذا الحساب');
      setPicked((prev) => (prev?.connectionId === connectionId ? null : { connectionId, items }));
    },
    onError: (e: Error) => onMessage(e.message),
  });

  /* اختيار الملف وورقة العمل + معاينة حقيقية (Google Sheets) — يخزّن الـID في config الاتصال */
  const [picked, setPicked] = useState<{ connectionId: string; items: { id: string; name: string }[] } | null>(null);
  const [sheets, setSheets] = useState<{ title: string }[] | null>(null);
  const [preview, setPreview] = useState<{ spreadsheet_name: string | null; worksheet: string; columns: string[]; total_rows: number; sample_rows: string[][]; worksheets: { title: string }[] } | null>(null);
  const selectFile = useMutation({
    mutationFn: (input: { connectionId: string; spreadsheetId: string; worksheet?: string }) =>
      api<{ ok: boolean; message: string; config: { spreadsheet_id: string; spreadsheet_name: string | null; worksheet: string | null } }>(`/api/integrations/providers?action=select_file${orgId ? '&organization_id=' + orgId : ''}`, { method: 'POST', body: { connection_id: input.connectionId, spreadsheet_id: input.spreadsheetId, worksheet: input.worksheet || undefined } }),
    onSuccess: (r) => { onMessage(r.message); setPicked(null); setSheets(null); doPreview.mutate({ connectionId: r.config.spreadsheet_id ? '' : '' }); },
    onError: (e: Error) => onMessage(e.message),
  });
  const doPreview = useMutation({
    mutationFn: (input: { connectionId: string }) =>
      api<{ preview: { spreadsheet_name: string | null; worksheet: string; columns: string[]; total_rows: number; sample_rows: string[][]; worksheets: { title: string }[] } }>(`/api/integrations/providers?action=preview${orgId ? '&organization_id=' + orgId : ''}`, { method: 'POST', body: { connection_id: input.connectionId } }),
    onSuccess: (r) => setPreview(r.preview),
    onError: (e: Error) => onMessage(e.message),
  });
  const loadSheets = useMutation({
    mutationFn: (input: { connectionId: string; spreadsheetId: string }) =>
      api<{ worksheets: { title: string; rows: number | null }[] }>(`/api/integrations/providers?action=worksheets&connection_id=${input.connectionId}&spreadsheet_id=${input.spreadsheetId}${orgId ? '&organization_id=' + orgId : ''}`),
    onSuccess: (r) => setSheets(r.worksheets || []),
    onError: (e: Error) => onMessage(e.message),
  });
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title={meta?.label || provider} subtitle={meta?.note} icon={meta ? <meta.icon className="h-4 w-4" /> : <Globe className="h-4 w-4" />} />
        <div className="p-5 pt-0">
          <p className="text-[11.5px] leading-7 text-text-secondary">
            يتطلب الربط OAuth حقيقياً بحساب مصرّح: البيانات تُخزّن مشفّرة داخل الخادم (AES-256-GCM) ولا تُعرض أبداً.
            بعد الربط اختر {provider === 'google_sheets' ? 'جدول البيانات وورقة العمل' : 'ملف العمل والجدول'} لكل اتصال — ويمكن تعدد الجداول لكل شركة.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="اسم الاتصال (اختياري)"
              className="flex-1 rounded-xl border border-line bg-surface px-3.5 py-2 text-[12.5px] outline-none focus:border-accent/60" />
            <Button onClick={() => start.mutate()} disabled={start.isPending}
              icon={start.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}>
              ربط الحساب عبر OAuth
            </Button>
          </div>
          <p className="mt-2 text-[10px] text-text-muted">Client ID/Secret تُضبط من لوحة المدير — حتى ضبطها تُعاد حالة صادقة «غير مضبوطة».</p>
        </div>
      </Card>
      <Card>
        <CardHeader title="اتصالات هذا المزوّد" icon={<Database className="h-4 w-4" />} />
        <div className="divide-y divide-line/60">
          {connections.map((c) => (
            <div key={c.id} className="contents">
              <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
              <div><p className="text-[12.5px] font-semibold text-text-main">{c.name}</p>
                <p className="text-[10px] text-text-muted">{STATUS_AR[c.status] || c.status}{c.last_sync_at ? ` · آخر مزامنة ${new Date(c.last_sync_at).toLocaleTimeString('ar-SA')}` : ''}</p></div>
              <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => test.mutate(c.id)} disabled={test.isPending}
                icon={test.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}>اختبار الاتصال</Button>
              {provider === 'google_sheets' && (
                <>
                  <Button size="sm" variant="outline" icon={<FileSpreadsheet className="h-3.5 w-3.5" />}
                    onClick={() => { test.mutate(c.id); }} disabled={test.isPending}>
                    {test.isPending && picked?.connectionId !== c.id ? 'جارٍ التحميل…' : picked?.connectionId === c.id ? 'إغلاق القائمة' : 'اختيار الملف'}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => doPreview.mutate({ connectionId: c.id })} disabled={doPreview.isPending}
                    icon={doPreview.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Table2 className="h-3.5 w-3.5" />}>معاينة البيانات</Button>
                </>
              )}
              </div>
            </div>
            {picked?.connectionId === c.id && (
              <div className="border-t border-line/60 bg-surface/60 px-5 py-4">
                {picked.items.length === 0 && <p className="text-[11.5px] text-text-muted">لا توجد جداول Google Sheets في هذا الحساب — أنشئ جدولاً في حساب Google نفسه.</p>}
                {picked.items.length > 0 && (
                  <>
                    <p className="mb-2 text-[11px] font-semibold text-text-secondary">اختر جدول البيانات:</p>
                    <div className="max-h-56 space-y-1 overflow-y-auto">
                      {picked.items.map((it) => (
                        <div key={it.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3 py-2">
                          <p className="flex-1 truncate text-[12px] text-text-main">{it.name}</p>
                          <Button size="sm" variant="outline"
                            onClick={() => selectFile.mutate({ connectionId: c.id, spreadsheetId: it.id })}
                            icon={selectFile.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}>تحديد</Button>
                        </div>
                      ))}
                    </div>
                  </>
                )}
                {sheets && (
                  <div className="mt-3">
                    <p className="mb-2 text-[11px] font-semibold text-text-secondary">ورقة العمل (اتركها فارغة لتُختار أول ورقة تلقائياً):</p>
                    <Select value="" onChange={(e) => { const w = e.target.value; if (w) selectFile.mutate({ connectionId: c.id, spreadsheetId: picked.items[0].id, worksheet: w }); }}>
                      <option value="">— تلقائي (أول ورقة) —</option>
                      {sheets.map((sh) => <option key={sh.title} value={sh.title}>{sh.title}</option>)}
                    </Select>
                  </div>
                )}
                {preview && (
                  <div className="mt-4 rounded-xl border border-line bg-surface p-4">
                    <p className="text-[12px] font-bold text-text-main">{preview.spreadsheet_name || 'الجدول المحدد'} — ورقة «{preview.worksheet}»</p>
                    <p className="mt-1 text-[10.5px] text-text-muted">{preview.total_rows} صف · {preview.columns.length} عمود</p>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {preview.columns.map((col) => <span key={col} className="rounded-full border border-line bg-secondary/50 px-2 py-0.5 text-[10px] text-text-secondary">{col || '—'}</span>)}
                    </div>
                    {preview.sample_rows.length > 0 && (
                      <div className="mt-3 overflow-x-auto">
                        <table className="w-full text-[10.5px]">
                          <tbody>
                            {preview.sample_rows.map((r, i) => (
                              <tr key={i} className="border-t border-line/50">
                                {r.slice(0, 8).map((cell, j) => <td key={j} className="px-2 py-1.5 text-text-secondary">{String(cell || '').slice(0, 24)}</td>)}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    <p className="mt-2 text-[9.5px] text-text-muted">المعاينة حقيقية من Google Sheets — انتقل إلى تبويب «مطابقة البيانات» لربط الأعمدة بحقول زيون.</p>
                  </div>
                )}
              </div>
            )}
            </div>
          ))}
          {!connections.length && <p className="px-5 py-6 text-center text-[11.5px] text-text-muted">لا اتصالات {meta?.label} بعد.</p>}
        </div>
      </Card>
    </div>
  );
}

/* ============ Google Drive / Google Calendar / Outlook Calendar / HubSpot ============ */
function ExtendedProviderTab({ provider, connections, onMessage }: { provider: string; connections: Connection[]; orgId: string | null; onMessage: (m: string) => void }) {
  const { activeOrg } = useOrg();
  const qc = useQueryClient();
  const orgId = activeOrg?.id || null;
  const meta = PROVIDER_META[provider];
  const isOAuth = provider !== 'hubspot';
  const [name, setName] = useState('');
  const [token, setToken] = useState('');
  const [items, setItems] = useState<{ connectionId: string; rows: { id: string; name: string }[] } | null>(null);

  const start = useMutation({
    mutationFn: () => api<{ ok: boolean; auth_url?: string; message?: string }>(`/api/integrations/oauth?provider=${provider}${orgId ? '&organization_id=' + orgId : ''}`, { method: 'POST', body: { name } }),
    onSuccess: (r) => {
      if (r.auth_url) {
        onMessage('فُتحت صفحة تفويض المزوّد في نافذة جديدة — أكمل الربط هناك');
        window.open(r.auth_url, provider.startsWith('google_') ? 'google-oauth' : 'microsoft-oauth', 'width=520,height=680');
      } else onMessage(r.message || 'بيانات التطبيق غير مضبوطة بعد');
    },
    onError: (e: Error) => onMessage(e.message),
  });

  const saveToken = useMutation({
    mutationFn: () => api<{ connection: { id: string } }>(`/api/integrations/connections${orgId ? '?organization_id=' + orgId : ''}`, {
      method: 'POST',
      body: { provider, name: name || 'HubSpot CRM', permissions: ['read', 'write'], status: 'enabled', credentials: { access_token: token.trim() } },
    }),
    onSuccess: () => {
      onMessage('حُفظ رمز HubSpot مشفّراً داخل الخادم');
      setName(''); setToken('');
      qc.invalidateQueries({ queryKey: ['integrations'] });
    },
    onError: (e: Error) => onMessage(e.message),
  });

  const test = useMutation({
    mutationFn: (connectionId: string) => {
      const action = provider === 'google_drive' ? 'drive_files' : provider === 'hubspot' ? 'hubspot_contacts' : 'calendar_events';
      return api<Record<string, unknown>>(`/api/integrations/providers?action=${action}&connection_id=${connectionId}${orgId ? '&organization_id=' + orgId : ''}`);
    },
    onSuccess: (r, connectionId) => {
      const raw = (r.files || r.events || r.contacts || []) as Record<string, unknown>[];
      const rows = raw.map((x) => ({
        id: String(x.id || ''),
        name: String(x.name || x.summary || [x.firstname, x.lastname].filter(Boolean).join(' ') || x.email || '—'),
      }));
      onMessage(rows.length ? `نجح الاتصال — ${rows.length} عنصر متاح` : 'نجح الاتصال — لا توجد عناصر متاحة لهذا الحساب');
      setItems({ connectionId, rows });
    },
    onError: (e: Error) => onMessage(e.message),
  });

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title={meta?.label || provider} subtitle={meta?.note} icon={meta ? <meta.icon className="h-4 w-4" /> : <Globe className="h-4 w-4" />} />
        <div className="p-5 pt-0">
          {isOAuth ? (
            <>
              <p className="text-[11.5px] leading-7 text-text-secondary">
                يتطلب الربط OAuth حقيقياً بحساب مصرّح — الرموز تُخزّن مشفّرة داخل الخادم (AES-256-GCM) ولا تُعرض أبداً.
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="اسم الاتصال (اختياري)"
                  className="flex-1 rounded-xl border border-line bg-surface px-3.5 py-2 text-[12.5px] outline-none focus:border-accent/60" />
                <Button onClick={() => start.mutate()} disabled={start.isPending}
                  icon={start.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}>
                  ربط الحساب عبر OAuth
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="text-[11.5px] leading-7 text-text-secondary">
                HubSpot CRM يستخدم رمز Private App (Access Token) من إعدادات حساب HubSpot — يُخزّن مشفّراً داخل الخادم.
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="اسم الاتصال (اختياري)"
                  className="flex-1 rounded-xl border border-line bg-surface px-3.5 py-2 text-[12.5px] outline-none focus:border-accent/60" />
                <input dir="ltr" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="pat-na1-…"
                  className="flex-1 rounded-xl border border-line bg-surface px-3.5 py-2 font-mono text-[12px] outline-none focus:border-accent/60" />
                <Button onClick={() => saveToken.mutate()} disabled={saveToken.isPending || token.trim().length < 10}
                  icon={saveToken.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}>
                  حفظ الرمز
                </Button>
              </div>
            </>
          )}
          <p className="mt-2 text-[10px] text-text-muted">
            {provider === 'google_drive' ? 'يستخدم نفس بيانات تطبيق Google OAuth — فعّل Google Drive API في مشروع Google Cloud.'
              : provider === 'google_calendar' ? 'يستخدم نفس بيانات تطبيق Google OAuth — فعّل Google Calendar API في مشروع Google Cloud.'
              : provider === 'microsoft_calendar' ? 'يستخدم نفس بيانات تطبيق Microsoft OAuth — صلاحية Calendars.ReadWrite.'
              : 'أنشئ Private App في HubSpot بصلاحية crm.objects.contacts وانسخ الـAccess Token.'}
          </p>
        </div>
      </Card>
      <Card>
        <CardHeader title="اتصالات هذا المزوّد" icon={<Database className="h-4 w-4" />} />
        <div className="divide-y divide-line/60">
          {connections.map((c) => (
            <div key={c.id}>
              <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                <div>
                  <p className="text-[12.5px] font-semibold text-text-main">{c.name}</p>
                  <p className="text-[10px] text-text-muted">{STATUS_AR[c.status] || c.status}{c.last_sync_at ? ` · آخر مزامنة ${new Date(c.last_sync_at).toLocaleTimeString('ar-SA')}` : ''}</p>
                </div>
                <Button size="sm" variant="outline" onClick={() => test.mutate(c.id)} disabled={test.isPending}
                  icon={test.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}>
                  {provider === 'google_drive' ? 'سرد الملفات' : provider === 'hubspot' ? 'قراءة جهات الاتصال' : 'قراءة الأحداث'}
                </Button>
              </div>
              {items?.connectionId === c.id && (
                <div className="border-t border-line/60 bg-surface/60 px-5 py-4">
                  {items.rows.length === 0 ? (
                    <p className="text-[11.5px] text-text-muted">لا عناصر متاحة.</p>
                  ) : (
                    <ul className="max-h-56 space-y-1 overflow-y-auto">
                      {items.rows.slice(0, 30).map((row) => (
                        <li key={row.id} className="truncate rounded-lg border border-line bg-surface px-3 py-1.5 text-[11.5px] text-text-main">{row.name}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          ))}
          {!connections.length && <p className="px-5 py-6 text-center text-[11.5px] text-text-muted">لا اتصالات {meta?.label} بعد.</p>}
        </div>
      </Card>
    </div>
  );
}

/* ================= Custom API ================= */
function CustomApiTab({ connections, onMessage }: { connections: Connection[]; orgId: string | null; onMessage: (m: string) => void }) {
  const { activeOrg } = useOrg();
  const orgId = activeOrg?.id || null;
  const [form, setForm] = useState({ name: '', base_url: '', read_path: '/items', update_path: '/items/{id}', method: 'GET', auth_type: 'api_key', secret: '', header_name: 'X-Api-Key', rows_path: 'items' });
  const create = useMutation({
    mutationFn: () => api<{ connection: Connection }>(`/api/integrations/connections${orgId ? '?organization_id=' + orgId : ''}`, {
      method: 'POST',
      body: {
        provider: 'custom_api', name: form.name || 'Custom API', permissions: ['read', 'write'],
        config: { base_url: form.base_url.replace(/\/$/, ''), endpoints: { read: { path: form.read_path, method: 'GET' }, update: { path: form.update_path, method: 'PUT' } }, rows_path: form.rows_path },
        credentials: { auth: { type: form.auth_type, api_key: form.auth_type === 'api_key' ? form.secret : undefined, bearer_token: form.auth_type === 'bearer' ? form.secret : undefined, header_name: form.header_name } },
        status: 'enabled',
      },
    }),
    onSuccess: (r) => onMessage(`أُنشئ اتصال «${r.connection.name}» — بيانات الاعتماد مشفّرة داخل الخادم`),
    onError: (e: Error) => onMessage(e.message),
  });
  const testRead = useMutation({
    mutationFn: (connectionId: string) => api<{ message: string; rows_fetched: number; sample: Record<string, unknown>[] }>(`/api/integrations/providers?action=rest_test${orgId ? '&organization_id=' + orgId : ''}`, { method: 'POST', body: { connection_id: connectionId } }),
    onSuccess: (r) => onMessage(`${r.message} — عينة أول سجل: ${JSON.stringify(r.sample?.[0] || {}).slice(0, 90)}`),
    onError: (e: Error) => onMessage(e.message),
  });
  const testWrite = useMutation({
    mutationFn: (input: { connection_id: string; external_id: string }) => api<{ message: string }>(`/api/integrations/providers?action=rest_write_test${orgId ? '&organization_id=' + orgId : ''}`, { method: 'POST', body: { ...input, payload: { note: 'اختبار كتابة من زيون' } } }),
    onSuccess: (r) => onMessage(r.message),
    onError: (e: Error) => onMessage(e.message),
  });
  const [writeId, setWriteId] = useState('');
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title="Custom REST API" subtitle="Base URL + نقاط نهاية معرّفة + مصادقة (API Key / Bearer / OAuth) — لا طلبات حرة" icon={<Globe className="h-4 w-4" />} />
        <div className="grid gap-3 p-5 pt-0 md:grid-cols-2">
          {([
            ['name', 'اسم الاتصال', 'Custom API'], ['base_url', 'Base URL (https فقط)', 'https://api.example.com/v1'],
            ['read_path', 'مسار القراءة', '/items'], ['update_path', 'مسار التحديث ({id})', '/items/{id}'],
            ['rows_path', 'مسار الصفوف في الاستجابة', 'items'], ['header_name', 'اسم ترويسة المفتاح', 'X-Api-Key'],
          ] as const).map(([k, label, ph]) => (
            <div key={k}>
              <label className="mb-1 block text-[10.5px] text-text-muted">{label}</label>
              <input value={String(form[k])} onChange={(e) => setForm({ ...form, [k]: e.target.value })} placeholder={ph} dir={k === 'name' || k === 'rows_path' ? 'rtl' : 'ltr'}
                className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-[12.5px] outline-none focus:border-accent/60" />
            </div>
          ))}
          <div>
            <label className="mb-1 block text-[10.5px] text-text-muted">نوع المصادقة</label>
            <Select value={form.auth_type} onChange={(e) => setForm({ ...form, auth_type: e.target.value })}>
              <option value="api_key">API Key</option><option value="bearer">Bearer Token</option>
            </Select>
          </div>
          <div>
            <label className="mb-1 block text-[10.5px] text-text-muted">المفتاح / التوكن (يُشفَّر داخل الخادم)</label>
            <input value={form.secret} onChange={(e) => setForm({ ...form, secret: e.target.value })} type="password" dir="ltr"
              className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-[12.5px] outline-none focus:border-accent/60" />
          </div>
        </div>
        <div className="px-5 pb-5">
          <Button onClick={() => create.mutate()} disabled={!form.base_url || create.isPending}
            icon={create.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Globe className="h-4 w-4" />}>إنشاء الاتصال</Button>
          <p className="mt-2 text-[10px] text-text-muted">حماية SSRF: HTTPS فقط، ولا IP خاصة ولا نقاط metadata — ويُرفض أي رابط غير آمن عند الإنشاء.</p>
        </div>
      </Card>
      <Card>
        <CardHeader title="اتصالات Custom API" subtitle="اختبار حقيقي للقراءة والكتابة قبل الاعتماد" icon={<Settings2 className="h-4 w-4" />} />
        <div className="divide-y divide-line/60">
          {connections.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5">
              <div><p className="text-[12.5px] font-semibold text-text-main">{c.name}</p>
                <p className="text-[10px] text-text-muted" dir="ltr">{String((c.config as Record<string, unknown>).base_url || '')}</p></div>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => testRead.mutate(c.id)} disabled={testRead.isPending}
                  icon={testRead.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}>اختبار قراءة</Button>
                <div className="flex items-center gap-1">
                  <input value={writeId} onChange={(e) => setWriteId(e.target.value)} placeholder="معرّف سجل" dir="ltr" className="w-24 rounded-lg border border-line bg-surface px-2 py-1 text-[11px]" />
                  <Button size="sm" variant="ghost" onClick={() => testWrite.mutate({ connection_id: c.id, external_id: writeId })} disabled={!writeId || testWrite.isPending}>اختبار كتابة</Button>
                </div>
              </div>
            </div>
          ))}
          {!connections.length && <p className="px-5 py-6 text-center text-[11.5px] text-text-muted">لا اتصالات بعد.</p>}
        </div>
      </Card>
    </div>
  );
}

/* ================= مطابقة البيانات ================= */
function MappingTab({ connections, onMessage }: { connections: Connection[]; orgId: string | null; onMessage: (m: string, d?: ProviderDiagnostic | null) => void }) {
  const { activeOrg } = useOrg();
  const orgId = activeOrg?.id || null;
  const [connectionId, setConnectionId] = useState(connections[0]?.id || '');
  const [entityType, setEntityType] = useState('shipment');
  const [mappings, setMappings] = useState<MapSuggestion[]>([]);
  const activeConnection = connections.find((c) => c.id === connectionId);

  const detect = useMutation({
    mutationFn: () => api<{ columns: { name: string }[]; suggestions: MapSuggestion[]; sample: unknown[][]; source_error: string | null; note: string }>(
      `/api/integrations/mapping?action=suggest&connection_id=${connectionId}&entity_type=${entityType}${orgId ? '&organization_id=' + orgId : ''}`
    ),
    onSuccess: (r) => {
      setMappings(r.suggestions);
      if (r.source_error) {
        const msg = String(r.source_error).replace(/ \[\[SAWTI_DIAG::[^\]]+\]\]/, '');
        onMessage(`تعذر قراءة الرؤوس: ${msg}`, extractDiagnosticFromText(r.source_error));
      } else {
        onMessage(`${r.note} — ${r.suggestions.filter((s) => s.field).length}/${r.suggestions.length} عمود مطابَق`);
      }
    },
    onError: (e: Error) => onMessage(e.message),
  });
  const activate = useMutation({
    mutationFn: () => api<{ message: string }>(`/api/integrations/mapping?action=activate${orgId ? '?organization_id=' + orgId : ''}`, {
      method: 'POST', body: { connection_id: connectionId, entity_type: entityType, mappings, sample_rows: [] },
    }),
    onSuccess: (r) => onMessage(r.message),
    onError: (e: Error) => onMessage(e.message),
  });
  const validate = useMutation({
    mutationFn: () => api<{ validation: { verified: boolean; issues: { level: string; message: string }[]; summary: Record<string, unknown> } }>(
      `/api/integrations/mapping?action=validate${orgId ? '?organization_id=' + orgId : ''}`,
      { method: 'POST', body: { mappings, entity_type: entityType, sample_rows: [], write_enabled: activeConnection?.permissions.includes('write') } }
    ),
    onSuccess: (r) => onMessage(r.validation.verified ? `المطابقة مُتحققة ✓ — ${JSON.stringify(r.validation.summary)}` : `أخطاء: ${r.validation.issues.map((i) => i.message).join(' · ')}`),
  });
  const conflicts = useQuery<{ records: { id: string; external_id: string; conflict: Record<string, unknown> | null }[] }>({
    queryKey: ['integrations', 'conflicts', orgId],
    queryFn: () => api(`/api/integrations/sync?action=records&needs_review=true${orgId ? '&organization_id=' + orgId : ''}`),
    enabled: !!orgId,
  });
  const resolve = useMutation({
    mutationFn: (input: { record_id: string; choose: 'external' | 'sawti' }) => api<{ message: string }>(`/api/integrations/mapping?action=resolve_conflict${orgId ? '?organization_id=' + orgId : ''}`, { method: 'POST', body: input }),
    onSuccess: (r: { message: string }) => onMessage(r.message),
  });

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title="مطابقة الحقول بمساعدة AI" subtitle="كشف تلقائي للأعمدة (عربي/إنجليزي) + اقتراحات + تحقق أنواع + معاينة قبل التفعيل" icon={<Wand2 className="h-4 w-4" />} />
        <div className="p-5 pt-0">
          <div className="grid gap-3 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-[10.5px] text-text-muted">الاتصال</label>
              <Select value={connectionId} onChange={(e) => setConnectionId(e.target.value)}>
                <option value="">— اختر اتصالاً —</option>
                {connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </div>
            <div>
              <label className="mb-1 block text-[10.5px] text-text-muted">نوع الكيان</label>
              <Select value={entityType} onChange={(e) => setEntityType(e.target.value)}>
                {Object.entries(ENTITY_AR).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </div>
            <div className="flex items-end">
              <Button disabled={!connectionId || detect.isPending} onClick={() => detect.mutate()}
                icon={detect.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wand2 className="h-4 w-4" />}>اكشف الأعمدة واقترح</Button>
            </div>
          </div>

          {mappings.length > 0 && (
            <div className="mt-4 space-y-2">
              {mappings.map((m, i) => (
                <div key={m.column} className="flex flex-wrap items-center gap-2">
                  <span className="w-40 truncate rounded-lg border border-line bg-secondary/50 px-2.5 py-1.5 text-[11.5px]" dir="auto">{m.column}</span>
                  <span className="text-text-muted">←</span>
                  <Select value={m.field || ''} onChange={(e) => setMappings(mappings.map((x, j) => (j === i ? { ...x, field: e.target.value || null } : x)))} className="flex-1">
                    <option value="">— بلا مطابقة —</option>
                    {Object.keys(FIELD_HINTS[entityType] || {}).map((f) => <option key={f} value={f}>{f}</option>)}
                  </Select>
                  {m.confidence != null && <span className={`text-[9.5px] ${Number(m.confidence) > 0.7 ? 'text-emerald-400' : 'text-amber-400'}`}>{Math.round(Number(m.confidence) * 100)}%</span>}
                </div>
              ))}
              <div className="flex flex-wrap gap-2 pt-2">
                <Button size="sm" variant="outline" onClick={() => validate.mutate()} disabled={validate.isPending} icon={<ShieldCheck className="h-3.5 w-3.5" />}>تحقق ومعاينة</Button>
                <Button size="sm" onClick={() => activate.mutate()} disabled={activate.isPending}
                  icon={activate.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}>تفعيل المطابقة</Button>
              </div>
              <p className="text-[9.5px] text-text-muted">لا تُفعّل مطابقة غير مُتحققة — قد تسبب تحديثات مدمرة.</p>
            </div>
          )}
        </div>
      </Card>

      <Card>
        <CardHeader title="تعارضات تحتاج مراجعة" subtitle="النظام الخارجي مصدر الحقيقة — لكن لا كتم صمت لتغييرات متعارضة" icon={<AlertTriangle className="h-4 w-4" />} />
        <div className="divide-y divide-line/60">
          {(conflicts.data?.records || []).map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div><p className="text-[12px] font-semibold text-text-main" dir="ltr">{r.external_id}</p>
                <p className="text-[10px] text-text-muted">تعارض بين نسخة زيون والنسخة الخارجية — اختر الأصلح.</p></div>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => resolve.mutate({ record_id: r.id, choose: 'external' })} icon={<Globe className="h-3.5 w-3.5" />}>الأولوية للخارجي</Button>
                <Button size="sm" variant="outline" onClick={() => resolve.mutate({ record_id: r.id, choose: 'sawti' })}>الأولوية لبيانات زيون</Button>
              </div>
            </div>
          ))}
          {!(conflicts.data?.records || []).length && <p className="px-5 py-6 text-center text-[11.5px] text-text-muted">لا تعارضات — كل شيء متزامن بلا خلاف.</p>}
        </div>
      </Card>
    </div>
  );
}
const FIELD_HINTS: Record<string, Record<string, string>> = {
  shipment: { reference: 'رقم الشحنة', status: 'الحالة', customer_name: 'اسم العميل', customer_phone: 'جوال العميل', plate_number: 'رقم اللوحة', expected_delivery: 'التسليم المتوقع', origin: 'المنشأ', destination: 'الوجهة' },
  transport_request: { reference: 'المرجع', status: 'الحالة', pickup: 'الالتقاط', dropoff: 'التسليم', requested_at: 'تاريخ الطلب' },
  trip: { reference: 'المرجع', status: 'الحالة', driver: 'السائق', vehicle: 'المركبة', started_at: 'البداية', ended_at: 'النهاية' },
  vehicle: { plate_number: 'اللوحة', type: 'النوع', capacity: 'السعة', status: 'الحالة' },
  driver: { name: 'الاسم', phone: 'الجوال', license: 'الرخصة', status: 'الحالة' },
  customer: { name: 'الاسم', phone: 'الجوال', email: 'البريد', address: 'العنوان' },
  delivery: { reference: 'المرجع', shipment_id: 'الشحنة', status: 'الحالة', delivered_at: 'وقت التسليم', receiver: 'المستلم' },
  tracking_event: { event: 'الحدث', location: 'الموقع', occurred_at: 'الوقت', shipment_id: 'الشحنة' },
  delivery_exception: { type: 'النوع', reason: 'السبب', resolved: 'محلول؟', occurred_at: 'الوقت', shipment_id: 'الشحنة' },
  logistics_task: { title: 'العنوان', status: 'الحالة', assignee: 'المكلّف', due_at: 'الاستحقاق', priority: 'الأولوية' },
};

/* ================= Webhooks (المرحلة 2) ================= */
function WebhooksTab({ connections, onMessage }: { connections: Connection[]; orgId: string | null; onMessage: (m: string) => void }) {
  const { activeOrg } = useOrg();
  const orgId = activeOrg?.id || null;
  const [connectionId, setConnectionId] = useState(connections[0]?.id || '');
  const [secretShown, setSecretShown] = useState<string | null>(null);
  const endpoint = useQuery<{ endpoint: { id: string; inbound_path: string; events: string[]; target_url: string | null; secret_version: number; status: string } | null }>({
    queryKey: ['integrations', 'webhook-endpoint', orgId, connectionId],
    queryFn: () => api(`/api/integrations/webhooks?action=endpoint&connection_id=${connectionId}${orgId ? '&organization_id=' + orgId : ''}`),
    enabled: !!orgId && !!connectionId,
  });
  const deliveries = useQuery<{ deliveries: { id: string; direction: string; event_type: string; status: string; attempts: number; response_status: number | null; error_message: string | null; created_at: string }[] }>({
    queryKey: ['integrations', 'webhook-deliveries', orgId, connectionId],
    queryFn: () => api(`/api/integrations/webhooks?action=deliveries&connection_id=${connectionId}${orgId ? '&organization_id=' + orgId : ''}`),
    enabled: !!orgId && !!connectionId,
  });
  const rotate = useMutation({
    mutationFn: () => api<{ secret: string; secret_version: number; inbound_path: string; message: string }>(`/api/integrations/webhooks?action=rotate${orgId ? '?organization_id=' + orgId : ''}`, { method: 'POST', body: { connection_id: connectionId } }),
    onSuccess: (r) => { setSecretShown(r.secret); endpoint.refetch(); onMessage(r.message); },
    onError: (e: Error) => onMessage(e.message),
  });
  const subscribe = useMutation({
    mutationFn: (input: { events: string[]; target_url?: string }) => api<{ message: string }>(`/api/integrations/webhooks?action=subscribe${orgId ? '?organization_id=' + orgId : ''}`, { method: 'POST', body: { connection_id: connectionId, ...input } }),
    onSuccess: (r) => { endpoint.refetch(); onMessage(r.message); },
    onError: (e: Error) => onMessage(e.message),
  });
  const emit = useMutation({
    mutationFn: (event: string) => api<{ message: string }>(`/api/integrations/webhooks?action=emit${orgId ? '?organization_id=' + orgId : ''}`, { method: 'POST', body: { connection_id: connectionId, event, payload: { source: 'sawti-ui' } } }),
    onSuccess: (r) => { deliveries.refetch(); onMessage(r.message); },
    onError: (e: Error) => onMessage(e.message),
  });
  const ep = endpoint.data?.endpoint;
  const [targetUrl, setTargetUrl] = useState('');
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title="Webhooks — داخلية وخارجية" subtitle="نقطة فريدة لكل اتصال · توقيع HMAC · منع إعادة تشغيل · كشف تكرار · تسليم موقّع بتراجع أسّي" icon={<Webhook className="h-4 w-4" />} />
        <div className="p-5 pt-0">
          <div className="mb-4 max-w-md">
            <label className="mb-1 block text-[10.5px] text-text-muted">الاتصال</label>
            <Select value={connectionId} onChange={(e) => setConnectionId(e.target.value)}>
              <option value="">— اختر اتصالاً —</option>
              {connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </div>
          {ep ? (
            <div className="space-y-3">
              <div className="rounded-xl border border-line bg-secondary/40 px-4 py-3">
                <p className="text-[10.5px] text-text-muted">نقطة الاستقبال (Inbound) — فريدة لهذا الاتصال:</p>
                <p className="mt-1 font-mono text-[11px] text-accent" dir="ltr">POST {ep.inbound_path}</p>
                <p className="mt-1 text-[10px] text-text-muted">الترويسات: x-sawti-signature (HMAC-SHA256) + x-sawti-timestamp + x-sawti-event — نافذة إعادة التشغيل 10 دقائق</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => rotate.mutate()} disabled={!connectionId || rotate.isPending}
                  icon={<RotateCw className="h-3.5 w-3.5" />}>تدوير السر (v{ep.secret_version} → v{ep.secret_version + 1})</Button>
                <span className="text-[10px] text-text-muted">التدوير يبطل السر القديم — السر الجديد يُعرض مرة واحدة فقط.</span>
              </div>
              {secretShown && (
                <div className="rounded-xl border border-emerald-400/30 bg-emerald-400/[0.06] px-4 py-3">
                  <p className="text-[10.5px] font-semibold text-emerald-300">السر الجديد — احفظه الآن، لن يُعرض مجدداً:</p>
                  <p className="mt-1 font-mono text-[11px] break-all text-text-main" dir="ltr">{secretShown}</p>
                </div>
              )}
              <div className="grid gap-2 md:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[10.5px] text-text-muted">عنوان التسليم الخارجي (HTTPS)</label>
                  <input value={targetUrl} onChange={(e) => setTargetUrl(e.target.value)} dir="ltr" placeholder="https://your-system.com/webhooks/sawti"
                    className="w-full rounded-xl border border-line bg-surface px-3 py-2 text-[12px] outline-none focus:border-accent/60" />
                </div>
                <div className="flex items-end">
                  <Button size="sm" onClick={() => subscribe.mutate({ events: ['sync.completed', 'shipment.updated', 'shipment.delayed'], ...(targetUrl ? { target_url: targetUrl } : {}) })}
                    disabled={subscribe.isPending} icon={<Bell className="h-3.5 w-3.5" />}>ضبط الاشتراكات والتسليم</Button>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="ghost" onClick={() => emit.mutate('sync.completed')} disabled={emit.isPending}>إصدار حدث تجريبي (sync.completed)</Button>
                <Button size="sm" variant="ghost" onClick={() => emit.mutate('shipment.updated')} disabled={emit.isPending}>إصدار shipment.updated</Button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-line bg-secondary/40 px-4 py-4 text-center">
              <p className="text-[12px] text-text-secondary">لا نقطة Webhook لهذا الاتصال بعد.</p>
              <Button size="sm" className="mt-3" onClick={() => rotate.mutate()} disabled={!connectionId || rotate.isPending}
                icon={<RotateCw className="h-3.5 w-3.5" />}>إنشاء نقطة Webhook + سر</Button>
            </div>
          )}
        </div>
      </Card>
      <Card>
        <CardHeader title="سجل التسليم والأحداث" subtitle="كل تسليم بحالته الفعلية — بما فيها الفشل وإعادة المحاولة بتراجع أسّي" icon={<ScrollText className="h-4 w-4" />} />
        <div className="max-h-80 divide-y divide-line/60 overflow-auto">
          {(deliveries.data?.deliveries || []).map((d) => (
            <div key={d.id} className="flex items-center justify-between gap-3 px-5 py-2.5">
              <div>
                <p className="text-[11.5px] font-medium text-text-main" dir="ltr">{d.event_type}</p>
                <p className="text-[10px] text-text-muted">{d.direction === 'inbound' ? 'وارد' : 'خارجي'} · {new Date(d.created_at).toLocaleString('ar-SA')}{d.attempts ? ` · محاولات ${d.attempts}` : ''}{d.response_status ? ` · استجابة ${d.response_status}` : ''}</p>
                {d.error_message && <p className="text-[9.5px] text-red-400">{d.error_message.slice(0, 80)}</p>}
              </div>
              <span className={`rounded-full px-2.5 py-0.5 text-[9.5px] ${d.status === 'delivered' || d.status === 'processed' ? 'bg-emerald-400/10 text-emerald-400' : d.status === 'failed' || d.status === 'rejected' ? 'bg-red-400/10 text-red-400' : 'bg-amber-400/10 text-amber-400'}`}>{d.status}</span>
            </div>
          ))}
          {!(deliveries.data?.deliveries || []).length && <p className="px-5 py-6 text-center text-[11.5px] text-text-muted">لا أحداث بعد — أنشئ نقطة Webhook ثم أرسل حدثاً موقّعاً.</p>}
        </div>
      </Card>
    </div>
  );
}

/* ================= تاريخ المزامنة ================= */
function HistoryTab({ connections, orgId: _orgId, onMessage }: { connections: Connection[]; orgId: string | null; onMessage: (m: string, d?: ProviderDiagnostic | null) => void }) {
  const { activeOrg } = useOrg();
  const orgId = activeOrg?.id || null;
  const [connectionId, setConnectionId] = useState('');
  const { data } = useQuery<{ jobs: Job[] }>({
    queryKey: ['integrations', 'history', orgId, connectionId],
    queryFn: () => api(`/api/integrations/sync?action=jobs${connectionId ? `&connection_id=${connectionId}` : ''}${orgId ? '&organization_id=' + orgId : ''}`),
    enabled: !!orgId,
  });
  const syncNow = useMutation({
    mutationFn: (id: string) => api<{ message: string; diagnostic?: ProviderDiagnostic | null }>(`/api/integrations/sync?action=now${orgId ? '&organization_id=' + orgId : ''}`, { method: 'POST', body: { connection_id: id } }),
    onSuccess: (r) => { onMessage(r.message, r.diagnostic || null); },
    onError: (e: Error) => { onMessage(e.message, extractDiagnosticFromText(e.message)); },
  });
  const retry = useMutation({
    mutationFn: (jobId: string) => api<{ message?: string }>(`/api/integrations/sync?action=retry${orgId ? '&organization_id=' + orgId : ''}`, { method: 'POST', body: { job_id: jobId } }),
    onSuccess: (r: { message?: string }) => onMessage(r.message || 'أُعيدت المحاولة'),
    onError: (e: Error) => onMessage(e.message),
  });
  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title="مزامنة الآن" subtitle="لكل اتصال مفعّل — أو جدولة تلقائية كل 15 دقيقة" icon={<Play className="h-4 w-4" />}
          action={
            <Select value={connectionId} onChange={(e) => setConnectionId(e.target.value)} className="w-56">
              <option value="">كل الاتصالات</option>
              {connections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          } />
        <div className="flex flex-wrap gap-2 p-5 pt-0">
          {connections.filter((c) => connectionId === '' || c.id === connectionId).map((c) => (
            <Button key={c.id} size="sm" disabled={syncNow.isPending} onClick={() => syncNow.mutate(c.id)}
              icon={syncNow.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}>
              {c.name}
            </Button>
          ))}
        </div>
      </Card>
      <Card>
        <CardHeader title="تاريخ المزامنة" subtitle="كل نتيجة كما هي — بما فيها الفشل والمهل وإعادة المحاولة" icon={<ScrollText className="h-4 w-4" />} />
        <div className="overflow-x-auto">
          <table className="w-full text-right text-[12px]">
            <thead><tr className="border-b border-line text-text-muted">
              <th className="py-2 font-medium">الاتصال</th><th className="py-2 font-medium">الحالة</th><th className="py-2 font-medium">البادئ</th>
              <th className="py-2 font-medium">قرأ/جديد/محدث</th><th className="py-2 font-medium">المدة</th><th className="py-2 font-medium">إجراء</th>
            </tr></thead>
            <tbody>
              {(data?.jobs || []).map((j) => {
                const name = connections.find((c) => c.id === j.connection_id)?.name || '—';
                return (
                  <tr key={j.id} className="border-b border-line/50">
                    <td className="py-2.5 text-text-main">{name}</td>
                    <td className="py-2.5"><span className={`rounded-full px-2 py-0.5 text-[9.5px] ${j.status === 'completed' ? 'bg-emerald-400/10 text-emerald-400' : j.status === 'failed' ? 'bg-red-400/10 text-red-400' : 'bg-amber-400/10 text-amber-400'}`}>{STATUS_AR[j.status] || j.status}</span></td>
                    <td className="py-2.5 text-text-muted">{j.trigger === 'scheduled' ? 'مجدولة' : j.trigger === 'manual' ? 'يدوي' : 'إعادة محاولة'}</td>
                    <td className="py-2.5 text-text-secondary" dir="ltr">{j.stats?.rows_read || 0}/{j.stats?.created || 0}/{j.stats?.updated || 0}{j.stats?.conflicts ? ` (${j.stats.conflicts} تعارض)` : ''}</td>
                    <td className="py-2.5 text-text-muted">{j.duration_ms != null ? `${Math.round(Number(j.duration_ms) / 100) / 10}s` : '—'}</td>
                    <td className="py-2.5">{j.status === 'failed' && <Button size="sm" variant="ghost" onClick={() => retry.mutate(j.id)} icon={<RefreshCw className="h-3 w-3" />}>إعادة</Button>}</td>
                  </tr>
                );
              })}
              {!(data?.jobs || []).length && <tr><td colSpan={6} className="py-8 text-center text-text-muted">لا مهام بعد.</td></tr>}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

/* ================= السجلات ================= */
function LogsTab({ orgId }: { orgId: string | null }) {
  const { data } = useQuery<{ logs: LogRow[] }>({
    queryKey: ['integrations', 'logs', orgId],
    queryFn: () => api(`/api/integrations/logs${orgId ? '?organization_id=' + orgId : ''}`),
    enabled: !!orgId,
  });
  return (
    <Card>
      <CardHeader title="سجلات التكامل" subtitle="كل حدث بوقته ومستواه — بلا أسرار أبداً" icon={<ScrollText className="h-4 w-4" />} />
      <div className="max-h-[520px] divide-y divide-line/60 overflow-auto">
        {(data?.logs || []).map((l) => (
          <div key={l.id} className="flex items-start justify-between gap-3 px-5 py-2.5">
            <div className="min-w-0">
              <p className="text-[11.5px] font-medium text-text-main" dir="ltr">{l.event}</p>
              <p className="truncate text-[10px] text-text-muted" dir="auto">{JSON.stringify(l.detail || {}).slice(0, 120)}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className="text-[9.5px] text-text-muted">{new Date(l.created_at).toLocaleTimeString('ar-SA')}</span>
              <span className={`rounded-full px-2 py-0.5 text-[9px] ${l.level === 'error' ? 'bg-red-400/10 text-red-400' : l.level === 'warn' ? 'bg-amber-400/10 text-amber-400' : 'bg-secondary text-text-muted'}`}>{l.level}</span>
            </div>
          </div>
        ))}
        {!(data?.logs || []).length && <p className="px-5 py-8 text-center text-[11.5px] text-text-muted">لا سجلات بعد.</p>}
      </div>
    </Card>
  );
}
