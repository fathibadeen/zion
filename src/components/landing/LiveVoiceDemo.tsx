import { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { api } from '../../lib/api';
import { Button } from '../ui';
import { cn } from '../../lib/utils';
import { Mic, PhoneCall, PhoneOff, Volume2, Waves } from 'lucide-react';

/* ============================================================
   Live Voice Demo — مكالمة حقيقية من الصفحة التسويقية بلا تسجيل
   تستخدم Voice Engine الفعلي عبر /api/widget/public (نفس محرك المنصة).
   لا محاكاة: إن لم تكن القناة مهيأة تظهر حالة عدم التوفر بوضوح.
   ============================================================ */

type Phase = 'idle' | 'connecting' | 'connected' | 'listening' | 'thinking' | 'speaking' | 'error' | 'ended';

interface Turn { speaker: 'visitor' | 'agent'; text: string }

export default function LiveVoiceDemo({ token, agentName, voiceId }: { token: string; agentName: string; voiceId: string }) {
  const reduce = useReducedMotion();
  const [phase, setPhase] = useState<Phase>('idle');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [callId, setCallId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const recognitionRef = useRef<any>(null);

  const end = async (id: string) => {
    try { await api('/api/widget/public', { method: 'POST', body: { token, action: 'end', call_id: id, outcome: 'resolved' } }); } catch { /* best effort */ }
  };

  const start = async () => {
    setBusy(true); setError(null); setTurns([]); setPhase('connecting');
    try {
      const res = await api<any>('/api/widget/public', { method: 'POST', body: { token, action: 'start', visitor: 'landing-demo' } });
      if (!res.call_id) throw new Error(res.error || 'تعذر بدء المكالمة');
      setCallId(res.call_id);
      setTurns([{ speaker: 'agent', text: res.greeting }]);
      setPhase('connected');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'فشل الاتصال بمحرك الصوت');
      setPhase('error');
    } finally { setBusy(false); }
  };

  const send = async (text: string) => {
    if (!text.trim() || !callId) return;
    setTurns((t) => [...t, { speaker: 'visitor', text }]);
    setInput(''); setPhase('thinking');
    try {
      const res = await api<any>('/api/widget/public', { method: 'POST', body: { token, action: 'turn', call_id: callId, utterance: text } });
      setTurns((t) => [...t, { speaker: 'agent', text: res.reply }]);
      setPhase('speaking');
      try {
        const voice = await api<any>('/api/voices', { method: 'POST', body: { token, text: res.reply, voice_id: voiceId } });
        if (voice.audio_base64) {
          const audio = new Audio(`data:audio/${voice.format || 'wav'};base64,${voice.audio_base64}`);
          audio.onended = () => setPhase('connected');
          audio.play().catch(() => setPhase('connected'));
        } else setPhase('connected');
      } catch { setPhase('connected'); }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر الرد');
      setPhase('error');
    }
  };

  const listenAndSend = () => {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) { setError('متصفحك لا يدعم التعرف الصوتي — اكتب رسالتك'); setPhase('connected'); return; }
    const r = new SR();
    r.lang = 'ar-SA'; r.continuous = false; r.interimResults = false;
    recognitionRef.current = r;
    setPhase('listening');
    r.onresult = (e: any) => { const t = e.results[0][0].transcript; if (t) send(t); };
    r.onerror = () => setPhase('connected');
    r.onend = () => setPhase((p) => (p === 'thinking' ? p : 'connected'));
    try { r.start(); } catch { /* already started */ }
  };

  const mic = () => {
    if (!callId) { start().then(() => setTimeout(listenAndSend, 500)); return; }
    listenAndSend();
  };

  useEffect(() => () => { if (callId) end(callId); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const active = phase !== 'idle' && phase !== 'ended' && phase !== 'error';
  const phaseLabel: Record<Phase, string> = {
    idle: 'جاهز للاتصال — محرك حقيقي', connecting: 'جارٍ الاتصال…', connected: 'متصل — تحدث مباشرة',
    listening: 'أستمع إليك…', thinking: 'يعالج طلبك…', speaking: 'الوكيل يتحدث…',
    error: 'خطأ في الاتصال', ended: 'انتهت المكالمة',
  };

  return (
    <div className="rounded-2xl border border-line bg-surface p-4 shadow-[var(--shadow-sm)]">
      <div className="flex items-center gap-2.5 border-b border-line/60 pb-3">
        <div className="relative flex h-9 w-9 items-center justify-center rounded-xl bg-accent-soft text-primary">
          <PhoneCall className="h-4 w-4" />
          {active && <span className="pulse-dot absolute -end-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full bg-success" />}
        </div>
        <div className="flex-1">
          <p className="text-[12.5px] font-semibold text-text-main">مكالمة تجريبية حقيقية · {agentName}</p>
          <p className={cn('text-[10px]', active ? 'text-success' : 'text-text-muted')}>{phaseLabel[phase]}</p>
        </div>
        {active ? (
          <button onClick={() => { const id = callId; setCallId(null); setPhase('ended'); if (id) end(id); }} title="إنهاء المكالمة" className="flex h-8 w-8 items-center justify-center rounded-lg bg-danger/10 text-danger transition hover:bg-danger/20">
            <PhoneOff className="h-4 w-4" />
          </button>
        ) : (
          <Button size="sm" loading={busy} onClick={start} icon={<Mic className="h-3.5 w-3.5" />}>ابدأ المكالمة</Button>
        )}
      </div>

      <div className="flex h-10 items-center justify-center gap-[3px] py-2" dir="ltr">
        {Array.from({ length: 28 }).map((_, i) => (
          <motion.span key={i}
            animate={active && (phase === 'listening' || phase === 'speaking') && !reduce ? { height: [4, 4 + Math.abs(Math.sin(i * 0.7)) * 26, 4] } : { height: 4 }}
            transition={{ duration: 1.2, delay: i * 0.03, repeat: Infinity }}
            className={cn('w-[3px] rounded-full', phase === 'speaking' ? 'bg-accent' : phase === 'listening' ? 'bg-primary' : 'bg-line-strong')} />
        ))}
      </div>

      <div className="max-h-44 space-y-2 overflow-y-auto py-2">
        {turns.length === 0 && <p className="py-4 text-center text-[11px] text-text-muted">اضغط «ابدأ المكالمة» — يتصل الوكيل فعلياً عبر محرك المنصة</p>}
        {turns.map((t, i) => (
          <div key={i} className={cn('max-w-[85%] rounded-xl px-3 py-2 text-[11.5px] leading-6 text-text-main', t.speaker === 'agent' ? 'bg-accent-soft' : 'ms-auto bg-secondary')}>{t.text}</div>
        ))}
        {phase === 'thinking' && (
          <div className="flex gap-1 px-2">
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-text-muted" />
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-text-muted [animation-delay:150ms]" />
            <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-text-muted [animation-delay:300ms]" />
          </div>
        )}
      </div>

      {active && (
        <div className="flex items-center gap-2 border-t border-line/60 pt-3">
          <button onClick={mic} title="تحدث" className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary transition hover:bg-primary/20">
            {phase === 'listening' ? <Volume2 className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
          </button>
          <input value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send(input)}
            placeholder="اكتب رسالتك أو تحدث…" className="h-9 flex-1 rounded-lg border border-line bg-secondary px-3 text-[11.5px] text-text-main outline-none transition focus:border-accent" />
          <Button size="sm" disabled={!input.trim()} onClick={() => send(input)}>إرسال</Button>
        </div>
      )}

      {error && <p className="mt-2 rounded-lg bg-danger/10 px-3 py-2 text-[11px] text-danger">{error}</p>}
      <p className="mt-2 flex items-center gap-1.5 text-[9.5px] text-text-muted">
        <Waves className="h-3 w-3" />محرك صوت حقيقي (Groq Orpheus) — بلا تسجيل، عبر ويدجت المنصة
      </p>
    </div>
  );
}
