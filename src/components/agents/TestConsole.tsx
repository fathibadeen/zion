import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity, Bot, Check, CircleSlash, Coins, Ear, Hand, Mic, MicOff, PhoneCall,
  PhoneForwarded, Play, Radio, Send, Square, Volume2, VolumeX, X,
} from 'lucide-react';
import { api } from '../../lib/api';
import { useToast } from '../../contexts/ToastContext';
import { useCallDetail, useTransferDestinations } from '../../hooks/queries';
import { Badge, Button, Card, Modal, Switch } from '../ui';
import { EngineModePill, Waveform } from '../bits';
import { speakArabic, speechSupported, stopSpeaking } from '../../lib/speech';
import { LiveStt } from '../../lib/liveStt';
import { voiceLabel } from '../../lib/voices';
import { fmtCost, fmtDuration, fmtNum } from '../../lib/format';
import { cn, shortId } from '../../lib/utils';
import type {
  EngineEndResult, EngineSessionResult, EngineTurnResult, Agent,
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
  const [providerStatus, setProviderStatus] = useState<EngineTurnResult['provider_status'] | null>(null);

  const cancelRef = useRef(false);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const [browserFallbackNoted, setBrowserFallbackNoted] = useState(false);
  const [ttsMode, setTtsMode] = useState<'provider' | 'browser' | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const liveSttRef = useRef<LiveStt | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micCtxRef = useRef<AudioContext | null>(null);
  const listeningRef = useRef(false);
  const sendRef = useRef<(text: string, source?: 'text' | 'deepgram') => Promise<void>>(async () => {});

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
      speakQueue('greet', result.chunks);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر بدء الجلسة');
    } finally {
      setStarting(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.id, organizationId]);

  useEffect(() => {
    startSession();
    return () => { stopSpeaking(); if (activeAudioRef.current) { activeAudioRef.current.pause(); activeAudioRef.current = null; } cancelRef.current = true; };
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

  /* ---------------------------- تشغيل الصوت بالجمل --------------------------- */
  const speakChunkAsync = (text: string) =>
    new Promise<void>((resolve) => {
      if (!autoplay) {
        setTimeout(resolve, Math.max(700, text.length * 55));
        return;
      }
      // 1) التوليد من مزود الصوت المُعدّ فعلياً — بصوت الوكيل المختار (المفتاح يبقى في الخادم)
      api<{ audio_base64: string; format: string; voice: string; provider: string }>('/api/voices', {
        method: 'POST',
        body: { organization_id: organizationId, text, voice_id: agent.voice_id },
      })
        .then((result) => {
          setTtsMode('provider');
          const audio = new Audio(`data:audio/${result.format === 'wav' ? 'wav' : 'mpeg'};base64,${result.audio_base64}`);
          activeAudioRef.current = audio;
          audio.onended = () => { activeAudioRef.current = null; resolve(); };
          audio.onerror = () => { activeAudioRef.current = null; resolve(); };
          audio.play().catch(() => { activeAudioRef.current = null; resolve(); });
        })
        .catch((err) => {
          // 2) المزود غير مهيّأ/فشل → توضيح واحد واضح ثم معاينة المتصفح كاحتياط
          setTtsMode('browser');
          if (!browserFallbackNoted) {
            setBrowserFallbackNoted(true);
            push(err instanceof Error ? `الصوت من المتصفح مؤقتاً — ${err.message}` : 'تعذر توليد الصوت من المزود — الصوت من المتصفح مؤقتاً', 'error');
          }
          if (!speechSupported) { setTimeout(resolve, Math.max(700, text.length * 55)); return; }
          speakArabic(text, { voiceId: agent.voice_id, onEnd: resolve });
        });
    });

  const speakQueue = async (msgId: string, chunks: string[]) => {
    cancelRef.current = false;
    setSpeakingMsgId(msgId);
    for (let i = 0; i < chunks.length; i++) {
      if (cancelRef.current) {
        setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, cancelledAt: i } : m)));
        break;
      }
      setActiveChunk({ msgId, index: i });
      await speakChunkAsync(chunks[i]);
      setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, playedChunks: Math.max(m.playedChunks || 0, i + 1) } : m)));
    }
    setActiveChunk(null);
    setSpeakingMsgId(null);
  };

  /* --------------------------------- المقاطعة ------------------------------- */
  const stopCurrentAudio = () => {
    if (activeAudioRef.current) {
      activeAudioRef.current.pause();
      activeAudioRef.current = null;
    }
    stopSpeaking();
  };

  const interrupt = () => {
    if (!speakingMsgId) return;
    cancelRef.current = true;
    stopCurrentAudio();
    setSpeakingMsgId(null);
    setActiveChunk(null);
    setInterruptedNext(true);
    push('تم إيقاف تشغيل الرد وإلغاء الجمل المتبقية — المحرك جاهز لكلام المتصل', 'info');
  };

  /* ---------------------------------- إرسال -------------------------------- */
  const send = async (text: string, source: 'text' | 'deepgram' = 'text') => {
    const utterance = text.trim();
    if (!utterance || !session || busy) return;
    const wasInterrupted = interruptedNext || Boolean(speakingMsgId);
    if (speakingMsgId) {
      cancelRef.current = true;
      stopCurrentAudio();
      setMessages((prev) => prev.map((m) => (m.id === speakingMsgId && m.cancelledAt == null ? { ...m, cancelledAt: m.playedChunks || 0 } : m)));
      setSpeakingMsgId(null);
      setActiveChunk(null);
    }
    setInterruptedNext(false);
    setInput('');
    setBusy(true);
    setMessages((prev) => [...prev, { id: `c-${Date.now()}`, speaker: 'caller', text: utterance }]);
    try {
      const result = await api<EngineTurnResult & { provider_status?: EngineTurnResult['provider_status'] }>('/api/engine/turn', {
        method: 'POST',
        orgId: organizationId,
        body: { call_id: session.call_id, utterance, interrupted: wasInterrupted, stt_source: source },
      });
      const msgId = `a-${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        {
          id: msgId,
          speaker: 'agent',
          text: result.reply,
          chunks: result.chunks,
          playedChunks: 0,
          generation: result.generation_id,
          intent: result.intent,
        },
      ]);
      setProviderStatus(result.provider_status || null);
      queryClient.invalidateQueries({ queryKey: ['call-detail'] });
      speakQueue(msgId, result.chunks);
    } catch (err) {
      push(err instanceof Error ? err.message : 'تعذر معالجة الدورة', 'error');
    } finally {
      setBusy(false);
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
        const stt = new LiveStt({
          send: (body) => api<Record<string, any>>('/api/engine/stt', { method: 'POST', orgId: organizationId, body }),
          onPartial: (text) => setInput(text),
          onFinal: (text) => { setInput(''); void sendRef.current(text, 'deepgram'); },
          onReady: () => setListening(true),
          onError: (message) => {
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

  /* لا نستمع أثناء نطق الوكيل (منع الصدى) — نستأنف بعد نهايته */
  useEffect(() => {
    const stt = liveSttRef.current;
    if (!stt) return;
    if (speakingMsgId) stt.pause();
    else if (listeningRef.current) void stt.start();
  }, [speakingMsgId]);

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
      stopSpeaking();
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
    stopSpeaking();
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
    if (message.chunks?.length) speakQueue(message.id, message.chunks);
    else speakArabic(message.text, { voiceId: agent.voice_id });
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
          {messages.some((m) => m.cancelledAt != null) && <Badge tone="amber">مقاطعة ✓</Badge>}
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

      {providerStatus && (
        <Card className="flex flex-wrap items-center gap-3 px-4 py-3">
          <div className="flex items-center gap-2 text-[12.5px] font-semibold text-text-main">
            <Radio className="h-4 w-4 text-brand-400" /> حالة المزودين في هذه الدورة
          </div>
          {(['llm', 'stt', 'tts'] as const).map((key) => {
            const conf = providerStatus[key];
            const live = key === 'llm' ? conf.live !== false && !conf.error : !/محاكاة|معاينة/.test(conf.note || '');
            return (
              <div key={key} className={cn('flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px]', live ? 'border-brand-500/30 bg-brand-500/10 text-brand-200' : 'border-amber-500/30 bg-amber-500/10 text-amber-200')} title={conf.note || ''}>
                <span className={cn('h-1.5 w-1.5 rounded-full', live ? 'bg-brand-400' : 'bg-amber-400')} />
                <span className="font-mono uppercase">{key}</span>
                <span className="text-text-muted">{live ? 'متصل فعلياً' : 'محلي'}</span>
              </div>
            );
          })}
          {providerStatus.llm.error && (
            <p className="w-full text-[11px] leading-5 text-amber-300">⚠ {providerStatus.llm.note}</p>
          )}
        </Card>
      )}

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
                    {ttsMode === 'provider' ? `صوت الوكيل من المزود المُعدّ (${voiceLabel(agent.voice_id)})` : ttsMode === 'browser' ? 'صوت المتصفح مؤقتاً' : 'جارٍ التوليد من المزود…'}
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
              كل دورة تمر عبر المحرك فعلياً: VAD → STT (Groq Whisper Large V3 Turbo) → نية وكيانات → LLM → تقسيم جمل ≤200 حرف → TTS من المزود المُعدّ بصوت الوكيل «{voiceLabel(agent.voice_id)}» —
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
                'STT: Groq Whisper Large V3 Turbo',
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
