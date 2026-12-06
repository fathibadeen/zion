/**
 * Deepgram Streaming STT — تحويل الكلام إلى نص أثناء الكلام.
 *
 * لماذا: Whisper الحالي يعمل على مقطع مكتمل، أي لا نص جزئي ولا كشف نهاية كلام
 * من المزود، فينتظر المحرك نهاية السؤال بالكامل. Deepgram يبث نتائج وسيطة
 * (interim) ونهائية (final) وأحداث SpeechStarted/UtteranceEnd.
 *
 * الأمان: المفتاح يُقرأ في الخادم فقط. المتصفح لا يرى إلا نصاً أو صوتاً.
 * اللغة: ar-SA إن دعمها النموذج، وإلا ar (قابل للضبط عبر DEEPGRAM_LANGUAGE).
 *
 * قابلية الاختبار: يُحقن `WebSocketImpl` — الاختبارات تستخدم مقبساً وهمياً بلا شبكة.
 */

export const DEEPGRAM_DEFAULT_MODEL = 'nova-3';
export const DEEPGRAM_DEFAULT_LANGUAGE = 'ar-SA';

export function buildDeepgramUrl({ model = DEEPGRAM_DEFAULT_MODEL, language = DEEPGRAM_DEFAULT_LANGUAGE, sampleRate = 16000, encoding = 'linear16', interimResults = true, utteranceEndMs = 1000 } = {}) {
  const params = new URLSearchParams({
    model,
    language,
    encoding,
    sample_rate: String(sampleRate),
    channels: '1',
    interim_results: String(Boolean(interimResults)),
    smart_format: 'true',
    punctuate: 'true',
    vad_events: 'true',
    utterance_end_ms: String(utteranceEndMs),
  });
  return `wss://api.deepgram.com/v1/listen?${params.toString()}`;
}

/**
 * محوّل أحداث Deepgram إلى أحداث المحرك الموحّدة.
 * @returns {{type: 'partial'|'final'|'speech_started'|'utterance_end'|'metadata'|'error', text?: string, confidence?: number, raw?: object}}
 */
export function normalizeDeepgramMessage(message) {
  if (!message || typeof message !== 'object') return null;
  if (message.type === 'SpeechStarted') return { type: 'speech_started', raw: message };
  if (message.type === 'UtteranceEnd') return { type: 'utterance_end', raw: message };
  if (message.type === 'Metadata') return { type: 'metadata', raw: message };
  if (message.type === 'Error' || message.error) return { type: 'error', text: String(message.message || message.error || 'deepgram error'), raw: message };
  if (message.type !== 'Results') return null;
  const alt = message.channel && message.channel.alternatives && message.channel.alternatives[0];
  if (!alt) return null;
  const text = String(alt.transcript || '').trim();
  if (!text) return null;
  return {
    type: message.is_final ? 'final' : 'partial',
    text,
    confidence: typeof alt.confidence === 'number' ? alt.confidence : null,
    speech_final: Boolean(message.speech_final),
    raw: message,
  };
}

export class DeepgramStreamingSTT {
  constructor({
    apiKey,
    model = process.env.DEEPGRAM_MODEL || DEEPGRAM_DEFAULT_MODEL,
    language = process.env.DEEPGRAM_LANGUAGE || DEEPGRAM_DEFAULT_LANGUAGE,
    sampleRate = 16000,
    encoding = 'linear16',
    WebSocketImpl = globalThis.WebSocket,
    maxReconnects = 3,
    log = console,
  } = {}) {
    this.apiKey = apiKey || process.env.DEEPGRAM_API_KEY || null;
    this.model = model;
    this.language = language;
    this.sampleRate = sampleRate;
    this.encoding = encoding;
    this.WebSocketImpl = WebSocketImpl;
    this.maxReconnects = maxReconnects;
    this.log = log;

    this.ws = null;
    this.queue = [];
    this.waiters = [];
    this.closed = false;
    this.reconnects = 0;
    this.errors = 0;
    this.startedAt = null;
    this.firstInterimAt = null;
    this.lastFinalAt = null;
  }

