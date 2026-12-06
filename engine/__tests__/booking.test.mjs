/**
 * اختبارات إدارة المواعيد الفعلية: بحث/تعديل/إلغاء/تأكيد/idempotency — فوق extension_operations حقيقية.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { executeInternalTool, resolveToolCall, computeAvailableSlots } from '../extensions/registry.js';

// قاعدة وهمية واقعية (سلاسل PostgREST حقيقية)
function fakeDb() {
  const tables = {};
  let seq = 0;
  const T = (n) => (tables[n] = tables[n] || []);

  // سلسلة استعلام مرنة تدعم كل عمليات PostgREST المستعملة (مع مرشحات تراكمية)
  const makeChain = (n, preds = []) => {
    const match = (r) => preds.every((p) => p(r));
    const clone = (extra) => makeChain(n, [...preds, extra]);
    const c = {
      select: () => c, eq: (k, v) => clone((r) => String(r[k]) === String(v)),
      neq: (k, v) => clone((r) => String(r[k]) !== String(v)),
      gte: (k, v) => clone((r) => new Date(r[k] || 0).getTime() >= new Date(v).getTime()),
      lte: (k, v) => clone((r) => new Date(r[k] || 9e15).getTime() <= new Date(v).getTime()),
      not: (k, op, v) => clone((r) => String(r[k]) !== String(v)),
      contains: (k, v) => clone((r) => { const d = r[k]; return d && typeof d === 'object' ? JSON.stringify(d).includes(JSON.stringify(v).slice(1, -1)) : true; }),
      in: (k, arr) => clone((r) => (Array.isArray(arr) ? arr : []).map(String).includes(String(r[k]))),
      order: () => c, range: () => c,
      // limit() في PostgREST الحقيقي يعيد builder يدعم maybeSingle/single — نطابق ذلك
      limit: () => ({
        then: (res) => res({ data: T(n).filter(match) }),
        maybeSingle: () => ({ then: (res) => res({ data: T(n).filter(match)[0] || null }) }),
        single: () => ({ then: (res) => res({ data: T(n).filter(match)[0] || null, error: null }) }),
      }),
      then: (res) => res({ data: T(n).filter(match) }),
      maybeSingle: () => ({ then: (res) => res({ data: T(n).filter(match)[0] || null }) }),
      single: () => ({ then: (res) => res({ data: T(n).filter(match)[0] || null, error: null }) }),
    };
    // insert/update تعمل على الصفوف المطابقة
    c.insert = (row) => { const full = { id: ++seq, created_at: new Date().toISOString(), ...row }; T(n).push(full); return { select: () => ({ single: () => ({ then: (res) => res({ data: full, error: null }) }) }) }; };
    c.update = (patch) => { const rows = T(n).filter(match); rows.forEach((r) => Object.assign(r, patch, { updated_at: new Date().toISOString() })); return { select: () => ({ maybeSingle: () => ({ then: (res) => res({ data: rows[0] || null }) }) }), eq: () => c }; };
    c.delete = () => ({ then: (res) => res({ error: null }) });
    return c;
  };
  return { from: (n) => makeChain(n), _tables: tables };
}

const ORG = '11111111-1111-1111-1111-111111111111';
const ctx = { organization_id: ORG, agent_id: 'a', channel: 'phone' };
// عزل حقيقي: كل اختبار قاعدة بياناته الخاصة (لا حالة مشتركة تسبب فشلاً عشوائياً)
const freshDb = () => fakeDb();

describe('إدارة المواعيد الفعلية', () => {
  test('حجز موعد يعيد مرجعاً ويحفظ فعلياً', async () => {
    const db = freshDb();
    const r = await executeInternalTool({ extCode: 'booking', toolName: 'book_appointment',
      toolInput: { date: 'غداً', time: '10:30', customer_name: 'سعد', customer_phone: '0551234567' },
      ctx, supabase: db });
    assert.ok(r.ok);
    assert.match(r.ref, /^BK-/);
    assert.ok(db._tables.extension_operations.some((x) => x.ref === r.ref), 'حُفظ فعلاً');
  });

  test('idempotency: نفس الحجز مرة أخرى لا ينشئ مكرراً', async () => {
    const db = freshDb();
    const r1 = await executeInternalTool({ extCode: 'booking', toolName: 'book_appointment',
      toolInput: { date: '2026-11-27', time: '14:00', customer_name: 'منى', customer_phone: '0559999999', idempotency_key: 'test-key-1' }, ctx, supabase: db });
    const before = db._tables.extension_operations.length;
    const r2 = await executeInternalTool({ extCode: 'booking', toolName: 'book_appointment',
      toolInput: { date: '2026-11-27', time: '14:00', customer_name: 'منى', customer_phone: '0559999999', idempotency_key: 'test-key-1' }, ctx, supabase: db });
    assert.equal(db._tables.extension_operations.length, before, 'لم يُنشأ صف جديد');
    assert.equal(r2.ref, r1.ref, 'أعيد نفس المرجع');
    assert.ok(r2.idempotent);
  });

  test('بحث موعد بجوال المريض يعثر عليه', async () => {
    const db = freshDb();
    const b = await executeInternalTool({ extCode: 'booking', toolName: 'book_appointment',
      toolInput: { date: 'غداً', time: '10:30', customer_name: 'سعد', customer_phone: '0551234567' }, ctx, supabase: db });
    assert.ok(b.ok, 'أنشأ الحجز: ' + b.message);
    const r = await executeInternalTool({ extCode: 'booking', toolName: 'appointment_search',
      toolInput: { customer_phone: '0551234567' }, ctx, supabase: db });
    assert.ok(r.ok, r.message);
    assert.equal(r.items.length, 1);
    assert.match(r.items[0].ref, /^BK-/);
  });

  test('بحث بمعلومات خاطئة → صادق «ما لقيت»', async () => {
    const db = freshDb();
    const r = await executeInternalTool({ extCode: 'booking', toolName: 'appointment_search',
      toolInput: { customer_phone: '0500000000' }, ctx, supabase: db });
    assert.equal(r.ok, false);
    assert.match(r.message, /ما لقيت/);
  });

  test('تعديل موعد: وقت محجوز لمريض آخر → رفض مع عرض البدائل', async () => {
    const db = freshDb();
    // حجزان لمريضين مختلفين على نفس اليوم — نتحقق من نجاح كليهما أولاً (bna صادقة)
    const other = await executeInternalTool({ extCode: 'booking', toolName: 'book_appointment',
      toolInput: { date: '2026-12-01', time: '11:00', customer_name: 'راجح', customer_phone: '0557777777' }, ctx, supabase: db });
    assert.ok(other.ok, 'حجز راجح: ' + other.message);
    const mine = await executeInternalTool({ extCode: 'booking', toolName: 'book_appointment',
      toolInput: { date: '2026-12-01', time: '09:00', customer_name: 'فيصل', customer_phone: '0556666666' }, ctx, supabase: db });
    assert.ok(mine.ok, 'حجز فيصل: ' + mine.message);
    const r = await executeInternalTool({ extCode: 'booking', toolName: 'reschedule_appointment',
      toolInput: { booking_ref: mine.ref, new_date: '2026-12-01', new_time: '11:00', customer_phone: '0556666666' }, ctx, supabase: db });
    assert.equal(r.ok, false, 'الوقت محجوز لراجح — يجب رفضه');
    assert.equal(r.code, 'slot_taken');
    assert.ok(/المتاح/.test(r.message), 'يعرض البدائل: ' + r.message);
  });

  test('تعديل موعد إلى وقت متاح → نجاح وتحديث فعلي', async () => {
    const db = freshDb();
    const created = await executeInternalTool({ extCode: 'booking', toolName: 'book_appointment',
      toolInput: { date: 'غداً', time: '10:30', customer_name: 'سعد', customer_phone: '0551234567' }, ctx, supabase: db });
    assert.ok(created.ok);
    const ref = created.ref;
    const r = await executeInternalTool({ extCode: 'booking', toolName: 'reschedule_appointment',
      toolInput: { booking_ref: ref, new_date: 'غداً', new_time: '16:30', customer_phone: '0551234567' }, ctx, supabase: db });
    assert.ok(r.ok, r.message);
    const row = db._tables.extension_operations.find((x) => x.ref === ref);
    assert.equal(row.detail.time, '16:30', 'حُدّث الوقت فعلياً');
    assert.ok(String(row.detail.rescheduled_from || '').includes('10:30'), 'سجل الوقت السابق فعلياً: ' + row.detail.rescheduled_from);
  });

  test('تعديل موعد لجوال خاطئ → رفض تحقق المريض', async () => {
    const db = freshDb();
    const created = await executeInternalTool({ extCode: 'booking', toolName: 'book_appointment',
      toolInput: { date: 'غداً', time: '10:30', customer_name: 'سعد', customer_phone: '0551234567' }, ctx, supabase: db });
    const r = await executeInternalTool({ extCode: 'booking', toolName: 'reschedule_appointment',
      toolInput: { booking_ref: created.ref, new_date: 'غداً', new_time: '17:00', customer_phone: '0550000000' }, ctx, supabase: db });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'patient_mismatch');
  });

  test('إلغاء موعد: تأكيد الحالة canceled فعلياً', async () => {
    const db = freshDb();
    const created = await executeInternalTool({ extCode: 'booking', toolName: 'book_appointment',
      toolInput: { date: 'غداً', time: '10:30', customer_name: 'سعد', customer_phone: '0551234567' }, ctx, supabase: db });
    const ref = created.ref;
    const r = await executeInternalTool({ extCode: 'booking', toolName: 'cancel_appointment',
      toolInput: { booking_ref: ref, reason: 'ظروف', customer_phone: '0551234567' }, ctx, supabase: db });
    assert.ok(r.ok);
    const row = db._tables.extension_operations.find((x) => x.ref === ref);
    assert.equal(row.status, 'canceled', 'الحالة تغيّرت فعلياً');
  });

  test('إلغاء مرجع ملغي ثانية → صادق «ملغي مسبقاً»', async () => {
    const db = freshDb();
    // ننشئ حجزاً، نلغيه، ثم نحاول إلغاءه ثانية بنفس المرجع (البحث يستثني الملغي — نستخدم المرجع مباشرة)
    const b = await executeInternalTool({ extCode: 'booking', toolName: 'book_appointment',
      toolInput: { date: '2026-12-02', time: '13:00', customer_name: 'نواف', customer_phone: '0555555555' }, ctx, supabase: db });
    const ref = b.ref;
    const c1 = await executeInternalTool({ extCode: 'booking', toolName: 'cancel_appointment',
      toolInput: { booking_ref: ref, reason: 'x', customer_phone: '0555555555' }, ctx, supabase: db });
    assert.ok(c1.ok, 'الإلغاء الأول نجح');
    const r2 = await executeInternalTool({ extCode: 'booking', toolName: 'cancel_appointment',
      toolInput: { booking_ref: ref, reason: 'x', customer_phone: '0555555555' }, ctx, supabase: db });
    assert.equal(r2.ok, false);
    assert.equal(r2.code, 'already_canceled');
  });

  test('الحجز المعلق → confirm يحوّله confirmed', async () => {
    const db = freshDb();
    const b = await executeInternalTool({ extCode: 'booking', toolName: 'book_appointment',
      toolInput: { date: 'غداً', time: '12:00', customer_name: 'خالد', customer_phone: '0558888888' }, ctx, supabase: db });
    db._tables.extension_operations.find((x) => x.ref === b.ref).status = 'pending';
    const r = await executeInternalTool({ extCode: 'booking', toolName: 'confirm_appointment',
      toolInput: { booking_ref: b.ref, customer_phone: '0558888888' }, ctx, supabase: db });
    assert.ok(r.ok);
    const row = db._tables.extension_operations.find((x) => x.ref === b.ref);
    assert.equal(row.status, 'confirmed');
  });

  test('صلاحيات: التعديل يحتاج منح appointment_search ضمن allowed', () => {
    const res = resolveToolCall({ config: { extension_code: 'booking', status: 'enabled', permissions: ['book_appointment'], allowed_channels: ['phone'] }, agentId: null, channel: 'phone', toolName: 'reschedule_appointment', toolInput: { booking_ref: 'X', new_date: 'x', new_time: 'y' }, confirmed: true });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'permission_missing');
  });

  test('حساب المتاح يستثني المحجوز فعلاً', () => {
    const slots = computeAvailableSlots({ businessHours: '09:00-11:00', slotMinutes: 60, bookedSlots: ['10:00'], date: 'غداً' });
    assert.deepEqual(slots.slots, ['09:00']);
  });
});

/* الهوية ونطاق المستأجر في نواة العيادة المهيكلة (clinic_appointments) */
describe('نواة العيادة: الهوية إلزامية والعزل بالنطاق', () => {
  const seed = (overrides = {}) => {
    const db = freshDb();
    db._tables.clinics = [{ id: 'c-1', organization_id: ORG, name: 'عيادة الاختبار', display_name: 'عيادة الاختبار', permissions: {}, setup_completed: true }];
    db._tables.clinic_appointments = [{
      id: 'ap-1', organization_id: ORG, clinic_id: 'c-1', patient_phone: '0551234567', status: 'confirmed',
      starts_at: '2026-12-10T07:00:00.000Z', ends_at: '2026-12-10T07:30:00.000Z', ...overrides,
    }];
    return db;
  };

  test('إلغاء بلا جوال مسجل → مرفوض ولا تُغيَّر الحالة', async () => {
    const db = seed();
    const r = await executeInternalTool({ extCode: 'clinic', toolName: 'appointment.cancel',
      toolInput: { appointment_id: 'ap-1' }, ctx, supabase: db });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'identity_required');
    assert.equal(db._tables.clinic_appointments[0].status, 'confirmed', 'لم تتغير الحالة');
  });

  test('تعديل بلا جوال مسجل → مرفوض ولا يُغيَّر الوقت', async () => {
    const db = seed();
    const r = await executeInternalTool({ extCode: 'clinic', toolName: 'appointment.reschedule',
      toolInput: { appointment_id: 'ap-1', new_date: '2026-12-11', new_time: '10:00' }, ctx, supabase: db });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'identity_required');
    assert.equal(db._tables.clinic_appointments[0].starts_at, '2026-12-10T07:00:00.000Z', 'لم يتغير الوقت');
  });

  test('موعد من شركة أخرى لا يُلغى بنفس clinic_id (عزل بالنطاق)', async () => {
    const db = seed({ organization_id: '22222222-2222-2222-2222-222222222222' });
    const r = await executeInternalTool({ extCode: 'clinic', toolName: 'appointment.cancel',
      toolInput: { appointment_id: 'ap-1', patient_phone: '0551234567' }, ctx, supabase: db });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'not_found');
    assert.equal(db._tables.clinic_appointments[0].status, 'confirmed', 'لم تتغير حالة موعد شركة أخرى');
  });

  test('جوال مطابق → الإلغاء ينفَّذ فعلاً', async () => {
    const db = seed();
    const r = await executeInternalTool({ extCode: 'clinic', toolName: 'appointment.cancel',
      toolInput: { appointment_id: 'ap-1', patient_phone: '0551234567' }, ctx, supabase: db });
    assert.equal(r.ok, true, r.message || r.honest_reply);
    assert.equal(db._tables.clinic_appointments[0].status, 'cancelled');
  });
});
