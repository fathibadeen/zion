/** لوحة المدير — بوابة ميسر + معلومات البائع الضريبية + التجربة المجانية + المدفوعات */
import supabase from '../db-client.js';
import { applyCors } from '../../engine/cors.js';
import { authServiceUnavailable } from '../../engine/api-helpers.js';
import { enforceRateLimit } from '../../engine/api-rate-limit.js';

const SETTING_KEYS = [
  'moyasar_publishable_key', 'moyasar_secret_key', 'moyasar_tested',
  'zatca_certificate', 'fatoora_api_url', 'fatoora_tested',
  'seller_name', 'seller_vat_number', 'seller_address',
  'trial_credit_sar', 'trial_days', 'trial_requires_card', 'vat_rate',
  'support_whatsapp', 'support_hours',
];

async function isSuperOrFinance(req) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return { authorized: false, status: 401, error: 'يجب تسجيل الدخول' };
  const { data: { user }, error } = await supabase.auth.getUser(token).catch((e) => ({ data: { user: null }, error: e }));
  if (error && authServiceUnavailable(error)) return { authorized: false, status: 503, error: 'تعذّر التحقق من الجلسة حالياً. أعد المحاولة بعد قليل.' };
  if (error || !user) return { authorized: false, status: 401, error: 'جلسة غير صالحة' };
  const { data: staff } = await supabase
    .from('platform_staff').select('role').eq('email', user.email).maybeSingle();
  if (!staff || !['super_admin', 'finance_manager'].includes(staff.role)) {
    return { authorized: false, status: 403, error: 'صلاحيات المالية أو Super Admin مطلوبة' };
  }
  return { authorized: true, user };
}


async function setSetting(key, value) {
  const { data: existing } = await supabase
    .from('platform_settings').select('id').eq('key', key).maybeSingle();
  if (existing) {
    const { error } = await supabase
      .from('platform_settings').update({ value, category: 'billing' }).eq('id', existing.id);
    if (error) throw error;
  } else {
    const { error } = await supabase
      .from('platform_settings').insert({ key, value, category: 'billing' });
    if (error) throw error;
  }
}

function mask(value) {
  if (!value) return '';
  if (value.length <= 8) return '••••';
  return `${value.slice(0, 4)}••••••••${value.slice(-4)}`;
}

