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

/**
 * مفردات سعودية تُرفَع أولويتها داخل Deepgram (Keyterm Prompting).
 *
 * لماذا: نموذج عام يفهم «موعد» و«عيادة» لكنه يخطئ في الأسماء المحلية
 * والمصطلحات التجارية (تأمين، بوليصة، فرع، الرياض…) فيقلبها كلمات قريبة
 * صوتياً. رفع أولوية ~20 مصطلحاً يقلّل هذا الخطأ بلا تغيير النموذج ولا اللهجة.
 * يمكن استبدالها كلياً عبر `DEEPGRAM_KEYTERMS` (مفصولة بفواصل)، وتعطيلها بقيمة `-`.
 */
export const SAUDI_KEYTERMS = [
  'الرياض', 'جدة', 'الدمام', 'مكة', 'المدينة', 'الخبر', 'أبها', 'بريدة',
  'موعد', 'حجز', 'تأمين', 'بوليصة', 'عيادة', 'طبيب', 'استشارة', 'فاتورة',
  'فرع', 'دوام', 'تحويل', 'العميل',
  // كلمات رقم الجوال والحجز: أكثر ما يخطئ فيه النموذج في اللهجة السعودية
  'رقم الجوال', 'جوال', 'مواعيد', 'أبغى أحجز', 'بكرة', 'العصر', 'المساء', 'اسمي',
];

/** يقرأ قائمة مصطلحات من متغيّر بيئة، أو الافتراضية. `-` تعطّل الميزة. */
export function parseKeyterms(value) {
  if (value == null) return SAUDI_KEYTERMS;
  const raw = String(value).trim();
  if (!raw || raw === '-') return [];
  return raw.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 90);
}

/** معدلات العينات التي يقبلها Deepgram للبث بـ linear16. */
export const DEEPGRAM_SAMPLE_RATES = [8000, 16000, 22050, 24000, 32000, 44100, 48000];

/** يقرّب معدل العينات لأقرب معدل مدعوم (Deepgram يرفض غيره). */
export function normalizeSampleRate(rate) {
  const value = Number(rate) || 48000;
  if (DEEPGRAM_SAMPLE_RATES.includes(value)) return value;
  return DEEPGRAM_SAMPLE_RATES.reduce((best, candidate) =>
    Math.abs(candidate - value) < Math.abs(best - value) ? candidate : best
  , 48000);
}

export function buildDeepgramUrl({
  model = DEEPGRAM_DEFAULT_MODEL,
  language = DEEPGRAM_DEFAULT_LANGUAGE,
  sampleRate = 16000,
  encoding = 'linear16',
  interimResults = true,
  utteranceEndMs = 1000,
  endpointing = 300,
  vadEvents = true,
  keyterms = [],
} = {}) {
  const params = new URLSearchParams({
    model,
    language,
    encoding,
    sample_rate: String(normalizeSampleRate(sampleRate)),
    channels: '1',
    interim_results: String(Boolean(interimResults)),
    smart_format: 'true',
    punctuate: 'true',
    filler_words: 'false',
    vad_events: String(Boolean(vadEvents)),
    // Deepgram يرفض utterance_end_ms ≤ 1000 برفض الاتصال (إغلاق 1006) —
    // كان 1000 هنا فلا يعمل البث الحقيقي رغم نجاح المقبس الوهمي.
    utterance_end_ms: String(Math.max(1001, Number(utteranceEndMs) || 1000)),
    // 300ms بدل 400: نهاية الدور أقرب بحسّاسية Deepgram النموذجية،
    // والذيل المتكرر يعالجه العميل (looksIncomplete) فيمدّ المهلة عند الحاجة.
    endpointing: String(endpointing),
  });
  // Keyterm Prompting مدعوم على Nova-3 فقط؛ إرساله لنموذج آخر يُرفض الاتصال.
  if (/nova-3/i.test(String(model)) && Array.isArray(keyterms)) {
    for (const term of keyterms) {
      const clean = String(term || '').trim();
      if (clean) params.append('keyterm', clean);
    }
  }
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
    endpointing = Number(process.env.DEEPGRAM_ENDPOINTING_MS) || 300,
    keyterms = parseKeyterms(process.env.DEEPGRAM_KEYTERMS),
    WebSocketImpl = globalThis.WebSocket,
    maxReconnects = 3,
    log = console,
  } = {}) {
    this.apiKey = apiKey || process.env.DEEPGRAM_API_KEY || null;
    this.model = model;
    this.language = language;
    this.sampleRate = sampleRate;
    this.encoding = encoding;
    this.endpointing = endpointing;
    this.keyterms = keyterms;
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
    return buildDeepgramUrl({
      model: this.model,
      language: this.language,
      sampleRate: this.sampleRate,
      encoding: this.encoding,
      endpointing: this.endpointing,
      keyterms: this.keyterms,
    });
  }

  /**
   * إبقاء الاتصال حياً بلا صوت (أثناء نطق الوكيل).
   * Deepgram يغلق المقبس بعد ~10 ثوانٍ صمت؛ مقطع طويل للوكيل كان يُسقط
   * الجلسة فيُعاد فتحها في الدور التالي (زمن + احتمال فقدان أول كلمة).
   */
  keepAlive() {
    if (!this.ws || this.closed) return false;
    try {
      this.ws.send(JSON.stringify({ type: 'KeepAlive' }));
      return true;
    } catch {
      return false;
    }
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
      endpointing_ms: this.endpointing,
      keyterms: this.keyterms.length,
      reconnects: this.reconnects,
      errors: this.errors,
    };
  }
}

