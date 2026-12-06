-- ═══════════════════════════════════════════════════════════════════════════
-- ZION — 0003: قالب العيادة (العيادة، الفروع، الأطباء، الخدمات، التأمين، المرضى، المواعيد)
-- ═══════════════════════════════════════════════════════════════════════════

create table if not exists public.clinics (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  agent_id uuid references public.agents(id) on delete set null,
  name text not null,
  display_name text,
  facility_type text,
  primary_specialty text,
  description text,
  phone text,
  whatsapp text,
  email text,
  website text,
  city text,
  address text,
  maps_url text,
  language text not null default 'ar-SA',
  timezone text not null default 'Asia/Riyadh',
  license_id text,
  permissions jsonb not null default '{}'::jsonb,
  setup_step integer not null default 1,
  setup_completed boolean not null default false,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists clinics_org_idx on public.clinics (organization_id, created_at);

create table if not exists public.clinic_branches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  name text not null,
  city text,
  address text,
  maps_url text,
  phone text,
  working_hours jsonb not null default '{}'::jsonb,
  breaks jsonb not null default '{}'::jsonb,
  holidays jsonb not null default '[]'::jsonb,
  services jsonb not null default '[]'::jsonb,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists clinic_branches_clinic_idx on public.clinic_branches (clinic_id);

create table if not exists public.clinic_doctors (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  branch_id uuid references public.clinic_branches(id) on delete set null,
  name text not null,
  title text,
  specialty text,
  subspecialty text,
  bio text,
  image_url text,
  bookable boolean not null default true,
  schedule jsonb not null default '{}'::jsonb,
  public_display boolean not null default true,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists clinic_doctors_clinic_idx on public.clinic_doctors (clinic_id);

create table if not exists public.clinic_services (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  department text,
  name text not null,
  description text,
  specialty text,
  duration_minutes integer not null default 30,
  price numeric(12,2),
  price_type text not null default 'fixed',     -- fixed | starts_from | unannounced
  doctor_ids uuid[] not null default '{}',
  branch_ids uuid[] not null default '{}',
  is_available boolean not null default true,
  booking_conditions text,
  insurance_notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists clinic_services_clinic_idx on public.clinic_services (clinic_id);

create table if not exists public.clinic_insurers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  name text not null,
  branches jsonb not null default '[]'::jsonb,
  specialties jsonb not null default '[]'::jsonb,
  covered_services jsonb not null default '[]'::jsonb,
  approval_required boolean not null default false,
  conditions text,
  notes text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists clinic_insurers_clinic_idx on public.clinic_insurers (clinic_id);

create table if not exists public.clinic_patients (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  full_name text,
  phone text,
  internal_id text,
  consents jsonb not null default '{}'::jsonb,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists clinic_patients_clinic_phone_idx on public.clinic_patients (clinic_id, phone);
create index if not exists clinic_patients_clinic_name_idx on public.clinic_patients (clinic_id, full_name);

create table if not exists public.clinic_appointments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  branch_id uuid references public.clinic_branches(id) on delete set null,
  doctor_id uuid references public.clinic_doctors(id) on delete set null,
  service_id uuid references public.clinic_services(id) on delete set null,
  patient_name text,
  patient_phone text,
  starts_at timestamptz not null,
  ends_at timestamptz,
  duration_minutes integer not null default 30,
  status text not null default 'pending',        -- pending | confirmed | rescheduled | cancelled | completed | no_show | failed
  channel text,
  notes text,
  ref text,
  external_ref text,
  idempotency_key text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists clinic_appointments_clinic_start_idx on public.clinic_appointments (clinic_id, starts_at);
create index if not exists clinic_appointments_org_start_idx on public.clinic_appointments (organization_id, starts_at);
create index if not exists clinic_appointments_doctor_start_idx on public.clinic_appointments (doctor_id, starts_at);
create index if not exists clinic_appointments_phone_idx on public.clinic_appointments (clinic_id, patient_phone);
create unique index if not exists clinic_appointments_idem_uidx
  on public.clinic_appointments (clinic_id, idempotency_key) where idempotency_key is not null;
create index if not exists clinic_appointments_status_idx on public.clinic_appointments (clinic_id, status);

create table if not exists public.appointment_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  appointment_id uuid references public.clinic_appointments(id) on delete set null,
  event_type text not null,
  actor text,
  actor_type text default 'agent',               -- agent | staff | system
  result text,                                   -- ok | error | denied | compensated
  detail jsonb not null default '{}'::jsonb,
  external_op_id uuid,
  channel text,
  created_at timestamptz not null default now()
);
create index if not exists appointment_events_clinic_idx on public.appointment_events (clinic_id, created_at desc);
create index if not exists appointment_events_appt_idx on public.appointment_events (appointment_id, created_at desc);
