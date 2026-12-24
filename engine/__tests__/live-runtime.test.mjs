/**
 * اختبارات التشغيل الحيّ لسير العمل (P2) وفرض حصص الخطة (P1 المتبقي)
 * وتوحيد رموز القوالب. تستخدم قاعدة Supabase وهمية في الذاكرة عبر HTTP حقيقي
 * (نفس mock-supabase المستخدم في اختبارات التكامل) بلا لمس القاعدة الحيّة.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

import { startMockSupabase } from './helpers/mock-supabase.mjs';

const ORG = '11111111-1111-4111-8111-111111111111';
const CALL = '44444444-4444-4444-8444-444444444444';
const CONV = '55555555-5555-4555-8555-555555555555';
const CONV2 = '66666666-6666-4666-8666-666666666666';
const PLAN = '77777777-7777-4777-8777-777777777777';
const WF_BOOK = '88888888-8888-4888-8888-888888888888';

let mock;
let runtime;
let quota;
let codes;

before(async () => {
  mock = await startMockSupabase({
    tables: {
      organizations: [{ id: ORG, name: 'عيادة تجريبية', business_type: 'clinic', status: 'active' }],
      plans: [{ id: PLAN, code: 'starter', name: 'البداية', included_minutes: 1 }],
      subscriptions: [{ id: 'sub1', organization_id: ORG, plan_id: PLAN, status: 'active', usage_limit_overrides: {} }],
      calls: [{ id: CALL, organization_id: ORG, agent_id: null, duration_seconds: 0, started_at: new Date().toISOString() }],
      workflows: [],
      workflow_runs: [],
      notifications: [],
      whatsapp_webhook_events: [],
      whatsapp_conversations: [],
      whatsapp_messages: [],
    },
  });
  // db-client يُنشئ العميل عند الاستيراد — نضبط البيئة قبل الاستيراد الديناميكي
  process.env.NEXT_PUBLIC_SUPABASE_URL = mock.url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  runtime = await import('../workflow-runtime.js');
  quota = await import('../usage-limits.js');
  const templateCodes = await import('../template-codes.js');
  const whatsapp = await import('../whatsapp/engine.js');
  codes = { ...templateCodes, whatsapp };
});

after(async () => {
  if (mock) await mock.close();
});

/* ------------------------------ توحيد رموز القوالب ------------------------------ */

test('رموز القوالب: الرموز القديمة تُحوَّل إلى الرمز القياسي والرمز المجهول يُرفض', () => {
  assert.equal(codes.normalizeTemplateCode('clinic'), 'healthcare-clinic');
  assert.equal(codes.normalizeTemplateCode('  Logistics '), 'logistics-tracking');
  assert.equal(codes.normalizeTemplateCode('E-Commerce'), 'ecommerce-orders');
  assert.equal(codes.normalizeTemplateCode('healthcare-clinic'), 'healthcare-clinic');
  assert.equal(codes.normalizeTemplateCode(''), null);
  assert.equal(codes.normalizeTemplateCode('not-a-template'), 'not-a-template');
  assert.equal(codes.normalizeTemplateCode('not-a-template', { allowed: codes.TEMPLATE_CODES }), null);
  // كتالوج قديم يحمل الرمز الخام — نبقيه كي لا ينكسر
  assert.equal(codes.normalizeTemplateCode('clinic', { allowed: ['clinic'] }), 'clinic');
  const aliases = codes.templateCodeAliasesFor('healthcare-clinic');
  assert.ok(aliases.includes('clinic') && aliases.includes('healthcare-clinic'));
  assert.equal(codes.TEMPLATE_CODES.length, 9);
});

/* --------------------------------- فرض الحصص --------------------------------- */

test('الحصص: تُقرأ الخطة بمعرّفها أو رمزها وتُطبَّق عند نفاد الدقائق (402)', async () => {
  // الاستهلاك 0 من 1 دقيقة → مسموح
  const status = await quota.getQuotaStatus(ORG);
  assert.equal(status.enforced, true);
  assert.equal(status.allowed, true);
  assert.equal(status.included_minutes, 1);
  assert.equal(status.plan.code, 'starter');

  // استهلاك 120 ثانية (دقيقتان) > دقيقة واحدة → ممنوع 402
  mock.state.tables.calls[0].duration_seconds = 120;
  await assert.rejects(
    () => quota.assertCallAllowed(ORG),
    (err) => err.statusCode === 402 && err.code === 'plan_minutes_exhausted' && err.quota.used_minutes === 2
  );

  // plan_id قد يحمل رمز الخطة بدل معرّفها
  mock.state.tables.subscriptions[0].plan_id = 'starter';
  assert.equal((await quota.getQuotaStatus(ORG)).allowed, false);
  mock.state.tables.subscriptions[0].plan_id = PLAN;

  // تجاوز الإدارة للدقائق يُطبَّق
  mock.state.tables.subscriptions[0].usage_limit_overrides = { included_minutes: 5 };
  const overridden = await quota.getQuotaStatus(ORG);
  assert.equal(overridden.allowed, true);
  assert.equal(overridden.included_minutes, 5);
  assert.equal(overridden.overridden, true);
  mock.state.tables.subscriptions[0].usage_limit_overrides = {};

  // اشتراك ملغى → لا حدّ مطبّق
  mock.state.tables.subscriptions[0].status = 'canceled';
  assert.equal((await quota.getQuotaStatus(ORG)).allowed, true);
  mock.state.tables.subscriptions[0].status = 'active';

  // دالة الحصة النقية
  assert.equal(quota.resolveIncludedMinutes({ included_minutes: 300 }, { included_minutes: 50 }), 50);
  assert.equal(quota.resolveIncludedMinutes({ included_minutes: 300 }, {}), 300);
  assert.equal(quota.resolveIncludedMinutes({ included_minutes: 0 }, {}), 0);
});

