/**
 * LiveStt — تعرّف كلام متدفق على الخادم (Deepgram Nova عبر جلسة HTTP).
 *
 * نفس العقد الذي يستخدمه الودجت (stt_open / stt_chunk / stt_close) لكن
 * لصفحات اللوحة: المفتاح يبقى على الخادم، والبريد يحمل توكن الجلسة.
 *
 * لماذا ليست Web Speech API: خدمة المتصفح تُحجب/تنقطع (network,
 * service-not-allowed) وتُطلق أخطاء «already started» عند إعادة التشغيل،
 * ولا تعطي لهجة سعودية بنفس الجودة. Deepgram يعيد النص النهائي بعد ~400ms
 * صمت (endpointing) بدل مؤقّت 750ms محليًا.
 */

import { PcmCapture, pcmToBase64 } from './pcmCapture';

export type LiveSttSend = (body: Record<string, unknown>) => Promise<Record<string, unknown>>;

export interface LiveSttOptions {
  /** إرسال إجراء إلى الخادم: stt_open / stt_chunk / stt_close */
  send: LiveSttSend;
  /** جملة نهائية جاهزة لدورة المحادثة */
  onFinal: (text: string, meta: { durationMs: number; latencyMs: number }) => void;
  /** نص وسيط للعرض الفوري (اختياري) */
  onPartial?: (text: string) => void;
  /** فشل غير قابل للاستمرار — على المستدعي التحويل لخطة بديلة */
  onError?: (message: string) => void;
  /** الجلسة فُتحت وتستقبل صوتًا */
  onReady?: () => void;
  language?: string;
  chunkMs?: number;
  /** مهلة سماح بعد إشارة نهاية الكلام قبل إرسال الجملة */
  endGraceMs?: number;
  /** صمت طويل بعد كلام بلا إشارة نهاية (شبكة/تقطيع) */
  silenceMs?: number;
}

const DEFAULTS = { chunkMs: 120, endGraceMs: 300, silenceMs: 1400 };
/** إن أعلن المزود نهاية الكلام قبل وصول النهائي — انتظار قصير للنص الأدق */
const FINAL_WAIT_MS = 400;

export class LiveStt {
  private opts: LiveSttOptions;
  private capture: PcmCapture | null = null;
  private ctx: AudioContext | null = null;
  private timer: number | null = null;
  private streamId: string | null = null;
  private opening = false;
  private text = '';
  /** آخر نص وسيط — احتياط حين تصل نهاية الكلام قبل النهائي (لا نُسقط الجملة) */
  private lastPartial = '';
  private heard = false;
  private lastHeardAt = 0;
  private endedAt = 0;
  private inFlight = false;
  private listening = false;
  private startedAt = 0;
  private disposed = false;

  constructor(opts: LiveSttOptions) {
    this.opts = opts;
  }

  get isListening(): boolean {
    return this.listening;
  }

  /** يربط الميكروفون المفتوح ومحرك الصوت الموجود (بلا إذن إضافي) */
  attach(ctx: AudioContext, stream: MediaStream): void {
    this.ctx = ctx;
    if (!this.capture) this.capture = new PcmCapture(ctx, stream);
    if (this.timer == null) {
      this.timer = window.setInterval(() => { void this.tick(); }, this.opts.chunkMs ?? DEFAULTS.chunkMs);
    }
  }

  /** يبدأ الاستماع (يفتح جلسة الخادم عند أول حاجة) */
  async start(): Promise<boolean> {
    if (this.disposed || !this.capture) return false;
    this.listening = true;
    this.startedAt = this.startedAt || performance.now();
    this.capture.start();
    if (this.streamId) return true;
    return this.open();
  }

  private async open(): Promise<boolean> {
    if (this.opening || this.streamId || this.disposed) return Boolean(this.streamId);
    this.opening = true;
    try {
      const res = await this.opts.send({
        action: 'stt_open',
        sample_rate: this.ctx?.sampleRate || 48000,
        language: this.opts.language || 'ar-SA',
      });
      if (!res || res.error || !res.stream_id) throw new Error(String((res && res.error) || 'stt_open مرفوض'));
      this.streamId = String(res.stream_id);
      this.text = '';
      this.heard = false;
      this.endedAt = 0;
      this.lastHeardAt = 0;
      this.startedAt = performance.now();
      this.opts.onReady?.();
      return true;
    } catch (err) {
      this.listening = false;
      this.opts.onError?.(err instanceof Error ? err.message : 'تعذر فتح جلسة التعرّف');
      return false;
    } finally {
      this.opening = false;
    }
  }

