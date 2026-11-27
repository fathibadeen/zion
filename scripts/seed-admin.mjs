/** Seed لوحة إدارة Sawti — الباقات، الموظفون، المزودون، SIP، الفواتير، التذاكر، الإشعارات، الإعدادات */
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';

const envFile = readFileSync(new URL('../.env', import.meta.url), 'utf8');
const env = {};
for (const line of envFile.split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
}
const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } });

const SUPER_ID = 'd5bd7d68-cab5-4c3c-85ae-edb8cf86997c'; // admin@sawti.sa
const SUPPORT_ID = '94de82b6-cf61-4ea8-a387-0bbfdbb6e02f'; // support@sawti.sa
const daysFromNow = (d) => new Date(Date.now() + d * 86400000).toISOString();
const daysAgo = (d) => new Date(Date.now() - d * 86400000).toISOString();

async function main() {
  console.log('🛡️ Seed لوحة الإدارة');

  /* موظفو المنصة */
  const { data: existingStaff } = await supabase.from('platform_staff').select('id').limit(1);
  if (!existingStaff || !existingStaff.length) {
    await supabase.from('platform_staff').insert([
      { auth_user_id: SUPER_ID, email: 'admin@sawti.sa', full_name: 'سلطان القحطاني', role: 'super_admin', status: 'active', mfa_enabled: true, mfa_required: true, last_login_at: daysAgo(0) },
      { auth_user_id: SUPPORT_ID, email: 'support@sawti.sa', full_name: 'ريم العسيري', role: 'support_agent', status: 'active', mfa_enabled: false, last_login_at: daysAgo(1) },
      { auth_user_id: null, email: 'finance@sawti.sa', full_name: 'منال الدوسري', role: 'finance_manager', status: 'active', mfa_enabled: true, last_login_at: daysAgo(2) },
      { auth_user_id: null, email: 'tech@sawti.sa', full_name: 'عمر الحربي', role: 'technical_operator', status: 'active', mfa_enabled: true, last_login_at: daysAgo(1) },
    ]);
    console.log('  ✓ platform_staff: 4 موظفين');
  }

  /* الباقات */
  const { data: existingPlans } = await supabase.from('plans').select('id').limit(1);
  let plans;
  if (!existingPlans || !existingPlans.length) {
    const { data: inserted, error } = await supabase.from('plans').insert([
      { code: 'starter', name: 'Starter', price_monthly: 199, price_yearly: 1990, max_agents: 2, included_minutes: 500, max_users: 3, knowledge_limit_mb: 25, max_integrations: 1, features: ['وكيلان صوتيان', '500 دقيقة شهرياً', 'تقارير أساسية', 'دعم بريدي'], is_active: true, sort_order: 1 },
      { code: 'business', name: 'Business', price_monthly: 499, price_yearly: 4990, max_agents: 6, included_minutes: 2500, max_users: 10, knowledge_limit_mb: 200, max_integrations: 3, features: ['6 وكلاء', '2500 دقيقة شهرياً', 'الأسئلة الشائعة والمعرفة', 'تحويل لموظف', 'دعم ذو أولوية'], is_active: true, sort_order: 2 },
      { code: 'enterprise', name: 'Enterprise', price_monthly: 799, price_yearly: 7990, max_agents: 20, included_minutes: 12000, max_users: 50, knowledge_limit_mb: 2000, max_integrations: 10, features: ['20 وكيلاً', '12000 دقيقة', 'SLA 99.9%', 'مدير حساب', 'تكاملات API'], is_active: true, sort_order: 3 },
    ]).select();
    if (error) throw new Error('plans: ' + error.message);
    plans = inserted;
    console.log('  ✓ plans: 3 باقات (199/499/799)');
  }

  /* شركات إضافية لبيانات أغنى + اشتراكات وفواتير */
  const { data: elite } = await supabase.from('organizations').select('id, name').eq('slug', 'elite-clinic').maybeSingle();
  const orgIds = {};
  if (elite) orgIds['elite-clinic'] = elite.id;

  const extraOrgs = [
    { slug: 'al-siddah-rest', name: 'مطعم بيت السدّة', business: 'restaurant' },
    { slug: 'sharq-offers', name: 'متجر عروض الشرق', business: 'retail' },
  ];
  for (const o of extraOrgs) {
    const { data: found } = await supabase.from('organizations').select('id').eq('slug', o.slug).maybeSingle();
    if (found) { orgIds[o.slug] = found.id; continue; }
    const { data: created } = await supabase.from('organizations').insert({ name: o.name, slug: o.slug, business_type: o.business, status: 'active', plan: 'trial' }).select().single();
    orgIds[o.slug] = created.id;
    await supabase.from('agents').insert({
      organization_id: created.id, name: 'وكيل الاستقبال', description: 'وكيل مبدئي',
      personality: 'friendly', system_prompt: 'ودود وقريب من العميل.', dialect: 'saudi', language: 'ar',
      voice_provider: 'groq', voice_id: 'fahad', greeting: 'هلا وغلا فيك، كيف أقدر خدمك؟', status: 'draft',
    });
    await supabase.from('organization_members').insert({ organization_id: created.id, invited_email: `owner@${o.slug}.sa`, role: 'owner', status: 'active' });
  }
  console.log('  ✓ الشركات: 3 (النخبة + بيت السدّة + عروض الشرق)');

  /* اشتراكات */
  const { data: existingSubs } = await supabase.from('subscriptions').select('id').limit(1);
  if (!existingSubs || !existingSubs.length) {
    const business = plans.find((p) => p.code === 'business');
    const starter = plans.find((p) => p.code === 'starter');
    await supabase.from('subscriptions').insert([
      { organization_id: orgIds['elite-clinic'], plan_id: business.id, status: 'active', billing_cycle: 'monthly', started_at: daysAgo(120), current_period_end: daysFromNow(18) },
      { organization_id: orgIds['al-siddah-rest'], plan_id: starter.id, status: 'trial', billing_cycle: 'monthly', trial_ends_at: daysFromNow(9), current_period_end: daysFromNow(9), started_at: daysAgo(5) },
      { organization_id: orgIds['sharq-offers'], plan_id: starter.id, status: 'past_due', billing_cycle: 'monthly', started_at: daysAgo(70), current_period_end: daysAgo(4) },
    ]);
    console.log('  ✓ subscriptions: 3 (نشط/تجريبي/متأخر)');
  }

  /* فواتير */
  const { data: existingInvoices } = await supabase.from('invoices').select('id').limit(1);
  if (!existingInvoices || !existingInvoices.length) {
    const rows = [];
    const eliteId = orgIds['elite-clinic'];
    for (let i = 3; i >= 1; i--) {
      rows.push({
        organization_id: eliteId, number: `INV-2026${String(11 - i).padStart(2, '0')}-${1000 + i}`,
        amount: 499, currency: 'SAR', status: 'paid', plan_name: 'Business',
        period_start: daysAgo(i * 30 + 30), period_end: daysAgo(i * 30),
        issued_at: daysAgo(i * 30 + 25), due_at: daysAgo(i * 30 + 20), paid_at: daysAgo(i * 30 + 22),
        gateway_ref: `ch_3P${i}Kx9LmQ2Tr0VbN8yW`, confirmed_by: 'finance@sawti.sa',
      });
    }
    rows.push({ organization_id: eliteId, number: `INV-202611-${1042}`, amount: 499, currency: 'SAR', status: 'open', plan_name: 'Business', period_start: daysAgo(5), period_end: daysFromNow(25), issued_at: daysAgo(5), due_at: daysFromNow(9) });
    rows.push({ organization_id: orgIds['sharq-offers'], number: `INV-202610-${1043}`, amount: 199, currency: 'SAR', status: 'overdue', plan_name: 'Starter', period_start: daysAgo(35), period_end: daysAgo(5), issued_at: daysAgo(33), due_at: daysAgo(19) });
    rows.push({ organization_id: orgIds['al-siddah-rest'], number: `INV-202611-${1044}`, amount: 0, currency: 'SAR', status: 'draft', plan_name: 'Starter', issued_at: daysAgo(2), due_at: daysFromNow(12), notes: 'فترة تجريبية — تُصدر عند التحويل للاشتراك' });
    await supabase.from('invoices').insert(rows);
    console.log(`  ✓ invoices: ${rows.length} (3 مدفوعة بمرجع بوابة + مفتوحة + متأخرة + مسودة)`);
  }

  /* مزودو AI */
  const { data: existingProviders } = await supabase.from('ai_providers').select('id').limit(1);
  if (!existingProviders || !existingProviders.length) {
    await supabase.from('ai_providers').insert([
      { category: 'stt', provider: 'groq', name: 'Groq Whisper', model: 'whisper-large-v3-turbo', is_default: true, is_active: true, status: 'not_configured', rate_limit_per_min: 120, pricing: { per_hour_usd: 0.04 } },
      { category: 'llm', provider: 'groq', name: 'Groq LLM', model: 'llama-3.3-70b-versatile', is_default: true, is_active: true, status: 'not_configured', rate_limit_per_min: 120, pricing: { per_million_tokens_usd: 0.6 } },
      { category: 'tts', provider: 'groq', name: 'Groq Orpheus Saudi', model: 'canopylabs/orpheus-arabic-saudi', is_default: true, is_active: true, status: 'not_configured', rate_limit_per_min: 60, pricing: { per_million_chars_usd: 40, max_chars_per_request: 200 } },
      { category: 'telephony', provider: 'asterisk', name: 'Asterisk ARI', model: 'ari-external-media', is_default: true, is_active: true, status: 'not_configured', rate_limit_per_min: 0, pricing: { per_minute_usd: 0.12 } },
      { category: 'storage', provider: 's3', name: 'S3 Compatible', model: 'standard', is_default: true, is_active: true, status: 'not_configured', rate_limit_per_min: 0, pricing: { per_gb_month_usd: 0.023 } },
    ]);
    console.log('  ✓ ai_providers: 5 فئات');
  }

  /* SIP */
  const { data: existingSip } = await supabase.from('sip_providers').select('id').limit(1);
  if (!existingSip || !existingSip.length) {
    await supabase.from('sip_providers').insert([
      { name: 'Saudi SBC Primary', type: 'sip_trunk', host: 'sbc.provider.sa', port: 5061, transport: 'tls', status: 'registered', channels_max: 60, channels_active: 0, last_check_at: daysAgo(0) },
      { name: 'Saudi SBC Backup', type: 'sip_trunk', host: 'sbc2.provider.sa', port: 5061, transport: 'tls', status: 'registered', channels_max: 30, channels_active: 0, last_check_at: daysAgo(0) },
    ]);
    console.log('  ✓ sip_providers: 2');
  }

  /* تذاكر الدعم */
  const { data: existingTickets } = await supabase.from('support_tickets').select('id').limit(1);
  if (!existingTickets || !existingTickets.length) {
    await supabase.from('support_tickets').insert([
      { organization_id: orgIds['elite-clinic'], number: 'TKT-101', type: 'technical', priority: 'high', status: 'in_progress', subject: 'تقطيع في الصوت أثناء المقاطعة', description: 'أحد العملاء ورد أن الوكيل يتوقف جزئياً عند مقاطعته', assigned_staff_id: null, created_at: daysAgo(2) },
      { organization_id: orgIds['sharq-offers'], number: 'TKT-102', type: 'billing', priority: 'normal', status: 'waiting', subject: 'استفسار عن تحويل الباقة', description: 'يرغبون بترقية Starter إلى Business', created_at: daysAgo(4) },
      { organization_id: orgIds['elite-clinic'], number: 'TKT-103', type: 'onboarding', priority: 'normal', status: 'resolved', subject: 'ربط خط SIP', description: 'تم ربط الخط الرئيسي بنجاح', resolved_at: daysAgo(9), created_at: daysAgo(11) },
      { organization_id: orgIds['al-siddah-rest'], number: 'TKT-104', type: 'general', priority: 'low', status: 'open', subject: 'طلب تدريب على لوحة التحكم', created_at: daysAgo(1) },
    ]);
    console.log('  ✓ support_tickets: 4 تذاكر');
  }

  /* إشعارات */
  const { data: existingNotifs } = await supabase.from('notifications').select('id').limit(1);
  if (!existingNotifs || !existingNotifs.length) {
    await supabase.from('notifications').insert([
      { title: 'اشتراك متأخر: متجر عروض الشرق', body: 'الاشتراك تجاوز تاريخ الاستحقاق بأربعة أيام — يحتاج متابعة من المالية', kind: 'warning', audience_role: 'finance_manager', is_read: false, created_by: 'system' },
      { title: 'فحص مزود Groq', body: 'GROQ_API_KEY غير مضبوط في الخادم — المحرك يعمل بوضع المحاكاة الذكية', kind: 'info', audience_role: null, is_read: false, created_by: 'system' },
      { title: 'تذكرة عالية الأولوية مفتوحة', body: 'TKT-101: تقطيع في الصوت أثناء المقاطعة — بحاجة مسند فني', kind: 'warning', audience_role: 'technical_operator', is_read: false, created_by: 'system' },
      { title: 'اكتمل ربط خط SIP لعيادة النخبة', body: 'تم بنجاح — TKT-103 محلولة', kind: 'info', is_read: true, created_by: 'tech@sawti.sa' },
    ]);
    console.log('  ✓ notifications: 4');
  }

  /* إعدادات المنصة */
  const { data: existingSettings } = await supabase.from('platform_settings').select('id').limit(1);
  if (!existingSettings || !existingSettings.length) {
    await supabase.from('platform_settings').insert([
      { key: 'platform_name', value: 'Sawti — صوتي', category: 'branding' },
      { key: 'default_language', value: 'ar', category: 'locale' },
      { key: 'timezone', value: 'Asia/Riyadh', category: 'locale' },
      { key: 'currency', value: 'SAR', category: 'billing' },
      { key: 'call_recording_enabled', value: true, category: 'voice' },
      { key: 'recording_retention_days', value: 180, category: 'retention' },
      { key: 'transcripts_retention_days', value: 365, category: 'retention' },
      { key: 'audit_retention_days', value: 1095, category: 'retention' },
      { key: 'alerts_email', value: 'ops@sawti.sa', category: 'alerts' },
      { key: 'alert_failed_calls_threshold', value: 10, category: 'alerts' },
      { key: 'trial_days', value: 14, category: 'billing' },
      { key: 'enforce_mfa_for_admins', value: true, category: 'security' },
      { key: 'session_timeout_minutes', value: 60, category: 'security' },
      { key: 'maintenance_mode', value: false, category: 'maintenance' },
    ]);
    console.log('  ✓ platform_settings: 14');
  }

  /* سجل تدقيق */
  const { data: existingAudit } = await supabase.from('platform_audit_logs').select('id').limit(1);
  if (!existingAudit || !existingAudit.length) {
    await supabase.from('platform_audit_logs').insert([
      { staff_email: 'admin@sawti.sa', role: 'super_admin', action: 'organization.impersonated', entity_type: 'organization', entity_id: String(orgIds['elite-clinic']), details: { granted_role: 'admin', expires_at: daysAgo(0), note: 'دخول مؤقت لفحص مشكلة صوتية' }, created_at: daysAgo(2) },
      { staff_email: 'finance@sawti.sa', role: 'finance_manager', action: 'invoice.marked_paid', entity_type: 'invoice', entity_id: 'INV-202608', details: { gateway_ref: 'ch_3P1Kx9LmQ2Tr0VbN8yW', amount: 499 }, created_at: daysAgo(62) },
      { staff_email: 'tech@sawti.sa', role: 'technical_operator', action: 'ai_provider.tested', entity_type: 'ai_provider', details: { status: 'not_configured', note: 'GROQ_API_KEY غير مضبوط' }, created_at: daysAgo(1) },
      { staff_email: 'admin@sawti.sa', role: 'super_admin', action: 'staff.created', entity_type: 'platform_staff', details: { email: 'support@sawti.sa', role: 'support_agent' }, created_at: daysAgo(30) },
      { staff_email: 'support@sawti.sa', role: 'support_agent', action: 'ticket.updated', entity_type: 'support_ticket', details: { status: 'in_progress', number: 'TKT-101' }, created_at: daysAgo(1) },
    ]);
    console.log('  ✓ platform_audit_logs: 5');
  }

  console.log('\\n✅ اكتمل seed لوحة الإدارة');
}

main().catch((e) => { console.error('❌', e.message); process.exit(1); });
