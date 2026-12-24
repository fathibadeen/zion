/**
 * اختبار E2E للواجهة (P3): Vite حقيقي + متصفح Chromium + شبكة API مُحاكاة في المتصفح.
 *
 * يتحقق من:
 *  1) صفحة مسارات العمل: إنشاء سير عمل من المحرر، تشغيل اختبار جاف، ورؤية أثر الخطوات، ثم الأرشفة.
 *  2) صفحة القوالب: ظهور شارة الإصدار (v2)، واختيار إصدار v1 في نافذة التطبيق ثم نجاح التطبيق.
 *
 * التشغيل: npm run test:e2e  (يتطلب تثبيت متصفح Playwright مرة واحدة: npx playwright install chromium)
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
try { process.loadEnvFile(path.join(root, '.env')); } catch { /* بيئة بلا .env */ }

// مكتبات نظام مستخرجة محلياً (اختياري): إن وُجدت في .cache/pw-libs نضيفها لمسار المكتبات.
// على جهاز فيه اعتماديات Chromium مثبتة (npx playwright install-deps chromium) لا يلزم شيء.
try {
  const libRoot = path.join(root, '.cache/pw-libs');
  if (fs.existsSync(libRoot)) {
    const dirs = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (entry.name === 'x86_64-linux-gnu') dirs.push(path.join(dir, entry.name));
          else walk(path.join(dir, entry.name));
        }
      }
    };
    walk(libRoot);
    if (dirs.length) process.env.LD_LIBRARY_PATH = [...dirs, process.env.LD_LIBRARY_PATH || ''].filter(Boolean).join(':');
  }
} catch { /* تجاهل */ }

const projectRef = (() => {
  const raw = process.env.VITE_SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  try { return new URL(raw).hostname.split('.')[0]; } catch { return 'local'; }
})();

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const NOW = new Date().toISOString();

function freePort() {
  return new Promise((resolve, reject) => {
    import('node:net').then(({ createServer }) => {
      const probe = createServer();
      probe.on('error', reject);
      probe.listen(0, '127.0.0.1', () => {
        const { port } = probe.address();
        probe.close(() => resolve(port));
      });
    }).catch(reject);
  });
}

