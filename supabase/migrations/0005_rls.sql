-- ═══════════════════════════════════════════════════════════════════════════
-- ZION — 0005: عزل المستأجرين (RLS) — كل صف يُقرأ/يُكتب بعضوية الشركة فقط
-- الخادم يستخدم service role (يتجاوز RLS)، لكن الحماية تبقى قائمة لو
-- استُخدم مفتاح anon من المتصفح أو تسرّب توكن مستخدم.
-- ═══════════════════════════════════════════════════════════════════════════

create or replace function public.is_org_member(org uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.organization_members m
    where m.organization_id = org
      and coalesce(m.status, 'active') <> 'removed'
      and (
        (m.auth_user_id is not null and m.auth_user_id = auth.uid())
        or (m.invited_email is not null and lower(m.invited_email) = lower(coalesce(auth.jwt() ->> 'email', '')))
        or (m.email is not null and lower(m.email) = lower(coalesce(auth.jwt() ->> 'email', '')))
      )
  );
$$;

-- ── الجداول المرتبطة بشركة: سياسة موحّدة ───────────────────────────────────
do $$
declare
  t text;
  org_tables text[] := array[
    'agents', 'agent_voices', 'agent_versions',
    'knowledge_documents', 'knowledge_chunks',
    'phone_numbers', 'phone_tests', 'sip_providers', 'sip_trunks', 'transfer_destinations',
    'calls', 'call_events', 'transcripts', 'recordings',
    'whatsapp_channels', 'whatsapp_conversations', 'whatsapp_messages', 'whatsapp_webhook_events',
    'clinics', 'clinic_branches', 'clinic_doctors', 'clinic_services', 'clinic_insurers',
    'clinic_patients', 'clinic_appointments', 'appointment_events',
    'extension_settings', 'extension_operations', 'extension_logs',
    'operation_plans', 'operation_approvals', 'operation_executions',
    'logistics_settings', 'logistics_records',
    'integration_connections', 'integration_logs', 'integration_mappings', 'integration_sync_jobs',
    'invoices', 'payments', 'usage_records',
    'audit_logs', 'notifications', 'support_tickets',
    'ai_providers', 'provider_settings', 'api_keys', 'oauth_states',
    'developer_access', 'developer_api_logs', 'developer_webhooks', 'webhook_events',
    'organization_members'
  ];
begin
  foreach t in array org_tables loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists org_isolation on public.%I', t);
    execute format(
      'create policy org_isolation on public.%I for all to authenticated '
      'using (public.is_org_member(organization_id)) '
      'with check (public.is_org_member(organization_id))', t);
  end loop;
end $$;

-- ── الشركات نفسها: العضو يرى شركته فقط ─────────────────────────────────────
alter table public.organizations enable row level security;
drop policy if exists org_self_access on public.organizations;
create policy org_self_access on public.organizations
  for all to authenticated
  using (public.is_org_member(id))
  with check (public.is_org_member(id));

-- ── المستخدمون: كل مستخدم يرى سجله ────────────────────────────────────────
alter table public.users enable row level security;
drop policy if exists users_self on public.users;
create policy users_self on public.users
  for all to authenticated
  using (auth_user_id = auth.uid())
  with check (auth_user_id = auth.uid());

-- ── مراجع عامة للقراءة فقط ─────────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['plans', 'voices', 'sector_templates'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists reference_read on public.%I', t);
    execute format('create policy reference_read on public.%I for select to authenticated using (true)', t);
  end loop;
end $$;

-- ── جداول المنصة: بلا سياسات = لا وصول إلا بمفتاح الخدمة ───────────────────
alter table public.platform_settings enable row level security;
alter table public.platform_staff enable row level security;
alter table public.platform_audit_logs enable row level security;
alter table public.system_health_checks enable row level security;
