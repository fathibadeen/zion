#!/usr/bin/env node
/**
 * نفق عام لواجهة API مع إشراف وتحديث العنوان تلقائياً.
 *
 * المزوّدات:
 *   - cloudflared (quick tunnel) — الافتراضي أولاً.
 *   - serveo (SSH) — احتياطي تلقائي إذا لم يُحلّ نطاق cloudflared في DNS.
 *     (نفق cloudflared السريع قد يُنشئ عنواناً لا يوجد له سجل DNS عام.)
 *
 * ما يفعله:
 *   1. يشغّل النفق ويقرأ عنوانه العام من مخرجات العملية.
 *   2. يتحقق أن العنوان يُحلّ في DNS قبل اعتماده (وإلا ينتقل للاحتياطي).
 *   3. يكتب العنوان في `.cache/api-origin.txt`.
 *   4. ينشر العنوان في كائن عام على Supabase Storage، فيقرأه عامل الموقع
 *      (sites.worker.js) من هناك.
 *   5. إذا سقط النفق يعيد تشغيله بتراجع تصاعدي (2s → 30s).
 *   6. `--with-api` يشغّل سيرفر الدوال (scripts/dev-api.mjs) ويراقبه أيضاً.
 *
 * التشغيل:
 *   npm run tunnel              # النفق فقط (يحتاج API يعمل مسبقاً)
 *   npm run tunnel:all          # النفق + سيرفر API
 *   node scripts/api-tunnel.mjs --provider serveo   # فرض مزوّد معيّن
 *
 * ملاحظة: هذا السكربت لا يعمل بعد توقف الآلة. عند بدء جلسة جديدة شغّله مرة أخرى.
 */
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { lookup } from 'node:dns/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

// متغيّرات البيئة قبل أي fetch (نحتاج مفتاح الخادم للنشر).
for (const file of ['.env.local', '.env']) {
  try {
    process.loadEnvFile(path.join(root, file));
  } catch {
    /* الملف غير موجود */
  }
}

const argv = process.argv.slice(2);
const hasFlag = (name) => argv.includes(`--${name}`);
const option = (name, fallback) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && argv[index + 1] ? argv[index + 1] : fallback;
};

const API_PORT = Number(option('api-port', process.env.DEV_API_PORT || 3001));
const WITH_API = hasFlag('with-api');
const PROVIDER = String(option('provider', process.env.TUNNEL_PROVIDER || 'auto')).toLowerCase();
const PUBLISH_EVERY_MS = 60 * 1000;

const cacheDir = path.join(root, '.cache');
mkdirSync(cacheDir, { recursive: true });
const originFile = path.join(cacheDir, 'api-origin.txt');
const stateFile = path.join(cacheDir, 'tunnel-state.json');

const BUCKET = process.env.API_ORIGIN_BUCKET || 'zion-runtime';
const OBJECT = process.env.API_ORIGIN_OBJECT || 'api-origin.txt';

let stopping = false;
let restarts = 0;
let currentUrl = '';
let cloudflaredBroken = false;
let providerUsed = '';
const children = new Set();

const log = (...parts) => console.log(new Date().toISOString(), '[tunnel]', ...parts);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function saveState(extra = {}) {
  const state = {
    url: currentUrl,
    provider: providerUsed,
    apiPort: API_PORT,
    restarts,
    supervisorPid: process.pid,
    updatedAt: new Date().toISOString(),
    ...extra,
  };
  try {
    writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);
  } catch {
    /* لا يهم */
  }
}

function setUrl(url) {
  if (!url || url === currentUrl) return;
  currentUrl = url;
  providerUsed = providerUsed || '';
  try {
    writeFileSync(originFile, `${url}\n`);
  } catch {
    /* لا يهم */
  }
  log('عنوان النفق:', url);
  saveState();
  publishOrigin(url);
}

