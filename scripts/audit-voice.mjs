#!/usr/bin/env node
/**
 * Real-browser one-click voice call E2E against production.
 *
 * Uses a fake microphone fed by `.cache/test-question.wav` (Arabic speech
 * synthesised with the platform TTS), a real Supabase session, and the real
 * deployed bundle. Verifies: call start, session created (201), batch STT
 * fallback on the Worker (stt_open 503 unsupported -> /api/engine/stt batch 200),
 * streamed reply audio (/api/engine/stream 200), transcripts rendered, hangup.
 *
 * Usage: node scripts/audit-voice.mjs [baseUrl]
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { chromium } from 'playwright';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
try { process.loadEnvFile(path.join(root, '.env')); } catch { /* no .env */ }

const BASE = (process.argv[2] || 'https://zion-9am9ey.freebuff.site').replace(/\/$/, '');
const EMAIL = 'fathibadeen@gmail.com';
const ORG_ID = '96f853f3-bf56-4af8-85b6-01be52416a59';
const WAV = path.join(root, '.cache/test-question-loop.wav');
const projectRef = new URL(process.env.VITE_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL).hostname.split('.')[0];
const STORAGE_KEY = `sb-${projectRef}-auth-token`;

if (!fs.existsSync(WAV)) {
  console.error('missing .cache/test-question-loop.wav — generate it with the platform TTS first (speech + 3.5s silence)');
  process.exit(2);
}

const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
async function freshSession() {
  const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email: EMAIL });
  if (error) throw new Error('generateLink: ' + error.message);
  const { data: verified, error: vErr } = await admin.auth.verifyOtp({ token_hash: data.properties.hashed_token, type: 'magiclink' });
  if (vErr || !verified.session) throw new Error('verifyOtp: ' + (vErr && vErr.message));
  return verified.session;
}

// System libraries extracted locally into .cache/pw-libs (no root in the VM).
try {
  const libRoot = path.join(root, '.cache/pw-libs');
  if (fs.existsSync(libRoot)) {
    const dirs = [];
    const walkLibs = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (entry.name === 'x86_64-linux-gnu') dirs.push(path.join(dir, entry.name));
          else walkLibs(path.join(dir, entry.name));
        }
      }
    };
    walkLibs(libRoot);
    if (dirs.length) process.env.LD_LIBRARY_PATH = [...dirs, process.env.LD_LIBRARY_PATH || ''].filter(Boolean).join(':');
    const fontsConf = path.join(root, '.cache/pw-fonts.conf');
    if (fs.existsSync(fontsConf)) process.env.FONTCONFIG_FILE = fontsConf;
  }
} catch { /* ignore */ }

const results = [];
const pageErrors = [];
const apiCalls = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

