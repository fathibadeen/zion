-- ============================================================================
-- 0012 — transcripts.starts_at: ثوانٍ من بداية المكالمة لا طابع زمني
--
-- العيب المكتشف حيًّا: engine/session.js يكتب `starts_at: elapsedSeconds()` (رقم)،
-- والعمود أُنشئ timestamptz → كل إدراج نص مكالمة يفشل بـ
--   22P02 invalid input syntax for type timestamp with time zone: "2"
-- والخطأ كان يُطبع فقط، فلم تُحفظ أي نصوص مكالمات.
--
-- كل مستهلكي العمود يتعاملون معه كثوانٍ: الواجهة (fmtDuration)، لوحة المدير
-- (فرق زمن الاستجابة)، api/engine/session.js و api/widget/public.js (يكتبان 0).
-- فالتحويل إلى numeric يعيد العقد الصحيح للعمود.
-- ============================================================================

alter table public.transcripts
  alter column starts_at type numeric(10, 2)
  using (
    case
      when starts_at is null then null
      when pg_typeof(starts_at)::text like 'timestamp%' then extract(epoch from starts_at)::numeric(10, 2)
      else starts_at::text::numeric(10, 2)
    end
  );

alter table public.transcripts alter column starts_at set default 0;

comment on column public.transcripts.starts_at is
  'ثوانٍ من بداية المكالمة (offset) — يُستخدم للترتيب وقياس زمن الاستجابة، لا طابع زمني مطلق';
