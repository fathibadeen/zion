import { useState, useRef } from 'react';
import { LiveKitCall } from '../../lib/livekitCall';
import { authHeaders } from '../../lib/api';
import { Button } from '../ui';

export default function LiveKitCallPanel({ agent, organizationId }: { agent: { id: string; name: string }; organizationId: string }) {
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const callRef = useRef<LiveKitCall | null>(null);

  const roomName = `sawti-${organizationId}-${agent.id}`;

  async function start() {
    setStatus('connecting');
    setError(null);
    try {
      // ابدأ الوكيل على الخادم — تحقق من الاستجابة قبل محاولة الاتصال بالغرفة
      const headers = { 'Content-Type': 'application/json', ...(await authHeaders()) };
      const startRes = await fetch('/api/livekit/agent', {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'start', roomName, agentId: agent.id, organizationId }),
      });
      const startData = await startRes.json().catch(() => ({} as { error?: string }));
      if (!startRes.ok) throw new Error(startData.error || 'تعذّر بدء الوكيل الصوتي');
      const call = new LiveKitCall({
        roomName,
        identity: `visitor-${Date.now()}`,
        organizationId,
        onState: (s) => setStatus(s === 'connected' ? 'connected' : s === 'disconnected' ? 'idle' : 'connecting'),
        onError: (m) => { setError(m); setStatus('error'); },
      });
      callRef.current = call;
      await call.connect();
      setStatus('connected');
    } catch (e: any) {
      setError(String((e && e.message) || e));
      setStatus('error');
    }
  }

  async function stop() {
    try { await callRef.current?.disconnect(); } catch { /* ok */ }
    callRef.current = null;
    try {
      await fetch('/api/livekit/agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
        body: JSON.stringify({ action: 'stop', roomName, organizationId }),
      });
    } catch { /* ok */ }
    setStatus('idle');
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-line/70 bg-ink-800 p-4">
        <p className="text-[13px] text-text-main">مكالمة WebRTC عبر LiveKit — الصوت يتدفق مباشرة (real-time) بين المتصفح والوكيل.</p>
        <p className="mt-1 text-[11px] text-text-muted" dir="ltr">Room: {roomName}</p>
        <p className="mt-1 text-[11px] text-text-muted">الحالة: {status}</p>
        {error && <p className="mt-1 text-[11px] text-red-400">{error}</p>}
        {error && <p className="mt-1 text-[11px] text-text-muted">يمكنك متابعة العمل من تبويب «مكالمة صوتية مباشرة» أو «محادثة نصية» في نفس الصفحة.</p>}
      </div>
      <div className="flex gap-2">
        {status !== 'connected' ? (
          <Button onClick={start} disabled={status === 'connecting'}>
            {status === 'connecting' ? 'جارٍ الاتصال…' : 'بدء مكالمة LiveKit'}
          </Button>
        ) : (
          <Button variant="outline" onClick={stop}>إنهاء المكالمة</Button>
        )}
      </div>
    </div>
  );
}
