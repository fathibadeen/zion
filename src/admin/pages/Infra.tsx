import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  Activity, Ban, Check, Copy, Eye, FileText, Headphones, KeyRound, PhoneForwarded,
  Plus, Server, ShieldCheck, Signal, Activity as ActivityIcon, Radio, Copy as CopyIcon,
} from 'lucide-react';
import { api } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { useAdmin, useAdminMutation, useAdminStaff } from '../hooks';
import {
  ABadge, AButton, ACard, ACardHeader, AEmpty, AField, AInput, AModal, APagination,
  ASelect, ASkeleton, ATable, AError, APageHeader, AKpi,
} from '../ui';
import { fmtDateTime, fmtNum } from '../../lib/format';

/* ============================== SIP & PBX ============================== */

interface SipRow { id: string; name: string; type?: string; host: string; port: number; transport: string; codec?: string; status: string; channels_max?: number; channels_active?: number; max_concurrent?: number; organization_id?: string | null; last_check_at?: string | null; last_error?: string | null }

export function AdminSip() {
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { staff } = useAdminStaff();
  const [modal, setModal] = useState<'provider' | 'trunk' | null>(null);
  const [form, setForm] = useState({ name: '', host: '', port: '5060', transport: 'tls', codec: 'opus', channels_max: '30', max_concurrent: '10' });
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const { data, isLoading, isError, error, refetch } = useAdmin<{ providers: SipRow[]; trunks: SipRow[] }>('/api/admin/sip');
  const health = useAdmin<{
    asterisk: { status: string; detail: string; latency: number };
    providers: SipRow[]; trunks: SipRow[]; active_calls: number;
    recent_sip_errors: { id: string; hangup_cause: string | null; started_at: string }[];
  }>('/api/admin/sip', { health: 1 });

  const canManage = staff && ['super_admin', 'technical_operator'].includes(staff.role);

  const create = async () => {
    setBusy(true); setFormError(null);
    try {
      const body = modal === 'trunk'
        ? { type: 'trunk', name: form.name, host: form.host, port: Number(form.port), transport: form.transport, codec: form.codec, max_concurrent: Number(form.max_concurrent) }
        : { name: form.name, host: form.host, port: Number(form.port), transport: form.transport, channels_max: Number(form.channels_max) };
      await api('/api/admin/sip', { method: 'POST', body });
      push('تمت الإضافة بنجاح', 'success');
      setModal(null);
      queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'تعذر الحفظ');
    } finally { setBusy(false); }
  };

  const test = async (row: SipRow, type: string) => {
    try {
      const result = await api<{ detail: string }>('/api/admin/sip', { method: 'POST', body: { id: row.id, action: 'test', type } });
      push(result.detail, 'success');
      queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر الفحص', 'error');
    }
  };

  if (isError) return <AError message={(error as Error).message} onRetry={refetch} />;

  return (
    <div>
      <APageHeader
        title="إدارة الاتصالات SIP & PBX"
        description="مزودو SIP وTrunks وخوادم Asterisk: التسجيل، القنوات، المكالمات النشطة، أخطاء SIP، وصحة الخوادم. الإعدادات الحساسة تتطلب صلاحية تقنية."
        actions={canManage ? (
          <div className="flex gap-2">
            <AButton size="sm" variant="outline" icon={<Plus className="h-4 w-4" />} onClick={() => setModal('provider')}>مزود SIP</AButton>
            <AButton size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setModal('trunk')}>Trunk جديد</AButton>
          </div>
        ) : undefined}
      />

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        {health.isLoading || !health.data ? Array.from({ length: 4 }).map((_, i) => <ASkeleton key={i} className="h-[100px]" />) : (
          <>
            <AKpi title="حالة Asterisk ARI" value={health.data.asterisk.status === 'connected' ? 'متصل' : health.data.asterisk.status === 'not_configured' ? 'غير مهيأ' : 'خطأ'} sub={health.data.asterisk.detail} icon={<Server className="h-5 w-5" />} tone={health.data.asterisk.status === 'connected' ? 'emerald' : 'amber'} />
            <AKpi title="مكالمات نشطة عبر القنوات" value={fmtNum(health.data.active_calls)} sub="قنوات مشغولة الآن" icon={<Radio className="h-5 w-5" />} tone="teal" />
            <AKpi title="مزودو SIP" value={fmtNum(health.data.providers.length)} sub={`${health.data.providers.filter((p) => p.status === 'registered').length} مسجّل`} icon={<Signal className="h-5 w-5" />} />
            <AKpi title="أخطاء SIP حديثة" value={fmtNum(health.data.recent_sip_errors.length)} sub="مكالمات فاشلة" icon={<ActivityIcon className="h-5 w-5" />} tone="amber" />
          </>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ACard>
          <ACardHeader title="مزودو SIP" subtitle="المزودون الخارجيون (SBCs)" icon={<Signal className="h-5 w-5" />} />
          {isLoading ? (
            <div className="space-y-2 p-5">{Array.from({ length: 2 }).map((_, i) => <ASkeleton key={i} className="h-12" />)}</div>
          ) : !data || data.providers.length === 0 ? (
            <AEmpty title="لا يوجد مزودون" description="أضف مزود SIP لربط خطوط الاتصال" />
          ) : (
            <ATable head={['المزود', 'العنوان', 'النقل', 'القنوات', 'الحالة', '']} minWidth={600}>
              {data.providers.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 text-[12.5px] font-semibold text-slate-800">{p.name}</td>
                  <td className="px-4 py-3 font-mono text-[11px] text-slate-500" dir="ltr">{p.host}:{p.port}</td>
                  <td className="px-4 py-3"><ABadge tone="slate">{p.transport?.toUpperCase()}</ABadge></td>
                  <td className="px-4 py-3 text-center font-mono text-[12px] text-slate-600">{p.channels_active || 0}/{p.channels_max || '—'}</td>
                  <td className="px-4 py-3"><ABadge tone={p.status === 'registered' ? 'emerald' : 'red'}>{p.status === 'registered' ? 'مسجّل' : 'متوقف'}</ABadge></td>
                  <td className="px-4 py-3 text-end">
                    {canManage && <AButton variant="ghost" size="sm" onClick={() => test(p, 'provider')}>فحص</AButton>}
                  </td>
                </tr>
              ))}
            </ATable>
          )}
        </ACard>

        <ACard>
          <ACardHeader title="SIP Trunks" subtitle="خطوط PJSIP المرتبطة بالشركات" icon={<PhoneForwarded className="h-5 w-5" />} />
          {isLoading ? (
            <div className="space-y-2 p-5">{Array.from({ length: 2 }).map((_, i) => <ASkeleton key={i} className="h-12" />)}</div>
          ) : !data || data.trunks.length === 0 ? (
            <AEmpty title="لا توجد خطوط" />
          ) : (
            <ATable head={['الخط', 'العنوان', 'الترميز', 'القنوات', 'الحالة', '']} minWidth={620}>
              {data.trunks.map((t) => (
                <tr key={t.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 text-[12.5px] font-semibold text-slate-800">{t.name}</td>
                  <td className="px-4 py-3 font-mono text-[11px] text-slate-500" dir="ltr">{t.host}:{t.port} · {t.transport}</td>
                  <td className="px-4 py-3"><ABadge tone="teal">{t.codec}</ABadge></td>
                  <td className="px-4 py-3 text-center font-mono text-[12px] text-slate-600">{t.max_concurrent}</td>
                  <td className="px-4 py-3"><ABadge tone={t.status === 'registered' ? 'emerald' : 'red'}>{t.status === 'registered' ? 'مسجّل' : 'متوقف'}</ABadge></td>
                  <td className="px-4 py-3 text-end">
                    {canManage && <AButton variant="ghost" size="sm" onClick={() => test(t, 'trunk')}>فحص</AButton>}
                  </td>
                </tr>
              ))}
            </ATable>
          )}
        </ACard>
      </div>

      <ACard className="mt-4">
        <ACardHeader title="صحة خادم Asterisk وإعدادات External Media" subtitle="توافق ARI وExternal Media وchan_websocket" icon={<Server className="h-5 w-5" />} />
        <div className="space-y-3 px-5 py-4 text-[12.5px] leading-7 text-slate-600">
          <p dir="ltr" className="rounded-xl bg-slate-50 p-3 font-mono text-[11px] text-slate-500">
            PJSIP transport (TLS) · ARI app=sawti-engine, user=sawti · External Media: external_host=sawti-engine:9096, format=slin16, direction=both
          </p>
          <p>
            عند توفير خادم Asterisk فعلي (ARI_URL + ARI_USERNAME + ARI_PASSWORD) يتحول المحرك تلقائياً من المحاكي إلى وضع الإنتاج دون أي تعديل — الحالة الحالية: <span className="font-semibold text-slate-800">{health.data?.asterisk.status}</span>.
          </p>
        </div>
      </ACard>

      <AModal open={modal !== null} onClose={() => setModal(null)} title={modal === 'trunk' ? 'إضافة SIP Trunk' : 'إضافة مزود SIP'}
        footer={<><AButton variant="ghost" onClick={() => setModal(null)}>إلغاء</AButton><AButton loading={busy} onClick={create}>حفظ</AButton></>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <AField label="الاسم" required error={formError || undefined}><AInput value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="sawti-primary" /></AField>
          <AField label="العنوان (host)" required><AInput dir="ltr" value={form.host} onChange={(e) => setForm((f) => ({ ...f, host: e.target.value }))} placeholder="sbc.provider.sa" /></AField>
          <AField label="المنفذ"><AInput dir="ltr" value={form.port} onChange={(e) => setForm((f) => ({ ...f, port: e.target.value }))} /></AField>
          <AField label="النقل">
            <ASelect value={form.transport} onChange={(e) => setForm((f) => ({ ...f, transport: e.target.value }))}>
              <option value="tls">TLS</option><option value="tcp">TCP</option><option value="udp">UDP</option>
            </ASelect>
          </AField>
          {modal === 'trunk' ? (
            <>
              <AField label="الترميز">
                <ASelect value={form.codec} onChange={(e) => setForm((f) => ({ ...f, codec: e.target.value }))}>
                  <option value="opus">Opus</option><option value="g722">G.722</option><option value="alaw">a-law</option><option value="ulaw">µ-law</option>
                </ASelect>
              </AField>
              <AField label="أقصى قنوات"><AInput dir="ltr" value={form.max_concurrent} onChange={(e) => setForm((f) => ({ ...f, max_concurrent: e.target.value }))} /></AField>
            </>
          ) : (
            <AField label="أقصى قنوات المزود"><AInput dir="ltr" value={form.channels_max} onChange={(e) => setForm((f) => ({ ...f, channels_max: e.target.value }))} /></AField>
          )}
        </div>
      </AModal>
    </div>
  );
}

