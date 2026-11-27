import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  AudioLines, Bot, Languages, MessageSquareText, Pause, PhoneForwarded, Play, Plus, Settings2, Trash2,
} from 'lucide-react';
import { api } from '../lib/api';
import { useOrg } from '../contexts/OrgContext';
import { useToast } from '../contexts/ToastContext';
import { useAgents } from '../hooks/queries';
import { useQuery } from '@tanstack/react-query';
import { Package } from 'lucide-react';
import { Badge, Button, Card, Modal, Skeleton } from '../components/ui';
import { ErrorState, PageHeader } from '../components/bits';
import { fmtDuration, fmtNum } from '../lib/format';
import { voiceLabel } from '../lib/voices';
import type { Agent } from '../types';

const DIALECTS: Record<string, string> = {
  saudi: 'سعودية عامية',
  saudi_formal: 'فصحى بلمسة سعودية',
  hijazi: 'حجازية',
  najdi: 'نجدية',
  msa: 'فصحى',
};

const PERSONALITIES: Record<string, string> = {
  professional: 'مهني',
  friendly: 'ودود',
  concise: 'عملي مختصر',
  playful: 'مرح',
};

export default function Agents() {
  const { activeOrg } = useOrg();
  const { data, isLoading, isError, error, refetch } = useAgents(activeOrg?.id);
  const { push } = useToast();
  const queryClient = useQueryClient();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Agent | null>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['agents'] });

  const toggleStatus = async (agent: Agent) => {
    if (!activeOrg) return;
    // دورة الحياة: النشر عبر مسار الإصدارات (يضبط published) — والإيقاف paused
    const next = agent.status === 'published' ? 'paused' : 'published';
    setBusyId(agent.id);
    try {
      if (next === 'published') {
        await api('/api/agent-versions', {
          method: 'POST',
          orgId: activeOrg.id,
          body: { agent_id: agent.id, action: 'publish' },
        });
        push(`تم نشر الوكيل «${agent.name}» — جاهز لاستقبال المكالمات والرسائل والويدجت`, 'success');
      } else {
        await api('/api/agent-versions', {
          method: 'POST',
          orgId: activeOrg.id,
          body: { agent_id: agent.id, action: 'set_status', status: 'paused' },
        });
        push(`تم إيقاف الوكيل «${agent.name}» مؤقتاً`, 'success');
      }
      refresh();
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر تغيير حالة الوكيل', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const removeAgent = async () => {
    if (!deleteTarget || !activeOrg) return;
    setBusyId(deleteTarget.id);
    try {
      await api(`/api/agents?organization_id=${activeOrg.id}&id=${deleteTarget.id}`, { method: 'DELETE', orgId: activeOrg.id });
      push('تم حذف الوكيل', 'success');
      setDeleteTarget(null);
      refresh();
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر حذف الوكيل', 'error');
    } finally {
      setBusyId(null);
    }
  };

  if (isError) return <ErrorState message={(error as Error)?.message || 'تعذر تحميل الوكلاء'} onRetry={() => refetch()} />;

  return (
    <div>
      <PageHeader
        title="الوكلاء الصوتيون"
        description="كل وكيل يملك شخصيته ولهجته وصوته ومعرفته — أنشئ واحداً لكل خط خدمة عندك."
        actions={
          <Link to="/app/agents/new">
            <Button icon={<Plus className="h-4 w-4" />}>إنشاء وكيل جديد</Button>
          </Link>
        }
      />

      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-[290px]" />)}
        </div>
      ) : !data || data.agents.length === 0 ? (
        <Card className="p-10 text-center">
          <div className="mx-auto w-fit rounded-2xl border border-line/70 bg-ink-800 p-4 text-text-muted"><Bot className="h-8 w-8" /></div>
          <h3 className="mt-4 text-[15px] font-semibold text-text-main">ما عندك وكلاء بعد</h3>
          <p className="mx-auto mt-1 max-w-sm text-[13px] leading-6 text-text-secondary">
            الوكيل الصوتي يرد على مكالمات عملائك باللهجة السعودية، يجيب من معرفة شركتك، ويحوّل للموظف عند الحاجة.
          </p>
          <Link to="/app/agents/new" className="mt-5 inline-block">
            <Button icon={<Plus className="h-4 w-4" />}>إنشاء أول وكيل</Button>
          </Link>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.agents.map((agent) => {
            const stats = agent.stats || { total_calls: 0, active_calls: 0, transferred: 0, completed: 0, total_duration: 0 };
            const isActive = agent.status === 'published';
            return (
              <Card key={agent.id} className="flex h-full flex-col p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className={
                      'relative flex h-11 w-11 items-center justify-center rounded-2xl border ' +
                      (isActive ? 'border-brand-500/30 bg-brand-500/10 text-brand-300' : 'border-line bg-ink-800 text-text-muted')
                    }>
                      <Bot className="h-5 w-5" />
                      {isActive && <span className="pulse-dot absolute -top-1 -end-1 h-2.5 w-2.5 rounded-full bg-brand-400 ring-2 ring-ink-850" />}
                    </div>
                    <div>
                      <h3 className="text-[15px] font-semibold text-text-main">{agent.name}</h3>
                      <p className="text-[11px] text-text-secondary">{PERSONALITIES[agent.personality || 'professional'] || 'مهني'}</p>
                    </div>
                  </div>
                  <Badge tone={isActive ? 'brand' : agent.status === 'draft' ? 'slate' : 'amber'}>
                    {isActive ? 'يعمل' : agent.status === 'draft' ? 'مسودة' : 'موقوف'}
                  </Badge>
                </div>

                {agent.description && (
                  <p className="mt-3 line-clamp-2 text-[12.5px] leading-6 text-text-muted">{agent.description}</p>
                )}

                <div className="mt-4 flex flex-wrap gap-1.5">
                  <Badge tone="slate"><Languages className="h-3 w-3" />{DIALECTS[agent.dialect] || 'سعودية'}</Badge>
                  <Badge tone="teal"><AudioLines className="h-3 w-3" />{voiceLabel(agent.voice_id)}</Badge>
                  <Badge tone="slate"><MessageSquareText className="h-3 w-3" />{fmtNum(stats.total_calls)} مكالمة</Badge>
                  {stats.transferred > 0 && <Badge tone="sky"><PhoneForwarded className="h-3 w-3" />{fmtNum(stats.transferred)} تحويل</Badge>}
                </div>

                <div className="mt-4 flex items-center gap-4 rounded-xl border border-line/60 bg-ink-900/50 px-3.5 py-2.5">
                  <div className="flex-1">
                    <p className="text-[10px] text-text-secondary">متوسط المدة</p>
                    <p className="font-mono text-[13px] text-text-main">{fmtDuration(stats.total_calls ? stats.total_duration / stats.total_calls : 0)}</p>
                  </div>
                  <div className="h-8 w-px bg-white/[0.06]" />
                  <div className="flex-1">
                    <p className="text-[10px] text-text-secondary">مكتملة</p>
                    <p className="font-mono text-[13px] text-brand-300">{fmtNum(stats.completed)}</p>
                  </div>
                  <div className="h-8 w-px bg-white/[0.06]" />
                  <div className="flex-1">
                    <p className="text-[10px] text-text-secondary">نشطة</p>
                    <p className="font-mono text-[13px] text-glow-300">{fmtNum(stats.active_calls)}</p>
                  </div>
                </div>

                {agent.greeting && (
                  <p className="mt-3 rounded-xl border border-line/50 bg-secondary/40 px-3.5 py-2.5 text-[12px] leading-6 text-text-muted">
                    «{agent.greeting}»
                  </p>
                )}

                <div className="mt-auto flex items-center gap-2 pt-5">
                  <Link to={`/app/agents/test?id=${agent.id}`} className="flex-1">
                    <Button variant={isActive ? 'primary' : 'secondary'} size="sm" className="w-full" icon={<Play className="h-3.5 w-3.5" />}>
                      اختبار
                    </Button>
                  </Link>
                  <Link to={`/app/agents/edit?id=${agent.id}`}>
                    <Button variant="ghost" size="sm" icon={<Settings2 className="h-4 w-4" />} aria-label="تعديل">تعديل</Button>
                  </Link>
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={busyId === agent.id}
                    onClick={() => toggleStatus(agent)}
                    icon={isActive ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                    aria-label="تغيير الحالة"
                  />
                  <Button variant="ghost" size="sm" onClick={() => setDeleteTarget(agent)} className="text-text-secondary hover:text-red-400" icon={<Trash2 className="h-4 w-4" />} aria-label="حذف" />
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="حذف الوكيل"
        subtitle={deleteTarget?.name}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteTarget(null)}>إلغاء</Button>
            <Button variant="danger" loading={busyId === deleteTarget?.id} onClick={removeAgent}>حذف نهائي</Button>
          </>
        }
      >
        <p className="text-[13px] leading-7 text-text-muted">
          سيتم حذف الوكيل نهائياً. سجل المكالمات والتفريغ النصي المرتبط به يبقى محفوظاً في أرشيف شركتك.
        </p>
      </Modal>
    </div>
  );
}
