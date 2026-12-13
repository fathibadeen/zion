import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AlertTriangle, CalendarCheck, Filter, Gauge, PhoneCall, RotateCcw, Search, Timer } from 'lucide-react';
import { useOrg } from '../contexts/OrgContext';
import { useAgents, useCalls } from '../hooks/queries';
import { Button, Card, Input, Select, Skeleton } from '../components/ui';
import { CallStatusBadge, ErrorState, OutcomeBadge, PageHeader } from '../components/bits';
import { fmtDateTime, fmtDuration, fmtNum } from '../lib/format';
import CallDetailDrawer from '../components/calls/CallDetailDrawer';

export default function Calls() {
  const [params, setParams] = useSearchParams();
  const { activeOrg } = useOrg();
  const [status, setStatus] = useState('');
  const [agentId, setAgentId] = useState('');
  const [search, setSearch] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);

  const agentsQuery = useAgents(activeOrg?.id);

  useEffect(() => {
    const focus = params.get('focus');
    if (focus) setPage(1);
  }, [params]);

  const filters = useMemo(
    () => ({ status: status || undefined, agent_id: agentId || undefined, search: search.trim() || undefined, from: from || undefined, to: to || undefined, page }),
    [status, agentId, search, from, to, page]
  );

  const { data, isLoading, isError, error, refetch, isFetching } = useCalls(activeOrg?.id, filters);
  const focusId = params.get('focus');

  const reset = () => {
    setStatus(''); setAgentId(''); setSearch(''); setFrom(''); setTo(''); setPage(1);
  };

  const totalPages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : 1;

  return (
    <div>
      <PageHeader
        title="سجل المكالمات"
        description="كل مكالمة مع تفريغها النصي وأحداث المحرك والتسجيل والاستهلاك."
      />

      {/* مؤشرات جودة المكالمة — آخر 7 أيام */}
      {data?.insights && (
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              label: 'زمن أول صوت',
              value: data.insights.first_audio_ms != null ? `${(data.insights.first_audio_ms / 1000).toFixed(1)} ث` : '—',
              hint: `متوسط ${fmtNum(data.insights.turns)} دور`,
              icon: <Timer className="h-4 w-4" />,
              tone: 'text-brand-300',
            },
            {
              label: 'زمن أول رمز من النموذج',
              value: data.insights.first_token_ms != null ? `${(data.insights.first_token_ms / 1000).toFixed(1)} ث` : '—',
              hint: 'آخر 7 أيام',
              icon: <Gauge className="h-4 w-4" />,
              tone: 'text-glow-300',
            },
            {
              label: 'حجوزات مسجلة',
              value: fmtNum(data.insights.bookings),
              hint: `${fmtNum(data.insights.callbacks)} طلب تواصل`,
              icon: <CalendarCheck className="h-4 w-4" />,
              tone: 'text-brand-300',
            },
            {
              label: 'ردود فارغة',
              value: fmtNum(data.insights.empty_replies),
              hint: `${fmtNum(data.insights.low_confidence)} نص غير واضح`,
              icon: <AlertTriangle className="h-4 w-4" />,
              tone: data.insights.empty_replies > 0 ? 'text-amber-300' : 'text-text-muted',
            },
          ].map((item) => (
            <Card key={item.label} className="p-4">
              <div className="flex items-center justify-between">
                <p className="text-[11px] text-text-secondary">{item.label}</p>
                <span className={item.tone}>{item.icon}</span>
              </div>
              <p className="mt-1.5 font-mono text-[20px] font-semibold text-text-main">{item.value}</p>
              <p className="mt-0.5 text-[10.5px] text-text-muted">{item.hint}</p>
            </Card>
          ))}
        </div>
      )}

      {/* Filters */}
      <Card className="mb-4 p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-40 flex-1">
            <label className="mb-1 block text-[11px] text-text-secondary">بحث</label>
            <div className="relative">
              <Input
                value={search}
                onChange={(e) => { setSearch(e.target.value); setPage(1); }}
                placeholder="رقم المتصل أو معرّف الجلسة…"
                className="ps-9"
              />
              <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" />
            </div>
          </div>
          <div className="w-40">
            <label className="mb-1 block text-[11px] text-text-secondary">الحالة</label>
            <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">الكل</option>
              <option value="active">نشطة</option>
              <option value="completed">مكتملة</option>
              <option value="transferred">محوّلة</option>
              <option value="abandoned">مهجورة</option>
              <option value="failed">فاشلة</option>
            </Select>
          </div>
          <div className="w-44">
            <label className="mb-1 block text-[11px] text-text-secondary">الوكيل</label>
            <Select value={agentId} onChange={(e) => { setAgentId(e.target.value); setPage(1); }}>
              <option value="">كل الوكلاء</option>
              {(agentsQuery.data?.agents || []).map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </Select>
          </div>
          <div className="w-36">
            <label className="mb-1 block text-[11px] text-text-secondary">من تاريخ</label>
            <Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} />
          </div>
          <div className="w-36">
            <label className="mb-1 block text-[11px] text-text-secondary">إلى تاريخ</label>
            <Input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} />
          </div>
          <Button variant="ghost" icon={<RotateCcw className="h-4 w-4" />} onClick={reset}>إعادة تعيين</Button>
        </div>
        <div className="mt-3 flex items-center gap-3 border-t border-line/50 pt-3 text-[11px] text-text-secondary">
          <Filter className="h-3.5 w-3.5" />
          {data ? `${fmtNum(data.total)} مكالمة — صفحة ${data.page} من ${totalPages}` : 'جارٍ التحميل…'}
          {isFetching && <span className="text-brand-400">تحديث…</span>}
        </div>
      </Card>

      {/* Table */}
      <Card className="overflow-hidden">
        {isError ? (
          <div className="p-4"><ErrorState message={(error as Error).message} onRetry={() => refetch()} /></div>
        ) : isLoading ? (
          <div className="space-y-2 p-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div>
        ) : !data || data.calls.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-14 text-center">
            <div className="rounded-2xl border border-line/70 bg-ink-800 p-4 text-text-muted"><PhoneCall className="h-8 w-8" /></div>
            <p className="text-[14px] text-text-main">لا توجد مكالمات مطابقة</p>
            <p className="text-[12px] text-text-secondary">جرّب وكيلك من صفحة الاختبار لتوليد مكالمات حقيقية</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b border-line/60 text-[11px] text-text-secondary">
                  <th className="px-4 py-3 text-start font-medium">الحالة</th>
                  <th className="px-3 py-3 text-start font-medium">المتصل</th>
                  <th className="px-3 py-3 text-start font-medium">الوكيل</th>
                  <th className="px-3 py-3 text-start font-medium">البداية</th>
                  <th className="px-3 py-3 text-center font-medium">المدة</th>
                  <th className="px-3 py-3 text-center font-medium">النتيجة</th>
                  <th className="px-3 py-3 text-center font-medium">أدوار</th>
                  <th className="px-3 py-3 text-center font-medium">مقاطعات</th>
                  <th className="px-4 py-3 text-center font-medium">المصدر</th>
                </tr>
              </thead>
              <tbody>
                {data.calls.map((call) => (
                  <tr
                    key={call.id}
                    onClick={() => setParams({ focus: call.id })}
                    className={`cursor-pointer border-b border-white/[0.03] transition hover:bg-secondary/50 ${focusId === call.id ? 'bg-brand-500/[0.06]' : ''}`}
                  >
                    <td className="px-4 py-3"><CallStatusBadge status={call.status} /></td>
                    <td className="px-3 py-3 font-mono text-[12.5px] text-text-main" dir="ltr">{call.caller_number}</td>
                    <td className="px-3 py-3 text-[13px] text-text-main">{call.agent_name}</td>
                    <td className="px-3 py-3 text-[12.5px] text-text-muted">{fmtDateTime(call.started_at)}</td>
                    <td className="px-3 py-3 text-center font-mono text-[12.5px] text-text-main">{fmtDuration(call.duration_seconds)}</td>
                    <td className="px-3 py-3 text-center"><OutcomeBadge outcome={call.outcome} /></td>
                    <td className="px-3 py-3 text-center font-mono text-[12px] text-text-muted">{call.turn_count ?? '—'}</td>
                    <td className="px-3 py-3 text-center font-mono text-[12px] text-text-muted">{call.barge_in_count || 0}</td>
                    <td className="px-4 py-3 text-center text-[11px] text-text-secondary">
                      {call.source === 'browser_test' ? 'اختبار متصفح' : call.source === 'website_widget' ? 'ويدجت الموقع' : 'SIP'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {data && data.total > data.limit && (
          <div className="flex items-center justify-center gap-2 border-t border-line/60 p-3">
            <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>السابق</Button>
            <span className="px-2 font-mono text-[12px] text-text-muted">{page} / {totalPages}</span>
            <Button variant="secondary" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>التالي</Button>
          </div>
        )}
      </Card>

      <CallDetailDrawer
        callId={focusId}
        onClose={() => setParams({})}
      />
    </div>
  );
}
