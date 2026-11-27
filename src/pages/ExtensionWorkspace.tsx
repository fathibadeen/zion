import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  CalendarCheck, Check, ChevronLeft, Clock, ExternalLink, Filter, MessageSquareWarning, Package,
  PhoneCall, Plus, RefreshCw, Search, Settings2, ShoppingBag, Star, Ticket, UserPlus, Users, Zap,
} from 'lucide-react';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Button, Card, CardHeader, Field, Input, Modal, Select, Skeleton, Textarea } from '../components/ui';
import { ErrorState, PageHeader, Avatar } from '../components/bits';
import { fmtDateTime, fmtNum, timeAgo } from '../lib/format';
import { cn } from '../lib/utils';

const EXT_ICONS: Record<string, typeof Package> = {
  CalendarCheck, MessageSquareWarning, Ticket, ShoppingBag, UserPlus, PhoneCall, Star, Package,
};

interface WorkspaceData {
  extension: { code: string; name: string; description: string; icon: string; enabled: boolean; external_status: string; external_provider: string | null; requires_external: boolean };
  workspace: {
    title: string; primary_action: { label: string; action: string } | null;
    statuses: string[]; status_labels: Record<string, string>;
    metrics: { key: string; label: string }[];
    fields: { key: string; label: string; type: string; required?: boolean; options?: string[] }[];
    external_note?: string;
  };
  metrics: { key: string; label: string; value: number }[];
  operations: OperationRow[];
  agents: { id: string; name: string; status: string }[];
  agent_performance: Record<string, number>;
  settings: { status: string; config: Record<string, string>; permissions: string[]; agent_id: string | null };
  logs: { id: string; action: string; result: string; detail: any; error_message: string | null; created_at: string; channel: string | null }[];
  my_role: string;
  can_manage: boolean;
  channel_labels: Record<string, string>;
}

interface OperationRow {
  id: string; ref: string; customer_name: string | null; customer_phone: string | null;
  channel: string; channel_label: string; agent_id: string | null; status: string;
  priority: string; subject: string | null; detail: any; notes: string | null;
  assigned_to: string | null; scheduled_at: string | null; created_at: string; updated_at: string;
}

const STATUS_TONES: Record<string, 'brand' | 'amber' | 'slate' | 'teal' | 'red'> = {
  new: 'amber', confirmed: 'brand', completed: 'brand', resolved: 'brand', converted: 'brand',
  processing: 'teal', in_progress: 'teal', contacted: 'teal', qualified: 'teal', assigned: 'teal',
  open: 'amber', waiting: 'slate', escalated: 'red', canceled: 'red', closed: 'slate',
  rescheduled: 'teal', lost: 'slate',
};

