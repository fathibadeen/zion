-- ============================================================================
-- 0018 — ربط تشغيل مسارات العمل الحيّ بالمكالمات والواتساب + توحيد رموز القوالب
--
-- 1) workflow_runs: أعمدة ربط التشغيل الحيّ بجلسة المكالمة/محادثة واتساب،
--    وحفظ متغيرات التشغيل وخطوة الاستئناف (بعد إيقاف collect بحالة waiting).
-- 2) workspaces: توحيد template_code مع sector_templates.code — الرموز القديمة
--    الآتية من organizations.business_type (clinic, logistics, ...) تُحوَّل إلى
--    رمز القالب القياسي نفسه (healthcare-clinic, logistics-tracking, ...).
-- إضافي وآمن وقابل للتكرار. يتطلب 0015 و0016.
-- ============================================================================

alter table public.workflow_runs
  add column if not exists call_id uuid references public.calls(id) on delete set null,
  add column if not exists conversation_id uuid references public.whatsapp_conversations(id) on delete set null,
  add column if not exists variables jsonb not null default '{}'::jsonb,
  add column if not exists resume_step text,
  add column if not exists updated_at timestamptz not null default now();

create index if not exists workflow_runs_call_idx
  on public.workflow_runs (call_id, status);
create index if not exists workflow_runs_conversation_idx
  on public.workflow_runs (conversation_id, status);

-- توحيد رمز القالب في مساحات العمل: من رمز business_type القديم إلى رمز القالب القياسي
with alias(old_code, new_code) as (
  values
    ('clinic', 'healthcare-clinic'),
    ('clinics', 'healthcare-clinic'),
    ('healthcare', 'healthcare-clinic'),
    ('health', 'healthcare-clinic'),
    ('logistics', 'logistics-tracking'),
    ('shipping', 'logistics-tracking'),
    ('tracking', 'logistics-tracking'),
    ('ecommerce', 'ecommerce-orders'),
    ('e-commerce', 'ecommerce-orders'),
    ('ecom', 'ecommerce-orders'),
    ('orders', 'ecommerce-orders'),
    ('realestate', 'realestate-viewings'),
    ('real-estate', 'realestate-viewings'),
    ('real_estate', 'realestate-viewings'),
    ('restaurants', 'restaurants-reservations'),
    ('restaurant', 'restaurants-reservations'),
    ('reservations', 'restaurants-reservations'),
    ('maintenance', 'maintenance-dispatch'),
    ('dispatch', 'maintenance-dispatch'),
    ('education', 'education-enrollment'),
    ('enrollment', 'education-enrollment'),
    ('tourism', 'tourism-desk'),
    ('travel', 'tourism-desk'),
    ('retail', 'retail-pos'),
    ('pos', 'retail-pos')
)
update public.workspaces w
set template_code = a.new_code,
    settings = case
      when w.settings ? 'template_code' then jsonb_set(w.settings, '{template_code}', to_jsonb(a.new_code::text))
      else w.settings
    end,
    updated_at = now()
from alias a
where lower(trim(coalesce(w.template_code, ''))) = a.old_code;

-- نفس التوحيد داخل settings.template_code إن بقي القديم
with alias(old_code, new_code) as (
  values
    ('clinic', 'healthcare-clinic'),
    ('clinics', 'healthcare-clinic'),
    ('healthcare', 'healthcare-clinic'),
    ('health', 'healthcare-clinic'),
    ('logistics', 'logistics-tracking'),
    ('shipping', 'logistics-tracking'),
    ('tracking', 'logistics-tracking'),
    ('ecommerce', 'ecommerce-orders'),
    ('e-commerce', 'ecommerce-orders'),
    ('ecom', 'ecommerce-orders'),
    ('orders', 'ecommerce-orders'),
    ('realestate', 'realestate-viewings'),
    ('real-estate', 'realestate-viewings'),
    ('real_estate', 'realestate-viewings'),
    ('restaurants', 'restaurants-reservations'),
    ('restaurant', 'restaurants-reservations'),
    ('reservations', 'restaurants-reservations'),
    ('maintenance', 'maintenance-dispatch'),
    ('dispatch', 'maintenance-dispatch'),
    ('education', 'education-enrollment'),
    ('enrollment', 'education-enrollment'),
    ('tourism', 'tourism-desk'),
    ('travel', 'tourism-desk'),
    ('retail', 'retail-pos'),
    ('pos', 'retail-pos')
)
update public.workspaces w
set settings = jsonb_set(w.settings, '{template_code}', to_jsonb(a.new_code::text)),
    updated_at = now()
from alias a
where lower(trim(coalesce(w.settings->>'template_code', ''))) = a.old_code
  and coalesce(w.template_code, '') <> a.new_code;
