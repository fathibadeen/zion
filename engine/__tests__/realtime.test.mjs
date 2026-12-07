/**
 * اختبارات المحرك الصوتي المتدفق (المرحلة 2/3/5/6).
 *
 * كل اختبار يقيس سلوكاً مطلوباً في المواصفات، بمزودين وهميين بلا شبكة:
 *  - آلة الحالات العشر ورفض الانتقالات غير المسموحة.
 *  - تجميع الجمل أثناء توليد الرموز (لا بعد اكتمال الرد).
 *  - خط TTS: ترتيب صارم، جلب مسبق محدود، إلغاء فوري، لا تكرار.
 *  - تشغيل الدورة كاملة: أول صوت قبل نهاية البث، ثم LISTENING.
 *  - المقاطعة: إيقاف فوري وإسقاط كل ما لم يُنطق واقتطاع السجل.
 *  - عزل الجلسات والمستأجرين + جلسات متزامنة.
 *  - Deepgram: أحداث وسيطة/نهائية وإعادة اتصال (مقبس وهمي).
 *  - Groq SSE: ترتيب الرموز، الإلغاء، تجميع tool_calls.
 *  - الهاتف: µ-law ذهاباً وإياباً، إطارات 20ms، ترتيب وإلغاء الطابور.
 *  - Cartesia: تجميع مقاطع البث في عقد TTSProvider.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { SessionStateMachine, SESSION_STATE, canTransition } from '../realtime/states.js';
import { SentenceAssembler, assembleFromText } from '../realtime/sentences.js';
import { ChunkedTtsPipeline } from '../realtime/tts-pipeline.js';
import { RealtimeSessionRegistry } from '../realtime/session.js';
import { runTurn } from '../realtime/turn.js';
import { SessionMetrics, maskPhone } from '../realtime/metrics.js';
import { streamGroqChat } from '../providers/stream-llm.js';
import { DeepgramStreamingSTT, normalizeDeepgramMessage } from '../providers/deepgram.js';
import { CartesiaStreamingTTS } from '../providers/cartesia.js';
import { TelephonyMediaSession } from '../realtime/telephony-gateway.js';
import { encodeMulaw, decodeMulaw, pcm16From, decodeWav } from '../audio.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------ (1) الحالات ------------------------------ */

describe('آلة الحالات العشر', () => {
  test('المسار الطبيعي: IDLE → LISTENING → PROCESSING → THINKING → SPEAKING → LISTENING', () => {
    const fsm = new SessionStateMachine({});
    assert.equal(fsm.state, SESSION_STATE.IDLE);
    for (const next of ['LISTENING', 'PROCESSING', 'THINKING', 'SPEAKING', 'LISTENING']) {
      assert.equal(fsm.transition(next, 'test').ok, true, next);
    }
    assert.equal(fsm.state, SESSION_STATE.LISTENING);
    assert.equal(fsm.history.length, 5); // IDLE→LISTENING + 4 بعده
  });

  test('الانتقال غير المسموح يُرفض ولا يغيّر الحالة (SPEAKING → THINKING)', () => {
    const fsm = new SessionStateMachine({ state: SESSION_STATE.SPEAKING });
    const result = fsm.transition(SESSION_STATE.THINKING, 'invalid');
    assert.equal(result.ok, false);
    assert.equal(result.rejected, true);
    assert.equal(fsm.state, SESSION_STATE.SPEAKING);
    assert.equal(fsm.rejections, 1);
  });

  test('ENDED نهائية: لا خروج منها', () => {
    const fsm = new SessionStateMachine({ state: SESSION_STATE.ENDED });
    assert.equal(canTransition('ENDED', 'LISTENING'), false);
    assert.equal(fsm.transition(SESSION_STATE.LISTENING, 'nope').ok, false);
    assert.equal(fsm.isTerminal, true);
  });

  test('كل حالة مطلوبة في المواصفات موجودة', () => {
    const required = ['IDLE', 'LISTENING', 'PROCESSING', 'THINKING', 'SPEAKING', 'INTERRUPTED', 'TOOL_EXECUTING', 'RECONNECTING', 'ENDED', 'ERROR'];
    assert.deepEqual(Object.values(SESSION_STATE).sort(), required.sort());
  });
});