export default function ExtensionWorkspace() {
  const [params] = useSearchParams();
  const code = params.get('code') || 'booking';
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [createModal, setCreateModal] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  const { data, isLoading, isError, error, refetch, isFetching } = useQuery<WorkspaceData>({
    queryKey: ['extension-workspace', code, activeOrg?.id],
    queryFn: () => api(`/api/extension-workspace?code=${code}`, { orgId: activeOrg?.id }),
    enabled: Boolean(activeOrg && code),
    refetchInterval: 20000,
  });

  if (isError) {
    const msg = (error as Error).message;
    return (
      <div>
        <PageHeader title="مساحة عمل الإضافة" description="مساحة تشغيلية مستقلة للإضافة المفعّلة" />
        <ErrorState message={msg} onRetry={refetch} />
        {msg.includes('غير مفعّلة') && (
          <Card className="mt-4 p-5 text-center">
            <p className="text-[13px] text-text-muted">فعّل الإضافة من مركز الإضافات لفتح مساحتها</p>
            <Link to="/app/extensions" className="mt-3 inline-block"><Button size="sm">الذهاب لمركز الإضافات</Button></Link>
          </Card>
        )}
      </div>
    );
  }

  const Icon = EXT_ICONS[data?.extension?.icon || ''] || Package;
  const detail = data?.operations.find((o) => o.id === detailId) || null;

  return (
    <div>
      {/* رأس المساحة */}
      <PageHeader
        title={data?.workspace.title || 'مساحة عمل الإضافة'}
        description={data?.extension.description || ''}
        actions={
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" icon={<RefreshCw className={cn('h-3.5 w-3.5', isFetching && 'animate-spin')} />} onClick={() => refetch()}>تحديث</Button>
            {data?.can_manage && (
              <Link to={`/app/extensions?code=${code}`}>
                <Button variant="outline" size="sm" icon={<Settings2 className="h-3.5 w-3.5" />}>إعدادات الإضافة</Button>
              </Link>
            )}
          </div>
        }
      />

      {/* حالة الاتصال والتفعيل */}
      {data && (
        <Card className="mb-4 flex flex-wrap items-center gap-3 p-4">
          <div className="rounded-2xl border border-brand-500/20 bg-brand-500/[0.08] p-2.5 text-brand-400"><Icon className="h-5 w-5" /></div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[14px] font-semibold text-text-main">{data.extension.name}</p>
              <Badge tone={data.extension.enabled ? 'brand' : 'slate'}>{data.extension.enabled ? 'مفعّلة' : 'معطّلة'}</Badge>
              {data.extension.requires_external && (
                <Badge tone={data.extension.external_status === 'connected' ? 'brand' : 'amber'}>
                  {data.extension.external_status === 'connected' ? 'متصل خارجياً' : 'Not Connected'}
                </Badge>
              )}
            </div>
            {data.workspace.external_note && data.extension.external_status !== 'connected' && (
              <p className="mt-1 text-[11px] leading-5 text-amber-300/80">{data.workspace.external_note}</p>
            )}
          </div>
          {data.can_manage && data.workspace.primary_action && (
            <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => setCreateModal(true)}>{data.workspace.primary_action.label}</Button>
          )}
        </Card>
      )}

      {/* الإحصاءات */}
      {isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-20" />)}</div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {(data?.metrics || []).map((m) => (
            <Card key={m.key} className="p-4">
              <p className="text-[11px] text-text-secondary">{m.label}</p>
              <p className="mt-1 font-mono text-[20px] font-semibold text-brand-300">{fmtNum(m.value)}</p>
            </Card>
          ))}
        </div>
      )}

      {/* فلاتر + قائمة العمليات */}
      <Card className="mt-5">
        <CardHeader
          title="العمليات"
          subtitle="بحث وتصفية وتفاصيل وتحديث الحالة — مصدر كل عملية مسجّل (مكالمة، WhatsApp، ويدجت، يدوي، API)"
          icon={<Filter className="h-5 w-5" />}
        />
        <div className="flex flex-wrap items-center gap-3 border-b border-line/60 p-4">
          <div className="relative min-w-48 flex-1">
            <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" />
            <Input className="ps-9" placeholder={code === 'orders' ? 'ابحث برقم الطلب أو العميل…' : 'ابحث بالمرجع أو العميل أو الجوال…'} value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="w-40">
            <option value="">كل الحالات</option>
            {(data?.workspace.statuses || []).map((s) => <option key={s} value={s}>{data?.workspace.status_labels[s]}</option>)}
          </Select>
          <Badge tone="slate">{fmtNum(filtered(data?.operations, search, statusFilter).length)} عملية</Badge>
        </div>

        {isLoading ? (
          <div className="space-y-2 p-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
        ) : filtered(data?.operations, search, statusFilter).length === 0 ? (
          <div className="p-10 text-center">
            <Package className="mx-auto h-8 w-8 text-text-secondary" />
            <p className="mt-3 text-[13px] text-text-secondary">لا توجد عمليات {statusFilter ? 'بهذه الحالة' : 'بعد'}</p>
            <p className="mt-1 text-[11.5px] text-text-secondary">تُسجّل العمليات من مكالمات الوكيل ومحادثاته، أو أضفها يدوياً{data?.can_manage ? ' من زر الإجراء الرئيسي' : ''}</p>
          </div>
        ) : (
          <div className="divide-y divide-line/50">
            {filtered(data?.operations, search, statusFilter).map((op) => {
              const agent = data?.agents.find((a) => a.id === op.agent_id);
              return (
                <button key={op.id} onClick={() => setDetailId(op.id)} className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-start transition hover:bg-secondary/40">
                  <span className="font-mono text-[11.5px] text-glow-300" dir="ltr">{op.ref}</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[13px] text-text-main">{op.customer_name || '—'} {op.customer_phone && <span className="font-mono text-[11px] text-text-secondary" dir="ltr">· {op.customer_phone}</span>}</p>
                    <p className="mt-0.5 truncate text-[11px] text-text-secondary">
                      {op.subject || '—'} · {op.channel_label} {agent && <>· وكيل: {agent.name}</>} · {timeAgo(op.created_at)}
                    </p>
                  </div>
                  {op.priority !== 'normal' && <Badge tone={op.priority === 'urgent' || op.priority === 'high' ? 'red' : 'slate'}>{op.priority === 'urgent' ? 'عاجلة' : op.priority === 'high' ? 'عالية' : op.priority}</Badge>}
                  <Badge tone={STATUS_TONES[op.status] || 'slate'}>{data?.workspace.status_labels[op.status] || op.status}</Badge>
                  {op.scheduled_at && <span className="font-mono text-[10.5px] text-text-secondary">{fmtDateTime(op.scheduled_at)}</span>}
                </button>
              );
            })}
          </div>
        )}
      </Card>

      {/* أداء الوكلاء */}
      {data && Object.keys(data.agent_performance).length > 0 && (
        <Card className="mt-5">
          <CardHeader title="العمليات لكل وكيل" subtitle="عدد الحجوزات والشكاوى والعمليات التي أنشأها كل وكيل — من البيانات الفعلية" icon={<Users className="h-5 w-5" />} />
          <div className="divide-y divide-line/50">
            {Object.entries(data.agent_performance).map(([name, count]) => (
              <div key={name} className="flex items-center gap-3 px-5 py-3">
                <Avatar name={name} size={30} />
                <span className="flex-1 text-[13px] text-text-main">{name}</span>
                <Badge tone="brand">{fmtNum(count)} عملية</Badge>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* إنشاء عملية يدوياً */}
      {createModal && data && (
        <CreateOperation code={code} fields={data.workspace.fields} agents={data.agents} onClose={() => setCreateModal(false)} onCreated={() => { setCreateModal(false); queryClient.invalidateQueries({ queryKey: ['extension-workspace'] }); }} />
      )}

      {/* تفاصيل العملية */}
      {detail && data && (
        <OperationDetail
          op={detail} data={data} onClose={() => setDetailId(null)}
          onUpdated={() => queryClient.invalidateQueries({ queryKey: ['extension-workspace'] })}
        />
      )}
    </div>
  );
}

function filtered(ops: OperationRow[] | undefined, search: string, status: string) {
  return (ops || []).filter((op) => {
    const matchStatus = !status || op.status === status;
    const q = search.trim();
    const matchSearch = !q || [op.ref, op.customer_name, op.customer_phone, op.subject].some((v) => v && String(v).includes(q));
    return matchStatus && matchSearch;
  });
}

/* ------------------------------- إنشاء عملية ------------------------------- */
function CreateOperation({ code, fields, agents, onClose, onCreated }: { code: string; fields: { key: string; label: string; type: string; required?: boolean; options?: string[] }[]; agents: { id: string; name: string }[]; onClose: () => void; onCreated: () => void }) {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const [form, setForm] = useState<Record<string, string>>({});
  const [agentId, setAgentId] = useState('');
  const [channel, setChannel] = useState('manual');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const submit = async () => {
    setFormError(null);
    for (const f of fields) {
      if (f.required && !String(form[f.key] || '').trim()) { setFormError(`الحقل «${f.label}» مطلوب`); return; }
    }
    setBusy(true);
    try {
      await api('/api/extension-workspace', { method: 'POST', orgId: activeOrg?.id, body: { code, action: 'create', data: form, agent_id: agentId || null, channel } });
      push('تمت إضافة العملية', 'success');
      onCreated();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'تعذر الإنشاء');
    } finally { setBusy(false); }
  };

  return (
    <Modal open onClose={onClose} title="إضافة عملية" subtitle="تُسجّل كمصدرها «إجراء يدوي»"
      footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>إلغاء</Button><Button loading={busy} onClick={submit}>إضافة</Button></div>}>
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map((f) => (
          <Field key={f.key} label={f.label} required={f.required}>
            {f.type === 'select' ? (
              <Select value={form[f.key] || ''} onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}>
                {(f.options || []).map((o) => <option key={o} value={o}>{o}</option>)}
              </Select>
            ) : (
              <Input type={f.type === 'datetime' ? 'datetime-local' : 'text'} value={form[f.key] || ''} onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))} />
            )}
          </Field>
        ))}
        <Field label="الوكيل"><Select value={agentId} onChange={(e) => setAgentId(e.target.value)}><option value="">— بدون —</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
        <Field label="المصدر"><Select value={channel} onChange={(e) => setChannel(e.target.value)}>
          <option value="manual">إجراء يدوي</option><option value="phone">مكالمة هاتفية</option>
          <option value="whatsapp">WhatsApp</option><option value="widget">Website Widget</option><option value="api">API خارجي</option>
        </Select></Field>
      </div>
      {formError && <p className="mt-3 rounded-lg border border-red-500/20 bg-red-500/5 p-2.5 text-[12px] text-red-300">{formError}</p>}
    </Modal>
  );
}

