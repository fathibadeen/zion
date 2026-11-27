import {
  Activity, BarChart3, Bot, Building2, Coins, Cpu, PhoneCall, PhoneForwarded, TrendingUp, Users, Wallet,
} from 'lucide-react';
import { useAdmin } from '../hooks';
import { ABadge, ACard, ACardHeader, AKpi, APageHeader, ASkeleton, LightArea, LightBarChart, LightDonut, LightHBars, ATable } from '../ui';
import { fmtCompact, fmtCost, fmtDayLabel, fmtNum, fmtPercent } from '../../lib/format';

interface OverviewData {
  business: { organizations_total: number; organizations_active: number; organizations_trial: number; organizations_suspended: number; users_total: number; staff_total: number; paid_subscriptions: number; overdue_subscriptions: number; mrr: number; arr: number };
  telephony: { calls_today: number; active_now: number; completed_14d: number; failed_14d: number; transferred_14d: number; avg_duration_seconds: number; avg_agent_response_seconds: number };
  ai: { active_agents: number; stt_minutes: number; tts_characters: number; llm_tokens: number; stt_requests: number; tts_requests: number; llm_requests: number; provider_cost: number; avg_cost_per_call: number };
  finance: { revenue_total: number; paid_invoices: number; open_invoices: number; overdue_invoices: number };
  charts: {
    orgs_growth: { label: string; value: number }[];
    revenue_monthly: { label: string; value: number }[];
    calls_daily: { date: string; total: number; completed: number; failed: number }[];
    usage_by_org: { label: string; value: number }[];
    cost_by_provider: { label: string; value: number }[];
    success_rate: { key: string; label: string; value: number; color: string }[];
  };
}

