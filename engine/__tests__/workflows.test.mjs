import test from 'node:test';
import assert from 'node:assert/strict';

import {
  validateWorkflow, normalizeDefinition, interpolate, evaluateStepCondition,
  runWorkflow, buildDryRunHandlers, workflowFromTemplate, summarizeWorkflowsForPrompt,
} from '../workflows.js';
import { buildSystemPrompt } from '../conversation.js';

test('التحقق: يرفض التعريف الفارغ والخطوة بلا معرّف أو نوع صحيح', () => {
  assert.equal(validateWorkflow({ steps: [] }).valid, false);
  const bad = validateWorkflow({ steps: [{ type: 'say', message: 'مرحبا' }] });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.some((e) => e.includes('id')));
  const unknown = validateWorkflow({ steps: [{ id: 's1', type: 'teleport' }] });
  assert.equal(unknown.valid, false);
  assert.ok(unknown.errors.some((e) => e.includes('غير مدعوم')));
});

test('التحقق: يرفض المعرّفات المكررة والمراجع المفقودة والشرط الناقص', () => {
  const dup = validateWorkflow({ steps: [{ id: 'a', type: 'say', message: 'x' }, { id: 'a', type: 'end' }] });
  assert.equal(dup.valid, false);
  assert.ok(dup.errors.some((e) => e.includes('مكرر')));

  const missingRef = validateWorkflow({ steps: [{ id: 'a', type: 'say', message: 'x', next: 'ghost' }] });
  assert.equal(missingRef.valid, false);
  assert.ok(missingRef.errors.some((e) => e.includes('ghost')));

  const badCondition = validateWorkflow({ steps: [{ id: 'c', type: 'condition' }] });
  assert.equal(badCondition.valid, false);
  assert.ok(badCondition.errors.some((e) => e.includes('variable')));

  const valid = validateWorkflow({ steps: [{ id: 'a', type: 'say', message: 'x', next: 'b' }, { id: 'b', type: 'end' }] });
  assert.equal(valid.valid, true);
});

test('الاستبدال والقيم الشرطية', () => {
  assert.equal(interpolate('أهلاً {{name}}، طلبك {{ missing }}', { name: 'سارة' }), 'أهلاً سارة، طلبك ');
  assert.equal(evaluateStepCondition({ variable: 'x', operator: 'equals', value: 'نعم' }, { x: 'نعم' }), true);
  assert.equal(evaluateStepCondition({ variable: 'x', operator: 'not_equals', value: 'نعم' }, { x: 'لا' }), true);
  assert.equal(evaluateStepCondition({ variable: 'x', operator: 'contains', value: 'موعد' }, { x: 'أريد موعداً' }), true);
  assert.equal(evaluateStepCondition({ variable: 'x', operator: 'exists' }, { x: '  ' }), false);
  assert.equal(evaluateStepCondition({ variable: 'x', operator: 'gt', value: '3' }, { x: '5' }), true);
  assert.equal(evaluateStepCondition({ variable: 'x', operator: 'lt', value: '3' }, { x: '5' }), false);
});

