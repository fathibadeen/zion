/**
 * اختبارات تأكيد الحجز قبل الحفظ.
 * السبب: كان الحجز يُحفظ بمجرد اكتمال رقم ويوم، فحُفظ حجز بوقت خطأ.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  createBookingFlow, isBookingComplete, handleBookingTurn, markBookingSaved,
} from '../voice/booking-flow.js';

const PHONE_WORDS = 'صفر خمسة ثلاثة واحد اثنين اربعة ثلاثة صفر صفر واحد';
const ASK_BOOKING = `أبغى أحجز استشارة بكرة الساعة 5 العصر ورقمي ${PHONE_WORDS}`;

describe('تأكيد الحجز قبل الحفظ', () => {
  test('البيانات تكتمل → سؤال تأكيد، ولا يُحفظ شيء بعد', () => {
    const booking = createBookingFlow();
    const step = handleBookingTurn(booking, ASK_BOOKING);
    assert.equal(step.action, 'ask');
    assert.equal(booking.saved, false, 'لا حجز قبل التأكيد');
    assert.equal(booking.awaiting_confirm, true);
    assert.equal(booking.phone, '0531243001');
    assert.equal(booking.service, 'استشارة');
    // الملخص المنطوق يحمل البيانات الصحيحة سؤالاً
    assert.match(step.message, /استشارة/);
    assert.match(step.message, /بكره/);
    assert.match(step.message, /الساعة 5 العصر/);
    assert.doesNotMatch(step.message, /الساعة الساعه/, 'لا تكرار لكلمة الساعة');
    assert.match(step.message, /صفر خمسة ثلاثة واحد/);
    assert.match(step.message, /صح؟$/);
  });

  test('«نعم» بعد السؤال → حفظ بمرجع', () => {
    const booking = createBookingFlow();
    handleBookingTurn(booking, ASK_BOOKING);
    const step = handleBookingTurn(booking, 'نعم');
    assert.equal(step.action, 'save');
    const code = markBookingSaved(booking);
    assert.match(code, /^BK-/);
    assert.equal(booking.saved, true);
    assert.equal(booking.awaiting_confirm, false);
  });

  test('تصحيح اليوم قبل التأكيد → سؤال جديد باليوم الصحيح', () => {
    const booking = createBookingFlow();
    handleBookingTurn(booking, ASK_BOOKING);
    const step = handleBookingTurn(booking, 'لا الخميس مو بكرة');
    assert.equal(step.action, 'ask');
    assert.equal(booking.date, 'الخميس');
    assert.match(step.message, /الخميس/);
    assert.doesNotMatch(step.message, /يوم بكره/);
    assert.equal(booking.saved, false);
  });

  test('تصحيح الوقت قبل التأكيد → لا يُحفظ الوقت القديم', () => {
    const booking = createBookingFlow();
    handleBookingTurn(booking, ASK_BOOKING);
    const step = handleBookingTurn(booking, 'لا الساعة 6 العصر');
    assert.equal(step.action, 'ask');
    assert.match(step.message, /6 العصر/);
    assert.equal(booking.saved, false);
    // وبعد التأكيد يُحفظ الوقت المصحَّح
    assert.equal(handleBookingTurn(booking, 'نعم').action, 'save');
    assert.match(booking.time, /6/);
  });

  test('رفض بلا تعديل → يعيد السؤال ولا يحفظ', () => {
    const booking = createBookingFlow();
    handleBookingTurn(booking, ASK_BOOKING);
    const step = handleBookingTurn(booking, 'لا');
    assert.equal(step.action, 'ask');
    assert.equal(booking.saved, false);
    assert.equal(booking.awaiting_confirm, true);
  });

  test('كلام جديد قبل التأكيد لا يُحفظ كموافقة', () => {
    const booking = createBookingFlow();
    handleBookingTurn(booking, ASK_BOOKING);
    const step = handleBookingTurn(booking, 'وكم السعر؟');
    assert.equal(step.action, 'ask');
    assert.equal(booking.saved, false);
  });

  test('بيانات ناقصة (جوال فقط أو بلا وقت) → لا سؤال ولا حفظ', () => {
    const b1 = createBookingFlow();
    assert.equal(handleBookingTurn(b1, `رقمي ${PHONE_WORDS}`).action, 'none');
    assert.equal(isBookingComplete(b1), false);

    const b2 = createBookingFlow();
    assert.equal(handleBookingTurn(b2, 'أبغى موعد بكرة ورقمي خمسة صفر واحد').action, 'none');
    assert.equal(b2.phone, null, 'الرقم الناقص لا يُقبل');
    assert.equal(b2.saved, false);
  });

  test('رقم ناقص ثم رقم صحيح → يسأل التأكيد بالرقم الصحيح', () => {
    const booking = createBookingFlow();
    handleBookingTurn(booking, 'أبغى موعد بكرة الساعة 5 ورقمي خمسة صفر واحد');
    assert.equal(booking.phone, null);
    const step = handleBookingTurn(booking, `رقمي ${PHONE_WORDS}`);
    assert.equal(step.action, 'ask');
    assert.equal(booking.phone, '0531243001');
    assert.match(step.message, /صفر خمسة ثلاثة واحد اثنين/);
  });

  test('بعد الحفظ لا حجز ثانٍ ولا سؤال آخر', () => {
    const booking = createBookingFlow();
    handleBookingTurn(booking, ASK_BOOKING);
    assert.equal(handleBookingTurn(booking, 'نعم').action, 'save');
    markBookingSaved(booking);
    assert.equal(handleBookingTurn(booking, 'نعم').action, 'none');
    assert.equal(handleBookingTurn(booking, ASK_BOOKING).action, 'none');
    assert.match(booking.code, /^BK-/);
  });

  test('المرجع لا يتغير عند الحفظ مرتين', () => {
    const booking = createBookingFlow();
    handleBookingTurn(booking, ASK_BOOKING);
    handleBookingTurn(booking, 'نعم');
    const first = markBookingSaved(booking);
    assert.equal(markBookingSaved(booking), first);
  });
});
