/**
 * SAWTI — إعداد أول Super Admin (مرة واحدة فقط)
 * ---------------------------------------------------------
 * المشكلة التي يعالجها: مالك المنصة لا يستطيع الدخول للوحة الإدارة
 * لأنه لا يعرف بيانات الدخول ولا توجد طريقة موثّقة لإنشائها.
 *
 * آلية آمنة بدون بيانات افتراضية:
 *  1) GET  /api/admin/bootstrap → يكشف الحالة فقط:
 *     - not_setup + setup_token يُولّد مرة واحدة (يُخزّن مقنّناً SHA-256)
 *       ويُعرض للمالك الذي يفتح الإعداد أول مرة (قبل وجود أي مدير).
 *     - already_initialized بعد وجود أول مدير (لا يُعاد أي توكن بعدها أبداً).
 *  2) POST /api/admin/bootstrap { setup_token, email, full_name, password }
 *     → ينشئ حساب المصادقة + صف platform_staff بدور super_admin
 *       مع mfa_required=true (سيُطلب تفعيل MFA عند أول دخول).
 *  3) إذا كان متغير البيئة SAWTI_SETUP_TOKEN مضبوطاً في الخادم فهو المعتمد
 *     وحده ولا يخرج من الخادم أبداً (المسار الموصى به إنتاجياً).
 *
 * لا يُنشئ أي كلمات مرور افتراضية ولا يكشف أسراراً بعد الإعداد.
 */
import crypto from 'node:crypto';
import supabase from '../db-client.js';
import { AdminApiError, adminAudit } from '../../engine/admin-auth.js';
import { applyCors } from '../../engine/cors.js';
import { enforceRateLimit } from '../../engine/api-rate-limit.js';

const SETUP_KEY = 'admin_bootstrap_setup_token_hash';
const USED_KEY = 'admin_bootstrap_used';

async function setting(key) {
  const { data } = await supabase.from('platform_settings').select('id, value').eq('key', key).maybeSingle();
  return data || null;
}

async function hasSuperAdmin() {
  const { data, error } = await supabase
    .from('platform_staff')
    .select('id, email, full_name, created_at')
    .eq('role', 'super_admin')
    .limit(1);
  if (error) throw new AdminApiError(500, 'تعذر فحص حالة الإعداد: ' + error.message);
  return (data && data[0]) || null;
}

function withApi(handler) {
  return async (req, res) => {
    applyCors(req, res);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.status(204).end();
    try {
      enforceRateLimit(req, { scope: 'admin-bootstrap', limit: 30, windowMs: 60_000 });
      return await handler(req, res);
    } catch (err) {
      const status = err && err.statusCode ? err.statusCode : 500;
      console.error('[sawti-bootstrap]', err);
      return res.status(status).json({ error: err.message || 'خطأ في الإعداد' });
    }
  };
}

