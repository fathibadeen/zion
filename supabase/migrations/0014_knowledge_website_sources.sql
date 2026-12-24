-- ============================================================================
-- 0014 — معرفة من المواقع: حفظ رابط المصدر
--
-- الرابط يُحفظ أيضاً في storage_path كي يعمل الكود قبل تطبيق هذا الملف،
-- لكن العمود الصريح يجعل القراءة والتصفية أوضح. الإضافة آمنة ومتكررة.
-- ============================================================================

alter table public.knowledge_documents
  add column if not exists source_url text;

create index if not exists knowledge_documents_org_type_idx
  on public.knowledge_documents (organization_id, doc_type);
