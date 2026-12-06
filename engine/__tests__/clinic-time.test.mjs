/**
 * «اليوم» في العيادة بتوقيت الرياض لا UTC — الاختبار يثبت الفرق فعلياً.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { clinicDayKey, isSameClinicDay, clinicTimezone, clinicHour, DEFAULT_TIMEZONE } from '../clinic/time.js';

describe('تواريخ العيادة — التوقيت المحلي', () => {
  test('ليلة الرياض تُحسب اليوم التالي بينما UTC ما زال في اليوم السابق', () => {
    const lateNight = new Date('2026-12-10T21:30:00.000Z'); // 00:30 في الرياض
    assert.equal(lateNight.toISOString().slice(0, 10), '2026-12-10', 'UTC يظنها العاشر');
    assert.equal(clinicDayKey(lateNight, 'Asia/Riyadh'), '2026-12-11', 'الرياض تعرف أنها الحادي عشر');
  });

  test('الحد الفاصل 20:59Z مقابل 21:00Z بالرياض', () => {
    assert.equal(clinicDayKey('2026-12-10T20:59:00.000Z', 'Asia/Riyadh'), '2026-12-10');
    assert.equal(clinicDayKey('2026-12-10T21:00:00.000Z', 'Asia/Riyadh'), '2026-12-11');
  });

  test('مقارنة يومين عبر المناطق الزمنية', () => {
    assert.equal(isSameClinicDay('2026-12-10T19:00:00.000Z', '2026-12-10T22:00:00.000Z', 'Asia/Riyadh'), false);
    assert.equal(isSameClinicDay('2026-12-10T08:00:00.000Z', '2026-12-10T19:00:00.000Z', 'Asia/Riyadh'), true);
  });

  test('توقيت غير صالح أو غائب يرجع للرياض افتراضياً', () => {
    assert.equal(clinicTimezone(undefined), DEFAULT_TIMEZONE);
    assert.equal(clinicTimezone(''), DEFAULT_TIMEZONE);
    assert.equal(clinicTimezone('Asia/Riyadh'), 'Asia/Riyadh');
    assert.equal(clinicTimezone('Europe/London'), 'Europe/London');
  });

  test('تاريخ غير صالح يرجع null بدل قيمة مضللة', () => {
    assert.equal(clinicDayKey('not-a-date'), null);
    assert.equal(isSameClinicDay('not-a-date', new Date(), 'Asia/Riyadh'), false);
  });

  test('ساعة اليوم بالتوقيت المحلي', () => {
    assert.equal(clinicHour('2026-12-10T21:30:00.000Z', 'Asia/Riyadh'), 0);
    assert.equal(clinicHour('2026-12-10T05:00:00.000Z', 'Asia/Riyadh'), 8);
  });
});
