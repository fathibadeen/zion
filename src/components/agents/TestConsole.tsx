import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity, Bot, Check, CircleSlash, Coins, Ear, Hand, Mic, MicOff, PhoneCall,
  PhoneForwarded, Play, Radio, Send, Square, Volume2, VolumeX, X,
} from 'lucide-react';
import { api, authHeaders } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { useCallDetail, useTransferDestinations } from '../../hooks/queries';
import { Badge, Button, Card, Modal, Switch } from '../ui';
import { EngineModePill, Waveform } from '../bits';
import { LiveStt } from '../../lib/liveStt';
import { AudioScheduler } from '../../lib/audioScheduler';
import { streamTurn } from '../../lib/turnStream';
import { voiceLabel } from '../../lib/voices';
import { fmtCost, fmtDuration, fmtNum } from '../../lib/format';
import { cn, shortId } from '../../lib/utils';
import type {
  EngineEndResult, EngineSessionResult, Agent,
} from '../../types';

/* eslint-disable @typescript-eslint/no-explicit-any */

interface ChatMessage {
  id: string;
  speaker: 'agent' | 'caller' | 'system';
  text: string;
  chunks?: string[];
  playedChunks?: number;
  cancelledAt?: number | null;
  generation?: number;
  intent?: string;
}

const INTENT_LABELS: Record<string, string> = {
  greeting: 'ترحيب', hours: 'ساعات العمل', booking: 'حجز موعد', reschedule: 'تعديل موعد',
  cancel: 'إلغاء', pricing: 'استفسار سعر', insurance: 'تأمين', services: 'خدمات',
  location: 'الموقع', doctor: 'استفسار عن طبيب', policy: 'سياسة', complaint: 'شكوى',
  transfer: 'طلب تحويل', confirm: 'تأكيد', farewell: 'إنهاء', unknown: 'غير محدد',
};

