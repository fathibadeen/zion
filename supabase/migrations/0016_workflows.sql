-- ============================================================================
-- 0016 — P2: محرك سير العمل (workflows + workflow_runs)
--
-- يتطلب 0015_workspaces.sql (workspace_id يشير إلى workspaces).
-- تعريف السير JSONB (خطوات say/collect/condition/action/transfer/end)،
-- وكل تنفيذ اختبار أو حقيقي يُسجَّل في workflow_runs لتدقيق السلوك.
-- إضافي وآمن وقابل للتكرار.
-- ============================================================================

create table if not exists public.workflows (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  workspace_id uuid references public.workspaces(id) on delete set null,
  agent_id uuid references public.agents(id) on delete cascade,
  name text not null,
  description text,
  trigger text not null default 'manual',          -- manual | inbound_call | whatsapp_message | widget | schedule
  status text not null default 'draft',            -- draft | active | archived
  definition jsonb not null default '{"steps":[]}'::jsonb,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists workflows_org_idx on public.workflows (organization_id, created_at desc);
create index if not exists workflows_agent_idx on public.workflows (agent_id, status);
create index if not exists workflows_workspace_idx on public.workflows (workspace_id);

create table if not exists public.workflow_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  workflow_id uuid not null references public.workflows(id) on delete cascade,
  agent_id uuid references public.agents(id) on delete set null,
  status text not null default 'completed',        -- completed | waiting | transferred | failed
  trigger text not null default 'manual',
  is_test boolean not null default false,
  input jsonb not null default '{}'::jsonb,
  output jsonb,
  steps jsonb not null default '[]'::jsonb,
  waiting_for text,
  error text,
  duration_ms integer,
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists workflow_runs_org_idx on public.workflow_runs (organization_id, started_at desc);
create index if not exists workflow_runs_workflow_idx on public.workflow_runs (workflow_id, started_at desc);

-- RLS — نفس عزل الشركة المستخدم في بقية الجداول
alter table public.workflows enable row level security;
drop policy if exists org_isolation on public.workflows;
create policy org_isolation on public.workflows
  for all to authenticated
  using (public.is_org_member(organization_id))
  with check (public.is_org_member(organization_id));

alter table public.workflow_runs enable row level security;
drop policy if exists org_isolation on public.workflow_runs;
create policy org_isolation on public.workflow_runs
  for all to authenticated
  using (public.is_org_member(organization_id))
  with check (public.is_org_member(organization_id));
