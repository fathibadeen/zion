/**
 * اختبارات منطق التذكيرات — دوال نقية: لا شبكة ولا قاعدة بيانات.
 * تتحقق من: الاستحقاق، منع التكرار، حالة الإلغاء بصيغتيها، وصدق السجل.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  collectClinicReminders, collectLegacyReminders, reminderLogRow,
  clinicReminderRef, isCancelled, isReminderDue, maskPhone,
  reminderHours, splitClinicLogs, reminderOutcomeCounts, REMINDER_HOURS_DEFAULT, REMINDER_ACTION,
} from '../clinic/reminders.js';

const NOW = new Date('2026-12-10T09:00:00.000Z');
const inHours = (h) => new Date(NOW.getTime() + h * 3600_000).toISOString();
const appt = (o = {}) => ({
  id: 'abcdef12-3456-7890', organization_id: 'org-1', status: 'confirmed',
  patient_phone: '0551234567', starts_at: inHours(2), channel: 'phone', ...o,
});

describe('تذكيرات العيادة — الاستحقاق ومنع التكرار', () => {
  test('موعد بعد ساعتين يُدرَج كتذكير مستحق (افتراضي ساعتان)', () => {
    const r = collectClinicReminders({ appointments: [appt()], now: NOW, existingRefs: new Set() });
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].source, 'clinic');
    assert.equal(r.items[0].reminder_type, 'reminder');
    assert.match(r.items[0].ref, /^APT-/);
  });

  test('موعد بعد 10 ساعات ليس مستحقاً بعد', () => {
    const r = collectClinicReminders({ appointments: [appt({ starts_at: inHours(10) })], now: NOW });
    assert.equal(r.items.length, 0);
    assert.equal(r.skipped.not_due, 1);
  });

  test('الموعد المسجَّل مسبقاً لا يتكرر (idempotency)', () => {
    const ref = clinicReminderRef('abcdef12-3456-7890');
    const r = collectClinicReminders({ appointments: [appt()], now: NOW, existingRefs: new Set([ref]) });
    assert.equal(r.items.length, 0);
    assert.equal(r.skipped.already_recorded, 1);
  });

  test('الإلغاء بصيغتيه cancelled و canceled لا يُذكَّر أبداً', () => {
    const r = collectClinicReminders({
      appointments: [appt({ id: 'a1', status: 'cancelled' }), appt({ id: 'a2', status: 'canceled' }), appt({ id: 'a3', status: 'failed' })],
      now: NOW,
    });
    assert.equal(r.items.length, 0);
    assert.equal(r.skipped.cancelled, 3);
  });

  test('موعد بلا جوال لا يُذكَّر (لا قناة تواصل)', () => {
    const r = collectClinicReminders({ appointments: [appt({ patient_phone: null })], now: NOW });
    assert.equal(r.items.length, 0);
    assert.equal(r.skipped.no_phone, 1);
  });

  test('موعد معلّق → طلب تأكيد لا مجرد تذكير', () => {
    const r = collectClinicReminders({ appointments: [appt({ status: 'pending' })], now: NOW });
    assert.equal(r.items[0].reminder_type, 'confirmation_request');
  });

  test('موعد ماضٍ أو خارج نافذة الـ48 ساعة لا يُدرَج', () => {
    const past = collectClinicReminders({ appointments: [appt({ starts_at: inHours(-1) })], now: NOW });
    const far = collectClinicReminders({ appointments: [appt({ starts_at: inHours(60) })], now: NOW });
    assert.equal(past.items.length, 0);
    assert.equal(past.skipped.out_of_window, 1);
    assert.equal(far.items.length, 0);
    assert.equal(far.skipped.out_of_window, 1);
  });

  test('إعداد التذكير لكل شركة يُحترم', () => {
    const r = collectClinicReminders({
      appointments: [appt({ starts_at: inHours(10) })], now: NOW,
      hoursFor: () => 24,
    });
    assert.equal(r.items.length, 1, 'مع 24 ساعة صار موعد الغد مستحقاً الآن');
  });
});

describe('تذكيرات الحجوزات القديمة (extension_operations)', () => {
  const booking = (o = {}) => ({
    id: 'b1', ref: 'BK-ABC123', organization_id: 'org-1', customer_phone: '0559999999',
    status: 'confirmed', scheduled_at: inHours(24), detail: { reminder_hours: 24 }, channel: 'phone', ...o,
  });

  test('reminder_hours المحفوظ في الحجز يُحترم', () => {
    const r = collectLegacyReminders({ bookings: [booking()], now: NOW });
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].reminder_hours, 24);
    assert.equal(r.items[0].source, 'legacy_booking');
  });

  test('حجز ملغي بصيغة canceled لا يُذكَّر', () => {
    const r = collectLegacyReminders({ bookings: [booking({ status: 'canceled' })], now: NOW });
    assert.equal(r.items.length, 0);
    assert.equal(r.skipped.cancelled, 1);
  });

  test('حجز مسجَّل مسبقاً لا يتكرر', () => {
    const r = collectLegacyReminders({ bookings: [booking()], now: NOW, existingRefs: new Set(['BK-ABC123']) });
    assert.equal(r.items.length, 0);
    assert.equal(r.skipped.already_recorded, 1);
  });
});

describe('سجل التذكير — لا ادعاء إرسال', () => {
  const item = {
    source: 'clinic', ref: 'APT-ABCDEF12', organization_id: 'org-1', channel: 'phone',
    at: inHours(2), reminder_hours: 2, reminder_type: 'reminder', phone_masked: '••••••4567',
  };

  test('بلا قناة → awaiting_channel وdispatch: not_sent', () => {
    const row = reminderLogRow(item, { channelReady: false, now: NOW });
    assert.equal(row.result, 'awaiting_channel');
    assert.equal(row.detail.dispatch, 'not_sent');
    assert.equal(row.external_ref, 'APT-ABCDEF12');
    assert.equal(row.action, 'appointment.reminder_sent');
    assert.equal(row.extension_code, 'clinic');
  });

  test('مع قناة → queued وليس success', () => {
    const row = reminderLogRow(item, { channelReady: true, now: NOW });
    assert.equal(row.result, 'queued');
    assert.notEqual(row.result, 'success');
    assert.equal(row.detail.dispatch, 'not_sent');
  });

  test('لا يُخزَّن الجوال كاملاً في السجل', () => {
    assert.equal(maskPhone('0551234567'), '••••••••67', 'يُكشف آخر رقمن فقط');
    const row = reminderLogRow(item, { channelReady: true, now: NOW });
    assert.ok(!JSON.stringify(row).includes('0551234567'));
  });

  test('isCancelled وisReminderDue يطابقان الصيغتين والحساب', () => {
    assert.equal(isCancelled('cancelled'), true);
    assert.equal(isCancelled('canceled'), true);
    assert.equal(isCancelled('confirmed'), false);
    assert.equal(isReminderDue(inHours(2), NOW.getTime(), 2), true);
    assert.equal(isReminderDue(inHours(3), NOW.getTime(), 2), false);
  });
});

describe('reminder_hours = 0 يعني إيقاف التذكيرات', () => {
  test('0 قيمة صريحة لا تُستبدل بالافتراضي، والفراغ يُستبدل', () => {
    assert.equal(reminderHours(0), 0);
    assert.equal(reminderHours('0'), 0);
    assert.equal(reminderHours(null), REMINDER_HOURS_DEFAULT);
    assert.equal(reminderHours(undefined), REMINDER_HOURS_DEFAULT);
    assert.equal(reminderHours(''), REMINDER_HOURS_DEFAULT);
    assert.equal(reminderHours(24), 24);
  });

  test('0 تجعل isReminderDue ترجع false مهما اقترب الموعد', () => {
    assert.equal(isReminderDue(inHours(1), NOW.getTime(), 0), false);
    assert.equal(isReminderDue(inHours(0.1), NOW.getTime(), 0), false);
  });

  test('موعد العيادة لا يُدرَج عند التوقيف ويُحسب في skipped.disabled', () => {
    const r = collectClinicReminders({ appointments: [appt()], now: NOW, hoursFor: () => 0 });
    assert.equal(r.items.length, 0);
    assert.equal(r.skipped.disabled, 1);
  });

  test('حجز قديم بـ reminder_hours = 0 لا يُدرَج', () => {
    const r = collectLegacyReminders({
      bookings: [{ id: 'b1', ref: 'BK-ZERO01', organization_id: 'org-1', customer_phone: '0559999999', status: 'confirmed', scheduled_at: inHours(1), detail: { reminder_hours: 0 } }],
      now: NOW,
    });
    assert.equal(r.items.length, 0);
    assert.equal(r.skipped.disabled, 1);
  });
});

describe('نظرة العيادة: التذكيرات ليست عمليات وكيل', () => {
  const logs = [
    { action: 'clinic.appointment.create', result: 'success' },
    { action: 'clinic.appointment.cancel', result: 'failed' },
    { action: REMINDER_ACTION, result: 'queued' },
    { action: REMINDER_ACTION, result: 'awaiting_channel' },
    { action: REMINDER_ACTION, result: 'queued' },
  ];

  test('سجلات appointment.reminder_sent تُفصل ولا تظهر في failure_reasons', () => {
    const { agent, reminders } = splitClinicLogs(logs);
    assert.equal(agent.length, 2);
    assert.equal(reminders.length, 3);
    const failed = agent.filter((l) => l.result !== 'success');
    assert.equal(failed.length, 1);
    assert.deepEqual([...new Set(failed.map((l) => l.action))], ['clinic.appointment.cancel']);
  });

  test('عمليات الوكيل بلا أي فشل ناتج من التذكيرات (regression)', () => {
    const onlyReminders = logs.filter((l) => l.action === REMINDER_ACTION);
    const { agent } = splitClinicLogs(onlyReminders);
    assert.equal(agent.length, 0, 'لا تُحسب التذكيرات عملاً للوكيل');
    const total = agent.length;
    const ok = agent.filter((l) => l.result === 'success').length;
    assert.equal(total - ok, 0, 'ops_failed = 0 ولو كانت كل السجلات awaiting_channel');
  });

  test('أعداد التذكيرات تُعرض منفصلة وبحالاتها', () => {
    const { reminders } = splitClinicLogs(logs);
    assert.deepEqual(reminderOutcomeCounts(reminders), { total: 3, queued: 2, awaiting_channel: 1 });
  });
});
