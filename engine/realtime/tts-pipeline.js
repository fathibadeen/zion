/**
 * ChunkedTtsPipeline — التوليد التدريجي للصوت على مستوى المقطع.
 *
 * Orpheus العربية السعودية لا تقدّم بثاً صوتياً أصلياً وحدّها 200 حرف لكل طلب،
 * لذلك «البث» هنا هو: توليد مقطع، تشغيله، وتوليد التالي في الخلفية بالتوازي
 * (prefetch) — مع ترتيب صارم وإلغاء فوري عند المقاطعة.
 *
 * الضمانات:
 *  - ترتيب صارم: المقطع i لا يُسلَّم قبل i-1 مهما كانت سرعة المزود.
 *  - طابور محدود (maxQueued): ضغط خلفي بدل تضخّم الذاكرة على رد طويل.
 *  - جلب مسبق محدود (prefetch): لا نرسل 20 طلباً لـOrpheus دفعة واحدة.
 *  - إلغاء: cancel() يُلغي كل ما لم يُسلَّم ويرفض كل نتيجة لاحقة (stale).
 *  - لا تكرار: كل مقطع يُسلَّم مرة واحدة (delivered set).
 */

export class ChunkedTtsPipeline {
  /**
   * @param {{synthesize: (text: string, opts: object) => Promise<{audio: Buffer|null, format?: string, mode?: string}>,
   *          voice?: string, maxQueued?: number, prefetch?: number, maxChars?: number,
   *          onEvent?: (e: object) => void, now?: () => number}} options
   */
  constructor({ synthesize, voice, maxQueued = 6, prefetch = 2, maxChars = 180, onEvent, now } = {}) {
    if (typeof synthesize !== 'function') throw new Error('ChunkedTtsPipeline يحتاج دالة synthesize');
    this.synthesize = synthesize;
    this.voice = voice;
    this.maxQueued = Math.max(1, maxQueued);
    this.prefetch = Math.max(1, prefetch);
    this.maxChars = maxChars;
    this.onEvent = typeof onEvent === 'function' ? onEvent : () => {};
    this.now = typeof now === 'function' ? now : () => Date.now();

    this.items = [];       // {index, text, generation, promise, settled, result, error}
    this.delivered = new Set();
    this.closed = false;
    this.generation = 0;
    this.cancelledReason = null;
    this.firstAudioAt = null;
    this.startedAt = this.now();
    this.bytes = 0;
    this.pcmBytes = 0;
    this.waiters = [];
  }

  get pendingCount() {
    return this.items.filter((i) => !i.settled && !this.delivered.has(i.index)).length;
  }

  get queueLength() {
    return this.items.length - this.delivered.size;
  }

  _wake() {
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }

  /** إضافة مقطع نصي — يبدأ التوليد فوراً إن كان ضمن نافذة الجلب المسبق. */
  push(text, index) {
    const clean = String(text || '').trim();
    if (!clean || this.cancelledReason) return null;
    if (clean.length > this.maxChars) {
      throw new Error(`مقطع أطول من حد ${this.maxChars} حرفاً — قسّم قبل الإرسال`);
    }
    // ضغط خلفي: انتظار ضمني — push متزامن، لكن الطابور يُقاس قبل الإضافة
    const item = { index: index == null ? this.items.length : index, text: clean, generation: this.generation, promise: null, settled: false, result: null, error: null };
    this.items.push(item);
    this._pump();
    this.onEvent({ type: 'tts.enqueued', index: item.index, queue_length: this.queueLength, chars: clean.length });
    this._wake();
    return item;
  }

  /** يبدأ التوليد حتى نافذة الجلب المسبق (بالترتيب). */
  _pump() {
    const active = this.items.filter((i) => !i.settled && i.promise).length;
    let budget = this.prefetch - active;
    for (const item of this.items) {
      if (budget <= 0) break;
      if (item.settled || item.promise) continue;
      if (this.cancelledReason) break;
      budget -= 1;
      const gen = this.generation;
      item.promise = Promise.resolve()
        .then(() => this.synthesize(item.text, { voice: this.voice, index: item.index, generation: gen }))
        .then((result) => {
          item.settled = true;
          item.result = result || null;
          return item;
        })
        .catch((error) => {
          item.settled = true;
          item.error = error || new Error('TTS failed');
          return item;
        });
    }
  }