export default function AdminOverview() {
  const { data, isLoading, isError, error, refetch } = useAdmin<OverviewData>('/api/admin/overview', undefined, { refetchInterval: 30000 });

  if (isError) return <AErrorCard message={(error as Error).message} onRetry={refetch} />;

  return (
    <div className="space-y-5">
      <APageHeader
        title="نظرة عامة — مركز إدارة Zion"
        description="مؤشرات الأعمال والاتصالات والذكاء الاصطناعي والمالية على مستوى المنصة كاملة (كل الشركات)."
        actions={<ABadge tone="emerald">تحديث تلقائي كل 30 ثانية</ABadge>}
      />

      {/* مؤشرات الأعمال */}
      <section>
        <SectionTitle icon={<Building2 className="h-4 w-4" />} title="مؤشرات الأعمال" />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          {isLoading || !data ? skeletons(5) : (
            <>
              <AKpi title="إجمالي الشركات" value={fmtNum(data.business.organizations_total)} sub={`${fmtNum(data.business.organizations_active)} نشطة`} icon={<Building2 className="h-5 w-5" />} />
              <AKpi title="تجريبية / متوقفة" value={`${fmtNum(data.business.organizations_trial)} / ${fmtNum(data.business.organizations_suspended)}`} sub="فترات التجربة والتعليق" icon={<Users className="h-5 w-5" />} tone="amber" />
              <AKpi title="إجمالي المستخدمين" value={fmtNum(data.business.users_total)} sub={`${fmtNum(data.business.staff_total)} موظف منصة`} icon={<Users className="h-5 w-5" />} tone="teal" />
              <AKpi title="اشتراكات مدفوعة / متأخرة" value={`${fmtNum(data.business.paid_subscriptions)} / ${fmtNum(data.business.overdue_subscriptions)}`} sub="حالة الاشتراكات" icon={<Wallet className="h-5 w-5" />} tone="violet" />
              <AKpi title="MRR / ARR" value={`${fmtNum(data.business.mrr)} / ${fmtCompact(data.business.arr)}`} sub="ريال سعودي شهري/سنوي" icon={<TrendingUp className="h-5 w-5" />} tone="emerald" />
            </>
          )}
        </div>
      </section>

      {/* مؤشرات الاتصالات */}
      <section>
        <SectionTitle icon={<PhoneCall className="h-4 w-4" />} title="مؤشرات الاتصالات" />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
          {isLoading || !data ? skeletons(7) : (
            <>
              <AKpi title="مكالمات اليوم" value={fmtNum(data.telephony.calls_today)} icon={<PhoneCall className="h-5 w-5" />} tone="teal" />
              <AKpi title="نشطة الآن" value={fmtNum(data.telephony.active_now)} icon={<Activity className="h-5 w-5" />} tone="emerald" />
              <AKpi title="مكتملة (14ي)" value={fmtNum(data.telephony.completed_14d)} icon={<PhoneCall className="h-5 w-5" />} tone="slate" />
              <AKpi title="فاشلة (14ي)" value={fmtNum(data.telephony.failed_14d)} icon={<PhoneCall className="h-5 w-5" />} tone="amber" />
              <AKpi title="متوسط المدة" value={fmtDurationShort(data.telephony.avg_duration_seconds)} icon={<BarChart3 className="h-5 w-5" />} tone="slate" />
              <AKpi title="متوسط استجابة الوكيل" value={`${data.telephony.avg_agent_response_seconds} ث`} sub="من نهاية كلام المتصل حتى بدء الرد" icon={<Cpu className="h-5 w-5" />} tone="teal" />
              <AKpi title="تحويلات لموظفين" value={fmtNum(data.telephony.transferred_14d)} icon={<PhoneForwarded className="h-5 w-5" />} tone="violet" />
            </>
          )}
        </div>
      </section>

      {/* مؤشرات الذكاء الاصطناعي */}
      <section>
        <SectionTitle icon={<Bot className="h-4 w-4" />} title="مؤشرات الذكاء الاصطناعي والمزودين" />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
          {isLoading || !data ? skeletons(6) : (
            <>
              <AKpi title="طلبات STT" value={fmtNum(data.ai.stt_requests)} sub={`${fmtNum(data.ai.stt_minutes)} دقيقة`} icon={<Cpu className="h-5 w-5" />} />
              <AKpi title="طلبات TTS" value={fmtNum(data.ai.tts_requests)} sub={`${fmtCompact(data.ai.tts_characters)} حرف`} icon={<Cpu className="h-5 w-5" />} tone="teal" />
              <AKpi title="LLM Tokens" value={fmtCompact(data.ai.llm_tokens)} sub={`${fmtNum(data.ai.llm_requests)} طلب`} icon={<Bot className="h-5 w-5" />} tone="violet" />
              <AKpi title="تكاليف المزودين" value={fmtCost(data.ai.provider_cost)} sub="آخر 30 يوماً" icon={<Coins className="h-5 w-5" />} tone="amber" />
              <AKpi title="متوسط تكلفة المكالمة" value={fmtCost(data.ai.avg_cost_per_call)} sub="تقديري من السجلات" icon={<Coins className="h-5 w-5" />} tone="slate" />
              <AKpi title="دقائق الصوت" value={fmtNum(data.ai.stt_minutes)} sub="صوت وارد مُعالج" icon={<PhoneCall className="h-5 w-5" />} tone="teal" />
            </>
          )}
        </div>
      </section>

      {/* الرسوم */}
      <div className="grid gap-4 lg:grid-cols-3">
        <ACard className="lg:col-span-2">
          <ACardHeader title="المكالمات اليومية" subtitle="آخر 14 يوماً — كل الشركات" icon={<PhoneCall className="h-5 w-5" />} />
          <div className="px-5 pb-4 pt-5">
            {isLoading || !data ? <ASkeleton className="h-[180px]" /> : (
              <LightBarChart data={data.charts.calls_daily.map((d) => ({ label: fmtDayLabel(d.date), value: d.total }))} height={170} />
            )}
          </div>
        </ACard>
        <ACard>
          <ACardHeader title="معدل نجاح المكالمات" subtitle="توزيع نتائج 14 يوماً" icon={<Activity className="h-5 w-5" />} />
          <div className="px-5 py-6">
            {isLoading || !data ? <ASkeleton className="h-[170px]" /> : (
              <LightDonut data={data.charts.success_rate.filter((s) => s.value > 0)} centerValue={fmtNum(data.telephony.completed_14d + data.telephony.failed_14d)} centerLabel="مكالمة" />
            )}
          </div>
        </ACard>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <ACard>
          <ACardHeader title="نمو الشركات" subtitle="شركات جديدة شهرياً" icon={<Building2 className="h-5 w-5" />} />
          <div className="px-5 pb-4 pt-5">
            {isLoading || !data ? <ASkeleton className="h-[150px]" /> : <LightBarChart data={data.charts.orgs_growth} height={140} />}
          </div>
        </ACard>
        <ACard>
          <ACardHeader title="الإيرادات الشهرية" subtitle="فواتير مدفوعة بالريال" icon={<Wallet className="h-5 w-5" />} />
          <div className="px-5 pb-4 pt-5">
            {isLoading || !data ? <ASkeleton className="h-[150px]" /> : (
              <>
                <LightBarChart data={data.charts.revenue_monthly} height={120} format={(v) => fmtCost(v)} />
                <p className="mt-2 text-center text-[11px] text-slate-400">إجمالي محصّل: {fmtCost(data.finance.revenue_total)} · {fmtNum(data.finance.paid_invoices)} مدفوعة · {fmtNum(data.finance.overdue_invoices)} متأخرة</p>
              </>
            )}
          </div>
        </ACard>
        <ACard>
          <ACardHeader title="التكاليف حسب المزود" subtitle="آخر 30 يوماً" icon={<Coins className="h-5 w-5" />} />
          <div className="px-5 py-5">
            {isLoading || !data ? <ASkeleton className="h-[150px]" /> : <LightHBars data={data.charts.cost_by_provider} format={(v) => fmtCost(v)} />}
          </div>
        </ACard>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ACard>
          <ACardHeader title="الاستهلاك حسب الشركات" subtitle="أعلى 6 شركات استهلاكاً (ر.س)" icon={<Building2 className="h-5 w-5" />} />
          <div className="px-5 py-5">
            {isLoading || !data ? <ASkeleton className="h-[150px]" /> : <LightHBars data={data.charts.usage_by_org} format={(v) => fmtCost(v)} />}
          </div>
        </ACard>
        <ACard>
          <ACardHeader title="حالة المنصة" subtitle="ملخص فوري من مراكز البيانات" icon={<Activity className="h-5 w-5" />} />
          <div className="px-5 py-4">
            {isLoading || !data ? <ASkeleton className="h-[150px]" /> : (
              <div className="space-y-2.5 text-[12.5px]">
                <Row label="اشتراكات متأخرة تحتاج متابعة" value={`${fmtNum(data.business.overdue_subscriptions)} اشتراك`} tone={data.business.overdue_subscriptions > 0 ? 'amber' : 'emerald'} />
                <Row label="فواتير غير مدفوعة" value={`${fmtNum(data.finance.open_invoices)} فاتورة`} tone={data.finance.open_invoices > 0 ? 'amber' : 'emerald'} />
                <Row label="مكالمات فاشلة (14ي)" value={fmtNum(data.telephony.failed_14d)} tone={data.telephony.failed_14d > 0 ? 'amber' : 'emerald'} />
                <Row label="نسبة التحويل للموظفين" value={fmtPercent(data.telephony.completed_14d + data.telephony.transferred_14d > 0 ? (data.telephony.transferred_14d / (data.telephony.completed_14d + data.telephony.transferred_14d)) * 100 : 0)} tone="teal" />
                <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                  <p className="mb-1 text-[11px] font-semibold text-slate-600">ملاحظة التشغيل</p>
                  <p className="text-[11.5px] leading-6 text-slate-500">
                    المحرك يعمل حالياً بوضع {data.ai.provider_cost >= 0 ? 'المحاكاة الذكية' : 'الإنتاج'} — مؤشرات المزودين محسوبة من سجلات استخدام فعلية، وليست أرقاماً افتراضية.
                    مركز المراقبة يعرض الفحوصات الحقيقية للمكونات.
                  </p>
                </div>
              </div>
            )}
          </div>
        </ACard>
      </div>
    </div>
  );
}