export default function TestConsole({ agent, organizationId }: { agent: Agent; organizationId: string }) {
  const { push } = useToast();
  const queryClient = useQueryClient();

  const [session, setSession] = useState<EngineSessionResult | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [autoplay, setAutoplay] = useState(true);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [activeChunk, setActiveChunk] = useState<{ msgId: string; index: number } | null>(null);
  const [interruptedNext, setInterruptedNext] = useState(false);
  const [endSummary, setEndSummary] = useState<EngineEndResult | null>(null);
  const [endOpen, setEndOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [listening, setListening] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  /* أرقام حيّة بدل «الإحساس»: زمن أول صوت وزمن النص النهائي وعدد المقاطعات */
  const [latency, setLatency] = useState<{ ttfa: number | null; sttFinal: number | null; bargeIns: number }>({ ttfa: null, sttFinal: null, bargeIns: 0 });

  const cancelRef = useRef(false);
  const [ttsMode, setTtsMode] = useState<'provider' | null>(null);
  /* مشغّل صوت واحد لكل الشاشة — نفس جدولة ساعة المكالمة (بلا فواصل ولا تداخل) */
  const playerRef = useRef<AudioScheduler | null>(null);
  const turnAbortRef = useRef<AbortController | null>(null);
  const rtSessionRef = useRef<string | null>(null);
  /** جملة وصلت أثناء دورة جارية — تُرسل فور انتهائها بدل إسقاطها */
  const pendingRef = useRef<string | null>(null);
  const player = () => (playerRef.current ??= new AudioScheduler());
  const scrollRef = useRef<HTMLDivElement>(null);
  const liveSttRef = useRef<LiveStt | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micCtxRef = useRef<AudioContext | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const listeningRef = useRef(false);
  const sendRef = useRef<(text: string, source?: 'text' | 'deepgram') => Promise<void>>(async () => {});
  /* كشف المقاطعة الصوتية (طاقة الميكروفون) أثناء نطق الوكيل */
  const speakingRef = useRef<string | null>(null);
  const agentAudioStartRef = useRef(0);
  const bargeStreakRef = useRef(0);
  const levelDataRef = useRef<Uint8Array | null>(null);

  const callId = session?.call_id || endSummary?.call_id || null;
  const detail = useCallDetail(organizationId, callId);
  const destinations = useTransferDestinations(organizationId);
  const isActive = detail.data ? detail.data.call.status === 'active' : Boolean(session) && !endSummary;

  /* ------------------------------- بدء الجلسة ------------------------------ */
  const startSession = useCallback(async () => {
    setStarting(true);
    setError(null);
    setMessages([]);
    setEndSummary(null);
    setSession(null);
    try {
      const result = await api<EngineSessionResult>('/api/engine/session', {
        method: 'POST',
        orgId: organizationId,
        body: { agent_id: agent.id },
      });
      setSession(result);
      setMessages([
        { id: 'greet', speaker: 'agent', text: result.greeting, chunks: result.chunks, playedChunks: 0, generation: result.generation_id },
      ]);
      queryClient.invalidateQueries({ queryKey: ['calls'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      cancelRef.current = false;
      setSpeakingMsgId('greet');
      void playParts(result.chunks?.length ? result.chunks : [result.greeting]).finally(() => {
        setMessages((prev) => prev.map((m) => (m.id === 'greet' ? { ...m, playedChunks: m.chunks?.length || 0 } : m)));
        setSpeakingMsgId((cur) => (cur === 'greet' ? null : cur));
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر بدء الجلسة');
    } finally {
      setStarting(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.id, organizationId]);

  useEffect(() => {
    startSession();
    return () => {
      turnAbortRef.current?.abort('unmount');
      playerRef.current?.dispose();
      playerRef.current = null;
      cancelRef.current = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startSession]);

  /* مؤقت المدة */
  useEffect(() => {
    if (!session || endSummary) return;
    const started = new Date(detail.data?.call.started_at || Date.now()).getTime();
    const timer = setInterval(() => setElapsed(Math.max(0, Math.round((Date.now() - started) / 1000))), 1000);
    return () => clearInterval(timer);
  }, [session, endSummary, detail.data?.call.started_at]);

  /* تمرير تلقائي */
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, speakingMsgId]);

  /* ---------------------------- تشغيل الصوت --------------------------- */
  const waitPlayerIdle = (p: AudioScheduler) => new Promise<void>((resolve) => {
    const tick = () => { if (p.busy) setTimeout(tick, 120); else resolve(); };
    tick();
  });

  /** نص جاهز (ترحيب/إعادة تشغيل) → صوت الوكيل السعودي من مزود المنصة. */
  const playTextAsync = (text: string) => new Promise<void>((resolve) => {
    if (!text.trim()) { resolve(); return; }
    if (!autoplay) { setTimeout(resolve, Math.max(700, text.length * 55)); return; }
    api<{ audio_base64: string; format: string; sample_rate?: number }>('/api/voices', {
      method: 'POST',
      body: { organization_id: organizationId, text, voice_id: agent.voice_id },
    })
      .then(async (result) => {
        setTtsMode('provider');
        const p = player();
        const ok = result.format === 'pcm16'
          ? p.pushPcm16(result.audio_base64, Number(result.sample_rate) || 24000)
          : await p.pushEncoded(result.audio_base64, result.format);
        if (!ok) { resolve(); return; }
        await waitPlayerIdle(p);
        resolve();
      })
      .catch((err) => {
        push(err instanceof Error ? `تعذر توليد صوت الوكيل — ${err.message}` : 'تعذر توليد صوت الوكيل من المزود', 'error');
        resolve();
      });
  });

  const playParts = async (parts: string[]) => {
    for (const part of parts) {
      if (cancelRef.current) return;
      setActiveChunk(null);
      await playTextAsync(part);
    }
  };

  /* --------------------------------- المقاطعة ------------------------------- */
  /** مقاطعة واحدة: تُغلق بث الدورة على الخادم وتُسكت كل صوت مجدول. */
  const interrupt = () => {
    liveSttRef.current?.stopPreroll();
    cancelRef.current = true;
    turnAbortRef.current?.abort('barge-in');
    turnAbortRef.current = null;
    player().stopAll();
    if (speakingMsgId) {
      setMessages((prev) => prev.map((m) => (m.id === speakingMsgId && m.cancelledAt == null
        ? { ...m, cancelledAt: m.playedChunks || 0 } : m)));
    }
    setSpeakingMsgId(null);
    setActiveChunk(null);
    setInterruptedNext(true);
    push('أوقفت الرد الجاري (البث والصوت) — الدورة القادمة تُرسل كمقاطعة', 'info');
  };

  /* مرجع محدّث لآخر interrupt — حلقة الطاقة تعمل خارج دورة التصيير */
  const interruptRef = useRef(interrupt);
  useEffect(() => { interruptRef.current = interrupt; });

  /* ---------------------------------- إرسال -------------------------------- */
  const send = async (text: string, source: 'text' | 'deepgram' = 'text') => {
    const utterance = text.trim();
    if (!utterance || !session) return;
    if (busy) { pendingRef.current = utterance; return; }
    const wasInterrupted = interruptedNext || Boolean(speakingMsgId);
    if (speakingMsgId) interrupt();

    setInterruptedNext(false);
    setInput('');
    setBusy(true);
    setMessages((prev) => [...prev, { id: `c-${Date.now()}`, speaker: 'caller', text: utterance }]);
    const sentAt = performance.now();
    let firstAudioSeen = false;

    const msgId = `a-${Date.now()}`;
    const abort = new AbortController();
    turnAbortRef.current = abort;
    cancelRef.current = false;
    let reply = '';
    try {
      // نفس مسار المكالمة والودجت: رد متدفق + صوت PCM16 يُسمع بعد أول جملة
      await streamTurn({
        url: '/api/engine/stream',
        headers: await authHeaders(),
        signal: abort.signal,
        body: {
          organization_id: organizationId,
          call_id: session.call_id,
          realtime_session_id: rtSessionRef.current,
          utterance,
          interrupt: wasInterrupted,
          channel: 'browser',
          voice_id: agent.voice_id,
          audio_format: 'pcm16',
          stt_source: source,
        },
      }, {
        onSession: (id) => { if (id) rtSessionRef.current = id; },
        onAudio: (audio) => {
          if (!firstAudioSeen) {
            firstAudioSeen = true;
            agentAudioStartRef.current = Date.now();
            setLatency((prev) => ({ ...prev, ttfa: Math.round(performance.now() - sentAt) }));
          }
          reply = `${reply} ${audio.text}`.trim();
          const text = reply;
          setMessages((prev) => (
            prev.some((m) => m.id === msgId)
              ? prev.map((m) => (m.id === msgId ? { ...m, text } : m))
              : [...prev, { id: msgId, speaker: 'agent', text, chunks: [], playedChunks: 0 }]
          ));
          setSpeakingMsgId((cur) => cur ?? msgId);
          if (!autoplay || !audio.audioBase64) return;
          const p = player();
          if (audio.format === 'pcm16') p.pushPcm16(audio.audioBase64, Number(audio.sampleRate) || 24000);
          else void p.pushEncoded(audio.audioBase64, audio.format);
        },
        onDone: (text) => {
          if (!text) return;
          setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, text } : m)));
        },
        onInterrupted: () => { player().stopAll(); },
      });
      queryClient.invalidateQueries({ queryKey: ['call-detail'] });
      if (autoplay) await waitPlayerIdle(player());
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        push(err instanceof Error ? err.message : 'تعذر معالجة الدورة', 'error');
      }
    } finally {
      if (turnAbortRef.current === abort) turnAbortRef.current = null;
      setSpeakingMsgId((cur) => (cur === msgId ? null : cur));
      setActiveChunk(null);
      setBusy(false);
      const queued = pendingRef.current;
      pendingRef.current = null;
      if (queued) void sendRef.current(queued, 'deepgram');
    }
  };

  /* -------------------------------- الميكروفون ------------------------------ */
  /*
   * الميكروفون هنا يستخدم نفس محرّك الودجت: بثّ Deepgram على الخادم
   * (stt_open/stt_chunk/stt_close) — لا Web Speech API، فلا تعارض بينهما
   * ولا خطأ «already started»، والنص النهائي يصل بعد ~400ms صمت.
   */
  const stopMic = useCallback(() => {
    listeningRef.current = false;
    setListening(false);
    liveSttRef.current?.stop();
  }, []);

  const startMic = useCallback(async () => {
    try {
      if (!liveSttRef.current) {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        const Ctx = window.AudioContext || (window as any).webkitAudioContext;
        if (!Ctx) throw new Error('متصفحك لا يدعم تحليل الصوت');
        const ctx: AudioContext = new Ctx();
        micStreamRef.current = stream;
        micCtxRef.current = ctx;
        if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
        /* محلّل الطاقة: أساس المقاطعة الصوتية في شاشة الاختبار (كما في الودجت) */
        try {
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          analyser.smoothingTimeConstant = 0.6;
          source.connect(analyser);
          micAnalyserRef.current = analyser;
          levelDataRef.current = new Uint8Array(analyser.frequencyBinCount);
        } catch { /* التحليل اختياري */ }
        const stt = new LiveStt({
          send: (body) => api<Record<string, any>>('/api/engine/stt', { method: 'POST', orgId: organizationId, body }),
          onPartial: (text) => setInput(text),
          onFinal: (text, meta) => {
            setInput('');
            setLatency((prev) => ({ ...prev, sttFinal: meta.latencyMs }));
            void sendRef.current(text, 'deepgram');
          },
          onReady: () => setListening(true),
          onError: (err) => {
            const message = err instanceof Error ? err.message : String(err || '');
            push(message || 'تعذر التعرف الصوتي على الخادم', 'error');
            listeningRef.current = false;
            setListening(false);
          },
        });
        stt.attach(ctx, stream);
        liveSttRef.current = stt;
      }
      listeningRef.current = true;
      setListening(true);
      const ok = await liveSttRef.current.start();
      if (!ok) { listeningRef.current = false; setListening(false); }
      if (speakingMsgId) interrupt();
    } catch (err: any) {
      const message = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError'
        ? 'المتصفح منع الميكروفون — اسمح بالوصول من إعدادات الموقع'
        : String(err?.message || 'تعذر فتح الميكروفون');
      push(message, 'error');
      listeningRef.current = false;
      setListening(false);
    }
  }, [organizationId, push, speakingMsgId, interrupt]);

  const toggleMic = () => {
    if (listeningRef.current) stopMic();
    else void startMic();
  };

  /* مرجع الإرسال محدّث لجلسة التعرّف (تعمل خارج دورة التصيير) */
  useEffect(() => { sendRef.current = send; });

  /*
   * أثناء نطق الوكيل: نتوقف عن الإرسال (منع الصدى) لكن نجمع آخر 1.4s من صوت
   * المتصل، ونراقب طاقته. طاقة متصاعدة ≥150ms = مقاطعة حقيقية: يُقطع الصوت
   * والرد معاً، ويُرسَل ما قبل المقاطعة فلا تُبتر أول كلمة. نفس سلوك الودجت.
   */
  useEffect(() => {
    const stt = liveSttRef.current;
    speakingRef.current = speakingMsgId;
    if (speakingMsgId) {
      agentAudioStartRef.current = Date.now();
      // يوقف الإرسال (منع الصدى) لكن **يُبقي جلسة Deepgram مفتوحة** للاستئناف الفوري
      stt?.pause();
      stt?.startPreroll(1400);
    } else {
      stt?.stopPreroll();
      bargeStreakRef.current = 0;
      if (listeningRef.current) void stt?.start();
    }
  }, [speakingMsgId]);

  useEffect(() => {
    const id = window.setInterval(() => {
      if (!speakingRef.current) return;
      const analyser = micAnalyserRef.current;
      const data = levelDataRef.current;
      if (!analyser || !data) return;
      if (Date.now() - agentAudioStartRef.current < 380) return;
      analyser.getByteFrequencyData(data as any);
      let sum = 0;
      for (let i = 2; i < 48 && i < data.length; i += 1) sum += data[i];
      const level = sum / (46 * 255);
      bargeStreakRef.current = level > 0.22 ? bargeStreakRef.current + 1 : 0;
      if (bargeStreakRef.current < 3) return;
      bargeStreakRef.current = 0;
      const stt = liveSttRef.current;
      // نأخذ ما قبل المقاطعة قبل أن يُفرّغه interrupt()
      stt?.prime(700);
      setLatency((prev) => ({ ...prev, bargeIns: prev.bargeIns + 1 }));
      interruptRef.current?.();
      listeningRef.current = true;
      setListening(true);
      void stt?.start();
    }, 50);
    return () => window.clearInterval(id);
  }, []);

  /* تنظيف كامل لموارد الميكروفون عند مغادرة الصفحة */
  useEffect(() => () => {
    liveSttRef.current?.dispose();
    liveSttRef.current = null;
    micStreamRef.current?.getTracks().forEach((t) => t.stop());
    micStreamRef.current = null;
    const ctx = micCtxRef.current;
    if (ctx) void ctx.close().catch(() => {});
    micCtxRef.current = null;
  }, []);

  /* --------------------------------- التحويل -------------------------------- */
  const doTransfer = async (destinationId: string) => {
    if (!session) return;
    setTransferring(true);
    try {
      cancelRef.current = true;
      player().stopAll();
      const result = await api<{ connected: boolean; destination: { label: string; number: string }; mode: string; message?: string }>('/api/engine/transfer', {
        method: 'POST',
        orgId: organizationId,
        body: { call_id: session.call_id, destination_id: destinationId },
      });
      if (result.connected) {
        setMessages((prev) => [...prev, { id: `s-${Date.now()}`, speaker: 'system', text: `تم تحويل المكالمة إلى ${result.destination?.label} (${result.destination?.number}) عبر جسر ARI — استراتيجية ${result.mode === 'simulated' ? 'محاكاة' : 'إنتاج'}` }]);
        push('تم تحويل المكالمة لموظف بشري', 'success');
      } else {
        push(result.message || 'تعذر التحويل — سيتم إبلاغ المتصل', 'error');
      }
      setTransferOpen(false);
      queryClient.invalidateQueries({ queryKey: ['call-detail'] });
      queryClient.invalidateQueries({ queryKey: ['calls'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر التحويل', 'error');
    } finally {
      setTransferring(false);
    }
  };

  /* --------------------------------- الإنهاء -------------------------------- */
  const endCall = async (outcome: 'resolved' | 'abandoned' | 'failed') => {
    if (!session) return;
    cancelRef.current = true;
    player().stopAll();
    setBusy(true);
    try {
      const summary = await api<EngineEndResult>('/api/engine/end', {
        method: 'POST',
        orgId: organizationId,
        body: { call_id: session.call_id, outcome },
      });
      setEndSummary(summary);
      setEndOpen(false);
      setMessages((prev) => [...prev, { id: `s-${Date.now()}`, speaker: 'system', text: 'انتهت المكالمة — تم حفظ التفريغ والأحداث والاستهلاك' }]);
      queryClient.invalidateQueries({ queryKey: ['calls'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['usage'] });
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر إنهاء الجلسة', 'error');
    } finally {
      setBusy(false);
    }
  };

  const replay = (message: ChatMessage) => {
    cancelRef.current = false;
    setSpeakingMsgId(message.id);
    void playParts(message.chunks?.length ? message.chunks : [message.text]).finally(() => {
      setMessages((prev) => prev.map((m) => (m.id === message.id ? { ...m, playedChunks: m.chunks?.length || 0 } : m)));
      setSpeakingMsgId((cur) => (cur === message.id ? null : cur));
    });
  };

  const usageTotals = (detail.data?.usage || []).reduce(
    (acc, u) => {
      acc[u.usage_type] = (acc[u.usage_type] || 0) + u.quantity;
      acc.cost += u.estimated_cost || 0;
      return acc;
    },
    {} as Record<string, number>
  );

  const authorizedDestinations = (destinations.data || []).filter((d) => d.is_authorized);

  return (
    <div className="space-y-4">
      {/* Session bar */}
      <Card className="flex flex-wrap items-center gap-3 px-4 py-3">
        <div className="flex items-center gap-3">
          <div className={cn('relative flex h-10 w-10 items-center justify-center rounded-xl border', isActive ? 'border-brand-500/30 bg-brand-500/10 text-brand-300' : 'border-line bg-ink-800 text-text-secondary')}>
            <Bot className="h-5 w-5" />
            {isActive && <span className="pulse-dot absolute -top-1 -end-1 h-2.5 w-2.5 rounded-full bg-brand-400 ring-2 ring-ink-850" />}
          </div>
          <div>
            <p className="text-[14px] font-semibold text-text-main">{agent.name}</p>
            <p className="text-[11px] text-text-secondary">
              {voiceLabel(agent.voice_id)} · {session ? `الجلسة ${shortId(session.session_id)}` : '—'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 rounded-xl border border-line/70 bg-ink-900/60 px-3 py-1.5">
          <PhoneCall className="h-4 w-4 text-text-secondary" />
          <span className="font-mono text-[13px] text-text-main">{fmtDuration(endSummary?.duration_seconds ?? elapsed)}</span>
          <span className="text-[11px] text-text-secondary">مدة الجلسة</span>
        </div>
        <div className="hidden items-center gap-2 sm:flex">
          <Badge tone="slate">جيل الرد: {messages.filter((m) => m.speaker === 'agent').length}</Badge>
          {latency.ttfa != null && <Badge tone="slate">أول صوت {(latency.ttfa / 1000).toFixed(2)}s</Badge>}
          {latency.sttFinal != null && <Badge tone="slate">STT {latency.sttFinal}ms</Badge>}
          {(latency.bargeIns > 0 || messages.some((m) => m.cancelledAt != null)) && <Badge tone="amber">مقاطعة ✓{latency.bargeIns > 0 ? ` ×${latency.bargeIns}` : ''}</Badge>}
        </div>
        <div className="flex-1" />
        <div className="flex items-center gap-2">
          {session && isActive && (
            <>
              <Button variant="outline" size="sm" icon={<PhoneForwarded className="h-4 w-4" />} onClick={() => setTransferOpen(true)}>
                تحويل لموظف
              </Button>
              <Button variant="secondary" size="sm" icon={<Square className="h-3.5 w-3.5" />} onClick={() => setEndOpen(true)}>
                إنهاء المكالمة
              </Button>
            </>
          )}
          {!session && !starting && (
            <Button size="sm" icon={<Play className="h-4 w-4" />} onClick={startSession}>جلسة جديدة</Button>
          )}
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        {/* Chat */}
        <Card className="flex min-h-[560px] flex-col">
          <div className="flex items-center justify-between border-b border-line/60 px-4 py-3">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-text-main">
              <Radio className="h-4 w-4 text-brand-400" />
              محاكاة مكالمة حقيقية
            </div>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-2 text-[11px] text-text-muted">
                {autoplay ? <Volume2 className="h-4 w-4 text-brand-400" /> : <VolumeX className="h-4 w-4" />}
                تشغيل الصوت
                <Switch checked={autoplay} onChange={setAutoplay} label="تشغيل الصوت" />
                {autoplay && (
                  <span className={cn('rounded-full border px-2 py-0.5 text-[10px]', ttsMode === 'provider' ? 'border-brand-500/30 bg-brand-500/10 text-brand-300' : 'border-amber-500/30 bg-amber-500/10 text-amber-300')}>
                    {ttsMode === 'provider' ? `صوت الوكيل السعودي (${voiceLabel(agent.voice_id)})` : 'جارٍ التوليد من المزود…'}
                  </span>
                )}
              </label>
              <EngineModePill mode={session?.engine?.mode} compact />
            </div>
          </div>

          <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto px-4 py-5" style={{ maxHeight: 460 }}>
            {starting && (
              <div className="flex items-center justify-center gap-3 py-16 text-text-secondary">
                <Waveform active bars={20} />
                <span className="text-[13px]">جارٍ فتح قناة المكالمة مع المحرك…</span>
              </div>
            )}
            {error && (
              <div className="rounded-xl border border-red-500/20 bg-red-500/5 p-4 text-[13px] text-red-300">{error}</div>
            )}
            {messages.map((message) => (
              <MessageBubble
                key={message.id}
                message={message}
                speaking={speakingMsgId === message.id}
                activeChunk={activeChunk?.msgId === message.id ? activeChunk.index : null}
                onReplay={() => replay(message)}
              />
            ))}
            {busy && (
              <div className="flex items-center gap-2 text-[12px] text-text-secondary">
                <span className="flex gap-1">
                  {[0, 1, 2].map((i) => (
                    <span key={i} className="pulse-dot h-1.5 w-1.5 rounded-full bg-brand-400" style={{ animationDelay: `${i * 0.2}s` }} />
                  ))}
                </span>
                المحرك يعالج: STT ← نية ← رد ← تقسيم جمل ← TTS
              </div>
            )}
          </div>

          {/* Input */}
          <div className="border-t border-line/60 p-3">
            {speakingMsgId && (
              <div className="mb-2 flex items-center justify-between rounded-xl border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2">
                <div className="flex items-center gap-2.5">
                  <Waveform active bars={16} className="h-5" />
                  <span className="text-[12px] text-amber-200">الوكيل يتكلم الآن — اضغط المقاطعة لاختبار Barge-in</span>
                </div>
                <Button variant="outline" size="sm" icon={<Hand className="h-3.5 w-3.5" />} onClick={interrupt}>
                  قاطع الوكيل
                </Button>
              </div>
            )}
            {interruptedNext && !speakingMsgId && (
              <div className="mb-2 flex items-center gap-2 rounded-xl border border-brand-500/25 bg-brand-500/[0.05] px-3 py-2 text-[12px] text-brand-200">
                <Check className="h-3.5 w-3.5" />
                تم إلغاء التشغيل والرد المعلق — الدورة القادمة ترسل مع interrupted=true وجيل رد جديد
              </div>
            )}
            <div className="flex items-end gap-2">
              <Button
                type="button"
                variant={listening ? 'primary' : 'secondary'}
                className="h-10 w-10 shrink-0 rounded-xl p-0"
                onClick={toggleMic}
                aria-label="ميكروفون"
                icon={listening ? <Ear className="h-4.5 w-4.5" style={{ width: 18, height: 18 }} /> : <Mic className="h-4.5 w-4.5" style={{ width: 18, height: 18 }} />}
              />
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    send(input);
                  }
                }}
                dir="rtl"
                rows={1}
                disabled={!session || Boolean(endSummary) || busy}
                placeholder={listening ? 'أتكلم الآن… سيُرسل تلقائياً' : 'اكتب كلام المتصل… (مثال: أبغى أحجز موعد بكرا الصبح)'}
                className="max-h-28 min-h-10 flex-1 resize-none rounded-xl border border-line bg-ink-900/80 px-3.5 py-2.5 text-sm text-text-main placeholder:text-text-secondary focus:border-brand-500/50 focus:outline-none focus:ring-2 focus:ring-brand-500/20 disabled:opacity-50"
                style={{ height: 42 }}
              />
              <Button
                type="button"
                className="h-10 shrink-0"
                loading={busy}
                disabled={!input.trim() || !session || Boolean(endSummary)}
                onClick={() => send(input)}
                icon={<Send className="h-4 w-4 -scale-x-100" />}
              >
                إرسال
              </Button>
            </div>
            <p className="mt-2 text-[10.5px] leading-4 text-text-secondary">
              كل دورة تمر عبر المحرك فعلياً: VAD → بثّ Deepgram (الاحتياطي Groq Whisper) → نية وكيانات → LLM → بث الرد جملة بجملة → TTS من مزود الوكيل «{voiceLabel(agent.voice_id)}» —
              وتُسجّل الأحداث والتفريغ والاستهلاك في قاعدة بياناتك.
            </p>
          </div>
        </Card>

        {/* Side panel */}
        <div className="space-y-4">
          <Card className="p-4">
            <p className="mb-3 flex items-center gap-2 text-[13px] font-semibold text-text-main">
              <Activity className="h-4 w-4 text-brand-400" /> أحداث المحرك المباشرة
            </p>
            <div className="max-h-72 space-y-2 overflow-y-auto pe-1">
              {(detail.data?.events || []).length === 0 ? (
                <p className="py-4 text-center text-[12px] text-text-secondary">بانتظار الأحداث…</p>
              ) : (
                (detail.data?.events || []).slice().reverse().slice(0, 24).map((event) => (
                  <div key={event.id} className="rounded-lg border border-line/60 bg-ink-900/50 px-3 py-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10.5px] text-glow-300" dir="ltr">{event.event_type}</span>
                      {event.event_type.startsWith('vad.barge') && <Badge tone="amber">مقاطعة</Badge>}
                      {event.event_type.startsWith('transfer') && <Badge tone="sky">تحويل</Badge>}
                    </div>
                    {event.payload && Object.keys(event.payload).length > 0 && (
                      <p className="mt-1 truncate text-[10.5px] text-text-secondary" dir="ltr">
                        {JSON.stringify(event.payload).slice(0, 110)}
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>
          </Card>

          <Card className="p-4">
            <p className="mb-3 flex items-center gap-2 text-[13px] font-semibold text-text-main">
              <Coins className="h-4 w-4 text-brand-400" /> استهلاك الجلسة
            </p>
            <div className="space-y-2.5 text-[12px]">
              {[
                { label: 'دقائق STT', value: usageTotals.stt_minutes, fmt: (v: number) => v.toFixed(2) },
                { label: 'أحرف TTS', value: usageTotals.tts_characters, fmt: (v: number) => fmtNum(v) },
                { label: 'توكن LLM', value: usageTotals.llm_tokens, fmt: (v: number) => fmtNum(v) },
                { label: 'دقائق اتصال', value: usageTotals.telephony_minutes, fmt: (v: number) => v.toFixed(1) },
              ].map((row) => (
                <div key={row.label} className="flex items-center justify-between rounded-lg bg-ink-900/50 px-3 py-2">
                  <span className="text-text-muted">{row.label}</span>
                  <span className="font-mono text-text-main">{row.fmt(row.value || 0)}</span>
                </div>
              ))}
              <div className="flex items-center justify-between rounded-lg border border-brand-500/20 bg-brand-500/[0.06] px-3 py-2.5">
                <span className="text-brand-200">التكلفة التقديرية</span>
                <span className="font-mono text-brand-300">{fmtCost(usageTotals.cost || 0)}</span>
              </div>
            </div>
          </Card>

          <Card className="p-4">
            <p className="mb-3 text-[13px] font-semibold text-text-main">مسار الجلسة في المحرك</p>
            <ol className="space-y-2 text-[11.5px] leading-5 text-text-secondary">
              {[
                'قناة Asterisk/ARI → External Media (slin16)',
                'VAD (Silero) + مهلة صمت 700ms',
                'STT: بثّ Deepgram (احتياطي Groq Whisper)',
                'Conversation Manager + معرفة الشركة',
                'LLM: Groq (llama-3.3-70b)',
                'Response Chunker ≤ 200 حرف/جملة',
                `TTS: Orpheus Saudi — صوت ${voiceLabel(agent.voice_id)}`,
                'طابور تشغيل + إلغاء عند المقاطعة',
              ].map((line, i) => (
                <li key={i} className="flex items-start gap-2">
                  <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-ink-700 font-mono text-[9px] text-text-muted">{i + 1}</span>
                  <span dir="rtl" className="text-text-muted">{line}</span>
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>

      {/* Transfer modal */}
      <Modal
        open={transferOpen}
        onClose={() => setTransferOpen(false)}
        title="تحويل المكالمة لموظف بشري"
        subtitle="عبر Asterisk ARI — الأرقام المصرّح بها فقط"
      >
        <div className="space-y-2.5">
          {authorizedDestinations.length === 0 ? (
            <p className="rounded-xl border border-line/70 bg-secondary/40 p-4 text-[13px] leading-6 text-text-muted">
              لا توجد أرقام تحويل مصرّح بها. أضف رقماً وفعّل التصريح من الإعدادات ← أرقام التحويل.
            </p>
          ) : (
            authorizedDestinations.map((dest) => (
              <button
                key={dest.id}
                onClick={() => doTransfer(dest.id)}
                disabled={transferring}
                className="flex w-full items-center justify-between rounded-xl border border-line bg-ink-900/50 p-4 text-start transition hover:border-brand-500/40 disabled:opacity-50"
              >
                <div>
                  <p className="text-[14px] font-semibold text-text-main">{dest.label}</p>
                  <p className="font-mono text-[12px] text-text-muted" dir="ltr">{dest.number}</p>
                </div>
                <div className="text-end">
                  <Badge tone={dest.strategy === 'attended' ? 'teal' : 'slate'}>{dest.strategy === 'attended' ? 'بإشراف' : 'مباشر'}</Badge>
                  {transferring && <span className="mt-2 block text-[11px] text-text-secondary">جارٍ إنشاء الجسر…</span>}
                </div>
              </button>
            ))
          )}
        </div>
      </Modal>

      {/* End modal */}
      <Modal
        open={endOpen}
        onClose={() => setEndOpen(false)}
        title="إنهاء مكالمة الاختبار"
        subtitle="سيتم حفظ التفريغ النصي والأحداث والاستهلاك"
      >
        <div className="space-y-2.5">
          {[
            { value: 'resolved', label: 'تمت خدمة المتصل بنجاح', desc: 'حل ذاتي دون تحويل' },
            { value: 'abandoned', label: 'المتصل أنهى المكالمة', desc: 'قبل إكمال الطلب' },
            { value: 'failed', label: 'مشكلة فنية', desc: 'خطأ في المحرك أو الاتصال' },
          ].map((option) => (
            <button
              key={option.value}
              disabled={busy}
              onClick={() => endCall(option.value as 'resolved')}
              className="flex w-full items-center justify-between rounded-xl border border-line bg-ink-900/50 p-4 text-start transition hover:border-brand-500/40 disabled:opacity-50"
            >
              <div>
                <p className="text-[14px] font-semibold text-text-main">{option.label}</p>
                <p className="text-[12px] text-text-secondary">{option.desc}</p>
              </div>
              <PhoneCall className="h-4 w-4 text-text-secondary" />
            </button>
          ))}
        </div>
      </Modal>

      {/* Summary modal */}
      <Modal
        open={Boolean(endSummary)}
        onClose={() => setEndSummary(null)}
        title="ملخص المكالمة"
        subtitle={endSummary ? `الجلسة ${shortId(session?.session_id)}` : ''}
        footer={
          <Button variant="ghost" onClick={() => setEndSummary(null)}>إغلاق</Button>
        }
      >
        {endSummary && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              {[
                { label: 'المدة', value: fmtDuration(endSummary.duration_seconds) },
                { label: 'أدوار المحادثة', value: fmtNum(endSummary.turns) },
                { label: 'مقاطعات', value: fmtNum(endSummary.barge_ins) },
                { label: 'النتيجة', value: endSummary.outcome === 'resolved' ? 'حل ذاتي' : endSummary.outcome === 'transferred' ? 'تحويل' : endSummary.outcome },
              ].map((row) => (
                <div key={row.label} className="rounded-xl border border-line/70 bg-ink-900/50 p-3.5 text-center">
                  <p className="text-[11px] text-text-secondary">{row.label}</p>
                  <p className="mt-1 font-mono text-lg font-semibold text-text-main">{row.value}</p>
                </div>
              ))}
            </div>
            <div className="rounded-xl border border-line/70 bg-ink-900/50 p-3.5 text-[12px] text-text-muted">
              <div className="flex justify-between py-1"><span>دقائق STT</span><span className="font-mono text-text-main">{(endSummary.usage.stt_minutes || 0).toFixed(2)}</span></div>
              <div className="flex justify-between py-1"><span>أحرف TTS</span><span className="font-mono text-text-main">{fmtNum(endSummary.usage.tts_characters || 0)}</span></div>
              <div className="flex justify-between py-1"><span>توكن LLM</span><span className="font-mono text-text-main">{fmtNum(endSummary.usage.llm_tokens || 0)}</span></div>
              <div className="flex justify-between border-t border-line/70 pt-2 text-brand-300"><span>تكلفة تقديرية</span><span className="font-mono">{fmtCost(endSummary.usage.cost || 0)}</span></div>
            </div>
            <p className="text-[11.5px] leading-6 text-text-secondary">
              المكالمة محفوظة في سجل مكالمات شركتك مع التفريغ النصي والأحداث — يمكنك مراجعتها من صفحة المكالمات.
            </p>
          </div>
        )}
      </Modal>
    </div>
  );
}

/* ------------------------------ MessageBubble ------------------------------ */
function MessageBubble({
  message, speaking, activeChunk, onReplay,
}: {
  message: ChatMessage;
  speaking: boolean;
  activeChunk: number | null;
  onReplay: () => void;
}) {
  const isAgent = message.speaker === 'agent';
  const isSystem = message.speaker === 'system';
  const chunks = message.chunks || [];
  const cancelled = message.cancelledAt != null;

  if (isSystem) {
    return (
      <div className="flex justify-center">
        <div className="flex items-center gap-2 rounded-full border border-line bg-secondary/50 px-4 py-1.5 text-[11.5px] text-text-muted">
          <CircleSlash className="h-3.5 w-3.5" />
          {message.text}
        </div>
      </div>
    );
  }

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        className={cn('flex gap-3', isAgent ? 'justify-start' : 'justify-end')}
      >
        {isAgent && (
          <div className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-brand-500/30 bg-brand-500/10 text-brand-300">
            <Bot className="h-4 w-4" />
          </div>
        )}
        <div className={cn('max-w-[78%] min-w-0', isAgent ? 'items-start' : 'items-end')}>
          <div className="mb-1 flex items-center gap-2">
            <span className={cn('text-[11px] font-medium', isAgent ? 'text-brand-300' : 'text-text-muted')}>
              {isAgent ? 'الوكيل' : 'المتصل'}
            </span>
            {message.intent && (
              <Badge tone={isAgent ? 'teal' : 'slate'}>
                {INTENT_LABELS[message.intent] || message.intent}
              </Badge>
            )}
            {message.generation && <span className="font-mono text-[9.5px] text-text-secondary" dir="ltr">gen#{message.generation}</span>}
          </div>
          <div
            className={cn(
              'rounded-2xl border px-4 py-3 text-[13.5px] leading-7',
              isAgent
                ? 'border-brand-500/20 bg-brand-500/[0.06] text-text-main'
                : 'border-line bg-ink-800/80 text-text-main',
              cancelled && 'opacity-70'
            )}
          >
            <p className={cn(cancelled && 'line-through decoration-red-400/50')}>{message.text}</p>
            {chunks.length > 0 && (
              <div className="mt-3 border-t border-line/70 pt-2.5">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[10px] text-text-secondary">الجمل المقرر تشغيلها ({chunks.length}) — ≤200 حرف</span>
                  {speaking && <Waveform active bars={12} className="h-4" />}
                </div>
                <div className="space-y-1">
                  {chunks.map((chunk, i) => {
                    const played = (message.playedChunks || 0) > i;
                    const isCurrent = activeChunk === i;
                    const isCancelled = cancelled && i >= (message.cancelledAt || 0);
                    return (
                      <div key={i} className="flex items-center gap-2 text-[11.5px]">
                        <span
                          className={cn(
                            'flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[8px]',
                            isCancelled ? 'bg-red-500/15 text-red-400'
                              : played ? 'bg-brand-500/15 text-brand-400'
                              : isCurrent ? 'bg-glow-500/20 text-glow-300 pulse-dot'
                              : 'bg-white/[0.06] text-text-secondary'
                          )}
                        >
                          {isCancelled ? <X className="h-2.5 w-2.5" /> : played ? <Check className="h-2.5 w-2.5" /> : i + 1}
                        </span>
                        <span className={cn('truncate', isCancelled ? 'text-text-secondary line-through' : 'text-text-muted')} dir="rtl">
                          {chunk}
                        </span>
                      </div>
                    );
                  })}
                </div>
                {isAgent && (
                  <button
                    onClick={onReplay}
                    className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-[10.5px] text-text-muted transition hover:border-brand-500/40 hover:text-brand-300"
                  >
                    <Play className="h-3 w-3" /> إعادة تشغيل الرد
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
        {!isAgent && (
          <div className="mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-line bg-ink-800 text-text-muted">
            <Mic className="h-4 w-4" />
          </div>
        )}
      </motion.div>
    </AnimatePresence>
  );
}
