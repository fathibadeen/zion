/**
 * اختبار تكامل: ربط معالج إعداد العيادة بدورة حياة الوكيل.
 * يتحقق أن المعالج:
 *  - يربط العيادة بوكيل العيادة تلقائياً (من إعداد إضافة clinic) إن لم تكن مربوطة،
 *  - يعيد إعدادات دورة حياة الوكيل عند القراءة (GET view=wizard)،
 *  - يحفظ working_hours/after_hours_behavior/escalation_rules على الوكيل عبر POST view=wizard.
 * dev-api حقيقي عبر HTTP + قاعدة Supabase وهمية — بلا لمس القاعدة الحيّة.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startMockSupabase, getFreePort } from './helpers/mock-supabase.mjs';

const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

const ORG = '11111111-1111-4111-8111-111111111111';
const AGENT = '44444444-4444-4444-8444-444444444444';
const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CLINIC = '55555555-5555-4555-8555-555555555555';
const NOW = new Date().toISOString();

let mock;
let child;
let base;
let apiLogs = '';

function call(method, pathname, { token, orgId, body } = {}) {
  let url = base + pathname;
  if (orgId) url += (pathname.includes('?') ? '&' : '?') + 'organization_id=' + encodeURIComponent(orgId);
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) }));
}

before(async () => {
  mock = await startMockSupabase({
    tokens: { 'token-owner': { id: USER, email: 'owner@test.local' } },
    tables: {
      organizations: [{ id: ORG, name: 'عيادة', slug: 'clinic', status: 'active', created_at: NOW }],
      organization_members: [
        { id: 'm1', organization_id: ORG, auth_user_id: USER, invited_email: 'owner@test.local', role: 'owner', status: 'active', created_at: NOW },
      ],
      users: [],
      audit_logs: [],
      platform_settings: [],
      ai_providers: [],
      agents: [
        { id: AGENT, organization_id: ORG, name: 'موظف استقبال العيادة', status: 'published', working_hours: null, after_hours_behavior: null, escalation_rules: null, created_at: NOW },
      ],
      extension_settings: [
        { id: 'ext1', organization_id: ORG, extension_code: 'clinic', agent_id: AGENT, status: 'enabled', permissions: [], config: {}, created_at: NOW },
      ],
      workspaces: [],
      clinics: [
        { id: CLINIC, organization_id: ORG, agent_id: null, name: 'عيادة الرياض', permissions: {}, setup_step: 5, setup_completed: false, created_at: NOW },
      ],
      clinic_branches: [],
      clinic_doctors: [],
      clinic_services: [],
      clinic_insurers: [],
      knowledge_documents: [],
      knowledge_chunks: [],
    },
  });

  const port = await getFreePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['scripts/dev-api.mjs'], {
    cwd: root,
    env: {
      ...process.env,
      DEV_API_SKIP_ENV: '1',
      DEV_API_PORT: String(port),
      DEV_API_HOST: '127.0.0.1',
      NEXT_PUBLIC_SUPABASE_URL: mock.url,
      SUPABASE_URL: mock.url,
      SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => { apiLogs += chunk.toString(); });
  child.stderr.on('data', (chunk) => { apiLogs += chunk.toString(); });

  const deadline = Date.now() + 15_000;
  let ready = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('dev-api exited early:\n' + apiLogs);
    try {
      const res = await fetch(base + '/api/clinic?view=wizard');
      if (res.status === 401) { ready = true; break; }
    } catch { /* لم يجهز بعد */ }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (!ready) throw new Error('dev-api did not start in time:\n' + apiLogs);
});

after(async () => {
  if (child && child.exitCode === null) {
    child.kill();
    await new Promise((resolve) => child.once('exit', resolve));
  }
  if (mock) await mock.close();
});

test('المعالج: قراءة العيادة تعيد إعدادات دورة حياة الوكيل المرتبط', async () => {
  // نربط العيادة أولاً بحفظ خطوة عادية (بلا agent_lifecycle) — الربط التلقائي بالوكيل
  const saveProfile = await call('POST', '/api/clinic?view=wizard', {
    token: 'token-owner', orgId: ORG,
    body: { step: 5, clinic_id: CLINIC, organization_id: ORG },
  });
  assert.equal(saveProfile.status, 200, JSON.stringify(saveProfile.body));
  assert.equal(saveProfile.body.agent_id, AGENT);

  const clinicRow = mock.state.tables.clinics.find((c) => c.id === CLINIC);
  assert.equal(clinicRow.agent_id, AGENT);

  const read = await call('GET', '/api/clinic?view=wizard&clinic_id=' + CLINIC, { token: 'token-owner', orgId: ORG });
  assert.equal(read.status, 200);
  assert.equal(read.body.agent?.id, AGENT);
  assert.equal(read.body.agent?.name, 'موظف استقبال العيادة');
});

