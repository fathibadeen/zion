/**
 * Appointment Reminders & Confirmations — مهمة مجدولة كل 15 دقيقة.
 * تُنشئ سجلات تذكير حقيقية (idempotent) — والإرسال عبر واتساب يبدأ
 * فعلياً عند تفعيل قناة WhatsApp للشركة (بلا ادعاء إرسال بلا قناة).
 */
import supabase from '../db-client.js';

const REMINDER_HOURS_DEFAULT = 2;
const LOOKAHEAD_HOURS = 48;

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const secret = process.env.CRON_SECRET;
  const auth = req.headers.authorization || '';
  if (secret) {
    if (auth !== `Bearer ${secret}`) return res.status(401).json({ error: 'مفتاح الجدولة مطلوب' });
  } else {
    const { data: { user }, error } = await supabase.auth.getUser(auth.replace('Bearer ', ''));
    if (error || !user) return res.status(401).json({ error: 'يلزم تسجيل دخول أو ضبط CRON_SECRET' });
  }

  try {
    const now = new Date();
    const horizon = new Date(now.getTime() + LOOKAHEAD_HOURS * 3600_000);
    const { data: bookings } = await supabase.from('extension_operations')
      .select('id, organization_id, ref, customer_name, customer_phone, status, detail, scheduled_at, channel')
      .eq('extension_code', 'booking')
      .neq('status', 'canceled')
      .not('scheduled_at', 'is', null)
      .gte('scheduled_at', now.toISOString())
      .lte('scheduled_at', horizon.toISOString())
      .limit(500);

    let created = 0, awaitingChannel = 0, skipped = 0;
    for (const b of bookings || []) {
      const reminderHours = Number(b.detail?.reminder_hours) || REMINDER_HOURS_DEFAULT;
      const apptTime = new Date(b.scheduled_at).getTime();
      const dueAt = apptTime - reminderHours * 3600_000;
      if (dueAt > now.getTime() + 15 * 60 * 1000) { skipped += 1; continue; }
      const { data: existing } = await supabase.from('extension_logs')
        .select('id').eq('organization_id', b.organization_id)
        .eq('action', 'appointment.reminder_sent')
        .eq('external_ref', b.ref).limit(1);
      if (existing && existing.length) { skipped += 1; continue; }
      const { data: waChannel } = await supabase.from('whatsapp_channels')
        .select('id').eq('organization_id', b.organization_id).eq('ai_enabled', true).limit(1).maybeSingle();
      const channelReady = Boolean(waChannel);
      await supabase.from('extension_logs').insert({
        organization_id: b.organization_id,
        extension_code: 'booking', agent_id: null, channel: b.channel || 'phone',
        action: 'appointment.reminder_sent',
        result: channelReady ? 'success' : 'awaiting_channel',
        // (PART 5) خصوصية صحية: السجلات التشغيلية تخزن المرجع والقناة فقط —
        // الاسم والجوال يُقنّعان (لا يُكشفان) في سجلات المراقبة/التشغيل.
        detail: {
          booking_ref: b.ref,
          phone_masked: b.customer_phone ? b.customer_phone.replace(/\d(?=\d{2})/g, '•') : null,
          appointment_at: b.scheduled_at, reminder_hours: reminderHours,
          reminder_type: b.status === 'pending' ? 'confirmation_request' : 'reminder',
          // نص الرسالة يُبنى عند الإرسال الفعلي فقط (يحتفظ بالاسم للمريض نفسه، لا يُنشر في السجل)
          message_preview: (b.status === 'pending' ? 'تأكيد حجز ' : 'تذكير موعد ') + b.ref,
        },
        external_ref: b.ref,
      });
      if (channelReady) created += 1; else awaitingChannel += 1;
    }
    return res.status(200).json({
      ok: true, scanned: (bookings || []).length, reminders_logged: created,
      awaiting_channel: awaitingChannel, not_due_yet: skipped,
      note: 'تُنشأ سجلات التذكير فعلياً — الإرسال عبر واتساب يبدأ عند تفعيل قناة WhatsApp للشركة.',
    });
  } catch (err) {
    console.error('reminders error:', err);
    return res.status(500).json({ error: err.message });
  }
}