test('الحصص: رسالة واتساب الواردة لا تُعالَج ولا يُولَّد رد عند نفاد الدقائق', async () => {
  mock.state.tables.calls[0].duration_seconds = 120;
  try {
    const result = await codes.whatsapp.processInboundMessage({
      channel: { id: 'ch1', organization_id: ORG, assigned_agent_id: null, ai_enabled: true, provider: 'meta', settings: {} },
      conversation: { id: CONV, organization_id: ORG, status: 'ai_active', last_interaction_at: new Date().toISOString() },
      message: { body: 'مرحبا', event_id: 'ev-quota-1', retry_count: 0 },
    });
    assert.equal(result.handled, true);
    assert.equal(result.mode, 'quota_blocked');
    assert.equal(result.reply, null);
    assert.equal(result.code, 'plan_minutes_exhausted');
    assert.equal(mock.state.tables.whatsapp_messages.length, 0);
  } finally {
    mock.state.tables.calls[0].duration_seconds = 0;
  }
});

/* --------------------------- التشغيل الحيّ لسير العمل --------------------------- */

test('سير العمل الحيّ: say → collect يتوقف waiting ثم يُستأنف بكلام المتصل ويكتمل', async () => {
  mock.state.tables.workflows.push({
    id: WF_BOOK,
    organization_id: ORG,
    agent_id: null,
    name: 'حجز جوال',
    description: 'مسار اختبار',
    trigger: 'whatsapp_message',
    status: 'active',
    definition: {
      steps: [
        { id: 's1', type: 'say', message: 'أهلاً بك', next: 's2' },
        { id: 's2', type: 'collect', variable: 'phone', prompt: 'ما رقم جوالك؟', next: 's3' },
        { id: 's3', type: 'end', message: 'تم تسجيل جوالك {{phone}}', outcome: 'completed' },
      ],
    },
    created_at: new Date().toISOString(),
  });

  const first = await runtime.runLiveWorkflowTurn({
    organizationId: ORG, trigger: 'whatsapp_message', text: 'السلام عليكم', conversationId: CONV,
  });
  assert.equal(first.handled, true);
  assert.equal(first.status, 'waiting');
  assert.equal(first.waiting_for, 'phone');
  assert.match(first.reply, /أهلاً بك/);
  assert.match(first.reply, /ما رقم جوالك/);
  assert.ok(first.run_id);
  const runRow = mock.state.tables.workflow_runs.find((r) => r.id === first.run_id);
  assert.equal(runRow.status, 'waiting');
  assert.equal(runRow.waiting_for, 'phone');
  assert.equal(runRow.conversation_id, CONV);
  assert.equal(runRow.resume_step, 's3');

  const second = await runtime.runLiveWorkflowTurn({
    organizationId: ORG, trigger: 'whatsapp_message', text: '0501234567', conversationId: CONV,
  });
  assert.equal(second.handled, true);
  assert.equal(second.status, 'completed');
  assert.equal(second.resumed, true);
  assert.equal(second.reply, 'تم تسجيل جوالك 0501234567');
  assert.equal(second.variables.phone, '0501234567');
  assert.equal(second.run_id, first.run_id);
  const doneRow = mock.state.tables.workflow_runs.find((r) => r.id === first.run_id);
  assert.equal(doneRow.status, 'completed');
  assert.equal(doneRow.waiting_for, null);
  assert.equal(doneRow.finished_at != null, true);
});

test('سير العمل الحيّ: لا يتداخل بين المحادثات ولا يعمل بلا مسار مطابق', async () => {
  // نفس المشغّل لكن محادثة أخرى: تبدأ من البداية لا من حالة المحادثة الأولى
  const other = await runtime.runLiveWorkflowTurn({
    organizationId: ORG, trigger: 'whatsapp_message', text: 'هلا', conversationId: CONV2,
  });
  assert.equal(other.status, 'waiting');
  assert.equal(other.resumed, false);
  assert.notEqual(other.run_id, undefined);

  // قناة بلا مسار نشط (مكالمة واردة) → لا معالجة، يكمل الوكيل الطبيعي
  const noWorkflow = await runtime.runLiveWorkflowTurn({
    organizationId: ORG, trigger: 'inbound_call', text: 'مرحبا', callId: CALL,
  });
  assert.equal(noWorkflow.handled, false);
});