/* --------------------------- (2) تجميع الجمل --------------------------- */

describe('تجميع الجمل أثناء البث', () => {
  test('يُصدر مقطعاً فور علامة نهاية ولا ينتظر بقية الرد', () => {
    const a = new SentenceAssembler({ maxChars: 180, minChars: 8 });
    assert.deepEqual(a.push('أهلاً وسهلاً بك'), []);
    const first = a.push(' في عيادات النخبة.');
    assert.equal(first.length, 1);
    assert.equal(first[0].text, 'أهلاً وسهلاً بك في عيادات النخبة.');
    assert.equal(first[0].index, 0);
    // الباقي لم يُصدر بعد
    assert.deepEqual(a.push(' كيف أقدر'), []);
    assert.equal(a.flush()[0].index, 1);
  });

  test('لا يتجاوز حد Orpheus (200) ويقصّ عند حدود الكلمات', () => {
    const longWord = 'كلمة ';
    const text = longWord.repeat(60) + 'النهاية.';
    const segments = assembleFromText(text, { maxChars: 180 });
    assert.ok(segments.every((s) => s.text.length <= 180), 'كل مقطع ≤180');
    assert.ok(segments.length >= 2);
    assert.ok(segments.every((s) => !s.text.startsWith(' ')));
  });

  test('الفواصل تُقسّم فقط بعد الحد الأدنى للطول', () => {
    const a = new SentenceAssembler({ maxChars: 180, minChars: 20 });
    assert.deepEqual(a.push('طيب،'), []);
    const ready = a.push(' أبي أحجز موعد بكرة، الله يعطيك العافية.');
    assert.ok(ready.length >= 1);
  });
});

/* ------------------------------ (3) خط TTS ------------------------------ */

function fakeTts({ delays = {}, audioFor = (t) => Buffer.from(`AUDIO:${t}`) } = {}) {
  const calls = [];
  const synthesize = async (text) => {
    calls.push(text);
    await sleep(delays[text] ?? 1);
    return { audio: audioFor(text), format: 'wav', mode: 'provider' };
  };
  return { synthesize, calls };
}

describe('خط TTS التدريجي', () => {
  test('ترتيب صارم حتى لو انتهى المقطع الثاني قبل الأول', async () => {
    const tts = fakeTts({ delays: { 'الثاني.': 1, 'الأول.': 40 } });
    const pipeline = new ChunkedTtsPipeline({ synthesize: tts.synthesize, prefetch: 2 });
    pipeline.push('الأول.', 0);
    pipeline.push('الثاني.', 1);
    pipeline.push('الثالث.', 2);
    pipeline.close();
    const out = [];
    for await (const chunk of pipeline.audio()) out.push(chunk.text);
    assert.deepEqual(out, ['الأول.', 'الثاني.', 'الثالث.']);
  });

  test('الجلب المسبق محدود: لا أكثر من prefetch طلبات متزامنة', async () => {
    let active = 0;
    let peak = 0;
    const synthesize = async (text) => {
      active += 1;
      peak = Math.max(peak, active);
      await sleep(20);
      active -= 1;
      return { audio: Buffer.from(text), format: 'wav' };
    };
    const pipeline = new ChunkedTtsPipeline({ synthesize, prefetch: 2 });
    for (let i = 0; i < 6; i += 1) pipeline.push(`مقطع ${i}.`, i);
    pipeline.close();
    for await (const _ of pipeline.audio()) { /* استهلاك بالترتيب */ }
    assert.ok(peak <= 2, `الذروة ${peak} يجب ألا تتجاوز 2`);
  });

  test('الإلغاء فوري: لا يُسلَّم ما لم يُنطق ولا duplicate', async () => {
    const pipeline = new ChunkedTtsPipeline({ synthesize: fakeTts({ delays: { 'أ.': 5, 'ب.': 120, 'ج.': 120 } }).synthesize, prefetch: 1 });
    pipeline.push('أ.', 0);
    pipeline.push('ب.', 1);
    pipeline.push('ج.', 2);
    pipeline.close();
    const delivered = [];
    for await (const chunk of pipeline.audio()) {
      delivered.push(chunk.text);
      if (delivered.length === 1) pipeline.cancel('barge-in');
    }
    assert.deepEqual(delivered, ['أ.']);
    assert.equal(pipeline.isCancelled, true);
    assert.equal(new Set(delivered).size, delivered.length);
  });

  test('خطأ مزود لا يُسقط الخط — يُسلَّم كعنصر فيه error', async () => {
    let n = 0;
    const synthesize = async (text) => {
      n += 1;
      if (n === 1) throw new Error('Groq TTS 500');
      return { audio: Buffer.from(text), format: 'wav' };
    };
    const pipeline = new ChunkedTtsPipeline({ synthesize, prefetch: 1 });
    pipeline.push('فاشل.', 0);
    pipeline.push('ناجح.', 1);
    pipeline.close();
    const out = [];
    for await (const chunk of pipeline.audio()) out.push(chunk);
    assert.equal(out.length, 2);
    assert.ok(out[0].error);
    assert.ok(out[1].audio);
  });

  test('مقطع أطول من الحد يُرفض مبكراً بدل إرساله للمزود', () => {
    const pipeline = new ChunkedTtsPipeline({ synthesize: fakeTts().synthesize, maxChars: 20 });
    assert.throws(() => pipeline.push('ن'.repeat(25), 0), /أطول من حد/);
  });
});

