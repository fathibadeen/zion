/**
 * منطق التذكيرات — دوال نقية (بلا شبكة ولا قاعدة بيانات) ليمكن اختبارها فعلياً.
 *
 * مبدأ الصدق التشغيلي (§11 من خطة العيادة):
 *  - هذه الدوال تحدد «ما يستحق تذكيراً الآن» فقط. لا ترسل شيئاً ولا تدّعي الإرسال.
 *  - مصدر المواعيد هو clinic_appointments وحده (سجل موحد) — مع دعم سجلات
 *    extension_operations القديمة كاحتياط حتى لا تُفقد تذكيرات حجوزات سابقة.
 *  - مفردات الحالة موحّدة: 'cancelled' هو الصحيح، و'canceled' القديمة تُعامل كملغاة أيضاً.
 */

export const REMINDER_ACTION = 'appointment.reminder_sent';
export const REMINDER_HOURS_DEFAULT = 2;
export const LOOKAHEAD_HOURS = 48;
export const DUE_GRACE_MS = 15 * 60_000;

/** الحالات الملغاة بكل صيغها المرصودة في المشروع */
export const CANCELLED_STATUSES = ['cancelled', 'canceled'];
/** حالات الموعد التي يجوز التذكير بها */
export const CLINIC_REMINDER_STATUSES = ['confirmed', 'pending', 'rescheduled'];

export function isCancelled(status) {
  return CANCELLED_STATUSES.includes(String(status || '').toLowerCase());
}

/** مرجع ثابت للموعد — نفسه في كل تشغيل، وهو مفتاح منع التكرار */
export function clinicReminderRef(appointmentId) {
  return 'APT-' + String(appointmentId || '').slice(0, 8).toUpperCase();
}

export function maskPhone(phone) {
  const d = String(phone || '');
  return d ? d.replace(/\d(?=\d{2})/g, '•') : null;
}

export function reminderHours(value, fallback = REMINDER_HOURS_DEFAULT) {
  // null/undefined/'' = غير مضبوط → الافتراضي. أما 0 فهو قيمة صريحة: توقيف التذكيرات.
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 168) return fallback;
  return n;
}

export function reminderDueAt(atIso, hours = REMINDER_HOURS_DEFAULT) {
  const t = new Date(atIso).getTime();
  if (!Number.isFinite(t)) return null;
  return t - reminderHours(hours) * 3600_000;
}

/** مستحق إذا حان وقته (أو تأخر قليلاً)، مع مهلة سماح افتراضية 15 دقيقة */
export function isReminderDue(atIso, nowMs, hours = REMINDER_HOURS_DEFAULT, graceMs = DUE_GRACE_MS) {
  const h = Number(hours);
  if (h === 0) return false; // 0 = التذكيرات موقوفة لهذه الشركة/الحجز
  const due = reminderDueAt(atIso, h);
  return due != null && due <= nowMs + graceMs;
}

const emptySkipped = () => ({ cancelled: 0, no_phone: 0, out_of_window: 0, not_due: 0, already_recorded: 0, disabled: 0 });

/**
 * مواعيد العيادة المستحقة للتذكير.
 * @returns {{ items: object[], skipped: object }}
 */
export function collectClinicReminders({
  appointments = [], now = new Date(), existingRefs = new Set(),
  hoursFor = () => REMINDER_HOURS_DEFAULT, lookaheadHours = LOOKAHEAD_HOURS,
} = {}) {
  const nowMs = new Date(now).getTime();
  const horizonMs = nowMs + lookaheadHours * 3600_000;
  const items = [];
  const skipped = emptySkipped();

  for (const a of appointments) {
    if (!a || !a.starts_at) { skipped.out_of_window += 1; continue; }
    if (isCancelled(a.status)) { skipped.cancelled += 1; continue; }
    if (!CLINIC_REMINDER_STATUSES.includes(String(a.status || '').toLowerCase())) { skipped.cancelled += 1; continue; }
    const at = new Date(a.starts_at).getTime();
    if (!Number.isFinite(at) || at < nowMs || at > horizonMs) { skipped.out_of_window += 1; continue; }
    if (!a.patient_phone) { skipped.no_phone += 1; continue; }
    const ref = clinicReminderRef(a.id);
    if (existingRefs.has(ref)) { skipped.already_recorded += 1; continue; }
    const hours = reminderHours(hoursFor(a) ?? REMINDER_HOURS_DEFAULT);
    if (hours === 0) { skipped.disabled += 1; continue; }
    if (!isReminderDue(a.starts_at, nowMs, hours)) { skipped.not_due += 1; continue; }
    items.push({
      source: 'clinic',
      ref,
      appointment_id: a.id,
      organization_id: a.organization_id,
      channel: a.channel || 'phone',
      at: a.starts_at,
      reminder_hours: hours,
      reminder_type: String(a.status).toLowerCase() === 'pending' ? 'confirmation_request' : 'reminder',
      phone_masked: maskPhone(a.patient_phone),
    });
  }
  return { items, skipped };
}

