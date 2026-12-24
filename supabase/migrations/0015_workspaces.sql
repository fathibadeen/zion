-- ============================================================================
-- 0015 — P1: مساحات العمل (workspaces) وربط الوكلاء والمعرفة بها
--
-- مساحة العمل = حاوية داخل الشركة لقالب ووكلائه ومعرفته. الشركة قد تملك
-- عدة مساحات (عيادة، لوجستيات، ...) وبياناتها معزولة داخل نفس الشركة.
-- الإضافات تراكمية وآمنة وقابلة للتكرار.
-- ============================================================================

create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  template_code text,
  description text,
  status text not null default 'active',          -- active | archived
  settings jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists workspaces_org_idx
  on public.workspaces (organization_id, created_at);

-- مساحة عمل افتراضية لكل شركة قائمة باسم الشركة حتى لا تبقى بيانات بلا مساحة
insert into public.workspaces (organization_id, name, template_code)
select o.id,
       coalesce(nullif(trim(o.name), ''), 'مساحة العمل'),
       nullif(trim(o.business_type), '')
  from public.organizations o
 where not exists (select 1 from public.workspaces w where w.organization_id = o.id);

-- ربط الوكلاء والمعرفة بمساحة العمل (nullable للتوافق مع البيانات القائمة)
alter table public.agents
  add column if not exists workspace_id uuid references public.workspaces(id) on delete set null;

alter table public.knowledge_documents
  add column if not exists workspace_id uuid references public.workspaces(id) on delete set null;

create index if not exists agents_workspace_idx
  on public.agents (workspace_id);
create index if not exists knowledge_documents_workspace_idx
  on public.knowledge_documents (workspace_id);

-- RLS — نفس عزل الشركة المستخدم في بقية الجداول
alter table public.workspaces enable row level security;
drop policy if exists org_isolation on public.workspaces;
create policy org_isolation on public.workspaces
  for all to authenticated
  using (public.is_org_member(organization_id))
  with check (public.is_org_member(organization_id));
