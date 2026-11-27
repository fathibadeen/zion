import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, KeyRound, Plus, Trash2, Zap } from 'lucide-react';
import { api } from '../../lib/api';
import { useOrg } from '../../contexts/OrgContext';
import { useToast } from '../../contexts/ToastContext';
import { Badge, Button, Card, CardHeader, Field, Input, Modal, Skeleton, Textarea } from '../ui';
import { PageHeader } from '../bits';
import { CodeBlock } from './DeveloperDocs';
import { fmtDateTime, fmtNum } from '../../lib/format';

export function DeveloperKeys() {
  const { activeOrg } = useOrg();
  const { push } = useToast();
  const queryClient = useQueryClient();
  const [modal, setModal] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>([]);
  const [rate, setRate] = useState('60');
  const [busy, setBusy] = useState(false);
  const { data, isLoading } = useQuery<any>({ queryKey: ['dev-keys', activeOrg?.id], queryFn: () => api('/api/developer-keys', { orgId: activeOrg?.id }), enabled: Boolean(activeOrg) });

  const create = async () => {
    setBusy(true);
    try {
      const res = await api<any>('/api/developer-keys', { method: 'POST', orgId: activeOrg?.id, body: { action: 'create', name, scopes, rate_limit_per_min: rate } });
      setSecret(res.secret); setModal(true);
      queryClient.invalidateQueries({ queryKey: ['dev-keys'] });
    } catch (err) { push(err instanceof Error ? err.message : 'فشل الإنشاء', 'error'); }
    finally { setBusy(false); }
  };
  const revoke = async (id: string) => {
    await api('/api/developer-keys', { method: 'POST', orgId: activeOrg?.id, body: { action: 'revoke', id } });
    push('أُبطل المفتاح فوراً', 'success');
    queryClient.invalidateQueries({ queryKey: ['dev-keys'] });
  };

  return (
    <div>
      <PageHeader title="API Keys" description="مفاتيح مرتبطة بشركتك (tenant-scoped) بصلاحيات مستقلة — السر يظهر مرة واحدة ويُخزن كبصمة SHA-256."
        actions={data?.can_manage !== false ? <Button size="sm" icon={<Plus className="h-4 w-4" />} onClick={() => { setModal(true); setSecret(null); }}>إنشاء مفتاح</Button> : undefined} />
      {data?.sandbox_supported === false && (
        <Card className="mb-4 p-4"><p className="text-[12px] text-amber-300/90">{data.note}</p></Card>
      )}
      {isLoading ? <Skeleton className="h-40" /> : (
        <Card>
          <CardHeader title="مفاتيحك" subtitle="آخر استخدام وعدد الطلبات حقيقيان من السجلات" icon={<KeyRound className="h-5 w-5" />} />
          <div className="divide-y divide-line/50">
            {(data?.keys || []).length === 0 ? <p className="p-10 text-center text-[12.5px] text-text-secondary">لا مفاتيح بعد</p> :
              (data?.keys || []).map((k: any) => (
                <div key={k.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-[13px] text-text-main">{k.name}</p>
                      <Badge tone={k.status === 'active' ? 'brand' : 'slate'}>{k.status === 'active' ? 'فعّال' : 'مُبطل'}</Badge>
                    </div>
                    <p className="mt-0.5 font-mono text-[10.5px] text-text-secondary" dir="ltr">{k.key_preview}</p>
                    <p className="text-[10.5px] text-text-secondary">{fmtNum(k.request_count)} طلب · أنشئ {fmtDateTime(k.created_at)} · آخر استخدام {k.last_used_at ? fmtDateTime(k.last_used_at) : '—'}</p>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {(k.scopes || []).map((s: string) => <Badge key={s} tone="slate">{s}</Badge>)}
                  </div>
                  {data?.can_manage !== false && k.status === 'active' && (
                    <Button size="sm" variant="ghost" className="text-red-300" onClick={() => revoke(k.id)}><Trash2 className="h-3.5 w-3.5" /></Button>
                  )}
                </div>
              ))}
          </div>
        </Card>
      )}
      <Modal open={modal} onClose={() => { setModal(false); setSecret(null); setName(''); setScopes([]); }} title={secret ? 'المفتاح أُنشئ' : 'إنشاء API Key'}
        footer={secret ? <Button onClick={() => { setModal(false); setSecret(null); setName(''); setScopes([]); }}>تم — حفظته</Button> : (
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setModal(false)}>إلغاء</Button>
            <Button loading={busy} onClick={create}>إنشاء</Button></div>)}>
        {secret ? (
          <div>
            <p className="mb-2 text-[12.5px] text-amber-300">المفتاح يظهر مرة واحدة فقط — انسخه الآن:</p>
            <div className="flex items-center gap-2 rounded-lg border border-line bg-ink-950 p-3">
              <code className="flex-1 break-all font-mono text-[11px] text-glow-200" dir="ltr">{secret}</code>
              <Button size="sm" onClick={() => { navigator.clipboard?.writeText(secret); push('نُسخ', 'success'); }}><Copy className="h-3.5 w-3.5" /></Button>
            </div>
            <div className="mt-3"><CodeBlock lang="bash" code={`curl -H "X-Api-Key: ${secret}" \\\\\n  "https://YOUR_HOST/api/agents?organization_id=${activeOrg?.id}"`} /></div>
          </div>
        ) : (
          <div className="space-y-3">
            <Field label="اسم المفتاح" required><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="تكامل ERP" /></Field>
            <div><p className="mb-1.5 text-[12.5px] font-medium text-text-main">الصلاحيات</p>
              <div className="space-y-1.5">{(data?.scope_options || []).map((s: any) => (
                <label key={s.key} className="flex items-center justify-between rounded-lg border border-line/60 px-3 py-2">
                  <span className="text-[12px] text-text-main">{s.label} <span className="font-mono text-[10px] text-text-secondary" dir="ltr">{s.key}</span></span>
                  <input type="checkbox" checked={scopes.includes(s.key)} onChange={(e) => setScopes((sc) => e.target.checked ? [...sc, s.key] : sc.filter((x) => x !== s.key))} className="h-4 w-4 accent-emerald-500" />
                </label>))}</div></div>
            <Field label="حد الطلبات/دقيقة"><Input dir="ltr" value={rate} onChange={(e) => setRate(e.target.value)} /></Field>
          </div>
        )}
      </Modal>
    </div>
  );
}

export { Zap, Check };
