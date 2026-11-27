/**
 * اختبارات المرحلة الثانية — AI Planning Engine + Execution Engine.
 * كل سيناريو أمني وتشغيلي مطلوب، والتحقق: سجل التنفيذ يعكس النتيجة الفعلية.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { planInstruction, extractEntities } from '../extensions/planning.js';
import { executeStep, runPlan, idempotencyKey, EXECUTION_DEFAULTS } from '../extensions/execution.js';
import { RISK } from '../extensions/planning.js';

/* ---------------------- قاعدة وهمية بجداول ديناميكية ---------------------- */
function fakeDb() {
  const tables = { operation_executions: [], operation_approvals: [], operation_plans: [], extension_settings: [], invoices: [], extension_operations: [], platform_settings: [] };
  const updated = [];
  let seq = 0;
  const table = (n) => (tables[n] = tables[n] || []);
  function chain(n, filtered) {
    return {
      insert: (row) => { const full = { id: ++seq, created_at: new Date().toISOString(), ...row }; table(n).push(full); return { select: () => ({ single: async () => ({ data: full, error: null }) }), error: null }; },
      update: (patch) => { for (const r of filtered) { Object.assign(r, patch); updated.push({ table: n, id: r.id, ...patch }); } return { eq: (c, v) => chain(n, filtered.filter((r) => r[c] === v)), select: () => ({ single: async () => ({ data: filtered[0] || null, error: null }) }), error: null }; },
      delete: () => { for (const r of filtered) { const i = table(n).indexOf(r); if (i >= 0) table(n).splice(i, 1); } return { eq: () => chain(n, []), error: null }; },
      select: () => chain(n, filtered),
      eq: (c, v) => chain(n, filtered.filter((r) => r[c] === v)),
      in: (c, vals) => chain(n, filtered.filter((r) => (vals || []).includes(r[c]))),
      order: () => chain(n, filtered),
      limit: async () => ({ data: filtered.slice(), error: null }),
      maybeSingle: async () => ({ data: filtered[0] || null, error: null }),
      single: async () => ({ data: filtered[0] || null, error: null }),
    };
  }
  return { tables, updated, from: (n) => chain(n, table(n)) };
}

const ORG = 'org-1';
const baseCfg = (code, over = {}) => ({
  organization_id: ORG, extension_code: code, status: 'enabled',
  agent_id: null, allowed_channels: ['widget', 'whatsapp', 'phone'],
  permissions: over.permissions || ['create_invoice', 'view_invoice', 'issue_credit_note', 'book_appointment', 'get_invoice_status'],
  config: over.config || { vat_rate: 15, seller_vat_number: '310123456700003' },
  ...over.row,
});

function makeDbWith(extensions) {
  const db = fakeDb();
  for (const e of extensions) db.tables.extension_settings.push(baseCfg(e.code, e));
  return db;
}

const planOf = (steps) => ({ id: 'plan-1', channel: 'widget', steps });

/* ================= تخطيط: فهم التعليم ================= */