function Row({ label, value, tone }: { label: string; value: string; tone: 'emerald' | 'amber' | 'teal' }) {
  const colors = { emerald: 'text-emerald-600', amber: 'text-amber-600', teal: 'text-teal-600' };
  return (
    <div className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50/60 px-3.5 py-2.5">
      <span className="text-slate-600">{label}</span>
      <span className={`font-mono text-[13px] font-semibold ${colors[tone]}`}>{value}</span>
    </div>
  );
}

function SectionTitle({ icon, title }: { icon: React.ReactNode; title: string }) {
  return (
    <div className="mb-2.5 flex items-center gap-2 text-[13.5px] font-bold text-slate-800">
      <span className="text-emerald-600">{icon}</span>
      {title}
    </div>
  );
}

function skeletons(n: number) {
  return Array.from({ length: n }).map((_, i) => <ASkeleton key={i} className="h-[105px]" />);
}

function fmtDurationShort(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function AErrorCard({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-center">
      <p className="text-[14px] font-semibold text-red-700">تعذر تحميل النظرة العامة</p>
      <p className="mt-1 text-[12.5px] text-red-600">{message}</p>
      <button onClick={onRetry} className="mt-4 rounded-xl border border-red-300 px-4 py-2 text-[12.5px] text-red-700 transition hover:bg-red-100">إعادة المحاولة</button>
    </div>
  );
}

export { ATable };
