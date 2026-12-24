/** الدعم عبر واتساب — إعدادات عامة + تحديث من لوحة المدير */
import supabase from './db-client.js';
import { applyCors } from '../engine/cors.js';
import { enforceRateLimit } from '../engine/api-rate-limit.js';
import { authServiceUnavailable } from '../engine/api-helpers.js';

export default async function handler(req, res) {
  applyCors(req, res);
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  enforceRateLimit(req, { scope: 'support', limit: 60, windowMs: 60_000 });

  // كاش CDN للقراءة العامة فقط (لا مسارات مصادقة): 5 دقائق + إعادة تحقق 10
  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
  try {
    const KEYS = ['support_whatsapp', 'support_hours', 'support_sla', 'support_email'];

    if (req.method === 'GET') {
      const { data: rows } = await supabase.from('platform_settings').select('key, value').in('key', KEYS);
      const settings = {};
      for (const row of rows || []) settings[row.key] = row.value;
      const whatsapp = settings.support_whatsapp || '';
      return res.status(200).json({
        whatsapp,
        whatsapp_ready: !!whatsapp,
        hours: settings.support_hours || 'السبت–الخميس، 9 صباحاً–6 مساءً بتوقيت الرياض',
        sla: settings.support_sla || 'أول رد خلال ساعة عمل واحدة',
        email: settings.support_email || '',
        note: whatsapp
          ? 'الدعم متاح عبر واتساب بالعربية'
          : 'قناة دعم واتساب لم تُضبط بعد من لوحة المدير — سيظهر الرقم هنا فور إعداده',
      });
    }

    if (req.method === 'PUT') {
      const token = req.headers.authorization?.replace('Bearer ', '');
      if (!token) return res.status(401).json({ error: 'يجب تسجيل الدخول' });
      const { data: { user }, error } = await supabase.auth.getUser(token).catch((e) => ({ data: { user: null }, error: e }));
      if (error && authServiceUnavailable(error)) return res.status(503).json({ error: 'تعذّر التحقق من الجلسة حالياً. أعد المحاولة بعد قليل.', code: 'db_unavailable', retryable: true });
      if (error || !user) return res.status(401).json({ error: 'جلسة غير صالحة' });
      const { data: staff } = await supabase
        .from('platform_staff').select('role').eq('email', user.email).maybeSingle();
      if (!staff || !['super_admin', 'support_agent', 'admin'].includes(staff.role)) {
        return res.status(403).json({ error: 'صلاحية الدعم مطلوبة' });
      }
      const body = req.body || {};
      const updates = [];
      for (const key of KEYS) {
        if (body[key] === undefined) continue;
        const { data: existing } = await supabase
          .from('platform_settings').select('id').eq('key', key).maybeSingle();
        if (existing) {
          const { error: upErr } = await supabase
            .from('platform_settings').update({ value: body[key], category: 'support' }).eq('id', existing.id);
          if (upErr) throw upErr;
        } else {
          const { error: insErr } = await supabase
            .from('platform_settings').insert({ key, value: body[key], category: 'support' });
          if (insErr) throw insErr;
        }
        updates.push(key);
      }
      return res.status(200).json({ ok: true, updated_keys: updates });
    }

    res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('support API error:', err);
    res.status(500).json({ error: err.message });
  }
}
