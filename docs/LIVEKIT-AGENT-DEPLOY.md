# وكيل LiveKit الصوتي — منشور على LiveKit Cloud

## الحالة الحالية (2026-12-26)

وكيل الصوت (WebRTC) يعمل الآن على **LiveKit Cloud** ويُستدعى تلقائياً من موقع ZION:

| الطبقة | مكانها | الحالة |
|---|---|---|
| الواجهة، `/api/**`، إصدار رمز LiveKit، استدعاء الوكيل، إيقافه | Sites Worker (`zion-9am9ey.freebuff.site`) | تعمل |
| المحادثة النصية والمكالمة الصوتية عبر محرك الموقع | Sites Worker | تعمل |
| وكيل LiveKit الصوتي (WebRTC، `@livekit/rtc-node`) | LiveKit Cloud — agent `zion-voice` (`CA_8qNxSjHQDjHG`، region `us-west`، النسخة `W5pUyvQU3c6q`) | يعمل |
| قاعدة البيانات والشركة والوكيل والمقاطع | Supabase + إعدادات الشركة | تعمل |

## كيف يعمل

1. المستخدم يضغط «بدء مكالمة LiveKit» في صفحة اختبار الوكيل (أو يبدأ محادثة الودجت الصوتية).
2. Worker (مع `ZION_VOICE_AGENT_RUNTIME=cloud`) ينفّذ `POST /api/livekit/agent` → `AgentDispatchClient.createDispatch(room, 'zion-voice', { metadata })` على LiveKit Cloud، ويرجع `{ ok: true, started: true }`. لا تُخصم حصة إلا بعد نجاح الفحص.
3. LiveKit Cloud يستدعي حاوية الوكيل (`livekit-cloud-agent/worker.mjs`، `Dockerfile` في جذر المستودع). الـ entry يقرأ `metadata` (الشركة، الوكيل، الغرفة) ثم يشغّل خط أنابيب ZION الحالي عبر `startAgent({ log: true })`: ترحيب صوتي، Deepgram STT متدفق، Groq LLM، Groq Orpheus TTS، VAD ومقاطعة، حجز وطلب موظف، وتسجيل المكالمة والمقاطع في Supabase.
4. المتصفح يتصل بالغرفة عبر رمز `/api/livekit/token` ويسمع صوت الوكيل مباشرة (WebRTC).
5. دورة الحياة: `startAgent` يعيد وعد `done` يُحلّ بعد توقف الوكيل وإغلاق سجل المكالمة (`completed` + حدث `session.ended`). يتوقف الوكيل في ثلاث حالات فقط: خروج المتصل (مهلة خمول 15 ثانية، `LIVEKIT_IDLE_TIMEOUT_MS=15000`)، انقطاع الغرفة، أو نداء `stopAgent`. الـ entry يسجّل `done.then(() => ctx.shutdown())` ثم يعود فوراً؛ فتبقى المهمة حية حتى نهاية المكالمة ثم تُغلق بلا انتظار. وإذا أوقفت LiveKit المهمة قبل نهاية المكالمة (مثل `livekit_stop` أو `POST /api/livekit/agent { action:'stop' }` الذي يحذف الاستدعاء)، ينفّذ `addShutdownCallback` نداء `stopAgent` فوراً فيوقف الوكيل ويغلق السجل.
6. مسار الويدجت: `POST /api/widget/public { action:'livekit' }` ينشئ سجل المكالمة في Sites Worker قبل الاستدعاء ويعيد `call_id` للويدجت، ويمرّر المعرّف في `metadata`؛ الحاوية تكتب المقاطع والأحداث في السجل نفسه بلا صف جديد. النص المكتوب (`livekit_text`) يُرسل عبر قناة بيانات الغرفة (`RoomServiceClient.sendData`) لأن الوكيل ليس داخل Worker.

## الأسرار

- **LiveKit Cloud (حاوية الوكيل):** `LIVEKIT_URL` و`LIVEKIT_API_KEY` و`LIVEKIT_API_SECRET` يوفّرها LiveKit Cloud تلقائياً. أُضيفت أسرار التطبيق عبر `lk agent deploy --secrets-file`: `NEXT_PUBLIC_SUPABASE_URL`، `SUPABASE_SERVICE_ROLE_KEY`، `SAWTI_ENCRYPTION_KEY`، `GROQ_API_KEY`، `GROQ_MODEL`، `DEEPGRAM_API_KEY`.
- **Sites (preview و production):** أُضيف `ZION_VOICE_AGENT_RUNTIME=cloud` لتفعيل استدعاء الوكيل السحابي. القيمة الافتراضية عند غياب المتغير هي التعطيل (`503 voice_agent_unavailable` مع تبويب «مكالمة صوتية مباشرة» كبديل).
- لا مفاتيح داخل الكود أو المستودع. `livekit.toml` يحتوي فقط subdomain المشروع ومعرّف الوكيل.

## التحديث وإعادة النشر