/** حجوزات extension_operations القديمة (احتياط فقط — ليست مصدر الحقيقة) */
export function collectLegacyReminders({
  bookings = [], now = new Date(), existingRefs = new Set(),
  hoursFor = () => REMINDER_HOURS_DEFAULT, lookaheadHours = LOOKAHEAD_HOURS,
} = {}) {
  const nowMs = new Date(now).getTime();
  const horizonMs = nowMs + lookaheadHours * 3600_000;
  const items = [];
  const skipped = emptySkipped();

  for (const b of bookings) {
    if (!b || !b.scheduled_at) { skipped.out_of_window += 1; continue; }
    if (isCancelled(b.status)) { skipped.cancelled += 1; continue; }
    const at = new Date(b.scheduled_at).getTime();
    if (!Number.isFinite(at) || at < nowMs || at > horizonMs) { skipped.out_of_window += 1; continue; }
    if (!b.customer_phone) { skipped.no_phone += 1; continue; }
    const ref = b.ref;
    if (!ref) { skipped.no_phone += 1; continue; }
    if (existingRefs.has(ref)) { skipped.already_recorded += 1; continue; }
    // إعداد الحجز نفسه أولى من إعداد الشركة العام
    const hours = reminderHours(b.detail?.reminder_hours ?? hoursFor(b) ?? REMINDER_HOURS_DEFAULT);
    if (hours === 0) { skipped.disabled += 1; continue; }
    if (!isReminderDue(b.scheduled_at, nowMs, hours)) { skipped.not_due += 1; continue; }
    items.push({
      source: 'legacy_booking',
      ref,
      organization_id: b.organization_id,
      channel: b.channel || 'phone',
      at: b.scheduled_at,
      reminder_hours: hours,
      reminder_type: String(b.status).toLowerCase() === 'pending' ? 'confirmation_request' : 'reminder',
      phone_masked: maskPhone(b.customer_phone),
    });
  }
  return { items, skipped };
}

/**
 * سجل التذكير كما يُكتب في extension_logs.
 * result لا يقول «نجح» أبداً هنا: 'queued' = حُدد وأُدرج في قائمة الانتظار،
 * و'awaiting_channel' = لا قناة إرسال مفعّلة للشركة.
 */
export function reminderLogRow(item, { channelReady, now = new Date() } = {}) {
  return {
    organization_id: item.organization_id,
    extension_code: item.source === 'clinic' ? 'clinic' : 'booking',
    agent_id: null,
    channel: item.channel || 'phone',
    action: REMINDER_ACTION,
    result: channelReady ? 'queued' : 'awaiting_channel',
    detail: {
      source: item.source,
      reminder_ref: item.ref,
      appointment_at: item.at,
      reminder_hours: item.reminder_hours,
      reminder_type: item.reminder_type,
      phone_masked: item.phone_masked,
      dispatch: 'not_sent',
      note: channelReady
        ? 'أُدرج التذكير في قائمة الانتظار — الإرسال يتم عند معالجة القناة، لا يُدّعى الإرسال هنا'
        : 'لا توجد قناة WhatsApp مفعّلة للشركة — لم يُرسل شيء',
    },
    external_ref: item.ref,
    created_at: new Date(now).toISOString(),
  };
}

/**
 * فصل سجلات التذكيرات عن سجلات عمليات الوكيل، لأن التذكير ليس عملية وكيل
 * ولا يجوز أن يُحسب فشلاً (أو نجاحاً) في إحصاءات النشاط.
 */
export function splitClinicLogs(logs = []) {
  const agent = [];
  const reminders = [];
  for (const l of logs || []) ((l?.action === REMINDER_ACTION) ? reminders : agent).push(l);
  return { agent, reminders };
}

/** أعداد حالات التذكيرات كما تُعرض في نظرة العيادة */
export function reminderOutcomeCounts(reminderLogs = []) {
  const rows = reminderLogs || [];
  return {
    total: rows.length,
    queued: rows.filter((l) => l.result === 'queued').length,
    awaiting_channel: rows.filter((l) => l.result === 'awaiting_channel').length,
  };
}
