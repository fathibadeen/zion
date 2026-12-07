import test from 'node:test';
import assert from 'node:assert/strict';

import {
  splitIntoClauses,
  wavToPcm16,
  createOrpheusPipeline,
  CLAUSE_MAX_CHARS,
  ORPHEUS_HARD_LIMIT,
  ORPHEUS_PCM_RATE,
} from '../realtime/orpheus-pipeline.js';
import { pcmToWav } from '../audio.js';
import { SentenceAssembler } from '../realtime/sentences.js';

/* --------------------- أول مقطع: زمن أول صوت أقل --------------------- */

test('أول مقطع يُقصّ عند كلمة قبل أن تكتمل الجملة الطويلة', () => {
  const assembler = new SentenceAssembler({ maxChars: 180, firstMinChars: 2, firstMaxChars: 56 });
  let ready = [];
  for (const token of ['أهلاً ', 'وسهلاً ', 'في ', 'عيادة ', 'النور ', 'الرياض ', 'أقدر ', 'أساعدك ', 'في ', 'حجز ', 'موعد ', 'أو ', 'استفسار ', 'عن ', 'التأمين']) {
    ready = ready.concat(assembler.push(token));
  }
  assert.equal(ready.length, 1, 'يجب أن يُصدر المقطع الأول قبل نهاية النص');
  assert.ok(ready[0].text.length <= 56, 'المقطع الأول لا يتجاوز السقف');
  assert.ok(!ready[0].text.endsWith(' '), 'القص عند مسافة لا داخل كلمة');
  const rest = assembler.flush().map((s) => s.text).join(' ');
  assert.ok(rest.includes('التأمين'), 'الباقي لا يُفقد');
});

test('بلا firstMaxChars يبقى السلوك كما كان (لا قصّ مبكر)', () => {
  const assembler = new SentenceAssembler({ maxChars: 180, firstMinChars: 2 });
  const ready = assembler.push('هذه جملة طويلة جداً بلا علامة وقف حتى الآن ولا يجب أن تُقصّ قبل اكتمالها أبداً');
  assert.equal(ready.length, 0);
});

/* ------------------------------ تقسيم العبارات ------------------------------ */

test('يقسم عند علامات الوقف ويحافظ على النص كاملاً', () => {
  const text = 'أبشر. دوامنا من تسعة الصباح إلى ستة المساء، وأقدر أحجز لك موعد.';
  const clauses = splitIntoClauses(text);
  assert.ok(clauses.length >= 2);
  assert.equal(clauses[0], 'أبشر.');
  for (const clause of clauses) assert.ok(clause.length <= CLAUSE_MAX_CHARS, `عبارة أطول من الحد: ${clause}`);
  // لا نص مفقود: مجموع الكلمات متساوٍ
  assert.equal(clauses.join(' ').split(/\s+/).length, text.replace(/[.،]/g, ' ').trim().split(/\s+/).length);
});

test('يدمج العبارات القصيرة بدل إرسالها وحدها', () => {
  const clauses = splitIntoClauses('نعم، تمام، أكيد، أبشر. كيف أقدر أخدمك اليوم؟');
  assert.ok(clauses.length <= 2);
  assert.ok(clauses.every((c) => c.length <= CLAUSE_MAX_CHARS));
});

test('يقصّ النص الطويل بلا علامات وقف عند حدود الكلمات', () => {
  const text = 'كلمة '.repeat(80).trim();
  const clauses = splitIntoClauses(text);
  assert.ok(clauses.length > 1);
  for (const clause of clauses) {
    assert.ok(clause.length <= CLAUSE_MAX_CHARS);
    assert.ok(!clause.startsWith(' '));
  }
  // لا كلمة مقطوعة في المنتصف
  assert.ok(clauses.every((c) => c.split(' ').every((w) => w === 'كلمة')));
});

test('لا يتجاوز الحد الصلب لدى Groq مهما كان الطلب', () => {
  const clauses = splitIntoClauses('طويل '.repeat(200), { maxChars: 5000 });
  for (const clause of clauses) assert.ok(clause.length <= ORPHEUS_HARD_LIMIT);
});

test('النص الفارغ يعيد مصفوفة فارغة', () => {
  assert.deepEqual(splitIntoClauses(''), []);
  assert.deepEqual(splitIntoClauses('   '), []);
  assert.deepEqual(splitIntoClauses(null), []);
});

/* ------------------------------- تحويل الصوت ------------------------------- */

