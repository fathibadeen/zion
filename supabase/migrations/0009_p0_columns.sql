-- ============================================================================
-- 0009 — المرحلة 1: أعمدة P0 التي يكتبها الكود ولا وجود لها في المخطط
--
-- كل الإضافات تراكمية (nullable أو بقيمة افتراضية) فلا تمسّ صفًا قائمًا.
-- المصدر: تدقيق التباين (api/ engine/ مقابل supabase/migrations).
-- ============================================================================

-- 1) الحجز — حفظ الموعد يفشل بدونه (engine/clinic/core.js)
alter table public.clinic_appointments add column if not exists source text;

-- 2) المكالمات — كل transcript يفشل بدونه (engine/session.js)
alter table public.transcripts add column if not exists stt_provider text;

-- 3) واتساب — تسجيل الرسائل الواردة (api/whatsapp/webhook.js) وإضافة القناة (api/whatsapp/channels.js)
alter table public.whatsapp_messages add column if not exists media_type text default 'text';
alter table public.whatsapp_channels add column if not exists app_secret_encrypted text;

-- 4) الفوترة ومفاتيح API
alter table public.payments add column if not exists method text;
alter table public.api_keys add column if not exists prefix text;

-- 5) مطابقة التكاملات (api/integrations/mapping.js)
alter table public.integration_mappings add column if not exists name text;
alter table public.integration_mappings add column if not exists verified_at timestamptz;
alter table public.integration_mappings add column if not exists updated_by text;

-- 6) مهام المزامنة (engine/integrations/sync-engine.js) — trigger كلمة محجوزة سياقيًا فتُقتبس
alter table public.integration_sync_jobs add column if not exists "trigger" text;

-- 7) إعدادات المزود (api/provider-settings.js)
alter table public.provider_settings add column if not exists last_checked_at timestamptz;

-- 8) وجهات التحويل (api/transfer-destinations.js) — الجدول كان يسمّيها name/type
alter table public.transfer_destinations add column if not exists label text;
alter table public.transfer_destinations add column if not exists strategy text default 'blind';
alter table public.transfer_destinations add column if not exists notes text;

-- فهارس الاستعلامات الشائعة على الأعمدة الجديدة
create index if not exists api_keys_prefix_idx on public.api_keys (prefix);
create index if not exists integration_mappings_name_idx on public.integration_mappings (organization_id, name);
