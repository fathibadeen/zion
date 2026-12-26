# تدقيق موثوقية الإنتاج — ZION على Sites Worker

- التاريخ: 2026-12-24
- الإنتاج: https://zion-9am9ey.freebuff.site (نُشر: `deploy-production-20261224-reliability-02`)
- المعاينة: https://zion-9am9ey-preview.freebuff.site (نُشر: `deploy-preview-20261224-reliability-02`)
- الحزمة: 86 معالجاً، 307 وحدات، 2248 KB → `freebuff-sites-build/worker.js`، مع `nodejs_compat`.

## ما تغيّر

1. **إخفاء الأخطاء الخام**: `worker/api-router.js` و`engine/api-helpers.js` يحوّلان أي 5xx إلى رسالة عربية واضحة + `code` + `retryable: true` + `request_id`، ويسجّلان الخطأ الكامل على الخادم مع نفس المعرّف. يشمل ذلك المعالجات غير المغلفة بـ`withApi`.
2. **معرّف طلب**: `X-Request-Id` على كل استجابة (نجاحاً وخطأً)، ويُعاد في جسم الخطأ. الواجهة تعرضه ضمن رسالة الخطأ.
3. **قاعدة البيانات**: `api/db-client.js` عميل واحد لكل عزل (HTTP بلا تجمّع مقابس)، مهلة 15 ثانية لكل طلب، إعادة محاولة واحدة للقراءات فقط عند فشل الشبكة/5xx، وتحويل الفشل إلى `DB_UNAVAILABLE` → 503.
4. **عدم طرد المستخدم عند انقطاع الخدمة**: فشل التحقق من الجلسة بسبب الشبكة/5xx يعيد 503 بدل 401 (في `requireUser` و`requireStaff` ومعالجات `clinic`, `clinic-overview`, `logistics`, `sector-templates`, `billing`, `support`, `reminders`, `admin/ops`, `admin/billing`). الجلسة المنتهية فعلاً تبقى 401.
5. **فحص صحي موسّع**: `/api/health` يفحص قاعدة البيانات (بمهلة 5 ثوانٍ) ويُبلغ عن جاهزية الإعدادات (أعلام نعم/لا بلا قيم سرية)، ويعيد 503 عند تعطل القاعدة.
6. **LiveKit**: وكيل الصوت (WebRTC، عملية طويلة) معزول عن Worker. `POST /api/livekit/agent` و`POST /api/widget/public` (إجراء `livekit`) يعيدان 503 `voice_agent_unavailable` برسالة واضحة قبل إنشاء أي سجل أو خصم حصة. `GET /api/widget/public` يعيد `engine.livekit: false`. واجهة الاختبار تعرض الخطأ وتوجّه إلى تبويب المحادثة النصية. البنية في `docs/LIVEKIT-AGENT-DEPLOY.md`.
7. **بدائل Worker صريحة**: `fs` يرفض الكتابة بـ`ENOSYS` (لا يزيّف نجاحاً)، DNS عبر DNS-over-HTTPS (يفشل مغلقاً عند غياب السجل)، QR كـ SVG data URL، `rtc-node` يرفض الإنشاء برسالة واضحة.
8. **حدود ذاكرة**: `RealtimeSessionRegistry` بسقف 250 جلسة (تنظيف المنتهي ثم الأقدم)، إضافة إلى سقوف موجودة: rate-limit 5000 مفتاح، كاش العضوية 500، كاش اللوحة 500، كاش رمز الويدجت 300، كاش الصوت معطّل (`VOICE_CACHE=off`).
9. **CORS**: `localhost` مسموح في التطوير فقط (غير مسموح عند `NODE_ENV=production`). رابط الدعوة في `api/team.js` لم يعد يسقط إلى `http://localhost:3000`.
10. **إصلاحات اكتُشفت أثناء التدقيق**:
    - `/api/usage-ledger` كان يعيد 500 عند غياب سجلات `telephony_minutes` → صُحّح وأصبح 200.
    - مقاطعة (barge-in) أثناء دورة قبل تسجيل الأداة كانت قد تسمح بنطق الرد → `CallTurnTaking.cancelTurn` يبطل الدور فوراً.

## نتائج الاختبارات (أدلة)

### 1) اختبارات الوحدة
`npm test` → **313 اختباراً، 313 ناجح، 0 فاشل**.

