/**
 * RateLimiter — منظم طلبات لمزودي الصوت.
 *
 * السبب الحقيقي: Groq يفرض على `canopylabs/orpheus-arabic-saudi` حداً منشوراً
 * في ترويسات الاستجابة: 100 طلب/دقيقة و1200 توكن/دقيقة. الجلب المتوازي (prefetch)
 * بلا منظم يستهلك الحصة في ثوانٍ فيصطدم الرد بـ429 ويسمع المتصل صمتاً.
 *
 * السياسة: حدّ تزامن صغير (افتراضياً 2) + تباعد أدنى بين بدايات الطلبات،
 * والدور المرفوض بـ429 يُعاد بعد `Retry-After` أو `x-ratelimit-reset-tokens`.
 */

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

/** يحوّل قيمة ترويسة Groq مثل "3.1s" أو "1m2s" أو "9h36m" إلى ملّي ثانية. */
export function parseRetryAfterHeader(value, fallbackMs = 800) {
  const text = String(value || '').trim();
  if (!text) return fallbackMs;
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
  let totalMs = 0;
  let matched = false;
  const re = /(\d+(?:\.\d+)?)(ms|h|m|s)/g;
  let match = re.exec(text);
  while (match) {
    matched = true;
    const amount = Number(match[1]);
    const unit = match[2];
    if (unit === 'ms') totalMs += amount;
    else if (unit === 's') totalMs += amount * 1000;
    else if (unit === 'm') totalMs += amount * 60_000;
    else if (unit === 'h') totalMs += amount * 3_600_000;
    match = re.exec(text);
  }
  return matched ? Math.round(totalMs) : fallbackMs;
}

export class RateLimiter {
  /**
   * @param {{maxConcurrent?: number, minIntervalMs?: number}} options
   */
  constructor({ maxConcurrent = 2, minIntervalMs = 0 } = {}) {
    this.maxConcurrent = Math.max(1, Number(maxConcurrent) || 1);
    this.minIntervalMs = Math.max(0, Number(minIntervalMs) || 0);
    this.active = 0;
    this.queue = [];
    this.lastStartAt = 0;
    this.timer = null;
    this.rejected = 0;
  }

  /** ينفّذ دالة داخل الحد — يعيد وعد نتيجتها. */
  async run(fn) {
    await this._acquire();
    try {
      return await fn();
    } finally {
      this._release();
    }
  }

  _acquire() {
    return new Promise((resolve) => {
      this.queue.push(resolve);
      this._drain();
    });
  }

  _drain() {
    if (this.active >= this.maxConcurrent || !this.queue.length) return;
    const wait = this.minIntervalMs - (Date.now() - this.lastStartAt);
    if (wait > 0) {
      if (!this.timer) {
        this.timer = setTimeout(() => {
          this.timer = null;
          this._drain();
        }, wait);
        if (typeof this.timer.unref === 'function') this.timer.unref();
      }
      return;
    }
    this.active += 1;
    this.lastStartAt = Date.now();
    const resolve = this.queue.shift();
    if (resolve) resolve();
    if (this.queue.length) queueMicrotask(() => this._drain());
  }

  _release() {
    this.active = Math.max(0, this.active - 1);
    this._drain();
  }

  snapshot() {
    return { active: this.active, queued: this.queue.length, rejected: this.rejected, max_concurrent: this.maxConcurrent };
  }
}

export default { RateLimiter, sleep, parseRetryAfterHeader };