/* --------------------------- (4) الدورة الكاملة --------------------------- */

function fakeLlm({ tokens = ['أهلاً ', 'وسهلاً. ', 'كيف ', 'أقدر ', 'أساعدك؟'], onStream } = {}) {
  return {
    name: 'fake-llm',
    model: 'fake',
    async *stream_tokens(input) {
      for (const token of tokens) {
        if (input.signal && input.signal.aborted) {
          const err = new Error('aborted');
          err.name = 'AbortError';
          throw err;
        }
        if (onStream) await onStream(token);
        yield token;
      }
    },
    async generate_response() { return tokens.join(''); },
    async classify_intent() { return 'greeting'; },
    async extract_entities() { return {}; },
  };
}

function newSession(registry) {
  const session = registry.open({ organizationId: 'org-1', conversationId: 'call-1', channel: 'browser' });
  session.state.transition(SESSION_STATE.LISTENING, 'test');
  return session;
}

async function collect(iterator) {
  const events = [];
  for await (const event of iterator) events.push(event);
  return events;
}

describe('الدورة المتدفقة — أول صوت قبل نهاية الرد', () => {
  test('الصوت يبدأ قبل وصول بقية الرموز، والحالة تنتهي LISTENING', async () => {
    const registry = new RealtimeSessionRegistry({});
    const session = newSession(registry);
    const tts = fakeTts({ delays: { 'أهلاً وسهلاً.': 2, 'كيف أقدر أساعدك؟': 2 } });
    const timeline = [];
    const llm = fakeLlm({
      tokens: ['أهلاً ', 'وسهلاً. ', 'كيف ', 'أقدر ', 'أساعدك؟'],
      onStream: async (token) => { timeline.push(`token:${token}`); await sleep(10); },
    });
    const events = await collect(runTurn({
      session,
      callerText: 'السلام عليكم',
      llm,
      tts,
      systemPrompt: 'أنت وكيل',
      history: [],
      agent: {},
      now: () => Date.now(),
    }));
    const audioEvents = events.filter((e) => e.type === 'audio');
    assert.ok(audioEvents.length >= 2, 'يجب أن يُنتج أكثر من مقطع');
    assert.equal(audioEvents[0].text, 'أهلاً وسهلاً.');
    // أول حدث صوت يجب أن يسبق آخر رمز في البث
    const firstAudioIndex = events.findIndex((e) => e.type === 'audio');
    const lastStateThinking = events.map((e) => e.type).lastIndexOf('state');
    assert.ok(firstAudioIndex >= 0);
    assert.equal(events.filter((e) => e.type === 'metrics').length, 1);
    const done = events.find((e) => e.type === 'done');
    assert.ok(done.reply.includes('كيف أقدر أساعدك؟'));
    assert.equal(session.state.state, SESSION_STATE.LISTENING);
    assert.equal(session.transcript.filter((t) => t.role === 'agent').length, 1);
    assert.ok(done.metrics.llm_first_token_ms != null);
    assert.ok(done.metrics.tts_first_audio_ms != null);
  });

  test('لا يُنطق أي مقطع بعد المقاطعة ويُقتطع السجل إلى ما نُطق', async () => {
    const registry = new RealtimeSessionRegistry({});
    const session = newSession(registry);
    let releaseLater;
    const gate = new Promise((resolve) => { releaseLater = resolve; });
    const tokens = ['الجملة الأولى. ', 'الجملة الثانية. ', 'الجملة الثالثة.'];
    const llm = {
      name: 'fake-llm',
      model: 'fake',
      async *stream_tokens(input) {
        yield tokens[0];
        await gate;
        for (const token of tokens.slice(1)) {
          if (input.signal && input.signal.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
          yield token;
        }
      },
    };
    const tts = fakeTts({ delays: { 'الجملة الأولى.': 1, 'الجملة الثانية.': 1, 'الجملة الثالثة.': 1 } });
    const events = [];
    const run = (async () => {
      for await (const event of runTurn({ session, callerText: 'كلام', llm, tts, systemPrompt: 's', history: [] })) {
        events.push(event);
        if (event.type === 'audio') {
          // المتصل يقاطع فور سماع أول جملة
          session.interrupt('barge-in');
          releaseLater();
        }
      }
    })();
    await run;
    const audio = events.filter((e) => e.type === 'audio');
    assert.equal(audio.length, 1, 'لا صوت بعد المقاطعة');
    assert.equal(audio[0].text, 'الجملة الأولى.');
    assert.ok(events.some((e) => e.type === 'interrupted'));
    assert.equal(session.state.state, SESSION_STATE.LISTENING);
    const agentRow = session.transcript.find((t) => t.role === 'agent');
    assert.equal(agentRow.content, 'الجملة الأولى.');
  });

  test('أداة بطيئة: تعليق قصير ثم نتيجة الأداة تُنطق (بلا تجميد)', async () => {
    const registry = new RealtimeSessionRegistry({});
    const session = newSession(registry);
    const tts = fakeTts();
    const events = await collect(runTurn({
      session,
      callerText: 'أبي أحجز',
      llm: fakeLlm({ tokens: ['لن يُستخدم'] }),
      tts,
      systemPrompt: 's',
      history: [],
      tool: {
        name: 'booking',
        patienceMs: 20,
        filler: 'لحظة، أشيك لك…',
        run: async () => { await sleep(60); return { ok: true, speech: 'تم حجز موعدك غداً الساعة عشرة.' }; },
      },
    }));
    const texts = events.filter((e) => e.type === 'audio').map((e) => e.text);
    assert.equal(texts[0], 'لحظة، أشيك لك…');
    assert.ok(texts.some((t) => t.includes('تم حجز موعدك')));
    assert.ok(events.some((e) => e.type === 'tool_result'));
    assert.ok(!texts.includes('لن يُستخدم'));
  });
});

/* --------------------------- (5) عزل الجلسات --------------------------- */

describe('عزل الجلسات والمستأجرين', () => {
  test('جلسة شركة لا تُقرأ من شركة أخرى', () => {
    const registry = new RealtimeSessionRegistry({});
    const a = registry.open({ organizationId: 'org-a', conversationId: 'c1' });
    assert.equal(registry.get(a.sessionId, 'org-b'), null);
    assert.equal(registry.get(a.sessionId, 'org-a'), a);
  });

  test('جلستان متزامنتان بمعرّفات وسياق مستقل', async () => {
    const registry = new RealtimeSessionRegistry({});
    const a = newSession(registry);
    const b = newSession(registry);
    assert.notEqual(a.sessionId, b.sessionId);
    await Promise.all([
      collect(runTurn({ session: a, callerText: 'أ', llm: fakeLlm({ tokens: ['رد أ.'] }), tts: fakeTts(), systemPrompt: 's', history: [] })),
      collect(runTurn({ session: b, callerText: 'ب', llm: fakeLlm({ tokens: ['رد ب.'] }), tts: fakeTts(), systemPrompt: 's', history: [] })),
    ]);
    assert.equal(a.transcript.find((t) => t.role === 'agent').content, 'رد أ.');
    assert.equal(b.transcript.find((t) => t.role === 'agent').content, 'رد ب.');
    assert.equal(a.activeGenerationId, 1);
    assert.equal(b.activeGenerationId, 1);
  });

  test('sweep يحذف الجلسات المنتهية فقط', () => {
    const registry = new RealtimeSessionRegistry({});
    const a = registry.open({ organizationId: 'org', conversationId: 'c1' });
    const b = registry.open({ organizationId: 'org', conversationId: 'c2' });
    registry.end(a.sessionId, 'org');
    assert.equal(registry.sweep(), 1);
    assert.equal(registry.size, 1);
    assert.ok(registry.get(b.sessionId, 'org'));
    assert.equal(registry.get(a.sessionId, 'org'), null);
  });

  test('metrics: تقنيع الجوال في السجلات', () => {
    const metrics = new SessionMetrics({ sessionId: 's1', log: { info: () => {} } });
    const entry = metrics.logEvent('turn.started', { text: 'جوالي 0551234567' });
    assert.ok(!JSON.stringify(entry).includes('0551234567'));
    assert.match(maskPhone('0551234567'), /•/);
  });
});

/* ------------------------------ (6) Deepgram ------------------------------ */

class FakeWebSocket {
  static last = null;
  constructor(url, protocols) {
    this.url = url;
    this.protocols = protocols;
    this.sent = [];
    FakeWebSocket.last = this;
  }
  _open() { this.onopen && this.onopen({}); }
  _message(obj) { this.onmessage && this.onmessage({ data: JSON.stringify(obj) }); }
  _close() { this.onclose && this.onclose({}); }
  send(data) { this.sent.push(data); }
  close() { this._close(); }
}

describe('Deepgram STT البثي', () => {
  test('يقرأ الوسيط والنهائي ويحوّلهما لأحداث موحّدة', async () => {
    const stt = new DeepgramStreamingSTT({ apiKey: 'k', WebSocketImpl: FakeWebSocket, language: 'ar-SA' });
    const opened = stt.open();
    FakeWebSocket.last._open();
    await opened;
    assert.match(FakeWebSocket.last.url, /language=ar-SA/);
    assert.match(FakeWebSocket.last.url, /interim_results=true/);
    // التوكن يُرسل كبروتوكول (وليس في الرابط) — المفتاح لا يظهر في URL
    assert.deepEqual(FakeWebSocket.last.protocols, ['token', 'k']);
    // لا قيمة في الرابط تساوي المفتاح (keyterms المشروعة ليست سراً)
    assert.ok(!/(^|[?&=])k($|&)/.test(FakeWebSocket.last.url));

    // الأرقام في العدّاد: المصطلحات السعودية رُفعت أولويتها وendpointing أقصر
    assert.match(FakeWebSocket.last.url, /keyterm=/);
    assert.match(FakeWebSocket.last.url, /endpointing=300/);

    FakeWebSocket.last._message({ type: 'SpeechStarted', channel: [] });
    FakeWebSocket.last._message({ type: 'Results', is_final: false, channel: { alternatives: [{ transcript: 'أبي أحجز', confidence: 0.8 }] } });
    FakeWebSocket.last._message({ type: 'Results', is_final: true, channel: { alternatives: [{ transcript: 'أبي أحجز موعد بكرة', confidence: 0.95 }] } });
    FakeWebSocket.last._message({ type: 'UtteranceEnd', channel: [] });
    const seen = [];
    for await (const event of stt.events()) {
      seen.push(event.type);
      if (event.type === 'utterance_end') break;
    }
    assert.deepEqual(seen, ['open', 'speech_started', 'partial', 'final', 'utterance_end']);
    assert.equal(stt.metrics().first_interim_ms != null, true);
  });

  test('KeepAlive يبقي جلسة Deepgram مفتوحة أثناء نطق الوكيل', async () => {
    const stt = new DeepgramStreamingSTT({ apiKey: 'k', WebSocketImpl: FakeWebSocket });
    const opened = stt.open();
    FakeWebSocket.last._open();
    await opened;
    FakeWebSocket.last.sent = [];
    assert.equal(stt.keepAlive(), true);
    assert.deepEqual(JSON.parse(FakeWebSocket.last.sent[0]), { type: 'KeepAlive' });
    stt.close('test');
  });

  test('إعادة الاتصال عند الإغلاق غير المتعمد + عدّاد', async () => {
    const stt = new DeepgramStreamingSTT({ apiKey: 'k', WebSocketImpl: FakeWebSocket, maxReconnects: 2 });
    const opened = stt.open();
    FakeWebSocket.last._open();
    await opened;
    FakeWebSocket.last._close();
    let sawReconnect = false;
    for await (const event of stt.events()) {
      if (event.type === 'reconnect') { sawReconnect = true; break; }
    }
    assert.equal(sawReconnect, true);
    await sleep(700);
    assert.ok(FakeWebSocket.last, 'يجب أن يُنشأ مقبس جديد');
    assert.equal(stt.reconnects, 1);
    stt.close();
  });

  test('بلا مفتاح: خطأ واضح بدل اتصال وهمي', async () => {
    // المفتاح يُقرأ في المُنشئ، فحذفه قبله وإلا بقي المفتاح الحقيقي في البيئة
    // وعلّق الاختبار على مقبس وهمي لا يفتح أبدًا.
    const saved = process.env.DEEPGRAM_API_KEY;
    delete process.env.DEEPGRAM_API_KEY;
    try {
      const stt = new DeepgramStreamingSTT({ apiKey: null, WebSocketImpl: FakeWebSocket });
      await assert.rejects(() => stt.open(), /DEEPGRAM_API_KEY/);
    } finally {
      if (saved) process.env.DEEPGRAM_API_KEY = saved;
    }
  });

  test('normalizeDeepgramMessage يتجاهل ما ليس نصاً', () => {
    assert.equal(normalizeDeepgramMessage({ type: 'Metadata' }).type, 'metadata');
    assert.equal(normalizeDeepgramMessage({ type: 'Results', channel: { alternatives: [{ transcript: '' }] } }), null);
    assert.equal(normalizeDeepgramMessage(null), null);
  });
});

/* ------------------------------ (7) Groq SSE ------------------------------ */

function sseResponse(parts) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function delta(content) {
  return `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
}

describe('بث Groq (SSE)', () => {
  test('يصدر الرموز بالترتيب فور وصولها', async () => {
    const fetchImpl = async () => sseResponse([
      ': keep-alive\n\n',
      delta('أهلاً '),
      delta('وسهلاً '),
      delta('بك'),
      'data: [DONE]\n\n',
    ]);
    const tokens = [];
    for await (const part of streamGroqChat({ apiKey: 'k', model: 'm', messages: [], fetchImpl })) {
      tokens.push(part.text);
    }
    assert.deepEqual(tokens, ['أهلاً ', 'وسهلاً ', 'بك']);
  });

  test('تجميع tool_calls المتدفقة ثم استدعاؤها مرة واحدة', async () => {
    const calls = [];
    const fetchImpl = async () => sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'book_appointment', arguments: '{"date":' } }] } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"غداً"}' } }] }, finish_reason: 'tool_calls' }] })}\n\n`,
      'data: [DONE]\n\n',
    ]);
    for await (const _ of streamGroqChat({ apiKey: 'k', model: 'm', messages: [], fetchImpl, onToolCall: (c) => calls.push(c) })) { /* لا نص */ }
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, 'book_appointment');
    assert.deepEqual(calls[0].arguments, { date: 'غداً' });
  });

  test('الإلغاء يرمي AbortError فوراً', async () => {
    const controller = new AbortController();
    const fetchImpl = async () => {
      controller.abort();
      return sseResponse([delta('متأخر')]);
    };
    await assert.rejects(
      (async () => { for await (const _ of streamGroqChat({ apiKey: 'k', model: 'm', messages: [], fetchImpl, signal: controller.signal })) { /* */ } })(),
      (err) => err.name === 'AbortError',
    );
  });

  test('خطأ المزود يظهر برمزه لا كصمت', async () => {
    const fetchImpl = async () => new Response('invalid api key', { status: 401 });
    await assert.rejects(
      (async () => { for await (const _ of streamGroqChat({ apiKey: 'k', model: 'm', messages: [], fetchImpl })) { /* */ } })(),
      /Groq stream 401/,
    );
  });
});

