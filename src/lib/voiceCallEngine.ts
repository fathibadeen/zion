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
  /** صوت جاهز من مسار البث (NDJSON) — يُشغَّل مباشرة بدل طلب /api/voices */
  audioBase64?: string | null;
  format?: string | null;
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
      // جلسة محرك مُهيأة مسبقًا على الخادم — أول دورة تبدأ فورًا بدل تحميلها
      this.rtSessionId = data.realtime_session_id || null;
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
      const err = String(e?.error || '');
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        this.lastError = 'المتصفح منع الميكروفون — اسمح بالوصول من إعدادات الموقع ثم أعد الاتصال';
        this.opts.onError?.(this.lastError);
        this.stopListening();
        this.setPhase('error');
        return;
      }
      if (err === 'audio-capture') {
        this.lastError = 'لم يُعثر على ميكروفون — تحقق من الجهاز وإعدادات المتصفح';
        this.opts.onError?.(this.lastError);
        this.stopListening();
        this.setPhase('error');
        return;
      }
      if (err === 'language-not-supported') {
        this.lastError = 'لغة التعرف ar-SA غير مدعومة في هذا المتصفح';
        this.opts.onError?.(this.lastError);
        this.stopListening();
        this.setPhase('error');
        return;
      }
      if (err === 'network') {
        this.networkErrors++;
        this.handleReconnect();
        return;
      }
      // 'no-speech' / 'aborted' / 'unknown' — إعادة تشغيل هادئة (لا إظهار خطأ)
      if (this.listening && !this.ended && !this.muted) {
        setTimeout(() => { try { this.recognition?.start(); } catch { /* already started */ } }, 200);
      }
    };
    this.recognition.onend = () => {
      if (!this.recognition) return;
      if (this.listening && !this.ended && !this.muted) {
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
    if (!this.recognition) return;
    if (this.listening) return;
    this.listening = true;
    try { this.recognition.start(); }
    catch (e: any) {
      // InvalidStateError = already started → تجاهل
      if (!/InvalidState/i.test(String(e?.message || e))) {
        this.lastError = 'تعذر بدء التعرف الصوتي — ' + String(e?.message || e);
        this.opts.onError?.(this.lastError);
      }
    }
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
    for (const src of this.activeSources) {
      try { src.onended = null; src.stop(); } catch { /* ok */ }
    }
    this.activeSources = [];
    this.scheduledUntil = 0;
    if (this.finishTimer) { clearTimeout(this.finishTimer); this.finishTimer = null; }
    this.playing = false;
    this.agentSpeaking = false;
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

  /** يجدول المقطع على ساعة الصوت ويعود بعد بدء التشغيل (لا ينتظر نهايته). */
  private async playSegment(chunk: QueuedChunk): Promise<void> {
    if (!chunk.audioBase64) return;
    const ctx = this.ensurePlaybackContext();
    if (ctx) {
      try {
        const buffer = await ctx.decodeAudioData(this.base64ToBuffer(chunk.audioBase64));
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(ctx.destination);
        const startAt = Math.max(ctx.currentTime + 0.02, this.scheduledUntil);
        src.start(startAt);
        this.scheduledUntil = startAt + buffer.duration;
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
      this.scheduledUntil = 0;
      if (this.session) this.setPhase(this.muted ? 'muted' : 'listening');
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
    for (const src of this.activeSources) { try { src.onended = null; src.stop(); } catch { /* ok */ } }
    this.activeSources = [];
    this.scheduledUntil = 0;
    if (this.finishTimer) { clearTimeout(this.finishTimer); this.finishTimer = null; }
    if (this.pendingAbort) { this.pendingAbort.abort('cleanup'); this.pendingAbort = null; }
    if (this.streamAbort) { this.streamAbort.abort('cleanup'); this.streamAbort = null; }
    this.rtSessionId = null;
    this.micLevelSmoothed = 0;
    this.opts.onLevel?.(0);
    this.opts.onDiagnostics?.(this.diagnostics);
  }
}
