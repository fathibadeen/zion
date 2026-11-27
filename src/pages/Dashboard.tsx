import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  BarChart3, Bot, Clock, Coins, Mic2, PhoneCall, PhoneForwarded, Sparkles, TrendingUp,
} from 'lucide-react';
import { useDashboard } from '../hooks/queries';
import { useOrg } from '../contexts/OrgContext';
import { Badge, Button, Card, CardHeader, Input, Skeleton, Tabs } from '../components/ui';
import { KpiCard, CallStatusBadge, OutcomeBadge, ErrorState, PageHeader, EngineModePill } from '../components/bits';
import { AreaChart, BarChart, DonutChart, HorizontalBars, Sparkline } from '../components/charts';
import { fmtCompact, fmtCost, fmtDayLabel, fmtDuration, fmtNum, fmtPercent, timeAgo } from '../lib/format';

export default function Dashboard() {
  const { activeOrg, me } = useOrg();
  const [range, setRange] = useState<'today' | '7d' | '30d' | 'custom'>('7d');
  const [custom, setCustom] = useState({ from: '', to: '' });
  const { data, isLoading, isError, error, refetch } = useDashboard(activeOrg?.id, range, range === 'custom' ? custom : undefined);

  if (isError) return <ErrorState message={(error as Error)?.message || 'تعذر تحميل لوحة التحكم'} onRetry={() => refetch()} />;

  const todayDelta = data && data.calls_yesterday > 0
    ? ((data.calls_today - data.calls_yesterday) / data.calls_yesterday) * 100
    : null;

  const usageBars = data
    ? [
        { label: 'تعرف على الكلام — دقائق', value: data.usage.stt_minutes, tone: 'bg-primary' },
        { label: 'توليد الصوت — أحرف', value: data.usage.tts_characters / 100, hint: `×100`, tone: 'bg-accent' },
        { label: 'الذكاء الاصطناعي — توكن (×100)', value: data.usage.llm_tokens / 100, tone: 'bg-blue-light' },
        { label: 'الاتصالات — دقائق', value: data.usage.telephony_minutes, tone: 'bg-warning' },
      ]
    : [];

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'صباح الخير' : hour < 17 ? 'مساء النور' : 'مساء الخير';

  return (
    <div className="space-y-5">
      {/* ترحيب مختصر */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-[13px] text-text-secondary">{greeting}، {me?.user.full_name?.split(' ')[0] || 'بك'} 👋</p>
          <h1 className="mt-0.5 text-[22px] font-bold text-text-main">ملخص عملك اليوم</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <EngineModePill mode={data?.engine_mode} />
          <Link to="/app/agents"><Button variant="outline" size="sm" icon={<Bot className="h-4 w-4" />}>إدارة الوكلاء</Button></Link>
        </div>
      </div>

      <PageHeader
        title={activeOrg?.name || 'لوحة التحكم'}
        description="ملخص أهم مؤشرات العمل: المكالمات والأداء والاستهلاك — بيانات حقيقية فقط، والتفاصيل التفصيلية عند الحاجة."

      />

      <div className="mb-4 flex flex-wrap items-end gap-2">
        <Tabs<'today' | '7d' | '30d' | 'custom'>
          tabs={[
            { id: 'today', label: 'اليوم' },
            { id: '7d', label: 'آخر 7 أيام' },
            { id: '30d', label: 'آخر 30 يوماً' },
            { id: 'custom', label: 'فترة مخصصة' },
          ]}
          active={range}
          onChange={(r) => setRange(r)}
        />
        {range === 'custom' && (
          <div className="flex items-end gap-2">
            <div className="w-36"><Input type="date" value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} /></div>
            <div className="w-36"><Input type="date" value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} /></div>
          </div>
        )}
        {data && (
          <span className="flex flex-wrap items-center gap-2 text-[11px] text-text-secondary">
            <Badge tone="teal">مكالمات حقيقية فقط (SIP)</Badge>
            <Badge tone={(data.test_calls || 0) > 0 ? 'amber' : 'slate'}>{fmtNum(data.test_calls || 0)} مكالمة اختبار — معروضة منفصلة ولا تدخل المؤشرات</Badge>
          </span>
        )}
      </div>

      {/* ملخص مؤشرات العمل — 5 بطاقات فقط (البيانات الحقيقية) */}
      <div className="grid grid-cols-2 gap-3.5 md:grid-cols-3 xl:grid-cols-5">
        {isLoading || !data ? (
          Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-[116px]" />)
        ) : (
          <>
            <KpiCard
              title="مكالمات اليوم"
              value={fmtNum(data.calls_today)}
              delta={todayDelta}
              sub={`أمس: ${fmtNum(data.calls_yesterday)}`}
              icon={<PhoneCall className="h-5 w-5" />}
            />
            <KpiCard
              title="مكالمات نشطة الآن"
              value={fmtNum(data.active_calls)}
              sub={data.active_calls > 0 ? 'جلسات مباشرة' : 'لا توجد جلسات حالياً'}
              icon={<Sparkles className="h-5 w-5" />}
              tone="teal"
            />
            <KpiCard
              title="تكلفة المكالمة الواحدة"
              value={fmtCost(data.cost_per_call || 0)}
              sub={`إجمالي الفترة: ${fmtCost(data.usage.cost)} ريال`}
              icon={<Coins className="h-5 w-5" />} />
            <KpiCard
              title="متوسط مدة المكالمة"
              value={fmtDuration(data.avg_duration_seconds)}
              sub={`متوسط الأدوار: ${data.avg_turns}`}
              icon={<Clock className="h-5 w-5" />}
              tone="slate"
            />
            <KpiCard
              title="الحل الذاتي"
              value={fmtPercent(data.resolution_rate)}
              sub={`${fmtNum(data.resolved_count)} مكالمة من ${fmtNum(data.calls_14d)}`}
              icon={<TrendingUp className="h-5 w-5" />}
            />
            <KpiCard
              title="نسبة التحويل لموظف"
              value={fmtPercent(data.transfer_rate)}
              sub={`مقاطعات: ${fmtNum(data.barge_ins_14d)}`}
              icon={<PhoneForwarded className="h-5 w-5" />}
              tone="amber"
            />
          </>
        )}
      </div>

      {/* Charts */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader
            title="المكالمات خلال 14 يوماً"
            subtitle="الأعمدة الفاتحة تمثل المكالمات المحوّلة لموظف"
            icon={<BarChart3 className="h-5 w-5" />}
          />
          <div className="px-5 pb-4 pt-5">
            {isLoading || !data ? (
              <Skeleton className="h-[200px]" />
            ) : (
              <BarChart
                data={data.calls_by_day.map((d) => ({
                  label: fmtDayLabel(d.date),
                  value: d.total,
                  highlight: d.transferred,
                }))}
                height={180}
              />
            )}
          </div>
        </Card>

        <Card>
          <CardHeader title="نتائج المكالمات" subtitle="آخر 14 يوماً" icon={<PhoneForwarded className="h-5 w-5" />} />
          <div className="px-5 py-6">
            {isLoading || !data ? (
              <Skeleton className="h-[180px]" />
            ) : (
              <DonutChart
                data={data.outcome_distribution.filter((d) => d.value > 0)}
                centerValue={fmtNum(data.calls_14d)}
                centerLabel="مكالمة"
              />
            )}
          </div>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        {/* Usage */}
        <Card>
          <CardHeader title="استهلاك المزودين" subtitle="آخر 30 يوماً" icon={<Mic2 className="h-5 w-5" />} />
          <div className="space-y-5 px-5 py-5">
            {isLoading || !data ? <Skeleton className="h-[140px]" /> : (
              <>
                <HorizontalBars data={usageBars} format={(v) => fmtCompact(v)} />
                <div className="flex items-center justify-between rounded-xl border border-line/60 bg-ink-900/60 px-3.5 py-3">
                  <div>
                    <p className="text-[11px] text-text-secondary">التكلفة اليومية</p>
                    <p className="font-mono text-sm font-semibold text-brand-300">{fmtCost(data.usage.cost)}</p>
                  </div>
                  <div className="w-40">
                    <AreaChart data={data.usage.by_day.map((d) => ({ label: d.date, value: d.cost }))} height={44} />
                  </div>
                </div>
                <Link to="/app/usage" className="block text-center text-[12px] text-brand-400 transition hover:text-brand-300">
                  عرض تفاصيل الاستهلاك ←
                </Link>
              </>
            )}
          </div>
        </Card>

        {/* Agents performance */}
        <Card className="lg:col-span-2">
          <CardHeader
            title="أداء الوكلاء"
            subtitle="عدد المكالمات والحل الذاتي والتحويل لكل وكيل"
            icon={<Bot className="h-5 w-5" />}
            action={<Link to="/app/agents"><Button variant="ghost" size="sm">الكل</Button></Link>}
          />
          <div className="overflow-x-auto">
            {isLoading || !data ? (
              <div className="space-y-2 p-5"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div>
            ) : data.agents.length === 0 ? (
              <p className="p-6 text-center text-[13px] text-text-secondary">لا يوجد وكلاء بعد — أنشئ وكيلك الأول</p>
            ) : (
              <table className="w-full min-w-[560px] text-sm">
                <thead>
                  <tr className="border-b border-line/60 text-[11px] uppercase text-text-secondary">
                    <th className="px-5 py-2.5 text-start font-medium">الوكيل</th>
                    <th className="px-3 py-2.5 text-center font-medium">مكالمات</th>
                    <th className="px-3 py-2.5 text-center font-medium">حل ذاتي</th>
                    <th className="px-3 py-2.5 text-center font-medium">تحويل</th>
                    <th className="px-3 py-2.5 text-center font-medium">متوسط المدة</th>
                    <th className="px-5 py-2.5 text-center font-medium">مقاطعات</th>
                  </tr>
                </thead>
                <tbody>
                  {data.agents.slice(0, 5).map((a) => (
                    <tr key={a.id} className="border-b border-white/[0.03] transition hover:bg-secondary">
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-2.5">
                          <span className={a.status === 'active' ? 'pulse-dot h-2 w-2 rounded-full bg-brand-400' : 'h-2 w-2 rounded-full bg-ink-500'} />
                          <span className="font-medium text-text-main">{a.name}</span>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-center font-mono text-text-main">{fmtNum(a.calls)}</td>
                      <td className="px-3 py-3 text-center font-mono text-brand-300">{fmtNum(a.completed)}</td>
                      <td className="px-3 py-3 text-center font-mono text-glow-300">{fmtNum(a.transferred)}</td>
                      <td className="px-3 py-3 text-center font-mono text-text-main">{fmtDuration(a.avg_duration)}</td>
                      <td className="px-5 py-3 text-center font-mono text-text-muted">{fmtNum(a.barge_ins)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Card>
      </div>

      <Card className="p-4">
        <p className="mb-2 text-[12.5px] font-semibold text-text-main">التعريف الحسابي للمؤشرات</p>
        <div className="grid gap-1.5 text-[11px] leading-5 text-text-secondary sm:grid-cols-2 lg:grid-cols-4">
          {(Object.entries(data?.metric_definitions || {}) as [string, string][]).map(([k, v]) => (
            <p key={k}><span className="font-mono text-text-muted" dir="ltr">{k}</span>: {v}</p>
          ))}
        </div>
      </Card>

      {/* Recent calls */}
      <Card>
        <CardHeader
          title="أحدث المكالمات"
          subtitle="آخر 8 مكالمات وصلت لمحركك"
          icon={<PhoneCall className="h-5 w-5" />}
          action={<Link to="/app/calls"><Button variant="ghost" size="sm">سجل المكالمات ←</Button></Link>}
        />
        <div className="divide-y divide-line/50">
          {isLoading || !data ? (
            <div className="space-y-2 p-5"><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
          ) : data.recent_calls.length === 0 ? (
            <div className="p-8 text-center">
              <PhoneCall className="mx-auto h-8 w-8 text-text-muted opacity-60" />
              <p className="mt-3 text-[13px] text-text-secondary">لا مكالمات في هذه الفترة</p>
              <p className="mt-1 text-[11.5px] text-text-muted">عند وصول أول مكالمة تظهر هنا فوراً بحالتها ومدتها</p>
              <Link to="/app/agents" className="mt-3 inline-block text-[11.5px] text-primary underline">اختبر وكيلك الآن</Link>
            </div>
          ) : (
            data.recent_calls.map((c) => (
              <Link key={c.id} to={`/app/calls?focus=${c.id}`} className="flex items-center gap-3 px-5 py-3 transition hover:bg-secondary">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-line/70 bg-ink-800 text-text-muted">
                  <PhoneCall className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-[13px] text-text-main">{c.caller_number}</p>
                  <p className="text-[11px] text-text-secondary">{timeAgo(c.started_at)} · {c.source === 'browser_test' ? 'اختبار متصفح' : 'SIP'}</p>
                </div>
                <div className="hidden items-center gap-2 sm:flex">
                  <CallStatusBadge status={c.status} />
                  <OutcomeBadge outcome={c.outcome} />
                </div>
                <span className="font-mono text-[13px] text-text-muted">{fmtDuration(c.duration_seconds)}</span>
              </Link>
            ))
          )}
        </div>
      </Card>
    </div>
  );
}