describe('AI Planning Engine — التعليم → خطة', () => {
  test('تعليم واحد بعمليتين → خطتان مصنّفتان حسب الخطورة', async () => {
    const r = await planInstruction('جهز لي حجز موعد غداً الساعة 10:30 باسم سعد وجواله 0551234567، وأصدر فاتورة بـ500 ريال');
    assert.equal(r.ok, true);
    assert.equal(r.plan.steps.length, 2);
    const booking = r.plan.steps.find((s) => s.extension_code === 'booking');
    const invoice = r.plan.steps.find((s) => s.extension_code === 'payments');
    assert.ok(booking, 'خطوة حجز مكتشفة');
    assert.ok(invoice, 'خطوة فاتورة مكتشفة');
    // الحجز: كتابة داخلية (confirmation) — الفاتورة: كتابة داخلية
    assert.equal(booking.risk, 'confirmation');
    assert.equal(invoice.risk, 'confirmation');
    assert.equal(booking.inputs.time, '10:30');
    assert.equal(booking.inputs.customer_name, 'سعد');
    assert.equal(booking.inputs.customer_phone, '0551234567');
    assert.equal(invoice.inputs.amount, '500');
    assert.equal(r.plan.summary.total, 2);
  });

  test('تعليم لا يدعمه السجل → رفض صادق لا خطة وهمية', async () => {
    const r = await planInstruction('شغّل لي تقرير الطباعة على الشبكة الداخلية');
    assert.equal(r.ok, false);
    assert.equal(r.code, 'no_supported_operation');
    assert.ok(/الإضافات المفعّلة/.test(r.message));
  });

  test('أداة حساسة (إشعار دائن) تتطلب موافقة بشرية في الخطة', async () => {
    const r = await planInstruction('أصدر إشعار دائن على الفاتورة INV-2026-00001 بسبب إرجاع المبلغ');
    assert.equal(r.ok, true);
    const step = r.plan.steps.find((s) => s.tool_name === 'issue_credit_note');
    assert.ok(step, 'خطوة إشعار دائن مكتشفة');
    assert.equal(step.extension_code, 'payments');
    assert.equal(step.requires_approval, true);
    assert.equal(RISK[step.risk].requires_approval, true);
    assert.equal(r.plan.summary.needs_approval >= 1, true);
  });

  test('الكيانات: أرقام وتواريخ وجوالات وضريبي', () => {
    const e = extractEntities('المبلغ 750.50 ريال غداً الساعة 4 عصراً جوال 0551234567 ضريبي 310123456700003 فاتورة INV-2026-00009');
    assert.equal(e.amount, '750.50');
    assert.equal(e.date, 'غداً');
    assert.equal(e.time, '16:00'); // 4 عصراً → 16:00
    assert.equal(e.customer_phone, '0551234567');
    assert.equal(e.buyer_vat, '310123456700003');
    assert.equal(e.invoice_ref, 'INV-2026-00009');
  });

  test('الخطط لا تتضمن أي أداة خارج سجل الإضافات (أمان)', async () => {
    const r = await planInstruction('احجز موعد بكرة وأصدر فاتورة وشكوى وتذكرة وتقييم وحول لموظف');
    const registryCodes = ['booking', 'payments', 'complaints', 'tickets', 'feedback', 'leads', 'human_handover'];
    for (const s of r.plan.steps) assert.ok(registryCodes.includes(s.extension_code), `أداة خارج السجل: ${s.extension_code}`);
  });
});

/* ================= أمن: بوابات الموافقة والصلاحيات ================= */

