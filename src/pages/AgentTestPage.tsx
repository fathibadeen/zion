import { useSearchParams } from 'react-router-dom';
import { useOrg } from '../contexts/OrgContext';
import { useAgents } from '../hooks/queries';
import TestConsole from '../components/agents/TestConsole';
import VoiceCallPanel from '../components/agents/VoiceCallPanel';
import LiveKitCallPanel from '../components/agents/LiveKitCallPanel';
import { Tabs } from '../components/ui';
import { ErrorState, PageHeader } from '../components/bits';
import { Card, Spinner } from '../components/ui';
import { Bot, PhoneCall, MessageSquareText } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { Button } from '../components/ui';

export default function AgentTestPage() {
  const [params] = useSearchParams();
  const [mode, setMode] = useState<'call' | 'text' | 'livekit'>('call');
  const [livekitAvailable, setLivekitAvailable] = useState(false);
  const agentId = params.get('id');
  const { activeOrg } = useOrg();
  const { data, isLoading, error, refetch } = useAgents(activeOrg?.id);

  // تبويب LiveKit يظهر فقط إذا كان خادم الوكيل الصوتي المستقل متاحاً؛
  // المسار الافتراضي مكالمة صوتية مباشرة تعمل على المحرك داخل خادم الموقع.
  useEffect(() => {
    let alive = true;
    fetch('/api/health')
      .then((r) => r.json())
      .then((d) => {
        const runtime = d?.checks?.voice_agent_runtime;
        if (alive) setLivekitAvailable(Boolean(runtime) && runtime !== 'unavailable_in_worker');
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  if (isLoading || !activeOrg) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <div className="flex flex-col items-center gap-3">
          <Spinner className="h-7 w-7" />
          <p className="text-sm text-text-secondary">جارٍ تجهيز غرفة الاختبار…</p>
        </div>
      </div>
    );
  }

  const agent = data?.agents.find((a) => a.id === agentId);

  if (!agent) {
    return (
      <div>
        <PageHeader title="اختبار الوكيل" description="اختر وكيلاً لاختباره من صفحة الوكلاء." />
        <Card className="p-10 text-center">
          <div className="mx-auto w-fit rounded-2xl border border-line/70 bg-ink-800 p-4 text-text-muted"><Bot className="h-8 w-8" /></div>
          <p className="mt-4 text-[14px] text-text-main">الوكيل غير موجود</p>
          <Link to="/app/agents" className="mt-4 inline-block">
            <Button variant="outline">العودة للوكلاء</Button>
          </Link>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title={`اختبار: ${agent.name}`}
        description="مكالمة صوتية مباشرة بضغطة واحدة — أو محادثة نصية، عبر المحرك ووكلائك المنشورين."
        actions={
          <Link to={`/app/agents/edit?id=${agent.id}`}>
            <Button variant="outline" size="sm">تعديل الوكيل</Button>
          </Link>
        }
      />
      <div className="mb-4">
        <Tabs<'call' | 'text' | 'livekit'>
          tabs={[
            { id: 'call', label: 'مكالمة صوتية مباشرة', icon: <PhoneCall className="h-3.5 w-3.5" /> },
            { id: 'text', label: 'محادثة نصية', icon: <MessageSquareText className="h-3.5 w-3.5" /> },
            ...(livekitAvailable ? [{ id: 'livekit' as const, label: 'LiveKit WebRTC', icon: <PhoneCall className="h-3.5 w-3.5" /> }] : []),
          ]}
          active={mode}
          onChange={setMode}
        />
      </div>
      {mode === 'call' ? (
        <VoiceCallPanel agent={agent} organizationId={activeOrg.id} />
      ) : mode === 'livekit' ? (
        <LiveKitCallPanel agent={agent} organizationId={activeOrg.id} />
      ) : (
        <TestConsole agent={agent} organizationId={activeOrg.id} />
      )}
    </div>
  );
}
