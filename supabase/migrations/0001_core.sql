-- ═══════════════════════════════════════════════════════════════════════════
-- ZION — 0001: نواة المنصة (شركات، أعضاء، فواتير، تدقيق، منصة، مطوّرون)
-- كل الجداول idempotent (IF NOT EXISTS) لتُطبّق بأمان أكثر من مرة.
-- ═══════════════════════════════════════════════════════════════════════════

-- ── الشركات والأعضاء ────────────────────────────────────────────────────────
create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text unique,
  business_type text,                         -- clinic | logistics | …
  plan text default 'trial',
  status text default 'active',
  owner_email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.organization_members (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid,
  auth_user_id uuid,
  email text,
  invited_email text,
  full_name text,
  avatar_url text,
  role text not null default 'member',         -- owner | admin | member | viewer
  status text not null default 'active',       -- active | invited | removed
  invited boolean not null default false,
  permissions jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists organization_members_org_idx on public.organization_members (organization_id);
create index if not exists organization_members_auth_idx on public.organization_members (auth_user_id);
create index if not exists organization_members_email_idx on public.organization_members (lower(invited_email));

create table if not exists public.users (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid unique,
  email text,
  full_name text,
  avatar_url text,
  role text default 'user',
  last_login_at timestamptz,
  created_at timestamptz not null default now()
);

-- ── الخطط والاشتراكات والدفع ────────────────────────────────────────────────
create table if not exists public.plans (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  price_monthly numeric(12,2) default 0,
  price_yearly numeric(12,2) default 0,
  currency text not null default 'SAR',
  included_minutes integer default 0,
  max_agents integer default 1,
  max_users integer default 1,
  max_integrations integer default 0,
  knowledge_limit_mb integer default 10,
  features jsonb not null default '{}'::jsonb,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  notes text,
  trial_ends_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.invoices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  number text,
  sequence integer,
  status text not null default 'draft',
  issued_at timestamptz,
  due_at timestamptz,
  paid_at timestamptz,
  currency text not null default 'SAR',
  amount numeric(12,2) not null default 0,
  vat_amount numeric(12,2) not null default 0,
  net_amount numeric(12,2) not null default 0,
  vat_rate numeric(5,2) default 15,
  plan_name text,
  period_start timestamptz,
  period_end timestamptz,
  subscription_id text,
  customer_name text,
  buyer_vat text,
  invoice_hash text,
  prev_invoice_hash text,
  chain_baseline text,
  qr_tlv text,
  zatca_uuid text,
  gateway_ref text,
  generated_by text,
  source text,
  reason text,
  error_message text,
  notes text,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists invoices_org_idx on public.invoices (organization_id, created_at desc);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  invoice_id uuid references public.invoices(id) on delete set null,
  amount numeric(12,2) not null default 0,
  vat_amount numeric(12,2) not null default 0,
  currency text not null default 'SAR',
  gateway text,
  gateway_ref text,
  status text not null default 'pending',
  checkout_url text,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists payments_org_idx on public.payments (organization_id, created_at desc);

create table if not exists public.usage_records (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  agent_id uuid,
  call_id uuid,
  usage_type text,
  quantity numeric(12,2) not null default 0,
  unit text,
  estimated_cost numeric(12,4) not null default 0,
  provider text,
  period_start timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists usage_records_org_idx on public.usage_records (organization_id, created_at desc);

-- ── التدقيق والإشعارات ──────────────────────────────────────────────────────
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  actor_email text,
  user_email text,
  user_id uuid,
  action text not null,
  entity_type text,
  entity_id text,
  details jsonb not null default '{}'::jsonb,
  ip_address text,
  created_at timestamptz not null default now()
);
create index if not exists audit_logs_org_idx on public.audit_logs (organization_id, created_at desc);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  audience_role text,
  kind text,
  title text,
  body text,
  is_read boolean not null default false,
  created_by text,
  created_at timestamptz not null default now()
);
create index if not exists notifications_org_idx on public.notifications (organization_id, is_read, created_at desc);

create table if not exists public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  subject text,
  body text,
  priority text default 'normal',
  status text default 'open',
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.system_health_checks (
  id uuid primary key default gen_random_uuid(),
  service text,
  status text,
  detail jsonb not null default '{}'::jsonb,
  checked_at timestamptz not null default now()
);

-- ── المزوّدون والأسعار والرموز ──────────────────────────────────────────────
create table if not exists public.ai_providers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  name text,
  category text,                               -- llm | stt | tts | whatsapp | …
  provider text,
  model text,
  api_key_encrypted text,
  status text default 'active',
  is_active boolean not null default true,
  is_default boolean not null default false,
  is_fallback boolean not null default false,
  last_check_detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.provider_settings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  provider text,
  config jsonb not null default '{}'::jsonb,
  status text default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.provider_prices (
  id uuid primary key default gen_random_uuid(),
  provider text,
  category text,
  unit text,
  price numeric(12,6) not null default 0,
  currency text not null default 'SAR',
  created_at timestamptz not null default now()
);

create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  name text,
  key_hash text not null,
  scopes text[] not null default '{}',
  status text not null default 'active',
  rate_limit_per_min integer default 60,
  last_used_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists api_keys_hash_uidx on public.api_keys (key_hash);

create table if not exists public.oauth_states (
  id uuid primary key default gen_random_uuid(),
  state text unique not null,
  organization_id uuid references public.organizations(id) on delete cascade,
  provider text,
  connection_id uuid,
  user_id uuid,
  user_email text,
  redirect_after text,
  expires_at timestamptz,
  used boolean not null default false,
  used_at timestamptz,
  status text default 'pending',
  created_at timestamptz not null default now()
);

-- ── المنصة (وصول داخلي فقط) ────────────────────────────────────────────────
create table if not exists public.platform_settings (
  id uuid primary key default gen_random_uuid(),
  key text unique not null,
  value jsonb not null default '{}'::jsonb,
  category text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.platform_staff (
  id uuid primary key default gen_random_uuid(),
  staff_email text,
  full_name text,
  role text default 'staff',
  status text default 'active',
  auth_user_id uuid,
  created_at timestamptz not null default now()
);

create table if not exists public.platform_audit_logs (
  id uuid primary key default gen_random_uuid(),
  staff_id uuid,
  staff_email text,
  role text,
  action text,
  entity_type text,
  entity_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- ── قوالب القطاعات ─────────────────────────────────────────────────────────
create table if not exists public.sector_templates (
  id uuid primary key default gen_random_uuid(),
  code text unique,
  name text,
  business_type text,
  description text,
  config jsonb not null default '{}'::jsonb,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- ── وصول المطوّرين ─────────────────────────────────────────────────────────
create table if not exists public.developer_access (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  auth_user_id uuid,
  user_id uuid,
  email text,
  invited_email text,
  environment text default 'production',
  can_manage_keys boolean not null default false,
  can_manage_webhooks boolean not null default false,
  can_use_explorer boolean not null default false,
  can_view_docs boolean not null default true,
  granted_by text,
  created_at timestamptz not null default now()
);

create table if not exists public.developer_api_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  api_key_id uuid,
  request_id text,
  endpoint text,
  status_code integer,
  duration_ms integer,
  error text,
  created_at timestamptz not null default now()
);
create index if not exists developer_api_logs_org_idx on public.developer_api_logs (organization_id, created_at desc);

create table if not exists public.developer_webhooks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  url text not null,
  secret_encrypted text,
  status text default 'active',
  delivery_count integer not null default 0,
  failure_count integer not null default 0,
  last_delivery_at timestamptz,
  last_delivery_status text,
  created_at timestamptz not null default now()
);

create table if not exists public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  source text,
  event_type text,
  payload jsonb not null default '{}'::jsonb,
  status text default 'pending',
  attempts integer not null default 0,
  created_at timestamptz not null default now()
);
