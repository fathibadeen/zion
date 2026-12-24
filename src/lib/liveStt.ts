/**
 * LiveStt — تعرّف كلام متدفق على الخادم (Deepgram Nova عبر جلسة HTTP).
 *
 * نفس العقد الذي يستخدمه الودجت (stt_open / stt_chunk / stt_close) لكن
 * لصفحات اللوحة: المفتاح يبقى على الخادم، والبريد يحمل توكن الجلسة.
 *
 * ثلاثة قرارات تصنع الإحساس «كأنه Deepgram»:
 *  1. **جلسة واحدة لكل مكالمة**: لا نغلق الجلسة عند نطق الوكيل ولا بعد كل دور.
 *     إعادة الفتح كانت تكلّف 100–300ms قبل أول نص في كل دور. الجلسة تبقى
 *     مفتوحة، والخادم يرسل KeepAlive فلا يُغلقها صمت الوكيل الطويل.
 *  2. **لا نستجوب الخادم بلا صوت**: كان كل دور يرسل ~8 طلبات/ثانية حتى في
 *     الصمت. الآن الطلب يُرسل عند وجود صوت، أو لبضع قراءات قصيرة بعد نهاية
 *     الكلام كي يصل النص النهائي — نفس الاستجابة بجزء يسير من الحمل.
 *  3. **نهاية الدور الحقيقية لا أول وقفة**: Deepgram يُعلن `speech_final`
 *     بعد 300ms صمت، وقد يكون فاصلاً داخل الجملة. نسأل عن `utterance_end`
 *     (صمت ~1s منذ آخر كلمة) ونُنهي بعده فوراً (120ms) — فلا يُرسل نصف سؤال
 *     ولا ننتظر ثانية زائدة بعد تأكيد المزود.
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
  onError?: (error: unknown) => void;
  /** الجلسة فُتحت وتستقبل صوتًا */
  onReady?: () => void;
  /** التقاط مشترك مع المحرك (لا نُنشئ معالجاً ثانياً على نفس الميكروفون) */
  capture?: PcmCapture;
  language?: string;
  chunkMs?: number;
  /** مهلة سماح بعد إشارة نهاية الكلام قبل إرسال الجملة */
  endGraceMs?: number;
  /** نفس المهلة عندما يبدو النص ناقصاً (ينتهي بعطف/طلب معلّق) */
  incompleteGraceMs?: number;
  /** صمت طويل بعد كلام بلا إشارة نهاية (شبكة/تقطيع) */
  silenceMs?: number;
}

/*
 * 120ms بعد utterance_end فقط. القياس الحي أثبت أن speech_final يصل بعد
 * 300ms صمت والمتصل قد يكمل بعد 700ms (فاصل جملة)، لذلك لا نُنهي عليه.
 */
const DEFAULTS = { chunkMs: 100, endGraceMs: 120, incompleteGraceMs: 200, silenceMs: 1400 };
/** إن أعلن المزود نهاية الكلام قبل وصول النهائي — انتظار قصير للنص الأدق */
const FINAL_WAIT_MS = 320;

/** أواخر الجمل التي تعني «ما زال يتكلم» — تُمدّ لها مهلة الصمت. */
const INCOMPLETE_TAILS = new Set([
  'و', 'او', 'ثم', 'بس', 'يعني', 'ابي', 'ابغى', 'ابغي', 'بغيت', 'ودي', 'كنت',
  'عن', 'في', 'من', 'على', 'ان', 'لكن', 'حتى', 'الا', 'يا', 'هو', 'هي', 'مع',
]);

