/**
 * محرك عميل المكالمة الطبيعية — Full-Duplex v2 (أداء + استقرار + تشخيصات).
 * التحسينات على v1 (بلا تغيير بروتوكول الاتصال أو محرك الخادم — نفس REST API):
 *  - getUserMedia + AnalyserNode لمستوى صوت حقيقي (المؤشر يتفاعل مع الصوت الفعلي)
 *  - VAD محلي (حد أدنى للطاقة) يكتشف بداية الكلام ونهايته ويحفظ أول/آخر الكلمات
 *  - Audio Queue منظّم بالأجيال: منع تداخل الردود + إلغاء فوري + تنظيف كامل للموارد
 *  - إعادة اتصال أُسّية (بلا تكرار) + منع النقر المتكرر (قفل جلسة واحدة)
 *  - تشخيصات قابلة للقياس فقط: مراحل، زمن STT/LLM/TTS، مستوى الدخل، أخطاء، إعادة اتصال
 */

import { PcmCapture, pcmToBase64 } from './pcmCapture';
import { LiveStt } from './liveStt';

export type CallPhase =
  | 'idle' | 'connecting' | 'connected' | 'listening' | 'processing'
  | 'speaking' | 'interrupted' | 'reconnecting' | 'muted' | 'ended' | 'error';

export interface Diagnostics {
  phase: CallPhase;
  startedAt: number | null;
  durationMs: number;
  turns: number;
  bargeIns: number;
  generation: number;
  micLevel: number;          // 0..1 — من AnalyserNode الحقيقي
  sttLatencyMs: number | null;   // زمن آخر جملة STT (بداية→نهاية)
  llmLatencyMs: number | null;   // زمن آخر دورة معالجة
  ttsLatencyMs: number | null;   // زمن آخر توليد صوت
  reconnects: number;
  audioErrors: number;
  networkErrors: number;
  lastError: string | null;
}

export interface VoiceCallOptions {
  apiBase?: string;
  organizationId: string;
  agentId: string;
  voiceId: string;
  onPhase: (phase: CallPhase, meta?: Record<string, unknown>) => void;
  onTranscript: (speaker: 'visitor' | 'agent' | 'system', text: string, meta?: { interrupted?: boolean }) => void;
  onLevel?: (level: number) => void;
  onDiagnostics?: (d: Diagnostics) => void;
  onError?: (message: string) => void;
  onEnded?: (summary: { duration_seconds: number; turns: number; barge_ins: number }) => void;
}

interface QueuedChunk {
  text: string;
  generation: number;
  audio?: HTMLAudioElement;
  /** صوت جاهز من مسار البث (NDJSON) — يُشغَّل مباشرة بدل طلب /api/voices */
  audioBase64?: string | null;
  format?: string | null;
  /** معدل عينة PCM16 القادم من الخادم (virtual) */
  sampleRate?: number | null;
  played: boolean;
  cancelled: boolean;
  /** جلب /api/voices بدأ لهذا المقطع (للمسار الدفعي/الترحيب) */
  fetchStarted?: boolean;
  readyPromise?: Promise<void>;
}

const SILENCE_MS = 800;
const MIN_SPEECH_MS = 320;
const BARGE_GUARD_MS = 380;
const MIC_LEVEL_DECAY = 0.82; // تنعيم المؤشر (منع اهتزاز إعادة التصيير)
/** نافذة صمت بعد نطق الوكيل قبل إعادة فتح الميكروفون — تمنع سماعه لنفسه (صدى السماعة) */
const ECHO_GUARD_MS = 950;
/** عتبة طاقة المقاطعة: أعلى من الصدى والضجيج، وتتطلب إطارين متتاليين */
const BARGE_LEVEL = 0.16;