### 2) حزمة Worker نفسها محلياً في Node (`scripts/audit-worker-local.mjs`)
- فحص صحي: 200، `db=ok`.
- جرد غير مصادق: 86 مساراً × GET/POST = 172 طلباً → **0 استجابة 5xx**.
- جرد مصادق: 41 فحصاً (me, clinic, clinic-overview, dashboard, agents, extensions, team, knowledge, calls, usage, analytics, billing, workspaces, workflows, integrations, engine/status, provider-settings, voices, phone-numbers, sip-trunks, transfer-destinations, sector-templates, support, developer-*, usage-ledger, ops, admin/overview) → لا 5xx. `usage-ledger` صار 200.
- محاكاة انقطاع قاعدة البيانات (قطع fetch إلى `supabase.co`): `/api/me` 200 → 503 `db_unavailable` برسالة عربية عامة + `retryable` + `request_id` (بلا تفاصيل داخلية)، `/api/clinic?view=workspace` 503، `/api/health` 503، ثم بعد استعادة الشبكة 200. **PASS**.
- بدائل Worker: QR أنتج `data:image/svg+xml` (1372 حرفاً)، DNS-over-HTTPS أعاد سجلات حقيقية ورفض النطاق غير الموجود (`ENOTFOUND`)، `fs` أعاد `ENOSYS` للكتابة و`ENOENT` للقراءة، `net.isIP` صحيح.

### 3) المعاينة والإنتاج (`scripts/audit-prod.mjs`)
| الفحص | المعاينة | الإنتاج |
|---|---|---|
| `/api/health` | 200 `db=ok` | 200 `db=ok` `runtime=sites-worker` (364–493ms) |
| جرد غير مصادق (86 مساراً، 172 طلباً) | 0 5xx | 0 5xx |
| جرد مصادق (32 مسار GET) | لا 5xx | لا 5xx (200 عدا 400 متوقع لـ`/api/clinic?view=overview` بدون مورد) |
| LiveKit agent start | 503 `voice_agent_unavailable` | 503 `voice_agent_unavailable` (166ms) |
| معرّفات الطلبات | فريدة + موجودة في الخطأ | فريدة + موجودة في الخطأ |
| جلسة منتهية/غير صالحة ثم سليمة | 401 ثم 200 | 401 ثم 200 |
| تحميل مساحة العمل 12 مرة متتالية | 12/12 ناجحة (أقصى 1045ms) | 12/12 ناجحة (أقصى 1272ms) |
| حمل 10 مستخدمين متزامنين | 10/10 200، p95 1704ms | 10/10 200، p95 1185ms |
| حمل 25 مستخدماً | 25/25 200، p95 1385ms | 25/25 200، p95 1506ms |
| حمل 50 مستخدماً | 50/50 200، p95 1589ms | 50/50 200، p95 1376ms، أقصى 1497ms |

لا توجد استجابات 520/502/500 في أي جولة. مستخدمو الحمل يوزّعون على: `/api/me`، `/api/clinic?view=workspace`، `/api/dashboard`، `/api/clinic-overview`، `/api/health`.

### 4) المتصفح الفعلي (Chromium + Playwright على الإنتاج) — 19/19 ناجح
`node scripts/audit-browser.mjs https://zion-9am9ey.freebuff.site`:
- صفحة الدخول تظهر؛ بيانات دخول خاطئة تُرفض برسالة عربية واضحة.
- جلسة حقيقية للحساب `fathibadeen@gmail.com` (تُنشأ عبر magic link على الخادم؛ لا تُطبع).
- `/app` (لوحة التحكم) تفتح بلا «تعذّر تحميل مساحة عملك»؛ اسم الشركة ظاهر؛ أقسام البيانات تظهر.
- `/app/workspace` (عيادة النخبة) تعرض المحتوى الفعلي وتنجو من إعادة التحميل.
- `/app/agents` و`/app/integrations` تفتحان.
- 9 صفحات جانبية أخرى (القوالب، المكالمات، المعرفة، التقارير، مسارات العمل، العمليات، الاستهلاك، الفوترة، الإعدادات): 9/9 بلا أخطاء تحميل.
- تسجيل الخروج يعيد إلى `/login`؛ الدخول مجدداً يفتح مساحة العمل.
- جلسة منتهية أثناء فتح مساحة العمل تعيد المستخدم إلى `/login` (لا شاشة خطأ معلّقة)، ثم مساحة العمل تفتح مجدداً بجلسة جديدة.
- صفحة اختبار الوكيل تعرض تبويب المحادثة النصية؛ زر LiveKit يعرض رسالة «يحتاج خادماً مستقلاً» مع توجيه لتبويب المحادثة النصية.
- صفر أخطاء JavaScript غير ملتقطة، وصفر استجابات 5xx (باستثناء 503 المتوقعة لزر LiveKit).

