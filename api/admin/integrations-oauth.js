/**
 * Admin Integration OAuth Settings — بيانات تطبيقات المزوّدين (Google/Microsoft).
 * GET  : الحالة + الأسرار مقنّعة (لا تُرجع أبداً) + عنوان إعادة التوجيه المطلوب في بوابة المزوّد
 * PUT  : حفظ Client ID/Secret (يُشفّران فوراً) — حفظ سر جديد يُصفّر حالة «مُختبرة» القديمة
 */
import { withAdmin, adminAudit, AdminApiError } from '../../engine/admin-auth.js';

const KEYS = [
  'google_oauth_client_id', 'google_oauth_client_secret', 'google_oauth_tested',
  'microsoft_oauth_client_id', 'microsoft_oauth_client_secret', 'microsoft_oauth_tested',
];

async function getSetting(supabase, key) {
  const { data } = await supabase.from('platform_settings').select('id, value').eq('key', key).maybeSingle();
  return data || null;
}

async function setSetting(supabase, key, value) {
  const existing = await getSetting(supabase, key);
  if (existing) {
    const { error } = await supabase.from('platform_settings').update({ value: value }).eq('id', existing.id);
    if (error) throw new AdminApiError(500, 'تعذر تحديث الإعداد: ' + error.message);
  } else {
    const { error } = await supabase.from('platform_settings').insert({ key, value, category: 'integrations_oauth' });
    if (error) throw new AdminApiError(500, 'تعذر إنشاء الإعداد: ' + error.message);
  }
}

function mask(value) {
  const v = String(value || '');
  if (!v) return '';
  if (v.length <= 10) return '••••••••';
  return `${v.slice(0, 4)}••••••••${v.slice(-4)}`;
}

export default withAdmin(['super_admin'], async (req, res, { staff }) => {
  const supabase = (await import('../db-client.js')).default;

  if (req.method === 'GET') {
    const values = {};
    for (const key of KEYS) {
      const row = await getSetting(supabase, key);
      values[key] = row ? row.value : null;
    }
    // عنوان إعادة التوجيه الذي يجب تسجيله في بوابة المزوّد (من أصل الطلب)
    const origin = (req.headers.origin || `https://${req.headers.host}`).replace(/\/$/, '');
    const redirectUri = `${origin}/api/integrations/oauth`;
    const googleConfigured = Boolean(values.google_oauth_client_id && values.google_oauth_client_secret);
    const microsoftConfigured = Boolean(values.microsoft_oauth_client_id && values.microsoft_oauth_client_secret);
    return res.status(200).json({
      settings: {
        google: {
          client_id: values.google_oauth_client_id || '',
          client_id_masked: mask(values.google_oauth_client_id),
          client_secret_set: Boolean(values.google_oauth_client_secret),
          client_secret_masked: mask(values.google_oauth_client_secret),
          tested: values.google_oauth_tested === true || values.google_oauth_tested === 'true',
          configured: googleConfigured,
        },
        microsoft: {
          client_id: values.microsoft_oauth_client_id || '',
          client_id_masked: mask(values.microsoft_oauth_client_id),
          client_secret_set: Boolean(values.microsoft_oauth_client_secret),
          client_secret_masked: mask(values.microsoft_oauth_client_secret),
          tested: values.microsoft_oauth_tested === true || values.microsoft_oauth_tested === 'true',
          configured: microsoftConfigured,
        },
      },
      redirect_uri: redirectUri,
      scopes: {
        google: 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.readonly',
        microsoft: 'openid profile offline_access Files.ReadWrite.All',
      },
      note: 'لا نجزم بجاهزية الربط قبل حفظ بيانات التطبيق واختباره بحساب حقيقي.',
    });
  }

  if (req.method === 'PUT') {
    const body = req.body || {};
    const updated = [];
    // Google
    if (body.google_client_id !== undefined) {
      await setSetting(supabase, 'google_oauth_client_id', String(body.google_client_id));
      updated.push('google_client_id');
    }
    if (body.google_client_secret) {
      await setSetting(supabase, 'google_oauth_client_secret', String(body.google_client_secret));
      await setSetting(supabase, 'google_oauth_tested', false);
      updated.push('google_client_secret');
    }
    // Microsoft
    if (body.microsoft_client_id !== undefined) {
      await setSetting(supabase, 'microsoft_oauth_client_id', String(body.microsoft_client_id));
      updated.push('microsoft_client_id');
    }
    if (body.microsoft_client_secret) {
      await setSetting(supabase, 'microsoft_oauth_client_secret', String(body.microsoft_client_secret));
      await setSetting(supabase, 'microsoft_oauth_tested', false);
      updated.push('microsoft_client_secret');
    }
    if (body.mark_google_tested !== undefined) {
      await setSetting(supabase, 'google_oauth_tested', Boolean(body.mark_google_tested));
      updated.push('google_tested');
    }
    if (body.mark_microsoft_tested !== undefined) {
      await setSetting(supabase, 'microsoft_oauth_tested', Boolean(body.mark_microsoft_tested));
      updated.push('microsoft_tested');
    }
    await adminAudit(staff, 'integrations.oauth_settings.updated', 'platform_setting', null, { fields: updated });
    return res.status(200).json({ ok: true, updated, message: updated.length ? `حُفظت: ${updated.join('، ')}` : 'لا تغييرات' });
  }

  return res.status(405).json({ error: 'استخدم GET أو PUT' });
});
