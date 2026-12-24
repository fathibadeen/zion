/**
 * Clinic Overview + Analytics — مؤشرات من سجلات فعلية فقط (§7.1، §13)
 * تعريف كل مؤشر موضح في الرد حتى لا يُساء تفسيره.
 */
import supabase from './db-client.js';
import { applyCors } from '../engine/cors.js';
import { enforceRateLimit } from '../engine/api-rate-limit.js';
import { authServiceUnavailable } from '../engine/api-helpers.js';
import { splitClinicLogs, reminderOutcomeCounts } from '../engine/clinic/reminders.js';
import { clinicDayKey, clinicTimezone } from '../engine/clinic/time.js';

export default async function handler(req, res) {
  applyCors(req, res);
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET فقط' });
  try {
    enforceRateLimit(req, { scope: 'clinic-overview', limit: 120, windowMs: 60_000 });
    const token = req.headers.authorization?.replace('Bearer ', '');
    if (!token) return res.status(401).json({ error: 'يجب تسجيل الدخول' });
    const { data: { user }, error: authErr } = await supabase.auth.getUser(token).catch((e) => ({ data: { user: null }, error: e }));
    if (authErr && authServiceUnavailable(authErr)) return res.status(503).json({ error: 'تعذّر التحقق من الجلسة حالياً. أعد المحاولة بعد قليل.', code: 'db_unavailable', retryable: true });
    if (authErr || !user) return res.status(401).json({ error: 'جلسة غير صالحة' });
    const organizationId = req.query.organization_id;
    if (!organizationId) return res.status(400).json({ error: 'organization_id مطلوب' });
    const { data: member } = await supabase.from('organization_members')
      .select('id, organization_id')
      .or(`auth_user_id.eq.${user.id},invited_email.eq.${user.email || 'none@none'}`)
      .eq('organization_id', organizationId)
      .maybeSingle();
    if (!member) return res.status(403).json({ error: 'لا تملك صلاحية على هذه الشركة' });

    let q = supabase.from('clinics').select('*').eq('organization_id', organizationId);
    if (req.query.clinic_id) q = q.eq('id', req.query.clinic_id);
    const { data: clinics } = await q.order('created_at').limit(1);
    const clinic = clinics?.[0];
    if (!clinic) return res.status(200).json({ clinic: null, overview: null, analytics: null });
    const C = clinic.id;

    // نطاق زمني (افتراضي 30 يوماً) — التحليلات تُعرّف فترتها صراحة
    const days = Math.min(90, Math.max(1, Number(req.query.days || 30)));
    const since = new Date(Date.now() - days * 86400_000).toISOString();
    const nowIso = new Date().toISOString();

    const [appts, events, complaints, handoffs, calls, msgs, toolLogs, waChannels, numbers] = await Promise.all([
      supabase.from('clinic_appointments').select('id, status, starts_at, channel, patient_name, doctor_id, branch_id, service_id, created_at').eq('clinic_id', C),
      supabase.from('appointment_events').select('id, event_type, result, created_at, detail').eq('clinic_id', C).gte('created_at', since),
      // مطابقة دقيقة للنوع + نطاق العيادة (السجلات القديمة بلا clinic_id تبقى مرئية)
      supabase.from('extension_operations').select('ref, status, subject, created_at').eq('organization_id', organizationId).eq('extension_code', 'clinic').eq('subject', 'شكوى مريض').or(`detail->>clinic_id.eq.${C},detail->>clinic_id.is.null`).gte('created_at', since),
      supabase.from('extension_operations').select('ref, status, subject, priority, created_at').eq('organization_id', organizationId).eq('extension_code', 'clinic').like('subject', 'تحويل لموظف%').or(`detail->>clinic_id.eq.${C},detail->>clinic_id.is.null`).gte('created_at', since),
      supabase.from('calls').select('id, status, outcome, started_at, channel').eq('organization_id', organizationId).gte('started_at', since),
      supabase.from('whatsapp_messages').select('id, direction, timestamp').eq('organization_id', organizationId).gte('timestamp', since),
      supabase.from('extension_logs').select('id, action, result, created_at, extension_code').eq('organization_id', organizationId).eq('extension_code', 'clinic').gte('created_at', since),
      supabase.from('whatsapp_channels').select('id, phone_number_id, ai_enabled, status').eq('organization_id', organizationId),
      supabase.from('phone_numbers').select('id, number, status, provider').eq('organization_id', organizationId),
    ]);

    const all = appts.data || [];
    // «اليوم» بتوقيت العيادة لا UTC — وإلا اختلط عدّ الليلة بمواعيد الغد
    const tz = clinicTimezone(clinic.timezone);
    const todayStr = clinicDayKey(new Date(), tz);
    const isToday = (a) => clinicDayKey(a.starts_at, tz) === todayStr;
    const today = all.filter((a) => isToday(a) && ['confirmed', 'pending'].includes(a.status));
    const upcoming = all.filter((a) => new Date(a.starts_at) >= new Date() && ['confirmed', 'pending'].includes(a.status)).slice(0, 10);
    const pendingRequests = all.filter((a) => a.status === 'pending');
    const inWindow = all.filter((a) => a.created_at >= since);
    const confirmedCount = inWindow.filter((a) => ['confirmed', 'rescheduled', 'completed'].includes(a.status)).length;
    const cancelledCount = inWindow.filter((a) => a.status === 'cancelled').length;
    const failedEvents = (events.data || []).filter((e) => e.result === 'error' || e.event_type?.includes('failed'));
    // التذكيرات تُسجّل في extension_logs لكنها ليست عمليات وكيل — لا تُحسب نجاحاً ولا فشلاً
    const { agent: agentLogs, reminders: reminderLogs } = splitClinicLogs(toolLogs.data || []);
    const opsOk = agentLogs.filter((l) => l.result === 'success').length;
    const opsAll = agentLogs.length;

    return res.status(200).json({
      clinic,
      overview: {
        today_count: today.length,
        today_list: today.slice(0, 8).map((a) => ({ id: a.id, when: a.starts_at, status: a.status, patient_name: a.patient_name, doctor_id: a.doctor_id, branch_id: a.branch_id, service_id: a.service_id })),
        upcoming,
        pending_requests: pendingRequests,
        open_complaints: (complaints.data || []).filter((c) => c.status !== 'completed'),
        open_handoffs: (handoffs.data || []).filter((h) => h.status === 'pending_staff'),
        recent_calls: (calls.data || []).slice(0, 5),
        recent_whatsapp: (msgs.data || []).slice(0, 5),
        channel_status: (() => {
          const wa = (waChannels.data || []).find((c) => c.ai_enabled) || null;
          const nums = (numbers.data || []).filter((n) => n.number);
          return {
            voice: {
              configured: nums.length > 0,
              numbers: nums.length,
              note: nums.length ? 'رقم صوتي مربوط بالشركة' : 'لا رقم صوتي مربوط — لا مكالمات واردة بعد',
            },
            whatsapp: {
              configured: !!wa,
              note: wa ? 'قناة واتساب مفعّلة للوكيل' : 'لا قناة واتساب مفعّلة — لا تُرسل رسائل بعد',
            },
            appointments_source: { configured: true, note: 'مصدر الحقيقة: جدول clinic_appointments داخلي' },
          };
        })(),
        timezone: tz,
        agent_activity: {
          ops_total: opsAll,
          ops_success: opsOk,
          ops_failed: opsAll - opsOk,
          failure_reasons: [...new Set(agentLogs.filter((l) => l.result !== 'success').map((l) => l.action))],
          reminders: {
            ...reminderOutcomeCounts(reminderLogs),
            note: 'تذكيرات مواعيد مسجّلة — ليست عمليات وكيل، ولا تُحسب نجاحاً أو فشلاً',
          },
        },
      },
      analytics: {
        window_days: days,
        definitions: {
          booking_requests: 'عدد سجلات المواعيد المُنشأة في النافذة (بجميع الحالات)',
          confirmed_rate: 'confirmed ÷ booking_requests × ١٠٠',
          cancellations: 'مواعيد أُلغيت في النافذة',
          human_handoffs: 'طلبات تحويل أُنشئت في النافذة (بحالة pending_staff)',
          failure_events: 'أحداث دورة حياة نتيجتها error/failed',
          calls_in_window: 'مكالمات بدأت داخل النافذة (كل القنوات)',
        },
        booking_requests: inWindow.length,
        confirmed: confirmedCount,
        confirmed_rate: inWindow.length ? Math.round((confirmedCount / inWindow.length) * 100) : 0,
        cancellations: cancelledCount,
        pending: pendingRequests.length,
        human_handoffs: (handoffs.data || []).length,
        complaints: (complaints.data || []).length,
        failure_events: failedEvents.length,
        calls_in_window: (calls.data || []).length,
        whatsapp_in_window: (msgs.data || []).length,
        answer_rate: (calls.data || []).length ? Math.round((calls.data || []).filter((c) => c.outcome && c.outcome !== 'failed').length / calls.data.length * 100) : 0,
      },
    });
  } catch (err) {
    console.error('[clinic-overview]', err);
    return res.status(500).json({ error: err.message });
  }
}
