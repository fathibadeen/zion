import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle, CheckCircle2, Clock, Cpu, Loader2, ScrollText, ShieldCheck, Timer, Wand2, XCircle,
} from 'lucide-react';
import { useAdmin } from '../hooks';
import { ABadge, ACard, ACardHeader } from '../ui';

/* لوحة المدير — رؤية المرحلة الثانية: خطط AI والتنفيذ والموافقات والسجل الفعلي */

interface Plan {
  id: string; organization_name: string; instruction: string; status: string;
  created_by: string | null; created_at: string; steps_count: number; needs_approval: number;
  summary: { total: number; ready?: number; needs_approval?: number; missing_fields?: number } | null;
}
interface Exec {
  id: string; extension_code: string; tool_name: string; status: string; duration_ms: number | null;
  error: string | null; attempted_by: string | null; created_at: string; plan_id: string | null;
}
interface Approval {
  id: string; plan_id: string; step_index: number; decision: string; decided_by: string | null; created_at: string; note: string | null;
}

const STATUS_LABELS: Record<string, { label: string; tone: 'emerald' | 'sky' | 'amber' | 'rose' | 'slate' }> = {
  executed: { label: 'نُفذت فعلياً', tone: 'emerald' },
  deduplicated: { label: 'تكرار ممنوع', tone: 'sky' },
  awaiting_approval: { label: 'بانتظار موافقة', tone: 'amber' },
  awaiting_credentials: { label: 'بانتظار بيانات اعتماد', tone: 'amber' },
  rejected: { label: 'مرفوضة', tone: 'rose' },
  failed: { label: 'فشلت', tone: 'rose' },
  timeout: { label: 'انتهت مهلتها', tone: 'rose' },
  missing_fields: { label: 'حقول ناقصة', tone: 'amber' },
  dry_run: { label: 'تمرير آمن', tone: 'slate' },
  executed_plan: { label: 'منفذة', tone: 'emerald' },
  rejected_plan: { label: 'مرفوضة', tone: 'rose' },
  ready: { label: 'جاهزة', tone: 'sky' },
  failed_plan: { label: 'فشلت', tone: 'rose' },
  partially_executed: { label: 'منفذة جزئياً', tone: 'amber' },
};
const meta = (s: string) => STATUS_LABELS[s] || { label: s, tone: 'slate' as const };

