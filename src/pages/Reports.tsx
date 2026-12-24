import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BarChart3, CalendarCheck, Coins, PhoneForwarded } from 'lucide-react';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { Badge, Card, CardHeader, Skeleton } from '../components/ui';
import { ErrorState, PageHeader } from '../components/bits';
import { BarChart } from '../components/charts';

interface AnalyticsData {
  range: string;
  since: string;
  until: string;
  totals: {
    calls: number;
    completed: number;
    transfers: number;
    transfer_rate: number;
    bookings: number;
    cancelled_bookings: number;
    booking_source: string;
    cost: number;
    cost_per_call: number;
  };
  series: { date: string; total: number; transferred: number; completed: number; bookings: number; cost: number; transfer_rate: number }[];
  cost_by_agent: {
    agent_id: string | null;
    name: string;
    calls: number;
    cost: number;
    stt_minutes: number;
    tts_characters: number;
    llm_tokens: number;
    cost_per_call: number;
  }[];
}

const RANGES: { id: string; label: string }[] = [
  { id: '7d', label: 'آخر 7 أيام' },
  { id: '30d', label: 'آخر 30 يوماً' },
  { id: '90d', label: 'آخر 90 يوماً' },
];

export default function Reports() {
  const { activeOrg } = useOrg();
  const [range, setRange] = useState('30d');
  const { data, isLoading, isError, error, refetch } = useQuery<AnalyticsData>({
    queryKey: ['analytics', activeOrg?.id, range],
    queryFn: () => api<AnalyticsData>(`/api/analytics?range=${range}`, { orgId: activeOrg?.id }),
    enabled: Boolean(activeOrg?.id),
  });

  if (isError) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  const series = data?.series || [];
  const transferSeries = series.map((s) => ({ label: s.date.slice(5), value: s.transferred }));
  const bookingSeries = series.map((s) => ({ label: s.date.slice(5), value: s.bookings }));

  return (
    <div>
      <PageHeader
        title="تقارير الأعمال"
        description="التحويلات والحجوزات بمرور الوقت، والتكلفة الفعلية لكل وكيل — من بيانات المكالمات والاستخدام الحقيقية."
        actions={
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-line bg-surface p-1">
            {RANGES.map((r) => (
              <button
                key={r.id}
                onClick={() => setRange(r.id)}
                className={`rounded-lg px-3 py-1.5 text-[11px] font-medium transition ${range === r.id ? 'bg-accent text-surface' : 'text-text-secondary hover:text-text-main'}`}
              >
                {r.label}
              </button>
            ))}
          </div>
        }
      />

      {isLoading || !data ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-[110px]" />)}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="p-5">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11.5px] text-text-secondary">التحويلات</span>
                <PhoneForwarded className="h-4 w-4 text-glow-400" />
              </div>
              <p className="font-mono text-2xl font-semibold text-text-main">{data.totals.transfers}</p>
              <p className="mt-1 text-[11px] text-text-secondary">معدل التحويل {data.totals.transfer_rate}% من {data.totals.calls} مكالمة</p>
            </Card>
            <Card className="p-5">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11.5px] text-text-secondary">الحجوزات</span>
                <CalendarCheck className="h-4 w-4 text-brand-400" />
              </div>
              <p className="font-mono text-2xl font-semibold text-text-main">{data.totals.bookings}</p>
              <p className="mt-1 text-[11px] text-text-secondary">
                {data.totals.booking_source === 'clinic_appointments' ? 'من مواعيد العيادة' : 'من حجوزات الإضافة'}
                {data.totals.cancelled_bookings ? ` · ملغاة ${data.totals.cancelled_bookings}` : ''}
              </p>
            </Card>
            <Card className="p-5">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11.5px] text-text-secondary">تكلفة المزودين</span>
                <Coins className="h-4 w-4 text-amber-300" />
              </div>
              <p className="font-mono text-2xl font-semibold text-text-main">${data.totals.cost}</p>
              <p className="mt-1 text-[11px] text-text-secondary">التكلفة لكل مكالمة ${data.totals.cost_per_call}</p>
            </Card>
            <Card className="p-5">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11.5px] text-text-secondary">المكالمات</span>
                <BarChart3 className="h-4 w-4 text-text-muted" />
              </div>
              <p className="font-mono text-2xl font-semibold text-text-main">{data.totals.calls}</p>
              <p className="mt-1 text-[11px] text-text-secondary">مكتملة {data.totals.completed} · بلا مكالمات الاختبار</p>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader title="التحويلات بمرور الوقت" subtitle="المكالمات المحوّلة لموظف لكل يوم" icon={<PhoneForwarded className="h-5 w-5" />} />
              <div className="px-5 pb-5">
                <BarChart data={transferSeries} />
              </div>
            </Card>
            <Card>
              <CardHeader title="الحجوزات بمرور الوقت" subtitle="المواعيد الجديدة غير الملغاة لكل يوم" icon={<CalendarCheck className="h-5 w-5" />} />
              <div className="px-5 pb-5">
                <BarChart data={bookingSeries} />
              </div>
            </Card>
          </div>

          <Card>
            <CardHeader
              title="التكلفة لكل وكيل"
              subtitle="من سجلات الاستخدام الفعلية — التكلفة لكل مكالمة = تكلفة الوكيل ÷ عدد مكالماته"
              icon={<Coins className="h-5 w-5" />}
            />
            {data.cost_by_agent.length === 0 ? (
              <p className="p-8 text-center text-[12.5px] text-text-secondary">لا بيانات استخدام في هذه الفترة بعد.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[12px]">
                  <thead>
                    <tr className="border-b border-line/60 text-text-secondary">
                      <th className="px-5 py-2.5 text-start font-medium">الوكيل</th>
                      <th className="px-3 py-2.5 text-start font-medium">المكالمات</th>
                      <th className="px-3 py-2.5 text-start font-medium">دقائق STT</th>
                      <th className="px-3 py-2.5 text-start font-medium">أحرف TTS</th>
                      <th className="px-3 py-2.5 text-start font-medium">رموز LLM</th>
                      <th className="px-3 py-2.5 text-start font-medium">التكلفة</th>
                      <th className="px-5 py-2.5 text-start font-medium">التكلفة/مكالمة</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.cost_by_agent.map((row) => (
                      <tr key={row.agent_id || 'unassigned'} className="border-b border-line/40 last:border-0">
                        <td className="px-5 py-3 text-text-main">
                          {row.name}
                          {!row.agent_id && <Badge tone="slate">غير مرتبط</Badge>}
                        </td>
                        <td className="px-3 py-3 font-mono text-text-muted">{row.calls}</td>
                        <td className="px-3 py-3 font-mono text-text-muted">{row.stt_minutes}</td>
                        <td className="px-3 py-3 font-mono text-text-muted">{row.tts_characters}</td>
                        <td className="px-3 py-3 font-mono text-text-muted">{row.llm_tokens}</td>
                        <td className="px-3 py-3 font-mono text-text-main">${row.cost}</td>
                        <td className="px-5 py-3 font-mono text-text-main">${row.cost_per_call}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
