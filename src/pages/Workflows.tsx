import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, CheckCircle2, GitBranch, Loader2, Pencil, Play, Plus, Trash2, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { Button, Input, Modal, Select, Skeleton, Textarea } from '../components/ui';
import { ErrorState, PageHeader } from '../components/bits';

/* مسارات العمل (P2) — تعريف خطوات، اختبار جاف، وسجل تشغيل */

type StepType = 'say' | 'collect' | 'condition' | 'action' | 'transfer' | 'end';

interface WorkflowStep {
  id: string;
  type: StepType;
  label?: string;
  message?: string;
  variable?: string;
  prompt?: string;
  operator?: string;
  value?: string;
  on_true?: string;
  on_false?: string;
  action?: string;
  save_as?: string;
  reason?: string;
  outcome?: string;
  next?: string;
}

interface WorkflowRow {
  id: string;
  name: string;
  description: string | null;
  trigger: string;
  status: string;
  agent_id: string | null;
  workspace_id: string | null;
  definition: { steps: WorkflowStep[] };
  created_by: string | null;
  created_at: string;
  updated_at?: string;
}

interface WorkflowRun {
  id: string;
  workflow_id: string;
  status: string;
  trigger: string;
  is_test: boolean;
  steps: { id: string; type: string; message?: string; prompt?: string; action?: string; matched?: boolean; error?: string }[];
  input: Record<string, unknown>;
  output: { message?: string | null; outcome?: string } | null;
  error: string | null;
  duration_ms: number | null;
  started_at: string;
}

interface DraftStep {
  type: StepType;
  label: string;
  message: string;
  variable: string;
  operator: string;
  value: string;
  on_true: string;
  on_false: string;
  action: string;
  save_as: string;
  reason: string;
  outcome: string;
}

const TRIGGER_LABELS: Record<string, string> = {
  manual: 'تشغيل يدوي / اختبار',
  inbound_call: 'مكالمة واردة',
  whatsapp_message: 'رسالة واتساب',
  widget: 'ودجت الموقع',
  schedule: 'مجدول',
};

const STATUS_LABELS: Record<string, string> = { draft: 'مسودة', active: 'نشط', archived: 'مؤرشف' };

const STEP_TYPE_LABELS: Record<StepType, string> = {
  say: 'قول رسالة',
  collect: 'سؤال وجمع قيمة',
  condition: 'شرط / تفرع',
  action: 'تنفيذ إجراء (أداة)',
  transfer: 'تحويل لموظف',
  end: 'إنهاء',
};

const OPERATORS = [
  { id: 'equals', label: 'يساوي' },
  { id: 'not_equals', label: 'لا يساوي' },
  { id: 'contains', label: 'يحتوي' },
  { id: 'exists', label: 'موجود' },
  { id: 'gt', label: 'أكبر من' },
  { id: 'lt', label: 'أصغر من' },
];

function emptyStep(type: StepType = 'say'): DraftStep {
  return {
    type, label: '', message: '', variable: '', operator: 'equals', value: '',
    on_true: '', on_false: '', action: '', save_as: '', reason: '', outcome: 'completed',
  };
}

function draftFromWorkflow(wf: WorkflowRow): DraftStep[] {
  const steps = Array.isArray(wf.definition?.steps) ? wf.definition.steps : [];
  return steps.map((s) => ({
    type: (s.type || 'say') as StepType,
    label: s.label || '',
    message: s.message || '',
    variable: s.variable || '',
    operator: s.operator || 'equals',
    value: s.value != null ? String(s.value) : '',
    on_true: s.on_true || '',
    on_false: s.on_false || '',
    action: s.action || '',
    save_as: s.save_as || '',
    reason: s.reason || '',
    outcome: s.outcome || 'completed',
  }));
}

