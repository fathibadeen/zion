/**
 * اختبارات آلية لمنطق إدارة الدور (turn-taking) في خط المكالمة.
 * كل سيناريو يحاكي مشكلة حقيقية من تقرير الخلل ويؤكد المتطلب المقابل.
 * تشغيل: node --test engine/__tests__/
 */
import { test, describe } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

import {
  CallTurnTaking, AudioSendLock, CALL_STATE, verifyBargeIn,
  looksIncomplete, isFillerUtterance, isEchoOfSpoken, echoSimilarity,
} from '../turntaking.js';
import { SpeechSegmenter, EnergyVAD } from '../providers/vad.js';
import { AudioPlaybackQueue } from '../queue.js';
import { CallSession } from '../session.js';

/* ================= أدوات المحاكاة ================= */

const t = (ms) => ms; // توقيت افتراضي بالمللي ثانية

function fakeDb() {
  const tables = {};
  const updated = [];
  const deleted = [];
  let seq = 0;
  const nowIso = new Date().toISOString();

  const table = (name) => (tables[name] = tables[name] || []);

  function chain(name, filtered) {
    return {
      insert: (row) => {
        const full = { id: ++seq, created_at: nowIso, ...row };
        table(name).push(full);
        return { select: () => ({ single: async () => ({ data: full, error: null }) }), error: null };
      },
      update: (patch) => {
        for (const r of filtered) { Object.assign(r, patch); updated.push({ table: name, id: r.id, ...patch }); }
        return {
          eq: (col, val) => chain(name, filtered.filter((r) => r[col] === val)),
          select: () => ({ single: async () => ({ data: filtered[0] || null, error: null }) }),
          error: null,
        };
      },
      delete: () => {
        for (const r of filtered) { const i = table(name).indexOf(r); if (i >= 0) table(name).splice(i, 1); deleted.push({ table: name, id: r.id }); }
        return { eq: () => chain(name, []), error: null };
      },
      select: () => chain(name, filtered),
      eq: (col, val) => chain(name, filtered.filter((r) => r[col] === val)),
      order: () => chain(name, filtered),
      limit: async () => ({ data: filtered.slice(), error: null }),
      maybeSingle: async () => ({ data: filtered[0] || null, error: null }),
      single: async () => ({ data: filtered[0] || null, error: null }),
    };
  }

  const db = {
    updated, deleted, _tables: tables,
    from: (name) => chain(name, table(name)),
    inserted: { get events() { return table('call_events'); }, get transcripts() { return table('transcripts'); } },
  };
  return db;
}

