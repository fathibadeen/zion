-- ============================================================================
-- 0013 — إصلاحات P0: أعمدة التضمين في المعرفة + فهارس الاستخدام
--
-- السبب: engine/knowledge.js و api/sector-templates.js يكتبان حالة التضمين،
-- والعمود غير موجود؛ أي حفظ للمعرفة كان يفشل. الإضافات تراكمية وآمنة.
-- ============================================================================

alter table public.knowledge_chunks
  add column if not exists embedding_status text not null default 'pending',
  add column if not exists embedding jsonb,
  add column if not exists embedded_at timestamptz,
  add column if not exists metadata jsonb not null default '{}'::jsonb;

-- استرجاع سريع لمقاطع الشركة وحالة فهرستها
create index if not exists knowledge_chunks_org_status_idx
  on public.knowledge_chunks (organization_id, embedding_status);
create index if not exists knowledge_chunks_agent_idx
  on public.knowledge_chunks (agent_id);

-- حساب دقائق الشهر الحالي لحصص الخطة (استعلام واحد بدل مسح كامل)
create index if not exists calls_org_started_idx
  on public.calls (organization_id, started_at desc);

-- قراءة الاشتراك الحالي للشركة
create index if not exists subscriptions_org_idx
  on public.subscriptions (organization_id);
