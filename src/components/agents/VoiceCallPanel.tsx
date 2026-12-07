import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Activity, AlertTriangle, Bot, Check, Loader2, Mic, MicOff, PhoneCall, PhoneOff,
  Radio, Signal, Volume2, Waves, WifiOff, Gauge,
} from 'lucide-react';
import { useToast } from '../../contexts/ToastContext';
import { useAuth } from '../../contexts/AuthContext';
import { Badge, Button, Card } from '../ui';
import { cn } from '../../lib/utils';
import { fmtDuration } from '../../lib/format';
import { voiceLabel } from '../../lib/voices';
import { VoiceCallEngine, type CallPhase, type Diagnostics } from '../../lib/voiceCallEngine';
import type { Agent } from '../../types';

interface Entry { speaker: 'visitor' | 'agent' | 'system'; text: string; interrupted?: boolean }

const MemoDiag = memo(function Diag({ diag }: { diag: Diagnostics }) {
  const rows: [string, string | number][] = [
    ['phase', diag.phase], ['duration', Math.round(diag.durationMs / 1000) + 's'],
    ['turns', diag.turns], ['barge_ins', diag.bargeIns],
    ['generation', diag.generation], ['mic_level', diag.micLevel.toFixed(2)],
    ['stt_ms', diag.sttLatencyMs ?? '—'], ['llm_ms', diag.llmLatencyMs ?? '—'], ['tts_ms', diag.ttsLatencyMs ?? '—'],
    ['reconnects', diag.reconnects], ['audio_errors', diag.audioErrors], ['network_errors', diag.networkErrors],
  ];
  return (
    <div className="space-y-1.5 border-b border-line/70 px-4 py-3 font-mono text-[10.5px]" dir="ltr">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between text-text-secondary">
          <span>{k}</span><span className="text-text-main">{String(v)}</span>
        </div>
      ))}
      {diag.lastError && <p className="text-red-400">last_error: {diag.lastError.slice(0, 60)}</p>}
    </div>
  );
});

const MemoTranscript = memo(function Transcript({ entries, phase }: { entries: Entry[]; phase: CallPhase }) {
  return (
    <>
      {entries.map((e, i) => (
        <motion.div key={i} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
          className={cn('flex gap-2', e.speaker === 'agent' ? 'justify-start' : 'justify-end')}>
          <div className={cn('max-w-[85%] rounded-2xl border px-3 py-2 text-[12px] leading-5',
            e.speaker === 'agent' ? 'border-brand-500/20 bg-brand-500/[0.06] text-text-main' : 'border-line bg-ink-800/80 text-text-main')}>
            {e.text}
            {e.interrupted && <span className="mt-1 block text-[9.5px] text-amber-300">أُلغي بمقاطعتك</span>}
          </div>
        </motion.div>
      ))}
      {phase === 'processing' && (
        <div className="flex items-center gap-2 text-[11px] text-text-secondary">
          <Loader2 className="h-3 w-3 animate-spin text-glow-400" />الوكيل يجهّز رده…
        </div>
      )}
    </>
  );
});

const PHASE_META: Record<CallPhase, { label: string; tone: string; icon: typeof Mic; dot: string }> = {
  idle:        { label: 'جاهز',              tone: 'text-text-muted',   icon: PhoneCall,  dot: 'bg-ink-400' },
  connecting:  { label: 'جارٍ الاتصال…',     tone: 'text-sky-300',     icon: Loader2,    dot: 'bg-sky-400' },
  connected:   { label: 'متصل',              tone: 'text-brand-300',   icon: Check,      dot: 'bg-brand-400' },
  listening:   { label: 'أستمع إليك — تحدث', tone: 'text-brand-300',  icon: Mic,        dot: 'bg-brand-400' },
  processing:  { label: 'يعالج طلبك…',       tone: 'text-glow-300',    icon: Signal,     dot: 'bg-glow-400' },
  speaking:    { label: 'الوكيل يتحدث',      tone: 'text-glow-300',    icon: Volume2,    dot: 'bg-glow-400' },
  interrupted: { label: 'مقاطعة — أستمع',    tone: 'text-amber-300',   icon: Waves,      dot: 'bg-amber-400' },
  reconnecting:{ label: 'إعادة الاتصال…',    tone: 'text-amber-300',   icon: WifiOff,    dot: 'bg-amber-400' },
  muted:       { label: 'الميكروفون مكتوم',  tone: 'text-text-muted',   icon: MicOff,     dot: 'bg-ink-400' },
  ended:       { label: 'انتهت المكالمة',    tone: 'text-text-secondary',   icon: PhoneOff,   dot: 'bg-ink-500' },
  error:       { label: 'خطأ',               tone: 'text-red-300',     icon: AlertTriangle, dot: 'bg-red-400' },
};