```bash
# 1) تحديث الوكيل السحابي (بعد أي تغيير في engine/livekit-*.js أو worker)
LIVEKIT_LEGACY_AUTH=1 LIVEKIT_URL=... LIVEKIT_API_KEY=... LIVEKIT_API_SECRET=... \
  lk agent deploy --yes --legacy-auth
LIVEKIT_LEGACY_AUTH=1 lk agent status      # يجب: Running
# 2) تحديث الموقع
npm run build && node scripts/build-worker.mjs
# ثم نشر sites.manifest.json عبر Sites
# 3) اختبار حقيقي كامل
node scripts/audit-livekit-cloud.mjs
```

## التحقق (آخر اختبار حقيقي، 2026-12-26)

`node .cache/test-livekit-cloud.mjs` (نفسه `scripts/audit-livekit-cloud.mjs`): مكالمة WebRTC فعلية عبر `@livekit/rtc-node` مع صوت عربي حقيقي («وش ساعات العمل في العيادة؟»):
- `POST /api/livekit/agent` → 200 `started: true`.
- انضم `sawti-agent` إلى الغرفة بعد ~5.2 ثانية.
- وصل صوت الوكيل: 1917 إطاراً، 1.84MB.
- نص المحادثة: ترحيب «مرحباً بك في عيادات النخبة، معك سارة…» ثم سؤال المتصل، ثم رد الوكيل «أبشر، الدوام من السبت للخميس من تسعة الصبح لين تسعة الليل.»
- `POST /api/livekit/agent { action:'stop' }` → 200 `stopped: true`، وسجل المكالمة أُغلق `completed` (`hangup_cause: livekit_disconnected`).

اختبار دورة الحياة (النسخة `rTBe6k7UgQHJ`، 2026-12-26):
- خروج المتصل بلا `stop`: أُغلق السجل `completed` بعد 15 ثانية (مهلة الخمول)، مع حدث `session.ended`.
- عند `stop` الصريح: أُغلق السجل بعد 98ms من الطلب، مع حدث `session.ended` (قبل الإصلاح كان الإطار ينتظر 15 ثانية وقد يُقطع الإدخال).
- سجلات الحاوية أظهرت `job started` ثم `job ready` لكل مهمة.

اختبار مكالمة الويدجت الكامل (`node scripts/audit-widget-livekit.mjs`) على الإنتاج:
- `GET /api/widget/public` → `engine.livekit: true` للوكيل «نورة».
- `action:'livekit'` → 201 مع `room_name` و`token` و`call_id` (نفس معرّف سجل المكالمة النهائي، بلا صف مكرر).
- الزائر انضم بعد ~2 ثانية، والوكيل `sawti-agent` بعد ~4.2 ثانية؛ وصل 1.27MB صوتاً، ووصلت الترجمة عبر قناة البيانات (ترحيب، سؤال الزائر، رد الوكيل).
- `action:'livekit_text'` → 200 ورد الوكيل صوتياً ونصياً على السؤال المكتوب.
- `action:'livekit_transcripts'` → 200 و6 مقاطع.
- `action:'livekit_stop'` → 200 `stopped: true`، والسجل `completed` (المدة 22 ثانية، `source: website_widget`).

## كتم الصدى (صوت الوكيل يعود من مكبر المتصل)

- أثناء كلام الوكيل وبعد انتهائه بـ`ECHO_TAIL_MS=700ms` لا يُرسل الصوت الأضعف من الصوت الصادر بمرتين إلى Deepgram (مع `keepAlive` كل 3 ثوانٍ)، ولا يُحسب كلاماً من المتصل ولا مقاطعة.
- النص النهائي الذي يصل خلال `ECHO_TEXT_TAIL_MS=2500ms` من آخر صوت صادر ويشبه كلام الوكيل (60% من الكلمات، أو 75% إذا سُمع كلام متصل حديث) يُهمل ولا يدخل `currentText`. الترحيب والردود القصيرة صارت تضع نصها في `agentAudioText` للمقارنة.
- اختبار الصدى: زائر يعيد صوت الوكيل إلى الميكروفون بمقدار 0.6 و3.0 من مستوى الصوت. قبل الإصلاح: ترجمة نص المتصل «حياك معك نوره من مسرور». بعد الإصلاح (النسخة `W5pUyvQU3c6q`): لا نص متصل مزيف ولا رد على الصدى؛ المكالمة العادية (سؤال صوتي + `livekit_text`) ما زالت تعمل.

## ملاحظات وحدود

- خطة LiveKit Cloud المجانية: وكيل منشور واحد و1000 دقيقة وكيل شهرياً. كل مكالمة تستهلك من هذه الدقائق.
- زمن انضمام الوكيل في الاختبار 3–5 ثوانٍ (إقلاع الحاوية/المهمة)؛ المستخدم ينتظر قليلاً حتى يسمع الترحيب.
- إن تعطّل الوكيل السحابي أو نفدت الحصة، تبقى «مكالمة صوتية مباشرة» (عبر محرك الموقع) و«المحادثة النصية» تعملان.