const AR_DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;
function normalizeArabic(text: string): string {
  return String(text || '').toLowerCase()
    .replace(AR_DIACRITICS, '')
    .replace(/[إأآٱا]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و').replace(/ئ/g, 'ي')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

export class VoiceCallEngine {
  private opts: VoiceCallOptions;
  private recognition: any = null;
  private listening = false;
  private sessionLocked = false;
  private muted = false;
  private session: { call_id: string; session_id: string } | null = null;
  private startedAt = 0;
  private turns = 0;
  private bargeIns = 0;
  private generation = 0;
  private queue: QueuedChunk[] = [];
  private playing = false;
  private pendingAbort: AbortController | null = null;
  private streamAbort: AbortController | null = null;
  /** معرّف جلسة المحرك المتدفقة — يُعاد استخدامه بين الدورات ليبقى السياق */
  private rtSessionId: string | null = null;
  private ended = false;
  private reconnects = 0;
  private audioErrors = 0;
  private networkErrors = 0;
  private lastError: string | null = null;
  private micLevelSmoothed = 0;
  private levelTimer: number | null = null;

  // موارد الصوت الحقيقية (تُنظف عند الإنهاء — منع تسرب)
  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  /** جدولة الصوت: الوقت التالي على ساعة AudioContext — وصلات بلا فواصل */
  private scheduledUntil = 0;
  private activeSources: AudioBufferSourceNode[] = [];
  private finishTimer: number | null = null;
  private pumpRunning = false;
  private rafId: number | null = null;
  private freqData: Uint8Array | null = null;

  /**
   * وضع التعرف: متدفق على الخادم (Deepgram — الافتراضي)، أو متصفح (Web Speech)،
   * أو مقطع واحد على الخادم (Groq Whisper) كخطة أخيرة.
   */
  private sttMode: 'browser' | 'stream' | 'batch' = 'stream';
  private liveStt: LiveStt | null = null;
  private pcmCapture: PcmCapture | null = null;
  private captureStartedAt = 0;
  private captureLastVoice = 0;
  private lastServerTick = 0;

  private sttStart = 0;
  private lastSttLatency: number | null = null;
  private lastLlmLatency: number | null = null;
  private lastTtsLatency: number | null = null;
  private speechStart = 0;
  private lastProcessedText = '';
  private lastProcessedAt = 0;
  private agentAudioStart = 0;
  private agentSpeaking = false;
  /** آخر لحظة انتهى فيها صوت الوكيل + آخر نص نطقه — لفلترة الصدى */
  private lastAgentSpeechEnd = 0;
  private recentAgentText = '';
  private bargeStreak = 0;

  constructor(opts: VoiceCallOptions) {
    this.opts = opts;
  }

  /* ------------------------------ دورة الحياة ------------------------------ */

  get isLocked() { return this.sessionLocked; }
  get isConnected() { return Boolean(this.session) && !this.ended; }
  get callId() { return this.session?.call_id || null; }

  get diagnostics(): Diagnostics {
    return {
      phase: this.currentPhase,
      startedAt: this.startedAt || null,
      durationMs: this.startedAt ? Date.now() - this.startedAt : 0,
      turns: this.turns,
      bargeIns: this.bargeIns,
      generation: this.generation,
      micLevel: Number(this.micLevelSmoothed.toFixed(3)),
      sttLatencyMs: this.lastSttLatency,
      llmLatencyMs: this.lastLlmLatency,
      ttsLatencyMs: this.lastTtsLatency,
      reconnects: this.reconnects,
      audioErrors: this.audioErrors,
      networkErrors: this.networkErrors,
      lastError: this.lastError,
    };
  }
  private currentPhase: CallPhase = 'idle';

  private setPhase(p: CallPhase, meta?: Record<string, unknown>) {
    this.currentPhase = p;
    this.opts.onPhase(p, meta);
    this.opts.onDiagnostics?.(this.diagnostics);
  }
  /** تحديث التشخيصات عند حدث (وليس كل إطار) — دورة/خطأ/إنهاء */
  private pingDiagnostics() {
    this.opts.onDiagnostics?.(this.diagnostics);
  }

  /* ------------------------------ بدء المكالمة ------------------------------ */
  async start(): Promise<void> {
    if (this.sessionLocked || this.isConnected) return;  // منع النقر المتكرر وجلسات متعددة
    this.sessionLocked = true;
    this.cleanup();  // تنظيف أي موارد من محاولة سابقة قبل بدء جلسة جديدة
    this.ended = false;
    this.lastError = null;
    this.setPhase('connecting');

    try {
      // 1) إذن الميكروفون + مستوى صوت حقيقي
      await this.setupMic();
      // 2) جلسة المحرك
      const res = await fetch(`${this.opts.apiBase || ''}/api/engine/session`, {
        method: 'POST',
        headers: this.authHeaders(),
        body: JSON.stringify({ organization_id: this.opts.organizationId, agent_id: this.opts.agentId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'تعذر بدء المكالمة');
      this.session = { call_id: data.call_id, session_id: data.session_id };
      // جلسة محرك مُهيأة مسبقًا على الخادم — أول دورة تبدأ فورًا بدل تحميلها
      this.rtSessionId = data.realtime_session_id || null;
      this.startedAt = Date.now();
      this.turns = 0; this.bargeIns = 0; this.generation = 1;
      this.queue = []; this.reconnects = 0;

      this.opts.onTranscript('agent', data.greeting, {});
      this.setPhase('connected');
      this.enqueueSpeech(data.greeting, data.chunks || [data.greeting]);

      this.setupStt();
      this.startLevelLoop();
      // لا نفتح الميكروفون أثناء الترحيب — scheduleFinish يفتحه بعد انتهاء صوته ونافذة الصدى
      this.setPhase('connected');
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'تعذر الاتصال';
      this.opts.onError?.(this.lastError);
      this.setPhase('error');
      this.cleanup();
    } finally {
      // ن unlocks بعد نجاح الاتصال أو فشله (يسمح بمحاولة جديدة بعد خطأ)
      this.sessionLocked = false;
    }
  }

  private authHeaders(): Record<string, string> {
    const token = (window as any).__sawti_token;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  /* ------------------- ميكروفون حقيقي: AnalyserNode + VAD ------------------- */
  private async setupMic() {
    try {
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (e: any) {
      if (e?.name === 'NotAllowedError' || e?.name === 'PermissionDeniedError') {
        throw new Error('المتصفح منع الميكروفون — اسمح بالوصول من إعدادات الموقع ثم أعد الاتصال');
      }
      throw new Error('تعذر الوصول للميكروفون — تحقق من الجهاز');
    }
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Ctx || !this.mediaStream) return;
    const ctx: AudioContext = new Ctx();
    this.audioContext = ctx;
    const source = ctx.createMediaStreamSource(this.mediaStream);
    const analyser = ctx.createAnalyser();
    this.analyser = analyser;
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.6;
    source.connect(analyser);
    this.freqData = new Uint8Array(analyser.frequencyBinCount);
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    this.pcmCapture = new PcmCapture(ctx, this.mediaStream);
  }

  /**
   * حلقة مستوى الصوت الحقيقي — مقنّنة إلى ~12fps (بدل 60) لخفض استهلاك CPU،
   * وتتوقف تلقائياً عند الصمت المطوّل (rAF يُستأنف عند أول نشاط).
   * القيم الصغيرة (<0.02) لا تُمرر للمكوّن — منع إعادة التصيير غير الضروري.
   */
  private levelLoopActive = false;
  private lastLevelEmit = 0;
  private consecutiveSilence = 0;
  private static readonly LEVEL_INTERVAL_MS = 80;

  private startLevelLoop() {
    if (this.levelLoopActive) return;
    this.levelLoopActive = true;
    this.consecutiveSilence = 0;
    const loop = () => {
      this.rafId = null;
      if (this.ended || !this.analyser || !this.freqData) { this.levelLoopActive = false; return; }
      this.analyser.getByteFrequencyData(this.freqData as any);
      let sum = 0;
      for (let i = 2; i < 48; i++) sum += this.freqData[i];
      const raw = Math.min(1, (sum / (46 * 128)) * 2.4);
      this.micLevelSmoothed = this.micLevelSmoothed * MIC_LEVEL_DECAY + raw * (1 - MIC_LEVEL_DECAY);

      // VAD محلي: كلام حقيقي أثناء صوت الوكيل = مقاطعة (إطاران فوق العتبة، بعد حماية الصدى)
      if (raw > BARGE_LEVEL) { this.consecutiveSilence = 0; this.bargeStreak++; this.detectBargeIn(); }
      else { this.consecutiveSilence++; this.bargeStreak = 0; }
      // وضع التعرّف السحابي: VAD يحوّل الكلام إلى مقطع PCM ويُرسله للخادم (~10Hz)
      if (this.sttMode === 'batch' && performance.now() - this.lastServerTick >= 100) {
        this.lastServerTick = performance.now();
        this.tickServerStt(raw);
      }

      const now = performance.now();
      const emit = now - this.lastLevelEmit >= VoiceCallEngine.LEVEL_INTERVAL_MS
        && (this.micLevelSmoothed > 0.02 || this.consecutiveSilence === 0);
      if (emit) {
        this.lastLevelEmit = now;
        this.opts.onLevel?.(this.micLevelSmoothed);
      }

      // إيقاف الحلقة بعد 3 ثوانٍ صمت متواصل (بلا كلام ولا تشغيل) — استئناف عند النشاط.
      // في وضع التعرّف السحابي لا نوقفها: هي مصدر VAD الوحيد.
      if (this.sttMode !== 'batch' && this.consecutiveSilence > 36 && !this.agentSpeaking && this.micLevelSmoothed < 0.02) {
        this.levelLoopActive = false;
        return;
      }
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  /** استئناف حلقة المستوى عند أول نشاط (تُستدعى من finalizeUtterance/playNext) */
  private wakeLevelLoop() {
    if (!this.levelLoopActive && !this.ended) this.startLevelLoop();
  }

  /* ---------------------- حماية الصدى (نصف-مزدوج) ---------------------- */
  /** هل يجب إبقاء الميكروفون مغلقاً الآن؟ (نطق جارٍ / نافذة صمت / صوت مجدول) */
  private echoGuardActive(): boolean {
    if (this.agentSpeaking) return true;
    if (Date.now() - this.lastAgentSpeechEnd < ECHO_GUARD_MS) return true;
    const ctx = this.audioContext;
    if (ctx && (this.activeSources.length > 0 || this.scheduledUntil - ctx.currentTime > 0.05)) return true;
    return false;
  }

  /** كلام يشبه آخر رد للوكيل = صدى ميكروفون (طبقة ثانية بعد القفل الزمني) */
  private isEchoText(text: string): boolean {
    const caller = normalizeArabic(text);
    if (!caller) return false;
    const spoken = normalizeArabic(this.recentAgentText);
    if (!spoken) return false;
    if (caller.length >= 12 && spoken.includes(caller)) return true;
    const callerTokens = caller.split(' ');
    if (callerTokens.length < 4) return false;
    const left = new Set(callerTokens);
    const right = new Set(spoken.split(' '));
    let shared = 0;
    for (const token of left) if (right.has(token)) shared += 1;
    return shared / Math.max(1, left.size + right.size - shared) >= 0.78;
  }

  /* --------------- STT: متدفق على الخادم أولاً (Deepgram) --------------- */
  /**
   * المسار الافتراضي للسمع: جلسة Deepgram متدفقة عبر الخادم — نفس ما يستخدمه
   * الودجت. Web Speech ليس الأساس لأنه يُحجب/ينقطع ولا يعطي لهجة سعودية موثوقة.
   */
  private setupStt() {
    if (!this.audioContext || !this.mediaStream) { this.sttMode = 'browser'; this.setupRecognition(); return; }
    this.sttMode = 'stream';
    this.liveStt = new LiveStt({
      send: (body) => this.sttSend(body),
      onFinal: (text, meta) => {
        if (this.ended || this.isEchoText(text)) return;
        this.speechStart = Date.now() - meta.durationMs;
        this.lastSttLatency = meta.durationMs;
        this.finalizeUtterance(text);
      },
      onError: () => {
        if (this.ended) return;
        this.networkErrors += 1;
        this.useBrowserStt();
      },
    });
    this.liveStt.attach(this.audioContext, this.mediaStream);
  }

  /** إجراء STT على الخادم — نفس عقد الودجت، بتوكن الجلسة والمفتاح على الخادم */
  private async sttSend(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.opts.apiBase || ''}/api/engine/stt`, {
      method: 'POST',
      headers: this.authHeaders(),
      body: JSON.stringify({ ...body, organization_id: this.opts.organizationId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ...data, error: data.error || `stt ${res.status}` };
    return data;
  }

  /** احتياطي هادئ حين يتعذر البث (شبكة/مفتاح): تعرّف المتصفح أو المقطع */
  private useBrowserStt() {
    if (this.sttMode !== 'stream') return;
    this.listening = false;
    this.liveStt?.dispose();
    this.liveStt = null;
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) { this.sttMode = 'batch'; this.startListening(); return; }
    this.sttMode = 'browser';
    this.setupRecognition();
    this.setPhase(this.agentSpeaking ? 'speaking' : 'listening', { stt: 'browser' });
    this.startListening();
  }

  /* --------------------- STT مستمر (Web Speech API — احتياطي) --------------------- */
  private setupRecognition() {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) {
      // متصفح بلا Web Speech (مثل Firefox) → تعرّف بالمقطع على الخادم
      this.sttMode = 'batch';
      return;
    }
    this.recognition = new SR();
    this.recognition.lang = 'ar-SA';
    this.recognition.continuous = true;
    this.recognition.interimResults = true;

    this.recognition.onresult = (e: any) => {
      if (!this.recognition) return;
      if (this.muted || this.ended) return;
      // نصف-مزدوج: لا نستمع لصوت الوكيل أو ذيله — أساس منع الرد على النفس
      if (this.echoGuardActive()) return;
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) {
          const text = String(r[0].transcript || '').trim();
          if (text) this.finalizeUtterance(text);
          this.speechStart = 0;
        } else {
          interim += r[0].transcript;
          // حفظ أول الكلام: نسجل البداية عند أول مقطع وسيط (قبل النتيجة النهائية)
          if (!this.speechStart && interim.trim()) this.speechStart = Date.now();
        }
      }
    };
    this.recognition.onerror = (e: any) => {
      if (!this.recognition) return;
      const err = String(e?.error || '');
      if (err === 'not-allowed') {
        this.lastError = 'المتصفح منع الميكروفون — اسمح بالوصول من إعدادات الموقع ثم أعد الاتصال';
        this.opts.onError?.(this.lastError);
        this.stopListening();
        this.setPhase('error');
        return;
      }
      if (err === 'service-not-allowed' || err === 'language-not-supported' || err === 'network') {
        // خدمة تعرّف المتصفح محجوبة/غير متاحة → نحوّل للمسار السحابي بدل الفشل
        this.useServerStt();
        return;
      }
      if (err === 'audio-capture') {
        this.lastError = 'لم يُعثر على ميكروفون — تحقق من الجهاز وإعدادات المتصفح';
        this.opts.onError?.(this.lastError);
        this.stopListening();
        this.setPhase('error');
        return;
      }
      // 'no-speech' / 'aborted' / 'unknown' — إعادة تشغيل هادئة (لا إظهار خطأ)
      if (this.listening && !this.ended && !this.muted && !this.echoGuardActive()) {
        setTimeout(() => { try { this.recognition?.start(); } catch { /* already started */ } }, 200);
      }
    };
    this.recognition.onend = () => {
      if (!this.recognition) return;
      if (this.listening && !this.ended && !this.muted && !this.echoGuardActive()) {
        setTimeout(() => { try { this.recognition?.start(); } catch { /* already started */ } }, 150);
      }
    };
  }

  private handleReconnect() {
    if (this.ended || this.reconnects >= 4) {
      if (this.reconnects >= 4) {
        this.lastError = 'تعذر استعادة الاتصال بعد عدة محاولات';
        this.opts.onError?.(this.lastError);
        this.setPhase('error');
      }
      return;
    }
    this.reconnects++;
    this.setPhase('reconnecting', { attempt: this.reconnects });
    const delay = Math.min(4000, 600 * Math.pow(2, this.reconnects));
    setTimeout(() => {
      if (this.ended) return;
      try { this.recognition?.start(); } catch { /* ok */ }
      if (this.session) this.setPhase(this.agentSpeaking ? 'speaking' : 'listening');
    }, delay);
  }

  startListening() {
    if (this.echoGuardActive()) return; // لا فتح للميكروفون أثناء/قبيل انتهاء صوت الوكيل
    if (this.sttMode === 'stream') {
      if (!this.liveStt || this.listening) return;
      this.listening = true;
      if (!this.agentSpeaking) this.setPhase('listening', { stt: 'deepgram' });
      void this.liveStt.start().then((ok) => { if (!ok) this.useBrowserStt(); });
      return;
    }
    if (this.sttMode === 'batch') {
      // تعرّف بالمقطع: PCM من الميكروفون المفتوح — لا محرك متصفح
      if (!this.pcmCapture || this.listening) return;
      this.listening = true;
      this.captureLastVoice = performance.now();
      if (!this.agentSpeaking) this.setPhase('listening');
      return;
    }
    if (!this.recognition) return;
    if (this.listening) return;
    this.listening = true;
    try { this.recognition.start(); }
    catch (e: any) {
      // «recognition has already started» يصل كـ InvalidStateError باسم لا يحتوي
      // كلمة InvalidState في رسالته — فحص الاسم ضروري كي لا يظهر كخطأ للمستخدم.
      if (e?.name === 'InvalidStateError' || /already started|InvalidState/i.test(String(e?.message || e))) return;
      this.listening = false;
      this.lastError = 'تعذر بدء التعرف الصوتي — ' + String(e?.message || e);
      this.opts.onError?.(this.lastError);
    }
  }
  stopListening() {
    this.listening = false;
    if (this.sttMode === 'stream') { this.liveStt?.pause(); return; }
    if (this.sttMode === 'batch') { this.pcmCapture?.reset(); return; }
    try { this.recognition?.stop(); } catch { /* ignore */ }
  }

  /** فصل محرك المتصفح بلا إعادة تشغيله */
  private stopRecognition() {
    if (!this.recognition) return;
    this.recognition.onresult = null; this.recognition.onerror = null; this.recognition.onend = null;
    try { this.recognition.abort?.(); } catch { /* ok */ }
    this.recognition = null;
  }

  /** تحويل للمسار السحابي حين يُحجب تعرّف المتصفح — بدل تعطيل المكالمة. */
  private useServerStt() {
    if (this.sttMode === 'stream') return;
    this.stopListening();
    this.stopRecognition();
    this.lastError = null;
    if (this.liveStt) {
      this.sttMode = 'stream';
      this.startListening();
      this.setPhase('listening', { stt: 'deepgram' });
      return;
    }
    this.sttMode = 'batch';
    this.startListening();
    this.setPhase('listening', { stt: 'batch' });
  }

  /* ------------------ VAD + إرسال المقطع للتعرّف السحابي ------------------ */
  private tickServerStt(raw: number) {
    if (this.sttMode !== 'batch' || !this.listening || this.muted || this.ended || this.echoGuardActive()) {
      if (this.pcmCapture?.isRecording) this.pcmCapture.reset();
      return;
    }
    const now = performance.now();
    const threshold = 0.1;
    if (raw >= threshold) {
      this.captureLastVoice = now;
      if (!this.pcmCapture?.isRecording) {
        this.pcmCapture?.start();
        this.captureStartedAt = now;
      }
    } else if (this.pcmCapture?.isRecording && now - this.captureLastVoice > 750) {
      void this.finishServerUtterance();
    }
  }

  private async finishServerUtterance() {
    const captured = this.pcmCapture?.stop();
    if (!captured || captured.pcm.length < 6400) return; // أقل من ~0.2 ثانية
    this.stopListening();
    this.setPhase('processing');
    try {
      const res = await fetch(`${this.opts.apiBase || ''}/api/engine/stt`, {
        method: 'POST',
        headers: this.authHeaders(),
        body: JSON.stringify({
          organization_id: this.opts.organizationId,
          audio_base64: pcmToBase64(captured.pcm),
          sample_rate: captured.sampleRate,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'تعذر التعرف على الكلام');
      const text = String(data.text || '').trim();
      if (!text || text.length < 2) { if (!this.ended) this.startListening(); return; }
      this.lastSttLatency = Math.round(performance.now() - this.captureStartedAt);
      this.speechStart = this.captureStartedAt;
      this.finalizeUtterance(text);
    } catch (err: any) {
      this.networkErrors += 1;
      this.lastError = String((err && err.message) || err).slice(0, 140);
      this.opts.onError?.(this.lastError);
      if (!this.ended && !this.muted) this.startListening();
    }
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    // كتم الميكروفون فعلياً (المسار الصوتي) وليس مجرد علم
    if (this.mediaStream) {
      for (const track of this.mediaStream.getAudioTracks()) track.enabled = !muted;
    }
    if (muted) {
      this.stopListening();
      this.setPhase('muted');
    } else if (!this.ended && this.session) {
      this.startListening();
      this.setPhase(this.agentSpeaking ? 'speaking' : 'listening');
    }
  }

  /* ------------------ نهاية الجملة (يحفظ أول وآخر الكلمات) ------------------ */
  private finalizeUtterance(text: string) {
    this.wakeLevelLoop();
    const speechMs = this.speechStart ? Date.now() - this.speechStart : MIN_SPEECH_MS + 1;
    if (this.lastSttLatency == null || this.speechStart) this.lastSttLatency = speechMs;
    if (speechMs < MIN_SPEECH_MS && text.length < 4) return;
    if (this.isEchoText(text)) return; // كلام يشبه آخر رد للوكيل → صدى
    this.recentAgentText = ''; // دور جديد — لا مرجع صدى قديم
    // منع تكرار المعالجة (إعادة محاولة/شبكة) لنفس الجملة خلال 1.5 ثانية
    const now = Date.now();
    if (text === this.lastProcessedText && now - this.lastProcessedAt < 1500) return;
    this.lastProcessedText = text;
    this.lastProcessedAt = now;
    this.turns++;
    this.opts.onTranscript('visitor', text, {});
    this.pingDiagnostics();
    this.processTurn(text);
  }

  /* --------------------------- المقاطعة الأساسية --------------------------- */
  private detectBargeIn() {
    if (!this.agentSpeaking || this.muted) return;
    const since = Date.now() - this.agentAudioStart;
    if (since < BARGE_GUARD_MS) return;
    if (this.bargeStreak < 2) return; // إطار واحد قد يكون صوت الوكيل/نقرة — لا تقاطع
    this.bargeIns++;
    this.cancelAllPlayback();
    this.setPhase('interrupted', { bargeIn: true });
    this.startListening(); // المستخدم تكلم — أعد الاستماع له فوراً
  }

  cancelAllPlayback() {
    for (const q of this.queue) {
      if (q.audio && !q.played) { q.audio.pause(); q.audio.src = ''; }
      if (!q.played) q.cancelled = true;
    }
    this.queue = this.queue.filter((q) => q.played);
    for (const src of this.activeSources) {
      try { src.onended = null; src.stop(); } catch { /* ok */ }
    }
    this.activeSources = [];
    this.scheduledUntil = 0;
    if (this.finishTimer) { clearTimeout(this.finishTimer); this.finishTimer = null; }
    this.playing = false;
    this.agentSpeaking = false;
    this.lastAgentSpeechEnd = 0; // المستخدم تكلم الآن — يسمح بالاستماع فوراً
    this.generation++;
    if (this.pendingAbort) { this.pendingAbort.abort('barge-in'); this.pendingAbort = null; }
    if (this.streamAbort) { this.streamAbort.abort('barge-in'); this.streamAbort = null; }
  }

  /* --------------------------- دورة المعالجة --------------------------- */
  private async processTurn(text: string) {
    if (!this.session || this.ended) return;
    const myGen = this.generation;
    this.setPhase('processing');
    const t0 = performance.now();
    // المسار المتدفق أولاً: أول مقطع صوت يصل بعد أول جملة، لا بعد الرد كامل.
    try {
      const streamed = await this.processTurnStreaming(text, myGen);
      if (streamed) return;
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      if (this.generation > myGen) return;
      // مسار البث غير متاح (نشر قديم/404) → نكمل بالمسار الدفعي أدناه
    }
    await this.processTurnLegacy(text, myGen, t0);
  }

  /**
   * مسار البث: يستهلك NDJSON ويشغّل كل مقطع صوت فور وصوله.
   * يعيد false إن لم يكن المسار متاحاً (فيُستخدم المسار الدفعي).
   */
  private async processTurnStreaming(text: string, myGen: number): Promise<boolean> {
    if (!this.session) return false;
    const abort = new AbortController();
    this.streamAbort = abort;
    const res = await fetch(`${this.opts.apiBase || ''}/api/engine/stream`, {
      method: 'POST',
      headers: this.authHeaders(),
      signal: abort.signal,
      body: JSON.stringify({
        organization_id: this.opts.organizationId,
        call_id: this.session.call_id,
        realtime_session_id: this.rtSessionId,
        utterance: text,
        interrupt: this.agentSpeaking,
        channel: 'browser',
        voice_id: this.opts.voiceId,
        audio_format: 'pcm16',
        stt_source: 'voice-call',
      }),
    });
    if (res.status === 404 || res.status === 405) { this.streamAbort = null; return false; }
    if (!res.ok || !res.body) {
      this.streamAbort = null;
      throw new Error(`stream ${res.status}`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let sawAudio = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (this.generation > myGen || this.ended) { try { await reader.cancel(); } catch { /* ok */ } break; }
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
        if (!line) continue;
        let event: any;
        try { event = JSON.parse(line); } catch { continue; }
        if (event.type === 'session' && event.realtime_session_id) {
          this.rtSessionId = event.realtime_session_id;
        } else if (event.type === 'audio') {
          sawAudio = true;
          this.queue.push({
            text: event.text || '',
            generation: myGen,
            audioBase64: event.audio_base64 || null,
            format: event.format || null,
            sampleRate: event.sample_rate || null,
            played: false,
            cancelled: false,
          });
          this.kickPlayback();
          if (event.first_audio_ms != null) this.lastTtsLatency = event.first_audio_ms;
        } else if (event.type === 'interrupted') {
          this.cancelAllPlayback();
          return true;
        } else if (event.type === 'done') {
          this.lastLlmLatency = Math.round(performance.now() - this.lastProcessedAt);
          if (event.reply) this.opts.onTranscript('agent', event.reply, { interrupted: false });
          this.pingDiagnostics();
        } else if (event.type === 'state' && event.state === 'SPEAKING') {
          this.setPhase('speaking');
        }
      }
    }
    this.streamAbort = null;
    if (!this.ended && this.session && !this.agentSpeaking && !sawAudio) this.setPhase('listening');
    return true;
  }

  /** المسار الدفعي (احتياطي): نفس عقد /api/engine/turn السابق. */
  private async processTurnLegacy(text: string, myGen: number, t0: number) {
    if (!this.session || this.ended) return;
    const abort = new AbortController();
    this.pendingAbort = abort;

    try {
      const res = await fetch(`${this.opts.apiBase || ''}/api/engine/turn`, {
        method: 'POST',
        headers: this.authHeaders(),
        signal: abort.signal,
        body: JSON.stringify({
          organization_id: this.opts.organizationId,
          call_id: this.session.call_id,
          utterance: text,
          interrupted: this.agentSpeaking,
          stt_source: 'voice-call',
        }),
      });
      if (this.generation > myGen) return;
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'تعذر المعالجة');
      if (this.generation > myGen) return;
      this.lastLlmLatency = Math.round(performance.now() - t0);

      this.opts.onTranscript('agent', data.reply, { interrupted: data.cancelled_previous });
      this.setPhase(this.agentSpeaking ? 'speaking' : 'listening');
      this.enqueueSpeech(data.reply, data.chunks || [data.reply]);
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      if (!navigator.onLine || err?.message?.includes('network') || err?.message?.includes('fetch')) {
        this.networkErrors++;
        this.handleReconnect();
        return;
      }
      this.lastError = err instanceof Error ? err.message : 'تعذر المعالجة';
      this.opts.onError?.(this.lastError);
      this.setPhase(this.session ? 'listening' : 'error');
    }
  }

  /* ------------------ تشغيل مدرج بلا فواصل (Web Audio) ------------------ */
  private enqueueSpeech(_fullText: string, chunks: string[]) {
    const gen = this.generation;
    for (const text of chunks) this.queue.push({ text, generation: gen, played: false, cancelled: false });
    this.kickPlayback();
  }

  private kickPlayback() {
    if (this.ended) return;
    if (this.pumpRunning) return;
    this.pumpRunning = true;
    void this.pump();
  }

  /**
   * يجدول كل مقطع فور توفره: أول مقطع يبدأ مباشرة، والتالي يبدأ عند نهاية الأول
   * تمامًا (nextStart) بدل انتظار حدث ended ثم إعادة فك ترميز — لا فجوة مسموعة.
   */
  private async pump(): Promise<void> {
    try {
      for (;;) {
        if (this.ended) return;
        const next = this.queue.find((q) => !q.played && !q.cancelled);
        if (!next) break;
        if (next.generation < this.generation) { next.cancelled = true; continue; }
        if (!next.audioBase64) {
          const upcoming = this.queue.filter((q) => !q.played && !q.cancelled).slice(0, 3);
          upcoming.forEach((c) => this.prefetchChunk(c));
          if (next.readyPromise) await next.readyPromise;
          if (next.cancelled || this.generation > next.generation) { next.cancelled = true; continue; }
          if (!next.audioBase64) { next.played = true; continue; }
        }
        this.playing = true;
        this.agentSpeaking = true;
        this.lastAgentSpeechEnd = 0;
        // أقفل الميكروفون قبل جدولة الصوت — لا يسمع الوكيل نفسه أبداً
        this.stopListening();
        if (next.text) this.recentAgentText = (this.recentAgentText + ' ' + next.text).slice(-600);
        this.setPhase('speaking');
        if (!this.agentAudioStart) this.agentAudioStart = Date.now();
        this.wakeLevelLoop();
        await this.playSegment(next);
        next.played = true;
      }
    } finally {
      this.pumpRunning = false;
      if (!this.ended && this.queue.some((q) => !q.played && !q.cancelled)) this.kickPlayback();
      else this.scheduleFinish();
    }
  }

  private ensurePlaybackContext(): AudioContext | null {
    if (this.audioContext) return this.audioContext;
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return null;
    try { this.audioContext = new Ctx(); } catch { return null; }
    return this.audioContext;
  }

  private base64ToBuffer(b64: string): ArrayBuffer {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  /** يحوّل PCM16 (base64) إلى AudioBuffer مباشرة — بلا فك ترميز حاوية WAV. */
  private pcm16ToAudioBuffer(ctx: AudioContext, base64: string, sampleRate: number): AudioBuffer | null {
    const bytes = new Uint8Array(this.base64ToBuffer(base64));
    const count = Math.floor(bytes.length / 2);
    if (!count) return null;
    const buffer = ctx.createBuffer(1, count, sampleRate || 24000);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < count; i += 1) {
      const lo = bytes[i * 2];
      const hi = bytes[i * 2 + 1];
      let value = (hi << 8) | lo;
      if (value >= 0x8000) value -= 0x10000;
      data[i] = value / 32768;
    }
    return buffer;
  }

  /** يجدول المقطع على ساعة الصوت ويعود بعد بدء التشغيل (لا ينتظر نهايته). */
  private async playSegment(chunk: QueuedChunk): Promise<void> {
    if (!chunk.audioBase64) return;
    const ctx = this.ensurePlaybackContext();
    if (ctx) {
      try {
        const buffer = chunk.format === 'pcm16'
          ? this.pcm16ToAudioBuffer(ctx, chunk.audioBase64, Number(chunk.sampleRate) || 24000)
          : await ctx.decodeAudioData(this.base64ToBuffer(chunk.audioBase64));
        if (!buffer) return;
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        // تدرّج 12ms في الطرفين: يمنع النقرات وقطع الصوت بين المقاطع
        const gain = ctx.createGain();
        const startAt = Math.max(ctx.currentTime + 0.03, this.scheduledUntil);
        const dur = buffer.duration;
        const fade = Math.min(0.008, dur / 8);
        try {
          gain.gain.setValueAtTime(0.0001, startAt);
          gain.gain.exponentialRampToValueAtTime(1, startAt + fade);
          gain.gain.setValueAtTime(1, Math.max(startAt + fade, startAt + dur - fade));
          gain.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);
        } catch { /* بيئة قديمة */ }
        src.connect(gain);
        gain.connect(ctx.destination);
        src.start(startAt);
        this.scheduledUntil = startAt + dur;
        this.activeSources.push(src);
        src.onended = () => { this.activeSources = this.activeSources.filter((s) => s !== src); };
        return;
      } catch { /* بيئة بلا Web Audio/فك ترميز → عنصر audio احتياطي */ }
    }
    await new Promise<void>((resolve) => {
      const audio = new Audio(`data:audio/${chunk.format || 'wav'};base64,${chunk.audioBase64}`);
      chunk.audio = audio;
      audio.onended = () => resolve();
      audio.onerror = () => { this.audioErrors++; resolve(); };
      audio.play().catch(() => { this.audioErrors++; resolve(); });
    });
  }

  /** جلب صوت مقطع نصي من /api/voices مبكرًا (الترحيب/المسار الدفعي). */
  private prefetchChunk(chunk: QueuedChunk) {
    if (chunk.fetchStarted || chunk.audioBase64) return;
    chunk.fetchStarted = true;
    const t0 = performance.now();
    chunk.readyPromise = fetch(`${this.opts.apiBase || ''}/api/voices`, {
      method: 'POST',
      headers: this.authHeaders(),
      body: JSON.stringify({ organization_id: this.opts.organizationId, text: chunk.text, voice_id: this.opts.voiceId }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (chunk.cancelled) return;
        if (!data.audio_base64) { chunk.cancelled = true; return; }
        chunk.audioBase64 = data.audio_base64;
        chunk.format = data.format;
        this.lastTtsLatency = Math.round(performance.now() - t0);
      })
      .catch(() => { chunk.cancelled = true; });
  }

  /** بعد جدولة كل شيء: أعلن انتهاء النطق حين ينتهي آخر مقطع فعليًا. */
  private scheduleFinish() {
    if (this.finishTimer) { clearTimeout(this.finishTimer); this.finishTimer = null; }
    if (this.ended) return;
    const ctx = this.audioContext;
    const remaining = ctx ? Math.max(0, (this.scheduledUntil - ctx.currentTime) * 1000) : 0;
    this.finishTimer = window.setTimeout(() => {
      this.finishTimer = null;
      if (this.ended) return;
      if (this.queue.some((q) => !q.played && !q.cancelled)) { this.kickPlayback(); return; }
      this.playing = false;
      this.agentSpeaking = false;
      this.lastAgentSpeechEnd = Date.now();
      this.scheduledUntil = 0;
      if (this.session) this.setPhase(this.muted ? 'muted' : 'listening');
      // نافذة صمت كاملة قبل إعادة فتح الميكروفون (ذيل الصوت + ارتداد الغرفة)
      if (!this.muted && this.session && !this.ended) {
        window.setTimeout(() => this.startListening(), ECHO_GUARD_MS + 60);
      }
    }, remaining + 80);
  }

  /* ------------------------------ إنهاء + تنظيف ------------------------------ */
  async end(outcome: 'resolved' | 'abandoned' = 'resolved') {
    if (this.ended) return;
    this.ended = true;
    this.stopListening();
    this.cancelAllPlayback();
    const summary = {
      duration_seconds: this.startedAt ? Math.round((Date.now() - this.startedAt) / 1000) : 0,
      turns: this.turns,
      barge_ins: this.bargeIns,
    };
    this.setPhase('ended');
    this.opts.onEnded?.(summary);
    if (this.session) {
      try {
        await fetch(`${this.opts.apiBase || ''}/api/engine/end`, {
          method: 'POST',
          headers: this.authHeaders(),
          body: JSON.stringify({ organization_id: this.opts.organizationId, call_id: this.session.call_id, outcome }),
        });
      } catch { /* best effort */ }
    }
    this.cleanup();
  }

  /** تنظيف كامل لكل موارد الصوت والأحداث — منع تسرب الذاكرة */
  private cleanup() {
    this.session = null;
    // rAF + حلقة المستوى
    this.levelLoopActive = false;
    if (this.rafId != null) { cancelAnimationFrame(this.rafId); this.rafId = null; }
    // AudioContext
    if (this.audioContext) { try { this.audioContext.close(); } catch { /* ok */ } this.audioContext = null; }
    this.analyser = null; this.freqData = null;
    // التقاط PCM (مسار STT السحابي)
    if (this.liveStt) { this.liveStt.dispose(); this.liveStt = null; }
    if (this.pcmCapture) { this.pcmCapture.dispose(); this.pcmCapture = null; }
    this.sttMode = 'stream';
    this.captureStartedAt = 0;
    this.captureLastVoice = 0;
    this.lastServerTick = 0;
    // MediaStream
    if (this.mediaStream) { for (const t of this.mediaStream.getAudioTracks()) t.stop(); this.mediaStream = null; }
    // Recognition
    this.stopRecognition();
    // Audio queue
    for (const q of this.queue) {
      if (q.audio) { q.audio.pause(); q.audio.onended = null; q.audio.onerror = null; q.audio.src = ''; }
    }
    this.queue = [];
    for (const src of this.activeSources) { try { src.onended = null; src.stop(); } catch { /* ok */ } }
    this.activeSources = [];
    this.scheduledUntil = 0;
    if (this.finishTimer) { clearTimeout(this.finishTimer); this.finishTimer = null; }
    if (this.pendingAbort) { this.pendingAbort.abort('cleanup'); this.pendingAbort = null; }
    if (this.streamAbort) { this.streamAbort.abort('cleanup'); this.streamAbort = null; }
    this.rtSessionId = null;
    this.lastAgentSpeechEnd = 0;
    this.recentAgentText = '';
    this.bargeStreak = 0;
    this.micLevelSmoothed = 0;
    this.opts.onLevel?.(0);
    this.opts.onDiagnostics?.(this.diagnostics);
  }
}
