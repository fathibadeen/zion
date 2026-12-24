/**
 * اختبارات تكامل API للدفعة الثانية: مستندات المعرفة (RAG)، دعوات الفريق
 * وقبولها/رفضها، تقارير الأعمال، وحقول دورة حياة الوكيل.
 * dev-api حقيقي عبر HTTP + قاعدة Supabase وهمية — بلا لمس القاعدة الحيّة.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startMockSupabase, getFreePort } from './helpers/mock-supabase.mjs';

const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

const ORG_A = '11111111-1111-4111-8111-111111111111';
const AGENT_A = '44444444-4444-4444-8444-444444444444';
const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_MEMBER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_INV = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const USER_DECLINE = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

const NOW = new Date().toISOString();
const FUTURE = new Date(Date.now() + 7 * 86400000).toISOString();
const INVITE_TOKEN = 'invite-token-1234567890abcdef';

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
  delete process.env.RESEND_API_KEY;
  delete process.env.OPENAI_API_KEY;
  mock = await startMockSupabase({
    tokens: {
      'token-owner-a': { id: USER_A, email: 'owner-a@test.local' },
      'token-member-a': { id: USER_MEMBER, email: 'member-a@test.local' },
      'token-invitee': { id: USER_INV, email: 'invitee@test.local' },
      'token-decline': { id: USER_DECLINE, email: 'decline@test.local' },
    },
    tables: {
      organizations: [
        { id: ORG_A, name: 'عيادة النخبة', slug: 'elite', status: 'active', business_type: 'clinic', created_at: NOW },
      ],
      organization_members: [
        { id: 'm1', organization_id: ORG_A, auth_user_id: USER_A, invited_email: 'owner-a@test.local', role: 'owner', status: 'active', created_at: NOW },
        { id: 'm2', organization_id: ORG_A, auth_user_id: USER_MEMBER, invited_email: 'member-a@test.local', role: 'member', status: 'active', created_at: NOW },
        {
          id: 'm3', organization_id: ORG_A, invited_email: 'invitee@test.local', role: 'member', status: 'invited',
          invited: true, invite_token: INVITE_TOKEN, invite_expires_at: FUTURE, created_at: NOW,
        },
      ],
      users: [],
      audit_logs: [],
      platform_settings: [],
      ai_providers: [],
      knowledge_documents: [],
      knowledge_chunks: [],
      agents: [
        { id: AGENT_A, organization_id: ORG_A, name: 'وكيل العيادة', status: 'published', lifecycle_status: 'published', created_at: NOW },
      ],
      calls: [
        { id: 'c1', organization_id: ORG_A, agent_id: AGENT_A, status: 'completed', outcome: 'transferred', duration_seconds: 60, source: 'phone', started_at: NOW },
        { id: 'c2', organization_id: ORG_A, agent_id: AGENT_A, status: 'completed', outcome: 'resolved', duration_seconds: 90, source: 'phone', started_at: NOW },
        { id: 'c3', organization_id: ORG_A, agent_id: AGENT_A, status: 'completed', outcome: 'answered', duration_seconds: 30, source: 'phone', started_at: NOW },
        { id: 'c4', organization_id: ORG_A, agent_id: AGENT_A, status: 'completed', outcome: 'transferred', duration_seconds: 10, source: 'browser_test', started_at: NOW },
      ],
      clinic_appointments: [
        { id: 'ap1', organization_id: ORG_A, status: 'confirmed', starts_at: NOW, created_at: NOW },
        { id: 'ap2', organization_id: ORG_A, status: 'canceled', starts_at: NOW, created_at: NOW },
      ],
      extension_operations: [],
      usage_records: [
        { id: 'u1', organization_id: ORG_A, agent_id: AGENT_A, usage_type: 'stt_minutes', quantity: 5, estimated_cost: 0.5, created_at: NOW },
        { id: 'u2', organization_id: ORG_A, agent_id: AGENT_A, usage_type: 'llm_tokens', quantity: 1000, estimated_cost: 0.2, created_at: NOW },
        { id: 'u3', organization_id: ORG_A, agent_id: null, usage_type: 'tts_characters', quantity: 200, estimated_cost: 0.1, created_at: NOW },
      ],
      notifications: [],
      extension_settings: [],
      workflows: [],
      workflow_runs: [],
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
      const res = await fetch(base + '/api/analytics');
      if (res.status === 401) { ready = true; break; }
    } catch { /* لم يجهز بعد */ }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (!ready) throw new Error('dev-api did not start in time:\n' + apiLogs);
});

after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
  if (mock) await mock.close();
});

/* ---------------------------- مستندات المعرفة (RAG) ---------------------------- */

