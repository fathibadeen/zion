-- ═══════════════════════════════════════════════════════════════════════════
-- ZION — 0002: الوكلاء والأصوات والمعرفة والهاتف وواتساب والمكالمات
-- ═══════════════════════════════════════════════════════════════════════════

-- ── الوكلاء ────────────────────────────────────────────────────────────────
create table if not exists public.agents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  business_type text,
  language text default 'ar-SA',
  dialect text,
  greeting text,
  personality text,
  system_prompt text,
  voice_id text,
  voice_provider text,
  voice_name text,
  provider text,
  model text,
  temperature numeric(3,2),
  max_tokens integer,
  status text not null default 'active',
  lifecycle_status text default 'draft',
  is_active boolean not null default true,
  plan jsonb not null default '{}'::jsonb,
  description text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists agents_org_idx on public.agents (organization_id, created_at desc);

create table if not exists public.voices (
  id uuid primary key default gen_random_uuid(),
  provider text,
  voice_id text,
  name text,
  slug text,
  dialect text,
  gender text,
  preview_url text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.agent_voices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  agent_id uuid references public.agents(id) on delete cascade,
  voice_id text,
  voice_provider text,
  voice_name text,
  name text,
  slug text,
  provider text,
  is_primary boolean not null default false,
  status text default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table if not exists public.agent_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  agent_id uuid references public.agents(id) on delete cascade,
  version_number integer not null default 1,
  snapshot jsonb not null default '{}'::jsonb,
  notes text,
  status text default 'draft',
  is_current boolean not null default false,
  published_at timestamptz,
  published_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ── المعرفة ────────────────────────────────────────────────────────────────
create table if not exists public.knowledge_documents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  agent_id uuid references public.agents(id) on delete cascade,
  title text,
  doc_type text,
  source text,
  status text default 'ready',
  storage_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists knowledge_documents_org_idx on public.knowledge_documents (organization_id, created_at desc);

create table if not exists public.knowledge_chunks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  document_id uuid references public.knowledge_documents(id) on delete cascade,
  agent_id uuid,
  chunk_index integer not null default 0,
  question text,
  answer text,
  content text,
  keywords text[] not null default '{}',
  created_at timestamptz not null default now()
);
create index if not exists knowledge_chunks_doc_idx on public.knowledge_chunks (document_id, chunk_index);

-- ── الهاتف والتحويل ────────────────────────────────────────────────────────
create table if not exists public.phone_numbers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  number text,
  number_type text default 'local',
  provider text,
  status text default 'pending',
  assigned_agent_id uuid references public.agents(id) on delete set null,
  webhook_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists phone_numbers_org_idx on public.phone_numbers (organization_id);

create table if not exists public.phone_tests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  phone_number_id uuid references public.phone_numbers(id) on delete cascade,
  latency_ms integer,
  status text,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.sip_providers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  name text,
  provider text,
  config jsonb not null default '{}'::jsonb,
  status text default 'active',
  created_at timestamptz not null default now()
);

create table if not exists public.sip_trunks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  provider text,
  name text,
  host text,
  port integer,
  username text,
  password_encrypted text,
  transport text default 'tls',
  codec text,
  status text default 'pending',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.transfer_destinations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  agent_id uuid references public.agents(id) on delete cascade,
  name text,
  number text,
  type text default 'human',
  is_active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

-- ── المكالمات ──────────────────────────────────────────────────────────────
create table if not exists public.calls (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  agent_id uuid references public.agents(id) on delete set null,
  call_id text,
  provider_call_id text,
  session_id text,
  channel text default 'phone',
  direction text default 'inbound',
  caller_number text,
  destination_number text,
  status text default 'in_progress',
  outcome text,
  sentiment text,
  started_at timestamptz not null default now(),
  answered_at timestamptz,
  ended_at timestamptz,
  duration_seconds integer default 0,
  hangup_cause text,
  transfer_requested boolean not null default false,
  barge_in_count integer not null default 0,
  turn_count integer not null default 0,
  session_state jsonb not null default '{}'::jsonb,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists calls_org_started_idx on public.calls (organization_id, started_at desc);
create index if not exists calls_call_id_idx on public.calls (call_id);

create table if not exists public.call_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  call_id uuid references public.calls(id) on delete cascade,
  agent_id uuid,
  sequence integer not null default 0,
  event_type text not null,
  speaker text,
  content text,
  payload jsonb not null default '{}'::jsonb,
  confidence numeric(5,4),
  started_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists call_events_call_idx on public.call_events (call_id, sequence);

create table if not exists public.transcripts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  call_id uuid references public.calls(id) on delete cascade,
  speaker text,
  content text,
  confidence numeric(5,4),
  starts_at timestamptz,
  dialect text,
  created_at timestamptz not null default now()
);

create table if not exists public.recordings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  call_id uuid references public.calls(id) on delete cascade,
  url text,
  duration_seconds integer,
  status text default 'ready',
  created_at timestamptz not null default now()
);

-- ── واتساب ─────────────────────────────────────────────────────────────────
create table if not exists public.whatsapp_channels (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  agent_id uuid references public.agents(id) on delete set null,
  name text,
  provider text default 'meta_cloud',
  phone_number_id text,
  waba_id text,
  access_token_encrypted text,
  verify_token text,
  ai_enabled boolean not null default false,
  status text default 'pending',
  config jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists whatsapp_channels_org_idx on public.whatsapp_channels (organization_id);

create table if not exists public.whatsapp_conversations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  channel_id uuid references public.whatsapp_channels(id) on delete set null,
  customer_number text,
  customer_name text,
  status text default 'ai_active',
  last_message text,
  last_interaction_at timestamptz,
  unread_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists whatsapp_conversations_org_idx on public.whatsapp_conversations (organization_id, last_interaction_at desc);

create table if not exists public.whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  conversation_id uuid references public.whatsapp_conversations(id) on delete cascade,
  direction text,
  sender text,
  body text,
  status text,
  provider_message_id text,
  sent_by text,
  timestamp timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists whatsapp_messages_org_idx on public.whatsapp_messages (organization_id, timestamp desc);
create index if not exists whatsapp_messages_conv_idx on public.whatsapp_messages (conversation_id, timestamp);

create table if not exists public.whatsapp_webhook_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  event_type text,
  payload jsonb not null default '{}'::jsonb,
  processed boolean not null default false,
  created_at timestamptz not null default now()
);
