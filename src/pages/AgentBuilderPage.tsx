import { useSearchParams } from 'react-router-dom';
import { useOrg } from '../contexts/OrgContext';
import { useAgent, useAgents, useKnowledge } from '../hooks/queries';
import AgentBuilder from '../components/agents/AgentBuilder';
import { PageHeader } from '../components/bits';
import { Spinner } from '../components/ui';

export default function AgentBuilderPage() {
  const [params] = useSearchParams();
  const agentId = params.get('id');
  const { activeOrg } = useOrg();
  const agentsQuery = useAgents(activeOrg?.id);
  const knowledgeQuery = useKnowledge(activeOrg?.id);

  const agent = agentsQuery.data?.agents.find((a) => a.id === agentId) || null;

  if (!activeOrg || agentsQuery.isLoading || knowledgeQuery.isLoading || (agentId && !agentsQuery.data)) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <Spinner className="h-7 w-7" />
          <p className="text-sm text-text-secondary">جارٍ تحميل بيانات الوكيل والمعرفة…</p>
        </div>
      </div>
    );
  }

  if (agentId && !agent) {
    return (
      <div>
        <PageHeader title="الوكيل غير موجود" description="ربما تم حذفه أو أنه يخص شركة أخرى." />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title={agent ? `تعديل: ${agent.name}` : 'إنشاء وكيل صوتي جديد'}
        description={
          agent
            ? 'عدّل أي خطوة ثم احفظ — التعديلات تنعكس فوراً على المكالمات القادمة.'
            : 'ثماني خطوات بسيطة: الاسم، طبيعة الشركة، الشخصية، اللهجة، الصوت، الترحيب، معرفة الشركة، ثم الاختبار.'
        }
      />
      <AgentBuilder
        organizationId={activeOrg.id}
        organizationName={activeOrg.name}
        agent={agent}
        knowledge={knowledgeQuery.data}
        editing={Boolean(agentId)}
      />
    </div>
  );
}
