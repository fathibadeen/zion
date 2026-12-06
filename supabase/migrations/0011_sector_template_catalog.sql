-- ============================================================================
-- 0011 — كتالوج قوالب القطاعات: الأعمدة التي يقرأها api/sector-templates.js
--
-- الجدول أُنشئ بـ config/description فقط، بينما الكود والواجهة يقرأون
-- name_ar/sector/tagline/agent_config/knowledge_seed/extensions/kpis/…
-- النتيجة كانت: تطبيق أي قالب يُنشئ وكيلًا بحقول فارغة.
--
-- كذلك فهرسان فريدان لـ code يجعلان البذر upsert آمنًا بدل حذف كل الصفوف.
-- ============================================================================

alter table public.sector_templates
  add column if not exists sector text,
  add column if not exists sector_en text,
  add column if not exists name_ar text,
  add column if not exists tagline text,
  add column if not exists vision2030_alignment text,
  add column if not exists use_cases jsonb not null default '[]'::jsonb,
  add column if not exists sample_prompts jsonb not null default '[]'::jsonb,
  add column if not exists agent_config jsonb not null default '{}'::jsonb,
  add column if not exists knowledge_seed jsonb not null default '{}'::jsonb,
  add column if not exists extensions jsonb not null default '[]'::jsonb,
  add column if not exists kpis jsonb not null default '[]'::jsonb,
  add column if not exists gradient_from text,
  add column if not exists gradient_to text;

create unique index if not exists sector_templates_code_uidx on public.sector_templates (code);
create unique index if not exists plans_code_uidx on public.plans (code);
