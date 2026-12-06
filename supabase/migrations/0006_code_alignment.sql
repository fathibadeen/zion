-- ═══════════════════════════════════════════════════════════════════════════
-- ZION — 0006: مواءمة المخطط مع الكود
-- أُضيفت هنا الأعمدة/الجداول التي تستخدمها واجهات API فعلياً ولم تكن في 0001–0004.
-- كلها IF NOT EXISTS (آمنة للتطبيق المتكرر).
-- ═══════════════════════════════════════════════════════════════════════════

-- ── الاشتراكات (api/admin/organizations.js و api/admin/invoices.js) ────────
create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  plan_id text,                                  -- يقبل كود الخطة أو معرّفها
  plan_name text,
  billing_cycle text default 'monthly',          -- monthly | yearly
  status text not null default 'active',
  seats integer default 1,
  amount numeric(12,2),
  currency text not null default 'SAR',
  current_period_start timestamptz,
  current_period_end timestamptz,
  trial_ends_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists subscriptions_org_idx on public.subscriptions (organization_id);
alter table public.subscriptions enable row level security;
drop policy if exists org_isolation on public.subscriptions;
create policy org_isolation on public.subscriptions
  for all to authenticated
  using (public.is_org_member(organization_id))
  with check (public.is_org_member(organization_id));

-- ── واتساب: أعمدة التحليلات والقنوات ──────────────────────────────────────
alter table public.whatsapp_channels
  add column if not exists whatsapp_number text,
  add column if not exists business_name text,
  add column if not exists connection_status text,
  add column if not exists webhook_status text,
  add column if not exists last_error text,
  add column if not exists last_sync_at timestamptz,
  add column if not exists assigned_agent_id uuid,
  add column if not exists settings jsonb not null default '{}'::jsonb;

alter table public.whatsapp_conversations
  add column if not exists assigned_agent_id uuid,
  add column if not exists assigned_staff text;

alter table public.whatsapp_webhook_events
  add column if not exists channel_id uuid,
  add column if not exists status text,
  add column if not exists signature_valid boolean,
  add column if not exists error_message text,
  add column if not exists snippet text,
  add column if not exists event_id text,
  add column if not exists retry_count integer not null default 0;

-- ── أسعار المزوّدين (api/admin/prices.js) ─────────────────────────────────
alter table public.provider_prices
  add column if not exists usage_type text,
  add column if not exists price_per_unit numeric(12,6),
  add column if not exists multiplier numeric(8,4) default 1,
  add column if not exists customer_fee_per_unit numeric(12,6),
  add column if not exists updated_by text,
  add column if not exists is_active boolean not null default true;

alter table public.provider_settings
  add column if not exists category text,
  add column if not exists is_active boolean not null default true;

-- ── التسجيلات والاستخدام ──────────────────────────────────────────────────
alter table public.recordings
  add column if not exists storage_path text,
  add column if not exists bucket text,
  add column if not exists file_size_bytes bigint;

alter table public.usage_records
  add column if not exists cost_sar numeric(12,4),
  add column if not exists source text;

-- ── أحداث الويبهوكس (api/integrations/webhooks.js) ─────────────────────────
alter table public.webhook_events
  add column if not exists connection_id uuid,
  add column if not exists endpoint_id text,
  add column if not exists direction text,
  add column if not exists event_id text,
  add column if not exists error_message text,
  add column if not exists processed boolean not null default false,
  add column if not exists processed_at timestamptz;

-- ── أعمدة متفرقة يستخدمها الكود ───────────────────────────────────────────
alter table public.transfer_destinations add column if not exists is_authorized boolean not null default true;
alter table public.sip_providers add column if not exists type text;
alter table public.sector_templates
  add column if not exists sort_order integer not null default 0,
  add column if not exists usage_count integer not null default 0;
alter table public.integration_mappings add column if not exists status text default 'active';
alter table public.invoices add column if not exists confirmed_by text;
alter table public.extension_operations add column if not exists reason text;
alter table public.calls add column if not exists source text;
alter table public.users add column if not exists locale text default 'ar';
alter table public.api_keys add column if not exists request_count integer not null default 0;
alter table public.platform_staff
  add column if not exists email text,
  add column if not exists last_login_at timestamptz,
  add column if not exists mfa_enabled boolean not null default false,
  add column if not exists mfa_required boolean not null default false;
create unique index if not exists platform_staff_email_uidx on public.platform_staff (lower(email));

-- الاستعلامات الإدارية تستخدم email مباشرةً (api/admin/billing.js)
update public.platform_staff set email = staff_email where email is null and staff_email is not null;
alter table public.organization_members add column if not exists name text;
alter table public.audit_logs add column if not exists changed jsonb not null default '{}'::jsonb;
alter table public.subscriptions
  add column if not exists started_at timestamptz,
  add column if not exists usage_limit_overrides jsonb not null default '{}'::jsonb;
alter table public.whatsapp_webhook_events add column if not exists error text;
alter table public.extension_logs
  add column if not exists external_id text,
  add column if not exists entity_type text;
alter table public.logistics_records
  add column if not exists connection_id uuid,
  add column if not exists detected_at timestamptz;
