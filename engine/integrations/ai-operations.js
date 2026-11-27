/**
 * AI Operations Bridge — يربط التكاملات بمحرك التخطيط والتنفيذ وسجل الإضافات القائم.
 * لا يعيد بناء أي محرك: يستدعي سجل الإضافات (resolveToolCall/executeInternalTool)،
 * ومحرك التخطيط (planInstruction) الذي يولّد خطوات مصنّفة الخطورة، ومحرك التنفيذ
 * (executeStep) الذي يفرض الموافقة البشرية قبل العمليات الحساسة.
 */
import { planInstruction } from '../extensions/planning.js';
import { executeStep } from '../extensions/execution.js';
import { upsertRecord } from './model.js';

/** حدث/طلب → خطة عمليات → تنفيذ ببوابات الموجود (موافقة بشرية، تكرار، مهل). */
export async function runAiOperation({ supabase, organizationId, instruction, channel = 'webhook', userEmail = 'ai-operations@sawti', dryRun = false }) {
  // 1) محرك التخطيط القائم: تعليم → خطوات مصنّفة (safe/confirmation/approval)
  const planned = await planInstruction(instruction, { channel });
  if (!planned.ok) {
    return { ok: false, code: planned.code, message: planned.message, planner: 'rule-based' };
  }

  // 2) حفظ الخطة (المرجع نفسه الذي تستخدمه واجهة المساعد اللوجستي)
  const status = planned.plan.summary.needs_approval ? 'awaiting_approval' : 'ready';
  const { data: plan, error } = await supabase.from('operation_plans').insert({
    organization_id: organizationId,
    instruction: String(instruction).slice(0, 500),
    plan: planned.plan,
    status,
    created_by: userEmail,
  }).select().single();
  if (error) return { ok: false, code: 'plan_save_failed', message: 'فشل حفظ خطة العملية: ' + error.message };

  // 3) تنفيذ الخطوات الجاهزة عبر محرك التنفيذ القائم — الحساسة تتوقف عند بوابة الموافقة
  const results = [];
  for (const step of planned.plan.steps) {
    const r = await executeStep({
      supabase, plan: { ...planned.plan, id: plan.id, channel }, step,
      organizationId, userId: null, userEmail, channel, dryRun,
    });
    results.push({ step_index: step.index, title: step.title, risk: step.risk, ok: r.ok, status: r.status, message: r.message, record_id: r.record?.id || null });
  }

  const awaiting = results.filter((r) => r.status === 'awaiting_approval').length;
  const executed = results.filter((r) => r.status === 'executed').length;
  const failed = results.filter((r) => r.status === 'failed' || r.status === 'rejected').length;

  return {
    ok: failed === 0,
    plan_id: plan.id,
    planner: planned.plan.planner || 'rule-based',
    steps: results.length,
    executed,
    awaiting_approval: awaiting,
    results,
    message: awaiting
      ? `بُنيت خطة بـ${results.length} خطوات — نُفذ ${executed} و${awaiting} تتطلب موافقة بشرية (لم تُنفّذ)`
      : `نُفذت ${executed} من ${results.length} خطوات عبر محرك التنفيذ`,
  };
}

/** استعلام ذكي: «أي الشحنات المتأخرة؟» — من النموذج الموحد الحقيقي (لا بيانات مفبركة). */
export async function findDelayedShipments(supabase, { organizationId, hoursThreshold = 0 }) {
  const { data: records } = await supabase
    .from('logistics_records')
    .select('id, external_id, data, synchronized_at, origin')
    .eq('organization_id', organizationId)
    .eq('entity_type', 'shipment')
    .order('synchronized_at', { ascending: false })
    .limit(500);
  const now = Date.now();
  const delayed = (records || []).filter((r) => {
    const expected = r.data?.expected_delivery;
    if (!expected) return false;
    const ts = Date.parse(expected);
    if (Number.isNaN(ts)) return false;
    return ts + hoursThreshold * 3600_000 < now && !['delivered', 'cancelled', 'returned'].includes(String(r.data?.status || '').toLowerCase());
  });
  return {
    ok: true, total: (records || []).length, delayed_count: delayed.length,
    delayed: delayed.slice(0, 50).map((r) => ({
      external_id: r.external_id,
      reference: r.data?.reference,
      status: r.data?.status,
      expected_delivery: r.data?.expected_delivery,
      source: r.origin,
    })),
    message: delayed.length
      ? `وجدت ${delayed.length} شحنة متأخرة عن موعد التسليم المتوقع`
      : 'لا شحنات متأخرة وفق الموعد المتوقع في بياناتك المتزامنة',
  };
}

/** تحديث سجل خارجي مصرّح: من Sawti إلى المصدر — عبر محرك تنفيذ الأدوات القائم. */
export async function requestExternalUpdate({ supabase, organizationId, connectionId, externalId, patch, userEmail = 'ai-operations@sawti' }) {
  // بوابة الأمان الأولى: هل الاتصال مملوك لهذه الشركة وبصلاحية كتابة؟
  const { data: connection } = await supabase
    .from('integration_connections').select('id, config, status')
    .eq('id', connectionId).eq('organization_id', organizationId).maybeSingle();
  if (!connection) return { ok: false, code: 'not_found', message: 'الاتصال غير موجود في هذه الشركة (عزل المستأجرين)' };
  if (connection.status !== 'enabled') return { ok: false, code: 'disabled', message: 'الاتصال غير مفعّل' };
  const canWrite = (((connection.config || {})._meta || {}).permissions || []).includes('write');
  if (!canWrite) return { ok: false, code: 'forbidden', message: 'الاتصال بلا صلاحية كتابة — رفض التحديث الخارجي' };

  // السجل الموحد المقصود
  const { data: record } = await supabase
    .from('logistics_records').select('id, data, external_id')
    .eq('organization_id', organizationId).eq('connection_id', connectionId)
    .eq('external_id', String(externalId)).maybeSingle();
  if (!record) return { ok: false, code: 'record_not_found', message: `لا سجل بمعرّف ${externalId} لهذا الاتصال` };

  // العملية حساسة (كتابة خارجية) → خطة بخطوة تتطلب موافقة بشرية (بوابة الموجود)
  const instruction = `حدّث الشحنة ${externalId} بقيم ${JSON.stringify(patch).slice(0, 180)}`;
  const planned = await planInstruction(instruction, { channel: 'webhook' });
  const { data: plan } = await supabase.from('operation_plans').insert({
    organization_id: organizationId, instruction: instruction.slice(0, 500),
    plan: planned.plan || { steps: [] },
    status: 'awaiting_approval', created_by: userEmail,
  }).select().single();

  // نسجل نية التحديث في السجل الموحد (origin=sawti) — تُرسل عند الموافقة عبر write-back
  const merged = { ...record.data, ...patch, __pending_external_update: true };
  const { data: updatedRecord } = await supabase.from('logistics_records')
    .update({ data: merged, origin: 'sawti', write_state: 'pending' })
    .eq('id', record.id).select().maybeSingle();

  return {
    ok: true,
    plan_id: plan?.id || null,
    needs_approval: true,
    record_id: record.id,
    pending: merged,
    message: 'سُجّل طلب تحديث السجل الخارجي — حساس ويتطلب موافقة بشرية قبل الإرسال إلى المصدر',
  };
}

export default { runAiOperation, findDelayedShipments, requestExternalUpdate };