/*
 * DeepgramBatchSTT — تحويل مقطع واحد عبر REST بلا WAV ولا multipart.
 * يُستخدم احتياطًا أول قبل Groq Whisper حين لا يمكن فتح بث (أو للعملاء
 * القدامى الذين يرسلون مقطعًا بعد نهاية الكلام).
 */
export const DEEPGRAM_REST_URL = 'https://api.deepgram.com/v1/listen';

export class DeepgramBatchSTT {
  constructor({
    apiKey = process.env.DEEPGRAM_API_KEY,
    model = process.env.DEEPGRAM_MODEL || DEEPGRAM_DEFAULT_MODEL,
    language = process.env.DEEPGRAM_LANGUAGE || 'ar',
    baseUrl = DEEPGRAM_REST_URL,
    fetchImpl = globalThis.fetch,
  } = {}) {
    this.apiKey = apiKey;
    this.model_ = model;
    this.language = language;
    this.baseUrl = baseUrl;
    this.fetchImpl = fetchImpl;
  }
  get name() { return 'deepgram'; }
  get model() { return this.model_; }
  get isConfigured() { return Boolean(this.apiKey) && typeof this.fetchImpl === 'function'; }

  async transcribe(pcm, { sampleRate = 48000, language = this.language, timeoutMs = 8000 } = {}) {
    if (!this.apiKey) throw new Error('Deepgram: مفتاح API مفقود');
    const buffer = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm);
    const url = new URL(this.baseUrl);
    url.searchParams.set('model', this.model_);
    url.searchParams.set('language', language);
    url.searchParams.set('encoding', 'linear16');
    url.searchParams.set('sample_rate', String(normalizeSampleRate(sampleRate)));
    url.searchParams.set('channels', '1');
    url.searchParams.set('smart_format', 'true');
    url.searchParams.set('punctuate', 'true');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        method: 'POST',
        headers: { Authorization: `Token ${this.apiKey}`, 'Content-Type': 'application/octet-stream' },
        body: buffer,
        signal: controller.signal,
      });
      if (!res.ok) {
        const detail = String(await res.text()).replace(/\s+/g, ' ').slice(0, 160);
        throw new Error(`Deepgram ${res.status}: ${detail || 'لا توجد تفاصيل'}`);
      }
      const data = await res.json();
      const channel = data && data.results && data.results.channels && data.results.channels[0];
      const alternative = channel && channel.alternatives && channel.alternatives[0];
      return {
        text: String((alternative && alternative.transcript) || '').trim(),
        confidence: Number((alternative && alternative.confidence) || 0),
        provider: 'deepgram',
        model: this.model_,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

/** مزوّد دفعات من متغيّر البيئة، أو null إن لم يوجد مفتاح. */
export function createDeepgramBatch(options = {}) {
  const provider = new DeepgramBatchSTT(options);
  return provider.isConfigured ? provider : null;
}

/** مزوّد بث من متغيّر البيئة، أو null إن لم يوجد مفتاح. */
export function createDeepgramStreaming(options = {}) {
  const provider = new DeepgramStreamingSTT(options);
  return provider.isConfigured ? provider : null;
}

export default {
  DeepgramStreamingSTT,
  DeepgramBatchSTT,
  createDeepgramStreaming,
  createDeepgramBatch,
  normalizeDeepgramMessage,
  buildDeepgramUrl,
  normalizeSampleRate,
};