function normalizeTail(text: string): string {
  return String(text || '')
    .replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** هل تنتهي الجملة بما يوحي أنها لم تكتمل؟ */
export function looksIncomplete(text: string): boolean {
  const clean = normalizeTail(text);
  if (!clean) return false;
  const last = clean.split(' ').pop() || '';
  return INCOMPLETE_TAILS.has(last);
}

export class LiveStt {
  private opts: LiveSttOptions;
  private capture: PcmCapture | null = null;
  private ownsCapture = false;
  private ctx: AudioContext | null = null;
  private timer: number | null = null;
  private streamId: string | null = null;
  private opening = false;
  /** وعد الفتح الجاري — start() أثناء prewarm ينتظره بدل إرجاع false */
  private openPromise: Promise<boolean> | null = null;
  private prewarming = false;
  private text = '';
  /** آخر نص وسيط — احتياط حين تصل نهاية الكلام قبل النهائي (لا نُسقط الجملة) */
  private lastPartial = '';
  private heard = false;
  private lastHeardAt = 0;
  private endedAt = 0;
  private lastPollAt = 0;
  private inFlight = false;
  private listening = false;
  private startedAt = 0;
  private disposed = false;
  /** صوت ما قبل المقاطعة يُرسل مع أول مقطع في الجلسة */
  private pendingPcm: Int16Array | null = null;

  constructor(opts: LiveSttOptions) {
    this.opts = opts;
  }

  get isListening(): boolean {
    return this.listening;
  }

  get hasStream(): boolean {
    return Boolean(this.streamId);
  }

  /** يربط الميكروفون المفتوح ومحرك الصوت الموجود (بلا إذن إضافي) */
  attach(ctx: AudioContext, stream: MediaStream): void {
    this.ctx = ctx;
    if (!this.capture) {
      this.capture = this.opts.capture || new PcmCapture(ctx, stream);
      this.ownsCapture = !this.opts.capture;
    }
    if (this.timer == null) {
      this.timer = window.setInterval(() => { void this.tick(); }, this.opts.chunkMs ?? DEFAULTS.chunkMs);
    }
  }

  /**
   * تسخين الجلسة قبل الحاجة إليها: يفتح مقبس Deepgram بينما الوكيل يسلّم
   * الترحيب، فأول كلمة من المتصل لا تدفع ثمن الاتصال.
   */
  prewarm(): void {
    if (this.disposed || this.streamId || this.openPromise) return;
    this.prewarming = true;
    void this.open().finally(() => { this.prewarming = false; });
  }

  /** يجمع آخر صوت المتصل أثناء نطق الوكيل (للمقاطعة بلا فقدان أول كلمة). */
  startPreroll(ms = 1400): void {
    this.capture?.startPreroll(ms);
  }

  stopPreroll(): void {
    this.capture?.stopPreroll();
  }

  /**
   * يحوّل ما جُمع قبل المقاطعة إلى مقطع يُرسل مع أول طلب في الجلسة.
   * يُستدعى قبل start() مباشرة.
   */
  prime(ms = 700): Int16Array | null {
    const pcm = this.capture?.takePreroll(ms)?.pcm || null;
    if (pcm) this.pendingPcm = pcm;
    return pcm;
  }

  /** يبدأ الاستماع (يفتح جلسة الخادم عند أول حاجة) */
  async start(primePcm?: Int16Array | null): Promise<boolean> {
    if (this.disposed || !this.capture) return false;
    if (primePcm && primePcm.length) this.pendingPcm = primePcm;
    this.listening = true;
    this.startedAt = this.startedAt || performance.now();
    this.capture.start();
    if (this.streamId) {
      this.opts.onReady?.();
      return true;
    }
    return this.open();
  }

  private async open(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.streamId) return true;
    // فتح جارٍ (تسخين مثلاً): ننتظره بنفس الوعد بدل إرجاع false كاذب
    if (this.openPromise) return this.openPromise;
    this.openPromise = this._open();
    try {
      return await this.openPromise;
    } finally {
      this.openPromise = null;
    }
  }

  private async _open(): Promise<boolean> {
    this.opening = true;
    try {
      const res = await this.opts.send({
        action: 'stt_open',
        sample_rate: this.capture?.sampleRate || 16000,
        language: this.opts.language || 'ar-SA',
      });
      if (!res || res.error || !res.stream_id) {
        const err = new Error(String((res && res.error) || 'stt_open مرفوض')) as Error & { code?: string };
        if (res && res.unsupported) err.code = 'stt_stream_unsupported';
        throw err;
      }
      this.streamId = String(res.stream_id);
      this.text = '';
      this.lastPartial = '';
      this.heard = false;
      this.endedAt = 0;
      this.lastHeardAt = 0;
      this.lastPollAt = 0;
      this.startedAt = performance.now();
      this.opts.onReady?.();
      return true;
    } catch (err) {
      // فشل التسخين ليس فشلاً للمكالمة: الدور الأول سيحاول بدوره
      if (!this.prewarming) {
        this.listening = false;
        this.opts.onError?.(err instanceof Error ? err : new Error('تعذر فتح جلسة التعرّف'));
      }
      return false;
    } finally {
      this.opening = false;
    }
  }

  /**
   * إيقاف مؤقت (نطق الوكيل/الكتم): يُنهي أي جملة مسموعة **ويُبقي الجلسة
   * مفتوحة** كي يستأنف الاستماع فوراً عند نهاية النطق.
   */
  pause(): void {
    this.listening = false;
    if (this.heard) this.emitFinal();
    else this.dropAudio();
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
    if (this.ownsCapture) this.capture?.dispose();
    this.capture = null;
    this.ctx = null;
  }

  /* --------------------------------- داخلي --------------------------------- */

  private dropAudio(): void {
    this.capture?.reset();
    this.startedAt = performance.now();
    this.text = '';
    this.lastPartial = '';
    this.heard = false;
    this.endedAt = 0;
    this.lastHeardAt = 0;
    this.pendingPcm = null;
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

  private endGrace(): number {
    const base = this.opts.endGraceMs ?? DEFAULTS.endGraceMs;
    return looksIncomplete(this.lastPartial) ? (this.opts.incompleteGraceMs ?? DEFAULTS.incompleteGraceMs) : base;
  }

  private async tick(): Promise<void> {
    if (!this.listening || this.disposed) return;
    const cap = this.capture;
    if (!cap) return;
    const now = Date.now();

    // نهاية دور حقيقية من المزود (صمت ~1s) → أرسل الجملة فوراً،
    // و**أبقِ الجلسة** مفتوحة للدور التالي.
    if (this.streamId && this.endedAt && now - this.endedAt > this.endGrace()) {
      const waited = now - this.endedAt;
      if (!this.text && this.lastPartial && waited < this.endGrace() + FINAL_WAIT_MS) return;
      this.emitFinal();
      return;
    }
    // صمت طويل بعد كلام بلا إشارة نهاية → أنهِ الجملة
    if (this.streamId && this.heard && now - this.lastHeardAt > (this.opts.silenceMs ?? DEFAULTS.silenceMs)) {
      this.emitFinal();
      return;
    }
    if (!this.streamId) {
      if (!this.opening) void this.open();
      return;
    }
    if (this.inFlight) return;

    const pcm = this.pendingPcm || cap.take()?.pcm || null;
    // لا صوت ولا انتظار لنص نهائي → لا طلب شبكة إطلاقاً (كان 8/ثانية في الصمت)
    const awaitingFinal = (this.heard && now - this.lastHeardAt < 900) || (this.endedAt > 0 && now - this.endedAt < 1000);
    if (!pcm && !awaitingFinal) return;
    if (!pcm && now - this.lastPollAt < 120) return;

    const body: Record<string, unknown> = { action: 'stt_chunk', stream_id: this.streamId };
    if (pcm) {
      body.audio_base64 = pcmToBase64(pcm);
      this.pendingPcm = null;
    }
    this.inFlight = true;
    this.lastPollAt = now;
    try {
      const res = await this.opts.send(body);
      if (!res || res.error || res.expired || res.closed) {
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
      // speech_pause = توقف مؤقت داخل الجملة؛ لا يُنهي الدور.
      // نهاية الدور: نبضة UtteranceEnd فقط (صمت ~1s منذ آخر كلمة).
      if (res.utterance_end) this.endedAt = Date.now();
    } catch (err) {
      this.streamId = null;
      this.opts.onError?.(err instanceof Error ? err.message : 'فشل إرسال الصوت');
    } finally {
      this.inFlight = false;
    }
  }
}
