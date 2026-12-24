/**
 * اختبارات تكامل API (P3): سيرفر dev-api حقيقي عبر HTTP + قاعدة Supabase وهمية.
 * تغطي: المصادقة، عزل الشركات، صلاحيات الأدوار، مساحات العمل، مسارات العمل
 * (CRUD + تشغيل جاف)، إصدارات القوالب وتطبيق القالب، حد حجم الجسم (413)،
 * وسلوك الأمان عند غياب migrations (migration_required / 503).
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startMockSupabase, getFreePort } from './helpers/mock-supabase.mjs';

const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

const ORG_A = '11111111-1111-4111-8111-111111111111';
const ORG_B = '22222222-2222-4222-8222-222222222222';
const WS_A = '33333333-3333-4333-8333-333333333333';
const AGENT_A = '44444444-4444-4444-8444-444444444444';
const USER_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_MEMBER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const USER_B = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const STAFF_USER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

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
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  }).then(async (res) => ({ status: res.status, body: await res.json().catch(() => ({})) }));
}

before(async () => {
  const templateRow = {
    id: 'tpl-clinic',
    code: 'healthcare-clinic',
    sector: 'الرعاية الصحية',
    sector_en: 'healthcare',
    name_ar: 'قالب العيادات',
    tagline: 'نسخة حالية',
    vision2030_alignment: 'رعاية صحية رقمية',
    use_cases: ['حجز موعد'],
    sample_prompts: [],
    agent_config: {
      greeting: 'مرحباً بك في العيادة',
      voice_id: 'lulwa',
      system_prompt: 'أنت موظف استقبال عيادة مهني ومختصر.',
      persona_prompt: 'استقبال مهني',
      workflows: [{ id: 'wf-book', name: 'حجز موعد', steps: ['ترحيب', 'جمع الاسم', 'تأكيد الموعد'] }],
    },
    knowledge_seed: {
      profile: { clinic_name: 'عيادة تجريبية', working_hours: '9 صباحاً - 9 مساءً' },
      faqs: [{ question: 'هل تقبلون التأمين؟', answer: 'نعم، نقبل بوبا.' }],
    },
    extensions: ['booking'],
    kpis: [],
    gradient_from: '#10b981',
    gradient_to: '#0ea5e9',
    is_active: true,
    sort_order: 1,
    usage_count: 3,
    created_at: NOW,
  };
  const snapshotOf = (row) => ({
    code: row.code, sector: row.sector, sector_en: row.sector_en, name_ar: row.name_ar, tagline: row.tagline,
    vision2030_alignment: row.vision2030_alignment, use_cases: row.use_cases, sample_prompts: row.sample_prompts,
    agent_config: row.agent_config, knowledge_seed: row.knowledge_seed, extensions: row.extensions,
    kpis: row.kpis, gradient_from: row.gradient_from, gradient_to: row.gradient_to,
  });

  mock = await startMockSupabase({
    tokens: {
      'token-owner-a': { id: USER_A, email: 'owner-a@test.local' },
      'token-member-a': { id: USER_MEMBER, email: 'member-a@test.local' },
      'token-owner-b': { id: USER_B, email: 'owner-b@test.local' },
      'token-staff': { id: STAFF_USER, email: 'staff@zion.local' },
    },
    tables: {
      organizations: [
        { id: ORG_A, name: 'عيادة النخبة', slug: 'elite', status: 'active', business_type: 'clinic', plan: 'pro', created_at: NOW },
        { id: ORG_B, name: 'شركة أخرى', slug: 'other', status: 'active', business_type: 'services', plan: 'starter', created_at: NOW },
      ],
      organization_members: [
        { id: 'm1', organization_id: ORG_A, auth_user_id: USER_A, invited_email: 'owner-a@test.local', role: 'owner', status: 'active' },
        { id: 'm2', organization_id: ORG_A, auth_user_id: USER_MEMBER, invited_email: 'member-a@test.local', role: 'member', status: 'active' },
        { id: 'm3', organization_id: ORG_B, auth_user_id: USER_B, invited_email: 'owner-b@test.local', role: 'owner', status: 'active' },
      ],
      platform_staff: [
        { id: 'st1', auth_user_id: STAFF_USER, email: 'staff@zion.local', role: 'super_admin', status: 'active', mfa_enabled: false },
      ],
      platform_settings: [
        { id: 'ps1', key: 'enforce_mfa_for_admins', value: false },
      ],
      workspaces: [
        { id: WS_A, organization_id: ORG_A, name: 'الفرع الرئيسي', template_code: null, description: null, status: 'active', settings: {}, created_at: NOW },
      ],
      agents: [
        { id: AGENT_A, organization_id: ORG_A, name: 'وكيل العيادة', status: 'published', lifecycle_status: 'published', workspace_id: WS_A, created_at: NOW },
      ],
      sector_templates: [templateRow],
      template_versions: [
        { id: 'tv1', template_id: 'tpl-clinic', template_code: 'healthcare-clinic', version: 1, snapshot: snapshotOf({ ...templateRow, name_ar: 'قالب العيادات v1', tagline: 'نسخة 1' }), changelog: 'الإصدار الأول', is_current: false, published_by: 'system', published_at: NOW, created_at: NOW },
        { id: 'tv2', template_id: 'tpl-clinic', template_code: 'healthcare-clinic', version: 2, snapshot: snapshotOf({ ...templateRow, name_ar: 'قالب العيادات v2', tagline: 'نسخة 2' }), changelog: 'تحسين الترحيب', is_current: true, published_by: 'staff@zion.local', published_at: NOW, created_at: NOW },
      ],
      knowledge_documents: [],
      knowledge_chunks: [],
      extension_settings: [],
      extension_logs: [],
      workflows: [],
      workflow_runs: [],
      audit_logs: [],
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
      const res = await fetch(base + '/api/workspaces');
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

test('المصادقة: المسارات المحمية ترفض الطلب بلا توكن (401)', async () => {
  assert.equal((await call('GET', '/api/workspaces', { orgId: ORG_A })).status, 401);
  assert.equal((await call('GET', '/api/workflows', { orgId: ORG_A })).status, 401);
  assert.equal((await call('POST', '/api/sector-templates', { body: { code: 'clinic' } })).status, 401);
  assert.equal((await call('GET', '/api/workspaces', { token: 'token-invalid', orgId: ORG_A })).status, 401);
});

test('العزل بين الشركات: مالك شركة لا يصل إلى بيانات شركة أخرى (403)', async () => {
  const crossWorkspaces = await call('GET', '/api/workspaces', { token: 'token-owner-a', orgId: ORG_B });
  assert.equal(crossWorkspaces.status, 403);
  const crossWorkflows = await call('GET', '/api/workflows', { token: 'token-owner-b', orgId: ORG_A });
  assert.equal(crossWorkflows.status, 403);
  const crossCreate = await call('POST', '/api/workspaces', { token: 'token-owner-a', orgId: ORG_B, body: { name: 'تسلل' } });
  assert.equal(crossCreate.status, 403);
});

test('صلاحيات العضو: القراءة مسموحة والإنشاء ممنوع (403)', async () => {
  const list = await call('GET', '/api/workspaces', { token: 'token-member-a', orgId: ORG_A });
  assert.equal(list.status, 200);
  assert.equal(list.body.can_manage, false);
  assert.equal(list.body.migration_required, false);

  assert.equal((await call('POST', '/api/workspaces', { token: 'token-member-a', orgId: ORG_A, body: { name: 'مساحة عضو' } })).status, 403);
  assert.equal((await call('POST', '/api/workflows', {
    token: 'token-member-a', orgId: ORG_A, body: { name: 'سير عضو', definition: { steps: [{ id: 'a', type: 'end' }] } },
  })).status, 403);
  const apply = await call('POST', '/api/sector-templates', { token: 'token-member-a', orgId: ORG_A, body: { code: 'clinic' } });
  assert.equal(apply.status, 403);
});

test('مساحات العمل: إنشاء وقراءة وتعديل وأرشفة (CRUD كامل)', async () => {
  const created = await call('POST', '/api/workspaces', {
    token: 'token-owner-a', orgId: ORG_A, body: { name: 'فرع العليا', template_code: 'clinic' },
  });
  assert.equal(created.status, 201);
  const id = created.body.id;
  assert.ok(id);
  assert.equal(created.body.status, 'active');
  // توحيد رمز القالب: clinic القديم يُخزَّن بالرمز القياسي healthcare-clinic
  assert.equal(created.body.template_code, 'healthcare-clinic');

  const unknownCode = await call('POST', '/api/workspaces', {
    token: 'token-owner-a', orgId: ORG_A, body: { name: 'مساحة برمز خاطئ', template_code: 'not-a-template' },
  });
  assert.equal(unknownCode.status, 400);

  const list = await call('GET', '/api/workspaces', { token: 'token-owner-a', orgId: ORG_A });
  assert.equal(list.status, 200);
  assert.ok(list.body.workspaces.some((w) => w.id === id));
  const existing = list.body.workspaces.find((w) => w.id === WS_A);
  assert.equal(existing.agents_count, 1);

  const renamed = await call('PUT', `/api/workspaces?id=${id}`, { token: 'token-owner-a', orgId: ORG_A, body: { name: 'فرع العليا — محدث' } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.name, 'فرع العليا — محدث');

  const archived = await call('DELETE', `/api/workspaces?id=${id}`, { token: 'token-owner-a', orgId: ORG_A });
  assert.equal(archived.status, 200);
  assert.equal(archived.body.workspace.status, 'archived');

  // أرشفة ناعمة: الصف باقٍ في القائمة
  const afterArchive = await call('GET', '/api/workspaces', { token: 'token-owner-a', orgId: ORG_A });
  assert.ok(afterArchive.body.workspaces.some((w) => w.id === id && w.status === 'archived'));
});

const workflowDefinition = {
  steps: [
    { id: 's1', type: 'say', label: 'ترحيب', message: 'أهلاً {{name}}', next: 's2' },
    { id: 's2', type: 'collect', label: 'جوال', variable: 'phone', prompt: 'ما رقم جوالك؟', next: 's3' },
    { id: 's3', type: 'condition', label: 'تحقق', variable: 'phone', operator: 'exists', on_true: 's4', on_false: 's5' },
    { id: 's4', type: 'action', label: 'حجز', action: 'book_appointment', save_as: 'booking', next: 's6' },
    { id: 's5', type: 'transfer', label: 'تحويل', reason: 'رقم الجوال غير متوفر' },
    { id: 's6', type: 'end', label: 'نهاية', message: 'تم الحجز' },
  ],
};

test('مسارات العمل: تحقق التعريف + إنشاء + تشغيل جاف + تحديث + أرشفة', async () => {
  const invalid = await call('POST', '/api/workflows', {
    token: 'token-owner-a', orgId: ORG_A, body: { name: 'سير خاطئ', definition: { steps: [] } },
  });
  assert.equal(invalid.status, 400);

  const badAgent = await call('POST', '/api/workflows', {
    token: 'token-owner-a', orgId: ORG_A, body: { name: 'سير', agent_id: AGENT_A, definition: workflowDefinition },
  });
  // الوكيل يخص الشركة نفسها → يُقبل
  assert.equal(badAgent.status, 201);
  const wfId = badAgent.body.id;
  assert.equal(badAgent.body.status, 'draft');
  assert.equal(badAgent.body.trigger, 'manual');

  const crossAgent = await call('POST', '/api/workflows', {
    token: 'token-owner-b', orgId: ORG_B, body: { name: 'سير', agent_id: AGENT_A, definition: workflowDefinition },
  });
  assert.equal(crossAgent.status, 404);

  // تشغيل مكتمل
  const full = await call('POST', '/api/workflows', {
    token: 'token-owner-a', orgId: ORG_A, body: { action: 'run', id: wfId, input: { name: 'سارة', phone: '0500000000' } },
  });
  assert.equal(full.status, 200);
  assert.equal(full.body.ok, true);
  assert.equal(full.body.result.status, 'completed');
  assert.deepEqual(full.body.result.steps.map((s) => s.id), ['s1', 's2', 's3', 's4', 's6']);
  assert.equal(full.body.result.steps[0].message, 'أهلاً سارة');
  const actionStep = full.body.result.steps.find((s) => s.id === 's4');
  assert.equal(actionStep.result.simulated, true);
  assert.equal(full.body.persisted, true);
  assert.ok(full.body.run_id);

  // تشغيل ناقص → waiting
  const waiting = await call('POST', '/api/workflows', {
    token: 'token-owner-a', orgId: ORG_A, body: { action: 'run', id: wfId, input: { name: 'سارة' } },
  });
  assert.equal(waiting.status, 200);
  assert.equal(waiting.body.result.status, 'waiting');
  assert.equal(waiting.body.result.waiting_for, 'phone');

  // العضو يستطيع الاختبار أيضاً
  const memberRun = await call('POST', '/api/workflows', {
    token: 'token-member-a', orgId: ORG_A, body: { action: 'run', id: wfId, input: { name: 'عضو' } },
  });
  assert.equal(memberRun.status, 200);
  assert.equal(memberRun.body.result.status, 'waiting');

  const detail = await call('GET', `/api/workflows?id=${wfId}`, { token: 'token-owner-a', orgId: ORG_A });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.workflow.id, wfId);
  assert.equal(detail.body.runs.length, 3);

  const updated = await call('PUT', `/api/workflows?id=${wfId}`, {
    token: 'token-owner-a', orgId: ORG_A, body: { status: 'active', description: 'مسار الحجز الرئيسي' },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.status, 'active');

  const archived = await call('DELETE', `/api/workflows?id=${wfId}`, { token: 'token-owner-a', orgId: ORG_A });
  assert.equal(archived.status, 200);
  assert.equal(archived.body.workflow.status, 'archived');
});

test('إصدارات القوالب: القراءة، التطبيق بإصدار محدد، منع غير الموظف من النشر', async () => {
  const list = await call('GET', '/api/sector-templates');
  assert.equal(list.status, 200);
  const clinic = list.body.find((t) => t.code === 'healthcare-clinic');
  assert.equal(clinic.current_version, 2);

  const versions = await call('GET', '/api/sector-templates?code=healthcare-clinic&versions=1');
  assert.equal(versions.status, 200);
  assert.equal(versions.body.migration_required, false);
  assert.deepEqual(versions.body.versions.map((v) => v.version), [2, 1]);

  // الرمز القديم clinic يصل للقالب نفسه (توافق الروابط القديمة)
  const aliasVersions = await call('GET', '/api/sector-templates?code=clinic&versions=1');
  assert.equal(aliasVersions.status, 200);
  assert.equal(aliasVersions.body.code, 'healthcare-clinic');
  assert.deepEqual(aliasVersions.body.versions.map((v) => v.version), [2, 1]);
  const aliasTemplate = await call('GET', '/api/sector-templates?code=clinic');
  assert.equal(aliasTemplate.status, 200);
  assert.equal(aliasTemplate.body.code, 'healthcare-clinic');

  const v1 = await call('GET', '/api/sector-templates?code=healthcare-clinic&version=1');
  assert.equal(v1.status, 200);
  assert.equal(v1.body.snapshot.name_ar, 'قالب العيادات v1');
  assert.equal((await call('GET', '/api/sector-templates?code=healthcare-clinic&version=99')).status, 404);

  // تطبيق إصدار محدد: يستخدم لقطة v1 وينشئ مساحة عمل ووكيلاً ومعرفة ومسار عمل مسودة
  const applied = await call('POST', '/api/sector-templates', {
    token: 'token-owner-a', orgId: ORG_A, body: { code: 'clinic', template_version: 1, agent_name: 'وكيل الإصدار الأول' },
  });
  assert.equal(applied.status, 201, JSON.stringify(applied.body));
  assert.equal(applied.body.template_version, 1);
  assert.equal(applied.body.template_code, 'healthcare-clinic');
  assert.equal(applied.body.agent_name, 'وكيل الإصدار الأول');
  assert.equal(applied.body.workflows_created, 1);
  assert.ok(applied.body.workspace_id);

  const createdAgentId = applied.body.agent_id;
  const agentRow = mock.state.tables.agents.find((a) => a.id === createdAgentId);
  assert.equal(agentRow.description, 'نسخة 1');
  assert.equal(agentRow.workspace_id, applied.body.workspace_id);
  assert.equal(agentRow.language, 'ar');
  const wsRow = mock.state.tables.workspaces.find((w) => w.id === applied.body.workspace_id);
  assert.equal(wsRow.settings.template_version, 1);
  assert.equal(wsRow.template_code, 'healthcare-clinic');
  assert.equal(wsRow.settings.template_code, 'healthcare-clinic');

  const seededWorkflow = mock.state.tables.workflows.find((w) => w.agent_id === createdAgentId);
  assert.equal(seededWorkflow.status, 'draft');
  assert.equal(seededWorkflow.name, 'حجز موعد');
  assert.equal(seededWorkflow.definition.steps.at(-1).type, 'end');

  const docs = mock.state.tables.knowledge_documents.filter((d) => d.agent_id === createdAgentId);
  assert.equal(docs.length, 2);
  assert.ok(mock.state.tables.knowledge_chunks.some((c) => c.answer?.includes('بوبا')));

  // إصدار غير موجود → 404
  const missing = await call('POST', '/api/sector-templates', {
    token: 'token-owner-a', orgId: ORG_A, body: { code: 'clinic', template_version: 99 },
  });
  assert.equal(missing.status, 404);

  // تطبيق بلا إصدار محدد: المحتوى الحالي للقالب + رقم آخر إصدار حالٍ
  const appliedCurrent = await call('POST', '/api/sector-templates', {
    token: 'token-owner-a', orgId: ORG_A, body: { code: 'clinic', agent_name: 'وكيل الحالي' },
  });
  assert.equal(appliedCurrent.status, 201, JSON.stringify(appliedCurrent.body));
  assert.equal(appliedCurrent.body.template_version, 2);
  const currentAgent = mock.state.tables.agents.find((a) => a.id === appliedCurrent.body.agent_id);
  assert.equal(currentAgent.description, 'نسخة حالية');

  // النشر للإدارة فقط
  const forbiddenPublish = await call('POST', '/api/sector-templates', {
    token: 'token-owner-a', orgId: ORG_A, body: { action: 'publish_version', code: 'clinic' },
  });
  assert.equal(forbiddenPublish.status, 403);

  const published = await call('POST', '/api/sector-templates', {
    token: 'token-staff', body: { action: 'publish_version', code: 'clinic', changelog: 'إصدار جديد' },
  });
  assert.equal(published.status, 201, JSON.stringify(published.body));
  assert.equal(published.body.version, 3);
  assert.equal(published.body.template_code, 'healthcare-clinic');
  assert.equal(mock.state.tables.template_versions.filter((v) => v.template_code === 'healthcare-clinic' && v.is_current).length, 1);

  const restored = await call('POST', '/api/sector-templates', {
    token: 'token-staff', body: { action: 'restore_version', code: 'clinic', version: 1 },
  });
  assert.equal(restored.status, 201, JSON.stringify(restored.body));
  assert.equal(restored.body.version, 4);
  const tplRow = mock.state.tables.sector_templates.find((t) => t.code === 'healthcare-clinic');
  assert.equal(tplRow.name_ar, 'قالب العيادات v1');
});

test('حد حجم الجسم: طلب عادي أكبر من 1MB يُرفض بـ413', async () => {
  const big = await call('POST', '/api/workspaces', {
    token: 'token-owner-a', orgId: ORG_A, body: { name: 'x'.repeat(1_200_000) },
  });
  assert.equal(big.status, 413);
});

test('قاعدة بلا migrations: قراءة migration_required والكتابة 503 لا 500', async () => {
  mock.state.missingTables = new Set(['workflows', 'workflow_runs']);
  try {
    const list = await call('GET', '/api/workflows', { token: 'token-owner-a', orgId: ORG_A });
    assert.equal(list.status, 200);
    assert.equal(list.body.migration_required, true);
    assert.deepEqual(list.body.workflows, []);

    const create = await call('POST', '/api/workflows', {
      token: 'token-owner-a', orgId: ORG_A, body: { name: 'سير', definition: { steps: [{ id: 'a', type: 'end' }] } },
    });
    assert.equal(create.status, 503);
    assert.match(create.body.error, /0016/);
  } finally {
    mock.state.missingTables = new Set();
  }

  mock.state.missingTables = new Set(['template_versions']);
  try {
    const list = await call('GET', '/api/sector-templates');
    assert.equal(list.status, 200);
    assert.equal(list.body.find((t) => t.code === 'healthcare-clinic').current_version, null);

    const versions = await call('GET', '/api/sector-templates?code=healthcare-clinic&versions=1');
    assert.equal(versions.status, 200);
    assert.equal(versions.body.migration_required, true);

    const apply = await call('POST', '/api/sector-templates', {
      token: 'token-owner-a', orgId: ORG_A, body: { code: 'healthcare-clinic', agent_name: 'وكيل بلا إصدارات' },
    });
    assert.equal(apply.status, 201, JSON.stringify(apply.body));
    assert.equal(apply.body.template_version, null);
  } finally {
    mock.state.missingTables = new Set();
  }
});