test('تنفيذ خطي: رسالة → جمع → إجراء (حفظ النتيجة) → إنهاء', async () => {
  const workflow = {
    definition: {
      steps: [
        { id: 's1', type: 'say', message: 'أهلاً {{name}}', next: 's2' },
        { id: 's2', type: 'collect', variable: 'phone', prompt: 'ما رقم جوالك؟', next: 's3' },
        { id: 's3', type: 'action', action: 'book', save_as: 'booking', next: 's4' },
        { id: 's4', type: 'end', message: 'تم الحجز برقم {{booking}}' },
      ],
    },
  };
  const result = await runWorkflow(workflow, {
    input: { name: 'سارة', phone: '0500000000' },
    handlers: { book: async () => 'B-123' },
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.steps.map((s) => s.id), ['s1', 's2', 's3', 's4']);
  assert.equal(result.steps[0].message, 'أهلاً سارة');
  assert.equal(result.variables.booking, 'B-123');
  assert.equal(result.output.message, 'تم الحجز برقم B-123');
});

test('الجمع الناقص يوقف السير بحالة waiting مع السؤال', async () => {
  const result = await runWorkflow({
    definition: { steps: [{ id: 'c', type: 'collect', variable: 'city', prompt: 'من أي مدينة؟' }, { id: 'e', type: 'end' }] },
  }, { input: {} });
  assert.equal(result.status, 'waiting');
  assert.equal(result.waiting_for, 'city');
  assert.equal(result.prompt, 'من أي مدينة؟');
  assert.deepEqual(result.steps.map((s) => s.id), ['c']);
});

test('الشرط يتفرع للمسار الصحيح', async () => {
  const definition = {
    steps: [
      { id: 'c', type: 'condition', variable: 'vip', operator: 'equals', value: 'yes', on_true: 't', on_false: 'f' },
      { id: 't', type: 'end', outcome: 'vip' },
      { id: 'f', type: 'transfer', reason: 'عميل عادي' },
    ],
  };
  const yes = await runWorkflow(definition, { input: { vip: 'yes' } });
  assert.equal(yes.status, 'completed');
  assert.equal(yes.output.outcome, 'vip');
  const no = await runWorkflow(definition, { input: { vip: 'no' } });
  assert.equal(no.status, 'transferred');
  assert.equal(no.reason, 'عميل عادي');
});

test('الإجراء بلا منفّذ يفشل برسالة واضحة، والحلقة تُقطع بحد الخطوات', async () => {
  const noHandler = await runWorkflow({ steps: [{ id: 'a', type: 'action', action: 'missing_action' }] });
  assert.equal(noHandler.status, 'failed');
  assert.match(noHandler.error, /missing_action/);

  const loop = await runWorkflow({
    steps: [{ id: 'a', type: 'say', message: 'loop', next: 'a' }],
  }, { maxSteps: 5 });
  assert.equal(loop.status, 'failed');
  assert.match(loop.error, /الحد الأقصى/);
  assert.equal(loop.steps.length, 5);
});

test('المحاكاة الجافة تنفّذ أي إجراء معلّمة simulated', async () => {
  const definition = {
    steps: [
      { id: 'a', type: 'action', action: 'create_ticket', save_as: 'tik', next: 't' },
      { id: 't', type: 'transfer', reason: 'شكوى' },
    ],
  };
  const handlers = buildDryRunHandlers(definition);
  const result = await runWorkflow(definition, { handlers });
  assert.equal(result.status, 'transferred');
  const actionStep = result.steps.find((s) => s.id === 'a');
  assert.equal(actionStep.result.simulated, true);
  assert.equal(actionStep.result.action, 'create_ticket');
  assert.equal(result.variables.tik.simulated, true);
});

test('تحويل سير عمل القالب إلى تعريف مسودة صالح', () => {
  const converted = workflowFromTemplate({ name: 'حجز موعد', steps: ['ترحيب', 'جمع الاسم', 'تأكيد'] });
  assert.equal(converted.name, 'حجز موعد');
  assert.match(converted.description, /ترحيب ← جمع الاسم/);
  assert.equal(validateWorkflow(converted.definition).valid, true);
  assert.equal(converted.definition.steps.at(-1).type, 'end');
  assert.equal(workflowFromTemplate({ name: 'فارغ', steps: [] }), null);
});

test('ملخص المسارات يُحقن في تعليمات الوكيل للمسارات النشطة فقط', () => {
  const active = {
    status: 'active', name: 'حجز موعد',
    definition: { steps: [{ id: 's1', type: 'collect', variable: 'name', label: 'جمع الاسم' }, { id: 's2', type: 'action', action: 'book' }] },
  };
  const draft = { status: 'draft', name: 'مسودة', definition: { steps: [{ id: 's1', type: 'say', message: 'x' }] } };
  const summary = summarizeWorkflowsForPrompt([active, draft]);
  assert.match(summary, /حجز موعد/);
  assert.doesNotMatch(summary, /مسودة/);
  assert.equal(summarizeWorkflowsForPrompt([draft]), '');
  assert.equal(normalizeDefinition([{ id: 'a', type: 'end' }]).steps.length, 1);

  const prompt = buildSystemPrompt({
    agent: { name: 'وكيل', dialect: 'saudi' },
    organization: { name: 'شركة' },
    knowledge: { profile: {}, faqs: [], workflows: [active] },
  });
  assert.match(prompt, /مسارات موجهة معتمدة/);
  assert.match(prompt, /حجز موعد/);
});