export default function AdminOps() {
  const { data, isLoading } = useAdmin<{ plans: Plan[]; executions: Exec[]; approvals: Approval[]; diagnostics: Record<string, unknown> }>('/api/admin/ops');

  if (isLoading) return <div className="flex justify-center py-16"><Loader2 className="h-6 w-6 animate-spin text-emerald-600" /></div>;

  const diag = (data?.diagnostics || {}) as {
    plans_total?: number; plans_by_status?: Record<string, number>; attempts?: number; executed?: number;
    deduped?: number; timeouts?: number; failed?: number; rejected?: number; awaiting_approval?: number;
    human_gates?: number; avg_duration_ms?: number; max_duration_ms?: number; note?: string;
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">عمليات AI والتنفيذ</h1>
          <p className="mt-1 text-[12.5px] text-slate-500">المساعد اللوجستي عبر كل الشركات: الخطط، قرارات الموافقة البشرية، وسجل التنفيذ الفعلي.</p>
        </div>
        <ABadge tone="sky"><Wand2 className="me-1 inline h-3 w-3" />المرحلة الثانية</ABadge>
      </div>

      {/* مؤشرات */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
        {[
          { label: 'خطط', value: diag.plans_total ?? 0, tone: 'text-slate-900' },
          { label: 'محاولات مسجّلة', value: diag.attempts ?? 0, tone: 'text-slate-900' },
          { label: 'نُفذت فعلياً', value: diag.executed ?? 0, tone: 'text-emerald-600' },
          { label: 'بوابات موافقة', value: diag.human_gates ?? 0, tone: 'text-amber-600' },
          { label: 'تكرار ممنوع', value: diag.deduped ?? 0, tone: 'text-sky-600' },
          { label: 'مهل/فشل', value: (diag.timeouts ?? 0) + (diag.failed ?? 0), tone: 'text-rose-600' },
        ].map((k) => (
          <ACard key={k.label} className="p-4 text-center">
            <p className={`text-xl font-bold ${k.tone}`}>{k.value}</p>
            <p className="mt-0.5 text-[10.5px] text-slate-500">{k.label}</p>
          </ACard>
        ))}
      </div>

      {/* الخطط */}
      <ACard>
        <ACardHeader title="خطط العمليات" subtitle="تعليمات الموظفين كما بناها محرك التخطيط — لا تُنفّذ عملية حساسة بلا موافقة" icon={<ScrollText className="h-4 w-4" />} />
        <div className="overflow-x-auto">
          <table className="w-full text-right text-[12px]">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 font-medium">الشركة</th>
                <th className="py-2 font-medium">التعليم</th>
                <th className="py-2 font-medium">الخطوات</th>
                <th className="py-2 font-medium">تتطلب موافقة</th>
                <th className="py-2 font-medium">الحالة</th>
                <th className="py-2 font-medium">بواسطة</th>
                <th className="py-2 font-medium">التاريخ</th>
              </tr>
            </thead>
            <tbody>
              {(data?.plans || []).map((p) => {
                const m = meta(p.status);
                return (
                  <tr key={p.id} className="border-b border-slate-100">
                    <td className="py-2.5 font-medium text-slate-800">{p.organization_name}</td>
                    <td className="max-w-[280px] truncate py-2.5 text-slate-600">{p.instruction}</td>
                    <td className="py-2.5 text-slate-600">{p.steps_count}</td>
                    <td className="py-2.5">{p.needs_approval ? <span className="text-amber-600">{p.needs_approval}</span> : <span className="text-slate-400">—</span>}</td>
                    <td className="py-2.5"><ABadge tone={m.tone}>{m.label}</ABadge></td>
                    <td className="py-2.5 text-slate-500">{p.created_by || '—'}</td>
                    <td className="py-2.5 text-slate-500">{new Date(p.created_at).toLocaleDateString('ar-SA')}</td>
                  </tr>
                );
              })}
              {!(data?.plans || []).length && (
                <tr><td colSpan={7} className="py-8 text-center text-slate-400">لا خطط بعد — تُنشأ من صفحة «المساعد اللوجستي» في تطبيق العملاء</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </ACard>

      <div className="grid gap-5 lg:grid-cols-2">
        {/* سجل التنفيذ */}
        <ACard>
          <ACardHeader title="سجل التنفيذ الفعلي" subtitle="نتيجة كل محاولة كما حدثت — لا تزيين" icon={<Cpu className="h-4 w-4" />} />
          <div className="max-h-96 overflow-auto divide-y divide-slate-100">
            {(data?.executions || []).slice(0, 25).map((e) => {
              const m = meta(e.status);
              return (
                <div key={e.id} className="flex items-center justify-between gap-3 px-5 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-[11.5px] font-medium text-slate-800" dir="auto">{e.extension_code}.{e.tool_name}</p>
                    <p className="text-[10px] text-slate-500">{new Date(e.created_at).toLocaleString('ar-SA')} · {e.attempted_by || '—'} · {e.duration_ms ?? 0}ms</p>
                    {e.error && <p className="truncate text-[9.5px] text-rose-500">{e.error}</p>}
                  </div>
                  <ABadge tone={m.tone}>{m.label}</ABadge>
                </div>
              );
            })}
            {!(data?.executions || []).length && <p className="px-5 py-8 text-center text-[11.5px] text-slate-400">لا محاولات بعد</p>}
          </div>
        </ACard>

        {/* قرارات الموافقة */}
        <ACard>
          <ACardHeader title="قرارات الموافقة البشرية" subtitle="من وافق/رفض ومتى — لا موافقة افتراضية" icon={<ShieldCheck className="h-4 w-4" />} />
          <div className="max-h-96 overflow-auto divide-y divide-slate-100">
            {(data?.approvals || []).map((a) => (
              <div key={a.id} className="flex items-center justify-between gap-3 px-5 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-[11.5px] font-medium text-slate-800">خطوة {a.step_index + 1} · خطة {(a.plan_id || '').slice(0, 8)}</p>
                  <p className="text-[10px] text-slate-500">{a.decided_by || '—'} · {new Date(a.created_at).toLocaleString('ar-SA')}</p>
                  {a.note && <p className="truncate text-[9.5px] text-slate-400">«{a.note}»</p>}
                </div>
                <ABadge tone={a.decision === 'approved' ? 'emerald' : 'rose'}>
                  {a.decision === 'approved' ? <CheckCircle2 className="me-1 inline h-3 w-3" /> : <XCircle className="me-1 inline h-3 w-3" />}
                  {a.decision === 'approved' ? 'موافقة' : 'رفض'}
                </ABadge>
              </div>
            ))}
            {!(data?.approvals || []).length && <p className="px-5 py-8 text-center text-[11.5px] text-slate-400">لا قرارات بعد</p>}
          </div>
        </ACard>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-[11px] text-slate-600">
        <span className="flex items-center gap-1.5"><Clock className="h-3.5 w-3.5 text-slate-400" />متوسط زمن التنفيذ: {diag.avg_duration_ms ?? 0}ms · الأطول: {diag.max_duration_ms ?? 0}ms</span>
        <span className="flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5 text-amber-500" />{diag.note || ''}</span>
      </div>
    </div>
  );
}