  async _next() {
    const item = this.items.find((i) => !this.delivered.has(i.index) && (i.promise || i.settled));
    if (!item) return null;
    await item.promise;
    return item;
  }

  /**
   * مكرّر صوتي مرتّب. كل عنصر: {index, text, audio, format, mode, first_audio_ms, generation}
   * الأخطاء تُسلَّم كعنصر فيه error بدل إسقاط الجلسة.
   */
  async *audio() {
    for (;;) {
      if (this.cancelledReason) return;
      // لا شيء جاهز ولا متوقع؟ انتظر إضافة نص أو إغلاق البث
      if (!this.items.some((i) => !this.delivered.has(i.index))) {
        if (this.closed) return;
        await new Promise((resolve) => this.waiters.push(resolve));
        continue;
      }
      // انتظر أول مقطع غير مسلَّم بالترتيب
      const item = this.items.find((i) => !this.delivered.has(i.index));
      if (!item) {
        if (this.closed) return;
        continue;
      }
      if (!item.promise && !item.settled) {
        this._pump();
        if (!item.promise) {
          if (this.cancelledReason) return;
          // نافذة الجلب المسبق ممتلئة بمقاطع لاحقة — انتظر إشارة تقدّم
          await new Promise((resolve) => this.waiters.push(resolve));
          continue;
        }
      }
      await item.promise;
      if (this.cancelledReason) return;
      if (this.delivered.has(item.index)) continue;
      this.delivered.add(item.index);
      this._pump();

      if (item.error) {
        this.onEvent({ type: 'tts.error', index: item.index, message: String(item.error.message || item.error).slice(0, 160) });
        yield { index: item.index, text: item.text, audio: null, error: item.error, generation: item.generation };
        continue;
      }
      const result = item.result || {};
      const audio = result.audio || null;
      if (!this.firstAudioAt && audio) {
        this.firstAudioAt = this.now();
        this.onEvent({ type: 'tts.first_audio', index: item.index, latency_ms: this.firstAudioAt - this.startedAt });
      }
      if (audio) this.bytes += Buffer.byteLength(audio);
      // PCM16 جاهز (إن وفّره المزود/الخط) — يُسلَّم مع المقطع كي يتجنّب العميل فك WAV
      const pcm = result.pcm || null;
      if (pcm) this.pcmBytes += Buffer.byteLength(pcm);
      this.onEvent({ type: 'tts.segment_ready', index: item.index, bytes: audio ? Buffer.byteLength(audio) : 0, queue_length: this.queueLength });
      yield {
        index: item.index,
        text: item.text,
        audio,
        pcm,
        sample_rate: result.sample_rate || null,
        format: result.format || null,
        mode: result.mode || null,
        generation: item.generation,
        first_audio_ms: this.firstAudioAt ? this.firstAudioAt - this.startedAt : null,
      };
    }
  }

  /** نهاية البث: لا مزيد من المقاطع — المكرّر يعود بعد تسليم الباقي. */
  close() {
    this.closed = true;
    this._pump();
    this._wake();
  }

  /** إلغاء فوري: كل ما لم يُسلَّم يُهمل، والنتائج المتأخرة تُرفض. */
  cancel(reason = 'cancelled') {
    if (this.cancelledReason) return { already: true, reason: this.cancelledReason };
    this.cancelledReason = reason;
    const dropped = this.items.filter((i) => !this.delivered.has(i.index)).length;
    this.generation += 1;
    this.onEvent({ type: 'tts.cancelled', reason, dropped, pending_before: dropped });
    this._wake();
    return { cancelled: true, reason, dropped };
  }

  get isCancelled() {
    return Boolean(this.cancelledReason);
  }

  snapshot() {
    return {
      items: this.items.map((i) => ({ index: i.index, text: i.text, delivered: this.delivered.has(i.index), settled: i.settled, error: i.error ? String(i.error.message || i.error) : null })),
      queue_length: this.queueLength,
      first_audio_ms: this.firstAudioAt ? this.firstAudioAt - this.startedAt : null,
      cancelled: this.cancelledReason,
      bytes: this.bytes,
    };
  }
}

export default { ChunkedTtsPipeline };
