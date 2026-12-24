import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveKitAgent } from '../livekit-agent.js';

function makeAgent() {
  const agent = new LiveKitAgent({ url: 'wss://x', apiKey: 'k', apiSecret: 's', roomName: 'r' });
  agent.running = true;
  const turns = [];
  agent.processTurn = async (text) => { turns.push(text); };
  return { agent, turns };
}

function makeState(events) {
  return {
    identity: 'caller',
    stt: {
      keepAlive() { return true; },
      events: () => (async function* () { for (const ev of events) yield ev; })(),
    },
    currentText: '',
    confidence: null,
    callerSpeechAt: 0,
    utteranceDone: false,
    running: true,
  };
}

// جملة المتصل تصل على مقطعين، والمقطع الثاني يصل والوكيل يتكلم.
test('keeps the full sentence when the rest arrives during the agent turn', async () => {
  const { agent, turns } = makeAgent();
  const state = makeState([
    { type: 'final', text: 'ابغي احجز', confidence: 0.9, speech_final: false },
    { type: 'final', text: 'استشاره بكره الساعه 5 العصر', confidence: 0.9, speech_final: true },
  ]);
  agent.participants.set('caller', state);
  agent.agentSpeaking = true;
  agent.agentSpeechStartedAt = Date.now();
  agent.lastOutputRms = 0.02;

  state.callerSpeechAt = Date.now();
  await agent.consumeSttEvents(state);

  assert.equal(state.currentText, 'ابغي احجز استشاره بكره الساعه 5 العصر');
  assert.equal(state.utteranceDone, true);
  assert.deepEqual(turns, [], 'لا يبدأ دور والوكيل يتكلم');

  agent.agentSpeaking = false;
  agent.flushPending();
  assert.deepEqual(turns, ['ابغي احجز استشاره بكره الساعه 5 العصر']);
  assert.equal(state.currentText, '', 'لا تكرار للجملة');
});

// نص الوكيل يعود عبر ميكروفون المتصل: كلمات تشبه ما نقوله = صدى، ولا يمسّ كلام المتصل.
test('drops the agent echo, and the echo does not wipe the caller text', async () => {
  const { agent, turns } = makeAgent();
  const state = makeState([
    { type: 'final', text: 'حياك الله وش اقدر اخدمك اليوم', confidence: 0.95, speech_final: false },
  ]);
  agent.participants.set('caller', state);
  agent.agentSpeaking = true;
  agent.agentSpeechStartedAt = Date.now();
  agent.lastOutputAt = Date.now();
  agent.agentAudioText = 'هلا وغلا فيك حياك الله وش اقدر اخدمك اليوم';
  state.callerSpeechAt = Date.now() - 5000;
  state.currentText = 'ابغي احجز استشارة';

  await agent.consumeSttEvents(state);

  assert.equal(state.currentText, 'ابغي احجز استشارة');
  assert.equal(state.utteranceDone, false);
  agent.agentSpeaking = false;
  agent.flushPending();
  assert.deepEqual(turns, []);
});

// صوتنا يُرسل الآن، لكن كلام المتصل مختلف عن كلامنا: ليس صدى، لا نُهمله.
test('keeps caller speech during the agent turn when the words differ', async () => {
  const { agent, turns } = makeAgent();
  const state = makeState([
    { type: 'final', text: 'الساعه 5 العصر.', confidence: 0.99, speech_final: true },
  ]);
  agent.participants.set('caller', state);
  agent.agentSpeaking = true;
  agent.processing = true;
  agent.agentSpeechStartedAt = Date.now();
  agent.lastOutputAt = Date.now();
  agent.lastOutputRms = 0.29;
  agent.agentAudioText = 'أبشر أحتاج وقت مناسب ورقم جوالك لتأكيد الحجز';
  state.callerSpeechAt = Date.now() - 5000;

  await agent.consumeSttEvents(state);
  assert.equal(state.currentText, 'الساعه 5 العصر.');
  assert.equal(state.utteranceDone, true);

  agent.agentSpeaking = false;
  agent.processing = false;
  agent.flushPending();
  assert.deepEqual(turns, ['الساعه 5 العصر.']);
});

// لا صوت لنا الآن: النص للمتصل حتى لو كان الصوت عالياً.
test('text is not echo when the agent sends no audio', () => {
  const { agent } = makeAgent();
  agent.agentSpeaking = true;
  agent.lastOutputAt = Date.now() - 3000;
  agent.lastOutputRms = 0.3;
  agent.agentAudioText = 'حياك الله وش اقدر اخدمك';
  assert.equal(agent.isLikelyEcho({ callerSpeechAt: 0 }, 'حياك الله وش اقدر اخدمك'), false);
});

// كلام المتصل أثناء معالجة الوكيل لدور سابق يُحفظ ويُعالج بعده، لا يُهمل.
test('buffers caller speech that arrives while a turn is processing', async () => {
  const { agent, turns } = makeAgent();
  const state = makeState([
    { type: 'final', text: 'لا الخميس', confidence: 0.8, speech_final: false },
    { type: 'final', text: 'الساعه سته العصر', confidence: 0.8, speech_final: true },
  ]);
  agent.participants.set('caller', state);
  agent.agentSpeaking = true;
  agent.processing = true;
  agent.agentSpeechStartedAt = Date.now();
  agent.lastOutputRms = 0.01;
  state.callerSpeechAt = Date.now();

  await agent.consumeSttEvents(state);
  assert.deepEqual(turns, []);

  agent.processing = false;
  agent.agentSpeaking = false;
  agent.flushPending();
  assert.deepEqual(turns, ['لا الخميس الساعه سته العصر']);
});

// الأرقام وحدها ليست ضجيجاً: لا تُمسح جملة فيها رقم الجوال
test('keeps digits-only speech as caller text', async () => {
  const { agent, turns } = makeAgent();
  const state = makeState([
    { type: 'final', text: 'جوال 5 0 1 2', confidence: 0.95, speech_final: false },
    { type: 'final', text: '2 4 3 0 0 1.', confidence: 0.95, speech_final: false },
    { type: 'utterance_end' },
  ]);
  agent.participants.set('caller', state);
  await agent.consumeSttEvents(state);
  assert.deepEqual(turns, ['جوال 5 0 1 2 2 4 3 0 0 1.']);
});

// جملة لم ينتهِ المتصل منها لا تُرسل مبتورة.
test('does not send an unfinished sentence', async () => {
  const { agent, turns } = makeAgent();
  const state = makeState([
    { type: 'final', text: 'ابغي', confidence: 0.9, speech_final: false },
  ]);
  agent.participants.set('caller', state);
  state.utteranceDone = false;
  await agent.consumeSttEvents(state);
  agent.flushPending();
  assert.deepEqual(turns, []);
  assert.equal(state.currentText, 'ابغي');
});