export default function VoiceCallPanel({ agent, organizationId }: { agent: Agent; organizationId: string }) {
  const { push } = useToast();
  const { session } = useAuth();
  const [phase, setPhase] = useState<CallPhase>('idle');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [muted, setMuted] = useState(false);
  // مستوى الميكروفون عبر CSS variable (بلا إعادة تصيير 12 مرة/ثانية)
  const waveRef = useRef<HTMLDivElement>(null);
  const setMicLevelCss = useCallback((level: number) => {
    if (waveRef.current) waveRef.current.style.setProperty('--mic', level.toFixed(3));
  }, []);
  const [duration, setDuration] = useState(0);
  const [diag, setDiag] = useState<Diagnostics | null>(null);
  const [showTranscript, setShowTranscript] = useState(true);
  const [showDiag, setShowDiag] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<{ duration_seconds: number; turns: number; barge_ins: number } | null>(null);
  const engineRef = useRef<VoiceCallEngine | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => { (window as any).__sawti_token = session?.access_token || null; }, [session]);

  // مؤقّت المدة (interval واحد — بلا تسرب)
  useEffect(() => {
    if (phase === 'idle' || phase === 'ended') return;
    const t = setInterval(() => {
      const d = engineRef.current?.diagnostics;
      if (d) setDuration(Math.round(d.durationMs / 1000));
    }, 1000);
    return () => clearInterval(t);
  }, [phase]);

  useEffect(() => {
    if (showTranscript) scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [entries.length, showTranscript]);

  // تفكيك المكوّن: إنهاء المكالمة وتنظيف الموارد
  useEffect(() => () => { engineRef.current?.end('abandoned'); }, []);

  const call = useCallback(async () => {
    if (engineRef.current?.isLocked || engineRef.current?.isConnected) return; // منع تكرار النقر
    setSummary(null); setError(null); setEntries([]); setMicLevelCss(0); setDuration(0); setMuted(false);
    const engine = new VoiceCallEngine({
      organizationId, agentId: agent.id, voiceId: agent.voice_id,
      onPhase: (p, meta) => {
        setPhase(p);
        if ((meta as any)?.bargeIn) push('مقاطعة — أوقفت رد الوكيل وأستمع لطلبك', 'info');
      },
      onTranscript: (speaker, text, meta) => setEntries((prev) => [...prev, { speaker, text, interrupted: meta?.interrupted }]),
      onLevel: (l) => setMicLevelCss(l),
      onDiagnostics: (d) => setDiag(d),
      onError: (m) => { setError(m); push(m, 'error'); },
      onEnded: (s) => setSummary(s),
    });
    engineRef.current = engine;
    await engine.start();
  }, [agent.id, agent.voice_id, organizationId, push]);

  const hangUp = useCallback(async () => { await engineRef.current?.end('resolved'); }, []);
  const toggleMute = useCallback(() => {
    setMuted((m) => { engineRef.current?.setMuted(!m); return !m; });
  }, []);

  const meta = PHASE_META[phase];
  const live = phase !== 'idle' && phase !== 'ended' && phase !== 'error';
  const connecting = phase === 'connecting' || phase === 'reconnecting';
  const bars = useMemo(() => Array.from({ length: 28 }, (_, i) => i), []);

  return (
    <div className="space-y-4">
      {/* مساحة المكالمة */}
      <Card className="overflow-hidden">
        <div className="relative grid gap-0 lg:grid-cols-[1fr_360px]">
          {/* المنطقة الرئيسية */}
          <div className="relative flex flex-col items-center justify-center gap-5 px-6 py-10">
            <div className="glow-orb pointer-events-none absolute inset-0 opacity-60" />

            {/* رمز الوكيل + مؤشر الحالة الحقيقي */}
            <div className="relative">
              <motion.div
                animate={{ scale: phase === 'speaking' ? [1, 1.04, 1] : 1, opacity: 1 }}
                transition={{ repeat: phase === 'speaking' ? Infinity : 0, duration: 1.4 }}
                className="flex h-24 w-24 items-center justify-center rounded-3xl border-2 border-brand-500/30 bg-gradient-to-br from-brand-500/15 to-glow-500/10"
              >
                <Bot className="h-11 w-11 text-brand-300" />
              </motion.div>
              <span className={cn('absolute -bottom-1 -end-1 flex h-7 w-7 items-center justify-center rounded-full border-2 border-ink-850', live ? 'bg-ink-800' : 'bg-ink-800')}>
                <span className={cn('h-2.5 w-2.5 rounded-full', live ? meta.dot : 'bg-ink-500', live && 'pulse-dot')} />
              </span>
            </div>

            <div className="text-center">
              <p className="text-[17px] font-bold text-text-main">{agent.name}</p>
              <p className="mt-0.5 text-[12px] text-text-secondary">{voiceLabel(agent.voice_id)} · {agent.dialect === 'saudi' ? 'لهجة سعودية' : agent.dialect}</p>
            </div>

            {/* موجة صوتية تتفاعل مع الصوت الحقيقي (AnalyserNode) أو تشغيل الوكيل */}
            <div
              ref={waveRef}
              className="voice-wave flex h-14 items-center gap-[3px]"
              dir="ltr"
              data-active={phase === 'listening' && !muted ? '1' : '0'}
              data-speaking={phase === 'speaking' ? '1' : '0'}
              style={{ ['--mic' as any]: 0, opacity: live ? 1 : 0.3 }}
            >
              {bars.map((i) => (
                <span key={i} className="voice-bar w-[3.5px] rounded-full bg-gradient-to-t from-brand-600 to-glow-400" style={{ animationDelay: `${(i % 9) * 0.09}s` }} />
              ))}
            </div>

            {/* شريط تلميح المقاطعة أثناء كلام الوكيل */}
            {phase === 'speaking' && (
              <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
                className="inline-flex items-center gap-2 rounded-full border border-glow-500/25 bg-glow-500/[0.07] px-3.5 py-1.5 text-[11.5px] text-glow-300">
                <Waves className="h-3.5 w-3.5" />تحدث الآن لأقاطع الوكيل
              </motion.div>
            )}

            {/* حالة الاتصال + المدة */}
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <span className={cn('inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[12.5px] font-medium', live ? 'border-white/10 bg-secondary/60' : 'border-line/70')}>
                <meta.icon className={cn('h-4 w-4', meta.tone, connecting ? 'animate-spin' : '')} />
                <span className={meta.tone}>{meta.label}</span>
              </span>
              {live && (
                <span className="inline-flex items-center gap-2 rounded-full border border-line px-3.5 py-1.5 font-mono text-[13px] text-text-main">
                  <PhoneCall className="h-3.5 w-3.5 text-text-secondary" />{fmtDuration(duration)}
                </span>
              )}
              {diag && diag.bargeIns > 0 && <Badge tone="amber">{diag.bargeIns} مقاطعة</Badge>}
              {diag && diag.turns > 0 && <Badge tone="slate">{diag.turns} دور</Badge>}
            </div>

            {/* أزرار التحكم — مركزية وواضحة */}
            <div className="mt-2 flex items-center gap-3">
              {live ? (
                <>
                  <button
                    onClick={toggleMute}
                    aria-label={muted ? 'إلغاء الكتم' : 'كتم الميكروفون'}
                    className={cn('flex h-14 w-14 items-center justify-center rounded-full border-2 transition-all',
                      muted ? 'border-amber-500/40 bg-amber-500/15 text-amber-300' : 'border-white/15 bg-secondary/70 text-text-main hover:border-brand-500/40')}
                  >
                    {muted ? <MicOff className="h-6 w-6" /> : <Mic className="h-6 w-6" />}
                  </button>
                  <button
                    onClick={hangUp}
                    aria-label="إنهاء المكالمة"
                    className="flex h-16 w-16 items-center justify-center rounded-full bg-red-500/90 text-text-main shadow-[0_8px_28px_rgba(239,68,68,0.4)] transition-transform hover:scale-105 active:scale-95"
                  >
                    <PhoneOff className="h-7 w-7" />
                  </button>
                </>
              ) : (
                <button
                  onClick={call}
                  disabled={connecting}
                  aria-label="ابدأ المكالمة"
                  className="flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-brand-500 to-glow-500 text-ink-950 shadow-[0_8px_28px_rgba(16,185,129,0.45)] transition-transform hover:scale-105 active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {connecting ? <Loader2 className="h-7 w-7 animate-spin" /> : <PhoneCall className="h-7 w-7" />}
                </button>
              )}
            </div>
            {live && (
              <p className="text-[11px] text-text-secondary">{muted ? 'الميكروفون مكتوم — اضغط زر الميكروفون لاستئناف الاستماع' : 'تحدث مباشرة — أستمع إليك طوال المكالمة، وإن تكلمت أثناء ردّي أقاطعه'}</p>
            )}
            {connecting && <p className="text-[11px] text-sky-300">جارٍ فتح قناة الاتصال…</p>}
            {!live && !connecting && (
              <p className="max-w-xs text-center text-[11px] leading-5 text-text-secondary">
                {phase === 'error' || phase === 'ended' ? (error || 'اتصل من جديد بضغطة واحدة') : 'مكالمة طبيعية بضغطة واحدة — تحدث واستمع بلا أي ضغط للتحدث'}
              </p>
            )}
          </div>

          {/* المحادثة الاختيارية */}
          <div className="flex max-h-[430px] flex-col border-s border-line/70">
            <div className="flex items-center justify-between border-b border-line/70 px-4 py-2.5">
              <button onClick={() => setShowTranscript((v) => !v)} className="text-[11.5px] font-medium text-text-muted transition hover:text-text-main">
                {showTranscript ? 'إخفاء المحادثة' : 'عرض المحادثة'}
              </button>
              <button onClick={() => setShowDiag((v) => !v)} className={cn('inline-flex items-center gap-1.5 text-[11.5px] transition', showDiag ? 'text-glow-300' : 'text-text-secondary hover:text-text-main')}>
                <Gauge className="h-3.5 w-3.5" />تشخيصات
              </button>
            </div>

            {showDiag && diag && <MemoDiag diag={diag} />}

            {showTranscript && (
              <div ref={scrollRef} className="flex-1 space-y-2.5 overflow-y-auto px-4 py-3">
                {entries.length === 0 && (
                  <p className="py-8 text-center text-[11.5px] text-text-secondary">تبدأ المحادثة عند الاتصال</p>
                )}
                <MemoTranscript entries={entries} phase={phase} />
              </div>
            )}
          </div>
        </div>

        {/* تنبيهات الحالة */}
        {error && (
          <div className="flex items-start gap-2 border-t border-red-500/20 bg-red-500/[0.05] px-5 py-3 text-[12px] leading-6 text-red-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              {error}
              {phase === 'error' && <button onClick={call} className="mt-1.5 block text-[11px] text-brand-300 underline">إعادة المحاولة</button>}
            </div>
          </div>
        )}
        {phase === 'reconnecting' && (
          <div className="flex items-center gap-2 border-t border-amber-500/20 bg-amber-500/[0.05] px-5 py-2.5 text-[11.5px] text-amber-200">
            <WifiOff className="h-3.5 w-3.5" />انقطاع الشبكة — إعادة الاتصال تلقائياً (المحاولة {diag?.reconnects || 1}/4)…
          </div>
        )}

        {/* ملخص الإنهاء */}
        {summary && (
          <div className="grid grid-cols-3 gap-2 border-t border-line/70 px-5 py-3">
            {[
              { l: 'المدة', v: fmtDuration(summary.duration_seconds) },
              { l: 'الأدوار', v: String(summary.turns) },
              { l: 'المقاطعات', v: String(summary.barge_ins) },
            ].map((x) => (
              <div key={x.l} className="rounded-xl border border-line/70 bg-ink-900/50 p-2.5 text-center">
                <p className="text-[10px] text-text-secondary">{x.l}</p>
                <p className="mt-0.5 font-mono text-[14px] font-semibold text-text-main">{x.v}</p>
              </div>
            ))}
          </div>
        )}

        <div className="border-t border-line/60 px-5 py-2.5 text-[10.5px] leading-5 text-text-secondary">
          STT مستمر في المتصفح (ar-SA) مع تحويل تلقائي إلى Groq Whisper على الخادم عند حجب/غياب تعرّف المتصفح ·
          التحدث نصف-مزدوج موثوق: الميكروفون مغلق أثناء نطق الوكيل + نافذة صدى + فلترة نصية (لا يسمع الوكيل نفسه) ·
          TTS من Groq Orpheus بجدولة بلا فواصل · المقاطعة بالطاقة: إيقاف فوري + إلغاء الجيل · مستوى الصوت من AnalyserNode حقيقي.
        </div>
      </Card>
    </div>
  );
}