test('wavToPcm16 يعيد PCM16 بالمعدل الموحّد', () => {
  const frames = 4800; // 0.1s @48k
  const pcm = new Int16Array(frames);
  for (let i = 0; i < frames; i += 1) pcm[i] = Math.round(Math.sin(i / 10) * 8000);
  const wav = pcmToWav(pcm, 48000, 1);
  const out = wavToPcm16(wav);
  assert.equal(out.sampleRate, ORPHEUS_PCM_RATE);
  assert.equal(out.sourceRate, 48000);
  assert.ok(out.pcm && out.pcm.length > 0);
  // 48k → 24k: نصف عدد العينات (تقريباً)
  const samples = out.pcm.length / 2;
  assert.ok(Math.abs(samples - frames / 2) <= 2, `عدد العينات ${samples}`);
});

test('wavToPcm16 لا يخمّن تنسيقاً غير معروف', () => {
  const out = wavToPcm16(Buffer.from('ID3 mp3 data'));
  assert.equal(out.pcm, null);
});

/* --------------------------------- الخط --------------------------------- */

function fakeTts({ chunkMs = 0 } = {}) {
  const calls = [];
  let active = 0;
  let maxActive = 0;
  return {
    calls,
    get maxActive() { return maxActive; },
    async synthesize(text) {
      calls.push(text);
      active += 1;
      maxActive = Math.max(maxActive, active);
      if (chunkMs) await new Promise((resolve) => setTimeout(resolve, chunkMs));
      active -= 1;
      const pcm = new Int16Array(2400); // 0.1s @24k
      return { audio: pcmToWav(pcm, ORPHEUS_PCM_RATE, 1), format: 'wav', mode: 'provider' };
    },
  };
}

async function collect(iterable) {
  const items = [];
  for await (const item of iterable) items.push(item);
  return items;
}

test('التسليم مرتّب ومزوّد بـPCM16 جاهز', async () => {
  const tts = fakeTts();
  const pipeline = createOrpheusPipeline({ tts, voice: 'abdullah', prefetch: 3 });
  pipeline.push('أبشر.', 0);
  pipeline.push('دوامنا من تسعة الصباح.', 1);
  pipeline.push('أقدر أحجز لك موعد.', 2);
  pipeline.close();
  const chunks = await collect(pipeline.audio());

  assert.equal(chunks.length, 3);
  assert.deepEqual(chunks.map((c) => c.index), [0, 1, 2]);
  assert.deepEqual(chunks.map((c) => c.text), ['أبشر.', 'دوامنا من تسعة الصباح.', 'أقدر أحجز لك موعد.']);
  for (const chunk of chunks) {
    assert.ok(chunk.pcm && chunk.pcm.length, 'كل مقطع يجب أن يحمل PCM16');
    assert.equal(chunk.sample_rate, ORPHEUS_PCM_RATE);
    assert.equal(chunk.format, 'wav'); // WAV يبقى متاحاً للعملاء القدامى
  }
});

test('الجلب المسبق محدود بثلاثة طلبات متزامنة', async () => {
  const tts = fakeTts({ chunkMs: 20 });
  const pipeline = createOrpheusPipeline({ tts, prefetch: 3 });
  for (let i = 0; i < 6; i += 1) pipeline.push(`عبارة رقم ${i}.`, i);
  pipeline.close();
  const chunks = await collect(pipeline.audio());
  assert.equal(chunks.length, 6);
  assert.ok(tts.maxActive <= 3, `التزامن ${tts.maxActive} تجاوز حد الجلب المسبق`);
  assert.equal(tts.calls.length, 6);
});

test('الإلغاء يُسقط كل ما لم يُسلَّم ولا يسلّم لاحقاً', async () => {
  const tts = fakeTts({ chunkMs: 5 });
  const pipeline = createOrpheusPipeline({ tts, prefetch: 1 });
  pipeline.push('الأول.', 0);
  pipeline.push('الثاني.', 1);
  pipeline.push('الثالث.', 2);
  const result = pipeline.cancel('barge-in');
  pipeline.close();
  const chunks = await collect(pipeline.audio());
  assert.equal(result.cancelled, true);
  assert.ok(chunks.length <= 1, 'لا يُسلَّم شيء بعد الإلغاء إلا ما كان جاهزاً');
});

test('يرفض نصاً أطول من الحد الصلب', () => {
  const pipeline = createOrpheusPipeline({ tts: fakeTts() });
  assert.throws(() => pipeline.push('ا'.repeat(ORPHEUS_HARD_LIMIT + 1), 0), /أطول من حد/);
});
