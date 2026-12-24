/**
 * محرك مكالمة المتصفح — مساران فقط للصوت، بلا تفريعات قديمة.
 *
 * السمع: بثّ Deepgram متدفق على الخادم (افتراضي) → عند تعذّره مقطع واحد على
 * الخادم (Groq Whisper). أُزيل Web Speech API: كان يُحجب، ويطلق «already
 * started»، ولا يعطي لهجة سعودية موثوقة، وكان سبب اختلاف سلوك الاختبار والودجت.
 *
 * الكلام: دورة `/api/engine/stream` (NDJSON) تُشغَّل عبر AudioScheduler المشترك
 * — أول مقطع يُسمع بعد أول جملة لا بعد الرد كامل، والمقاطعة تُلغي البث والصوت معاً.
 *
 * الاستمرارية: جلسة التعرّف تُعاد تلقائياً مع تراجع أُسّي، وفشل دورة واحدة لا
 * يُنهي المكالمة — يعود المحرك للاستماع بعد رسالة واحدة واضحة.
 */

import { PcmCapture, pcmToBase64 } from './pcmCapture';
import { LiveStt } from './liveStt';
import { AudioScheduler } from './audioScheduler';
import { streamTurn } from './turnStream';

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
  micLevel: number;
  sttLatencyMs: number | null;
  llmLatencyMs: number | null;
  ttsLatencyMs: number | null;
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

const MIN_SPEECH_MS = 320;
/** لا تُحتسب مقاطعة قبل مرور هذه المدة من أول صوت للوكيل (نقرة السماعة/بداية المقطع) */
const BARGE_GUARD_MS = 380;
const MIC_LEVEL_DECAY = 0.82;
/**
 * نافذة صمت بعد نطق الوكيل قبل إعادة فتح الميكروفون.
 * 300ms (كانت 950): إلغاء الصدى في المتصفح مفعّل، وطبقة النص على الخادم تحمي
 * من التسريب — فالثانية الكاملة كانت تؤخر سماع المتصل بلا فائدة محسوسة.
 */