function supabaseBase() {
  return (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
}

function serviceKey() {
  return process.env.SUPABASE_SERVICE_ROLE_KEY || '';
}

function authHeaders(extra = {}) {
  const key = serviceKey();
  return { apikey: key, authorization: `Bearer ${key}`, ...extra };
}

/** ينشئ الحاوية العامة مرة واحدة. 400/409 تعني أنها موجودة. */
async function ensureBucket() {
  const res = await fetch(`${supabaseBase()}/storage/v1/bucket`, {
    method: 'POST',
    headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ id: BUCKET, name: BUCKET, public: true }),
    signal: AbortSignal.timeout(15000),
  });
  if (res.ok || res.status === 400 || res.status === 409) return true;
  const text = await res.text();
  log(`⚠ تعذّر إنشاء الحاوية ${BUCKET} (HTTP ${res.status}): ${text.slice(0, 200)}`);
  return false;
}

/** ينشر عنوان النفق في الكائن العام الذي يقرأه عامل الموقع. */
async function publishOrigin(url) {
  const base = supabaseBase();
  if (!url) return false;
  if (!base || !serviceKey()) {
    log('⚠ SUPABASE_URL أو SUPABASE_SERVICE_ROLE_KEY غير موجود — لم يُنشر العنوان على الموقع');
    return false;
  }
  try {
    if (!(await ensureBucket())) return false;
    const res = await fetch(`${base}/storage/v1/object/${BUCKET}/${OBJECT}`, {
      method: 'POST',
      headers: authHeaders({
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'max-age=15',
        'x-upsert': 'true',
      }),
      body: `${url}\n`,
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const text = await res.text();
      log(`⚠ تعذّر نشر العنوان (HTTP ${res.status}): ${text.slice(0, 200)}`);
      return false;
    }
    log('✓ نُشر العنوان على الموقع:', url);
    return true;
  } catch (error) {
    log('⚠ خطأ شبكة أثناء نشر العنوان:', error.message);
    return false;
  }
}

/** يضمن وجود ملف cloudflared وينزّله إن لزم. */
async function ensureCloudflared() {
  const candidates = [
    process.env.CLOUDFLARED_BIN,
    path.join(cacheDir, 'bin', 'cloudflared'),
    '/tmp/cloudflared',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      chmodSync(candidate, 0o755);
      return candidate;
    } catch {
      /* لا صلاحية — نجرّب التالي */
    }
  }
  const dest = path.join(cacheDir, 'bin', 'cloudflared');
  mkdirSync(path.dirname(dest), { recursive: true });
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch}`;
  log('تنزيل cloudflared من', url);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`فشل تنزيل cloudflared: HTTP ${res.status}`);
  writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  chmodSync(dest, 0o755);
  return dest;
}

const URL_PATTERNS = {
  cloudflared: /https:\/\/[a-z0-9-]+\.trycloudflare\.com/,
  serveo: /https:\/\/[a-z0-9-]+\.serveousercontent\.com/,
  localhostrun: /https:\/\/[a-z0-9.-]+\.lhr\.life/,
};

let providerFailures = {};
const providerBrokenUntil = { localhostrun: 0 };

/** ينتظر ظهور العنوان في مخرجات النفق ويسجّل الأسطر. */
async function waitForUrl(child, pattern, { onLine, urlTimeoutMs = 25000, tag = '' } = {}) {
  let url = '';
  const handle = (chunk) => {
    const text = chunk.toString();
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (!/^https?:\/\//.test(trimmed)) console.log(tag ? `[${tag}] ${trimmed}` : trimmed);
      if (onLine) onLine(trimmed);
    }
    const match = text.match(pattern);
    if (match && !url) url = match[0].replace(/[.,;]+$/, '');
  };
  child.stdout.on('data', handle);
  child.stderr.on('data', handle);
  const deadline = Date.now() + urlTimeoutMs;
  while (!url && Date.now() < deadline && !stopping && child.exitCode === null) await sleep(250);
  return url;
}

/** مراقبة النفق: كشف انتهاء الجلسة (serveo) وفحص الصحة الدوري (localhost.run) لإعادة الاتصال قبل تعطّل الموقع. */
async function runSshProvider({ provider, host, tag }) {
  const child = spawn('ssh', [
    '-o', 'StrictHostKeyChecking=no',
    '-o', 'ServerAliveInterval=20',
    '-o', 'ServerAliveCountMax=3',
    '-o', 'TCPKeepAlive=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-R', `80:127.0.0.1:${API_PORT}`,
    host,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  providerUsed = provider;
  saveState();
  const killTunnel = (reason) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    log(`إعادة إنشاء نفق ${tag}: ${reason}`);
    try { child.kill('SIGTERM'); } catch { /* انتهى */ }
    const force = setTimeout(() => {
      if (child.exitCode === null) {
        log(`⚠ ${tag} لم يستجب لـSIGTERM — إنهاء قسري`);
        try { child.kill('SIGKILL'); } catch { /* انتهى */ }
      }
    }, 4000);
    force.unref();
  };
  let expired = false;
  const url = await waitForUrl(child, URL_PATTERNS[provider], {
    tag,
    onLine: (line) => {
      if (/expired|closed by remote host|session expired/i.test(line)) expired = true;
    },
  });
  if (url) setUrl(url);
  else if (!stopping) {
    log(`⚠ ${tag} لم يُنتج عنواناً — إعادة المحاولة`);
    try { child.kill('SIGTERM'); } catch { /* انتهى */ }
  }
  let fails = 0;
  let checking = false;
  const watch = setInterval(async () => {
    if (stopping) return;
    if (expired) {
      killTunnel('انتهت الجلسة');
      return;
    }
    if (provider !== 'localhostrun' || checking) return;
    // إن كان الخادم المحلي نفسه متوقفاً فالمشكلة ليست في النفق.
    let localOk = true;
    try {
      const res = await fetch(`http://127.0.0.1:${API_PORT}/api/health`, { signal: AbortSignal.timeout(5000) });
      localOk = res.ok;
    } catch { localOk = false; }
    if (!localOk) {
      log(`⚠ الخادم المحلي على ${API_PORT} لا يستجيب — لا فحص للنفق`);
      return;
    }
    if (!currentUrl || checking) return;
    checking = true;
    try {
      const res = await fetch(`${currentUrl}/api/health`, { signal: AbortSignal.timeout(10000) });
      fails = res.ok ? 0 : fails + 1;
    } catch {
      fails += 1;
    } finally { checking = false; }
    if (fails >= 2 && !stopping) {
      fails = 0;
      killTunnel('فشل فحص الصحة مرتين');
    }
  }, 10000);
  const exit = await new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  clearInterval(watch);
  children.delete(child);
  currentUrl = '';
  return exit;
}

