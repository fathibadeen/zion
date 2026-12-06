-- ============================================================================
-- 0010 — المرحلة 2+3: أعمدة P1، جدول ويبهوكس التكاملات، وتوحيد سجلات التكامل
--
-- كل الإضافات تراكمية (nullable أو بقيمة افتراضية). المصدر: تدقيق التباين.
-- ============================================================================

-- ── P1: خطوط ومزودو SIP ────────────────────────────────────────────────────
alter table public.sip_trunks
  add column if not exists max_concurrent integer not null default 10;

alter table public.sip_providers
  add column if not exists host text,
  add column if not exists port integer not null default 5060,
  add column if not exists transport text not null default 'tls',
  add column if not exists channels_max integer not null default 30,
  add column if not exists channels_active integer not null default 0;

-- ── P1: تذاكر الدعم ────────────────────────────────────────────────────────
alter table public.support_tickets
  add column if not exists number text,
  add column if not exists type text default 'general',
  add column if not exists description text,
  add column if not exists assigned_staff_id uuid references public.platform_staff(id) on delete set null,
  add column if not exists resolved_at timestamptz,
  add column if not exists response text;

create index if not exists support_tickets_number_idx on public.support_tickets (number);
create index if not exists support_tickets_staff_idx on public.support_tickets (assigned_staff_id);

-- ── P1: إعدادات اللوجستيات ─────────────────────────────────────────────────
alter table public.logistics_settings
  add column if not exists workspace_name text,
  add column if not exists mapping jsonb,
  add column if not exists required_fields jsonb,
  add column if not exists resource_path text,
  add column if not exists setup_step integer default 1,
  add column if not exists setup_completed boolean not null default false;

-- ── P1: بوابة المطوّر ──────────────────────────────────────────────────────
alter table public.developer_webhooks
  add column if not exists events jsonb not null default '[]'::jsonb;

alter table public.developer_api_logs
  add column if not exists method text,
  add column if not exists environment text default 'production';

-- ── P1: أسعار المزودين والتكاليف ───────────────────────────────────────────
alter table public.provider_prices
  add column if not exists updated_at timestamptz not null default now();

-- ── P1: محادثات واتساب / تنفيذ العمليات ────────────────────────────────────
alter table public.whatsapp_conversations
  add column if not exists notes text;

alter table public.operation_executions
  add column if not exists dedup_of uuid;

-- ── P1: سجلات التكامل — العمودان اللذان يقرأهما/يكتبهما الكود ──────────────
alter table public.integration_logs
  add column if not exists job_id uuid,
  add column if not exists ok boolean not null default true;

create index if not exists integration_logs_ok_idx on public.integration_logs (organization_id, ok);

-- ── P2: سجل الويبهوكس (توقيع الوارد + رمز استجابة التسليم) ────────────────
alter table public.webhook_events
  add column if not exists signature text,
  add column if not exists response_status integer;

-- ── P2: جدول نقاط الويبهوكس التي يستخدمها المحرك فعليًا ───────────────────
create table if not exists public.webhook_endpoints_v2 (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid references public.integration_connections(id) on delete cascade,
  secret text not null,
  previous_secret text,
  secret_version integer not null default 1,
  previous_version integer,
  status text not null default 'active',          -- active | disabled
  events jsonb not null default '[]'::jsonb,
  target_url text,
  last_rotated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- نقطة واحدة لكل اتصال داخل الشركة (الكود يستخدم maybeSingle على هذا الزوج)
create unique index if not exists webhook_endpoints_v2_org_conn_uidx
  on public.webhook_endpoints_v2 (organization_id, connection_id);
create index if not exists webhook_endpoints_v2_conn_idx
  on public.webhook_endpoints_v2 (connection_id);

alter table public.webhook_endpoints_v2 enable row level security;
drop policy if exists org_isolation on public.webhook_endpoints_v2;
create policy org_isolation on public.webhook_endpoints_v2
  for all to authenticated
  using (public.is_org_member(organization_id))
  with check (public.is_org_member(organization_id));

-- ── P2: عدّاد استخدام القوالب (كان نداء RPC لدالة غير موجودة) ─────────────
create or replace function public.increment_template_usage(template_code text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  new_count integer;
begin
  update public.sector_templates
     set usage_count = coalesce(usage_count, 0) + 1
   where code = template_code
  returning usage_count into new_count;

  return coalesce(new_count, 0);
end;
$$;

revoke all on function public.increment_template_usage(text) from public;
grant execute on function public.increment_template_usage(text) to authenticated, service_role;
