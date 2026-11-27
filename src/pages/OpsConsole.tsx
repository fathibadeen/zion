import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import {
  AlertTriangle, CheckCircle2, Clock, Loader2, Play, ScrollText, ShieldCheck, Sparkles, Timer, Wand2, XCircle,
} from 'lucide-react';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { useAuth } from '../contexts/AuthContext';
import { Badge, Button, Card, CardHeader, Skeleton } from '../components/ui';
import { ErrorState, PageHeader } from '../components/bits';

/* المساعد اللوجستي — تعليمات الموظفين → خطة → موافقة → تنفيذ → سجل فعلي */

interface PlanStep {
  index: number; title: string; extension_code: string; tool_name: string;
  inputs: Record<string, unknown>; missing_fields: string[];
  risk: 'safe' | 'confirmation' | 'approval'; risk_reason: string;
  requires_approval: boolean; status: string;
  latest_execution?: { status: string; error: string | null; created_at: string } | null;
  approval?: { decision: string; decided_by: string } | null;
}
interface Plan {
  id: string; instruction: string; status: string; created_by: string | null; created_at: string;
  steps: PlanStep[]; summary: { total: number; ready: number; needs_approval: number; missing_fields: number } | null;
}
interface ExecRow {
  id: string; plan_id: string | null; step_index: number | null; extension_code: string; tool_name: string;
  status: string; duration_ms: number | null; error: string | null; input: Record<string, unknown>;
  output: Record<string, unknown> | null; idempotency_key: string | null; attempted_by: string | null; created_at: string;
}

const RISK_META: Record<string, { label: string; cls: string }> = {
  safe: { label: 'قراءة', cls: 'text-emerald-400 bg-emerald-400/10 border-emerald-400/30' },
  confirmation: { label: 'كتابة داخلية', cls: 'text-sky-400 bg-sky-400/10 border-sky-400/30' },
  approval: { label: 'تتطلب موافقتك', cls: 'text-amber-400 bg-amber-400/10 border-amber-400/30' },
};
const EXEC_META: Record<string, { label: string; cls: string }> = {
  executed: { label: 'نُفذت فعلياً', cls: 'text-emerald-400 bg-emerald-400/10' },
  deduplicated: { label: 'مكرر ممنوع — أُعيدت النتيجة', cls: 'text-sky-400 bg-sky-400/10' },
  awaiting_approval: { label: 'بانتظار موافقة بشرية', cls: 'text-amber-400 bg-amber-400/10' },
  awaiting_credentials: { label: 'بانتظار بيانات اعتماد الربط', cls: 'text-amber-400 bg-amber-400/10' },
  rejected: { label: 'مرفوضة — لم تُنفذ', cls: 'text-red-400 bg-red-400/10' },
  failed: { label: 'فشلت', cls: 'text-red-400 bg-red-400/10' },
  timeout: { label: 'انتهت مهلتها', cls: 'text-red-400 bg-red-400/10' },
  missing_fields: { label: 'حقول ناقصة', cls: 'text-amber-400 bg-amber-400/10' },
  dry_run: { label: 'تمرير آمن (dry-run)', cls: 'text-slate-400 bg-slate-400/10' },
};

