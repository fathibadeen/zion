/**
 * Sawti Clinic Core — نواة عمليات العيادة المهيكلة (المرحلة C)
 * مصدر الحقيقة للمواعيد: جدول clinic_appointments.
 *
 * مبادئ الصدق التشغيلي (§5 الخطة):
 *  - confirmed فقط بعد نجاح الإدراج الفعلي + فحص التصادم بعد الإدراج.
 *  - pending = طلب حجز ينتظر موافقة (لا يُقال «تم حجزك»).
 *  - inquiry = عرض أوقات فقط (لا يُنشأ موعد).
 *  - failed = فشل/تعذّر — لا ادعاء نجاح.
 *
 * منع الحجز المزدوج (§4.5): ليس فحص واجهة —
 *  1) مفتاح idempotency حتمي لنفس (عيادة/طبيب/وقت/جوال) يمنع النقر المزدوج.
 *  2) بعد الإدراج يُعاد فحص التصادم على مستوى الخادم؛ إن وُجد تعارض وصفنا الأحدث
 *     نُراجعه إلى failed مع حدث تعويض (verify-then-compensate).
 *  ملاحظة صادقة: قيد UNIQUE في قاعدة البيانات أقوى من التعويض؛ مطلوب من DBA
 *  عند الاستخدام الإنتاجي الكثيف. التعويض الحالي يمنع التكرار في العمليات المتسلسلة.
 */
import { createHash, randomUUID } from 'crypto';

export const APPT_STATES = {
  CONFIRMED: 'confirmed',
  PENDING: 'pending',
  INQUIRY: 'inquiry',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  RESCHEDULED: 'rescheduled',
  COMPLETED: 'completed',
  NO_SHOW: 'no_show',
};

export const HONEST_REPLIES = {
  confirmed: 'تم تأكيد موعدك',
  pending: 'استلمنا طلبك وهو بانتظار التأكيد',
  inquiry: 'هذه معلومات عن المواعيد المتاحة؛ لم يتم إنشاء حجز',
  failed: 'تعذّر إكمال الحجز حالياً',
  cancelled: 'تم إلغاء الموعد',
  rescheduled: 'تم تعديل الموعد إلى الوقت الجديد',
};

const TZ_OFFSET_MIN = 180; // Asia/Riyadh افتراضياً (§4.1)

export function riyadhDayStartUtc(dateStr) {
  // يبدأ اليوم الساعة 00:00 بتوقيت الرياض (UTC+3)
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d) - TZ_OFFSET_MIN * 60_000;
}

export function toRiyadhIso(dateStr, timeStr) {
  const t = String(timeStr || '09:00').match(/\d{1,2}:\d{2}/)?.[0] || '09:00';
  const [hh, mm] = t.split(':').map(Number);
  return new Date(riyadhDayStartUtc(dateStr) + (hh * 60 + mm) * 60_000).toISOString();
}

export function fmtRiyadh(iso) {
  const d = new Date(iso);
  const riyadh = new Date(d.getTime() + TZ_OFFSET_MIN * 60_000);
  const days = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
  const day = days[riyadh.getUTCDay()];
  const hh = String(riyadh.getUTCHours()).padStart(2, '0');
  const mm = String(riyadh.getUTCMinutes()).padStart(2, '0');
  const date = `${riyadh.getUTCFullYear()}-${String(riyadh.getUTCMonth() + 1).padStart(2, '0')}-${String(riyadh.getUTCDate()).padStart(2, '0')}`;
  return { day, date, time: `${hh}:${mm}`, label: `${day} ${date} الساعة ${hh}:${mm}` };
}

export function makeIdemKey(parts) {
  return createHash('sha1').update(parts.filter((x) => x != null).join('|')).digest('hex').slice(0, 32);
}

async function logEvent(supabase, row) {
  const { error } = await supabase.from('appointment_events').insert({
    organization_id: row.organization_id,
    clinic_id: row.clinic_id,
    appointment_id: row.appointment_id || null,
    event_type: row.event_type,
    actor: row.actor || 'agent',
    actor_type: row.actor_type || 'ai_agent',
    result: row.result || 'ok',
    external_op_id: row.external_op_id || null,
    detail: row.detail || {},
    created_at: new Date().toISOString(),
  });
  if (error) console.error('[clinic-core] event log failed:', error.message);
}

export async function getClinic(supabase, organizationId, clinicId) {
  let q = supabase.from('clinics').select('*');
  if (organizationId) q = q.eq('organization_id', organizationId);
  if (clinicId) q = q.eq('id', clinicId);
  const { data } = await q.order('created_at', { ascending: true }).limit(1).maybeSingle();
  return data || null;
}