/* ============================== التكاملات وواجهات API ============================== */

interface ApiKeyRow {
  id: string; name: string; prefix: string; key_preview: string; organization_name: string;
  scopes: string[]; rate_limit_per_min: number; status: string; request_count: number;
  last_used_at: string | null; created_at: string;
}

export function AdminIntegrations() {
  const { push } = useToast();
  const queryClient = useQueryClient();
  const { staff } = useAdminStaff();
  const [page, setPage] = useState(1);
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState({ name: '', organization_id: '', rate_limit_per_min: '60', scopes: 'calls:read, agents:read' });
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);

  /* ===== بيانات تطبيقات المزوّدين (OAuth) — Google/Microsoft ===== */
  const [gClient, setGClient] = useState('');
  const [gSecret, setGSecret] = useState('');
  const [mClient, setMClient] = useState('');
  const [mSecret, setMSecret] = useState('');
  const oauth = useAdmin<{
    settings: {
      google: { client_id: string; client_id_masked: string; client_secret_set: boolean; client_secret_masked: string; tested: boolean; configured: boolean };
      microsoft: { client_id: string; client_id_masked: string; client_secret_set: boolean; client_secret_masked: string; tested: boolean; configured: boolean };
    };
    redirect_uri: string;
    scopes: { google: string; microsoft: string };
    note: string;
  }>('/api/admin/integrations-oauth');
  const oauthSave = useAdminMutation();
  const saveOauth = async (payload: Record<string, unknown>) => {
    await oauthSave.mutateAsync({ path: '/api/admin/integrations-oauth', method: 'PUT', body: payload });
    oauth.refetch();
    setGSecret(''); setMSecret('');
    push('حُفظت بيانات التطبيق — لا نجزم بجاهزية الربط قبل اختباره بحساب حقيقي');
  };

  const { data, isLoading, isError, error, refetch } = useAdmin<{ keys: ApiKeyRow[]; total: number; page: number; failed_requests: number; total_requests: number; note: string }>(
    '/api/admin/integrations', { page }
  );
  const logs = useAdmin<{ logs: { id: string; key_name: string; organization_name: string; endpoint: string; method: string; status_code: number; duration_ms: number; ok: boolean; error: string | null; created_at: string }[]; total: number }>(
    '/api/admin/integrations', { logs: 1 }
  );
  const orgs = useAdmin<{ organizations: { id: string; name: string }[] }>('/api/admin/organizations', { page: 1, limit: 50 });

  const create = async () => {
    setBusy(true); setFormError(null);
    try {
      const result = await api<{ secret: string }>('/api/admin/integrations', {
        method: 'POST',
        body: { name: form.name, organization_id: form.organization_id || null, rate_limit_per_min: Number(form.rate_limit_per_min), scopes: form.scopes.split(',').map((s) => s.trim()).filter(Boolean) },
      });
      setSecret(result.secret);
      push('تم إنشاء المفتاح — انسخه الآن فلن يظهر مرة أخرى', 'success');
      queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'تعذر الإنشاء');
    } finally { setBusy(false); }
  };

  const revoke = async (key: ApiKeyRow, action: 'revoke' | 'restore') => {
    try {
      await api('/api/admin/integrations', { method: 'POST', body: { id: key.id, action } });
      push(action === 'revoke' ? 'تم إبطال المفتاح' : 'تم استعادة المفتاح', 'success');
      queryClient.invalidateQueries({ queryKey: ['admin'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر التنفيذ', 'error');
    }
  };

  if (isError) return <AError message={(error as Error).message} onRetry={refetch} />;

  const canManage = staff && ['super_admin', 'admin', 'technical_operator'].includes(staff.role);

  return (
    <div className="space-y-5">

      {/* بيانات تطبيقات المزوّدين (OAuth) */}
      <div className="grid gap-5 lg:grid-cols-2">
        {(['google', 'microsoft'] as const).map((prov) => {
          const meta = prov === 'google' ? 'Google Sheets' : 'Microsoft Excel Online';
          const conf = oauth.data?.settings?.[prov];
          return (
            <div key={prov} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="mb-3 flex items-center justify-between">
                <p className="text-[13px] font-bold text-slate-900">بيانات تطبيق {meta}</p>
                {conf?.configured ? (
                  <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-medium ${conf.tested ? 'bg-emerald-50 text-emerald-600' : 'bg-amber-50 text-amber-600'}`}>
                    {conf.tested ? 'مضبوطة ومُختبرة' : 'مضبوطة — بانتظار اختبار حساب حقيقي'}
                  </span>
                ) : (
                  <span className="rounded-full bg-rose-50 px-2.5 py-0.5 text-[10px] font-medium text-rose-600">غير مضبوطة</span>
                )}
              </div>
              <div className="space-y-2.5">
                <div>
                  <label className="mb-1 block text-[10.5px] font-medium text-slate-600">Client (Application) ID</label>
                  <input
                    value={prov === 'google' ? gClient : mClient}
                    onChange={(e) => (prov === 'google' ? setGClient(e.target.value) : setMClient(e.target.value))}
                    dir="ltr" placeholder={conf?.client_id_masked || 'من بوابة المزوّد'}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-[12px] outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[10.5px] font-medium text-slate-600">
                    Client Secret {conf?.client_secret_set ? <span className="text-slate-400">(محفوظ: {conf.client_secret_masked})</span> : null}
                  </label>
                  <input
                    value={prov === 'google' ? gSecret : mSecret}
                    onChange={(e) => (prov === 'google' ? setGSecret(e.target.value) : setMSecret(e.target.value))}
                    dir="ltr" type="password" placeholder="اتركه فارغاً للإبقاء على الحالي"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-[12px] outline-none focus:border-emerald-500"
                  />
                </div>
                <AButton size="sm" variant="outline" loading={oauthSave.isPending}
                  onClick={() => saveOauth(prov === 'google'
                    ? { google_client_id: gClient, ...(gSecret ? { google_client_secret: gSecret } : {}) }
                    : { microsoft_client_id: mClient, ...(mSecret ? { microsoft_client_secret: mSecret } : {}) })}>
                  حفظ بيانات {meta}
                </AButton>
              </div>
            </div>
          );
        })}
      </div>

      {/* عنوان إعادة التوجيه المطلوب في بوابة المزوّد */}
      <div className="rounded-xl border border-sky-200 bg-sky-50 px-5 py-4">
        <p className="text-[12px] font-semibold text-sky-900">سجّل عنوان إعادة التوجيه هذا في بوابة كل مزوّد:</p>
        <p className="mt-1 font-mono text-[11.5px] break-all text-sky-800" dir="ltr">{oauth.data?.redirect_uri || '—'}</p>
        <p className="mt-2 text-[10.5px] text-sky-700">نطاقات Google المطلوبة: <span dir="ltr">{oauth.data?.scopes?.google}</span></p>
        <p className="text-[10.5px] text-sky-700">نطاقات Microsoft المطلوبة: <span dir="ltr">{oauth.data?.scopes?.microsoft}</span></p>
        <p className="mt-2 text-[10px] text-amber-700">{oauth.data?.note}</p>
      </div>
    <div>
      <APageHeader
        title="التكاملات وواجهات API"
        description="REST API وAPI Keys والطلبات الفاشلة وسجلات التكامل. المفتاح الكامل يُعرض مرة واحدة عند الإنشاء ثم نسخة مقنعة (نخزن SHA-256 فقط)."
        actions={canManage ? <AButton size="sm" icon={<Plus className="h-4 w-4\" />} onClick={() => { setModal(true); setSecret(null); setFormError(null); }}>إنشاء مفتاح</AButton> : undefined}
      />

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        {isLoading || !data ? Array.from({ length: 4 }).map((_, i) => <ASkeleton key={i} className="h-[100px]" />) : (
          <>
            <AKpi title="المفاتيح" value={fmtNum(data.total)} sub="مفاتيح API نشطة" icon={<KeyRound className="h-5 w-5\" />} />
            <AKpi title="طلبات التكامل" value={fmtNum(data.total_requests)} sub="إجمالي المسجّل" icon={<Activity className="h-5 w-5\" />} tone="teal" />
            <AKpi title="طلبات فاشلة" value={fmtNum(data.failed_requests)} sub="تحتاج مراجعة" icon={<Ban className="h-5 w-5\" />} tone="amber" />
            <AKpi title="التطبيقات المتصلة" value={fmtNum(data.keys.filter((k) => k.status === 'active').length)} sub="اتصالات نشطة" icon={<Server className="h-5 w-5\" />} tone="violet" />
          </>
        )}
      </div>

      <ACard>
        <ACardHeader title="API Keys" subtitle={data?.note} icon={<KeyRound className="h-5 w-5\" />} />
        {isLoading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 3 }).map((_, i) => <ASkeleton key={i} className="h-12" />)}</div>
        ) : !data || data.keys.length === 0 ? (
          <AEmpty title="لا توجد مفاتيح" description="أنشئ مفتاح API لربط أنظمة العميل" />
        ) : (
          <>
            <ATable head={['الاسم', 'المفتاح', 'الشركة', 'الصلاحيات', 'الحد/د', 'الطلبات', 'الحالة', 'إجراءات']} minWidth={920}>
              {data.keys.map((key) => (
                <tr key={key.id} className={key.status === 'active' ? 'hover:bg-slate-50/70' : 'opacity-60 hover:bg-slate-50/70'}>
                  <td className="px-4 py-3 text-[12.5px] font-semibold text-slate-800">{key.name}</td>
                  <td className="px-4 py-3 font-mono text-[11px] text-slate-500" dir="ltr">{key.key_preview}</td>
                  <td className="px-4 py-3 text-[12px] text-slate-600">{key.organization_name}</td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1">{(key.scopes || []).slice(0, 3).map((s) => <ABadge key={s} tone="slate">{s}</ABadge>)}</div>
                  </td>
                  <td className="px-4 py-3 text-center font-mono text-[12px] text-slate-600">{key.rate_limit_per_min}</td>
                  <td className="px-4 py-3 text-center font-mono text-[12px] text-slate-600">{fmtNum(key.request_count)}</td>
                  <td className="px-4 py-3"><ABadge tone={key.status === 'active' ? 'emerald' : 'red'}>{key.status === 'active' ? 'نشط' : 'مُبطَل'}</ABadge></td>
                  <td className="px-4 py-3">
                    {canManage && (
                      <AButton variant="ghost" size="sm" className={key.status === 'active' ? 'text-red-600' : 'text-emerald-600'} onClick={() => revoke(key, key.status === 'active' ? 'revoke' : 'restore')}>
                        {key.status === 'active' ? 'إبطال' : 'استعادة'}
                      </AButton>
                    )}
                  </td>
                </tr>
              ))}
            </ATable>
            <APagination page={data.page} total={data.total} limit={20} onPage={setPage} />
          </>
        )}
      </ACard>

      <ACard className="mt-4">
        <ACardHeader title="سجل التكامل" subtitle="آخر الطلبات الواردة عبر الواجهات — مع الطلبات الفاشلة" icon={<FileText className="h-5 w-5\" />} />
        {logs.isLoading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 4 }).map((_, i) => <ASkeleton key={i} className="h-10" />)}</div>
        ) : !logs.data || logs.data.logs.length === 0 ? (
          <AEmpty title="لا توجد طلبات مسجّلة" description="تُسجّل الطلبات تلقائياً عند استخدام المفاتيح" />
        ) : (
          <ATable head={['المفتاح', 'الشركة', 'المسار', 'الطريقة', 'الحالة', 'الزمن', 'الوقت', 'الخطأ']} minWidth={900}>
            {logs.data.logs.slice(0, 25).map((log) => (
              <tr key={log.id} className={log.ok ? 'hover:bg-slate-50/70' : 'bg-red-50/40 hover:bg-red-50/70'}>
                <td className="px-4 py-2.5 text-[12px] text-slate-700">{log.key_name}</td>
                <td className="px-4 py-2.5 text-[12px] text-slate-600">{log.organization_name}</td>
                <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500" dir="ltr">{log.endpoint}</td>
                <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500" dir="ltr">{log.method}</td>
                <td className="px-4 py-2.5"><ABadge tone={log.ok ? 'emerald' : 'red'}>{log.status_code}</ABadge></td>
                <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500">{log.duration_ms}ms</td>
                <td className="px-4 py-2.5 text-[11px] text-slate-400">{fmtDateTime(log.created_at)}</td>
                <td className="px-4 py-2.5 text-[11px] text-red-600">{log.error || ''}</td>
              </tr>
            ))}
          </ATable>
        )}
      </ACard>

      <AModal open={modal} onClose={() => setModal(false)} title="إنشاء مفتاح API"
        subtitle="المفتاح الكامل يُعرض مرة واحدة فقط"
        footer={secret ? <AButton onClick={() => setModal(false)}>تم — إغلاق</AButton> : <><AButton variant="ghost" onClick={() => setModal(false)}>إلغاء</AButton><AButton loading={busy} onClick={create}>إنشاء</AButton></>}>
        {secret ? (
          <div className="space-y-3">
            <p className="text-[12.5px] text-slate-600">انسخ المفتاح الآن — نخزن بصمة SHA-256 فقط ولن يستعيد النظام القيمة:</p>
            <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5">
              <p className="flex-1 break-all font-mono text-[12px] text-emerald-700\" dir="ltr">{secret}</p>
              <AButton variant="secondary" size="sm" icon={<CopyIcon className="h-3.5 w-3.5\" />} onClick={() => { navigator.clipboard?.writeText(secret); push('تم نسخ المفتاح', 'success'); }}>نسخ</AButton>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <AField label="اسم المفتاح" required error={formError || undefined}>
              <AInput value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="تكامل CRM" />
            </AField>
            <AField label="الشركة (اختياري)" hint="اتركه فارغاً لمفتاح على مستوى المنصة">
              <ASelect value={form.organization_id} onChange={(e) => setForm((f) => ({ ...f, organization_id: e.target.value }))}>
                <option value="">— بدون شركة —</option>
                {(orgs.data?.organizations || []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </ASelect>
            </AField>
            <AField label="الصلاحيات (Scopes)" hint="مفصولة بفواصل">
              <AInput dir="ltr" value={form.scopes} onChange={(e) => setForm((f) => ({ ...f, scopes: e.target.value }))} placeholder="calls:read, agents:read" />
            </AField>
            <AField label="حد الطلبات / دقيقة">
              <AInput dir="ltr" value={form.rate_limit_per_min} onChange={(e) => setForm((f) => ({ ...f, rate_limit_per_min: e.target.value }))} />
            </AField>
          </div>
        )}
      </AModal>
    </div>
    </div>
  );
}

/* ============================== مركز المراقبة ============================== */

interface MonitoringData {
  components: { component: string; status: string; latency_ms: number; detail: string; checked_at: string }[];
  metrics: { active_calls: number; calls_last_hour: number; calls_last_24h: number; failed_last_24h: number; engine_events_24h: number; error_events_24h: number; staff_sessions: number };
  engine: { name: string; version: string; mode: string; pipeline: string[] };
  engine_health: Record<string, { provider: string; status: string; model?: string }>;
  staff: { id: string; full_name: string; role: string; status: string; last_login_at: string | null }[];
  recent_errors: { event_type: string; payload: Record<string, unknown> | null; created_at: string }[];
  note: string;
}

export function AdminMonitoring() {
  const { data, isLoading, isError, error, refetch } = useAdmin<MonitoringData>('/api/admin/monitoring', undefined, { refetchInterval: 30000 });

  if (isError) return <AError message={(error as Error).message} onRetry={refetch} />;

  const STATUS_TONES: Record<string, 'emerald' | 'amber' | 'red' | 'slate' | 'sky'> = {
    connected: 'emerald', configured: 'emerald', not_configured: 'slate', not_applicable: 'sky', degraded: 'amber', error: 'red', unreachable: 'red', missing_key: 'amber',
  };

  return (
    <div>
      <APageHeader
        title="مركز المراقبة System Monitoring"
        description="حالة كل مكونات المنصة عبر فحوصات حقيقية (قاعدة البيانات، المحرك، Groq، Asterisk، SIP) — المكونات غير المهيأة تُعرض بوضوح."
        actions={<ABadge tone="emerald"><span className="pulse-dot h-1.5 w-1.5 rounded-full bg-emerald-500" />فحص كل 30 ثانية</ABadge>}
      />

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
        {isLoading || !data ? Array.from({ length: 6 }).map((_, i) => <ASkeleton key={i} className="h-[100px]" />) : (
          <>
            <AKpi title="مكالمات نشطة" value={fmtNum(data.metrics.active_calls)} icon={<Radio className="h-5 w-5\" />} tone="teal" />
            <AKpi title="مكالمات آخر ساعة" value={fmtNum(data.metrics.calls_last_hour)} icon={<Activity className="h-5 w-5\" />} />
            <AKpi title="مكالمات 24 ساعة" value={fmtNum(data.metrics.calls_last_24h)} icon={<Activity className="h-5 w-5\" />} tone="slate" />
            <AKpi title="فشل 24 ساعة" value={fmtNum(data.metrics.failed_last_24h)} icon={<Ban className="h-5 w-5\" />} tone="amber" />
            <AKpi title="أحداث المحرك" value={fmtNum(data.metrics.engine_events_24h)} sub={`${data.metrics.error_events_24h} خطأ`} icon={<ActivityIcon className="h-5 w-5\" />} tone="violet" />
            <AKpi title="جلسات موظفين" value={fmtNum(data.metrics.staff_sessions)} sub="نشطة الآن" icon={<Eye className="h-5 w-5\" />} tone="teal" />
          </>
        )}
      </div>

      <ACard>
        <ACardHeader title="حالة المكونات" subtitle="فحوصات حقيقية — CPU/RAM على مستوى الخادم يُدار عبر مزود الاستضافة (Serverless)" icon={<Server className="h-5 w-5\" />} />
        {isLoading || !data ? (
          <div className="space-y-2 p-5">{Array.from({ length: 6 }).map((_, i) => <ASkeleton key={i} className="h-12" />)}</div>
        ) : (
          <div className="divide-y divide-slate-100">
            {data.components.map((c) => (
              <div key={c.component} className="flex flex-wrap items-center gap-3 px-5 py-3.5">
                <div className="min-w-52 flex-1">
                  <p className="text-[13px] font-semibold text-slate-800">{c.component}</p>
                  <p className="mt-0.5 text-[11.5px] leading-5 text-slate-500">{c.detail}</p>
                </div>
                <span className="font-mono text-[11px] text-slate-400">{c.latency_ms}ms</span>
                <ABadge tone={STATUS_TONES[c.status] || 'slate'}>{c.status}</ABadge>
              </div>
            ))}
          </div>
        )}
        {data && <p className="border-t border-slate-100 px-5 py-3 text-[11px] leading-6 text-slate-400">{data.note}</p>}
      </ACard>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <ACard>
          <ACardHeader title="أحداث وأخطاء المحرك" subtitle="آخر 24 ساعة" icon={<Activity className="h-5 w-5\" />} />
          <div className="max-h-72 overflow-y-auto px-5 py-4">
            {isLoading || !data ? <ASkeleton className="h-40" /> : data.recent_errors.length === 0 ? (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-[12.5px] text-emerald-700">
                <Check className="h-4 w-4\" />لا توجد أخطاء مسجّلة في آخر 24 ساعة
              </div>
            ) : (
              <div className="space-y-1.5">
                {data.recent_errors.map((e, i) => (
                  <div key={i} className="flex items-center justify-between rounded-lg bg-red-50/60 px-3 py-2">
                    <span className="font-mono text-[11px] text-red-700" dir="ltr">{e.event_type}</span>
                    <span className="text-[10.5px] text-slate-400">{fmtDateTime(e.created_at)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </ACard>

        <ACard>
          <ACardHeader title="جلسات الموظفين" subtitle="من يعمل في لوحة الإدارة الآن" icon={<ShieldCheck className="h-5 w-5\" />} />
          <div className="px-5 py-4">
            {isLoading || !data ? <ASkeleton className="h-40" /> : (
              <div className="space-y-1.5">
                {data.staff.map((s) => (
                  <div key={s.id} className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2 text-[12.5px]">
                    <div className="flex items-center gap-2">
                      <span className={s.status === 'active' ? 'pulse-dot h-1.5 w-1.5 rounded-full bg-emerald-500' : 'h-1.5 w-1.5 rounded-full bg-slate-300'} />
                      <span className="text-slate-700">{s.full_name}</span>
                    </div>
                    <span className="text-[11px] text-slate-400">{s.last_login_at ? fmtDateTime(s.last_login_at) : '—'}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </ACard>
      </div>
    </div>
  );
}

export { Headphones, Copy };