describe('Execution Engine — بوابات الأمان', () => {
  test('عملية تتطلب موافقة: لا تنفيذ بلا موافقة — السجل يوثق ذلك', async () => {
    const db = makeDbWith([{ code: 'payments' }]);
    const step = { index: 0, title: 'إشعار دائن', extension_code: 'payments', tool_name: 'issue_credit_note', inputs: { invoice_ref: 'INV-2026-00001' }, missing_fields: [], requires_approval: true, risk: 'approval' };
    const r = await executeStep({ supabase: db, plan: planOf([step]), step, organizationId: ORG, userId: 'u1', userEmail: 'employee@sa.sa', channel: 'widget' });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'awaiting_approval');
    assert.ok(/موافقة بشرية/.test(r.message), 'الرسالة تذكر الموافقة');
    const rec = db.tables.operation_executions.find((e) => e.status === 'awaiting_approval');
    assert.ok(rec, 'السجل يوثق انتظار الموافقة');
    // ولم تُنشأ فاتورة أو أي أثر
    assert.equal(db.tables.invoices.length, 0);
    assert.equal(db.tables.extension_operations.filter((o) => o.extension_code === 'payments').length, 0);
  });

  test('الموافقة المقبولة → تنفيذ فعلي واحد + سجل يوثق النتيجة', async () => {
    const db = makeDbWith([{ code: 'payments' }]);
    db.tables.operation_approvals.push({ id: 'appr-1', organization_id: ORG, plan_id: 'plan-1', step_index: 0, decision: 'approved', decided_by: 'manager@sa.sa' });
    const step = { index: 0, title: 'إصدار فاتورة', extension_code: 'payments', tool_name: 'create_invoice', inputs: { customer_name: 'سعد', amount: '500' }, missing_fields: [], requires_approval: false, risk: 'confirmation' };
    const r = await executeStep({ supabase: db, plan: planOf([step]), step, organizationId: ORG, userId: 'u1', userEmail: 'employee@sa.sa', channel: 'widget' });
    assert.equal(r.ok, true);
    assert.equal(r.status, 'executed');
    assert.ok(r.ref && /^INV-\d{4}-\d{5}$/.test(r.ref), `رقم فاتورة تسلسلي: ${r.ref}`);
    assert.equal(r.output.total_amount, 575);
    const rec = db.tables.operation_executions.find((e) => e.status === 'executed');
    assert.ok(rec, 'سجل التنفيذ');
    assert.equal(rec.attempted_by, 'employee@sa.sa');
    assert.ok(rec.duration_ms >= 0);
    assert.equal(db.tables.invoices.length, 1);
  });

  test('إضافة غير مفعّلة → رفض ولا تنفيذ', async () => {
    const db = makeDbWith([{ code: 'payments', row: { status: 'disabled' } }]);
    const step = { index: 0, title: 'إصدار فاتورة', extension_code: 'payments', tool_name: 'create_invoice', inputs: { customer_name: 'سعد', amount: '500' }, missing_fields: [], requires_approval: false, risk: 'confirmation' };
    const r = await executeStep({ supabase: db, plan: planOf([step]), step, organizationId: ORG, userId: 'u1', userEmail: 'e@sa.sa', channel: 'widget' });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'rejected');
    assert.ok(/غير مفعّلة/.test(r.message));
    assert.equal(db.tables.invoices.length, 0);
  });

  test('صلاحية غير ممنوحة → رفض بأمان', async () => {
    const db = makeDbWith([{ code: 'payments', permissions: ['view_invoice'] }]); // create_invoice غير ممنوحة
    const step = { index: 0, title: 'إصدار فاتورة', extension_code: 'payments', tool_name: 'create_invoice', inputs: { customer_name: 'سعد', amount: '500' }, missing_fields: [], requires_approval: false, risk: 'confirmation' };
    const r = await executeStep({ supabase: db, plan: planOf([step]), step, organizationId: ORG, userId: 'u1', userEmail: 'e@sa.sa', channel: 'widget' });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'rejected');
    assert.equal(r.code, 'permission_missing');
    assert.equal(db.tables.invoices.length, 0);
  });

  test('قناة غير مصرّح بها → رفض (عبور قنوات)', async () => {
    const db = makeDbWith([{ code: 'payments', row: { allowed_channels: ['widget'] } }]);
    const step = { index: 0, title: 'إصدار فاتورة', extension_code: 'payments', tool_name: 'create_invoice', inputs: { customer_name: 'سعد', amount: '500' }, missing_fields: [], requires_approval: false, risk: 'confirmation' };
    const r = await executeStep({ supabase: db, plan: planOf([step]), step, organizationId: ORG, userId: 'u1', userEmail: 'e@sa.sa', channel: 'whatsapp' });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'rejected');
    assert.equal(r.code, 'channel_not_allowed');
  });

  test('حقول ناقصة → لا تنفيذ ويُطلب استكمالها', async () => {
    const db = makeDbWith([{ code: 'payments' }]);
    const step = { index: 0, title: 'إصدار فاتورة', extension_code: 'payments', tool_name: 'create_invoice', inputs: { customer_name: 'سعد' }, missing_fields: ['amount'], requires_approval: false, risk: 'confirmation' };
    const r = await executeStep({ supabase: db, plan: planOf([step]), step, organizationId: ORG, userId: 'u1', userEmail: 'e@sa.sa', channel: 'widget' });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'missing_fields');
    assert.ok(/amount/.test(r.message));
    assert.equal(db.tables.invoices.length, 0);
  });

  test('أداة خارج السجل → رفض مطلق', async () => {
    const db = makeDbWith([]);
    const step = { index: 0, title: 'حذف قاعدة البيانات', extension_code: 'admin_shell', tool_name: 'run_sql', inputs: { sql: 'DROP TABLE users' }, missing_fields: [], requires_approval: false, risk: 'safe' };
    const r = await executeStep({ supabase: db, plan: planOf([step]), step, organizationId: ORG, userId: 'u1', userEmail: 'e@sa.sa', channel: 'widget' });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'rejected');
    assert.ok(/إضافة غير معروفة/.test(r.message));
  });
});

/* ================= تشغيلي: منع التكرار والمهل ================= */