/** يحوّل الخطوات المرتبة في الواجهة إلى تعريف المحرك (id ثابتة + next تلقائي). */
function buildDefinition(drafts: DraftStep[]) {
  const ids = drafts.map((_, i) => `s${i + 1}`);
  const steps = drafts.map((d, i) => {
    const id = ids[i];
    const nextId = i < drafts.length - 1 ? ids[i + 1] : null;
    if (d.type === 'say') return { id, type: d.type, label: d.label.trim() || undefined, message: d.message.trim() || d.label.trim(), ...(nextId ? { next: nextId } : {}) };
    if (d.type === 'collect') return { id, type: d.type, label: d.label.trim() || undefined, variable: d.variable.trim(), prompt: d.message.trim() || d.label.trim() || undefined, ...(nextId ? { next: nextId } : {}) };
    if (d.type === 'condition') {
      return {
        id, type: d.type, label: d.label.trim() || undefined, variable: d.variable.trim(),
        operator: d.operator, value: d.operator === 'exists' ? undefined : d.value,
        on_true: d.on_true || nextId || undefined, on_false: d.on_false || undefined,
      };
    }
    if (d.type === 'action') return { id, type: d.type, label: d.label.trim() || undefined, action: d.action.trim(), save_as: d.save_as.trim() || undefined, ...(nextId ? { next: nextId } : {}) };
    if (d.type === 'transfer') return { id, type: d.type, label: d.label.trim() || undefined, reason: d.reason.trim() || d.label.trim() || undefined };
    return { id, type: 'end', label: d.label.trim() || undefined, message: d.message.trim() || undefined, outcome: d.outcome || 'completed' };
  });
  return { steps };
}

function statusTone(status: string) {
  if (status === 'active' || status === 'completed') return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400';
  if (status === 'failed') return 'border-red-500/30 bg-red-500/10 text-red-400';
  if (status === 'waiting' || status === 'transferred') return 'border-amber-400/30 bg-amber-400/10 text-amber-500';
  return 'border-line bg-surface text-text-muted';
}

interface StepTrace {
  id: string;
  type: string;
  label?: string | null;
  message?: string;
  prompt?: string;
  action?: string;
  matched?: boolean;
  error?: string;
}

function TraceLine({ step }: { step: StepTrace }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-line bg-secondary/30 px-3 py-2 text-[11.5px]">
      <span className="mt-0.5 shrink-0 rounded bg-surface px-1.5 py-0.5 font-mono text-[10px] text-text-muted">{step.id}</span>
      <div className="min-w-0 flex-1 text-text-secondary">
        <span className="font-semibold text-text-main">{STEP_TYPE_LABELS[step.type as StepType] || step.type}</span>
        {step.message && <p className="mt-0.5 leading-5">«{step.message}»</p>}
        {step.prompt && <p className="mt-0.5 leading-5">يسأل: «{step.prompt}»</p>}
        {step.action && <p className="mt-0.5 leading-5">الإجراء: {step.action}</p>}
        {typeof step.matched === 'boolean' && <p className="mt-0.5 leading-5">النتيجة: {step.matched ? 'تحقق الشرط' : 'لم يتحقق'}</p>}
        {step.error && <p className="mt-0.5 leading-5 text-red-400">{step.error}</p>}
      </div>
    </div>
  );
}