  get name() {
    return 'deepgram';
  }
  get modelName() {
    return this.model;
  }
  get isConfigured() {
    return Boolean(this.apiKey) && typeof this.WebSocketImpl === 'function';
  }

  url() {
    return buildDeepgramUrl({ model: this.model, language: this.language, sampleRate: this.sampleRate, encoding: this.encoding });
  }

  _push(event) {
    if (this.closed && event.type !== 'closed') return;
    this.queue.push(event);
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }

  async open() {
    if (!this.apiKey) throw new Error('DEEPGRAM_API_KEY غير مهيّأ — البث الحي غير متاح (يُستخدم STT الدفعي كاحتياط)');
    if (typeof this.WebSocketImpl !== 'function') throw new Error('WebSocket غير متاح في هذه البيئة');
    this.startedAt = Date.now();
    await this._connect();
    return this;
  }

  _connect() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new this.WebSocketImpl(this.url(), ['token', this.apiKey]);
      this.ws = ws;
      ws.onopen = () => {
        settled = true;
        this._push({ type: 'open', reconnects: this.reconnects });
        resolve(this);
      };
      ws.onmessage = (event) => {
        const data = typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8');
        let json;
        try {
          json = JSON.parse(data);
        } catch {
          return;
        }
        const normalized = normalizeDeepgramMessage(json);
        if (!normalized) return;
        if (normalized.type === 'partial' && !this.firstInterimAt) this.firstInterimAt = Date.now();
        if (normalized.type === 'final') this.lastFinalAt = Date.now();
        if (normalized.type === 'error') this.errors += 1;
        this._push(normalized);
      };
      ws.onerror = () => {
        this.errors += 1;
        this._push({ type: 'error', text: 'خطأ في مقبس Deepgram' });
        if (!settled) {
          settled = true;
          reject(new Error('تعذر الاتصال بـDeepgram'));
        }
      };
      ws.onclose = () => {
        if (this.closed) {
          this._push({ type: 'closed' });
          return;
        }
        if (this.reconnects < this.maxReconnects) {
          this.reconnects += 1;
          this._push({ type: 'reconnect', attempt: this.reconnects });
          setTimeout(() => {
            this._connect().catch(() => this._push({ type: 'error', text: 'فشل إعادة الاتصال بـDeepgram' }));
          }, Math.min(3000, 300 * 2 ** this.reconnects));
        } else {
          this._push({ type: 'error', text: 'انتهت محاولات إعادة الاتصال بـDeepgram' });
        }
      };
    });
  }

  /** إرسال إطار صوت (PCM 16-bit little-endian أو µ-law حسب الإعداد). */
  sendAudio(chunk) {
    if (!this.ws || this.closed) return false;
    try {
      this.ws.send(chunk);
      return true;
    } catch {
      this.errors += 1;
      return false;
    }
  }

  /** إغلاق مهذب (KeepAlive/CloseStream) — لا يترك اتصالاً معلقاً. */
  close(reason = 'client closed') {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.ws) {
        try {
          this.ws.send(JSON.stringify({ type: 'CloseStream' }));
        } catch {
          /* المقبس مغلق */
        }
        this.ws.close();
      }
    } catch {
      /* best effort */
    }
    this._push({ type: 'closed', reason });
  }

  /** مكرّر الأحداث — ينتهي عند الإغلاق بعد تفريغ الطابور. */
  async *events() {
    for (;;) {
      if (this.queue.length) {
        yield this.queue.shift();
        continue;
      }
      if (this.closed) return;
      await new Promise((resolve) => this.waiters.push(resolve));
    }
  }

  metrics() {
    return {
      provider: 'deepgram',
      model: this.model,
      language: this.language,
      first_interim_ms: this.firstInterimAt && this.startedAt ? this.firstInterimAt - this.startedAt : null,
      reconnects: this.reconnects,
      errors: this.errors,
    };
  }
}

export default { DeepgramStreamingSTT, normalizeDeepgramMessage, buildDeepgramUrl };