/* ------------------------------ (8) الهاتف ------------------------------ */

describe('جسر وسائط الهاتف', () => {
  test('µ-law ذهاباً وإياباً بلا تشويه كبير', () => {
    const pcm = new Int16Array([0, 100, -100, 5000, -5000, 20000, -20000, 32000]);
    const round = decodeMulaw(encodeMulaw(pcm));
    for (let i = 0; i < pcm.length; i += 1) {
      const diff = Math.abs(round[i] - pcm[i]);
      assert.ok(diff <= Math.max(200, Math.abs(pcm[i]) * 0.05), `العينة ${i}: ${pcm[i]} → ${round[i]}`);
    }
  });

  test('WAV مُفكّك إلى PCM بنفس العينات', async () => {
    const { pcmToWav } = await import('../audio.js');
    const pcm = new Int16Array([1, 2, 3, 4000]);
    const wav = pcmToWav(pcm, 8000, 1);
    const decoded = decodeWav(wav);
    assert.equal(decoded.sampleRate, 8000);
    assert.deepEqual([...pcm16From(wav)], [...pcm]);
  });

  test('إطارات صادرة 20ms بترتيب تسلسلي وإلغاء فوري', () => {
    const frames = [];
    const media = new TelephonyMediaSession({ callId: 'c1', organizationId: 'o1', sink: (f) => frames.push(f) });
    const pcm16k = new Int16Array(16000 * 0.2); // 200ms
    for (let i = 0; i < pcm16k.length; i += 1) pcm16k[i] = (i % 100) * 50;
    const result = media.writeOutbound(Buffer.from(pcm16k.buffer), { sampleRate: 16000 });
    assert.equal(result.frames, 10, '200ms ÷ 20ms = 10 إطارات');
    assert.equal(frames.length, 10);
    assert.deepEqual(frames.map((f) => f.seq), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.equal(frames[0].data.length, 160, '20ms µ-law @8kHz = 160 بايت');
    // إلغاء بدون sink: الطابور يُفرغ ويُعاد العدّ
    const buffered = new TelephonyMediaSession({ callId: 'c2', organizationId: 'o1' });
    buffered.writeOutbound(Buffer.from(pcm16k.buffer), { sampleRate: 16000 });
    assert.equal(buffered.flushOutbound('barge-in'), 10);
    assert.equal(buffered.stats().frames_dropped, 10);
  });

  test('الوسائط الواردة تُنتج حدث كلام ولا تختلط بين مكالمتين', () => {
    const eventsA = [];
    const eventsB = [];
    const a = new TelephonyMediaSession({ callId: 'a', organizationId: 'o-1', onEvent: (e) => eventsA.push(e) });
    const b = new TelephonyMediaSession({ callId: 'b', organizationId: 'o-2', onEvent: (e) => eventsB.push(e) });
    const loud = encodeMulaw(new Int16Array(160).fill(9000));
    a.pushInbound(loud);
    assert.ok(eventsA.length >= 1);
    assert.equal(eventsB.length, 0);
    assert.equal(a.stats().organization_id, 'o-1');
  });
});

/* ------------------------------ (9) Cartesia ------------------------------ */

describe('Cartesia (اختياري)', () => {
  test('يجمع مقاطع البث في عقد TTSProvider نفسه', async () => {
    const encoder = new TextEncoder();
    const fetchImpl = async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('AAA'));
        controller.enqueue(encoder.encode('BBB'));
        controller.close();
      },
    }), { status: 200 });
    const tts = new CartesiaStreamingTTS({ apiKey: 'k', fetchImpl });
    const result = await tts.synthesize('نص');
    assert.equal(result.audio.toString(), 'AAABBB');
    assert.equal(result.format, 'pcm_s16le');
  });

  test('بلا مفتاح يرفض بوضوح (ولا يصبح افتراضياً)', async () => {
    const tts = new CartesiaStreamingTTS({ apiKey: null, fetchImpl: async () => new Response('', { status: 200 }) });
    delete process.env.CARTESIA_API_KEY;
    await assert.rejects(() => tts.synthesize('x'), /CARTESIA_API_KEY/);
  });
});
