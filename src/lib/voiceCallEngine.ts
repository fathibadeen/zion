/**
 * محرك عميل المكالمة الطبيعية — Full-Duplex v2 (أداء + استقرار + تشخيصات).
 * التحسينات على v1 (بلا تغيير بروتوكول الاتصال أو محرك الخادم — نفس REST API):
 *  - getUserMedia + AnalyserNode لمستوى صوت حقيقي (المؤشر يتفاعل مع الصوت الفعلي)
 *  - VAD محلي (حد أدنى للطاقة) يكتشف بداية الكلام ونهايته ويحفظ أول/آخر الكلمات
 *  - Audio Queue منظّم بالأجيال: منع تداخل الردود + إلغاء فوري + تنظيف كامل للموارد
 *  - إعادة اتصال أُسّية (بلا تكرار) + منع النقر المتكرر (قفل جلسة واحدة)
 *  - تشخيصات قابلة للقياس فقط: مراحل، زمن STT/LLM/TTS، مستوى الدخل، أخطاء، إعادة اتصال
 */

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
  played: boolean;
  cancelled: boolean;
}

const SILENCE_MS = 800;
const MIN_SPEECH_MS = 320;
const BARGE_GUARD_MS = 380;
const MIC_LEVEL_DECAY = 0.82; // تنعيم المؤشر (منع اهتزاز إعادة التصيير)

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
  private rafId: number | null = null;
  private freqData: Uint8Array | null = null;

  private sttStart = 0;
  private lastSttLatency: number | null = null;
  private lastLlmLatency: number | null = null;
  private lastTtsLatency: number | null = null;
  private speechStart = 0;
  private lastProcessedText = '';
  private lastProcessedAt = 0;
  private agentAudioStart = 0;
  private agentSpeaking = false;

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
      this.startedAt = Date.now();
      this.turns = 0; this.bargeIns = 0; this.generation = 1;
      this.queue = []; this.reconnects = 0;

      this.opts.onTranscript('agent', data.greeting, {});
      this.setPhase('connected');
      this.enqueueSpeech(data.greeting, data.chunks || [data.greeting]);

      this.setupRecognition();
      this.startListening();
      this.startLevelLoop();
      this.setPhase('listening');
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

      // VAD محلي: كلام حقيقي أثناء صوت الوكيل = مقاطعة (بعد حماية الصدى)
      if (raw > 0.12) { this.consecutiveSilence = 0; this.detectBargeIn(); }
      else this.consecutiveSilence++;

      const now = performance.now();
      const emit = now - this.lastLevelEmit >= VoiceCallEngine.LEVEL_INTERVAL_MS
        && (this.micLevelSmoothed > 0.02 || this.consecutiveSilence === 0);
      if (emit) {
        this.lastLevelEmit = now;
        this.opts.onLevel?.(this.micLevelSmoothed);
      }

      // إيقاف الحلقة بعد 3 ثوانٍ صمت متواصل (بلا كلام ولا تشغيل) — استئناف عند النشاط
      if (this.consecutiveSilence > 36 && !this.agentSpeaking && this.micLevelSmoothed < 0.02) {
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

  /* --------------------- STT مستمر (Web Speech API) --------------------- */
  private setupRecognition() {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) {
      this.opts.onError?.('متصفحك لا يدعم التعرف الصوتي — استخدم تبويب المحادثة النصية');
      return;
    }
    this.recognition = new SR();
    this.recognition.lang = 'ar-SA';
    this.recognition.continuous = true;
    this.recognition.interimResults = true;

    this.recognition.onresult = (e: any) => {
      if (!this.recognition) return;
      if (this.muted || this.ended) return;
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
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        this.lastError = 'المتصفح منع الميكروفون — اسمح بالوصول ثم أعد الاتصال';
        this.opts.onError?.(this.lastError);
        this.stopListening();
        this.setPhase('error');
        return;
      }
      if (e.error === 'network') {
        this.networkErrors++;
        this.handleReconnect();
      }
    };
    this.recognition.onend = () => {
      if (!this.recognition) return;
      if (this.listening && !this.ended && !this.muted) {
        setTimeout(() => { try { this.recognition?.start(); } catch { /* started */ } }, 120);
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
    if (this.listening || !this.recognition) return;
    this.listening = true;
    try { this.recognition.start(); } catch { /* already */ }
  }
  stopListening() {
    this.listening = false;
    try { this.recognition?.stop(); } catch { /* ignore */ }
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
    this.bargeIns++;
    this.cancelAllPlayback();
    this.setPhase('interrupted', { bargeIn: true });
  }

  cancelAllPlayback() {
    for (const q of this.queue) {
      if (q.audio && !q.played) { q.audio.pause(); q.audio.src = ''; }
      if (!q.played) q.cancelled = true;
    }
    this.queue = this.queue.filter((q) => q.played);
    this.playing = false;
    this.agentSpeaking = false;
    this.generation++;
    if (this.pendingAbort) { this.pendingAbort.abort('barge-in'); this.pendingAbort = null; }
  }

  /* --------------------------- دورة المعالجة --------------------------- */
  private async processTurn(text: string) {
    if (!this.session || this.ended) return;
    const myGen = this.generation;
    this.setPhase('processing');
    const t0 = performance.now();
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

  /* ------------------ Audio Queue (أجيال + إلغاء + تنظيف) ------------------ */
  private enqueueSpeech(_fullText: string, chunks: string[]) {
    const gen = this.generation;
    for (const text of chunks) this.queue.push({ text, generation: gen, played: false, cancelled: false });
    this.playNext();
  }

  private playNext() {
    if (this.playing) return;
    const next = this.queue.find((q) => !q.played && !q.cancelled);
    if (!next) {
      this.agentSpeaking = false;
      if (this.session && !this.ended) this.setPhase(this.muted ? 'muted' : 'listening');
      return;
    }
    this.playing = true;
    this.agentSpeaking = true;
    this.agentAudioStart = Date.now();
    this.wakeLevelLoop();
    this.setPhase('speaking');
    const t0 = performance.now();

    fetch(`${this.opts.apiBase || ''}/api/voices`, {
      method: 'POST',
      headers: this.authHeaders(),
      body: JSON.stringify({
        organization_id: this.opts.organizationId,
        text: next.text,
        voice_id: this.opts.voiceId,
      }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (next.cancelled || this.generation > next.generation) {
          this.playing = false;
          this.playNext();
          return;
        }
        if (!data.audio_base64) { this.markPlayed(next); return; }
        const audio = new Audio(`data:audio/${data.format || 'wav'};base64,${data.audio_base64}`);
        next.audio = audio;
        this.lastTtsLatency = Math.round(performance.now() - t0);
        audio.onended = () => this.markPlayed(next);
        audio.onerror = () => { this.audioErrors++; this.markPlayed(next); };
        audio.play().catch(() => { this.audioErrors++; this.markPlayed(next); });
      })
      .catch(() => { this.audioErrors++; this.markPlayed(next); });
  }

  private markPlayed(chunk: QueuedChunk) {
    chunk.played = true;
    if (chunk.audio) { chunk.audio.onended = null; chunk.audio.onerror = null; }
    this.playing = false;
    this.playNext();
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
    // MediaStream
    if (this.mediaStream) { for (const t of this.mediaStream.getAudioTracks()) t.stop(); this.mediaStream = null; }
    // Recognition
    if (this.recognition) {
      this.recognition.onresult = null; this.recognition.onerror = null; this.recognition.onend = null;
      try { this.recognition.stop(); } catch { /* ok */ }
      this.recognition = null;
    }
    // Audio queue
    for (const q of this.queue) {
      if (q.audio) { q.audio.pause(); q.audio.onended = null; q.audio.onerror = null; q.audio.src = ''; }
    }
    this.queue = [];
    if (this.pendingAbort) { this.pendingAbort.abort('cleanup'); this.pendingAbort = null; }
    this.micLevelSmoothed = 0;
    this.opts.onLevel?.(0);
    this.opts.onDiagnostics?.(this.diagnostics);
  }
}
