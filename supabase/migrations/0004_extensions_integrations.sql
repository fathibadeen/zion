-- ═══════════════════════════════════════════════════════════════════════════
-- ZION — 0004: الامتدادات والعمليات واللوجستيات والتكاملات
-- ═══════════════════════════════════════════════════════════════════════════

-- ── إعدادات الامتدادات ─────────────────────────────────────────────────────
create table if not exists public.extension_settings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  agent_id uuid references public.agents(id) on delete cascade,
  extension_code text not null,                  -- clinic | booking | logistics | payments | …
  status text not null default 'disabled',
  permissions jsonb not null default '{}'::jsonb,
  config jsonb not null default '{}'::jsonb,
  fields jsonb not null default '{}'::jsonb,
  allowed_channels jsonb not null default '[]'::jsonb,
  external_status text default 'not_applicable',
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists extension_settings_org_idx on public.extension_settings (organization_id, extension_code);

-- ── العمليات (حجوزات/شكاوى/تحويلات/فواتير/شحنات …) ───────────────────────
create table if not exists public.extension_operations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  agent_id uuid,
  extension_code text not null,
  ref text,
  status text not null default 'pending',
  priority text default 'normal',
  subject text,
  channel text,
  action text,
  customer_name text,
  customer_phone text,
  clinic_id uuid,                                -- ربط تشغيلي لعزل بيانات العيادة
  conversation_id uuid,
  detail jsonb not null default '{}'::jsonb,
  notes text,
  cancellation_reason text,
  scheduled_at timestamptz,
  assigned_to text,
  result text,
  confirmed_by_patient boolean default false,
  invoice_id uuid,
  reference text,
  vat_rate numeric(5,2),
  zatca_uuid text,
  invoice_hash text,
  original_invoice text,
  requested_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists extension_operations_org_idx on public.extension_operations (organization_id, created_at desc);
create index if not exists extension_operations_code_idx on public.extension_operations (organization_id, extension_code, status);
create index if not exists extension_operations_ref_idx on public.extension_operations (ref);
create index if not exists extension_operations_clinic_idx on public.extension_operations (clinic_id);

-- ── سجلات التنفيذ (تدقيق كل أداة/تذكير) ───────────────────────────────────
create table if not exists public.extension_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  agent_id uuid,
  extension_code text not null,
  channel text,
  action text not null,
  result text,                                   -- success | failed | rejected | queued | awaiting_channel …
  detail jsonb not null default '{}'::jsonb,
  items jsonb,
  skipped jsonb,
  external_ref text,
  ref text,
  status text,
  call_id uuid,
  error_message text,
  created_at timestamptz not null default now()
);
create index if not exists extension_logs_org_idx on public.extension_logs (organization_id, created_at desc);
create index if not exists extension_logs_action_idx on public.extension_logs (organization_id, action, created_at desc);
create index if not exists extension_logs_ref_idx on public.extension_logs (external_ref);

-- ── محرك العمليات (خطط، موافقات، تنفيذ) ───────────────────────────────────
create table if not exists public.operation_plans (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  extension_code text,
  instruction text,
  summary text,
  plan jsonb not null default '{}'::jsonb,
  steps jsonb not null default '[]'::jsonb,
  status text not null default 'planned',
  total integer not null default 0,
  created_by text,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists operation_plans_org_idx on public.operation_plans (organization_id, created_at desc);

create table if not exists public.operation_approvals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  plan_id uuid references public.operation_plans(id) on delete cascade,
  step_index integer not null default 0,
  tool_name text,
  input jsonb not null default '{}'::jsonb,
  summary text,
  channel text,
  decision text default 'pending',
  decided_by text,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists operation_approvals_plan_idx on public.operation_approvals (plan_id, step_index);

create table if not exists public.operation_executions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  plan_id uuid references public.operation_plans(id) on delete set null,
  approval_id uuid references public.operation_approvals(id) on delete set null,
  step_index integer not null default 0,
  extension_code text,
  tool_name text,
  idempotency_key text,
  input jsonb not null default '{}'::jsonb,
  output jsonb,
  raw jsonb,
  status text not null default 'pending',
  error text,
  duration_ms integer,
  channel text,
  attempted_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists operation_executions_org_idx on public.operation_executions (organization_id, created_at desc);
create unique index if not exists operation_executions_idem_uidx
  on public.operation_executions (organization_id, idempotency_key) where idempotency_key is not null;

-- ── اللوجستيات ─────────────────────────────────────────────────────────────
create table if not exists public.logistics_settings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid,
  policies jsonb not null default '{}'::jsonb,
  status text default 'active',
  last_read_at timestamptz,
  last_read_status text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.logistics_records (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  extension_code text not null default 'logistics',
  ref text,
  entity_type text,
  external_id text,
  origin text,
  provider text,
  status text,
  data jsonb not null default '{}'::jsonb,
  write_state text default 'synced',
  needs_review boolean not null default false,
  content_hash text,
  conflict jsonb,
  synchronized_at timestamptz,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists logistics_records_org_idx on public.logistics_records (organization_id, created_at desc);
create index if not exists logistics_records_ext_idx on public.logistics_records (organization_id, entity_type, external_id);

-- ── التكاملات الخارجية ─────────────────────────────────────────────────────
create table if not exists public.integration_connections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  provider text not null,
  name text,
  credentials_encrypted text,
  config jsonb not null default '{}'::jsonb,
  permissions jsonb not null default '{}'::jsonb,
  status text not null default 'disconnected',
  external_status text,
  last_sync_at timestamptz,
  last_sync_status text,
  last_error text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists integration_connections_org_idx on public.integration_connections (organization_id);

create table if not exists public.integration_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  connection_id uuid references public.integration_connections(id) on delete cascade,
  level text default 'info',
  event text,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists integration_logs_conn_idx on public.integration_logs (connection_id, created_at desc);

create table if not exists public.integration_mappings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  connection_id uuid references public.integration_connections(id) on delete cascade,
  entity_type text,
  mappings jsonb not null default '{}'::jsonb,
  is_template boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.integration_sync_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid references public.integration_connections(id) on delete cascade,
  entity_type text,
  origin text,
  status text not null default 'running',
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  duration_ms integer,
  page integer default 0,
  pages integer default 0,
  rows_read integer default 0,
  created integer default 0,
  updated integer default 0,
  unchanged integer default 0,
  written_back integer default 0,
  conflicts integer default 0,
  retries integer default 0,
  rate_limited boolean not null default false,
  checkpoint jsonb not null default '{}'::jsonb,
  stats jsonb not null default '{}'::jsonb,
  error text,
  started_by text,
  created_at timestamptz not null default now()
);
create index if not exists integration_sync_jobs_conn_idx on public.integration_sync_jobs (connection_id, started_at desc);
