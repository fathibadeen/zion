#!/usr/bin/env node
/**
 * voice-bench — قياس محرك الصوت بالأرقام لا بالإحساس.
 *
 * يقيس ما يمكن قياسه من الخادم بلا ميكروفون:
 *   1) زمن توليد Orpheus السعودي (بارد) لكل عبارة + أول حزمة.
 *   2) زمن الكاش (دافئ) لنفس العبارة — يجب أن يكون ~0ms.
 *   3) زمن Whisper على مقطع صوتي حقيقي (إن وُجد عيّنة).
 *   4) حجم WAV مقابل PCM16 لنفس العبارة (توفير النقل).
 *
 * التشغيل:
 *   node scripts/voice-bench.mjs
 *   node scripts/voice-bench.mjs --runs 5 --voice fahad
 *
 * المخرج: ملخص في الطرفية + artifacts/voice-bench-before.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
for (const file of ['.env.local', '.env']) {
  try { process.loadEnvFile(path.join(root, file)); } catch { /* غير موجود */ }
}

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const RUNS = Math.max(1, Number(argOf('runs', 3)));
const VOICE = argOf('voice', 'abdullah');
// تباعد بين الطلبات: حد Groq الحقيقي 100 طلب و1200 توكن في الدقيقة —
// القياس المتلاحق يستهلك الحصة ويُظهر 429 بدل زمن المزود.
const PACE_MS = Math.max(0, Number(argOf('pace', 1500)));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const OUT = path.join(root, 'artifacts', 'voice-bench-before.json');

const { GroqOrpheusTTS } = await import('../engine/providers/tts.js');
const { GroqWhisperSTT } = await import('../engine/providers/stt.js');
const { splitIntoClauses, wavToPcm16 } = await import('../engine/realtime/orpheus-pipeline.js');
const { splitIntoSentences } = await import('../engine/chunker.js');

const GROQ_KEY = process.env.GROQ_API_KEY;
if (!GROQ_KEY) {
  console.error('GROQ_API_KEY غير موجود — لا يمكن قياس مزود الصوت.');
  process.exit(1);
}

const GREETING = 'هلا وغلا فيك، أنا عبدالله من زيون. كيف أقدر أخدمك اليوم؟';
const OPENER = 'أبشر.';
const SENTENCE = 'دوامنا من تسعة الصباح إلى ستة المساء، وأقدر أحجز لك موعد في أي وقت يناسبك.';

const now = () => Number(process.hrtime.bigint() / 1000n) / 1000; // ms بدقة ميكروثانية
const pct = (values, p) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round((p / 100) * (sorted.length - 1))));
  return Math.round(sorted[index] * 10) / 10;
};

async function timeIt(fn) {
  const started = now();
  const value = await fn();
  return { ms: now() - started, value };
}

const results = { at: new Date().toISOString(), voice: VOICE, runs: RUNS, tts: {}, stt: null, transport: {} };

/* ------------------------------ 1) TTS بارد ------------------------------ */
// localCache: false — كي لا يخفي الكاش المحلي زمن المزود الحقيقي في القياس
const tts = new GroqOrpheusTTS({ apiKey: GROQ_KEY, voice: VOICE, cache: null, localCache: false });

for (const [label, text] of [['opener', OPENER], ['greeting', GREETING], ['sentence', SENTENCE]]) {
  const samples = [];
  let wavBytes = 0;
  let pcmBytes = 0;
  for (let i = 0; i < RUNS; i += 1) {
    try {
      const { ms, value } = await timeIt(() => tts.synthesize(text));
      samples.push(ms);
      if (value && value.audio) {
        wavBytes = value.audio.length;
        const { pcm } = wavToPcm16(value.audio);
        pcmBytes = pcm ? pcm.length : 0;
      }
    } catch (error) {
      results.errors = [...(results.errors || []), `tts:${label}: ${String(error.message || error).slice(0, 120)}`];
      break;
    }
    if (PACE_MS) await sleep(PACE_MS);
  }
  results.tts[label] = {
    chars: text.length,
    samples_ms: samples.map((v) => Math.round(v)),
    p50_ms: pct(samples, 50),
    p95_ms: pct(samples, 95),
    wav_bytes: wavBytes,
    pcm_bytes: pcmBytes,
  };
}

