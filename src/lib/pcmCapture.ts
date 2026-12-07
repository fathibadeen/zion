/**
 * PcmCapture — التقاط كلام المتصل كـ PCM16 أحادي لعملية تعرّف على الخادم.
 *
 * يُستخدم فقط كخطة بديلة حين لا يتوفر Web Speech أو يُحجب (network /
 * service-not-allowed / Firefox)، عبر نفس AudioContext والميكروفون
 * المفتوحين بالفعل للمكالمة — بلا طلب إذن إضافي أو جهاز ثانٍ.
 *
 * ملاحظة صدى: التسجيل يبدأ فقط عندما تكون قناة الوكيل الصوتية مغلقة
 * (echoGuardActive=false في المحرك)، فلا يُرسل صوت الوكيل إلى STT أبداً.
 */

export interface CapturedPcm {
  pcm: Int16Array;
  sampleRate: number;
  durationMs: number;
}

export class PcmCapture {
  private ctx: AudioContext;
  private stream: MediaStream;
  private source: MediaStreamAudioSourceNode | null = null;
  private processor: ScriptProcessorNode | null = null;
  private sink: GainNode | null = null;
  private chunks: Float32Array[] = [];
  private recording = false;
  private startedAt = 0;

  constructor(ctx: AudioContext, stream: MediaStream) {
    this.ctx = ctx;
    this.stream = stream;
  }

  get isRecording(): boolean {
    return this.recording;
  }

  start(): void {
    if (this.recording) return;
    this.ensure();
    this.recording = true;
    this.chunks = [];
    this.startedAt = performance.now();
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
  }

  /** إسقاط ما جُمع بلا إرسال (كتم/مقاطعة/صمت). */
  reset(): void {
    this.recording = false;
    this.chunks = [];
    this.startedAt = 0;
  }

  /** يأخذ ما جُمع حتى الآن ويُكمل التسجيل (للبث المتدفق بإطارات قصيرة). */
  take(): CapturedPcm | null {
    if (!this.recording) return null;
    const chunks = this.chunks;
    this.chunks = [];
    const durationMs = Math.round(performance.now() - this.startedAt);
    this.startedAt = performance.now();
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    if (!total) return null;
    const pcm = new Int16Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      for (let i = 0; i < chunk.length; i += 1) {
        const sample = Math.max(-1, Math.min(1, chunk[i]));
        pcm[offset] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
        offset += 1;
      }
    }
    return { pcm, sampleRate: this.ctx.sampleRate, durationMs };
  }

  /** ينهي التسجيل ويعيد PCM16 + معدل العينات + المدة. */
  stop(): CapturedPcm | null {
    if (!this.recording) return null;
    this.recording = false;
    const durationMs = Math.round(performance.now() - this.startedAt);
    const chunks = this.chunks;
    this.chunks = [];
    this.startedAt = 0;
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    if (!total) return null;
    const pcm = new Int16Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      for (let i = 0; i < chunk.length; i += 1) {
        const sample = Math.max(-1, Math.min(1, chunk[i]));
        pcm[offset] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
        offset += 1;
      }
    }
    return { pcm, sampleRate: this.ctx.sampleRate, durationMs };
  }

  dispose(): void {
    this.reset();
    if (this.processor) {
      try { this.processor.onaudioprocess = null; this.processor.disconnect(); } catch { /* ok */ }
      this.processor = null;
    }
    if (this.source) { try { this.source.disconnect(); } catch { /* ok */ } this.source = null; }
    if (this.sink) { try { this.sink.disconnect(); } catch { /* ok */ } this.sink = null; }
  }

  private ensure(): void {
    if (this.processor) return;
    this.source = this.ctx.createMediaStreamSource(this.stream);
    const ctxAny = this.ctx as unknown as { createScriptProcessor?: (size: number, input: number, output: number) => ScriptProcessorNode };
    const proc = ctxAny.createScriptProcessor
      ? ctxAny.createScriptProcessor(4096, 1, 1)
      : (this.ctx as unknown as { createJavaScriptNode: (size: number, input: number, output: number) => ScriptProcessorNode }).createJavaScriptNode(4096, 1, 1);
    this.processor = proc;
    this.sink = this.ctx.createGain();
    this.sink.gain.value = 0; // نُبقي المعالج حياً بلا تمرير الصوت للسماعة (منع الصدى)
    proc.onaudioprocess = (event: AudioProcessingEvent) => {
      if (!this.recording) return;
      this.chunks.push(new Float32Array(event.inputBuffer.getChannelData(0)));
    };
    this.source.connect(proc);
    proc.connect(this.sink);
    this.sink.connect(this.ctx.destination);
  }
}

/** PCM16 → base64 (دفعات لتفادي تجاوز حدّ الوسائط في fromCharCode). */
export function pcmToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, Array.from(slice));
  }
  return btoa(binary);
}
