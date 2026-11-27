import { useState } from 'react';
import { BarChart3, Coins, Cpu, Mic2, Radio } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { useUsage } from '../hooks/queries';
import { Select, Skeleton } from '../components/ui';
import { ErrorState, KpiCard, PageHeader } from '../components/bits';
import { Card, CardHeader } from '../components/ui';
import { BarChart, HorizontalBars } from '../components/charts';
import { fmtCost, fmtDayLabel, fmtNum } from '../lib/format';

export default function Usage() {
  const { activeOrg } = useOrg();
  const [days, setDays] = useState(14);
  const [type, setType] = useState('');
  const { data, isLoading, isError, error, refetch } = useUsage(activeOrg?.id, days, type || undefined);
  const ledger = useQuery<{ entries: { entry_id: string; usage: Record<string, number>; types: string[]; provider_cost: number; customer_fee: number; total: number; created_at: string }[]; totals_by_type: Record<string, { quantity: number; requests: number; provider_cost: number; customer_fee: number; unit_price_sar: number | null; customer_unit_price_sar: number | null }>; summary: { provider_cost: number; customer_fee: number; total: number; calls: number; avg_cost_per_call: number }; definitions: Record<string, string> }>({
    queryKey: ['ledger', activeOrg?.id, days],
    queryFn: () => api(`/api/usage-ledger?days=${days}`, { orgId: activeOrg?.id }),
    enabled: Boolean(activeOrg),
  });

  if (isError) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  const labels = data?.type_labels || {};
  const summary = data?.summary || {};

  return (
    <div>
      <PageHeader
        title="الاستهلاك والتكلفة"
        description="استهلاك الصوت والتعرف على الكلام والذكاء الاصطناعي والاتصالات — بتكلفة تقديرية بالريال."
        actions={
          <div className="flex items-center gap-2">
            <Select value={String(days)} onChange={(e) => setDays(Number(e.target.value))} className="w-32">
              <option value="7">آخر 7 أيام</option>
              <option value="14">آخر 14 يوم</option>
              <option value="30">آخر 30 يوم</option>
            </Select>
            <Select value={type} onChange={(e) => setType(e.target.value)} className="w-44">
              <option value="">كل الأنواع</option>
              <option value="stt_minutes">تعرف على الكلام</option>
              <option value="llm_tokens">الذكاء الاصطناعي</option>
              <option value="tts_characters">توليد الصوت</option>
              <option value="telephony_minutes">الاتصالات</option>
            </Select>
          </div>
        }
      />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {isLoading || !data ? (
          Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-[118px]" />)
        ) : (
          <>
            <KpiCard title="دقائق STT" value={fmtNum(summary.stt_minutes || 0)} sub="Groq Whisper Large V3 Turbo" icon={<Mic2 className="h-5 w-5" />} />
            <KpiCard title="توكن LLM" value={fmtNum(summary.llm_tokens || 0)} sub="Groq LLM" icon={<Cpu className="h-5 w-5" />} tone="teal" />
            <KpiCard title="أحرف TTS" value={fmtNum(summary.tts_characters || 0)} sub="Orpheus Arabic Saudi" icon={<Radio className="h-5 w-5" />} tone="slate" />
            <KpiCard title="دقائق اتصال" value={fmtNum(summary.telephony_minutes || 0)} sub="Asterisk / SIP" icon={<BarChart3 className="h-5 w-5" />} tone="amber" />
            <KpiCard title="التكلفة التقديرية" value={fmtCost(summary.cost || 0)} sub={`${fmtNum(data.total_records)} سجل استهلاك`} icon={<Coins className="h-5 w-5" />} />
          </>
        )}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="التكلفة اليومية" subtitle={`آخر ${data?.days || days} يوماً — بالريال السعودي`} icon={<Coins className="h-5 w-5" />} />
          <div className="px-5 pb-4 pt-5">
            {isLoading || !data ? <Skeleton className="h-[180px]" /> : (
              <BarChart
                data={(data.by_day || []).map((d) => ({ label: fmtDayLabel(d.date), value: d.cost }))}
                height={170}
                format={(v) => fmtCost(v)}
              />
            )}
          </div>
        </Card>

        <Card>
          <CardHeader title="التوزيع حسب المزود" subtitle="تكلفة تقديرية" icon={<Cpu className="h-5 w-5" />} />
          <div className="px-5 py-5">
            {isLoading || !data ? <Skeleton className="h-[180px]" /> : (
              <HorizontalBars
                data={(data.by_provider || []).map((p) => ({ label: p.provider, value: p.cost, hint: `${fmtNum(p.records)} سجل` }))}
                format={(v) => fmtCost(v)}
              />
            )}
          </div>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader title="Usage Ledger — لكل شركة ومكالمة" subtitle="استخدام STT وLLM وTTS والاتصالات والتخزين + تكلفة المزود ورسوم العميل من جدول أسعار مُدار" icon={<BarChart3 className="h-5 w-5" />} />
        <div className="px-5 py-4">
          {ledger.isLoading ? <Skeleton className="h-40" /> : ledger.data ? (
            <>
              <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
                <LedgerStat label="تكلفة المزود" value={fmtCost(ledger.data.summary.provider_cost)} />
                <LedgerStat label="رسوم العميل" value={fmtCost(ledger.data.summary.customer_fee)} />
                <LedgerStat label="الإجمالي" value={fmtCost(ledger.data.summary.total)} tone="brand" />
                <LedgerStat label="متوسط تكلفة المكالمة" value={fmtCost(ledger.data.summary.avg_cost_per_call)} />
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[720px] text-[12.5px]">
                  <thead><tr className="border-b border-line/70 text-[11px] text-text-secondary">
                    <th className="px-3 py-2 text-start font-medium">الوحدة</th><th className="px-3 py-2 text-center font-medium">الكمية</th>
                    <th className="px-3 py-2 text-center font-medium">الطلبات</th><th className="px-3 py-2 text-center font-medium">سعر الوحدة (مُدار)</th>
                    <th className="px-3 py-2 text-center font-medium">تكلفة المزود</th><th className="px-3 py-2 text-center font-medium">رسوم العميل</th>
                  </tr></thead>
                  <tbody>
                    {Object.entries(ledger.data.totals_by_type).map(([k, v]) => (
                      <tr key={k} className="border-b border-white/[0.03]">
                        <td className="px-3 py-2 font-mono text-[11px] text-text-muted" dir="ltr">{k}</td>
                        <td className="px-3 py-2 text-center font-mono text-text-main">{fmtNum(v.quantity)}</td>
                        <td className="px-3 py-2 text-center font-mono text-text-secondary">{fmtNum(v.requests)}</td>
                        <td className="px-3 py-2 text-center font-mono text-text-secondary">{v.unit_price_sar != null ? v.unit_price_sar : '—'}</td>
                        <td className="px-3 py-2 text-center font-mono text-amber-300">{fmtCost(v.provider_cost)}</td>
                        <td className="px-3 py-2 text-center font-mono text-brand-300">{fmtCost(v.customer_fee)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-3 text-[11px] leading-6 text-text-secondary">{Object.entries(ledger.data.definitions).map(([k, v]) => `${k}: ${v}`).join(' · ')}</p>
            </>
          ) : null}
        </div>
      </Card>

      <Card className="mt-4 overflow-hidden">
        <CardHeader title="سجلات الاستهلاك" subtitle="مقيد بترتيب زمني تنازلي" icon={<BarChart3 className="h-5 w-5" />} />
        {isLoading || !data ? (
          <div className="space-y-2 p-5">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-line/60 text-[11px] text-text-secondary">
                  <th className="px-4 py-2.5 text-start font-medium">الوقت</th>
                  <th className="px-3 py-2.5 text-start font-medium">النوع</th>
                  <th className="px-3 py-2.5 text-start font-medium">المزود</th>
                  <th className="px-3 py-2.5 text-center font-medium">الكمية</th>
                  <th className="px-4 py-2.5 text-center font-medium">التكلفة</th>
                </tr>
              </thead>
              <tbody>
                {data.records.map((r) => (
                  <tr key={r.id} className="border-b border-white/[0.03] hover:bg-secondary/40">
                    <td className="px-4 py-2.5 text-[12px] text-text-muted">{new Date(r.created_at).toLocaleString('ar-SA-u-ca-gregory-nu-latn', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                    <td className="px-3 py-2.5 text-[12.5px] text-text-main">{labels[r.usage_type] || r.usage_type}</td>
                    <td className="px-3 py-2.5 font-mono text-[11.5px] text-text-secondary" dir="ltr">{r.provider}</td>
                    <td className="px-3 py-2.5 text-center font-mono text-[12px] text-text-main">{r.quantity < 10 ? r.quantity.toFixed(2) : fmtNum(Math.round(r.quantity))} <span className="text-[10px] text-text-secondary">{r.unit}</span></td>
                    <td className="px-4 py-2.5 text-center font-mono text-[12px] text-brand-300/90">{fmtCost(r.estimated_cost)}</td>
                  </tr>
                ))}
                {data.records.length === 0 && (
                  <tr><td colSpan={5} className="py-8 text-center text-[12.5px] text-text-secondary">لا توجد سجلات في هذه الفترة</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function LedgerStat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-xl border border-line/70 bg-ink-900/50 px-3.5 py-3 text-center">
      <p className="text-[10.5px] text-text-secondary">{label}</p>
      <p className={`mt-1 font-mono text-[15px] font-semibold ${tone === 'brand' ? 'text-brand-300' : 'text-text-main'}`}>{value}</p>
    </div>
  );
}