test('مستندات المعرفة: المصادقة والصلاحيات والرفع والقراءة والحذف', async () => {
  assert.equal((await call('GET', '/api/knowledge-documents', { orgId: ORG_A })).status, 401);
  assert.equal((await call('POST', '/api/knowledge-documents', {
    token: 'token-member-a', orgId: ORG_A, body: { title: 'x', text: 'نص طويل بما يكفي للحفظ في المقاطع' },
  })).status, 403);

  const text = 'سياسة الإلغاء: يمكن إلغاء الموعد قبل أربع ساعات بدون رسوم.\n\nالتأمين: نقبل بوبا والتعاونية مع تغطية ثمانين بالمئة.';
  const uploaded = await call('POST', '/api/knowledge-documents', {
    token: 'token-owner-a', orgId: ORG_A,
    body: { title: 'سياسة العيادة', filename: 'policy.txt', mime_type: 'text/plain', text },
  });
  assert.equal(uploaded.status, 201);
  assert.ok(uploaded.body.document.id);
  assert.ok(uploaded.body.document.chunks >= 1);
  assert.equal(uploaded.body.document.embedded, false);
  assert.equal(uploaded.body.document.embedding_status, 'pending');

  const listed = await call('GET', '/api/knowledge-documents', { token: 'token-member-a', orgId: ORG_A });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.embedding_configured, false);
  assert.ok(listed.body.documents.some((d) => d.id === uploaded.body.document.id && d.title === 'سياسة العيادة'));

  // ملف ثنائي يُرفض برسالة واضحة
  const binary = await call('POST', '/api/knowledge-documents', {
    token: 'token-owner-a', orgId: ORG_A,
    body: { filename: 'scan.pdf', mime_type: 'application/pdf', content_base64: Buffer.from([0, 1, 2, 3]).toString('base64') },
  });
  assert.equal(binary.status, 400);

  assert.equal((await call('DELETE', `/api/knowledge-documents?id=${uploaded.body.document.id}`, { token: 'token-member-a', orgId: ORG_A })).status, 403);
  const removed = await call('DELETE', `/api/knowledge-documents?id=${uploaded.body.document.id}`, { token: 'token-owner-a', orgId: ORG_A });
  assert.equal(removed.status, 200);
  assert.equal(mock.state.tables.knowledge_documents.some((d) => d.id === uploaded.body.document.id), false);
});

/* ------------------------------ دعوات الفريق ------------------------------ */

test('الفريق: إنشاء الدعوة يعيد رابط الدعوة، والبريد غير المهيأ لا يدّعي الإرسال', async () => {
  assert.equal((await call('POST', '/api/team', { token: 'token-member-a', orgId: ORG_A, body: { email: 'x@test.local' } })).status, 403);

  const invited = await call('POST', '/api/team', {
    token: 'token-owner-a', orgId: ORG_A, body: { email: 'newbie@test.local', role: 'member' },
  });
  assert.equal(invited.status, 201);
  assert.equal(invited.body.email_sent, false);
  assert.equal(invited.body.email_reason, 'not_configured');
  assert.match(invited.body.invite_url, /\/invite\?token=/);
  const token = new URL(invited.body.invite_url).searchParams.get('token');
  assert.ok(token && token.length >= 20);
  const row = mock.state.tables.organization_members.find((m) => m.invited_email === 'newbie@test.local');
  assert.equal(row.status, 'invited');
  assert.equal(row.invite_token, token);
  assert.ok(new Date(row.invite_expires_at).getTime() > Date.now());

  // المالك يرى رابط الدعوة، والعضو العادي لا يراه
  const ownerList = await call('GET', '/api/team', { token: 'token-owner-a', orgId: ORG_A });
  assert.equal(ownerList.status, 200);
  assert.equal(ownerList.body.email_configured, false);
  const ownerRow = ownerList.body.members.find((m) => m.invited_email === 'newbie@test.local');
  assert.match(ownerRow.invite_url, /\/invite\?token=/);
  const memberList = await call('GET', '/api/team', { token: 'token-member-a', orgId: ORG_A });
  const memberRow = memberList.body.members.find((m) => m.invited_email === 'newbie@test.local');
  assert.equal(memberRow.invite_url, null);
});

test('الدعوات: القراءة العامة، رفض البريد الخاطئ، القبول، ثم الرفض', async () => {
  const info = await call('GET', `/api/invitations?token=${INVITE_TOKEN}`);
  assert.equal(info.status, 200);
  assert.equal(info.body.valid, true);
  assert.equal(info.body.organization_name, 'عيادة النخبة');
  assert.equal(info.body.email, 'invitee@test.local');
  assert.equal(info.body.role, 'member');

  // بلا توكن جلسة → 401
  assert.equal((await call('POST', '/api/invitations', { body: { token: INVITE_TOKEN } })).status, 401);
  // بريد مختلف عن المدعو → 403
  const wrong = await call('POST', '/api/invitations', { token: 'token-owner-a', body: { token: INVITE_TOKEN } });
  assert.equal(wrong.status, 403);

  const accepted = await call('POST', '/api/invitations', { token: 'token-invitee', body: { token: INVITE_TOKEN } });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.ok, true);
  assert.equal(accepted.body.organization_id, ORG_A);
  const row = mock.state.tables.organization_members.find((m) => m.id === 'm3');
  assert.equal(row.status, 'active');
  assert.equal(row.auth_user_id, USER_INV);
  assert.equal(row.invite_token, null);
  assert.ok(row.accepted_at);
  // الدعوة لم تعد صالحة (التوكن يُمحى بعد القبول → 404)
  const afterAccept = await call('GET', `/api/invitations?token=${INVITE_TOKEN}`);
  assert.equal(afterAccept.status, 404);
  assert.equal((await call('POST', '/api/invitations', { token: 'token-invitee', body: { token: INVITE_TOKEN } })).status, 404);

  // دعوة ثانية ثم رفضها
  const second = await call('POST', '/api/team', { token: 'token-owner-a', orgId: ORG_A, body: { email: 'decline@test.local', role: 'admin' } });
  assert.equal(second.status, 201);
  const token2 = new URL(second.body.invite_url).searchParams.get('token');
  const declined = await call('DELETE', `/api/invitations?token=${token2}`, { token: 'token-decline' });
  assert.equal(declined.status, 200);
  const row2 = mock.state.tables.organization_members.find((m) => m.invited_email === 'decline@test.local');
  assert.equal(row2.status, 'revoked');
  assert.equal((await call('GET', `/api/invitations?token=${token2}`)).status, 404);
});