test('المعالج: حفظ خطوة 6 يحفظ دورة حياة الوكيل على الوكيل المرتبط', async () => {
  const res = await call('POST', '/api/clinic?view=wizard', {
    token: 'token-owner', orgId: ORG,
    body: {
      step: 6, clinic_id: CLINIC, organization_id: ORG,
      permissions: { create_appointment: false, human_handoff: true },
      agent_lifecycle: {
        working_hours: { enabled: true, timezone: 'Asia/Riyadh', days: { sun: [{ start: '09:00', end: '17:00' }], mon: [{ from: '10:00', to: '18:00' }] } },
        after_hours_behavior: { mode: 'message', message: 'العيادة مغلقة الآن — نعود صباحاً', transfer_to: '0555123456' },
        escalation_rules: [
          { type: 'keyword', keywords: 'شكوى، مدير', action: 'transfer', message: 'سأحوّلك لموظف المسؤول', destination: '0555000111' },
          { type: 'repeated_failures', after_failures: 3, action: 'message', message: 'لم أفهم — سأحوّلك' },
        ],
      },
    },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.agent_id, AGENT);

  const agent = mock.state.tables.agents.find((a) => a.id === AGENT);
  assert.equal(agent.working_hours.enabled, true);
  assert.equal(agent.working_hours.timezone, 'Asia/Riyadh');
  assert.deepEqual(agent.working_hours.days.sun, [{ start: '09:00', end: '17:00' }]);
  assert.deepEqual(agent.working_hours.days.mon, [{ start: '10:00', end: '18:00' }]);
  assert.equal(agent.after_hours_behavior.mode, 'message');
  assert.equal(agent.after_hours_behavior.message, 'العيادة مغلقة الآن — نعود صباحاً');
  assert.equal(agent.after_hours_behavior.transfer_to, '0555123456');
  assert.equal(agent.escalation_rules.length, 2);
  assert.deepEqual(agent.escalation_rules[0].keywords, ['شكوى', 'مدير']);
  assert.equal(agent.escalation_rules[0].action, 'transfer');
  assert.equal(agent.escalation_rules[0].destination, '0555000111');
  assert.equal(agent.escalation_rules[1].type, 'repeated_failures');
  assert.equal(agent.escalation_rules[1].after_failures, 3);

  const clinicRow = mock.state.tables.clinics.find((c) => c.id === CLINIC);
  assert.equal(clinicRow.permissions.create_appointment, false);
  assert.equal(clinicRow.permissions.human_handoff, true);

  // القراءة التالية تعكس الإعداد المحفوظ (استكمال المعالج من نفس الموضع)
  const read = await call('GET', '/api/clinic?view=wizard&clinic_id=' + CLINIC, { token: 'token-owner', orgId: ORG });
  assert.equal(read.body.agent.working_hours.enabled, true);
  assert.equal(read.body.agent.after_hours_behavior.mode, 'message');
  assert.equal(read.body.agent.escalation_rules.length, 2);
});

test('المعالج: تطبيع المدخلات غير الصالحة في دورة الحياة قبل الحفظ', async () => {
  const res = await call('POST', '/api/clinic?view=wizard', {
    token: 'token-owner', orgId: ORG,
    body: {
      step: 6, clinic_id: CLINIC, organization_id: ORG,
      permissions: { human_handoff: true },
      agent_lifecycle: {
        working_hours: { enabled: true, timezone: 'Asia/Riyadh', days: { sun: [{ start: '20:00', end: '08:00' }] } },
        after_hours_behavior: { mode: 'not-a-mode', message: 'x' },
        escalation_rules: [{ type: 'keyword', keywords: '   ', action: 'transfer' }, { type: 'intent', intents: 'complaint, transfer', action: 'message' }],
      },
    },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const agent = mock.state.tables.agents.find((a) => a.id === AGENT);
  // نطاق مقلوب (نهايته قبل بدايته) يُستبعد
  assert.deepEqual(agent.working_hours.days.sun, []);
  assert.equal(agent.after_hours_behavior.mode, 'normal');
  assert.equal(agent.escalation_rules.length, 1);
  assert.equal(agent.escalation_rules[0].type, 'intent');
  assert.deepEqual(agent.escalation_rules[0].intents, ['complaint', 'transfer']);
});
