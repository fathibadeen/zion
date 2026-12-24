#!/usr/bin/env node
/**
 * Real-browser E2E audit against the deployed production site.
 * Usage: node scripts/audit-browser.mjs [baseUrl]
 *
 * Uses a real Supabase session for fathibadeen@gmail.com (magic link generated
 * server-side with the service key; the token is never printed). Tests login,
 * workspace load, dashboard, clinic workspace, agents, integrations, navigation,
 * reload, sign-out, sign-in again, and expired-session recovery.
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
const ORG_NAME = 'عيادة النخبة الطبية';
const projectRef = new URL(process.env.VITE_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL).hostname.split('.')[0];
const STORAGE_KEY = `sb-${projectRef}-auth-token`;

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
    const fontsDir = path.join(libRoot, 'usr/share/fonts');
    if (fs.existsSync(fontsDir)) {
      const confPath = path.join(root, '.cache/pw-fonts.conf');
      fs.writeFileSync(confPath, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${fontsDir}</dir><cachedir>${path.join(root, '.cache/pw-fontcache')}</cachedir></fontconfig>`);
      process.env.FONTCONFIG_FILE = confPath;
    }
  }
} catch { /* ignore */ }

const results = [];
const pageErrors = [];
const failedRequests = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' :: ' + detail : ''}`);
}

let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, locale: 'ar-SA' });
  const page = await context.newPage();
  page.on('pageerror', (err) => pageErrors.push('pageerror: ' + String(err.message).slice(0, 240)));
  const consoleErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 240));
  });
  page.on('response', (res) => {
    // /api/livekit/agent is expected to answer 503 on the worker (voice agent runs on a separate host)
    if (res.status() >= 500 && !res.url().includes('/api/livekit/agent')) failedRequests.push(`${res.status()} ${res.url()}`);
  });

  /* ---------- 1) Login page + wrong password error ---------- */
  await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.getByRole('heading', { name: 'تسجيل الدخول' }).waitFor({ timeout: 20000 });
  record('login page renders', true, page.url());
  await page.fill('input[type="email"]', 'not-a-user@zion-audit.invalid');
  await page.fill('input[type="password"]', 'WrongPass#123');
  await page.click('button[type="submit"]');
  await page.waitForTimeout(2500);
  const errorVisible = await page.locator('text=/البريد أو كلمة المرور غير صحيحة|Invalid login credentials|تعذر تسجيل الدخول/').count();
  record('login rejects wrong credentials with a clear message', errorVisible > 0, errorVisible > 0 ? 'message shown' : 'no error message');

  /* ---------- 2) Real sign-in (email magic link -> real session in the real browser) ---------- */
  const session = await freshSession();
  await page.evaluate(({ key, value }) => window.localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(session) });
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded', timeout: 45000 });
  let workspaceLoaded = false;
  try {
    await page.getByText('لوحة التحكم').first().waitFor({ timeout: 30000 });
    workspaceLoaded = (await page.locator('text=تعذّر تحميل مساحة عملك').count()) === 0;
  } catch { /* fallthrough */ }
  const bodyText = await page.evaluate(() => document.body.innerText.slice(0, 600));
  record('workspace opens on /app (no load error)', workspaceLoaded, workspaceLoaded ? 'dashboard visible' : bodyText.replace(/\s+/g, ' ').slice(0, 180));
  record('organization name visible in shell', (await page.getByText('النخبة').count()) > 0 || (await page.getByText(ORG_NAME).count()) > 0);
  await page.screenshot({ path: path.join(root, '.cache/e2e-prod-dashboard.png'), fullPage: false });

  /* ---------- 3) Dashboard data ---------- */
  await page.waitForTimeout(1500);
  const dashHasContent = await page.evaluate(() => {
    const text = document.body.innerText;
    return /المكالمات|الوكلاء|الاستهلاك|لوحة التحكم/.test(text) && !/تعذّر|خطأ في الخادم/.test(text);
  });
  record('dashboard shows data sections without error', dashHasContent);

  /* ---------- 4) Clinic workspace ---------- */
  await page.goto(BASE + '/app/workspace', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(3500);
  const wsText = await page.evaluate(() => document.body.innerText.slice(0, 1200));
  const wsOk = !/تعذّر تحميل مساحة عملك|خطأ في الخادم|فشل الطلب/.test(wsText) && /عيادة النخبة|مساحة العمل|المواعيد|المرضى|الفروع/.test(wsText);
  record('clinic workspace loads real content', wsOk, wsText.replace(/\s+/g, ' ').slice(0, 140));
  await page.screenshot({ path: path.join(root, '.cache/e2e-prod-workspace.png'), fullPage: false });

  /* ---------- 5) Agents + Integrations ---------- */
  await page.goto(BASE + '/app/agents', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(2500);
  const agentsText = await page.evaluate(() => document.body.innerText.slice(0, 900));
  record('agents page loads', /وكلاء|الوكلاء/.test(agentsText) && !/تعذّر|خطأ في الخادم/.test(agentsText), agentsText.replace(/\s+/g, ' ').slice(0, 110));
  await page.goto(BASE + '/app/integrations', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(2500);
  const integText = await page.evaluate(() => document.body.innerText.slice(0, 900));
  record('integrations page loads', /التكاملات|تكامل/.test(integText) && !/تعذّر|خطأ في الخادم/.test(integText), integText.replace(/\s+/g, ' ').slice(0, 110));

  /* ---------- 6) Navigation across sidebar pages ---------- */
  const pages = [
    ['/app/templates', /القوالب|قوالب/],
    ['/app/calls', /المكالمات|سجل/],
    ['/app/knowledge', /معرفة|المعرفة/],
    ['/app/reports', /تقارير|الأعمال/],
    ['/app/workflows', /مسارات العمل|سير عمل/],
    ['/app/ops', /الأتمتة|العمليات/],
    ['/app/usage', /الاستهلاك|التحليلات/],
    ['/app/billing', /الفوترة|الاشتراك/],
    ['/app/settings', /الملف الشخصي|الإعدادات/],
  ];
  let navOk = 0;
  for (const [route, pattern] of pages) {
    await page.goto(BASE + route, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(1800);
    const text = await page.evaluate(() => document.body.innerText.slice(0, 1200));
    const ok = pattern.test(text) && !/تعذّر تحميل مساحة عملك|فشل الطلب|خطأ في الخادم/.test(text);
    if (ok) navOk += 1;
    if (!ok) console.log(`  page issue ${route}: ${text.replace(/\s+/g, ' ').slice(0, 140)}`);
  }
  record('all sidebar pages render without load errors', navOk === pages.length, `${navOk}/${pages.length}`);

  /* ---------- 7) Reload workspace twice ---------- */
  await page.goto(BASE + '/app/workspace', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(2200);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  const afterReload = await page.evaluate(() => document.body.innerText.slice(0, 1200));
  record('workspace survives page reload', !/تعذّر تحميل مساحة عملك|فشل الطلب/.test(afterReload) && /عيادة النخبة|مساحة العمل/.test(afterReload));

  /* ---------- 8) Sign out, then open workspace again with a fresh session ---------- */
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(2000);
  // user menu button contains the email
  await page.locator('button', { hasText: EMAIL }).first().click();
  await page.getByRole('button', { name: /تسجيل الخروج/ }).click();
  await page.waitForTimeout(2000);
  const loggedOut = await page.evaluate(() => window.location.pathname);
  record('sign out returns to login', loggedOut.startsWith('/login'), loggedOut);

  const session2 = await freshSession();
  await page.evaluate(({ key, value }) => window.localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(session2) });
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(3500);
  const afterReLogin = await page.evaluate(() => document.body.innerText.slice(0, 900));
  record('sign in again opens workspace', !/تعذّر تحميل مساحة عملك|فشل الطلب/.test(afterReLogin) && /لوحة التحكم|المكالمات/.test(afterReLogin));

  /* ---------- 9) Expired session while loading workspace ---------- */
  await page.goto(BASE + '/app/workspace', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(2000);
  await page.evaluate((key) => {
    const raw = window.localStorage.getItem(key);
    if (!raw) return;
    const s = JSON.parse(raw);
    s.access_token = 'expired.invalid.token';
    s.refresh_token = 'expired-invalid-refresh';
    s.expires_at = 1;
    window.localStorage.setItem(key, JSON.stringify(s));
  }, STORAGE_KEY);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(4500);
  const expiredState = await page.evaluate(() => ({ path: window.location.pathname, text: document.body.innerText.slice(0, 400) }));
  // Expected: app detects invalid session, signs out, shows login screen (not a stuck workspace error)
  const expiredHandled = expiredState.path.startsWith('/login') || /تسجيل الدخول/.test(expiredState.text);
  record('expired session returns to login (no stuck error screen)', expiredHandled, `${expiredState.path} :: ${expiredState.text.replace(/\s+/g, ' ').slice(0, 100)}`);

  const session3 = await freshSession();
  await page.evaluate(({ key, value }) => window.localStorage.setItem(key, value), { key: STORAGE_KEY, value: JSON.stringify(session3) });
  await page.goto(BASE + '/app', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(3000);
  const recovered = await page.evaluate(() => document.body.innerText.slice(0, 900));
  record('workspace loads again after expired session', !/تعذّر تحميل مساحة عملك|فشل الطلب/.test(recovered) && /لوحة التحكم|المكالمات/.test(recovered));

  /* ---------- 10) Agent test page + LiveKit UI degrades cleanly ---------- */
  const agentsRes = await fetch(BASE + `/api/agents?organization_id=${encodeURIComponent(ORG_ID)}`, { headers: { authorization: `Bearer ${session3.access_token}` } });
  const agentsJson = await agentsRes.json().catch(() => ({}));
  const firstAgent = Array.isArray(agentsJson.agents) ? agentsJson.agents[0] : null;
  await page.goto(BASE + '/app/agents/test' + (firstAgent ? `?id=${encodeURIComponent(firstAgent.id)}` : ''), { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(2500);
  const testText = await page.evaluate(() => document.body.innerText.slice(0, 1200));
  const testPageOk = /اختبار الوكيل/.test(testText) && !/تعذّر تحميل مساحة عملك/.test(testText);
  record('agent test page opens', testPageOk, testText.replace(/\s+/g, ' ').slice(0, 100));
  if (firstAgent) {
    const hasModes = /المحادثة النصية|المحادثة|LiveKit/.test(testText);
    record('agent test page offers text chat tab', hasModes);
    const startBtn = page.getByRole('button', { name: /بدء مكالمة LiveKit/ });
    if (await startBtn.count()) {
      await startBtn.first().click();
      await page.waitForTimeout(2500);
      const panelText = await page.evaluate(() => document.body.innerText.slice(0, 1600));
      const degradedOk = /خادماً مستقلاً|غير متاح|voice_agent_unavailable/.test(panelText) && /المحادثة النصية/.test(panelText);
      record('LiveKit call shows clear message and text fallback when voice agent is unavailable', degradedOk, panelText.replace(/\s+/g, ' ').match(/.{0,90}خادماً مستقلاً.{0,80}/)?.[0] || '');
    } else {
      record('LiveKit call button present on agent test page', false, 'button not found');
    }
  } else {
    record('agent test page shows no-agent state (no agents in clinic org)', /اختر وكيلاً|لا يوجد/.test(testText));
  }

  record('no uncaught JavaScript errors in the browser', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  record('no 5xx HTTP responses during UI run (except expected LiveKit 503)', failedRequests.length === 0, failedRequests.slice(0, 5).join(' | '));
  console.log('console errors observed (expected: wrong password 400, invalid-token 401, voice agent 503):', consoleErrors.length);
} catch (error) {
  record('browser audit completed without exception', false, String(error && error.stack || error).slice(0, 500));
} finally {
  try { if (browser) await browser.close(); } catch { /* ignore */ }
}

fs.mkdirSync(path.join(root, '.cache'), { recursive: true });
fs.writeFileSync(path.join(root, '.cache/audit-browser.json'), JSON.stringify({ base: BASE, at: new Date().toISOString(), results, pageErrors, failedRequests }, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`\nDONE browser failures=${failed} total=${results.length}`);
process.exit(failed ? 1 : 0);