export default withApi(async (req, res) => {
  const existing = await hasSuperAdmin();

  /* ------------------------------ الحالة ------------------------------ */
  if (req.method === 'GET') {
    if (existing) {
      return res.status(200).json({
        status: 'already_initialized',
        super_admin: { email: existing.email, full_name: existing.full_name, created_at: existing.created_at },
        instructions: 'تم إعداد مدير المنصة مسبقاً. الدخول عبر /admin/login ببريد المدير وكلمة مروره. فقدان البيانات؟ أعِد الإعداد من الخادم وفق docs/ADMIN-SETUP.md (إعادة تعيين موثّقة من مسؤول الخادم).',
      });
    }

    const envToken = process.env.SAWTI_SETUP_TOKEN;
    if (envToken) {
      return res.status(200).json({
        status: 'not_setup',
        token_source: 'server_env',
        instructions: 'الإعداد محمي بمتغير البيئة SAWTI_SETUP_TOKEN في الخادم — أدخل التوكن ذاته في نموذج الإعداد (لا يخرج من الخادم إلى أي واجهة).',
      });
    }

    const used = await setting(USED_KEY);
    if (used && used.value && used.value.used) {
      return res.status(200).json({
        status: 'token_consumed',
        instructions: 'استُهلك توكن الإعداد ولم يُكتمل الإعداد. من مسؤول الخادم: عيّن SAWTI_SETUP_TOKEN في بيئة الخادم ثم أعد المحاولة (مسار موثّق في docs/ADMIN-SETUP.md).',
      });
    }

    // توكن إعداد يُولّد مرة واحدة ويُخزّن مقنّناً — يظهر هنا فقط وقبل وجود أي مدير
    const token = `sawti_setup_${crypto.randomBytes(24).toString('hex')}`;
    const hash = crypto.createHash('sha256').update(token).digest('hex');
    const stored = await setting(SETUP_KEY);
    if (stored) {
      await supabase.from('platform_settings').update({ value: { hash }, updated_at: new Date().toISOString() }).eq('id', stored.id);
    } else {
      await supabase.from('platform_settings').insert({ key: SETUP_KEY, value: { hash }, category: 'security' });
    }
    return res.status(200).json({
      status: 'not_setup',
      token_source: 'one_time_generated',
      setup_token: token,
      instructions: 'هذا توكن إعداد يُعرض مرة واحدة فقط لمالك المنصة قبل إنشاء أول مدير. احتفظ به الآن، ثم أكمل النموذج (بريد + اسم + كلمة مرور قوية) ليُنشأ حساب Super Admin ويُطلب منه تفعيل MFA عند أول دخول. بعد الإعداد لا يُولّد أي توكن جديد.',
    });
  }

  /* ------------------------------ التنفيذ ------------------------------ */
  if (req.method !== 'POST') return res.status(405).json({ error: 'الطريقة غير مدعومة' });

  const { setup_token, email, full_name, password } = req.body || {};
  if (existing) throw new AdminApiError(409, 'تم إعداد مدير المنصة مسبقاً — لا يمكن تكرار الإعداد. راجع docs/ADMIN-SETUP.md لخطة الاستعادة الموثّقة');
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email))) throw new AdminApiError(400, 'بريد المدير غير صحيح');
  if (!full_name || String(full_name).trim().length < 2) throw new AdminApiError(400, 'اسم المدير مطلوب');
  if (!password || String(password).length < 10) throw new AdminApiError(400, 'كلمة المرور 10 أحرف على الأقل مع أحرف كبيرة وصغيرة وأرقام ورموز');

  // التحقق من توكن الإعداد (env أولاً ثم التوكن المولّد المخزّن مقنّناً)
  const envToken = process.env.SAWTI_SETUP_TOKEN;
  let tokenOk = false;
  if (envToken) {
    tokenOk = String(setup_token || '') === envToken;
  } else {
    const stored = await setting(SETUP_KEY);
    const expected = stored && stored.value ? stored.value.hash : null;
    tokenOk = Boolean(expected) && String(setup_token || '') !== '' &&
      crypto.createHash('sha256').update(String(setup_token)).digest('hex') === expected;
  }
  if (!tokenOk) throw new AdminApiError(403, 'توكن الإعداد غير صحيح أو منتهي — راجع docs/ADMIN-SETUP.md لخطوات مسؤول الخادم');

  const { data: clash } = await supabase.from('platform_staff').select('id').eq('email', String(email).trim()).maybeSingle();
  if (clash) throw new AdminApiError(409, 'هذا البريد مسجّل مسبقاً كموظف منصة');

  const { data: created, error: createError } = await supabase.auth.admin.createUser({
    email: String(email).trim(),
    password: String(password),
    email_confirm: true,
    user_metadata: { full_name: String(full_name).trim(), platform_staff: true, bootstrapped: true },
  });
  if (createError) throw new AdminApiError(500, 'تعذر إنشاء حساب المصادقة: ' + createError.message);

  const { data: row, error: insertError } = await supabase
    .from('platform_staff')
    .insert({
      auth_user_id: created.user.id,
      email: String(email).trim(),
      full_name: String(full_name).trim(),
      role: 'super_admin',
      status: 'active',
      mfa_enabled: false,
      mfa_required: true,
    })
    .select()
    .single();
  if (insertError) throw new AdminApiError(500, 'تعذر تسجيل المدير: ' + insertError.message);

  // إبطال التوكن نهائياً (استُهلك)
  const used = await setting(USED_KEY);
  if (used) {
    await supabase.from('platform_settings').update({ value: { used: true, at: new Date().toISOString(), by: row.email }, updated_at: new Date().toISOString() }).eq('id', used.id);
  } else {
    await supabase.from('platform_settings').insert({ key: USED_KEY, value: { used: true, at: new Date().toISOString(), by: row.email }, category: 'security' });
  }
  const tokenRow = await setting(SETUP_KEY);
  if (tokenRow) await supabase.from('platform_settings').update({ value: { hash: null, consumed: true }, updated_at: new Date().toISOString() }).eq('id', tokenRow.id);

  await adminAudit({ id: row.id, email: row.email, role: 'super_admin' }, 'bootstrap.first_super_admin_created', 'platform_staff', row.id, { email: row.email, mfa_required: true, method: envToken ? 'env_token' : 'one_time_token' });

  return res.status(201).json({
    ok: true,
    super_admin: { email: row.email, full_name: row.full_name, role: row.role },
    next_steps: [
      'اذهب إلى /admin/login وسجّل الدخول بهذا البريد وكلمة المرور التي اخترتها',
      'عند أول دخول سيطلب النظام تفعيل المصادقة متعددة العوامل (TOTP) — إلزامي لدور Super Admin ويُفعّل في الخلفية',
      'احفظ كلمة المرور في مدير كلمات مرور — لا يمكن استعادتها من المنصة',
    ],
    login_path: '/admin/login',
  });
});