async function runCloudflared() {
  const bin = await ensureCloudflared();
  const child = spawn(bin, ['tunnel', '--url', `http://127.0.0.1:${API_PORT}`, '--no-autoupdate'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(child);
  providerUsed = 'cloudflared';
  saveState();
  const url = await waitForUrl(child, URL_PATTERNS.cloudflared, { tag: 'cloudflared' });
  if (url) {
    try {
      const host = new URL(url).hostname;
      await lookup(host);
      setUrl(url);
    } catch {
      cloudflaredBroken = true;
      log('⚠ cloudflared: العنوان غير قابل للحل في DNS — التحويل إلى مزوّد آخر');
      try { child.kill('SIGTERM'); } catch { /* انتهى */ }
    }
  } else if (!stopping) {
    cloudflaredBroken = true;
    log('⚠ cloudflared لم يُنتج عنواناً — التحويل إلى مزوّد آخر');
    try { child.kill('SIGTERM'); } catch { /* انتهى */ }
  }
  const exit = await new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
  children.delete(child);
  currentUrl = '';
  return exit;
}

function pickProvider() {
  if (PROVIDER === 'cloudflared' || PROVIDER === 'serveo' || PROVIDER === 'localhostrun') return PROVIDER;
  // localhost.run أولاً (جلسة أطول بكثير من serveo المجهول — 10 دقائق فقط)
  if (Date.now() > providerBrokenUntil.localhostrun) return 'localhostrun';
  return 'serveo';
}

async function runTunnel() {
  let backoff = 2000;
  while (!stopping) {
    const startedAt = Date.now();
    const provider = pickProvider();
    let exit;
    try {
      if (provider === 'localhostrun') exit = await runSshProvider({ provider, host: 'nokey@localhost.run', tag: 'localhost.run' });
      else if (provider === 'serveo') exit = await runSshProvider({ provider, host: 'serveo.net', tag: 'serveo' });
      else exit = await runCloudflared();
    } catch (error) {
      log(`⚠ فشل تشغيل ${provider}: ${error.message}`);
      exit = { code: null, signal: error.message };
    }
    if (stopping) return;
    currentUrl = '';
    // فشل سريع متكرر = المزوّد غير متاح الآن — نحوّل للبديل مؤقتاً ثم نعود
    const quickFail = Date.now() - startedAt < 25_000;
    if (quickFail) {
      providerFailures[provider] = (providerFailures[provider] || 0) + 1;
      if (providerFailures[provider] >= 2) {
        providerFailures[provider] = 0;
        if (provider === 'localhostrun') providerBrokenUntil.localhostrun = Date.now() + 120_000;
        else cloudflaredBroken = true;
      }
    } else providerFailures[provider] = 0;
    saveState({ lastExit: exit.code, lastSignal: exit.signal });
    if (Date.now() - startedAt > 60_000) backoff = 2000;
    else backoff = Math.min(backoff * 2, 30000);
    restarts += 1;
    log(`${provider} توقّف (${exit.code ?? exit.signal}) — إعادة التشغيل بعد ${Math.round(backoff / 1000)}s`);
    await sleep(backoff);
  }
}

function runApi() {
  const child = spawn(process.execPath, [path.join(root, 'scripts', 'dev-api.mjs')], {
    cwd: root,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  log('شُغّل سيرفر API، pid', child.pid);
  return child;
}

async function superviseApi() {
  let backoff = 2000;
  while (!stopping) {
    const startedAt = Date.now();
    const child = runApi();
    children.add(child);
    const exit = await new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })));
    children.delete(child);
    if (stopping) return;
    if (Date.now() - startedAt > 60_000) backoff = 2000;
    else backoff = Math.min(backoff * 2, 30000);
    log(`api توقّف (${exit.code ?? exit.signal}) — إعادة التشغيل بعد ${Math.round(backoff / 1000)}s`);
    await sleep(backoff);
  }
}

