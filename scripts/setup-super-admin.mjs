/**
 * SAWTI — إعداد حساب Super Admin بطريقة آمنة (قابل للتكرار)
 * ---------------------------------------------------------
 * كلمة المرور تُمرّر عبر متغير بيئة فقط (SAWTI_ADMIN_PASSWORD) ولا تُكتب
 * في أي ملف ولا تُخزّن نصاً صريحاً — Supabase Auth يحفظها كتجزئة bcrypt.
 * السكربت يطبع الحالة فقط ولا يكشف أي بيانات اعتماد.
 *
 * التشغيل (مرة واحدة من مسؤول الخادم):
 *   SAWTI_ADMIN_EMAIL=admin@sawti.sa \
 *   SAWTI_ADMIN_PASSWORD='<كلمة المرور القوية>' \
 *   SAWTI_ADMIN_NAME='اسم المدير' \
 *   node scripts/setup-super-admin.mjs
 */
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

const envFile = readFileSync(new URL('../.env', import.meta.url), 'utf8');
const env = {};
for (const line of envFile.split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
}
const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } });

const EMAIL = (process.env.SAWTI_ADMIN_EMAIL || 'admin@sawti.sa').trim().toLowerCase();
const PASSWORD = process.env.SAWTI_ADMIN_PASSWORD || '';
const FULL_NAME = process.env.SAWTI_ADMIN_NAME || 'سلطان القحطاني';

async function main() {
  if (!PASSWORD) {
    console.error('✖ مرّر كلمة المرور عبر متغير البيئة SAWTI_ADMIN_PASSWORD (لا تُكتبها في أي ملف)');
    process.exit(1);
  }
  if (PASSWORD.length < 10) {
    console.error('✖ كلمة المرور يجب أن تكون 10 أحرف على الأقل');
    process.exit(1);
  }

  // 1) البحث عن حساب المصادقة أو إنشاؤه
  const { data: list } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
  const authUser = (list?.users || []).find((u) => (u.email || '').toLowerCase() === EMAIL);
  let userId;
  if (authUser) {
    // تحديث كلمة المرور → تُخزّن كتجزئة bcrypt داخل Supabase Auth (ليست نصاً صريحاً)
    const { error } = await supabase.auth.admin.updateUserById(authUser.id, {
      password: PASSWORD,
      email_confirm: true,
      ban_duration: 'none',
      user_metadata: { ...authUser.user_metadata, full_name: FULL_NAME, platform_staff: true },
    });
    if (error) throw new Error('تعذر تحديث كلمة المرور: ' + error.message);
    userId = authUser.id;
    console.log('✓ حساب المصادقة موجود — حُدّثت كلمة المرور (تجزئة bcrypt، لا تُخزّن نصاً)');
  } else {
    const { data: created, error } = await supabase.auth.admin.createUser({
      email: EMAIL, password: PASSWORD, email_confirm: true,
      user_metadata: { full_name: FULL_NAME, platform_staff: true },
    });
    if (error) throw new Error('تعذر إنشاء حساب المصادقة: ' + error.message);
    userId = created.user.id;
    console.log('✓ أُنشئ حساب المصادقة — كلمة المرور مخزّنة كتجزئة bcrypt فقط');
  }

  // 2) ضبط دور Super Admin في سجل الموظفين (يُتحقق منه في كل مسار /api/admin/*)
  const { data: existing } = await supabase.from('platform_staff').select('id').eq('email', EMAIL).maybeSingle();
  const row = {
    auth_user_id: userId, email: EMAIL, full_name: FULL_NAME,
    role: 'super_admin', status: 'active',
    mfa_required: true, mfa_enabled: false,
  };
  if (existing) {
    const { error } = await supabase.from('platform_staff').update(row).eq('id', existing.id);
    if (error) throw new Error('تعذر تحديث سجل الموظف: ' + error.message);
    console.log('✓ سجل platform_staff: role=super_admin | status=active | mfa_required=true');
  } else {
    const { error } = await supabase.from('platform_staff').insert(row);
    if (error) throw new Error('تعذر إنشاء سجل الموظف: ' + error.message);
    console.log('✓ أُنشئ سجل platform_staff: role=super_admin | mfa_required=true');
  }

  // 3) ضبط إعداد المنصة: فرض MFA للمديرين
  const { data: setting } = await supabase.from('platform_settings').select('id, value').eq('key', 'enforce_mfa_for_admins').maybeSingle();
  if (setting) {
    await supabase.from('platform_settings').update({ value: true, updated_at: new Date().toISOString() }).eq('id', setting.id);
  } else {
    await supabase.from('platform_settings').insert({ key: 'enforce_mfa_for_admins', value: true, category: 'security' });
  }
  console.log('✓ إعداد المنصة enforce_mfa_for_admins = true');

  // 4) تسجيل العملية في سجل التدقيق (بدون كلمة المرور أبداً)
  const { data: staffRow } = await supabase.from('platform_staff').select('id, email, role').eq('email', EMAIL).maybeSingle();
  await supabase.from('platform_audit_logs').insert({
    staff_id: staffRow?.id || null, staff_email: EMAIL, role: 'super_admin',
    action: 'super_admin.configured', entity_type: 'platform_staff', entity_id: staffRow?.id || null,
    details: { email: EMAIL, password_storage: 'bcrypt-hash (Supabase Auth)', mfa_required: true, source: 'scripts/setup-super-admin.mjs' },
  });
  console.log('✓ سُجّلت العملية في platform_audit_logs (بدون أي بيانات اعتماد)');

  // 5) التحقق النهائي
  const { data: check } = await supabase.from('platform_staff').select('email, role, status, mfa_required, mfa_enabled').eq('email', EMAIL).maybeSingle();
  console.log('\n✅ تم الضبط:', JSON.stringify(check));
  console.log('   الدخول: /admin/login — عند أول دخول يُطلب تفعيل MFA (TOTP) وفق إعدادات المنصة');
}

main().catch((e) => { console.error('❌', e.message); process.exit(1); });