const ECHO_GUARD_MS = 300;
/** عتبة طاقة المقاطعة: أعلى من الصدى والضجيج، وتتطلب إطارين متتاليين */
const BARGE_LEVEL = 0.16;
/** محاولات إعادة فتح جلسة Deepgram قبل التحويل للتعرّف بالمقطع */
const STT_MAX_RETRIES = 3;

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
  private session: { call_id: string; session_id: string } | null = null;
  private sessionLocked = false;
  private muted = false;
  private ended = false;
  private startedAt = 0;
  private turns = 0;
  private bargeIns = 0;
  private generation = 0;
  private currentPhase: CallPhase = 'idle';

  private rtSessionId: string | null = null;
  private turnAbort: AbortController | null = null;

  private reconnects = 0;
  private sttRetries = 0;
  private audioErrors = 0;
  private networkErrors = 0;
  private lastError: string | null = null;
  private micLevelSmoothed = 0;

  /* موارد الصوت */
  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private freqData: Uint8Array | null = null;
  private scheduler = new AudioScheduler({ context: () => this.audioContext });

  /* السمع: بثّ متدفق (افتراضي) أو مقطع واحد على الخادم */
  private sttMode: 'stream' | 'batch' = 'stream';
  private liveStt: LiveStt | null = null;
  private pcmCapture: PcmCapture | null = null;
  private listening = false;
  private sttReopenTimer: number | null = null;
  private captureStartedAt = 0;
  private captureLastVoice = 0;
  private lastServerTick = 0;

  /* الكلام والصدى */
  private agentSpeaking = false;
  private agentAudioStart = 0;
  private lastAgentSpeechEnd = 0;
  private recentAgentText = '';
  private bargeStreak = 0;
  private finishTimer: number | null = null;
  private greetingAbort: AbortController | null = null;

  /* حلقة المستوى */
  private levelLoopActive = false;
  private rafId: number | null = null;
  private lastLevelEmit = 0;
  private consecutiveSilence = 0;
  private static readonly LEVEL_INTERVAL_MS = 80;

  /* القياسات */
  private speechStart = 0;
  private lastSttLatency: number | null = null;
  private lastLlmLatency: number | null = null;
  private lastTtsLatency: number | null = null;
  private lastProcessedText = '';
  private lastProcessedAt = 0;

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

  private setPhase(p: CallPhase, meta?: Record<string, unknown>) {
    this.currentPhase = p;
    this.opts.onPhase(p, meta);
    this.opts.onDiagnostics?.(this.diagnostics);
  }

  private pingDiagnostics() {
    this.opts.onDiagnostics?.(this.diagnostics);
  }

  async start(): Promise<void> {
    if (this.sessionLocked || this.isConnected) return;
    this.sessionLocked = true;
    this.cleanup();
    this.ended = false;
    this.lastError = null;
    this.setPhase('connecting');

    try {
      await this.setupMic();
      const res = await fetch(`${this.opts.apiBase || ''}/api/engine/session`, {
        method: 'POST',
        headers: this.authHeaders(),
        body: JSON.stringify({ organization_id: this.opts.organizationId, agent_id: this.opts.agentId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'تعذر بدء المكالمة');
      this.session = { call_id: data.call_id, session_id: data.session_id };
      this.rtSessionId = data.realtime_session_id || null;
      this.startedAt = Date.now();
      this.turns = 0; this.bargeIns = 0; this.generation = 1;
      this.reconnects = 0;

      this.opts.onTranscript('agent', data.greeting, {});
      this.setPhase('connected');
      // الترحيب نص جاهز من الخادم → صوت من مزود الوكيل عبر /api/voices
      void this.speakText(String(data.greeting || ''));

      this.setupStt();
      this.startLevelLoop();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : 'تعذر الاتصال';
      this.opts.onError?.(this.lastError);
      this.setPhase('error');
      this.cleanup();
    } finally {
      this.sessionLocked = false;
    }
  }

  private authHeaders(): Record<string, string> {
    const token = (window as any).__sawti_token;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  private api(path: string): string {
    return `${this.opts.apiBase || ''}${path}`;
  }

  /* ------------------------------ ميكروفون + VAD ------------------------------ */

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

  private startLevelLoop() {
    if (this.levelLoopActive) return;
    this.levelLoopActive = true;
    const loop = () => {
      this.rafId = null;
      if (this.ended || !this.analyser || !this.freqData) { this.levelLoopActive = false; return; }
      this.analyser.getByteFrequencyData(this.freqData as any);
      let sum = 0;
      for (let i = 2; i < 48; i++) sum += this.freqData[i];
      const raw = Math.min(1, (sum / (46 * 128)) * 2.4);
      this.micLevelSmoothed = this.micLevelSmoothed * MIC_LEVEL_DECAY + raw * (1 - MIC_LEVEL_DECAY);

      if (raw > BARGE_LEVEL) { this.consecutiveSilence = 0; this.bargeStreak++; this.detectBargeIn(); }
      else { this.consecutiveSilence++; this.bargeStreak = 0; }

      // وضع المقطع الواحد: VAD يحوّل الكلام إلى PCM ويُرسله للخادم (~10Hz)
      if (this.sttMode === 'batch' && performance.now() - this.lastServerTick >= 100) {
        this.lastServerTick = performance.now();
        this.tickServerStt(raw);
      }

      const now = performance.now();
      if (now - this.lastLevelEmit >= VoiceCallEngine.LEVEL_INTERVAL_MS
        && (this.micLevelSmoothed > 0.02 || this.consecutiveSilence === 0)) {
        this.lastLevelEmit = now;
        this.opts.onLevel?.(this.micLevelSmoothed);
      }

      // إيقاف الحلقة بعد ~3s صمت (لا كلام ولا تشغيل). في وضع المقطع تبقى: هي مصدر VAD.
      if (this.sttMode !== 'batch' && this.consecutiveSilence > 36 && !this.agentSpeaking && this.micLevelSmoothed < 0.02) {
        this.levelLoopActive = false;
        return;
      }
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  private wakeLevelLoop() {
    if (!this.levelLoopActive && !this.ended) this.startLevelLoop();
  }

  /* ------------------------------ حماية الصدى ------------------------------ */

  private echoGuardActive(): boolean {
    if (this.agentSpeaking) return true;
    if (Date.now() - this.lastAgentSpeechEnd < ECHO_GUARD_MS) return true;
    return this.scheduler.busy;
  }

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

  /* ------------------- السمع 1: بثّ Deepgram (افتراضي) ------------------- */

  private setupStt() {
    if (!this.audioContext || !this.mediaStream) { this.sttMode = 'batch'; return; }
    this.sttMode = 'stream';
    this.openStream();
    // فتح مقبس Deepgram أثناء الترحيب: أول كلمة من المتصل لا تدفع ثمن الاتصال
    this.liveStt?.prewarm();
  }

  private openStream() {
    if (this.ended || !this.audioContext || !this.mediaStream) return;
    this.liveStt?.dispose();
    this.liveStt = new LiveStt({
      send: (body) => this.sttSend(body),
      // نفس الميكروفون والمعالج: لا ScriptProcessor ثانٍ على الجهاز
      capture: this.pcmCapture || undefined,
      chunkMs: 100,
      onFinal: (text, meta) => {
        if (this.ended) return;
        this.sttRetries = 0;
        this.speechStart = Date.now() - meta.durationMs;
        this.lastSttLatency = meta.durationMs;
        this.finalizeUtterance(text);
      },
      onError: (err) => this.recoverStt(err),
    });
    this.liveStt.attach(this.audioContext, this.mediaStream);
  }

  /** إعادة فتح جلسة التعرّف مع تراجع أُسّي — المكالمة لا تنتهي بفشل جلسة واحدة. */
  private recoverStt(err?: unknown) {
    if (this.ended || this.muted || !this.session) return;
    // الخادم يعلن أن البث غير مدعوم (Sites Worker): انتقال فوري بلا محاولات ضائعة
    const e = err as { code?: string; message?: string } | undefined;
    if (e && (e.code === 'stt_stream_unsupported' || /غير متاح على خادم الموقع/.test(String(e.message || '')))) {
      this.useBatchStt();
      return;
    }
    this.listening = false;
    if (this.sttReopenTimer) { clearTimeout(this.sttReopenTimer); this.sttReopenTimer = null; }
    this.sttRetries += 1;
    this.reconnects += 1;
    if (this.sttRetries > STT_MAX_RETRIES) {
      // التحويل لخطة الخادم الاحتياطية بدل إسكات المتصل
      this.useBatchStt();
      return;
    }
    this.networkErrors += 1;
    if (!this.agentSpeaking) this.setPhase('reconnecting', { attempt: this.sttRetries, stt: 'deepgram' });
    const delay = Math.min(4000, 500 * Math.pow(2, this.sttRetries));
    this.sttReopenTimer = window.setTimeout(() => {
      this.sttReopenTimer = null;
      if (this.ended || !this.session) return;
      if (this.sttMode !== 'stream') return;
      this.openStream();
      if (this.agentSpeaking) return; // سيعيد الفتح بعد نهاية النطق
      void this.startListening();
    }, delay);
  }

  private useBatchStt() {
    this.sttMode = 'batch';
    this.liveStt?.dispose();
    this.liveStt = null;
    this.listening = false;
    this.setPhase(this.agentSpeaking ? 'speaking' : 'listening', { stt: 'batch' });
    if (!this.agentSpeaking) this.startListening();
  }

  private async sttSend(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const res = await fetch(this.api('/api/engine/stt'), {
      method: 'POST',
      headers: this.authHeaders(),
      body: JSON.stringify({ ...body, organization_id: this.opts.organizationId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ...data, error: data.error || `stt ${res.status}` };
    return data;
  }

  /* ------------------- السمع 2: مقطع واحد على الخادم (احتياطي) ------------------- */

  private tickServerStt(raw: number) {
    if (this.sttMode !== 'batch' || !this.listening || this.muted || this.ended || this.echoGuardActive()) {
      if (this.pcmCapture?.isRecording) this.pcmCapture.reset();
      return;
    }
    const now = performance.now();
    if (raw >= 0.1) {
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
    if (!captured || captured.pcm.length < 6400) return;
    this.stopListening();
    this.setPhase('processing');
    try {
      const res = await fetch(this.api('/api/engine/stt'), {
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
      if (!text || text.length < 2) { this.resumeListening(); return; }
      this.lastSttLatency = Math.round(performance.now() - this.captureStartedAt);
      this.speechStart = this.captureStartedAt;
      this.finalizeUtterance(text);
    } catch (err: any) {
      this.networkErrors += 1;
      this.lastError = String((err && err.message) || err).slice(0, 140);
      this.opts.onError?.(this.lastError);
      this.resumeListening();
    }
  }

  /* ------------------------------ الاستماع ------------------------------ */

  startListening(primePcm?: Int16Array | null) {
    if (this.ended || !this.session || this.muted) return;
    if (this.echoGuardActive()) return;
    if (this.sttMode === 'batch') {
      if (!this.pcmCapture || this.listening) return;
      this.listening = true;
      this.captureLastVoice = performance.now();
      if (!this.agentSpeaking) this.setPhase('listening', { stt: 'batch' });
      return;
    }
    if (!this.liveStt) this.openStream();
    if (!this.liveStt || this.listening) return;
    this.listening = true;
    if (!this.agentSpeaking) this.setPhase('listening', { stt: 'deepgram' });
    // إن أعلن الخادم عدم دعم البث فتحوّل recoverStt إلى وضع المقطع (sttMode='batch')
    // فلا نستدعي إعادة المحاولة هنا مجدداً وإلا عاد للوضع 'reconnecting' وعلق الاستماع.
    void this.liveStt.start(primePcm).then((ok) => {
      if (!ok && this.listening && this.sttMode === 'stream') this.recoverStt(new Error('stt_open_failed'));
    });
  }

  stopListening() {
    this.listening = false;
    if (this.sttMode === 'batch') { this.pcmCapture?.reset(); return; }
    this.liveStt?.pause();
  }

  /** يستأنف الاستماع فقط إن كان مسموحاً — تستخدمه مسارات الخطأ كي لا تعلق المكالمة. */
  private resumeListening() {
    if (this.ended || !this.session) return;
    if (this.muted) { this.setPhase('muted'); return; }
    if (this.agentSpeaking || this.scheduler.busy) return;
    this.startListening();
    if (!this.agentSpeaking) this.setPhase('listening');
  }

  setMuted(muted: boolean) {
    this.muted = muted;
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

  /* ------------------------ نهاية الجملة وبدء الدورة ------------------------ */

  private finalizeUtterance(text: string) {
    this.wakeLevelLoop();
    if (this.isEchoText(text)) return;
    const speechMs = this.speechStart ? Date.now() - this.speechStart : MIN_SPEECH_MS + 1;
    if (speechMs < MIN_SPEECH_MS && text.length < 4) return;
    const now = Date.now();
    if (text === this.lastProcessedText && now - this.lastProcessedAt < 1500) return;
    this.lastProcessedText = text;
    this.lastProcessedAt = now;

    // كلام جديد أثناء النطق أو المعالجة = مقاطعة فورية للدورة الجارية
    if (this.agentSpeaking || this.currentPhase === 'processing') this.interruptTurn();
    // يُنظّف مرجع الصدى بعد وصول كلام جديد من المتصل
    this.recentAgentText = '';

    this.turns++;
    this.opts.onTranscript('visitor', text, {});
    this.pingDiagnostics();
    void this.processTurn(text);
  }

  /* ------------------------------ المقاطعة ------------------------------ */

  private detectBargeIn() {
    if (!this.agentSpeaking || this.muted) return;
    if (Date.now() - this.agentAudioStart < BARGE_GUARD_MS) return;
    if (this.bargeStreak < 2) return;
    // أهم تفصيل في المقاطعة: أول 700ms من كلام المتصل مرّت قبل أن نكتشفها.
    // نأخذها من حلقة ما قبل الكلام ونُرسلها مع أول مقطع، فلا تُبتر أول كلمة.
    const prime = this.pcmCapture?.takePreroll(700)?.pcm || null;
    this.bargeIns++;
    this.interruptTurn();
    this.setPhase('interrupted', { bargeIn: true });
    this.startListening(prime);
  }

  /** يقطع الرد الجاري على الخادم والسماعة معاً ويجهّز جيلاً جديداً. */
  private interruptTurn() {
    this.pcmCapture?.stopPreroll();
    if (this.turnAbort) {
      try { this.turnAbort.abort('barge-in'); } catch { /* ok */ }
      this.turnAbort = null;
    }
    if (this.greetingAbort) {
      try { this.greetingAbort.abort('barge-in'); } catch { /* ok */ }
      this.greetingAbort = null;
    }
    if (this.finishTimer) { clearTimeout(this.finishTimer); this.finishTimer = null; }
    this.scheduler.stopAll();
    this.generation += 1;
    this.agentSpeaking = false;
    this.agentAudioStart = 0;
    this.lastAgentSpeechEnd = 0;
  }

  cancelAllPlayback() {
    this.interruptTurn();
  }

  /* ------------------------------ دورة المعالجة ------------------------------ */

  private async processTurn(text: string): Promise<void> {
    if (!this.session || this.ended) return;
    const myGen = this.generation;
    this.setPhase('processing');
    const t0 = performance.now();

    let outcome: 'streamed' | 'unsupported';
    try {
      outcome = await this.runStreamTurn(text, myGen);
    } catch (err: any) {
      if (err?.name === 'AbortError' || this.generation > myGen || this.ended) return;
      // المحرك ما زال ينهي الدورة السابقة (409): محاولة واحدة بعد لحظة — المتصل لا يعلق.
      if (/stream 409/.test(String(err?.message || '')) && this.generation === myGen) {
        await new Promise((r) => setTimeout(r, 320));
        if (this.generation > myGen || this.ended) return;
        try {
          outcome = await this.runStreamTurn(text, myGen);
        } catch (retryErr: any) {
          if (retryErr?.name === 'AbortError' || this.generation > myGen || this.ended) return;
          this.failTurn();
          return;
        }
      } else {
        this.failTurn();
        return;
      }
    }
    if (this.generation > myGen || this.ended) return;
    if (outcome === 'unsupported') {
      this.lastError = 'المحرك على هذا الخادم لا يدعم البث — حدّث الخادم ثم أعد المحاولة';
      this.opts.onError?.(this.lastError);
      this.setPhase('listening');
      this.resumeListening();
      return;
    }
    this.lastLlmLatency = Math.round(performance.now() - t0);
    this.pingDiagnostics();
    if (!this.agentSpeaking) this.resumeListening();
  }

  /** فشل دورة واحدة لا يُنهي المكالمة: رسالة واحدة ثم عودة للاستماع. */
  private failTurn() {
    this.networkErrors += 1;
    this.lastError = 'تعذر إكمال الرد — أعد المحاولة';
    this.opts.onError?.(this.lastError);
    this.setPhase('listening');
    this.resumeListening();
  }

  private async runStreamTurn(text: string, myGen: number): Promise<'streamed' | 'unsupported'> {
    if (!this.session) return 'unsupported';
    const abort = new AbortController();
    this.turnAbort = abort;
    let sawAudio = false;
    let reply = '';

    try {
      const outcome = await streamTurn({
        url: this.api('/api/engine/stream'),
        headers: this.authHeaders(),
        signal: abort.signal,
        body: {
          organization_id: this.opts.organizationId,
          call_id: this.session.call_id,
          realtime_session_id: this.rtSessionId,
          utterance: text,
          interrupt: this.agentSpeaking,
          channel: 'browser',
          voice_id: this.opts.voiceId,
          audio_format: 'pcm16',
          stt_source: 'voice-call',
        },
      }, {
        onSession: (realtimeSessionId) => { if (realtimeSessionId) this.rtSessionId = realtimeSessionId; },
        onAudio: (audio) => {
          if (this.generation > myGen || this.ended) return;
          sawAudio = true;
          if (audio.text) this.recentAgentText = `${this.recentAgentText} ${audio.text}`.slice(-600);
          if (audio.audioBase64) {
            const ok = audio.format === 'pcm16'
              ? this.scheduler.pushPcm16(audio.audioBase64, Number(audio.sampleRate) || 24000)
              : false;
            if (!ok) void this.scheduler.pushEncoded(audio.audioBase64, audio.format)
              .then((played) => { if (!played) this.audioErrors += 1; });
          }
          if (audio.firstAudioMs != null) this.lastTtsLatency = Math.round(audio.firstAudioMs);
          this.beginSpeaking();
        },
        onState: (state) => { if (state === 'SPEAKING') this.beginSpeaking(); },
        onInterrupted: () => {
          this.scheduler.stopAll();
          this.markInterrupted(reply);
        },
        onDone: (text) => {
          reply = text;
          if (text) this.opts.onTranscript('agent', text, { interrupted: false });
        },
      });
      return outcome;
    } finally {
      if (this.turnAbort === abort) this.turnAbort = null;
      if (sawAudio) this.watchFinish();
    }
  }

  private beginSpeaking() {
    if (this.agentSpeaking) return;
    this.agentSpeaking = true;
    this.agentAudioStart = Date.now();
    this.lastAgentSpeechEnd = 0;
    // الميكروفون يُقفل قبل جدولة الصوت — لا يسمع الوكيل نفسه أبداً
    this.stopListening();
    // نجمع آخر 1.4s من صوت المتصل أثناء النطق، جاهزة للحظة المقاطعة
    this.pcmCapture?.startPreroll(1400);
    this.setPhase('speaking');
    this.wakeLevelLoop();
  }

  private markInterrupted(reply: string) {
    if (reply) this.opts.onTranscript('agent', reply, { interrupted: true });
    this.interruptTurn();
    this.setPhase('interrupted', { bargeIn: true });
    this.startListening();
  }

  /** يعلن انتهاء النطق بعد آخر صوت مجدول فعلياً، ثم يعيد فتح الميكروفون. */
  private watchFinish() {
    if (this.finishTimer) { clearTimeout(this.finishTimer); this.finishTimer = null; }
    if (this.ended || !this.agentSpeaking) return;
    const remaining = this.scheduler.remainingMs();
    this.finishTimer = window.setTimeout(() => {
      this.finishTimer = null;
      if (this.ended) return;
      if (this.scheduler.busy) { this.watchFinish(); return; }
      this.agentSpeaking = false;
      this.agentAudioStart = 0;
      this.lastAgentSpeechEnd = Date.now();
      this.pcmCapture?.stopPreroll();
      if (this.session) this.setPhase(this.muted ? 'muted' : 'listening');
      if (!this.muted && this.session && !this.ended) {
        // 320ms فقط بعد آخر صوت (كانت ~1010ms) — الميكروفون يعود حياً فوراً
        window.setTimeout(() => this.startListening(), ECHO_GUARD_MS + 20);
      }
      this.pingDiagnostics();
    }, remaining + 80);
  }

  /* ------------------- نص جاهز (ترحيب) → صوت من المزود ------------------- */

  private async speakText(text: string, chunks?: string[]) {
    if (!text.trim()) return;
    const parts = chunks && chunks.length ? chunks : [text];
    const abort = new AbortController();
    this.greetingAbort = abort;
    for (const part of parts) {
      if (this.ended || abort.signal.aborted) return;
      try {
        const t0 = performance.now();
        const res = await fetch(this.api('/api/voices'), {
          method: 'POST',
          headers: this.authHeaders(),
          signal: abort.signal,
          body: JSON.stringify({
            organization_id: this.opts.organizationId,
            text: part,
            voice_id: this.opts.voiceId,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.audio_base64) throw new Error(data.error || 'تعذر توليد الصوت');
        this.lastTtsLatency = Math.round(performance.now() - t0);
        this.recentAgentText = `${this.recentAgentText} ${part}`.slice(-600);
        this.beginSpeaking();
        if (data.format === 'pcm16') this.scheduler.pushPcm16(data.audio_base64, Number(data.sample_rate) || 24000);
        else await this.scheduler.pushEncoded(data.audio_base64, data.format);
        this.watchFinish();
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        this.opts.onError?.('تعذر تشغيل الترحيب — ابدأ الكلام بعد نغمة الانتظار');
        return;
      }
    }
    this.greetingAbort = null;
  }

  /* ------------------------------ إنهاء + تنظيف ------------------------------ */

  async end(outcome: 'resolved' | 'abandoned' = 'resolved') {
    if (this.ended) return;
    const summary = {
      duration_seconds: this.startedAt ? Math.round((Date.now() - this.startedAt) / 1000) : 0,
      turns: this.turns,
      barge_ins: this.bargeIns,
    };
    this.stopListening();
    this.interruptTurn();
    this.ended = true;
    this.setPhase('ended');
    this.opts.onEnded?.(summary);
    if (this.session) {
      try {
        await fetch(this.api('/api/engine/end'), {
          method: 'POST',
          headers: this.authHeaders(),
          body: JSON.stringify({ organization_id: this.opts.organizationId, call_id: this.session.call_id, outcome }),
        });
      } catch { /* best effort */ }
    }
    this.cleanup();
  }

  private cleanup() {
    this.session = null;
    this.levelLoopActive = false;
    if (this.rafId != null) { cancelAnimationFrame(this.rafId); this.rafId = null; }
    if (this.sttReopenTimer) { clearTimeout(this.sttReopenTimer); this.sttReopenTimer = null; }
    if (this.finishTimer) { clearTimeout(this.finishTimer); this.finishTimer = null; }
    this.scheduler.stopAll();
    this.scheduler.dispose();
    this.scheduler = new AudioScheduler({ context: () => this.audioContext });
    this.liveStt?.dispose();
    this.liveStt = null;
    this.pcmCapture?.dispose();
    this.pcmCapture = null;
    if (this.audioContext) { try { void this.audioContext.close(); } catch { /* ok */ } }
    this.audioContext = null;
    this.analyser = null;
    this.freqData = null;
    if (this.mediaStream) { for (const t of this.mediaStream.getAudioTracks()) t.stop(); this.mediaStream = null; }
    this.turnAbort = null;
    this.greetingAbort = null;
    this.rtSessionId = null;
    this.sttMode = 'stream';
    this.listening = false;
    this.agentSpeaking = false;
    this.agentAudioStart = 0;
    this.lastAgentSpeechEnd = 0;
    this.recentAgentText = '';
    this.bargeStreak = 0;
    this.sttRetries = 0;
    this.micLevelSmoothed = 0;
    this.captureStartedAt = 0;
    this.captureLastVoice = 0;
    this.opts.onLevel?.(0);
    this.opts.onDiagnostics?.(this.diagnostics);
  }
}