/* --------------------- 2) بعد التسخين (الوضع الواقعي) --------------------- */
// التسخين هو ما يفعله الخادم عند بدء المكالمة (engine/voice-warmup.js)
const warmed = new GroqOrpheusTTS({ apiKey: GROQ_KEY, voice: VOICE, cache: null, localCache: false });
const warmResult = await timeIt(() => warmed.warm());
const warmSamples = [];
for (let i = 0; i < RUNS; i += 1) {
  try {
    const { ms } = await timeIt(() => warmed.synthesize(OPENER));
    warmSamples.push(ms);
  } catch (error) {
    results.errors = [...(results.errors || []), `tts:warm: ${String(error.message || error).slice(0, 120)}`];
    break;
  }
  if (PACE_MS) await sleep(PACE_MS);
}
results.tts.warm = {
  warmup_ms: Math.round(warmResult.ms),
  warmup_ok: Boolean(warmResult.value && warmResult.value.ok),
  after_warm_p50_ms: pct(warmSamples, 50),
  samples_ms: warmSamples.map((v) => Math.round(v)),
};
// كاش الذاكرة داخل المزود (بلا تسخين): يُظهر ما يراه المستخدم عند تكرار عبارة
const cached = new GroqOrpheusTTS({ apiKey: GROQ_KEY, voice: VOICE, cache: null });
await cached.synthesize(GREETING);
const cacheSamples = [];
for (let i = 0; i < RUNS; i += 1) {
  try {
    const { ms } = await timeIt(() => cached.synthesize(GREETING));
    cacheSamples.push(ms);
  } catch (error) {
    results.errors = [...(results.errors || []), `tts:cache: ${String(error.message || error).slice(0, 120)}`];
    break;
  }
  if (PACE_MS) await sleep(PACE_MS);
}
results.tts.cache_hit = { p50_ms: pct(cacheSamples, 50) };

/* --------------------------- 3) تقسيم العبارات --------------------------- */
const clauses = splitIntoClauses(SENTENCE + ' ' + GREETING);
results.clauses = {
  count: clauses.length,
  max_chars: clauses.reduce((max, c) => Math.max(max, c.length), 0),
  first_chars: clauses[0] ? clauses[0].length : 0,
  legacy_sentences: splitIntoSentences(SENTENCE + ' ' + GREETING, 200).length,
  items: clauses,
};

/* ------------------------------- 4) STT ------------------------------- */
const sampleCandidates = [
  path.join(root, 'artifacts', 'voice-samples', 'orpheus-abdullah.wav'),
  path.join(root, 'artifacts', 'voice-samples', 'sample.wav'),
].filter((file) => fs.existsSync(file));

if (sampleCandidates.length) {
  const file = sampleCandidates[0];
  const buffer = fs.readFileSync(file);
  const stt = new GroqWhisperSTT({ apiKey: GROQ_KEY });
  const samples = [];
  let text = '';
  for (let i = 0; i < RUNS; i += 1) {
    try {
      const { ms, value } = await timeIt(() => stt.transcribe(buffer, { language: 'ar', inputFormat: 'linear16', inputRate: 24000 }));
      samples.push(ms);
      text = value.text || text;
    } catch (error) {
      results.errors = [...(results.errors || []), `stt: ${String(error.message || error).slice(0, 120)}`];
      break;
    }
    if (PACE_MS) await sleep(PACE_MS);
  }
  results.stt = {
    file: path.relative(root, file),
    bytes: buffer.length,
    samples_ms: samples.map((v) => Math.round(v)),
    p50_ms: pct(samples, 50),
    text_chars: text.length,
    text,
  };
} else {
  results.stt = { skipped: 'لا توجد عيّنة WAV في artifacts/voice-samples' };
}

/* ------------------------------- المخرج ------------------------------- */
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(results, null, 2), 'utf8');

const line = (label, value) => console.log(`  ${label.padEnd(34)} ${value}`);
console.log('\n=== voice-bench ===');
for (const label of ['opener', 'greeting', 'sentence']) {
  const row = results.tts[label];
  line(`${label} (${row.chars} حرف) p50`, `${row.p50_ms}ms  p95 ${row.p95_ms}ms`);
}
line('بعد التسخين p50', `${results.tts.warm.after_warm_p50_ms}ms (تسخين ${results.tts.warm.warmup_ms}ms)`);
line('كاش نفس العبارة p50', `${results.tts.cache_hit.p50_ms}ms`);
line('عبارات بدل جمل', `${results.clauses.count} عبارة، أطولها ${results.clauses.max_chars} حرف، الأولى ${results.clauses.first_chars}`);
line('WAV → PCM16', `${results.tts.greeting.wav_bytes}B → ${results.tts.greeting.pcm_bytes}B`);
if (results.stt && !results.stt.skipped) line('STT p50', `${results.stt.p50_ms}ms (${results.stt.text_chars} حرف)`);
else line('STT', results.stt ? results.stt.skipped : '—');
console.log(`\nمحفوظ في ${path.relative(root, OUT)}\n`);