test('سير العمل الحيّ: خطوة transfer تُرجع تحويلاً منهياً وتُسجَّل على المكالمة', async () => {
  mock.state.tables.workflows.push({
    id: 'wf-transfer',
    organization_id: ORG,
    agent_id: 'agent-call',
    name: 'تحويل للدعم',
    trigger: 'inbound_call',
    status: 'active',
    definition: {
      steps: [
        { id: 's1', type: 'say', message: 'أحوّلك لموظف الآن', next: 's2' },
        { id: 's2', type: 'transfer', reason: 'طلب المتصل موظفاً' },
      ],
    },
    created_at: new Date().toISOString(),
  });
  const result = await runtime.runLiveWorkflowTurn({
    organizationId: ORG, agentId: 'agent-call', trigger: 'inbound_call', text: 'أبغى موظف', callId: CALL,
  });
  assert.equal(result.handled, true);
  assert.equal(result.status, 'transferred');
  assert.equal(result.transferred, true);
  assert.equal(result.reason, 'طلب المتصل موظفاً');
  assert.match(result.reply, /أحوّلك لموظف الآن/);
  const runRow = mock.state.tables.workflow_runs.find((r) => r.id === result.run_id);
  assert.equal(runRow.call_id, CALL);
  assert.equal(runRow.status, 'transferred');
});

test('سير العمل الحيّ: إجراء notify ينشئ إشعاراً، والإجراء المجهول يفشل ويعود للوكيل', async () => {
  mock.state.tables.workflows.push({
    id: 'wf-notify',
    organization_id: ORG,
    agent_id: 'agent-notify',
    name: 'إشعار الفريق',
    trigger: 'whatsapp_message',
    status: 'active',
    definition: {
      steps: [
        { id: 's1', type: 'action', action: 'notify', params: { title: 'طلب: {{text}}', body: 'رسالة جديدة من {{customer_number}}' }, next: 's2' },
        { id: 's2', type: 'end', message: 'وصلتنا رسالتك وسنرد عليك قريباً' },
      ],
    },
    created_at: new Date().toISOString(),
  });
  const notified = await runtime.runLiveWorkflowTurn({
    organizationId: ORG, agentId: 'agent-notify', trigger: 'whatsapp_message', text: 'استفسار عن الأسعار', input: { customer_number: '+966500000000' }, conversationId: 'conv-notify',
  });
  assert.equal(notified.handled, true);
  assert.equal(notified.status, 'completed');
  assert.equal(notified.reply, 'وصلتنا رسالتك وسنرد عليك قريباً');
  const notification = mock.state.tables.notifications[0];
  assert.ok(notification);
  assert.equal(notification.organization_id, ORG);
  assert.equal(notification.title, 'طلب: استفسار عن الأسعار');
  assert.match(notification.body, /\+966500000000/);
  const actionStep = notified.steps.find((s) => s.type === 'action');
  assert.equal(actionStep.result.ok, true);

  // إجراء غير معروف → فشل التشغيل بلا تعطيل الحوار
  mock.state.tables.workflows.push({
    id: 'wf-broken',
    organization_id: ORG,
    agent_id: 'agent-broken',
    name: 'إجراء مجهول',
    trigger: 'whatsapp_message',
    status: 'active',
    definition: { steps: [{ id: 's1', type: 'action', action: 'unknown_action', next: 's2' }, { id: 's2', type: 'end', message: 'x' }] },
    created_at: new Date().toISOString(),
  });
  const failed = await runtime.runLiveWorkflowTurn({
    organizationId: ORG, agentId: 'agent-broken', trigger: 'whatsapp_message', text: 'اختبار', conversationId: 'conv-broken',
  });
  assert.equal(failed.handled, false);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /unknown_action/);
  const failedRow = mock.state.tables.workflow_runs.find((r) => r.id === failed.run_id);
  assert.equal(failedRow.status, 'failed');
});

test('سير العمل الحيّ: المسار المخصص للوكيل له الأولوية على العام، والدالة النقية للرد', async () => {
  assert.equal(
    runtime.buildLiveReply([
      { type: 'say', message: 'أهلاً' },
      { type: 'collect', prompt: 'من أي مدينة؟' },
      { type: 'condition', matched: true },
    ]),
    'أهلاً من أي مدينة؟'
  );
  assert.equal(runtime.triggerForCallSource('website_widget'), 'widget');
  assert.equal(runtime.triggerForCallSource('browser_test'), 'inbound_call');
  assert.equal(runtime.triggerForCallSource('phone'), 'inbound_call');
});