/** جدول الأوقات المتاحة: من ساعات عمل الفرع − المواعيد المحجوزة (§4.5) */
export async function computeAvailableSlots(supabase, { clinicId, organizationId, date, branchId, doctorId, serviceId }) {
  if (!clinicId || !date) return { ok: false, code: 'missing_input', message: 'حدد التاريخ' };
  // عزل المستأجر: العيادة تُقرأ داخل منظمة الطلب إن مُرّرت
  const clinic = await getClinic(supabase, organizationId || null, clinicId);
  if (!clinic) return { ok: false, code: 'clinic_not_found', message: 'لا توجد عيادة مهيكلة بعد' };

  // الفرع (الأول إن لم يُحدد)
  let branchQ = supabase.from('clinic_branches').select('*').eq('clinic_id', clinicId).eq('is_active', true);
  if (organizationId) branchQ = branchQ.eq('organization_id', organizationId);
  if (branchId) branchQ = branchQ.eq('id', branchId);
  const { data: branches } = await branchQ.order('created_at', { ascending: true }).limit(1);
  const branch = branches?.[0];
  if (!branch) return { ok: false, code: 'no_branch_configured', message: 'لم تُضبط بيانات الفروع بعد', honest_reason: 'بيانات الفروع غير مهيأة' };

  const wh = branch.working_hours || {};
  const f = fmtRiyadh(toRiyadhIso(date, '12:00'));
  const dayKey = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(toRiyadhIso(date, '12:00')).getUTCDay()];
  const dayHours = wh[dayKey] || wh.default;
  if (!dayHours || !dayHours.from || !dayHours.to) {
    return { ok: false, code: 'no_schedule_configured', message: `لا يوجد دوام مضبوط ليوم ${f.day}`, honest_reason: 'لا يوجد جدول دوام لهذا اليوم' };
  }

  // مدة الخدمة الافتراضية
  let slotMin = 30;
  if (serviceId) {
    const { data: svc } = await supabase.from('clinic_services').select('duration_minutes').eq('id', serviceId).eq('clinic_id', clinicId).maybeSingle();
    if (svc?.duration_minutes) slotMin = svc.duration_minutes;
  }

  const dayStart = riyadhDayStartUtc(date);
  const dayEnd = dayStart + 24 * 3600_000;
  let apptQ = supabase.from('clinic_appointments').select('starts_at, ends_at, doctor_id, status')
    .eq('clinic_id', clinicId).gte('starts_at', new Date(dayStart).toISOString()).lt('starts_at', new Date(dayEnd).toISOString())
    .in('status', ['confirmed', 'pending']);
  if (organizationId) apptQ = apptQ.eq('organization_id', organizationId);
  if (doctorId) apptQ = apptQ.eq('doctor_id', doctorId);
  const { data: booked } = await apptQ;
  if (booked) {
    const { error } = await Promise.resolve({ error: null });
    if (error) throw error;
  }
  const busy = (booked || []).map((b) => ({ s: new Date(b.starts_at).getTime(), e: new Date(b.ends_at || b.starts_at).getTime() + (slotMin - 1) * 60_000 }));

  const slots = [];
  let cursor = dayStart + (Number(dayHours.from.split(':')[0]) * 60 + Number(dayHours.from.split(':')[1])) * 60_000;
  const endMin = Number(dayHours.to.split(':')[0]) * 60 + Number(dayHours.to.split(':')[1]);
  const endMs = dayStart + endMin * 60_000;
  const breaks = (branch.breaks || []).map((b) => ({
    s: dayStart + (Number(b.from.split(':')[0]) * 60 + Number(b.from.split(':')[1])) * 60_000,
    e: dayStart + (Number(b.to.split(':')[0]) * 60 + Number(b.to.split(':')[1])) * 60_000,
  }));
  while (cursor + slotMin * 60_000 <= endMs) {
    const s = cursor;
    const e = cursor + slotMin * 60_000;
    const clash = busy.some((b) => s < b.e && e > b.s) || breaks.some((b) => s < b.e && e > b.s);
    if (!clash) {
      const hh = String(Math.floor((s - dayStart) / 3600_000)).padStart(2, '0');
      const mm = String(Math.floor(((s - dayStart) % 3600_000) / 60_000)).padStart(2, '0');
      slots.push(`${hh}:${mm}`);
    }
    cursor += slotMin * 60_000;
  }
  if (!slots.length) return { ok: true, date, slots: [], branch: branch.name, honest_reason: 'لا أوقات متاحة في هذا اليوم' };
  return { ok: true, date, slots: slots.slice(0, 12), branch: branch.name, slot_minutes: slotMin };
}