  /** إيقاف مؤقت (نطق الوكيل/الكتم): يُنهي أي جملة مسموعة ثم يغلق الجلسة */
  pause(): void {
    this.listening = false;
    if (this.heard) this.emitFinal();
    else this.dropAudio();
    this.closeStream();
  }

  /** إنهاء كامل مع إعادة أي جملة غير مُرسلة */
  stop(): void {
    this.listening = false;
    if (this.heard) this.emitFinal();
    this.dropAudio();
    this.closeStream();
  }

  dispose(): void {
    this.stop();
    this.disposed = true;
    if (this.timer != null) { window.clearInterval(this.timer); this.timer = null; }
    this.capture?.dispose();
    this.capture = null;
    this.ctx = null;
  }

  /* --------------------------------- داخلي --------------------------------- */

  private dropAudio(): void {
    this.capture?.reset();
    this.text = '';
    this.lastPartial = '';
    this.heard = false;
    this.endedAt = 0;
    this.lastHeardAt = 0;
  }

  private closeStream(): void {
    const id = this.streamId;
    this.streamId = null;
    this.inFlight = false;
    this.text = '';
    this.lastPartial = '';
    this.heard = false;
    this.endedAt = 0;
    if (id) void this.opts.send({ action: 'stt_close', stream_id: id }).catch(() => {});
  }

  private emitFinal(): void {
    const text = (this.text || this.lastPartial).replace(/\s+/g, ' ').trim();
    this.lastPartial = '';
    const durationMs = Math.round(performance.now() - this.startedAt);
    const latencyMs = this.lastHeardAt ? Math.round(performance.now() - this.lastHeardAt) : 0;
    this.text = '';
    this.heard = false;
    this.endedAt = 0;
    this.lastHeardAt = 0;
    this.startedAt = performance.now();
    if (!text || text.length < 2 || durationMs < 250) return;
    this.opts.onFinal(text, { durationMs, latencyMs });
  }

  private async tick(): Promise<void> {
    if (!this.listening || this.disposed) return;
    const cap = this.capture;
    if (!cap) return;

    // نهاية الكلام أعلنها المزود + مهلة السماح → أرسل الجملة وافتح جلسة جديدة
    if (this.streamId && this.endedAt && Date.now() - this.endedAt > (this.opts.endGraceMs ?? DEFAULTS.endGraceMs)) {
      // النهائي لم يصل بعد لكن هناك نص وسيط → مهلة أقصر من إسقاط الجملة
      const waited = Date.now() - this.endedAt;
      if (!this.text && this.lastPartial && waited < (this.opts.endGraceMs ?? DEFAULTS.endGraceMs) + FINAL_WAIT_MS) return;
      this.emitFinal();
      this.closeStream();
      if (this.listening) void this.open();
      return;
    }
    // صمت طويل بعد كلام بلا إشارة نهاية → أنهِ الجملة
    if (this.streamId && this.heard && Date.now() - this.lastHeardAt > (this.opts.silenceMs ?? DEFAULTS.silenceMs)) {
      this.emitFinal();
      this.closeStream();
      if (this.listening) void this.open();
      return;
    }
    if (!this.streamId) {
      if (!this.opening) void this.open();
      return;
    }
    if (this.inFlight) return;

    const pcm = cap.take();
    const body: Record<string, unknown> = { action: 'stt_chunk', stream_id: this.streamId };
    if (pcm) body.audio_base64 = pcmToBase64(pcm.pcm);
    this.inFlight = true;
    try {
      const res = await this.opts.send(body);
      if (!res || res.error || res.expired) {
        this.streamId = null;
        this.inFlight = false;
        this.opts.onError?.(String((res && res.error) || 'انتهت جلسة التعرّف'));
        return;
      }
      const finals = Array.isArray(res.finals) ? res.finals : [];
      if (finals.length) {
        this.text = `${this.text} ${finals.join(' ')}`.replace(/\s+/g, ' ').trim();
        this.heard = true;
        this.lastHeardAt = Date.now();
        this.endedAt = 0;
      }
      if (res.partial) {
        this.lastPartial = String(res.partial);
        this.heard = true;
        this.lastHeardAt = Date.now();
        this.endedAt = 0;
        this.opts.onPartial?.(this.lastPartial);
      }
      if (res.utterance_end) this.endedAt = Date.now();
    } catch (err) {
      this.streamId = null;
      this.opts.onError?.(err instanceof Error ? err.message : 'فشل إرسال الصوت');
    } finally {
      this.inFlight = false;
    }
  }
}
