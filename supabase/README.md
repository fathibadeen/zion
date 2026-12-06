# مخطط قاعدة البيانات (Supabase)

الملفات في `supabase/migrations/` تُنشئ مخطط ZION كاملاً على Postgres (Supabase = Postgres 15+).
كل الملفات **idempotent** (`IF NOT EXISTS`)، فتطبيقها مرتين لا يُفسد شيئاً.

| الملف | المحتوى |
|---|---|
| `0001_core.sql` | الشركات والأعضاء والفواتير والدفع والتدقيق والإشعارات والمنصة والمطوّرون |
| `0002_agents_voice_whatsapp.sql` | الوكلاء والأصوات والمعرفة والهاتف والمكالمات وواتساب |
| `0003_clinic.sql` | قالب العيادة: العيادة، الفروع، الأطباء، الخدمات، التأمين، المرضى، المواعيد، سجل الأحداث |
| `0004_extensions_integrations.sql` | الامتدادات والعمليات (خطط/موافقات/تنفيذ) واللوجستيات والتكاملات |
| `0005_rls.sql` | عزل المستأجرين: دالة `is_org_member` وسياسة موحّدة لكل جدول |
| `0006_code_alignment.sql` | أعمدة وجداول يستخدمها الكود فعلياً (`subscriptions`, حقول واتساب/الأسعار/التسجيلات) |

## التطبيق

### 1) الطريقة الآلية (تحتاج توكن)
```bash
# في Settings → Project settings → Secrets
SUPABASE_PROJECT_REF=<معرّف المشروع>
SUPABASE_ACCESS_TOKEN=<Account → Access Tokens>
node scripts/apply-schema.mjs
```

### 2) الطريقة اليدوية
افتح **SQL Editor** في لوحة Supabase والصق محتوى كل ملف بالترتيب من `0001` إلى `0006`، ثم شغّله.

## متغيرات البيئة التي يحتاجها التطبيق بعد إنشاء المخطط

| المتغير | الاستخدام |
|---|---|
| `SUPABASE_URL` | عنوان المشروع |
| `SUPABASE_SERVICE_ROLE_KEY` | مفتاح الخدمة للخادم (يتجاوز RLS) — **سرّي، لا يُرفع** |
| `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` | المتصفح (محكوم بـRLS) |
| `CRON_SECRET` | حماية `/api/booking/reminders` عند جدولتها |

`SUPABASE_SERVICE_ROLE_KEY` موجود في `.gitignore` — لا تضعه في ملف مُتتبَّع بـGit ولا في المحادثة.

## ملاحظات تصميمية

- **مصدر الحقيقة للمواعيد** هو `clinic_appointments` (وليس `extension_operations`).
- `extension_operations.clinic_id` و`detail->>clinic_id` لتقييد الشكاوى والتحويلات بعيادة محددة.
- `clinic_appointments (clinic_id, idempotency_key)` فريد جزئياً: يمنع تكرار الحجز من نفس المحادثة.
- حالة الموعد الصحيحة `cancelled`؛ `canceled` القديمة تُعامل كملغاة في الكود.
- `organization_members.auth_user_id` يربط عضو الشركة بحساب Supabase Auth، و`invited_email` للدعوات قبل التسجيل.