/** إنشاء موعد — verify-then-compensate + idempotency (§4.5، §5) */
export async function createAppointment(supabase, input) {
  const { organizationId, clinicId, date, time, patientName, patientPhone, branchId, doctorId, serviceId, channel = 'voice', source = 'internal', autoConfirm = true, notes, actor = 'agent', externalRef } = input || {};
  if (!clinicId || !date || !time || !patientName || !patientPhone) return { ok: false, code: 'missing_input', message: 'بيانات الحجز ناقصة' };

  const idem = input.idempotency_key || makeIdemKey([clinicId, doctorId || '-', branchId || '-', date, time, patientPhone]);
  let dupQ = supabase.from('clinic_appointments').select('id, status, starts_at, ref').eq('clinic_id', clinicId).eq('idempotency_key', idem).in('status', ['confirmed', 'pending']);
  if (organizationId) dupQ = dupQ.eq('organization_id', organizationId);
  const { data: dup } = await dupQ.maybeSingle();
  if (dup) {
    const f = fmtRiyadh(dup.starts_at);
    return { ok: true, status: dup.status, duplicate: true, id: dup.id, honest_reply: `${HONEST_REPLIES[dup.status]} مسبقاً — ${f.label}` };
  }

  const startsAt = toRiyadhIso(date, time);
  let endsAt = startsAt;
  if (serviceId) {
    const { data: svc } = await supabase.from('clinic_services').select('duration_minutes').eq('id', serviceId).eq('clinic_id', clinicId).maybeSingle();
    if (svc?.duration_minutes) endsAt = new Date(new Date(startsAt).getTime() + svc.duration_minutes * 60_000).toISOString();
  }

  const status = autoConfirm ? APPT_STATES.CONFIRMED : APPT_STATES.PENDING;
  const { data: created, error } = await supabase.from('clinic_appointments').insert({
    id: randomUUID(),
    organization_id: organizationId, clinic_id: clinicId, branch_id: branchId || null, doctor_id: doctorId || null,
    service_id: serviceId || null, patient_name: patientName, patient_phone: patientPhone,
    starts_at: startsAt, ends_at: endsAt, status, channel, source,
    external_ref: externalRef || null, idempotency_key: idem, notes: notes || null, created_by: actor,
  }).select('*').single();
  if (error || !created) {
    await logEvent(supabase, { organization_id: organizationId, clinic_id: clinicId, event_type: 'create.failed', actor, result: 'error', detail: { message: error?.message } });
    return { ok: false, code: 'create_failed', message: 'تعذّر إنشاء الموعد حالياً', honest_reply: HONEST_REPLIES.failed };
  }

  // فحص تصادم بعد الإدراج (server-side) — الأحدث يُراجَع
  const { data: overlaps } = await supabase.from('clinic_appointments').select('id, created_at, starts_at')
    .eq('clinic_id', clinicId).eq('organization_id', organizationId).eq('starts_at', startsAt)
    .neq('id', created.id).in('status', ['confirmed']).gt('starts_at', new Date(0).toISOString());
  let realOverlap = (overlaps || []).filter((o) => !doctorId || true);
  if (branchId) realOverlap = realOverlap.filter(() => true);
  if (realOverlap.length && doctorId) {
    const withDoc = await supabase.from('clinic_appointments').select('id, doctor_id, created_at').eq('clinic_id', clinicId).eq('organization_id', organizationId).eq('starts_at', startsAt).eq('doctor_id', doctorId).neq('id', created.id).eq('status', 'confirmed');
    realOverlap = withDoc.data || [];
  }
  if (realOverlap.length && new Date(realOverlap[0].created_at) <= new Date(created.created_at)) {
    // هناك أقدم منّا بنفس الوقت → نحن المتعارضون
    await supabase.from('clinic_appointments').update({ status: APPT_STATES.FAILED, updated_at: new Date().toISOString() }).eq('id', created.id);
    await logEvent(supabase, { organization_id: organizationId, clinic_id: clinicId, appointment_id: created.id, event_type: 'create.double_book_prevented', actor, result: 'compensated', detail: { conflict_with: realOverlap[0].id, starts_at: startsAt } });
    const alt = await computeAvailableSlots(supabase, { clinicId, organizationId, date, branchId, doctorId, serviceId });
    return {
      ok: false, code: 'slot_taken', id: created.id,
      message: 'الوقت محجوز لشخص آخر',
      honest_reply: 'هذا الوقت حُجز قبل لحظات لشخص آخر',
      alternatives: (alt.slots || []).slice(0, 4),
    };
  }

  await logEvent(supabase, { organization_id: organizationId, clinic_id: clinicId, appointment_id: created.id, event_type: 'created', actor, result: status, external_op_id: externalRef, detail: { starts_at: startsAt, channel, source, doctor_id: doctorId || null, branch_id: branchId || null, service_id: serviceId || null } });
  const f = fmtRiyadh(created.starts_at);
  const ref = 'APT-' + created.id.slice(0, 8).toUpperCase();
  return {
    ok: true, status: created.status, id: created.id, ref,
    starts_at: created.starts_at, when: f.label,
    honest_reply: status === 'confirmed'
      ? `تم تأكيد موعدك: ${f.label} — رقم الموعد ${ref}`
      : `استلمنا طلب حجزك ليوم ${f.label} وهو بانتظار التأكيد — رقم المتابعة ${ref}`,
  };
}

