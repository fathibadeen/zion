/**
 * PcmCapture — التقاط كلام المتصل كـ PCM16 أحادي بمعدل 16kHz.
 *
 * لماذا 16kHz: الميكروفون يعمل عند 48kHz، وإرسال 48kHz إلى الخادم يعني 96KB/s
 * (128KB/s بعد base64) لكل متصل. Deepgram يستخدم 16kHz داخلياً، فالتحويل هنا
 * يقلّل الحمل ثلاث مرات ويقصّر زمن كل مقطع على شبكات الجوال بلا خسارة دقة
 * مسموعة للكلام. التحويل بمتوسط نافذة (box filter) يمنع التعرّج (aliasing).
 *
 * Pre-roll: أثناء نطق الوكيل لا نرسل صوتاً (منع الصدى)، لكن نُبقي آخر ~1.2s
 * في حلقة محدودة. عند المقاطعة تُرسَل هذه الفتحة مع أول مقطع، فلا تُفقد أول
 * كلمة قالها المتصل — وهذا فرق محسوس أمام الأنظمة التي تعيد فتح المايك بعد
 * المقاطعة فقط.
 */

export const CAPTURE_RATE = 16000;
const PRE_ROLL_MS_DEFAULT = 1200;

export interface CapturedPcm {
  pcm: Int16Array;
  sampleRate: number;
  durationMs: number;
}

function toPcm16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    out[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return out;
}

/** يحوّل Float32 من معدل المصدر إلى 16kHz بمتوسط النافذة (منع التعرّج). */
export function downsampleToPcm16(samples: Float32Array, sourceRate: number, targetRate = CAPTURE_RATE): Int16Array {
  const src = Number(sourceRate) || targetRate;
  if (src === targetRate || !samples.length) return toPcm16(samples);
  const ratio = src / targetRate;
  const count = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const from = Math.floor(i * ratio);
    const to = Math.min(samples.length, Math.max(from + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = from; j < to; j += 1) sum += samples[j];
    out[i] = sum / (to - from);
  }
  return toPcm16(out);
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

  /* حلقة ما قبل الكلام (barge-in) */
  private preroll: Float32Array[] = [];
  private prerollSamples = 0;
  private prerollActive = false;
  private prerollMs = PRE_ROLL_MS_DEFAULT;

  constructor(ctx: AudioContext, stream: MediaStream) {
    this.ctx = ctx;
    this.stream = stream;
  }

  /** معدل الإخراج (بعد إعادة أخذ العينات) — يُرسَل للخادم في stt_open */
  get sampleRate(): number {
    return CAPTURE_RATE;
  }

  get sourceRate(): number {
    return this.ctx.sampleRate;
  }

  get isRecording(): boolean {
    return this.recording;
  }

  start(): void {
    if (this.recording) return;
    this.ensure();
    this.recording = true;
    this.chunks = [];
    this.clearPreroll(); // لا نُكرّر صوتاً سبق إرساله
    this.startedAt = performance.now();
    if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
  }

  /** إسقاط ما جُمع بلا إرسال (كتم/مقاطعة/صمت). */
  reset(): void {
    this.recording = false;
    this.chunks = [];
    this.startedAt = 0;
  }

  /** يبدأ حلقة ما قبل الكلام (تُستدعى عند بدء نطق الوكيل). */
  startPreroll(ms = PRE_ROLL_MS_DEFAULT): void {
    this.ensure();
    this.prerollActive = true;
    this.prerollMs = Math.max(300, Number(ms) || PRE_ROLL_MS_DEFAULT);
    this.clearPreroll();
  }

  stopPreroll(): void {
    this.prerollActive = false;
    this.clearPreroll();
  }

  /**
   * يأخذ آخر `ms` من صوت ما قبل الكلام (للحظة المقاطعة) ويُفرّغ الحلقة.
   * تُستدعى **قبل** start() لأن start يمسح الحلقة.
   */
  takePreroll(ms = 700): CapturedPcm | null {
    if (!this.preroll.length) return null;
    const wantSamples = Math.round((Math.max(150, ms) / 1000) * this.ctx.sampleRate);
    const merged = this.mergePreroll(wantSamples);
    this.clearPreroll();
    if (!merged.length) return null;
    const pcm = downsampleToPcm16(merged, this.ctx.sampleRate);
    if (!pcm.length) return null;
    return { pcm, sampleRate: CAPTURE_RATE, durationMs: Math.round((merged.length / this.ctx.sampleRate) * 1000) };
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
    const merged = new Float32Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    return { pcm: downsampleToPcm16(merged, this.ctx.sampleRate), sampleRate: CAPTURE_RATE, durationMs };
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
    const merged = new Float32Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    return { pcm: downsampleToPcm16(merged, this.ctx.sampleRate), sampleRate: CAPTURE_RATE, durationMs };
  }

  dispose(): void {
    this.reset();
    this.stopPreroll();
    if (this.processor) {
      try { this.processor.onaudioprocess = null; this.processor.disconnect(); } catch { /* ok */ }
      this.processor = null;
    }
    if (this.source) { try { this.source.disconnect(); } catch { /* ok */ } this.source = null; }
    if (this.sink) { try { this.sink.disconnect(); } catch { /* ok */ } this.sink = null; }
  }

  /* ------------------------------- داخلي ------------------------------- */

  private clearPreroll(): void {
    this.preroll = [];
    this.prerollSamples = 0;
  }

  /** آخر `wantSamples` من الحلقة (بالترتيب الزمني). */
  private mergePreroll(wantSamples: number): Float32Array {
    if (wantSamples <= 0) return new Float32Array(0);
    const take = Math.min(wantSamples, this.prerollSamples);
    const out = new Float32Array(take);
    let written = take;
    for (let i = this.preroll.length - 1; i >= 0 && written > 0; i -= 1) {
      const chunk = this.preroll[i];
      const use = Math.min(chunk.length, written);
      written -= use;
      out.set(chunk.subarray(chunk.length - use), written);
    }
    return out;
  }

  private pushPreroll(frame: Float32Array): void {
    this.preroll.push(frame);
    this.prerollSamples += frame.length;
    const cap = Math.round((this.prerollMs / 1000) * this.ctx.sampleRate);
    while (this.prerollSamples > cap && this.preroll.length > 1) {
      const dropped = this.preroll.shift();
      this.prerollSamples -= dropped ? dropped.length : 0;
    }
  }

  private ensure(): void {
    if (this.processor) return;
    this.source = this.ctx.createMediaStreamSource(this.stream);
    const ctxAny = this.ctx as unknown as { createScriptProcessor?: (size: number, input: number, output: number) => ScriptProcessorNode };
    const proc = ctxAny.createScriptProcessor
      ? ctxAny.createScriptProcessor(2048, 1, 1)
      : (this.ctx as unknown as { createJavaScriptNode: (size: number, input: number, output: number) => ScriptProcessorNode }).createJavaScriptNode(2048, 1, 1);
    this.processor = proc;
    this.sink = this.ctx.createGain();
    this.sink.gain.value = 0; // نُبقي المعالج حياً بلا تمرير الصوت للسماعة (منع الصدى)
    proc.onaudioprocess = (event: AudioProcessingEvent) => {
      const frame = new Float32Array(event.inputBuffer.getChannelData(0));
      if (this.recording) {
        this.chunks.push(frame);
        // سقف أمان: لا نحتفظ بأكثر من دقيقتين في وضع المقطع الواحد
        if (this.chunks.length > 1200) this.chunks.shift();
      } else if (this.prerollActive) {
        this.pushPreroll(frame);
      }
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