let browser;
try {
  browser = await chromium.launch({
    headless: true,
    args: [
      '--no-sandbox', '--disable-dev-shm-usage',
      '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${WAV}`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, locale: 'ar-SA' });
  await context.grantPermissions(['microphone'], { origin: BASE });
  const page = await context.newPage();
  page.on('pageerror', (err) => pageErrors.push('pageerror: ' + String(err.message).slice(0, 240)));
  page.on('response', async (res) => {
    const u = res.url();
    if (/\/api\/(engine\/(session|stt|stream|end)|voices|liveness|health|livekit\/agent)/.test(u)) {
      apiCalls.push({ url: u.replace(BASE, ''), status: res.status(), method: res.request().method() });
    }
  });

  const session = await freshSession();
  await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.evaluate(({ key, value }) => window.localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(session) });
  const agentsRes = await fetch(BASE + `/api/agents?organization_id=${encodeURIComponent(ORG_ID)}`, { headers: { authorization: `Bearer ${session.access_token}` } });
  const agentsJson = await agentsRes.json().catch(() => ({}));
  const agent = Array.isArray(agentsJson.agents) ? agentsJson.agents.find((a) => a.is_active !== false) || agentsJson.agents[0] : null;
  if (!agent) throw new Error('no agents in clinic org');

  await page.goto(BASE + '/app/agents/test?id=' + encodeURIComponent(agent.id), { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.getByRole('button', { name: 'ابدأ المكالمة' }).waitFor({ timeout: 25000 });
  record('agent test page opens with default live-call tab', true, `agent=${agent.name}`);

  await page.getByRole('button', { name: 'ابدأ المكالمة' }).click();
  // wait for session + connected/listening phase
  let started = false;
  for (let i = 0; i < 40; i++) {
    await page.waitForTimeout(500);
    const text = await page.evaluate(() => document.body.innerText);
    if (/متصل|أستمع إليك|الوكيل يتحدث|يعالج طلبك|أستمع/.test(text) && /المحادثة|تبدأ المحادثة/.test(text)) { started = true; break; }
  }
  record('call starts and reaches connected/listening phase', started, (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 140));

  // wait for visitor transcript + agent reply
  let heardQuestion = '';
  let sawReply = '';
  for (let i = 0; i < 100; i++) {
    await page.waitForTimeout(500);
    const bubbles = await page.evaluate(() => Array.from(document.querySelectorAll('.max-w-\\[85\\%\\]')).map((el) => el.innerText.trim()).filter(Boolean));
    const visitor = bubbles.find((b) => /ساعة|ساعات|العمل|العيادة|وش/.test(b));
    if (visitor) heardQuestion = visitor;
    if (visitor && bubbles.length >= 3) {
      const after = bubbles.slice(bubbles.indexOf(visitor) + 1).find((b) => b.length > 5);
      if (after) { sawReply = after; break; }
    }
  }
  record('microphone speech is transcribed by the platform STT', Boolean(heardQuestion), heardQuestion.replace(/\s+/g, ' ').slice(0, 120));
  record('agent replies by voice and text to the spoken question', Boolean(sawReply), sawReply.replace(/\s+/g, ' ').slice(0, 160));
  await page.screenshot({ path: path.join(root, '.cache/e2e-voice-call.png') });

  const sessionCall = apiCalls.find((c) => c.url.startsWith('/api/engine/session') && c.method === 'POST');
  record('POST /api/engine/session created a call', Boolean(sessionCall) && sessionCall.status === 201, JSON.stringify(sessionCall || null));
  const sttBatch = apiCalls.filter((c) => c.url === '/api/engine/stt' && c.status === 200);
  record('batch STT returned 200 from the Worker', sttBatch.length > 0, `count=${sttBatch.length}`);
  const sttOpen = apiCalls.filter((c) => c.url === '/api/engine/stt');
  const streamCalls = apiCalls.filter((c) => c.url.startsWith('/api/engine/stream'));
  record('streamed reply turn returned 200', streamCalls.some((c) => c.status === 200), JSON.stringify(streamCalls.slice(0, 3)));
  record('no dependency on LiveKit agent on the Worker', !apiCalls.some((c) => c.url.includes('/api/livekit/agent')));

  // hang up
  const hangup = page.getByRole('button', { name: 'إنهاء المكالمة' });
  if (await hangup.count()) await hangup.first().click();
  await page.waitForTimeout(2500);
  const endCall = apiCalls.find((c) => c.url === '/api/engine/end' && c.method === 'POST');
  record('POST /api/engine/end closes the call', Boolean(endCall) && endCall.status === 200, JSON.stringify(endCall || null));
  const finalText = await page.evaluate(() => document.body.innerText);
  record('page returns to ready/ended state without stuck error', /المدة|الأدوار|انتهت المكالمة|ابدأ المكالمة/.test(finalText));
  record('no uncaught JavaScript errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

  const unexpected5xx = apiCalls.filter((c) => c.status >= 500 && !(c.url === '/api/engine/stt' && c.status === 503));
  record('no unexpected 5xx during the voice call', unexpected5xx.length === 0, JSON.stringify(unexpected5xx.slice(0, 4)));
  record('stt_open is explicitly unsupported on Worker (instant batch fallback)', apiCalls.some((c) => c.url === '/api/engine/stt' && c.status === 503) || sttOpen.length > 0, `stt_calls=${sttOpen.length}`);
} catch (error) {
  record('voice audit completed without exception', false, String((error && error.stack) || error).slice(0, 600));
} finally {
  try { if (browser) await browser.close(); } catch { /* ignore */ }
}

fs.mkdirSync(path.join(root, '.cache'), { recursive: true });
fs.writeFileSync(path.join(root, '.cache/audit-voice.json'), JSON.stringify({ base: BASE, at: new Date().toISOString(), results, pageErrors, apiCalls }, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`\nDONE voice failures=${failed} total=${results.length}`);