async function waitForServer(url, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch (error) { lastError = error; }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Vite لم يبدأ خلال ${timeoutMs}ms: ${lastError && lastError.message}`);
}

// إعداد Vite للاختبار — يُولّد عند الحاجة لأن .cache مستثنى من نقاط الحفظ.
fs.mkdirSync(path.join(root, '.cache'), { recursive: true });
const previewConfigPath = path.join(root, '.cache/vite.preview.config.mts');
if (!fs.existsSync(previewConfigPath)) {
  fs.writeFileSync(previewConfigPath, [
    "import { defineConfig } from 'vite'",
    "import react from '@vitejs/plugin-react'",
    "import tailwindcss from '@tailwindcss/vite'",
    "export default defineConfig({ plugins: [react(), tailwindcss()], envPrefix: ['VITE_', 'NEXT_PUBLIC_'] })",
    "",
  ].join('\n'));
}

const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const vite = spawn(process.execPath, [
  'node_modules/vite/bin/vite.js', '--config', '.cache/vite.preview.config.mts',
  '--host', '127.0.0.1', '--port', String(port), '--strictPort',
], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
let viteLogs = '';
vite.stdout.on('data', (c) => { viteLogs += c.toString(); });
vite.stderr.on('data', (c) => { viteLogs += c.toString(); });

const store = { workflows: [], runs: [] };
let browser;
let exitCode = 0;

try {
  await waitForServer(origin + '/');

  // خطوط محلية إن وُجدت مع مكتبات .cache/pw-libs (بيئة بلا خطوط نظام)
  const launchEnv = { ...process.env };
  const fontsDir = path.join(root, '.cache/pw-libs/usr/share/fonts');
  if (fs.existsSync(fontsDir)) {
    const confPath = path.join(root, '.cache/pw-fonts.conf');
    fs.writeFileSync(confPath, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${fontsDir}</dir><cachedir>${path.join(root, '.cache/pw-fontcache')}</cachedir></fontconfig>`);
    launchEnv.FONTCONFIG_FILE = confPath;
  }
  browser = await chromium.launch({ headless: true, env: launchEnv });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 } });

  const session = {
    access_token: 'e2e-access-token',
    refresh_token: 'e2e-refresh-token',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 86_400,
    user: {
      id: 'e2e-user-id', aud: 'authenticated', role: 'authenticated', email: 'e2e@zion.local',
      email_confirmed_at: NOW, confirmed_at: NOW, last_sign_in_at: NOW,
      app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: { full_name: 'مستخدم E2E' },
      identities: [], created_at: NOW, updated_at: NOW, is_anonymous: false,
    },
  };
  await context.addInitScript(({ key, value }) => {
    try { window.localStorage.setItem(key, value); } catch { /* ignore */ }
  }, { key: `sb-${projectRef}-auth-token`, value: JSON.stringify(session) });

  const templateFixture = {
    id: 'tpl-1', code: 'clinic', sector: 'الرعاية الصحية', sector_en: 'healthcare',
    name_ar: 'قالب العيادات', tagline: 'حجز المواعيد والرد على استفسارات المرضى',
    vision2030_alignment: 'رعاية صحية رقمية', use_cases: ['حجز موعد', 'الرد على الأسئلة'],
    extensions: ['booking'], kpis: [{ label: 'مكالمات', value: '24/7' }],
    gradient_from: '#10b981', gradient_to: '#0ea5e9', usage_count: 5, current_version: 2,
    agent_config: { greeting: 'مرحباً بك', persona_prompt: 'استقبال مهني', workflows: [{ id: 'w1', name: 'حجز موعد', steps: ['ترحيب', 'جمع الاسم'] }] },
    knowledge_seed: { profile: {}, faqs: [] },
  };
  const versionsFixture = [
    { version: 2, is_current: true, changelog: 'تحسين الترحيب', published_at: NOW },
    { version: 1, is_current: false, changelog: 'الإصدار الأول', published_at: NOW },
  ];

  function simulateRun(workflow, input) {
    const steps = workflow?.definition?.steps || [];
    const byId = new Map(steps.map((s) => [s.id, s]));
    const vars = { ...(input || {}) };
    const trace = [];
    let status = 'completed';
    let output = null;
    let waitingFor = null;
    let cur = steps[0];
    let guard = 0;
    while (cur && guard++ < 100) {
      const entry = { id: cur.id, type: cur.type, label: cur.label || null };
      if (cur.type === 'say') {
        entry.message = String(cur.message || '').replace(/\{\{\s*([\w.\-]+)\s*\}\}/g, (_, k) => (vars[k] ?? ''));
        trace.push(entry); cur = cur.next ? byId.get(cur.next) : null; continue;
      }
      if (cur.type === 'collect') {
        if (vars[cur.variable] == null || String(vars[cur.variable]).trim() === '') {
          entry.prompt = cur.prompt || ''; entry.waiting_for = cur.variable; trace.push(entry);
          status = 'waiting'; waitingFor = cur.variable; break;
        }
        entry.value = String(vars[cur.variable]); trace.push(entry); cur = cur.next ? byId.get(cur.next) : null; continue;
      }
      if (cur.type === 'condition') {
        trace.push(entry);
        cur = cur.on_true ? byId.get(cur.on_true) : null; continue;
      }
      if (cur.type === 'action') {
        entry.action = cur.action; entry.result = { simulated: true, ok: true, action: cur.action };
        trace.push(entry); cur = cur.next ? byId.get(cur.next) : null; continue;
      }
      if (cur.type === 'transfer') {
        entry.reason = cur.reason || ''; trace.push(entry); status = 'transferred'; break;
      }
      entry.message = cur.message || ''; trace.push(entry);
      output = { message: entry.message || null, outcome: cur.outcome || 'completed' }; break;
    }
    return { ok: true, result: { status, steps: trace, output, waiting_for: waitingFor }, run_id: 'run-e2e', persisted: true };
  }

  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const json = (status, payload) => route.fulfill({ status, contentType: 'application/json; charset=utf-8', body: JSON.stringify(payload) });

    if (url.pathname === '/auth/v1/user') return json(200, session.user);
    if (url.pathname === '/auth/v1/token') return json(200, session);
    if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, body: '' });
    if (url.pathname.startsWith('/auth/v1/')) return json(200, {});

    if (!url.pathname.startsWith('/api/')) return route.continue();
    const method = request.method();
    let body = {};
    try { body = request.postDataJSON() || {}; } catch { /* لا جسم */ }

    if (url.pathname === '/api/me' && method === 'GET') {
      return json(200, {
        user: { id: 'u1', auth_user_id: 'e2e-user-id', email: 'e2e@zion.local', full_name: 'مستخدم E2E', avatar_url: null, locale: 'ar' },
        organizations: [{ id: ORG_ID, name: 'عيادة الاختبار', slug: 'e2e', status: 'active', business_type: 'clinic', plan: 'pro', created_at: NOW, role: 'owner', membership_status: 'active' }],
      });
    }
    if (url.pathname === '/api/engine/status') return json(200, { engine: { mode: 'simulation' }, health: {} });
    if (url.pathname === '/api/extensions') return json(200, { enabled: [], total_enabled: 0, my_role: 'owner' });
    if (url.pathname === '/api/agents' && method === 'GET') return json(200, { agents: [], available_voices: [] });

    if (url.pathname === '/api/workspaces' && method === 'GET') {
      return json(200, {
        workspaces: [{ id: 'ws-1', name: 'الفرع الرئيسي', template_code: 'clinic', description: null, status: 'active', agents_count: 1, settings: { template_version: 2 }, created_at: NOW }],
        migration_required: false, can_manage: true, my_role: 'owner',
      });
    }

    if (url.pathname === '/api/workflows') {
      if (method === 'GET') {
        const id = url.searchParams.get('id');
        if (id) {
          const workflow = store.workflows.find((w) => w.id === id) || null;
          return json(200, { workflow, runs: store.runs.filter((r) => r.workflow_id === id), migration_required: false, can_manage: true, my_role: 'owner' });
        }
        return json(200, { workflows: store.workflows, runs: store.runs, migration_required: false, can_manage: true, my_role: 'owner' });
      }
      if (method === 'POST' && body.action === 'run') {
        const wf = store.workflows.find((w) => w.id === body.id);
        if (!wf) return json(404, { error: 'سير العمل غير موجود' });
        const outcome = simulateRun(wf, body.input);
        store.runs.unshift({
          id: 'run-' + Date.now(), workflow_id: wf.id, status: outcome.result.status, trigger: 'test',
          is_test: true, steps: outcome.result.steps, input: body.input || {}, output: outcome.result.output,
          error: null, duration_ms: 5, started_at: NOW,
        });
        return json(200, outcome);
      }
      if (method === 'POST') {
        const row = {
          id: 'wf-' + (store.workflows.length + 1), name: body.name, description: body.description || null,
          trigger: body.trigger || 'manual', status: body.status || 'draft', agent_id: body.agent_id || null,
          workspace_id: null, definition: body.definition, created_by: 'e2e@zion.local', created_at: NOW,
        };
        store.workflows.unshift(row);
        return json(201, row);
      }
      if (method === 'PUT') {
        const id = url.searchParams.get('id');
        const wf = store.workflows.find((w) => w.id === id);
        if (!wf) return json(404, { error: 'غير موجود' });
        Object.assign(wf, body, { updated_at: NOW });
        return json(200, wf);
      }
      if (method === 'DELETE') {
        const id = url.searchParams.get('id');
        const wf = store.workflows.find((w) => w.id === id);
        if (!wf) return json(404, { error: 'غير موجود' });
        wf.status = 'archived';
        return json(200, { ok: true, workflow: wf });
      }
    }

    if (url.pathname === '/api/sector-templates') {
      if (method === 'GET') {
        const code = url.searchParams.get('code');
        if (code && url.searchParams.get('versions')) {
          return json(200, { code, versions: versionsFixture, migration_required: false });
        }
        return json(200, [templateFixture]);
      }
      if (method === 'POST') {
        return json(201, {
          ok: true, agent_id: 'agent-e2e', agent_name: body.agent_name || templateFixture.name_ar,
          workspace_id: 'ws-e2e', template_code: body.code, template_version: body.template_version ?? 2,
          template_name: templateFixture.name_ar, extensions_activated: ['booking'], knowledge_documents: 2,
          workflows_created: 1, next_steps: ['راجع الوكيل من /app/agents', 'اختبر الوكيل قبل النشر'],
        });
      }
    }

    return json(200, {});
  });

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push('pageerror: ' + err.message.slice(0, 240)));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push('console: ' + msg.text().slice(0, 240)); });

  /* ---------------- 1) مسارات العمل: إنشاء + اختبار + أرشفة ---------------- */
  await page.goto(origin + '/app/workflows', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'سير عمل جديد' }).waitFor({ timeout: 25_000 });
  await page.getByText('لا توجد مسارات عمل بعد').first().waitFor({ timeout: 10_000 });

  await page.getByRole('button', { name: 'سير عمل جديد' }).click();
  await page.getByPlaceholder('مثال: حجز موعد جديد').fill('حجز موعد E2E');
  await page.locator('input[placeholder^="اسم الخطوة"]').first().fill('ترحيب');
  await page.locator('input[placeholder^="النص:"]').first().fill('أهلاً {{name}}');
  await page.getByRole('button', { name: 'إنشاء سير العمل' }).click();
  await page.getByText('حجز موعد E2E').first().waitFor({ timeout: 10_000 });
  assert.equal(store.workflows.length, 1, 'سير العمل لم يُنشأ عبر الـAPI');
  assert.equal(store.workflows[0].definition.steps[0].message, 'أهلاً {{name}}');

  await page.getByRole('button', { name: 'اختبار' }).first().click();
  await page.locator('textarea').fill('{"name":"سارة"}');
  await page.getByRole('button', { name: 'تشغيل الاختبار' }).click();
  await page.getByText('اكتمل التنفيذ').waitFor({ timeout: 10_000 });
  await page.getByText('أهلاً سارة').waitFor({ timeout: 10_000 });
  await page.screenshot({ path: path.join(root, '.cache/e2e-workflows.png'), fullPage: true });

  await page.getByRole('button', { name: 'إغلاق' }).click();
  await page.getByRole('button', { name: 'أرشفة' }).first().click();
  await page.getByText('مؤرشف').first().waitFor({ timeout: 10_000 });
  assert.equal(store.workflows[0].status, 'archived');

  /* ---------------- 2) القوالب: شارة الإصدار + تطبيق v1 ---------------- */
  await page.goto(origin + '/app/templates', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /إعداد وتطبيق القالب/ }).first().waitFor({ timeout: 25_000 });
  await page.getByText('مساحات العمل').first().waitFor({ timeout: 10_000 });
  await page.getByText('v2').first().waitFor({ timeout: 10_000 });
  await page.getByText('الفرع الرئيسي').first().waitFor({ timeout: 10_000 });

  await page.getByRole('button', { name: /إعداد وتطبيق القالب/ }).first().click();
  const versionSelect = page.locator('select').filter({ has: page.locator('option', { hasText: 'v1' }) }).first();
  await versionSelect.waitFor({ timeout: 10_000 });
  await versionSelect.selectOption('1');
  await page.getByText(/ملاحظات الإصدار: الإصدار الأول/).waitFor({ timeout: 10_000 });
  await page.getByRole('button', { name: 'تطبيق الآن' }).click();
  await page.getByText(/تم تطبيق القالب/).waitFor({ timeout: 10_000 });
  await page.getByText(/الإصدار v1/).waitFor({ timeout: 10_000 });
  await page.screenshot({ path: path.join(root, '.cache/e2e-templates.png'), fullPage: true });

  const relevantErrors = errors.filter((e) => !/favicon|ERR_ABORTED/.test(e));
  assert.deepEqual(relevantErrors, [], 'أخطاء في المتصفح: ' + relevantErrors.join('\n'));
  console.log('E2E OK: مسارات العمل (إنشاء + اختبار + أرشفة) والقوالب (إصدار v1) نجحت في المتصفح.');
} catch (error) {
  exitCode = 1;
  console.error('E2E FAILED:', error && error.stack ? error.stack : error);
  if (viteLogs) console.error('--- Vite logs ---\n' + viteLogs.slice(-2000));
} finally {
  try { if (browser) await browser.close(); } catch { /* ignore */ }
  if (vite.exitCode === null) {
    vite.kill('SIGTERM');
    await new Promise((resolve) => { vite.once('exit', resolve); setTimeout(resolve, 3000); });
  }
  fs.mkdirSync(path.join(root, '.cache'), { recursive: true });
}
process.exit(exitCode);