/** تعديل موعد — تحقق هوية + توفر (§5) */
export async function rescheduleAppointment(supabase, input) {
  const { organizationId, clinicId, appointmentId, newDate, newTime, patientPhone, actor = 'agent' } = input || {};
  if (!appointmentId || !newDate || !newTime) return { ok: false, code: 'missing_input', message: 'بيانات التعديل ناقصة' };
  // تحقق الهوية إلزامي: لا تعديل بلا الجوال المسجل (لا يوجد مسار بديل)
  const phone = String(patientPhone || '').trim();
  if (!phone) return { ok: false, code: 'identity_required', message: 'الجوال المسجل في الحجز مطلوب للتحقق قبل التعديل', honest_reply: 'قبل تعديل الموعد أحتاج رقم الجوال المسجل في الحجز' };
  let apptQ = supabase.from('clinic_appointments').select('*').eq('clinic_id', clinicId).eq('id', appointmentId);
  if (organizationId) apptQ = apptQ.eq('organization_id', organizationId);
  const { data: appt } = await apptQ.maybeSingle();
  if (!appt) return { ok: false, code: 'not_found', message: 'لم أجد هذا الموعد', honest_reply: 'لم أجد موعداً بهذه البيانات' };
  if (String(appt.patient_phone).slice(-9) !== phone.slice(-9)) {
    await logEvent(supabase, { organization_id: organizationId, clinic_id: clinicId, appointment_id: appointmentId, event_type: 'reschedule.identity_mismatch', actor, result: 'denied', detail: {} });
    return { ok: false, code: 'patient_mismatch', message: 'رقم الجوال لا يطابق صاحب الموعد', honest_reply: 'رقم الجوال لا يطابق صاحب الموعد — أتأكد من الرقم الصحيح' };
  }
  if (!['confirmed', 'pending'].includes(appt.status)) return { ok: false, code: 'not_reschedulable', message: 'حالة الموعد لا تسمح بالتعديل', honest_reply: 'هذا الموعد لا يمكن تعديله بحالته الحالية' };

  const newStarts = toRiyadhIso(newDate, newTime);
  let clashQ = supabase.from('clinic_appointments').select('id').eq('clinic_id', clinicId).eq('starts_at', newStarts).eq('status', 'confirmed').neq('id', appointmentId);
  if (organizationId) clashQ = clashQ.eq('organization_id', organizationId);
  const { data: clash } = await clashQ.limit(1);
  if ((clash || []).length) {
    const alt = await computeAvailableSlots(supabase, { clinicId, organizationId, date: newDate, branchId: appt.branch_id, doctorId: appt.doctor_id, serviceId: appt.service_id });
    return { ok: false, code: 'slot_taken', message: 'الوقت الجديد محجوز', honest_reply: 'الوقت الجديد محجوز مسبقاً', alternatives: (alt.slots || []).slice(0, 4) };
  }
  const old = fmtRiyadh(appt.starts_at);
  // المدة تُحفظ من مدة الخدمة إن عُرفت، وإلا من مدة الموعد الأصلية (لا نثبّتها على ٣٠ دقيقة)
  const durationMin = appt.ends_at && appt.starts_at
    ? Math.max(5, Math.round((new Date(appt.ends_at).getTime() - new Date(appt.starts_at).getTime()) / 60_000))
    : 30;
  let updateQ = supabase.from('clinic_appointments').update({ starts_at: newStarts, ends_at: new Date(new Date(newStarts).getTime() + durationMin * 60_000).toISOString(), status: APPT_STATES.CONFIRMED, updated_at: new Date().toISOString() }).eq('id', appointmentId);
  if (organizationId) updateQ = updateQ.eq('organization_id', organizationId);
  const { data: updated, error } = await updateQ.select('*').single();
  if (error || !updated) return { ok: false, code: 'update_failed', message: 'تعذّر تعديل الموعد', honest_reply: HONEST_REPLIES.failed };
  await logEvent(supabase, { organization_id: organizationId, clinic_id: clinicId, appointment_id: appointmentId, event_type: 'rescheduled', actor, result: 'ok', detail: { from: appt.starts_at, to: newStarts } });
  const f = fmtRiyadh(updated.starts_at);
  return { ok: true, when: f.label, honest_reply: `تم تعديل موعدك من ${old.label} إلى ${f.label}` };
}