### 5) الوظائف الفعلية حتى قاعدة البيانات على الإنتاج
- `GET /api/widget/public?token=...` → 200 مع `engine.livekit: false`.
- `POST /api/engine/session` → 201 (أُنشئت مكالمة اختبار) في 1987ms.
- `POST /api/engine/turn` → 200، رد 67 حرفاً في 2659ms.
- `POST /api/engine/stream` → 200 `application/x-ndjson` بأحداث: `session,state,state,audio,audio,state,metrics,done` في 2455ms.
- `POST /api/engine/end` → 200، `status: completed`، المدة 6 ثوانٍ.
- فحص QR: بديل `qrcode` مُختبر مباشرة (SVG). لم يُختبر مسار `/api/billing?mode=invoice` عبر HTTP لأن الشركة لا تملك أي فواتير حالياً.

### 6) الأسرار والواجهة
- فحص `dist/` عن قيم `SUPABASE_SERVICE_ROLE_KEY` و`GROQ_API_KEY` و`DEEPGRAM_API_KEY` و`LIVEKIT_API_SECRET` و`SAWTI_ENCRYPTION_KEY`: **0 تسريب**.
- الأسرار في بيئتي Sites (preview و production) تشمل: NEXT_PUBLIC_SUPABASE_URL، SUPABASE_URL، SUPABASE_SERVICE_ROLE_KEY، SAWTI_ENCRYPTION_KEY، GROQ_API_KEY، GROQ_MODEL، DEEPGRAM_API_KEY، LIVEKIT_URL، LIVEKIT_API_KEY، LIVEKIT_API_SECRET.
- لا اعتماد حي على نفق/خادم محلي: لا مراجع لـ`API_ORIGIN` أو النفق في `dist/` أو الواجهة؛ `engine/cors.js` لا يسمح بـ`localhost` في الإنتاج (تحقق: طلب بأصل `http://localhost:3000` لم يحصل على `Access-Control-Allow-Origin`، وأصل الإنتاج حصل عليه).
- سرّان غير مستخدمين باقيان في Sites: `API_ORIGIN` (قديم من زمن النفق) و`NOOP_UNUSED` (أُنشئ بالخطأ أثناء التدقيق في production). لا يستخدمهما الكود؛ يُفضّل حذفهما من لوحة Sites → Secrets.

### 7) المكالمة الصوتية المباشرة (بضغطة واحدة) — محدّث 2026-12-24

صفحة اختبار الوكيل تعرض الآن تبويبين: «مكالمة صوتية مباشرة» (افتراضي) و«محادثة نصية». المكالمة الصوتية تعمل كاملة عبر المحرك وواجهات خادم الموقع:

- الالتقاط من الميكروفون في المتصفح، والتعرّف على الكلام على الخادم: `POST /api/engine/stt` بالمقطع (Deepgram REST ثم Groq Whisper). بثّ Deepgram الحيّ (stt_open/stt_chunk) كان غير موثوق على Worker (لا تبقى جلسة المقبس بين الطلبات)؛ صار `stt_open` يعيد 503 `unsupported: true` والعميل ينتقل فوراً إلى وضع المقطع بلا محاولات إعادة ضائعة (أُصلحت مشكلة كانت تُبقي الحالة «إعادة الاتصال» وتمنع الاستماع).
- الرد صوتاً ونصاً عبر `POST /api/engine/stream` (بث NDJSON: أحداث جلسة/حالة/صوت PCM/قياسات/نهاية) وتشغيل الترحيب عبر `POST /api/voices`.
- المقاطعة (barge-in) بالطاقة، وإنهاء المكالمة عبر `POST /api/engine/end` وتسجيلها في لوحة المكالمات.
- تبويب LiveKit WebRTC يظهر فقط إذا أعلن `/api/health` أن خادم الوكيل المستقل متاح (`voice_agent_runtime != unavailable_in_worker`)؛ لا تبويب ميت على Worker.

اختبار متصفح فعلي للإنتاج (`scripts/audit-voice.mjs`، ميكروفون وهمي بملف WAV عربي مولّد من TTS المنصة «وش ساعات العمل في العيادة؟» + 3.5 ثانية صمت، جلسة حقيقية): **13/13 ناجح**.
- `POST /api/engine/session` → 201.
- `POST /api/engine/stt` (وضع المقطع) → 200 ×4، والنص المستخرج: «مش ساعة العمل في العيادة».
- `POST /api/engine/stream` → 200 ×3، وظهرت فقاعات المحادثة ورد الوكيل.
- `POST /api/engine/end` → 200 والعودة لحالة الجاهزية بلا خطأ معلّق.
- صفر أخطاء JavaScript، صفر 5xx غير متوقعة (فقط 503 `unsupported` المتوقعة لـ`stt_open`)، ولا أي طلب إلى `/api/livekit/agent`.
- لقطة: `.cache/e2e-voice-call.png`، النتيجة: `.cache/audit-voice.json`.

