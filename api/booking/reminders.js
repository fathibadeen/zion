/**
 * Appointment Reminders — مهمة مجدولة كل 15 دقيقة.
 *
 * تُحدد المواعيد المستحقة للتذكير من مصدر الحقيقة الموحد (clinic_appointments)
 * ومن حجوزات extension_operations القديمة (احتياط)، وتُسجّل تذكيراً واحداً
 * لكل مرجع بلا تكرار (idempotency عبر external_ref).
 *
 * صدق تشغيلي: هذه المهمة لا ترسل رسالة WhatsApp بنفسها — تكتب سجلاً بحالة
 * 'queued' أو 'awaiting_channel' وبتفصيل dispatch:'not_sent'. لا 'success' بلا إرسال.
 */
import supabase from '../db-client.js';
import { applyCors } from '../../engine/cors.js';
import { authServiceUnavailable } from '../../engine/api-helpers.js';
import {
  REMINDER_ACTION, LOOKAHEAD_HOURS, CLINIC_REMINDER_STATUSES, CANCELLED_STATUSES,
  collectClinicReminders, collectLegacyReminders, reminderLogRow, reminderHours,
} from '../../engine/clinic/reminders.js';

export default async function handler(req, res) {
  applyCors(req, res);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const secret = process.env.CRON_SECRET;
  const auth = req.headers.authorization || '';
  if (secret) {
    if (auth !== `Bearer ${secret}`) return res.status(401).json({ error: 'مفتاح الجدولة مطلوب' });
  } else {
    const { data: { user }, error } = await supabase.auth.getUser(auth.replace('Bearer ', '')).catch((e) => ({ data: { user: null }, error: e }));
    if (error && authServiceUnavailable(error)) return res.status(503).json({ error: 'تعذّر التحقق من الجلسة حالياً. أعد المحاولة بعد قليل.', code: 'db_unavailable', retryable: true });
    if (error || !user) return res.status(401).json({ error: 'يلزم تسجيل دخول أو ضبط CRON_SECRET' });
  }

  try {
    const now = new Date();
    const horizon = new Date(now.getTime() + LOOKAHEAD_HOURS * 3600_000);

    /* 1) مصدر الحقيقة: مواعيد العيادة */
    const { data: appointments, error: apptError } = await supabase.from('clinic_appointments')
      .select('id, organization_id, clinic_id, patient_phone, status, starts_at, channel')
      .in('status', CLINIC_REMINDER_STATUSES)
      .gte('starts_at', now.toISOString())
      .lte('starts_at', horizon.toISOString())
      .not('patient_phone', 'is', null)
      .limit(500);
    if (apptError) throw new Error('تعذّرت قراءة مواعيد العيادات: ' + apptError.message);

    /* 2) احتياط: حجوزات extension_operations (بلا ادعاء أنها المصدر) */
    const { data: bookings, error: bookingError } = await supabase.from('extension_operations')
      .select('id, organization_id, ref, customer_phone, status, detail, scheduled_at, channel')
      .eq('extension_code', 'booking')
      .not('status', 'in', `(${CANCELLED_STATUSES.join(',')})`)
      .not('scheduled_at', 'is', null)
      .gte('scheduled_at', now.toISOString())
      .lte('scheduled_at', horizon.toISOString())
      .limit(500);
    if (bookingError) throw new Error('تعذّرت قراءة الحجوزات: ' + bookingError.message);

    const orgIds = [...new Set([...(appointments || []), ...(bookings || [])].map((r) => r.organization_id).filter(Boolean))];
    if (!orgIds.length) {
      return res.status(200).json({
        ok: true, now: now.toISOString(), organizations: 0,
        scanned: { clinic_appointments: 0, legacy_bookings: 0 },
        reminder_records: { clinic: 0, legacy_booking: 0 }, queued: 0, awaiting_channel: 0,
        note: 'لا مواعيد داخل النافذة — لم يُسجَّل شيء.',
      });
    }

    /* 3) القنوات المفعّلة + إعدادات التذكير + السجلات السابقة (كلها دفعة واحدة) */
    const [{ data: channels }, { data: settings }, { data: logged }] = await Promise.all([
      supabase.from('whatsapp_channels').select('organization_id').in('organization_id', orgIds).eq('ai_enabled', true),
      supabase.from('extension_settings')
        .select('organization_id, extension_code, config').in('organization_id', orgIds)
        .in('extension_code', ['clinic', 'booking']),
      supabase.from('extension_logs').select('external_ref')
        .eq('action', REMINDER_ACTION).in('organization_id', orgIds)
        .gte('created_at', new Date(now.getTime() - 7 * 86400_000).toISOString()),
    ]);

    const channelReadyOrgs = new Set((channels || []).map((c) => c.organization_id));
    const existingRefs = new Set((logged || []).map((l) => l.external_ref).filter(Boolean));
    const hoursByOrg = new Map();
    for (const s of settings || []) {
      const h = reminderHours(s.config?.reminder_hours);
      // إعداد العيادة أولى من إعداد الحجز القديم
      if (!hoursByOrg.has(s.organization_id) || s.extension_code === 'clinic') hoursByOrg.set(s.organization_id, h);
    }
    const hoursFor = (row) => hoursByOrg.get(row.organization_id);

    /* 4) الاختيار ثم الكتابة (مرة واحدة لكل مرجع) */
    const clinic = collectClinicReminders({ appointments: appointments || [], now, existingRefs, hoursFor });
    const legacy = collectLegacyReminders({ bookings: bookings || [], now, existingRefs, hoursFor });
    const items = [...clinic.items, ...legacy.items];

    let queued = 0;
    let awaitingChannel = 0;
    if (items.length) {
      const rows = items.map((item) => {
        const channelReady = channelReadyOrgs.has(item.organization_id);
        if (channelReady) queued += 1; else awaitingChannel += 1;
        return reminderLogRow(item, { channelReady, now });
      });
      const { error: insertError } = await supabase.from('extension_logs').insert(rows);
      if (insertError) throw new Error('تعذّر تسجيل التذكيرات: ' + insertError.message);
    }

    return res.status(200).json({
      ok: true,
      now: now.toISOString(),
      organizations: orgIds.length,
      scanned: { clinic_appointments: (appointments || []).length, legacy_bookings: (bookings || []).length },
      reminder_records: { clinic: clinic.items.length, legacy_booking: legacy.items.length },
      queued,
      awaiting_channel: awaitingChannel,
      skipped: {
        clinic: clinic.skipped,
        legacy_booking: legacy.skipped,
      },
      note: 'تُسجَّل التذكيرات المستحقة مرة واحدة لكل موعد. لا يُدّعى إرسال WhatsApp: الإرسال يبدأ عند تفعيل قناة الشركة ومعالجة قائمة الانتظار.',
    });
  } catch (err) {
    console.error('reminders error:', err);
    return res.status(500).json({ error: err.message });
  }
}