async function checkApi() {
  try {
    const res = await fetch(`http://127.0.0.1:${API_PORT}/api/health`);
    const body = await res.text();
    log(`فحص API: HTTP ${res.status} ${body.slice(0, 120)}`);
    if (res.status !== 200) {
      log(`⚠ API لا يستجيب بنجاح على المنفذ ${API_PORT} — شغّله بـ npm run dev:api أو استخدم --with-api`);
    }
  } catch (error) {
    log(`⚠ لا اتصال بـ API على المنفذ ${API_PORT} (${error.message}) — شغّله بـ npm run dev:api`);
  }
}

function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  log(`إيقاف (${signal})…`);
  for (const child of children) {
    try {
      child.kill('SIGTERM');
    } catch {
      /* انتهى بالفعل */
    }
  }
  saveState({ stopped: true });
  setTimeout(() => process.exit(0), 400);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

log(`المنفذ ${API_PORT}${WITH_API ? ' + سيرفر API' : ''} — المزوّد ${PROVIDER}`);
saveState({ started: true });
await checkApi();

// إعادة نشر دورية: تغطّي فشل النشر الأول (شبكة، حاوية غير جاهزة).
setInterval(() => {
  if (currentUrl) publishOrigin(currentUrl);
}, PUBLISH_EVERY_MS).unref();

const tasks = [runTunnel()];
if (WITH_API) tasks.push(superviseApi());
await Promise.all(tasks);