export default async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  enforceRateLimit(req, { scope: 'admin-billing', limit: 120, windowMs: 60_000 });

  try {
    const auth = await isSuperOrFinance(req);
    if (!auth.authorized) return res.status(auth.status).json({ error: auth.error });

    if (req.method === 'GET') {
      const { data: rows } = await supabase
        .from('platform_settings').select('key, value').in('key', SETTING_KEYS);
      const settings = {};
      for (const row of rows || []) settings[row.key] = row.value;
      const configured = !!(settings.moyasar_publishable_key && settings.moyasar_secret_key);
      const tested = configured && (settings.moyasar_tested === true || settings.moyasar_tested === 'true');

      const { data: payments } = await supabase
        .from('payments').select('*')
        .order('created_at', { ascending: false })
        .limit(50);
      const orgIds = [...new Set((payments || []).map((p) => p.organization_id))];
      const invoiceIds = [...new Set((payments || []).map((p) => p.invoice_id).filter(Boolean))];
      const orgNames = {};
      const invoiceNumbers = {};
      if (orgIds.length) {
        const { data: orgs } = await supabase
          .from('organizations').select('id, name').in('id', orgIds);
        for (const o of orgs || []) orgNames[o.id] = o.name;
      }
      if (invoiceIds.length) {
        const { data: invs } = await supabase
          .from('invoices').select('id, number').in('id', invoiceIds);
        for (const inv of invs || []) invoiceNumbers[inv.id] = inv.number;
      }

      return res.status(200).json({
        settings: {
          moyasar_publishable_key: settings.moyasar_publishable_key || '',
          moyasar_secret_key_masked: mask(settings.moyasar_secret_key),
          moyasar_secret_key_set: !!settings.moyasar_secret_key,
          moyasar_tested: tested,
          seller_name: settings.seller_name || 'شركة صوتي للذكاء الاصطناعي',
          seller_vat_number: settings.seller_vat_number || '',
          seller_address: settings.seller_address || 'الرياض، المملكة العربية السعودية',
          trial_credit_sar: Number(settings.trial_credit_sar || 50),
          trial_days: Number(settings.trial_days || 14),
          trial_requires_card: settings.trial_requires_card === true || settings.trial_requires_card === 'true',
          vat_rate: Number(settings.vat_rate || 15),
          support_whatsapp: settings.support_whatsapp || '',
          support_hours: settings.support_hours || 'السبت–الخميس، 9 صباحاً–6 مساءً بتوقيت الرياض',
          zatca_certificate_set: !!settings.zatca_certificate,
          zatca_certificate_masked: settings.zatca_certificate ? `${String(settings.zatca_certificate).slice(0, 24)}…` : '',
          fatoora_api_url: settings.fatoora_api_url || '',
          fatoora_tested: settings.fatoora_tested === true || settings.fatoora_tested === 'true',
        },
        zatca_phase2: {
          foundations_ready: true,
          ubl_xml: 'منفذ — UBL 2.1',
          uuid: 'منفذ',
          hash_chain: 'منفذ — SHA-256 (PIH)',
          certificate: settings.zatca_certificate ? 'محفوظة — بانتظار اختبار الختم' : 'غير مرفوعة — مطلوبة من بوابة فاتورة',
          fatoora_api: settings.fatoora_api_url ? 'مربوطة — بانتظار اختبار الإرسال' : 'بانتظار المفاتيح',
          compliant: false,
          note: 'المرحلة الثانية غير مكتملة — الختم التشفيري والإرسال يلزمهما شهادة الهيئة واختبار ربط فعلي قبل أي جزم بالجاهزية.',
        },
        gateway: {
          configured, tested,
          ready: configured && tested,
          label: !configured ? 'بانتظار إدخال المفاتيح' : (!tested ? 'مربوطة — بانتظار اختبار أول دفعة' : 'مربوطة ومُختبرة'),
        },
        payments: (payments || []).map((p) => ({
          ...p,
          invoice_number: invoiceNumbers[p.invoice_id] || null,
          organization_name: orgNames[p.organization_id] || '—',
        })),
      });
    }

    if (req.method === 'PUT') {
      const body = req.body || {};
      const updates = [];
      const keyMap = {
        moyasar_publishable_key: body.moyasar_publishable_key,
        seller_name: body.seller_name,
        seller_vat_number: body.seller_vat_number,
        seller_address: body.seller_address,
        trial_credit_sar: body.trial_credit_sar,
        trial_days: body.trial_days,
        trial_requires_card: body.trial_requires_card,
        vat_rate: body.vat_rate,
        support_whatsapp: body.support_whatsapp,
        support_hours: body.support_hours,
      };
      for (const [key, value] of Object.entries(keyMap)) {
        if (value === undefined) continue;
        const stored = value === true ? true : value === false ? false : value;
        await setSetting(key, stored);
        updates.push(key);
      }
      if (body.moyasar_secret_key) {
        await setSetting('moyasar_secret_key', body.moyasar_secret_key);
        updates.push('moyasar_secret_key');
        await setSetting('moyasar_tested', false);
      }
      if (body.zatca_certificate !== undefined) {
        await setSetting('zatca_certificate', body.zatca_certificate);
        await setSetting('fatoora_tested', false);
        updates.push('zatca_certificate');
      }
      if (body.fatoora_api_url !== undefined) {
        await setSetting('fatoora_api_url', body.fatoora_api_url);
        await setSetting('fatoora_tested', false);
        updates.push('fatoora_api_url');
      }
      if (body.fatoora_tested !== undefined) {
        await setSetting('fatoora_tested', !!body.fatoora_tested);
        updates.push('fatoora_tested');
      }
      if (body.mark_tested !== undefined) {
        await setSetting('moyasar_tested', !!body.mark_tested);
        updates.push('moyasar_tested');
      }
      return res.status(200).json({ ok: true, updated_keys: updates });
    }

    res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    console.error('admin billing API error:', err);
    res.status(500).json({ error: err.message });
  }
}
