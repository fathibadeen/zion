/**
 * AudioScheduler — مشغّل صوت واحد للوحة (المكالمة + الاختبار).
 *
 * لماذا مشغّل واحد: كل مسار صوتي سابق كان يجمع أجزاء الرد بنفسه (عنصر Audio
 * لكل مقطع، أو جدولة Web Audio في المحرك)، فاختلف التأخير والفواصل والمقاطعة
 * بين الشاشات. هنا جدولة واحدة على ساعة AudioContext: أول مقطع يبدأ فوراً،
 * والتالي يبدأ عند نهاية الأول تماماً (بلا فجوة مسموعة)، والمقاطعة تُسكت كل شيء.
 *
 * PCM16 (السعودي من Orpheus) يُحوَّل مباشرة إلى AudioBuffer بلا فك حاوية،
 * والأنواع المُرمّزة (wav/mpeg) تُفكّ عبر decodeAudioData، وإن تعذّر فك الترميز
 * يُستخدم عنصر Audio كخطة أخيرة.
 */

const FADE_MAX_S = 0.008;

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

export interface AudioSchedulerOptions {
  /** إعادة استخدام AudioContext قائم (المحرك يستخدمه للميكروفون والمحلل) */
  context?: () => AudioContext | null;
}

export class AudioScheduler {
  private opts: AudioSchedulerOptions;
  private ctx: AudioContext | null = null;
  private ownsCtx = false;
  private sources = new Set<AudioBufferSourceNode>();
  private elements = new Set<HTMLAudioElement>();
  private until = 0;
  private disposed = false;

  constructor(opts: AudioSchedulerOptions = {}) {
    this.opts = opts;
  }

  /** هل هناك صوت مجدول/يعمل الآن؟ */
  get busy(): boolean {
    if (this.elements.size) return true;
    if (!this.sources.size) return false;
    return this.remainingMs() > 0;
  }

  /** المدة المتبقية حتى نهاية آخر صوت مجدول (ms) */
  remainingMs(): number {
    if (!this.ctx) return 0;
    return Math.max(0, Math.round((this.until - this.ctx.currentTime) * 1000));
  }

  /** يجدول مقطع PCM16 (base64) — يُعاد false إن تعذّر (بيئة بلا Web Audio). */
  pushPcm16(base64: string, sampleRate = 24000): boolean {
    if (!base64 || this.disposed) return false;
    const ctx = this.context();
    if (!ctx) return false;
    try {
      const bytes = new Uint8Array(base64ToArrayBuffer(base64));
      const count = Math.floor(bytes.length / 2);
      if (!count) return false;
      const buffer = ctx.createBuffer(1, count, sampleRate || 24000);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < count; i += 1) {
        let value = (bytes[i * 2 + 1] << 8) | bytes[i * 2];
        if (value >= 0x8000) value -= 0x10000;
        data[i] = value / 32768;
      }
      this.schedule(ctx, buffer);
      return true;
    } catch {
      return false;
    }
  }

  /** يجدول صوتاً مُرمّزاً (wav/mpeg...) عبر decodeAudioData، أو عنصر Audio كخطة أخيرة. */
  async pushEncoded(base64: string, format?: string | null): Promise<boolean> {
    if (!base64 || this.disposed) return false;
    const ctx = this.context();
    if (ctx) {
      try {
        const buffer = await ctx.decodeAudioData(base64ToArrayBuffer(base64));
        if (this.disposed) return false;
        this.schedule(ctx, buffer);
        return true;
      } catch {
        /* فك الترميز غير مدعوم → عنصر Audio */
      }
    }
    return this.playElement(base64, format);
  }

  /** يوقف كل تشغيل معلّق فوراً (مقاطعة/كتم/إنهاء) */
  stopAll(): void {
    for (const src of this.sources) {
      try { src.onended = null; src.stop(); } catch { /* ok */ }
    }
    this.sources.clear();
    for (const el of this.elements) {
      try { el.pause(); el.src = ''; } catch { /* ok */ }
    }
    this.elements.clear();
    this.until = 0;
  }

  dispose(): void {
    this.disposed = true;
    this.stopAll();
    if (this.ownsCtx && this.ctx) {
      try { void this.ctx.close(); } catch { /* ok */ }
    }
    this.ctx = null;
  }

  /* ------------------------------- داخلي ------------------------------- */

  private context(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const provided = this.opts.context?.();
    if (provided) {
      this.ctx = provided;
      this.resume();
      return provided;
    }
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return null;
    try {
      this.ctx = new Ctx();
      this.ownsCtx = true;
    } catch {
      return null;
    }
    this.resume();
    return this.ctx;
  }

  private resume(): void {
    if (this.ctx && this.ctx.state === 'suspended') void this.ctx.resume().catch(() => {});
  }

  private schedule(ctx: AudioContext, buffer: AudioBuffer): void {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    const startAt = Math.max(ctx.currentTime + 0.03, this.until);
    const dur = buffer.duration;
    // تدرّج قصير في الطرفين: يمنع النقرات وقطع الصوت بين المقاطع
    const fade = Math.min(FADE_MAX_S, dur / 8);
    try {
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.exponentialRampToValueAtTime(1, startAt + fade);
      gain.gain.setValueAtTime(1, Math.max(startAt + fade, startAt + dur - fade));
      gain.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);
    } catch { /* بيئة قديمة */ }
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start(startAt);
    this.until = startAt + dur;
    this.sources.add(src);
    src.onended = () => { this.sources.delete(src); };
  }

  private playElement(base64: string, format?: string | null): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        const audio = new Audio(`data:audio/${format || 'wav'};base64,${base64}`);
        this.elements.add(audio);
        const finish = () => { this.elements.delete(audio); resolve(true); };
        audio.onended = finish;
        audio.onerror = () => { this.elements.delete(audio); resolve(false); };
        audio.play().catch(() => { this.elements.delete(audio); resolve(false); });
        this.until = this.until + (Number.isFinite(audio.duration) ? audio.duration : 0);
      } catch {
        resolve(false);
      }
    });
  }
}
