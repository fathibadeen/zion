/**
 * تواريخ العيادة — التوقيت المحلي للعيادة لا UTC.
 * «مواعيد اليوم» في الرياض تبدأ قبل UTC بثلاث ساعات؛ الحساب بـUTC يُظهر
 * مواعيد الغد (أو يخفي مواعيد الليلة) — خطأ حقيقي في العدّ.
 */

export const DEFAULT_TIMEZONE = 'Asia/Riyadh';

export function clinicTimezone(tz) {
  return typeof tz === 'string' && tz.includes('/') ? tz : DEFAULT_TIMEZONE;
}

/** مفتاح اليوم بصيغة YYYY-MM-DD في توقيت العيادة */
export function clinicDayKey(date, tz = DEFAULT_TIMEZONE) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: clinicTimezone(tz), year: 'numeric', month: '2-digit', day: '2-digit',
  });
  // en-CA يعطي YYYY-MM-DD
  return fmt.format(d);
}

export function isSameClinicDay(a, b, tz = DEFAULT_TIMEZONE) {
  const ka = clinicDayKey(a, tz);
  return ka != null && ka === clinicDayKey(b, tz);
}

/** ساعة اليوم (0-23) في توقيت العيادة — تُستخدم لعرض/تجميع الساعات */
export function clinicHour(date, tz = DEFAULT_TIMEZONE) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return null;
  const h = new Intl.DateTimeFormat('en-GB', { timeZone: clinicTimezone(tz), hour: '2-digit', hour12: false }).format(d);
  return Number(h);
}