### 8) عودة LiveKit WebRTC عبر LiveKit Cloud — محدّث 2026-12-26

الوكيل الصوتي صار منشوراً على LiveKit Cloud (agent `zion-voice`، المعرّف `CA_8qNxSjHQDjHG`، المنطقة `us-west`، النسخة `rTBe6k7UgQHJ`، الحالة `Running`). Worker يستدعيه بـ`AgentDispatchClient.createDispatch` عبر `ZION_VOICE_AGENT_RUNTIME=cloud` (أُضيف السرّ في preview و production)، والحاوية (`livekit-cloud-agent/worker.mjs` + `Dockerfile`) تشغّل نفس خط أنابيب ZION وتسجّل المكالمة والمقاطع في Supabase. صفحة اختبار الوكيل عادت تعرض «LiveKit WebRTC (افتراضي)» كأول تبويب، مع بقاء «مكالمة صوتية مباشرة» و«محادثة نصية».

اختبار حقيقي بمكالمة WebRTC كاملة عبر `@livekit/rtc-node` (`scripts/audit-livekit-cloud.mjs`) بصوت عربي حقيقي:
- `POST /api/livekit/agent` → 200 `started: true`.
- انضم `sawti-agent` للغرفة بعد نحو 5.2 ثانية؛ وصل 1917 إطار صوت (1.84MB) إلى المتصل.
- نص المحادثة: ترحيب «مرحباً بك في عيادات النخبة، معك سارة…» ← «وش ساعة العمل في العيادة» ← «أبشر، الدوام من السبت للخميس من تسعة الصبح لين تسعة الليل.»
- `stop` → 200 `stopped: true`، وسجل المكالمة أُغلق `completed` (35 ثانية، `livekit_disconnected`).
- `/api/health` في الإنتاج والمعاينة: `voice_agent_runtime: "livekit_cloud"`.

## قيود وحدود معروفة

- **LiveKit Cloud**: خطة Build المجانية تسمح بوكيل منشور واحد و1000 دقيقة وكيل شهرياً. زمن انضمام الوكيل 3–5 ثوانٍ لكل مكالمة. عند تعطل الوكيل السحابي أو نفاد الدقائق تبقى «مكالمة صوتية مباشرة» و«محادثة نصية» تعملان كبديل. التفاصيل في `docs/LIVEKIT-AGENT-DEPLOY.md`.
- **المكالمة الصوتية البديلة** (تبويب «مكالمة صوتية مباشرة») ما زالت تمرّ عبر طلبات HTTP متدفقة إلى خادم الموقع وليس WebRTC؛ الودجت العام (`/api/widget/public`) يستخدم نفس استدعاء الوكيل السحابي.
- **بثّ Deepgram الحيّ معطّل على Worker**: التعرّف يعمل بالمقطع (نحو 2 ثانية لكل جملة) بدل النص الوسيط الفوري؛ التأخير الكلي للدور نحو 2–5 ثوانٍ.
- **بيانات العيادة**: لا توجد فروع (`clinic_branches`) أو خدمات/أطباء بعد، لذا حجز المواعيد والأوقات المتاحة لا يعمل حتى تُضاف البيانات من الواجهة.
- **مفاتيح غير مضبوطة**: `RESEND_API_KEY` (بريد الدعوات)، `OPENAI_API_KEY` (تضمين RAG)، وبيانات OAuth لـGoogle/Microsoft (تُضبط من لوحة المدير). الميزات المرتبطة بها تعلن عدم الجاهزية بصدق.
- **cron**: `vercel.json` غير مفعّل على Sites؛ مهام مثل `/api/booking/reminders` تحتاج مؤقتاً خارجياً ومفتاح `CRON_SECRET`.
- **ذاكرة Worker**: لم تُقس مباشرة من Sites (لا واجهة قياس لكل عزل)؛ تم التحقق من عدم وجود 5xx/فشل تحت حمل 50 متزامناً ومن أن كل الهياكل في الذاكرة لها سقوف صريحة.
- **إعادة نشر**: تحتاج `npm run build` + `node scripts/build-worker.mjs` ثم نشر `sites.manifest.json`. الأسرار تبقى في Sites ولا تُفقد بالنشر؛ لا تُخزَّن في Git.
- **سكربتا النفق/الخادم المحلي** (`scripts/api-tunnel.mjs`, `scripts/dev-api.mjs`) باقيان للتطوير المحلي فقط وغير مستخدمين في المسار الحي.
