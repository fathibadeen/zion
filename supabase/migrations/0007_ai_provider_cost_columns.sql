-- ============================================================================
-- 0007 — إصلاح تباين مخطط مزودي AI (خطأ: Could not find the 'pricing' column)
--
-- الواجهة الإدارية (api/admin/ai-providers.js) وصفحة التكاليف (Costs.tsx)
-- تستخدم أعمدة لم تُنشأ في 0001: pricing, rate_limit_per_min, last_check_at,
-- last_check_latency_ms, success_rate. لذلك يفشل «إضافة مزود» من أول عمود مفقود.
--
-- كذلك last_check_detail أُنشئ jsonb بينما الكود يكتب فيه نصاً بشرياً
-- (مثل «الاتصال بـ Groq ناجح») — تحويله إلى text يطابق الكود والقراءة.
--
-- provider_settings.model مطلوب لمسار PUT/GET في api/provider-settings.js
-- ولم يكن موجوداً في 0001.
-- ============================================================================

alter table public.ai_providers
  add column if not exists rate_limit_per_min integer not null default 60,
  add column if not exists pricing jsonb not null default '{}'::jsonb,
  add column if not exists last_check_at timestamptz,
  add column if not exists last_check_latency_ms integer,
  add column if not exists success_rate numeric(5, 2);

alter table public.ai_providers
  alter column last_check_detail type text
  using (case when last_check_detail is null then null else last_check_detail::text end);

alter table public.ai_providers
  alter column last_check_detail drop default;

alter table public.provider_settings
  add column if not exists model text;
