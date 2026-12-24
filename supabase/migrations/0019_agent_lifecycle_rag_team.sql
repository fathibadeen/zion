-- ============================================================================
-- 0019 — دورة حياة الوكيل، معرفة الملفات (RAG)، ودعوات الفريق
--
-- إضافي وآمن وقابل للتكرار:
--  - agents: ساعات العمل + السلوك خارجها + قواعد التصعيد (JSONB).
--  - organization_members: توكن الدعوة وصلاحيتها ووقت القبول.
--  - knowledge_documents: بيانات الملف المرفوع (النوع، الحجم، عدد المقاطع، البصمة).
-- ============================================================================

alter table public.agents
  add column if not exists working_hours jsonb,
  add column if not exists after_hours_behavior jsonb,
  add column if not exists escalation_rules jsonb;

alter table public.organization_members
  add column if not exists invite_token text,
  add column if not exists invite_expires_at timestamptz,
  add column if not exists invited_by text,
  add column if not exists accepted_at timestamptz;

create unique index if not exists organization_members_invite_token_idx
  on public.organization_members (invite_token)
  where invite_token is not null;

alter table public.knowledge_documents
  add column if not exists mime_type text,
  add column if not exists size_bytes bigint,
  add column if not exists chunk_count integer not null default 0,
  add column if not exists content_hash text;

create index if not exists knowledge_documents_org_type_created_idx
  on public.knowledge_documents (organization_id, doc_type, created_at desc);
