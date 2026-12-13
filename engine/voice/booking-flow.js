/**
 * مسار الحجز في المكالمة: جمع البيانات → سؤال تأكيد → حفظ بعد «نعم» فقط.
 *
 * السبب: كان الحجز يُحفظ بمجرد التقاط رقم جوال ويوم، فحُفظ حجز بوقت أو خدمة
 * خطأ. الآن لا يُحفظ شيء قبل أن يؤكد المتصل ملخص البيانات الذي يُقرأ عليه.
 *
 * الوحدة نقية (بلا شبكة أو LiveKit) حتى تُختبر آلياً.
 */
import {
  extractSaudiPhone, detectDatePhrase, detectTimePhrase,
  hasBookingIntent, detectConfirmation, phoneToSpeech,
} from './arabic-utils.js';

export function createBookingFlow() {
  return {
    service: null, date: null, time: null, phone: null,
    code: null, saved: false, awaiting_confirm: false, confirmed: false,
  };
}

/** البيانات مكتملة: جوال صالح + يوم + وقت. */
export function isBookingComplete(booking) {
  return Boolean(booking && booking.phone && booking.date && booking.time);
}

/** يقرأ نص المتصل إلى خانات الحجز، ويعيد true إن تغيّر شيء. */
export function captureBookingSlots(booking, text) {
  const before = [booking.service, booking.date, booking.time, booking.phone];
  const phone = extractSaudiPhone(text);
  if (phone) booking.phone = phone;
  const date = detectDatePhrase(text);
  if (date) booking.date = date;
  const time = detectTimePhrase(text);
  if (time) booking.time = time;
  if (hasBookingIntent(text) && !booking.service) {
    if (/استشار/.test(text)) booking.service = 'استشارة';
    else if (/كشف/.test(text)) booking.service = 'كشف';
    else if (/موعد|حجز|احجز|أحجز/.test(text)) booking.service = 'موعد';
  }
  return before.some((v, i) => v !== [booking.service, booking.date, booking.time, booking.phone][i]);
}

/** ملخص منطوق للتأكيد، مثل «الحجز استشارة، يوم بكرة، الساعة 5 العصر، جوال صفر خمسة...». */
export function bookingSummarySpoken(booking) {
  const parts = [`الحجز ${booking.service || 'موعد'}`];
  if (booking.date) parts.push(`يوم ${booking.date}`);
  if (booking.time) {
    // النص الملتقط قد يبدأ بـ«الساعه» أصلاً — لا نكررها
    const time = String(booking.time).replace(/^الساعه/, 'الساعة');
    parts.push(/^الساعة\s/.test(time) ? time : `الساعة ${time}`);
  }
  if (booking.phone) parts.push(`جوال ${phoneToSpeech(booking.phone)}`);
  return parts.join('، ');
}

export function bookingConfirmQuestion(booking) {
  return `${bookingSummarySpoken(booking)}. صح؟`;
}

/** يثبت الحجز ويعطيه مرجعاً — يُستدعى بعد تأكيد المتصل فقط. */
export function markBookingSaved(booking) {
  if (booking.saved) return booking.code;
  booking.code = `BK-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
  booking.saved = true;
  booking.awaiting_confirm = false;
  return booking.code;
}

/**
 * يدير دورة الحجز في الدور الحالي.
 * يعيد `action`:
 * - `ask`: اسأل التأكيد (أو أعد السؤال بعد تعديل) ثم أنهِ الدور بلا حفظ.
 * - `save`: المتصل أكّد والبيانات مكتملة → احفظ.
 * - `none`: لا شيء؛ يُكمل الوكيل جمعه للبيانات الناقصة عبر النموذج.
 */
export function handleBookingTurn(booking, text) {
  if (booking.saved) return { action: 'none' };

  const changed = captureBookingSlots(booking, text);

  if (booking.awaiting_confirm) {
    const decision = detectConfirmation(text);
    // «نعم» مع بيانات جديدة تعني تعديلاً لا تأكيداً — نعيد الملخص الجديد
    if (decision === 'yes' && !changed && isBookingComplete(booking)) {
      return { action: 'save' };
    }
    if (!isBookingComplete(booking)) {
      // نقصت بيانات بعد التعديل → النموذج يسأل عن الناقص
      booking.awaiting_confirm = false;
      return { action: 'none' };
    }
    booking.awaiting_confirm = true;
    return { action: 'ask', message: bookingConfirmQuestion(booking) };
  }

  if (isBookingComplete(booking)) {
    booking.awaiting_confirm = true;
    return { action: 'ask', message: bookingConfirmQuestion(booking) };
  }
  return { action: 'none' };
}