export default function Workflows() {
  const { activeOrg } = useOrg();
  const orgId = activeOrg?.id || null;
  const qc = useQueryClient();

  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<WorkflowRow | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [trigger, setTrigger] = useState('manual');
  const [agentId, setAgentId] = useState('');
  const [status, setStatus] = useState('draft');
  const [drafts, setDrafts] = useState<DraftStep[]>([emptyStep('say'), emptyStep('end')]);
  const [error, setError] = useState<string | null>(null);

  const [testing, setTesting] = useState<WorkflowRow | null>(null);
  const [testInput, setTestInput] = useState('{}');
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    result: { status: string; steps: StepTrace[]; waiting_for?: string; prompt?: string; output?: { message?: string | null; outcome?: string } | null; error?: string };
    persisted?: boolean;
  } | null>(null);

  const { data, isLoading, error: loadError, refetch } = useQuery<{
    workflows: WorkflowRow[];
    runs: WorkflowRun[];
    migration_required?: boolean;
    can_manage?: boolean;
  }>({
    queryKey: ['workflows', orgId],
    queryFn: () => api('/api/workflows', { orgId }),
    enabled: Boolean(orgId),
  });

  const { data: agentsData } = useQuery<{ agents: { id: string; name: string }[] }>({
    queryKey: ['agents', orgId],
    queryFn: () => api('/api/agents', { orgId }),
    enabled: Boolean(orgId),
  });
  const agents = agentsData?.agents || [];

  const agentName = useMemo(() => {
    const map: Record<string, string> = {};
    for (const a of agents) map[a.id] = a.name;
    return map;
  }, [agents]);

  const saveMutation = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), description: description.trim() || null, trigger, agent_id: agentId || null, status, definition: buildDefinition(drafts) };
      return editing
        ? api<WorkflowRow>(`/api/workflows?id=${editing.id}`, { method: 'PUT', orgId, body })
        : api<WorkflowRow>('/api/workflows', { method: 'POST', orgId, body });
    },
    onSuccess: () => {
      setEditorOpen(false);
      setEditing(null);
      setError(null);
      qc.invalidateQueries({ queryKey: ['workflows'] });
      refetch();
    },
    onError: (err) => setError((err as Error)?.message || 'تعذر حفظ سير العمل'),
  });

  const archiveMutation = useMutation({
    mutationFn: (id: string) => api(`/api/workflows?id=${id}`, { method: 'DELETE', orgId }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['workflows'] });
      refetch();
    },
  });

  const runMutation = useMutation({
    mutationFn: (input: Record<string, unknown>) =>
      api<{ ok: boolean; result: { status: string; steps: StepTrace[]; waiting_for?: string; prompt?: string; output?: { message?: string | null; outcome?: string } | null; error?: string }; persisted?: boolean }>(
        '/api/workflows',
        { method: 'POST', orgId, body: { action: 'run', id: testing?.id, input } },
      ),
    onSuccess: (res) => {
      setTestResult(res);
      qc.invalidateQueries({ queryKey: ['workflows'] });
    },
    onError: (err) => setTestResult({ ok: false, result: { status: 'failed', steps: [], error: (err as Error)?.message || 'تعذر تشغيل الاختبار' } }),
  });

  const workflows = data?.workflows || [];
  const runs = data?.runs || [];
  const workflowNames = useMemo(() => {
    const map: Record<string, string> = {};
    for (const w of workflows) map[w.id] = w.name;
    return map;
  }, [workflows]);

  const openCreate = () => {
    setEditing(null);
    setName('');
    setDescription('');
    setTrigger('manual');
    setAgentId('');
    setStatus('draft');
    setDrafts([emptyStep('say'), emptyStep('end')]);
    setError(null);
    setEditorOpen(true);
  };

  const openEdit = (wf: WorkflowRow) => {
    setEditing(wf);
    setName(wf.name);
    setDescription(wf.description || '');
    setTrigger(wf.trigger || 'manual');
    setAgentId(wf.agent_id || '');
    setStatus(wf.status === 'archived' ? 'draft' : wf.status || 'draft');
    const loaded = draftFromWorkflow(wf);
    setDrafts(loaded.length ? loaded : [emptyStep('say'), emptyStep('end')]);
    setError(null);
    setEditorOpen(true);
  };

  const openTest = (wf: WorkflowRow) => {
    setTesting(wf);
    setTestInput('{}');
    setTestResult(null);
  };

  const updateDraft = (index: number, patch: Partial<DraftStep>) => {
    setDrafts((prev) => prev.map((d, i) => (i === index ? { ...d, ...patch } : d)));
  };

  if (isLoading) {
    return (
      <div className="space-y-4">
        <PageHeader title="مسارات العمل" description="خطوات موجهة للوكيل: اسأل، افحص، نفّذ، حوّل" />
        <Skeleton className="h-28 rounded-2xl" />
        <Skeleton className="h-28 rounded-2xl" />
      </div>
    );
  }

  if (loadError) {
    return <ErrorState message="تعذر تحميل مسارات العمل" onRetry={() => refetch()} />;
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="مسارات العمل"
        description="صفّ خطوات موجهة لوكيلك: رسالة، سؤال وجمع قيمة، شرط، إجراء أداة، تحويل بشري — واختبرها قبل التفعيل."
        actions={
          data?.can_manage && !data?.migration_required ? (
            <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={openCreate}>سير عمل جديد</Button>
          ) : undefined
        }
      />

      {data?.migration_required && (
        <p className="rounded-xl border border-amber-400/30 bg-amber-400/[0.06] px-3.5 py-2.5 text-[11.5px] leading-6 text-amber-500">
          مسارات العمل تحتاج تطبيق migration 0016_workflows.sql على قاعدة البيانات أولاً.
        </p>
      )}

      {!data?.migration_required && workflows.length === 0 && (
        <div className="rounded-2xl border border-line bg-surface p-6 text-center">
          <GitBranch className="mx-auto h-6 w-6 text-text-muted" />
          <p className="mt-2 text-[13px] font-semibold text-text-main">لا توجد مسارات عمل بعد</p>
          <p className="mt-1 text-[11.5px] text-text-secondary">أنشئ مساراً واختبره — يُحقن ملخص المسارات النشطة في تعليمات الوكيل تلقائياً.</p>
        </div>
      )}

      <div className="space-y-3">
        {workflows.map((wf) => {
          const steps = Array.isArray(wf.definition?.steps) ? wf.definition.steps : [];
          return (
            <div key={wf.id} className="rounded-2xl border border-line bg-surface p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-[13.5px] font-bold text-text-main">{wf.name}</p>
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] ${statusTone(wf.status)}`}>{STATUS_LABELS[wf.status] || wf.status}</span>
                    <span className="rounded-full border border-line bg-secondary/40 px-2 py-0.5 text-[10px] text-text-secondary">{TRIGGER_LABELS[wf.trigger] || wf.trigger}</span>
                    {wf.agent_id && <span className="text-[10.5px] text-text-muted">الوكيل: {agentName[wf.agent_id] || wf.agent_id.slice(0, 8)}</span>}
                  </div>
                  {wf.description && <p className="mt-1 text-[11.5px] leading-6 text-text-secondary">{wf.description}</p>}
                  <p className="mt-1.5 text-[10.5px] text-text-muted">
                    {steps.length} خطوة: {steps.slice(0, 6).map((s) => s.label || STEP_TYPE_LABELS[s.type] || s.type).join(' ← ')}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="sm" icon={<Play className="h-3.5 w-3.5" />} onClick={() => openTest(wf)}>اختبار</Button>
                  {data?.can_manage && wf.status !== 'archived' && (
                    <>
                      <Button variant="ghost" size="sm" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => openEdit(wf)}>تعديل</Button>
                      <Button variant="ghost" size="sm" icon={<Archive className="h-3.5 w-3.5" />} loading={archiveMutation.isPending} onClick={() => archiveMutation.mutate(wf.id)}>أرشفة</Button>
                    </>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {runs.length > 0 && (
        <div className="rounded-2xl border border-line bg-surface p-4">
          <p className="text-[13px] font-bold text-text-main">آخر عمليات التشغيل</p>
          <div className="mt-3 space-y-2">
            {runs.slice(0, 10).map((run) => (
              <div key={run.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-secondary/30 px-3 py-2 text-[11px]">
                <div className="min-w-0">
                  <span className="font-semibold text-text-main">{workflowNames[run.workflow_id] || 'سير عمل'}</span>
                  <span className="mx-1.5 text-text-muted">—</span>
                  <span className="text-text-secondary">{run.is_test ? 'اختبار' : TRIGGER_LABELS[run.trigger] || run.trigger}</span>
                  {run.error && <p className="mt-0.5 text-red-400">{run.error}</p>}
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-text-muted">{run.steps?.length || 0} خطوة</span>
                  <span className={`rounded-full border px-2 py-0.5 text-[10px] ${statusTone(run.status)}`}>
                    {run.status === 'completed' ? 'اكتمل' : run.status === 'waiting' ? 'بانتظار قيمة' : run.status === 'transferred' ? 'محوّل' : 'فشل'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* محرر سير العمل */}
      <Modal
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        wide
        title={editing ? `تعديل: ${editing.name}` : 'سير عمل جديد'}
        subtitle="الخطوات تنفَّذ بالترتيب. الشرط يتفرع حسب قيمة متغير، والإجراء يُحاكى في الاختبار ولا يمس بيانات حقيقية."
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-text-secondary">اسم سير العمل</label>
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="مثال: حجز موعد جديد" />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-text-secondary">المشغّل</label>
              <Select value={trigger} onChange={(e) => setTrigger(e.target.value)}>
                {Object.entries(TRIGGER_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </Select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-text-secondary">الوكيل (اختياري)</label>
              <Select value={agentId} onChange={(e) => setAgentId(e.target.value)}>
                <option value="">كل وكلاء الشركة</option>
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Select>
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-text-secondary">الحالة</label>
              <Select value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="draft">مسودة (لا تُحقن في التعليمات)</option>
                <option value="active">نشط (يُحقن ملخصه في تعليمات الوكيل)</option>
              </Select>
            </div>
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-text-secondary">الوصف</label>
            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="متى يُستخدم هذا المسار؟" />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-[12px] font-bold text-text-main">الخطوات ({drafts.length})</p>
              <div className="flex gap-1.5">
                <Button variant="outline" size="sm" icon={<Plus className="h-3 w-3" />} onClick={() => setDrafts((p) => [...p, emptyStep('say')])}>خطوة</Button>
                <Button variant="ghost" size="sm" icon={<Plus className="h-3 w-3" />} onClick={() => setDrafts((p) => [...p, emptyStep('end')])}>إنهاء</Button>
              </div>
            </div>
            {drafts.map((d, i) => {
              const otherIds = drafts.map((_, idx) => ({ id: `s${idx + 1}`, label: `s${idx + 1}: ${drafts[idx].label || STEP_TYPE_LABELS[drafts[idx].type]}` }));
              return (
                <div key={i} className="rounded-xl border border-line bg-secondary/20 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[10.5px] text-text-muted">s{i + 1}</span>
                    <div className="flex items-center gap-2">
                      <Select value={d.type} onChange={(e) => updateDraft(i, { type: e.target.value as StepType })} className="w-44 text-[11.5px]">
                        {Object.entries(STEP_TYPE_LABELS).map(([type, label]) => <option key={type} value={type}>{label}</option>)}
                      </Select>
                      <Button variant="ghost" size="sm" onClick={() => setDrafts((p) => p.filter((_, idx) => idx !== i))} aria-label="حذف الخطوة" icon={<Trash2 className="h-3.5 w-3.5" />} />
                    </div>
                  </div>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    <Input value={d.label} onChange={(e) => updateDraft(i, { label: e.target.value })} placeholder="اسم الخطوة (يظهر في الملخص)" className="text-[11.5px]" />
                    {d.type === 'say' && (
                      <Input value={d.message} onChange={(e) => updateDraft(i, { message: e.target.value })} placeholder="النص: مرحباً {{name}}" className="text-[11.5px]" />
                    )}
                    {d.type === 'collect' && (
                      <>
                        <Input value={d.variable} onChange={(e) => updateDraft(i, { variable: e.target.value })} placeholder="اسم المتغير (مثال: name)" className="text-[11.5px]" />
                        <Input value={d.message} onChange={(e) => updateDraft(i, { message: e.target.value })} placeholder="السؤال للمتصل" className="text-[11.5px]" />
                      </>
                    )}
                    {d.type === 'condition' && (
                      <>
                        <Input value={d.variable} onChange={(e) => updateDraft(i, { variable: e.target.value })} placeholder="المتغير المفحوص" className="text-[11.5px]" />
                        <div className="grid grid-cols-2 gap-2">
                          <Select value={d.operator} onChange={(e) => updateDraft(i, { operator: e.target.value })} className="text-[11.5px]">
                            {OPERATORS.map((op) => <option key={op.id} value={op.id}>{op.label}</option>)}
                          </Select>
                          <Input value={d.value} onChange={(e) => updateDraft(i, { value: e.target.value })} placeholder="القيمة" className="text-[11.5px]" />
                        </div>
                        <Select value={d.on_true} onChange={(e) => updateDraft(i, { on_true: e.target.value })} className="text-[11.5px]">
                          <option value="">إذا تحقق → الخطوة التالية</option>
                          {otherIds.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                        </Select>
                        <Select value={d.on_false} onChange={(e) => updateDraft(i, { on_false: e.target.value })} className="text-[11.5px]">
                          <option value="">إذا لم يتحقق → إنهاء</option>
                          {otherIds.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                        </Select>
                      </>
                    )}
                    {d.type === 'action' && (
                      <>
                        <Input value={d.action} onChange={(e) => updateDraft(i, { action: e.target.value })} placeholder="اسم الإجراء (مثال: book_appointment)" className="text-[11.5px]" />
                        <Input value={d.save_as} onChange={(e) => updateDraft(i, { save_as: e.target.value })} placeholder="حفظ النتيجة في متغير (اختياري)" className="text-[11.5px]" />
                      </>
                    )}
                    {d.type === 'transfer' && (
                      <Input value={d.reason} onChange={(e) => updateDraft(i, { reason: e.target.value })} placeholder="سبب التحويل" className="text-[11.5px]" />
                    )}
                    {d.type === 'end' && (
                      <Input value={d.message} onChange={(e) => updateDraft(i, { message: e.target.value })} placeholder="رسالة الختام (اختياري)" className="text-[11.5px]" />
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {error && <p className="text-[11.5px] text-red-400">{error}</p>}
          <div className="flex justify-end gap-2 border-t border-line/60 pt-3">
            <Button variant="ghost" size="sm" onClick={() => setEditorOpen(false)}>إلغاء</Button>
            <Button size="sm" loading={saveMutation.isPending} disabled={name.trim().length < 2 || drafts.length === 0} onClick={() => saveMutation.mutate()}>
              {editing ? 'حفظ التعديلات' : 'إنشاء سير العمل'}
            </Button>
          </div>
        </div>
      </Modal>

      {/* اختبار جاف */}
      <Modal
        open={Boolean(testing)}
        onClose={() => setTesting(null)}
        wide
        title={testing ? `اختبار: ${testing.name}` : ''}
        subtitle="أدخل قيماً تجريبية للمتغيرات — التنفيذ هنا محاكاة (dry run) ولا يمس بيانات حقيقية."
      >
        {testing && (
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-text-secondary">المدخلات (JSON للمتغيرات مثل name وreason)</label>
              <Textarea rows={4} dir="ltr" value={testInput} onChange={(e) => setTestInput(e.target.value)} className="font-mono text-[11.5px]" />
            </div>
            {testResult && (
              <div className={`rounded-xl border p-3.5 ${testResult.ok ? 'border-emerald-500/30 bg-emerald-500/[0.06]' : 'border-red-500/30 bg-red-500/[0.06]'}`}>
                <div className="flex items-center gap-2 text-[12px] font-bold">
                  {testResult.ok ? <CheckCircle2 className="h-4 w-4 text-emerald-400" /> : <XCircle className="h-4 w-4 text-red-400" />}
                  <span className="text-text-main">
                    {testResult.result.status === 'completed' ? 'اكتمل التنفيذ'
                      : testResult.result.status === 'waiting' ? `بانتظار قيمة: ${testResult.result.waiting_for}`
                      : testResult.result.status === 'transferred' ? 'سيحوّل لموظف بشري'
                      : 'فشل التنفيذ'}
                  </span>
                </div>
                {testResult.result.error && <p className="mt-1 text-[11.5px] text-red-400">{testResult.result.error}</p>}
                {testResult.result.output?.message && <p className="mt-1 text-[11.5px] text-text-secondary">النتيجة: «{testResult.result.output.message}»</p>}
                {testResult.result.steps?.length > 0 && (
                  <div className="mt-2.5 space-y-1.5">
                    {testResult.result.steps.map((s, i) => <TraceLine key={`${s.id}-${i}`} step={s} />)}
                  </div>
                )}
              </div>
            )}
            <div className="flex justify-end gap-2 border-t border-line/60 pt-3">
              <Button variant="ghost" size="sm" onClick={() => setTesting(null)}>إغلاق</Button>
              <Button
                size="sm"
                icon={runMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                loading={runMutation.isPending}
                onClick={() => {
                  let parsed: Record<string, unknown> = {};
                  try {
                    const val = JSON.parse(testInput || '{}');
                    parsed = val && typeof val === 'object' && !Array.isArray(val) ? val : {};
                  } catch {
                    setTestResult({ ok: false, result: { status: 'failed', steps: [], error: 'المدخلات ليست JSON صالحاً' } });
                    return;
                  }
                  runMutation.mutate(parsed);
                }}
              >
                تشغيل الاختبار
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