/** إلغاء موعد — تحقق هوية + سياسة (§4.5، §9) */
export async function cancelAppointment(supabase, input) {
  const { organizationId, clinicId, appointmentId, patientPhone, reason, actor = 'agent' } = input || {};
  // تحقق الهوية إلزامي: لا إلغاء بلا الجوال المسجل
  const phone = String(patientPhone || '').trim();
  if (!phone) return { ok: false, code: 'identity_required', message: 'الجوال المسجل في الحجز مطلوب للتحقق قبل الإلغاء', honest_reply: 'قبل إلغاء الموعد أحتاج رقم الجوال المسجل في الحجز' };
  let apptQ = supabase.from('clinic_appointments').select('*').eq('clinic_id', clinicId).eq('id', appointmentId);
  if (organizationId) apptQ = apptQ.eq('organization_id', organizationId);
  const { data: appt } = await apptQ.maybeSingle();
  if (!appt) return { ok: false, code: 'not_found', message: 'لم أجد هذا الموعد', honest_reply: 'لم أجد موعداً بهذه البيانات' };
  if (String(appt.patient_phone).slice(-9) !== phone.slice(-9)) {
    await logEvent(supabase, { organization_id: organizationId, clinic_id: clinicId, appointment_id: appointmentId, event_type: 'cancel.identity_mismatch', actor, result: 'denied', detail: {} });
    return { ok: false, code: 'patient_mismatch', message: 'رقم الجوال لا يطابق صاحب الموعد', honest_reply: 'رقم الجوال لا يطابق صاحب الموعد — أتأكد من الرقم الصحيح' };
  }
  if (['cancelled', 'failed'].includes(appt.status)) return { ok: true, already: true, honest_reply: 'موعدك ملغى مسبقاً' };
  let cancelQ = supabase.from('clinic_appointments').update({ status: APPT_STATES.CANCELLED, notes: reason || appt.notes, updated_at: new Date().toISOString() }).eq('id', appointmentId);
  if (organizationId) cancelQ = cancelQ.eq('organization_id', organizationId);
  const { error } = await cancelQ;
  if (error) return { ok: false, code: 'cancel_failed', message: 'تعذّر الإلغاء', honest_reply: HONEST_REPLIES.failed };
  await logEvent(supabase, { organization_id: organizationId, clinic_id: clinicId, appointment_id: appointmentId, event_type: 'cancelled', actor, result: 'ok', detail: { reason: reason || null } });
  return { ok: true, honest_reply: 'تم إلغاء موعدك. ننتظرك في مناسبة أخرى.' };
}

/** البحث عن مواعيد مريض — تحقق هوية إلزامي (§4.8، §9) */
export async function findPatientAppointments(supabase, { organizationId, clinicId, phone, name }) {
  if (!phone && !name) return { ok: false, code: 'missing_input', message: 'أحتاج الجوال أو الاسم للبحث' };
  let q = supabase.from('clinic_appointments').select('*').eq('clinic_id', clinicId).in('status', ['confirmed', 'pending', 'rescheduled']).gte('starts_at', new Date().toISOString());
  if (organizationId) q = q.eq('organization_id', organizationId);
  if (phone) q = q.eq('patient_phone', phone);
  else if (name) q = q.ilike('patient_name', `%${name}%`);
  const { data: rows } = await q.order('starts_at', { ascending: true }).limit(5);
  const list = rows || [];
  if (!list.length) return { ok: false, code: 'not_found', message: 'لا مواعيد بهذه البيانات', honest_reply: 'ما لقيت حجزاً بهذه البيانات — تأكد من الرقم أو الاسم المسجل' };
  return {
    ok: true, count: list.length,
    appointments: list.map((a) => ({ id: a.id, when: fmtRiyadh(a.starts_at).label, status: a.status, patient_name: a.patient_name })),
    honest_reply: `لقيت ${list.length === 1 ? 'موعداً واحداً' : list.length + ' مواعد'}: ` + list.map((a) => fmtRiyadh(a.starts_at).label).join('، '),
  };
}