/* ------------------------------ تقارير الأعمال ------------------------------ */

test('التحليلات: التحويلات والحجوزات والتكلفة لكل وكيل من البيانات الفعلية', async () => {
  assert.equal((await call('GET', '/api/analytics', { orgId: ORG_A })).status, 401);
  const res = await call('GET', '/api/analytics?range=30d', { token: 'token-member-a', orgId: ORG_A });
  assert.equal(res.status, 200);
  assert.equal(res.body.totals.calls, 3); // مكالمة الاختبار مستثناة
  assert.equal(res.body.totals.transfers, 1);
  assert.equal(res.body.totals.transfer_rate, 33.3);
  assert.equal(res.body.totals.bookings, 1); // الملغاة مستثناة
  assert.equal(res.body.totals.cancelled_bookings, 1);
  assert.equal(res.body.totals.booking_source, 'clinic_appointments');
  assert.equal(res.body.totals.cost, 0.8);
  assert.ok(res.body.series.length >= 30);
  const today = res.body.series[res.body.series.length - 1];
  assert.equal(today.transferred, 1);
  assert.equal(today.bookings, 1);
  assert.equal(today.cost, 0.8);

  const agentRow = res.body.cost_by_agent.find((a) => a.agent_id === AGENT_A);
  assert.ok(agentRow);
  assert.equal(agentRow.calls, 3);
  assert.equal(agentRow.cost, 0.7);
  assert.equal(agentRow.cost_per_call, 0.2333);
  const unassigned = res.body.cost_by_agent.find((a) => a.agent_id === null);
  assert.ok(unassigned);
  assert.equal(unassigned.cost, 0.1);
});

/* --------------------------- دورة حياة الوكيل (API) --------------------------- */

test('الوكلاء: حفظ ساعات العمل والسلوك البديل وقواعد التصعيد عبر PUT', async () => {
  const payload = {
    working_hours: { enabled: true, timezone: 'Asia/Riyadh', days: { sun: [{ start: '09:00', end: '17:00' }], mon: [{ start: '09:00', end: '17:00' }] } },
    after_hours_behavior: { mode: 'transfer', message: 'مغلقون حالياً', transfer_to: '0555123456' },
    escalation_rules: [
      { type: 'keyword', keywords: ['مدير', 'شكوى'], action: 'transfer', message: 'أحوّلك للمدير', destination: '0555123456' },
      { type: 'repeated_failures', after_failures: 3, action: 'message', message: 'سأحوّلك لموظف' },
    ],
  };
  assert.equal((await call('PUT', `/api/agents?id=${AGENT_A}`, { token: 'token-member-a', orgId: ORG_A, body: payload })).status, 403);
  const updated = await call('PUT', `/api/agents?id=${AGENT_A}`, { token: 'token-owner-a', orgId: ORG_A, body: payload });
  assert.equal(updated.status, 200);
  const row = mock.state.tables.agents.find((a) => a.id === AGENT_A);
  assert.equal(row.working_hours.enabled, true);
  assert.equal(row.working_hours.days.sun[0].start, '09:00');
  assert.equal(row.after_hours_behavior.mode, 'transfer');
  assert.equal(row.after_hours_behavior.transfer_to, '0555123456');
  assert.equal(row.escalation_rules.length, 2);
  assert.deepEqual(row.escalation_rules[0].keywords, ['مدير', 'شكوى']);
  assert.equal(row.escalation_rules[1].after_failures, 3);

  // مسح الإعدادات بإرسال null
  const cleared = await call('PUT', `/api/agents?id=${AGENT_A}`, {
    token: 'token-owner-a', orgId: ORG_A, body: { working_hours: null, after_hours_behavior: null, escalation_rules: null },
  });
  assert.equal(cleared.status, 200);
  const clearedRow = mock.state.tables.agents.find((a) => a.id === AGENT_A);
  assert.equal(clearedRow.working_hours, null);
  assert.equal(clearedRow.after_hours_behavior, null);
  assert.equal(clearedRow.escalation_rules, null);
});
