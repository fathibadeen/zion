-- ============================================================================
-- 0017 — P1-3: إصدارات القوالب (template_versions)
--
-- كل إصدار = لقطة كاملة من محتوى القالب (agent_config/knowledge_seed/...).
-- التطبيق ينسخ المحتوى إلى صفوف الشركة، فتعديل القالب لاحقاً لا يغيّر ما طُبّق.
-- يُنشئ إصداراً أولياً (v1) لكل قالب قائم حتى تعمل واجهة الإصدارات فوراً.
-- الكتابة عبر مفتاح الخدمة فقط؛ القراءة معتمدة لكل مستخدم مسجّل.
-- ============================================================================

create table if not exists public.template_versions (
  id uuid primary key default gen_random_uuid(),
  template_id uuid not null references public.sector_templates(id) on delete cascade,
  template_code text not null,
  version integer not null,
  snapshot jsonb not null default '{}'::jsonb,
  changelog text,
  is_current boolean not null default false,
  published_by text,
  published_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (template_code, version)
);

create index if not exists template_versions_code_idx
  on public.template_versions (template_code, version desc);

-- إصدار أولي للقوالب القائمة
insert into public.template_versions (template_id, template_code, version, snapshot, changelog, is_current, published_by)
select
  t.id,
  t.code,
  1,
  jsonb_build_object(
    'code', t.code,
    'sector', t.sector,
    'sector_en', t.sector_en,
    'name_ar', t.name_ar,
    'tagline', t.tagline,
    'vision2030_alignment', t.vision2030_alignment,
    'use_cases', t.use_cases,
    'sample_prompts', t.sample_prompts,
    'agent_config', t.agent_config,
    'knowledge_seed', t.knowledge_seed,
    'extensions', t.extensions,
    'kpis', t.kpis,
    'gradient_from', t.gradient_from,
    'gradient_to', t.gradient_to
  ),
  'الإصدار الأول — لقطة من القالب الحالي',
  true,
  'system'
from public.sector_templates t
where not exists (
  select 1 from public.template_versions v where v.template_code = t.code
);

alter table public.template_versions enable row level security;
drop policy if exists reference_read on public.template_versions;
create policy reference_read on public.template_versions
  for select to authenticated using (true);