export default function OpsConsole() {
  const { activeOrg } = useOrg();
  const { user } = useAuth();
  const qc = useQueryClient();
  const orgId = activeOrg?.id || null;
  const [instruction, setInstruction] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const { data, isLoading, error } = useQuery<{ plans: Plan[] }>({
    queryKey: ['ops-plans', orgId],
    queryFn: () => api('/api/ops/plans', { orgId }),
    enabled: !!orgId,
  });
  const { data: logsData } = useQuery<{ executions: ExecRow[]; diagnostics: Record<string, unknown> }>({
    queryKey: ['ops-executions', orgId],
    queryFn: () => api('/api/ops/executions', { orgId }),
    enabled: !!orgId,
  });

  const refresh = () => { qc.invalidateQueries({ queryKey: ['ops-plans'] }); qc.invalidateQueries({ queryKey: ['ops-executions'] }); };

  const planMutation = useMutation({
    mutationFn: (text: string) => api<{ ok: boolean; message: string; plan_id?: string; plan?: { steps: PlanStep[] } }>('/api/ops/plans', { method: 'POST', body: { instruction: text }, orgId }),
    onSuccess: (r) => { setMessage(r.message); setInstruction(''); refresh(); },
    onError: (e: Error) => setMessage(e.message),
  });

  const executeMutation = useMutation({
    mutationFn: (input: { plan_id: string; dry_run?: boolean }) =>
      api<{ message: string; summary: Record<string, number> }>('/api/ops/execute', { method: 'POST', body: input, orgId }),
    onSuccess: (r) => { setMessage(r.message); refresh(); },
    onError: (e: Error) => setMessage(e.message),
  });

  const approveMutation = useMutation({
    mutationFn: (input: { plan_id: string; step_index: number; decision: 'approved' | 'rejected' }) =>
      api<{ message: string; status: string }>('/api/ops/approve', { method: 'POST', body: input, orgId }),
    onSuccess: (r) => { setMessage(r.message); refresh(); },
    onError: (e: Error) => setMessage(e.message),
  });

  if (isLoading) {
    return <div className="space-y-4"><PageHeader title="المساعد اللوجستي" description="تعليماتك → خطة → تنفيذ" /><Skeleton className="h-72" /></div>;
  }
  if (error) return <ErrorState message="تعذر تحميل خطط العمليات" />;

  const plans = data?.plans || [];
  const diag = (logsData?.diagnostics || {}) as { total?: number; by_status?: Record<string, number>; avg_duration_ms?: number; timeouts?: number; deduped?: number; human_gates?: number; note?: string };

  return (
    <div className="space-y-6">
      <PageHeader
        title="المساعد اللوجستي — الذكاء والتنفيذ"
        description="اكتب تعليمك بالعربية، يبني المحرك خطة عمليات من إضافاتك المفعّلة، والعمليات الحساسة لا تُنفذ إلا بموافقتك — والسجل يكتب النتيجة الفعلية."
      />

      {message && (
        <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} className="rounded-xl border border-accent/30 bg-accent/10 px-4 py-3 text-[12.5px] text-text-secondary">{message}</motion.div>
      )}

      {/* صندوق التعليمات */}
      <Card>
        <CardHeader title="تعليم جديد" subtitle="مثال: جهّز لي حجز موعد غداً الساعة 10:30 باسم سعد وجواله 0551234567، وأصدر فاتورة بـ500 ريال" icon={<Wand2 className="h-4 w-4" />} />
        <div className="p-5 pt-0">
          <textarea
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            rows={3}
            dir="rtl"
            placeholder="اكتب تعليمك… (الأدوات المتاحة تُحدد من الإضافات المفعّلة فقط)"
            className="w-full rounded-xl border border-line bg-surface px-3.5 py-2.5 text-[13px] text-text-main outline-none focus:border-accent/60"
          />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button onClick={() => planMutation.mutate(instruction)} disabled={!instruction.trim() || planMutation.isPending}
              icon={planMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}>
              ابنِ خطة العمليات
            </Button>
            <span className="text-[10.5px] text-text-muted">لا تُنفذ أي عملية هنا — فقط بناء الخطة ومراجعتها.</span>
          </div>
        </div>
      </Card>

      {/* الخطط */}
      <div className="space-y-4">
        {plans.map((p) => {
          const steps = p.steps || [];
          const needsExec = ['ready', 'missing_fields'].includes(p.status) || steps.some((s) => !s.latest_execution);
          return (
            <motion.div key={p.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }}>
              <Card>
                <CardHeader
                  title={p.instruction.slice(0, 90)}
                  subtitle={`${new Date(p.created_at).toLocaleString('ar-SA')} · ${p.created_by || ''}`}
                  icon={<ScrollText className="h-4 w-4" />}
                  action={
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={p.status === 'executed' ? 'success' : p.status === 'awaiting_approval' ? 'warning' : 'default'}>{p.status}</Badge>
                      {needsExec && (
                        <>
                          <Button size="sm" variant="outline" disabled={executeMutation.isPending}
                            onClick={() => executeMutation.mutate({ plan_id: p.id, dry_run: true })}
                            icon={<ShieldCheck className="h-3.5 w-3.5" />}>تمرير آمن</Button>
                          <Button size="sm" disabled={executeMutation.isPending}
                            onClick={() => executeMutation.mutate({ plan_id: p.id })}
                            icon={executeMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}>تنفيذ الجاهز</Button>
                        </>
                      )}
                    </div>
                  }
                />
                <div className="divide-y divide-line/60">
                  {steps.map((s) => {
                    const exec = s.latest_execution;
                    const execMeta = exec ? EXEC_META[exec.status] : null;
                    const risk = RISK_META[s.risk] || RISK_META.confirmation;
                    return (
                      <div key={s.index} className="flex flex-wrap items-start justify-between gap-3 px-5 py-3.5">
                        <div className="min-w-0 flex-1">
                          <p className="text-[12.5px] font-semibold text-text-main">{s.index + 1}. {s.title}</p>
                          <p className="mt-0.5 text-[10.5px] text-text-muted">{s.risk_reason}</p>
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            <span className={`rounded-full border px-2 py-0.5 text-[9.5px] font-medium ${risk.cls}`}>{risk.label}</span>
                            {Object.entries(s.inputs || {}).map(([k, v]) => (
                              <span key={k} className="rounded-full border border-line bg-secondary/40 px-2 py-0.5 text-[9.5px] text-text-secondary" dir="auto">{k}={String(v)}</span>
                            ))}
                            {s.missing_fields.map((f) => (
                              <span key={f} className="rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-0.5 text-[9.5px] text-amber-400">ينقص: {f}</span>
                            ))}
                          </div>
                          {exec && (
                            <p className={`mt-1.5 inline-flex items-center gap-1.5 rounded-lg px-2 py-0.5 text-[9.5px] ${execMeta?.cls || 'bg-secondary text-text-secondary'}`}>
                              {exec.status === 'executed' ? <CheckCircle2 className="h-3 w-3" /> : exec.status === 'rejected' ? <XCircle className="h-3 w-3" /> : exec.status === 'timeout' ? <Timer className="h-3 w-3" /> : exec.status === 'awaiting_approval' ? <ShieldCheck className="h-3 w-3" /> : <Clock className="h-3 w-3" />}
                              {execMeta?.label || exec.status}{exec.error ? ` — ${exec.error.slice(0, 60)}` : ''}
                            </p>
                          )}
                        </div>
                        {s.requires_approval && !exec && (
                          <div className="flex gap-2">
                            <Button size="sm" disabled={approveMutation.isPending}
                              onClick={() => approveMutation.mutate({ plan_id: p.id, step_index: s.index, decision: 'approved' })}
                              icon={approveMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}>
                              موافقة وتنفيذ
                            </Button>
                            <Button size="sm" variant="ghost" className="text-red-300"
                              onClick={() => approveMutation.mutate({ plan_id: p.id, step_index: s.index, decision: 'rejected' })}>
                              رفض
                            </Button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {!steps.length && <p className="px-5 py-4 text-[11.5px] text-text-muted">لم تُبنَ أي خطوة لهذا التعليم — السجل يوضح السبب.</p>}
                </div>
              </Card>
            </motion.div>
          );
        })}
      </div>

      {/* سجل التنفيذ والتشخيص */}
      <Card>
        <CardHeader
          title="سجل التنفيذ والتشخيص"
          subtitle={diag.note ? String(diag.note) : undefined}
          icon={<ScrollText className="h-4 w-4" />}
        />
        <div className="grid grid-cols-2 gap-3 px-5 sm:grid-cols-4">
          <div className="rounded-xl border border-line bg-secondary/40 px-3 py-2.5 text-center">
            <p className="text-[17px] font-bold text-text-main">{diag.total ?? 0}</p><p className="text-[9.5px] text-text-muted">محاولة مسجّلة</p>
          </div>
          <div className="rounded-xl border border-line bg-secondary/40 px-3 py-2.5 text-center">
            <p className="text-[17px] font-bold text-emerald-400">{diag.by_status?.executed ?? 0}</p><p className="text-[9.5px] text-text-muted">نُفذت فعلياً</p>
          </div>
          <div className="rounded-xl border border-line bg-secondary/40 px-3 py-2.5 text-center">
            <p className="text-[17px] font-bold text-sky-400">{diag.deduped ?? 0}</p><p className="text-[9.5px] text-text-muted">تكرار ممنوع</p>
          </div>
          <div className="rounded-xl border border-line bg-secondary/40 px-3 py-2.5 text-center">
            <p className="text-[17px] font-bold text-amber-400">{diag.human_gates ?? 0}</p><p className="text-[9.5px] text-text-muted">بوابات موافقة</p>
          </div>
        </div>
        <div className="divide-y divide-line/60">
          {(logsData?.executions || []).slice(0, 12).map((e) => (
            <div key={e.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0">
                <p className="text-[12px] font-semibold text-text-main" dir="auto">{e.extension_code}.{e.tool_name}</p>
                <p className="text-[10px] text-text-muted">{new Date(e.created_at).toLocaleString('ar-SA')} · {e.attempted_by || '—'}{e.duration_ms != null ? ` · ${e.duration_ms}ms` : ''}</p>
                {e.error && <p className="text-[9.5px] text-red-400">{e.error.slice(0, 90)}</p>}
              </div>
              <span className={`rounded-full px-2.5 py-0.5 text-[9.5px] font-medium ${EXEC_META[e.status]?.cls || 'bg-secondary text-text-secondary'}`}>{EXEC_META[e.status]?.label || e.status}</span>
            </div>
          ))}
          {!(logsData?.executions || []).length && (
            <p className="px-5 py-6 text-center text-[11.5px] text-text-muted">لا عمليات منفذة بعد — اكتب تعليماً وابنِ خطة.</p>
          )}
        </div>
      </Card>

      <p className="flex items-center gap-1.5 text-[9.5px] text-text-muted">
        <AlertTriangle className="h-3 w-3" />الاختبار على Sandbox حقيقي يتوفر عند إدخال بيانات اعتماد الربط الخارجي — أي ربط غير مضبوط يظهر «بانتظار بيانات الاعتماد» ولا يُدّعى عمله.
      </p>
    </div>
  );
}
