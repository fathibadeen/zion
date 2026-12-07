/**
 * اختبارات جلسات STT المتدفقة على الخادم بلا شبكة: مقبس وهمي يُحقن في مزوّد
 * Deepgram، فنتحقق من التسلسل open → chunk → final → utterance_end → close،
 * ومن قرارات الاحتياط (503 بلا مفتاح، 410 لجلسة منتهية)، ومن مسار الدفعات.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  openLiveStream,
  pushLiveAudio,
  closeLiveStream,
  handleLiveSttAction,
  activeStreamCount,
} from '../stt-live.js';
import { createDeepgramBatch, DeepgramBatchSTT } from '../providers/deepgram.js';

class FakeWebSocket {
  static last = null;
  constructor(url, protocols) {
    this.url = url;
    this.protocols = protocols;
    this.sent = [];
    FakeWebSocket.last = this;
    setTimeout(() => { if (this.onopen) this.onopen(); }, 0);
  }
  send(data) { this.sent.push(data); }
  close() { if (this.onclose) this.onclose(); }
  emit(message) { if (this.onmessage) this.onmessage({ data: JSON.stringify(message) }); }
  results({ transcript, isFinal = false, speechFinal = false, confidence = 0.9 }) {
    this.emit({
      type: 'Results',
      is_final: isFinal,
      speech_final: speechFinal,
      channel: { alternatives: [{ transcript, confidence }] },
    });
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

test('البث: فتح ثم وسيط/نهائي ثم نهاية كلام ثم إغلاق بالنص الكامل', async () => {
  const opened = await openLiveStream({ sampleRate: 44100, language: 'ar-SA', WebSocketImpl: FakeWebSocket });
  assert.match(opened.stream_id, /^stt_/);
  assert.equal(opened.sample_rate, 44100);
  assert.equal(opened.provider, 'deepgram');
  const socket = FakeWebSocket.last;
  assert.deepEqual(socket.protocols, ['token', process.env.DEEPGRAM_API_KEY]);
  // المفتاح لا يظهر في الرابط أبدًا
  assert.ok(!socket.url.includes(process.env.DEEPGRAM_API_KEY));

  socket.results({ transcript: 'أبغى' });
  await settle();
  const interim = pushLiveAudio(opened.stream_id, Buffer.alloc(640));
  assert.equal(interim.partial, 'أبغى');
  assert.deepEqual(interim.finals, []);

  socket.results({ transcript: 'أبغى موعد', isFinal: true, speechFinal: true });
  await settle();
  const ended = pushLiveAudio(opened.stream_id, Buffer.alloc(640));
  assert.deepEqual(ended.finals, ['أبغى موعد']);
  assert.equal(ended.utterance_end, false, 'speech_final وقفة مؤقتة لا نهاية دور');
  assert.equal(ended.speech_pause, true);
  assert.equal(ended.text, 'أبغى موعد');

  // UtteranceEnd وحدها تعني أن المتصل انتهى (صمت ~1s منذ آخر كلمة)
  socket.emit({ type: 'UtteranceEnd', channel: [] });
  await settle();
  const turnEnd = pushLiveAudio(opened.stream_id, Buffer.alloc(640));
  assert.equal(turnEnd.utterance_end, true, 'UtteranceEnd هي نهاية الدور');

  // القراءة التالية لا تعيد نفس النهائي مرة ثانية
  const again = pushLiveAudio(opened.stream_id, Buffer.alloc(640));
  assert.deepEqual(again.finals, []);
  assert.equal(again.utterance_end, false);

  socket.results({ transcript: 'بكرة', isFinal: true });
  await settle();
  pushLiveAudio(opened.stream_id, Buffer.alloc(640));
  const closed = closeLiveStream(opened.stream_id);
  assert.equal(closed.text, 'أبغى موعد بكرة');
  assert.equal(activeStreamCount(), 0);
  assert.ok(socket.sent.some((item) => typeof item === 'string' && item.includes('CloseStream')), 'يُغلق بلطف بـCloseStream');
});

test('جلسة منتهية: 410 بدل تعليق المتصفح، وclose عليها يعيد نصًا فارغًا', async () => {
  const missing = await handleLiveSttAction('stt_chunk', { stream_id: 'stt_غير_موجود', audio_base64: 'AAAA' });
  assert.equal(missing.status, 410);
  assert.equal(missing.body.expired, true);
  const closed = await handleLiveSttAction('stt_close', { stream_id: 'stt_غير_موجود' });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.text, '');
});

test('مقبس لا يفتح: الخطأ يُرمى للمستدعي كي يرجع لمسار المقاطع', async () => {
  class BrokenSocket {
    constructor() { setTimeout(() => { if (this.onerror) this.onerror(); }, 0); }
    send() {}
    close() {}
  }
  await assert.rejects(() => openLiveStream({ sampleRate: 8000, WebSocketImpl: BrokenSocket }), /Deepgram/);
  assert.equal(activeStreamCount(), 0);
});

test('بلا مفتاح Deepgram: open يعيد 503 وavailable=false', async () => {
  const saved = process.env.DEEPGRAM_API_KEY;
  delete process.env.DEEPGRAM_API_KEY;
  try {
    const result = await handleLiveSttAction('stt_open', { sample_rate: 48000 });
    assert.equal(result.status, 503);
    assert.equal(result.body.available, false);
    assert.equal(createDeepgramBatch(), null);
  } finally {
    if (saved) process.env.DEEPGRAM_API_KEY = saved;
  }
});

test('إجراء غير معروف لا يلتقطه معالج البث', async () => {
  assert.equal(await handleLiveSttAction('stream', {}), null);
  assert.equal(await handleLiveSttAction('stt', {}), null);
});

test('دفعات Deepgram REST تُرسل PCM خامًا وتقرأ النص', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({
      results: { channels: [{ alternatives: [{ transcript: ' هلا وغلا ', confidence: 0.93 }] }] },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const batch = new DeepgramBatchSTT({ apiKey: 'k', fetchImpl });
  const result = await batch.transcribe(Buffer.alloc(3200), { sampleRate: 44100 });
  assert.equal(result.text, 'هلا وغلا');
  assert.equal(result.confidence, 0.93);
  assert.equal(result.provider, 'deepgram');
  assert.equal(calls.length, 1);
  const url = new URL(calls[0].url);
  assert.equal(url.searchParams.get('encoding'), 'linear16');
  assert.equal(url.searchParams.get('sample_rate'), '44100');
  assert.equal(calls[0].init.headers.Authorization, 'Token k');
});
