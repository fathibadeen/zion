/**
 * AudioPlaybackQueue — طابور تشغيل الجمل مع دعم المقاطعة (Barge-in).
 * كل جيل رد يحمل Response Generation ID؛ عند المقاطعة تُلغى كل الجمل
 * غير المشغّلة عبر Cancellation Token، ويُمنع تشغيل أي رد قديم.
 */
export class CancellationToken {
  constructor(id) { this.id = id; this.cancelled = false; }
  cancel(reason) { this.cancelled = true; this.reason = reason; }
  get isCancelled() { return this.cancelled; }
}

export class AudioPlaybackQueue {
  constructor() {
    this.items = [];
    this.tokens = new Map();
    this.playing = null;
  }

  enqueue(sentences, generationId) {
    const token = new CancellationToken(generationId);
    this.tokens.set(generationId, token);
    for (const [index, sentence] of sentences.entries()) {
      this.items.push({ generationId, index, sentence, played: false, token, queuedAt: Date.now() });
    }
    return token;
  }

  markPlayed(generationId, index) {
    const item = this.items.find((i) => i.generationId === generationId && i.index === index);
    if (item) item.played = true;
  }

  pendingFor(generationId) {
    return this.items.filter((i) => i.generationId === generationId && !i.played);
  }

  get hasPending() {
    return this.items.some((i) => !i.played && !i.token.isCancelled);
  }

  get pendingCount() {
    return this.items.filter((i) => !i.played && !i.token.isCancelled).length;
  }

  /** إلغاء كل الجمل غير المشغّلة — يُستخدم عند المقاطعة أو إنهاء المكالمة. */
  cancelAll(reason = 'cancelled') {
    let cancelled = 0;
    for (const item of this.items) {
      if (!item.played) { item.token.cancel(reason); cancelled += 1; }
    }
    this.playing = null;
    return cancelled;
  }

  snapshot() {
    return this.items.map((i) => ({ generation_id: i.generationId, index: i.index, sentence: i.sentence, played: i.played, cancelled: i.token.isCancelled }));
  }
}

export default { AudioPlaybackQueue, CancellationToken };
