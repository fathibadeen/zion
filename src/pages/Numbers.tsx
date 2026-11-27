import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Activity, Building2, PhoneCall, Plus, Search, Signal, TestTube2, Trash2, Pencil } from 'lucide-react';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { useToast } from '../contexts/ToastContext';
import { Badge, Button, Card, CardHeader, Field, Input, Modal, Select, Skeleton, Switch } from '../components/ui';
import { ErrorState, PageHeader } from '../components/bits';
import { fmtDateTime, fmtNum } from '../lib/format';

interface NumberRow {
  id: string; number: string; number_type: string; provider: string; status: string;
  created_at: string; assigned_agent_id: string | null;
  agent: { id: string; name: string; status: string } | null;
  sip_trunk: { name: string; host: string; status: string; transport: string; codec: string } | null;
  last_test: { id: string; status: string; latency_ms: number; detail: string; created_at: string } | null;
  tests: { id: string; status: string; latency_ms: number; detail: string; created_at: string }[];
}

const TYPE_LABELS: Record<string, string> = {
  saudi_local: 'أرضي محلي', toll_free_9200: 'موحد 9200', toll_free_800: 'مجاني 800', mobile: 'جوال',
};

export default function Numbers() {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const [modal, setModal] = useState<'new' | NumberRow | null>(null);
  const [form, setForm] = useState({ number: '', number_type: 'saudi_local', provider: 'sip-provider' });
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [logTarget, setLogTarget] = useState<NumberRow | null>(null);

  const { data, isLoading, isError, error, refetch } = useQueryNumbers(activeOrg?.id);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['numbers'] });

  const test = async (row: NumberRow) => {
    try {
      const result = await api<{ ok: boolean; test: { status: string; detail: string } }>('/api/phone-numbers', {
        method: 'POST', orgId: activeOrg?.id, body: { id: row.id, action: 'test' },
      });
      push(result.test?.detail || 'تم اختبار الاتصال', result.ok ? 'success' : 'error');
      refresh();
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر الاختبار', 'error');
    }
  };

  const assign = async (row: NumberRow, agentId: string) => {
    try {
      await api('/api/phone-numbers', { method: 'PUT', orgId: activeOrg?.id, body: { id: row.id, assigned_agent_id: agentId || null } });
      push(agentId ? 'تم ربط الرقم بالوكيل المنشور' : 'تم فصل الوكيل عن الرقم', 'success');
      refresh();
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر الربط', 'error');
    }
  };

  const add = async () => {
    setBusy(true); setFormError(null);
    try {
      await api('/api/phone-numbers', { method: 'POST', orgId: activeOrg?.id, body: form });
      push('تمت إضافة الرقم', 'success');
      setModal(null); setForm({ number: '', number_type: 'saudi_local', provider: 'sip-provider' });
      refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'تعذر الإضافة');
    } finally { setBusy(false); }
  };

  const remove = async (row: NumberRow) => {
    try {
      await api(`/api/phone-numbers?organization_id=${activeOrg?.id}&id=${row.id}`, { method: 'DELETE', orgId: activeOrg?.id });
      push('تم حذف الرقم وسجل اختباراته', 'success');
      refresh();
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر الحذف', 'error');
    }
  };

  if (isError) return <ErrorState message={(error as Error).message} onRetry={refetch} />;

  return (
    <div>
      <PageHeader
        title="أرقام الهاتف"
        description="كل أرقام شركتك مع المزود وخط SIP وحالة الاتصال والوكيل المرتبط وآخر اختبار — دعم تعدد الأرقام والوكلاء."
        actions={<Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => { setModal('new'); setFormError(null); }}>إضافة رقم</Button>}
      />

      <Card>
        <CardHeader
          title="الأرقام المسجّلة"
          subtitle={data?.trunk ? `خط SIP: ${data.trunk.name} — ${data.trunk.status === 'registered' ? 'مسجّل' : 'متوقف'} (${data.trunk.transport}/${data.trunk.codec})` : 'لا يوجد خط SIP مُعد للشركة'}
          icon={<PhoneCall className="h-5 w-5" />}
        />
        {isLoading ? (
          <div className="space-y-2 p-5">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-16" />)}</div>
        ) : !data || data.numbers.length === 0 ? (
          <div className="p-10 text-center">
            <PhoneCall className="mx-auto h-8 w-8 text-text-secondary" />
            <p className="mt-3 text-[14px] text-text-main">لا توجد أرقام بعد</p>
            <p className="mt-1 max-w-md mx-auto text-[12.5px] leading-6 text-text-secondary">أضف رقماً تملكه من مزودك ثم اربطه بوكيل منشور ليستقبل المكالمات.</p>
          </div>
        ) : (
          <div className="divide-y divide-line/50">
            {data.numbers.map((row) => (
              <div key={row.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
                <div className="min-w-40 flex-1">
                  <p className="font-mono text-[14px] text-text-main" dir="ltr">{row.number}</p>
                  <p className="mt-0.5 text-[11px] text-text-secondary">
                    {TYPE_LABELS[row.number_type] || row.number_type} · {row.provider} · أضيف {fmtDateTime(row.created_at)}
                  </p>
                </div>
                <div className="w-40">
                  <Select value={row.assigned_agent_id || ''} onChange={(e) => assign(row, e.target.value)}>
                    <option value="">— بدون وكيل —</option>
                    {(data.agents || []).filter((a) => a.status === 'published').map((a) => (
                      <option key={a.id} value={a.id}>{a.name}</option>
                    ))}
                    {(data.agents || []).some((a) => a.status !== 'published') && <option disabled>الوكلاء غير المنشورين لا يمكن ربطهم</option>}
                  </Select>
                </div>
                <div className="w-44 text-[11.5px] text-text-muted">
                  {row.sip_trunk ? (
                    <div className="flex items-center gap-1.5"><Signal className="h-3.5 w-3.5 text-glow-400" />{row.sip_trunk.name}</div>
                  ) : <span className="text-text-secondary">بلا خط SIP</span>}
                  {row.sip_trunk && <p className="font-mono text-[10px] text-text-secondary" dir="ltr">{row.sip_trunk.host}</p>}
                </div>
                <div className="w-40">
                  {row.last_test ? (
                    <div>
                      <Badge tone={row.last_test.status === 'ok' ? 'brand' : row.last_test.status === 'partial' ? 'teal' : 'red'}>
                        {row.last_test.status === 'ok' ? 'اتصال سليم' : row.last_test.status === 'partial' ? 'جزئي' : 'فشل'}
                      </Badge>
                      <p className="mt-0.5 text-[10px] text-text-secondary" title={row.last_test.detail}>{fmtDateTime(row.last_test.created_at)} · {row.last_test.latency_ms}ms</p>
                    </div>
                  ) : <Badge tone="slate">لم يُختبر</Badge>}
                </div>
                <Badge tone={row.status === 'active' ? 'brand' : 'slate'}>{row.status === 'active' ? 'فعّال' : 'معطّل'}</Badge>
                <div className="flex items-center gap-1">
                  <Button variant="outline" size="sm" icon={<TestTube2 className="h-3.5 w-3.5" />} onClick={() => test(row)}>اختبار</Button>
                  <Button variant="ghost" size="sm" icon={<Activity className="h-4 w-4" />} onClick={() => setLogTarget(row)} aria-label="سجل الأخطاء" />
                  <Button variant="ghost" size="sm" className="text-text-secondary hover:text-red-400" icon={<Trash2 className="h-4 w-4" />} onClick={() => remove(row)} aria-label="حذف" />
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Modal open={modal === 'new'} onClose={() => setModal(null)} title="إضافة رقم هاتف"
        footer={<><Button variant="ghost" onClick={() => setModal(null)}>إلغاء</Button><Button loading={busy} onClick={add}>إضافة</Button></>}>
        <div className="space-y-4">
          <Field label="الرقم" required error={formError || undefined} hint="مثال: 0112345678 أو 920001234">
            <Input dir="ltr" value={form.number} onChange={(e) => setForm((f) => ({ ...f, number: e.target.value }))} placeholder="0112345678" />
          </Field>
          <Field label="النوع">
            <Select value={form.number_type} onChange={(e) => setForm((f) => ({ ...f, number_type: e.target.value }))}>
              <option value="saudi_local">أرضي محلي</option><option value="mobile">جوال</option>
              <option value="toll_free_9200">موحد 9200</option><option value="toll_free_800">مجاني 800</option>
            </Select>
          </Field>
          <Field label="المزود"><Input dir="ltr" value={form.provider} onChange={(e) => setForm((f) => ({ ...f, provider: e.target.value }))} placeholder="sip-provider" /></Field>
        </div>
      </Modal>

      <Modal open={Boolean(logTarget)} onClose={() => setLogTarget(null)} title={`سجل الاختبارات — ${logTarget?.number || ''}`}
        subtitle="آخر 10 عمليات اختبار اتصال مع التفاصيل والأخطاء">
        <div className="space-y-2">
          {(logTarget?.tests || []).length === 0 ? (
            <p className="py-6 text-center text-[12.5px] text-text-secondary">لا توجد اختبارات بعد</p>
          ) : (logTarget?.tests || []).map((t) => (
            <div key={t.id} className="rounded-xl border border-line/70 bg-ink-900/50 p-3">
              <div className="flex items-center justify-between">
                <Badge tone={t.status === 'ok' ? 'brand' : t.status === 'partial' ? 'teal' : 'red'}>{t.status}</Badge>
                <span className="text-[10.5px] text-text-secondary">{fmtDateTime(t.created_at)} · {t.latency_ms}ms</span>
              </div>
              <p className="mt-1.5 text-[11.5px] leading-5 text-text-muted">{t.detail}</p>
            </div>
          ))}
        </div>
      </Modal>
    </div>
  );
}

export function useQueryNumbers(orgId: string | null | undefined) {
  return useQueryClientNumbers(orgId);
}

import { useQuery } from '@tanstack/react-query';
function useQueryClientNumbers(orgId: string | null | undefined) {
  return useQuery<{ numbers: NumberRow[]; agents: { id: string; name: string; status: string }[]; trunk: { name: string; host: string; status: string; transport: string; codec: string } | null }>({
    queryKey: ['numbers', orgId],
    queryFn: () => api(`/api/phone-numbers`, { orgId }),
    enabled: Boolean(orgId),
  });
}