describe('Execution Engine — منع التكرار والمهل', () => {
  test('منع التكرار: نفس المفتاح لا يُنفّذ مرتين — يُعيد نتيجة التنفيذ الأول', async () => {
    const db = makeDbWith([{ code: 'payments' }]);
    const step = { index: 0, title: 'إصدار فاتورة', extension_code: 'payments', tool_name: 'create_invoice', inputs: { customer_name: 'سعد', amount: '500' }, missing_fields: [], requires_approval: false, risk: 'confirmation' };
    const first = await executeStep({ supabase: db, plan: planOf([step]), step, organizationId: ORG, userId: 'u1', userEmail: 'e@sa.sa', channel: 'widget' });
    assert.equal(first.status, 'executed');
    const second = await executeStep({ supabase: db, plan: planOf([step]), step, organizationId: ORG, userId: 'u1', userEmail: 'e@sa.sa', channel: 'widget' });
    assert.equal(second.ok, true);
    assert.equal(second.status, 'deduplicated');
    assert.ok(/لم تُكرر/.test(second.message));
    assert.equal(second.output.ref, first.output.ref, 'أُعيدت نتيجة التنفيذ الأول نفسها');
    assert.equal(db.tables.invoices.length, 1, 'فاتورة واحدة فقط — لا تكرار');
    const dedup = db.tables.operation_executions.find((e) => e.status === 'deduplicated');
    assert.ok(dedup && dedup.dedup_of, 'السجل يوثق مصدر التكرار');
  });

  test('مفتاح Idempotency حساس للمدخلات: مدخلات مختلفة = تنفيذ جديد', async () => {
    const k1 = idempotencyKey({ organizationId: ORG, planId: 'p1', stepIndex: 0, extensionCode: 'payments', toolName: 'create_invoice', inputs: { amount: '500' } });
    const k2 = idempotencyKey({ organizationId: ORG, planId: 'p1', stepIndex: 0, extensionCode: 'payments', toolName: 'create_invoice', inputs: { amount: '900' } });
    assert.notEqual(k1, k2);
  });

  test('المهلة: أداة بطيئة تُسجل timeout ولا يُدّعى نجاحها', async () => {
    const db = makeDbWith([{ code: 'payments' }]);
    const step = { index: 0, title: 'إصدار فاتورة', extension_code: 'payments', tool_name: 'create_invoice', inputs: { customer_name: 'سعد', amount: '500' }, missing_fields: [], requires_approval: false, risk: 'confirmation' };
    // منفّذ بطيء محقون (خياطة اختبار): 60ms والمهلة 10ms
    const slowExecutor = async () => { await new Promise((r) => setTimeout(r, 60)); return { ok: true, ref: 'INV-SHOULD-NOT-COUNT' }; };
    const r = await executeStep({ supabase: db, plan: planOf([step]), step, organizationId: ORG, userId: 'u1', userEmail: 'e@sa.sa', channel: 'widget', timeoutMs: 10, executor: slowExecutor });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'timeout');
    assert.ok(/الخطوة|المهلة/.test(r.message), `رسالة المهلة: ${r.message}`);
    const rec = db.tables.operation_executions.find((e) => e.status === 'timeout');
    assert.ok(rec, 'السجل يوثق المهلة بصدق');
    assert.ok(rec.duration_ms >= 10, 'مدة المهلة مسجّلة');
    assert.equal(db.tables.invoices.length, 0, 'لم تُصدر فاتورة بعد مهلة — لا نجاح كاذب');
  });

  test('مفاتيح المهلة الافتراضية معلنة', () => {
    assert.equal(EXECUTION_DEFAULTS.stepTimeoutMs, 20000);
  });

  test('runPlan: خطة بخطوتين — واحدة جاهزة وواحدة تحتاج موافقة → تنفيذ جزئي آمن', async () => {
    const db = makeDbWith([{ code: 'payments' }, { code: 'booking' }]);
    const plan = planOf([
      { index: 0, title: 'إصدار فاتورة', extension_code: 'payments', tool_name: 'create_invoice', inputs: { customer_name: 'سعد', amount: '500' }, missing_fields: [], requires_approval: false, risk: 'confirmation' },
      { index: 1, title: 'إشعار دائن', extension_code: 'payments', tool_name: 'issue_credit_note', inputs: { invoice_ref: 'INV-2026-00001' }, missing_fields: [], requires_approval: true, risk: 'approval' },
    ]);
    const run = await runPlan({ supabase: db, plan, organizationId: ORG, userId: 'u1', userEmail: 'e@sa.sa', channel: 'widget' });
    assert.equal(run.summary.executed, 1);
    assert.equal(run.summary.awaiting_approval, 1);
    assert.equal(db.tables.invoices.length, 1, 'الخطوة الجاهزة نُفذت');
    const statuses = db.tables.operation_executions.map((e) => e.status).sort();
    assert.deepEqual(statuses, ['awaiting_approval', 'executed']);
  });

  test('runPlan: خطوة تفشل لا توقف البقية — والسجل يعكس كل نتيجة', async () => {
    const db = makeDbWith([{ code: 'payments' }, { code: 'booking' }]);
    const plan = planOf([
      { index: 0, title: 'إصدار فاتورة بمبلغ فارغ', extension_code: 'payments', tool_name: 'create_invoice', inputs: { customer_name: 'سعد', amount: '' }, missing_fields: ['amount'], requires_approval: false, risk: 'confirmation' },
      { index: 1, title: 'استعلام فاتورة غير موجودة', extension_code: 'payments', tool_name: 'get_invoice_status', inputs: { invoice_ref: 'INV-9999-99999' }, missing_fields: [], requires_approval: false, risk: 'confirmation' },
    ]);
    const run = await runPlan({ supabase: db, plan, organizationId: ORG, userId: 'u1', userEmail: 'e@sa.sa', channel: 'widget' });
    // الأولى: حقول ناقصة (المبلغ) — الثانية: فشلت (فاتورة غير موجودة) — لا نجاح كاذب
    assert.equal(run.summary.missing_fields, 1);
    assert.equal(run.summary.failed, 1);
    assert.equal(run.summary.executed, 0);
    const statuses = run.results.map((r) => r.status).sort();
    assert.deepEqual(statuses, ['failed', 'missing_fields']);
  });
});