/* ------------------------------- تفاصيل عملية ------------------------------- */
function OperationDetail({ op, data, onClose, onUpdated }: { op: OperationRow; data: WorkspaceData; onClose: () => void; onUpdated: () => void }) {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [assignTo, setAssignTo] = useState(op.assigned_to || '');
  const agent = data.agents.find((a) => a.id === op.agent_id);

  const act = async (body: Record<string, unknown>, okMsg: string) => {
    setBusy(true);
    try {
      await api('/api/extension-workspace', { method: 'POST', orgId: activeOrg?.id, body: { code: data.extension.code, id: op.id, ...body } });
      push(okMsg, 'success');
      onUpdated();
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر التنفيذ', 'error');
    } finally { setBusy(false); }
  };

  const opLogs = data.logs.filter((l) => l.detail?.ref === op.ref);

  return (
    <Modal open onClose={onClose} wide title={`العملية ${op.ref}`} subtitle={`${op.customer_name || '—'} · ${op.channel_label}${agent ? ' · وكيل: ' + agent.name : ''}`}
      footer={<div className="flex justify-end"><Button variant="ghost" onClick={onClose}>إغلاق</Button></div>}>
      <div className="space-y-4">
        {/* بيانات */}
        <div className="grid grid-cols-2 gap-2">
          {[
            { label: 'المرجع', value: op.ref },
            { label: 'الحالة', value: data.workspace.status_labels[op.status] || op.status },
            { label: 'الأولوية', value: op.priority },
            { label: 'المصدر', value: op.channel_label },
            { label: 'العميل', value: op.customer_name || '—' },
            { label: 'الجوال', value: op.customer_phone || '—' },
            { label: 'الوصف', value: op.subject || '—' },
            { label: 'الموعد', value: op.scheduled_at ? fmtDateTime(op.scheduled_at) : '—' },
            { label: 'أُنشئت', value: fmtDateTime(op.created_at) },
            { label: 'آخر تحديث', value: fmtDateTime(op.updated_at) },
          ].map((item) => (
            <div key={item.label} className="rounded-xl border border-line/60 bg-secondary/40 px-3 py-2.5">
              <p className="text-[10.5px] text-text-secondary">{item.label}</p>
              <p className="mt-0.5 text-[12.5px] font-medium text-text-main">{item.value}</p>
            </div>
          ))}
        </div>

        {/* تحديث الحالة */}
        {data.can_manage && (
          <div>
            <p className="mb-2 text-[12.5px] font-medium text-text-main">تحديث الحالة</p>
            <div className="flex flex-wrap gap-1.5">
              {data.workspace.statuses.map((s) => (
                <button key={s} disabled={busy || s === op.status}
                  onClick={() => act({ action: 'update_status', status: s }, 'تم تحديث الحالة')}
                  className={cn('rounded-lg border px-2.5 py-1 text-[11px] transition',
                    s === op.status ? 'border-brand-500/40 bg-brand-500/15 text-brand-300' : 'border-line text-text-muted hover:border-line-strong hover:text-text-main disabled:opacity-40')}>
                  {data.workspace.status_labels[s]}
                </button>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {['low', 'normal', 'high', 'urgent'].map((p) => (
                <button key={p} disabled={busy || p === op.priority}
                  onClick={() => act({ action: 'priority', priority: p }, 'تم تحديث الأولوية')}
                  className={cn('rounded-lg border px-2.5 py-1 text-[11px] transition',
                    p === op.priority ? 'border-amber-500/40 bg-amber-500/15 text-amber-300' : 'border-line text-text-muted hover:border-line-strong hover:text-text-main disabled:opacity-40')}>
                  {p === 'low' ? 'منخفضة' : p === 'normal' ? 'عادية' : p === 'high' ? 'عالية' : 'عاجلة'}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* تعيين مسؤول */}
        {data.can_manage && (
          <div>
            <p className="mb-2 text-[12.5px] font-medium text-text-main">تعيين مسؤول</p>
            <div className="flex gap-2">
              <Input placeholder="اسم/بريد المسؤول" value={assignTo} onChange={(e) => setAssignTo(e.target.value)} />
              <Button loading={busy} onClick={() => act({ action: 'assign', assigned_to: assignTo }, 'تم التعيين')}>تعيين</Button>
            </div>
          </div>
        )}

        {/* ملاحظات داخلية */}
        <div>
          <p className="mb-2 text-[12.5px] font-medium text-text-main">الملاحظات الداخلية</p>
          {op.notes && <pre className="mb-2 max-h-32 overflow-y-auto whitespace-pre-wrap rounded-xl border border-line/60 bg-secondary/40 p-3 text-[11px] leading-6 text-text-muted">{op.notes}</pre>}
          {data.can_manage && (
            <div className="flex gap-2">
              <Textarea rows={2} placeholder="أضف ملاحظة…" value={note} onChange={(e) => setNote(e.target.value)} />
              <Button loading={busy} disabled={!note.trim()} onClick={() => act({ action: 'note', note }, 'أُضيفت الملاحظة')}>إضافة</Button>
            </div>
          )}
        </div>

        {/* سجل الأحداث */}
        {opLogs.length > 0 && (
          <div>
            <p className="mb-2 text-[12.5px] font-medium text-text-main">سجل الأحداث</p>
            <div className="space-y-1.5">
              {opLogs.map((l) => (
                <div key={l.id} className="flex items-center gap-2 rounded-lg border border-line/60 bg-secondary/40 px-3 py-2 text-[11px]">
                  <Badge tone={l.result === 'success' ? 'brand' : l.result === 'failed' ? 'red' : 'amber'}>{l.result === 'success' ? 'نجح' : l.result === 'failed' ? 'فشل' : 'قيد'}</Badge>
                  <span className="font-mono text-text-main" dir="ltr">{l.action}</span>
                  <span className="flex-1 text-text-secondary">{fmtDateTime(l.created_at)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