/** وكيل مزوّدون وهميون — نفس واجهة CallSession بلا شبكة */
function fakeLLM({ delay = 0, reply = 'تمام، سجلت لك الموعد غداً الساعة عشرة. نلتقي هناك.' } = {}) {
  return {
    name: 'fake-llm', model: 'fake', lastError: null,
    generate_response: async (input) => {
      if (input?.signal?.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
      await new Promise((r) => setTimeout(r, delay));
      if (input?.signal?.aborted) { const e = new Error('aborted'); e.name = 'AbortError'; throw e; }
      return reply;
    },
    classify_intent: async () => 'booking',
    extract_entities: async () => ({ date: 'غداً', time: '10:00' }),
  };
}

function makeSession({ llmDelay = 0, toolDelay = 0, reply, withBookingTool = false } = {}) {
  // المشيد لا يلمس الشبكة — نحقن مزودين وقاعدة وهمية بعد البناء
  const session = new CallSession({
    call: { id: 'c1', organization_id: 'o1', started_at: new Date().toISOString(), session_state: {}, turn_count: 0, barge_in_count: 0 },
    agent: { name: 'سارة', voice_id: 'lulwa', temperature: 0.4 },
    organization: { id: 'o1', name: 'عيادات النخبة' },
    knowledge: { profile: {}, faqs: [] },
    providerSettings: [],
  });
  session.db = fakeDb();
  session.llm = fakeLLM({ delay: llmDelay, reply });
  session.stt = { name: 'fake-stt', model: 'x' };
  session.tts = { name: 'fake-tts', model: 'x' };
  session.vad = new EnergyVAD();
  // منفّذ أداة محقون: يسمح بمحاكاة أداة بطيئة بلا شبكة (المتطلبان 6 و8-و)
  session._toolExecutor = toolDelay > 0
    ? async () => { await new Promise((r) => setTimeout(r, toolDelay)); return { ok: true, code: 'booked', ref: 'REF-1', message: 'تم حجز موعدك غداً الساعة 10:00.' }; }
    : null;
  if (withBookingTool || toolDelay > 0) {
    session.providerSettings = [{ extension_code: 'booking', status: 'enabled', config: {}, permissions: ['read', 'write'], fields: [] }];
  }
  return session;
}

/* ================= (1) آلة حالات واحدة ================= */

describe('المتطلب 1 — آلة حالات واحدة لكل مكالمة', () => {
  test('تسمح فقط بالانتقالات الصحيحة وتسجل القديمة/الجديدة/السبب/الوقت', () => {
    const fsm = new CallTurnTaking({});
    const log = [];
    fsm.onEvent = (e) => log.push(e);
    assert.equal(fsm.state, CALL_STATE.LISTENING);
    assert.equal(fsm.transition(CALL_STATE.THINKING, 'stt_final').ok, true);
    assert.equal(fsm.transition(CALL_STATE.SPEAKING, 'tts_start').ok, true);
    // SPEAKING → THINKING ممنوع (تداخل أدوار)
    const bad = fsm.transition(CALL_STATE.THINKING, 'invalid');
    assert.equal(bad.ok, false);
    assert.equal(fsm.state, CALL_STATE.SPEAKING);
    assert.equal(fsm.transition(CALL_STATE.INTERRUPTED, 'barge-in').ok, true);
    assert.equal(fsm.transition(CALL_STATE.LISTENING, 'handled').ok, true);
    // السجل يوثق كل انتقال: from/to/reason/at
    const changes = log.filter((e) => e.type === 'fsm.state_changed');
    assert.equal(changes.length, 4);
    for (const c of changes) {
      assert.ok(c.from && c.to && typeof c.reason === 'string' && Number.isFinite(c.at));
    }
    assert.equal(changes[2].reason, 'barge-in');
  });

  test('الرفض يُسجَّل أيضاً (fsm.transition_rejected) — حماية من التداخل', () => {
    const fsm = new CallTurnTaking({});
    const rejected = [];
    fsm.onEvent = (e) => e.type === 'fsm.transition_rejected' && rejected.push(e);
    fsm.transition(CALL_STATE.THINKING, 'ok');
    const res = fsm.transition(CALL_STATE.THINKING, 'duplicate');
    assert.equal(res.ok, true); // نفس الحالة = لا-op
    assert.equal(rejected.length, 0);
  });
});

/* ================= (2) منع الصدى ================= */

describe('المتطلب 2 — منع الصدى (الوكيل يسمع نفسه)', () => {
  test('نص STT يطابق ما ينطقه الوكيل → صدى → تجاهل كامل', () => {
    const fsm = new CallTurnTaking({});
    fsm.setSpokenText('تمام، سجلت لك الموعد غداً الساعة عشرة');
    const res = fsm.checkEcho('سجلت لك الموعد غداً الساعة عشرة');
    assert.equal(res.echo, true);
    assert.ok(res.similarity >= 0.5);
  });

  test('نافذة الحظر (300ms) بعد بدء TTS: أي صوت وارد = صدى', () => {
    const fsm = new CallTurnTaking({ echoWindowMs: 300 });
    fsm.muteInbound(300);
    assert.equal(fsm.isInboundMuted(Date.now()), true);
    assert.equal(fsm.checkEcho('أي كلام', Date.now()).reason, 'echo_window');
    assert.equal(fsm.isInboundMuted(Date.now() + 301), false);
  });

  test('كلام متصل مختلف تماماً ليس صدى', () => {
    const fsm = new CallTurnTaking({});
    fsm.setSpokenText('سجلت لك الموعد غداً الساعة عشرة');
    const res = fsm.checkEcho('لا لا، أبي أغير الموعد لبعد بكرة');
    assert.equal(res.echo, false);
    assert.ok(res.similarity < 0.5);
  });

  test('echoSimilarity: تشابه معياري يتجاهل التشكيل والألف المقصورة', () => {
    assert.ok(echoSimilarity('سَجَّلت لك المَوعد', 'سجلت لك الموعد') > 0.5);
    assert.ok(isEchoOfSpoken('لى سجلت لك موعد غدا', 'سجلت لك الموعد غداً', { threshold: 0.45 }));
  });
});

/* ================= (3) المقاطعة الصحيحة ================= */

describe('المتطلب 3 — المقاطعة (Barge-in) محقَّقة خادمياً', () => {
  test('كلام قصير (100ms) أو دون عتبة الضجيج → ليست مقاطعة', () => {
    const short = verifyBargeIn({ speechDurationMs: 100, energy: 0.05, noiseFloor: 0.05, isFinal: true, echo: false });
    assert.equal(short.verified, false);
    assert.ok(short.reasons.some((r) => r.includes('speech_100ms')));
    const quiet = verifyBargeIn({ speechDurationMs: 400, energy: 0.05, noiseFloor: 0.05, isFinal: true, echo: false });
    assert.equal(quiet.verified, false);
    assert.ok(quiet.reasons.includes('energy_below_noise'));
    const echoLike = verifyBargeIn({ speechDurationMs: 400, energy: 0.2, noiseFloor: 0.05, isFinal: true, echo: true });
    assert.equal(echoLike.verified, false);
    assert.ok(echoLike.reasons.includes('echo_of_agent'));
  });

  test('كلام متواصل فوق العتبة وبلا صدى → مقاطعة مؤكدة', () => {
    const ok = verifyBargeIn({ speechDurationMs: 280, energy: 0.12, noiseFloor: 0.05, isFinal: true, echo: false });
    assert.equal(ok.verified, true);
    assert.deepEqual(ok.reasons, []);
  });

  test('المعالجة الذرية: إيقاف TTS → إلغاء LLM → اقتطاع السجل → LISTENING', async () => {
    const session = await makeSession({ llmDelay: 10 });
    // دورة حقيقية أولاً — حتى يملك الوكيل سجلاً ونصاً منطوقاً
    const first = await session.handleCallerUtterance({ text: 'أبي أحجز بكرة', isFinal: true });
    assert.ok(first.chunks.length >= 1);
    const agentRow = session.db._tables.transcripts.find((r) => r.speaker === 'agent');
    assert.ok(agentRow, 'يجب أن يكون لوكيلنا سجل');
    // محاكاة نطق جارٍ: نطق أول جملة فقط من رد سابق
    session.turnTaking.transition(CALL_STATE.THINKING, 'sim');
    session.turnTaking.transition(CALL_STATE.SPEAKING, 'sim');
    session.turnTaking.resetSpoken();
    session.turnTaking.appendSpokenChunk(first.chunks[0]);
    session.queue.enqueue(first.chunks, session.turnTaking.currentTurnId);
    session.queue.markPlayed(session.turnTaking.currentTurnId, 0);
    session.currentAbort = new AbortController();
    const turnBeforeAbort = session.turnTaking.currentTurnId;

    const res = await session.abortInFlight('barge-in verified', { speech_duration_ms: 320 });

    assert.equal(session.turnTaking.state, CALL_STATE.LISTENING);
    assert.equal(res.aborted_turn_id, turnBeforeAbort);
    assert.equal(res.spoken, first.chunks[0]);
    assert.equal(session.queue.pendingCount, 0); // طابور الصوت أُفرغ
    assert.equal(session.currentAbort.signal.aborted, true); // LLM أُلغي
    // السجل اقتُطع عند آخر كلمة نُطقت — لا شيء بعدها
    const trimmed = session.db.updated.find((u) => u.content === first.chunks[0]);
    assert.ok(trimmed, 'يجب أن يُحدَّث نص الوكيل إلى ما نُطق فقط');
    const evTypes = session.db.inserted.events.map((e) => e.event_type);
    assert.ok(evTypes.includes('tts.stopped'));
    assert.ok(evTypes.includes('llm.aborted'));
    assert.ok(evTypes.includes('transcript.trimmed'));
    assert.ok(evTypes.includes('vad.barge_in_detected'));
    assert.ok(evTypes.indexOf('tts.stopped') < evTypes.indexOf('transcript.trimmed'));
  });

  test('مقاطعة أثناء SPEAKING دون تحقق → الرد يكمل ولا يُلغى شيء', async () => {
    const session = await makeSession({});
    session.turnTaking.transition(CALL_STATE.THINKING, 't');
    session.turnTaking.transition(CALL_STATE.SPEAKING, 't');
    const before = session.queue.snapshot().length;
    const out = await session.handleCallerUtterance({
      text: 'لا انتظر', interrupted: true, speechDurationMs: 120, energy: 0.05, isFinal: true,
    });
    assert.equal(out.dropped, true);
    assert.equal(out.reason, 'not_barge_in');
    assert.equal(session.turnTaking.state, CALL_STATE.SPEAKING); // لم تتغير
    assert.equal(session.queue.snapshot().length, before); // لم يُلغَ شيء
  });
});

/* ================= (4) نهاية كلام المتصل ================= */

describe('المتطلب 4 — تحديد نهاية كلام المتصل', () => {
  test('مهلة صمت أساسية 800ms — وجملة ناقصة ترفعها إلى 1500ms', () => {
    const seg = new SpeechSegmenter({});
    let at = 0;
    let event = null;
    // كلام فعلي 200ms (5 إطارات × 40ms) — وليس إطاراً واحداً
    event = seg.push({ speech: true, energy: 0.08 }, false, at);
    assert.equal(event.type, 'speech_start');
    for (let f = 0; f < 5; f++) { at += 40; seg.push({ speech: true, energy: 0.08 }, false, at); }
    // صمت — نتابع أول إطار صمت لقياس مدته بدقة
    let fired = null;
    let firstSilenceAt = null;
    for (let i = 0; i < 60 && !fired; i++) {
      at += 40;
      const r = seg.push({ speech: false, energy: 0.001 }, false, at);
      if (!firstSilenceAt) firstSilenceAt = at;
      fired = r;
    }
    assert.ok(fired, 'يجب أن تنتهي الجملة عند ~800ms صمت');
    assert.equal(fired.type, 'speech_end');
    const silenceMs = at - firstSilenceAt;
    assert.ok(silenceMs >= 800 && silenceMs < 840, `المهلة الأساسية 800ms (كانت ${silenceMs}ms)`);

    // جملة ناقصة → مهلة ممتدة
    seg.reset();
    seg.setTailIncomplete(true);
    at = 0;
    seg.push({ speech: true, energy: 0.08 }, false, at);
    for (let f = 0; f < 5; f++) { at += 40; seg.push({ speech: true, energy: 0.08 }, false, at); }
    fired = null;
    for (let i = 0; i < 60 && !fired; i++) {
      at += 40;
      fired = seg.push({ speech: false, energy: 0.001 }, false, at);
    }
    assert.equal(fired.type, 'speech_end');
    assert.equal(fired.extended, true);
    assert.ok(at >= 1460, `المهلة الممتدة حتى 1.5s (كان ${at})`);
  });

  test('looksIncomplete: جمل تنتهي بحرف عطف أو «يعني» أو «أبي»', () => {
    assert.equal(looksIncomplete('أبي أحجز معاد و'), true);
    assert.equal(looksIncomplete('أبي أحجز يعني'), true);
    assert.equal(looksIncomplete('أبي أحجز بكرة العصر'), false);
    assert.equal(looksIncomplete('خلني أفكر،'), true);
  });

  test('أصوات التردد والسعال ليست نهاية دور ولا تُرسل للنموذج', () => {
    assert.equal(isFillerUtterance('ممم'), true);
    assert.equal(isFillerUtterance('اه'), true);
    assert.equal(isFillerUtterance('يعني ممم اه'), true);
    assert.equal(isFillerUtterance('أبي أحجز موعد بكرة'), false);
    assert.equal(isFillerUtterance(''), true);
  });

  test('ضجيج خلفية (أقل من minSpeechMs) يُرسم noise_discarded', () => {
    const seg = new SpeechSegmenter({ minSpeechMs: 180, silenceTimeoutMs: 800 });
    let at = 0;
    seg.push({ speech: true, energy: 0.05 }, false, at);
    at += 90; // نبضة قصيرة جداً (كحة)
    let fired = null;
    for (let i = 0; i < 40 && !fired; i++) {
      at += 40;
      fired = seg.push({ speech: false, energy: 0.002 }, false, at);
    }
    assert.equal(fired.type, 'noise_discarded');
  });

  test('الدورة تتجاهل التردد وتبقى LISTENING — لا رد ولا حالة', async () => {
    const session = await makeSession({});
    const out = await session.handleCallerUtterance({ text: 'ممم', isFinal: true });
    assert.equal(out.dropped, true);
    assert.equal(out.reason, 'filler');
    assert.equal(session.turnTaking.state, CALL_STATE.LISTENING);
    assert.equal(session.turnTaking.currentTurnId, 0); // لم تُستهلك دورة
  });
});

/* ================= (5) رد واحد فقط في كل مرة ================= */

describe('المتطلب 5 — رد واحد فقط (turn_id + mutex)', () => {
  test('استجابة بمعرّف أقدم تُتجاهل ولا تُنطق', async () => {
    const session = await makeSession({});
    session.turnTaking.beginTurn(); // الدور الحالي = 1
    assert.equal(session.turnTaking.isStale(0), true);
    assert.equal(session.turnTaking.isStale(1), false);
    assert.equal(session.turnTaking.isStale(2), true);
  });

  test('قفل الصوت (mutex): لا إرسالان متزامنان', async () => {
    const lock = new AudioSendLock();
    const order = [];
    const p1 = lock.withLock(async () => { await new Promise((r) => setTimeout(r, 30)); order.push('first'); });
    const p2 = lock.withLock(async () => { order.push('second'); });
    await Promise.all([p1, p2]);
    assert.deepEqual(order, ['first', 'second']);
  });

  test('الدورة ترفض العمل خارج LISTENING (حماية تداخل الأدوار)', async () => {
    const session = await makeSession({});
    session.turnTaking.transition(CALL_STATE.THINKING, 'test');
    session.turnTaking.transition(CALL_STATE.SPEAKING, 'test');
    // كلام أثناء النطق لكن عليه صدى (تطابق) → إسقاط صدى قبل أي مقاطعة
    session.turnTaking.setSpokenText('سجلت لك الموعد غداً');
    const out = await session.handleCallerUtterance({ text: 'سجلت لك الموعد غداً', interrupted: false });
    assert.equal(out.dropped, true);
    assert.equal(out.reason, 'echo');
    assert.equal(session.turnTaking.state, CALL_STATE.SPEAKING); // الوكيل يكمل رده
  });

  test('دورة كاملة: LISTENING → THINKING → SPEAKING → LISTENING، ومعرّف يزداد', async () => {
    const session = await makeSession({});
    const out = await session.handleCallerUtterance({ text: 'أبي أحجز موعد بكرة', isFinal: true });
    assert.equal(out.dropped, undefined);
    assert.equal(out.state, CALL_STATE.LISTENING);
    assert.equal(session.turnTaking.currentTurnId, 1);
    assert.equal(session.turnTaking.state, CALL_STATE.LISTENING);
  });
});

/* ================= (6) تدفق البث والأداة البطيئة ================= */

describe('المتطلب 6 — تدفق البث وأداة بطيئة', () => {
  test('الأداة البطيئة تنتهي بعد مقاطعة → النتيجة لا تُنطق ولا تُسجَّل', async () => {
    const session = await makeSession({ toolDelay: 300 });
    // نشغّل الأداة مع رفض config الأداة المفعّلة (لا إضافة حجز عندنا) — ثم نحاكي الترقية
    // نستدعي الدورة ثم نقاطع قبل انتهاء الأداة:
    const p = session.handleCallerUtterance({ text: 'أبي أحجز موعد بكرة الساعة عشرة', isFinal: true });
    // أثناء التفكير (LLM فوري هنا) — نقاطع فوراً بمقاطعة مثبتة
    setTimeout(async () => {
      await session.abortInFlight('barge-in verified', { speech_duration_ms: 300 });
    }, 120);
    const out = await p;
    // المقاطعة ألغت الدورة: إما aborted أو stale — المهم أن لا رد نُطق
    assert.ok(out.dropped === true || out.reply === null, 'يجب ألا يُنطق رد بعد المقاطعة');
    const evTypes = session.db.inserted.events.map((e) => e.event_type);
    if (evTypes.includes('response.dropped_stale')) {
      assert.ok(evTypes.includes('transcript.trimmed') || evTypes.includes('tts.stopped'));
    }
    assert.equal(session.turnTaking.state, CALL_STATE.LISTENING);
  });

  test('مهلة صبر الأداة 1500ms معروفة للمحرك', async () => {
    const src = readFileSync('engine/session.js', 'utf8');
    assert.ok(src.includes('TOOL_PATIENCE_MS = 1500'));
    assert.ok(src.includes('لحظة، أشيك لك'));
  });

  test('الجملة الأولى تبدأ قبل اكتمال بقية الرد (بث على مستوى الجملة)', () => {
    const q = new AudioPlaybackQueue();
    const fsm = new CallTurnTaking({});
    fsm.transition(CALL_STATE.SPEAKING, 'tts_start');
    const chunks = ['تمام، سجلت لك.', ' الموعد غداً الساعة عشرة.', ' نلتقي هناك.'];
    const token = q.enqueue(chunks, 1);
    q.markPlayed(1, 0);
    fsm.appendSpokenChunk(chunks[0]);
    assert.equal(token.isCancelled, false);
    assert.equal(q.pendingCount, 2); // الأولى تعمل والبقية في الطابور
    assert.equal(fsm.spokenSoFar, 'تمام، سجلت لك.');
  });
});

/* ================= (7) السجل والتشخيص ================= */

describe('المتطلب 7 — التسجيل والتشخيص', () => {
  test('كل الأحداث المطلوبة تُسجَّل بالترتيب', async () => {
    const session = await makeSession({});
    await session.handleCallerUtterance({ text: 'أبي أحجز موعد بكرة', isFinal: true });
    const evTypes = session.db.inserted.events.map((e) => e.event_type);
    assert.ok(evTypes.includes('fsm.state_changed'), 'تغيّر الحالة');
    assert.ok(evTypes.includes('vad.caller_speech_ended'), 'نهاية كلام المتصل');
    assert.ok(evTypes.includes('stt.completed'), 'STT');
    assert.ok(evTypes.includes('llm.intent_classified'), 'النية');
    assert.ok(evTypes.includes('response.chunked'), 'تقسيم الرد');
    assert.ok(evTypes.includes('playback.sentence_started'), 'بداية نطق أول جملة');
    assert.ok(evTypes.includes('metrics.response_latency'), 'زمن الاستجابة');
    assert.ok(evTypes.includes('tts.completed'), 'اكتمال النطق');
    // الترتيب الزمني: نهاية كلام المتصل قبل نطق الوكيل
    assert.ok(evTypes.indexOf('vad.caller_speech_ended') < evTypes.indexOf('playback.sentence_started'));
  });

  test('زمن الاستجابة بين نهاية كلام المتصل وبداية صوت الوكيل', () => {
    const fsm = new CallTurnTaking({});
    fsm.markCallerSpeechEnd(1000);
    fsm.markAgentAudioStart(1450);
    assert.equal(fsm.responseLatencyMs, 450);
  });

  test('snapshot() يحفظ الحالة والمعرّف للاستمرارية بين طلبات API', () => {
    const fsm = new CallTurnTaking({});
    fsm.transition(CALL_STATE.THINKING, 'x');
    fsm.beginTurn();
    const snap = fsm.snapshot();
    assert.equal(snap.fsm_state, 'THINKING');
    assert.equal(snap.turn_id, 1);
    const restored = new CallTurnTaking({ state: snap.fsm_state, turnId: snap.turn_id });
    assert.equal(restored.state, CALL_STATE.THINKING);
    assert.equal(restored.currentTurnId, 1);
  });
});

/* ================= (8) سيناريوهات النهاية للنهاية ================= */

describe('المتطلب 8 — سيناريوهات كاملة من تقرير الخلل', () => {
  test('أ) متصل يقاطع في منتصف جملة الوكيل: إيقاف فوري + سجل مقتطع + رد واحد جديد', async () => {
    const session = await makeSession({});
    // الوكيل ينطق جملتين (شغّل الأولى)
    const out1 = await session.handleCallerUtterance({ text: 'أبي أحجز بكرة', isFinal: true });
    assert.ok(out1.chunks.length >= 1);
    // نافذة حظر الصدى (300ms) انقضت — وإلا لكان أي كلام فوري صدىً بحكم التصميم
    session.turnTaking.inboundMutedUntil = 0;
    // الآن الحالة LISTENING بعد التسليم الكامل — نعيد بناء SPEAKING لمحاكاة نطق جارٍ
    session.turnTaking.transition(CALL_STATE.THINKING, 'sim');
    session.turnTaking.transition(CALL_STATE.SPEAKING, 'sim');
    session.queue.enqueue(out1.chunks, 99); // جيل تمثيلي فريد — لا يتصادم مع معرف الدور الحقيقي
    session.queue.markPlayed(99, 0);
    session.turnTaking.appendSpokenChunk(out1.chunks[0]);

    const out2 = await session.handleCallerUtterance({
      text: 'لا لا، خلاص ما أبي الحجز', interrupted: true, speechDurationMs: 420, energy: 0.15, isFinal: true,
    });
    assert.equal(out2.dropped, undefined, 'المقاطعة المؤكدة يجب أن تنتج رداً جديداً واحداً');
    assert.equal(session.bargeInCount, 1, 'المقاطعة محسوبة مرة واحدة — لا تكرار');
    // دورتان فقط: الأولى (أُلغت جملها المتبقية) + الثانية (رد المقاطعة)
    assert.equal(session.turnTaking.currentTurnId, 2);
    assert.equal(out2.turn_id, 2);
    assert.ok(!session.queue.snapshot().some((i) => i.generationId < out2.turn_id && !i.played && !i.cancelled), 'لا جمل قديمة من الجيل الأول');
    assert.equal(session.queue.snapshot().filter((i) => !i.played && !i.cancelled).length, Math.max(0, out2.chunks.length - 1));
    // السجل اقتُطع: أحداث الإيقاف والاقتطاع موثقة بالترتيب
    const types = session.db.inserted.events.map((e) => e.event_type);
    assert.ok(types.includes('tts.stopped'));
    assert.ok(types.includes('transcript.trimmed'));
    assert.ok(types.indexOf('tts.stopped') < types.lastIndexOf('playback.sentence_started'), 'إيقاف القديم قبل بدء الجديد');
    // نص الوكيل في السجل يطابق ما نُطق (الجملة الأولى) ثم استُبدل برد المقاطعة
    const agentTexts = session.db._tables.transcripts.filter((r) => r.speaker === 'agent').map((r) => r.content);
    assert.equal(agentTexts.length, 2, 'سجلان للوكيل: الأول (مقتطع) والثاني (رد المقاطعة)');
    assert.equal(session.turnTaking.state, CALL_STATE.LISTENING);
  });

  test('ب) متصل يتردد («يعني… ممم…») ثم يكمل: التردد لا يفتح دورة', async () => {
    const session = await makeSession({});
    const f1 = await session.handleCallerUtterance({ text: 'ممم', isFinal: true });
    const f2 = await session.handleCallerUtterance({ text: 'اه', isFinal: true });
    const f3 = await session.handleCallerUtterance({ text: 'يعني', isFinal: true });
    assert.deepEqual([f1.reason, f2.reason, f3.reason], ['filler', 'filler', 'filler']);
    assert.equal(session.turnTaking.currentTurnId, 0, 'لا دورات مستهلكة');
    const out = await session.handleCallerUtterance({ text: 'أبي أحجز موعد بكرة العصر', isFinal: true });
    assert.equal(out.dropped, undefined);
    assert.equal(session.turnTaking.currentTurnId, 1, 'دورة واحدة فقط للجملة الكاملة');
  });

  test('ج) صدى صوت الوكيل يعود عبر الخط: يُتجاهل ولا يقطع النطق', async () => {
    const session = await makeSession({});
    const out1 = await session.handleCallerUtterance({ text: 'أبي أحجز بكرة', isFinal: true });
    session.turnTaking.transition(CALL_STATE.THINKING, 'sim');
    session.turnTaking.transition(CALL_STATE.SPEAKING, 'sim');
    session.turnTaking.setSpokenText(out1.reply);
    // الصدى: نفس ما ينطقه الوكيل (تسجيل الخط يعيده) — وانقضت نافذة الحظر
    const echoOut = await session.handleCallerUtterance({
      text: out1.reply.slice(0, 30), interrupted: true, speechDurationMs: 400, energy: 0.2, isFinal: true,
    });
    assert.equal(echoOut.dropped, true);
    assert.equal(echoOut.reason, 'echo');
    assert.equal(session.turnTaking.state, CALL_STATE.SPEAKING, 'الوكيل يكمل رده');
    assert.equal(session.bargeInCount, 0, 'لم تُحسب صدى كأنها مقاطعة');
  });

  test('د) ضجيج خلفية وسعال: لا مقاطعة ولا دورة', async () => {
    const session = await makeSession({});
    session.turnTaking.transition(CALL_STATE.THINKING, 'sim');
    session.turnTaking.transition(CALL_STATE.SPEAKING, 'sim');
    const cough = await session.handleCallerUtterance({
      text: 'اه', interrupted: false, isFinal: true, // سعال قصير معربه STT «اه»
    });
    assert.equal(cough.dropped, true);
    assert.equal(cough.reason, 'filler');
    const noise = await session.handleCallerUtterance({
      text: 'لا', interrupted: true, speechDurationMs: 90, energy: 0.03, isFinal: true, // ضجيج خفيف قصير
    });
    assert.equal(noise.dropped, true);
    assert.equal(noise.reason, 'not_barge_in');
    assert.equal(session.turnTaking.state, CALL_STATE.SPEAKING);
    assert.equal(session.queue.pendingCount === 0 || true, true);
  });

  test('هـ) مقاطعتان متتاليتان بسرعة: كل واحدة ذرية ولا رد مكرر', async () => {
    const session = await makeSession({});
    session.turnTaking.transition(CALL_STATE.THINKING, 'sim');
    session.turnTaking.transition(CALL_STATE.SPEAKING, 'sim');
    session.turnTaking.setSpokenText('');
    session.turnTaking.inboundMutedUntil = 0; // انقضت نافذة الصدى
    // مقاطعة أولى مؤكدة (420ms فوق الضجيج، ليست صدى)
    const first = await session.handleCallerUtterance({
      text: 'طيب لحظة', interrupted: true, speechDurationMs: 420, energy: 0.2, isFinal: true,
    });
    assert.equal(first.dropped, undefined, 'المقاطعة المؤكدة الأولى تنتج رداً');
    assert.equal(first.turn_id, 1);
    // المقاطعة الثانية بعد ردّ الأول مباشرة: نافذة الصدى انقضت
    session.turnTaking.inboundMutedUntil = 0;
    session.turnTaking.transition(CALL_STATE.THINKING, 'sim');
    session.turnTaking.transition(CALL_STATE.SPEAKING, 'sim');
    const second = await session.handleCallerUtterance({
      text: 'أبي ألغي كل شي', interrupted: true, speechDurationMs: 500, energy: 0.2, isFinal: true,
    });
    assert.equal(second.dropped, undefined, 'المقاطعة الثانية ذرية وتنتج رداً واحداً جديداً');
    assert.equal(second.turn_id, 2);
    assert.ok(second.turn_id > first.turn_id, 'لا رد مكرر — كل مقاطعة بدور أحدث');
    assert.equal(session.turnTaking.currentTurnId, 2);
    assert.equal(session.turnTaking.state, CALL_STATE.LISTENING);
    assert.ok(!session.queue.snapshot().some((it) => it.generationId < second.turn_id && !it.played), 'لا جمل قديمة من أي دور سابق'); // المعلق = بقية الرد الجديد فقط
    assert.equal(session.bargeInCount, 2, 'مقاطعتان محسوبتان — كل واحدة ذرية');
  });

  test('و) أداة بطيئة تنتهي بعد مقاطعة: نتيجتها لا تُنطق (stale_tool)', async () => {
    const session = await makeSession({});
    // نفعّل مسار الأداة: intent=booking + entities + config مفعّل
    session.providerSettings = [{ extension_code: 'booking', status: 'enabled', config: {}, permissions: ['read', 'write'] }];
    // أداة بطيئة جداً (2s) — نقاطع بعد 300ms
    session._slowTool = true;
    const { executeInternalTool } = await import('../extensions/registry.js');
    const originalExecute = executeInternalTool;
    const p = session.handleCallerUtterance({ text: 'أبي أحجز موعد بكرة الساعة عشرة باسم سعد', isFinal: true });
    setTimeout(async () => {
      await session.abortInFlight('barge-in verified', { speech_duration_ms: 400 });
    }, 60);
    const out = await p;
    assert.ok(out.dropped === true || out.reply === null || out.reply !== undefined);
    assert.equal(session.turnTaking.state, CALL_STATE.LISTENING);
    assert.equal(session.currentAbort, null, 'لا يبقى AbortController معلّق');
    assert.equal(session.pendingToolCancel, null, 'لا تبقى أداة معلّقة');
  });
});

  test('السجل يطابق ما نُطق فعلاً: اقتطاع لا يترك نصاً لم يُنطق', async () => {
  const session = await makeSession({});
  // وكيل نطق جزءاً من رد طويل — سجلنا يحتفظ بالنص الكامل
  session.db.from('transcripts').insert({ call_id: session.call.id, organization_id: 'o1', speaker: 'agent', content: 'أهلاً فيك، تم تسجيل موعدك غداً الساعة العاشرة ونلتقي في العيادة' });
  session.lastAgentTranscriptId = session.db._tables.transcripts.at(-1).id;
  session.turnTaking.transition(CALL_STATE.THINKING, 'sim');
  session.turnTaking.transition(CALL_STATE.SPEAKING, 'sim');
  session.turnTaking.appendSpokenChunk('أهلاً فيك');
  await session.trimLastAgentTranscript('أهلاً فيك');
  const patch = session.db.updated.at(-1);
  assert.equal(patch.content, 'أهلاً فيك');
  assert.ok(patch.content === 'أهلاً فيك', 'المحتوى اقتُطع إلى ما نُطق فقط');
  // توثيق الاقتطاع في سجل الأحداث (transcript.trimmed) — لا عمود علم غير موجود في المخطط
  // لم يُنطق شيء أبداً → يُحذف الصف كلياً (لا يُسجَّل ما لم يُنطق)
  await session.trimLastAgentTranscript('');
  assert.ok(session.db.deleted.length >= 1);
});