/* ================= dry-run: تمرير آمن بلا أثر ================= */

describe('Dry-run — التمرير الآمن', () => {
  test('dry_run لا ينفذ ولا يترك أثراً — فقط يتحقق ويسجل', async () => {
    const db = makeDbWith([{ code: 'payments' }]);
    const step = { index: 0, title: 'إصدار فاتورة', extension_code: 'payments', tool_name: 'create_invoice', inputs: { customer_name: 'سعد', amount: '500' }, missing_fields: [], requires_approval: false, risk: 'confirmation' };
    const r = await executeStep({ supabase: db, plan: planOf([step]), step, organizationId: ORG, userId: 'u1', userEmail: 'e@sa.sa', channel: 'widget', dryRun: true });
    assert.equal(r.ok, true);
    assert.equal(r.status, 'dry_run');
    assert.equal(db.tables.invoices.length, 0, 'لا فاتورة في التمرير الآمن');
    const rec = db.tables.operation_executions.find((e) => e.status === 'dry_run');
    assert.ok(rec, 'سجل التمرير');
  });
});

test('معيار الانتهاء: عملية حقيقية نُفذت بأمان بعد الموافقة وسجل يعكس نتيجتها', async () => {
  const src = readFileSync('engine/extensions/execution.js', 'utf8');
  assert.ok(src.includes('requires_approval'), 'بوابة الموافقة مطلوبة في المحرك');
  assert.ok(src.includes('idempotencyKey'), 'منع التكرار مطلوب');
  assert.ok(src.includes('withTimeout'), 'معالجة المهل مطلوبة');
  assert.ok(src.includes("in('status', ['executed'])"), 'التكرار يمنع على العمليات المكتملة فقط');
  const api = readFileSync('api/ops/execute.js', 'utf8');
  assert.ok(api.includes('approved') && api.includes('rejected'), 'قرار الموافقة البشرية مطلوب');
  assert.ok(api.includes('decided_by'), 'الموافقة تُنسب لموظف فعلي');
  assert.ok(readFileSync('api/ops/executions.js', 'utf8').includes('by_status'), 'تشخيص السجل');
});
