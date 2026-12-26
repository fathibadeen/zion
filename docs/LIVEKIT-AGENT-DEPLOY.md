# وكيل LiveKit الصوتي — منشور على LiveKit Cloud

## الحالة الحالية (2026-12-26)

وكيل الصوت (WebRTC) يعمل الآن على **LiveKit Cloud** ويُستدعى تلقائياً من موقع ZION:

| الطبقة | مكانها | الحالة |
|---|---|---|
| الواجهة، `/api/**`، إصدار رمز LiveKit، استدعاء الوكيل، إيقافه | Sites Worker (`zion-9am9ey.freebuff.site`) | تعمل |
| المحادثة النصية والمكالمة الصوتية عبر محرك الموقع | Sites Worker | تعمل |
| وكيل LiveKit الصوتي (WebRTC، `@livekit/rtc-node`) | LiveKit Cloud — agent `zion-voice` (`CA_8qNxSjHQDjHG`، region `us-west`، النسخة `p9uVtkuchscY`) | يعمل |
| قاعدة البيانات والشركة والوكيل والمقاطع | Supabase + إعدادات الشركة | تعمل |

## كيف يعمل

1. المستخدم يضغط «بدء مكالمة LiveKit» في صفحة اختبار الوكيل (أو يبدأ محادثة الودجت الصوتية).
2. Worker (مع `ZION_VOICE_AGENT_RUNTIME=cloud`) ينفّذ `POST /api/livekit/agent` → `AgentDispatchClient.createDispatch(room, 'zion-voice', { metadata })` على LiveKit Cloud، ويرجع `{ ok: true, started: true }`. لا تُخصم حصة إلا بعد نجاح الفحص.
3. LiveKit Cloud يستدعي حاوية الوكيل (`livekit-cloud-agent/worker.mjs`، `Dockerfile` في جذر المستودع). الـ entry يقرأ `metadata` (الشركة، الوكيل، الغرفة) ثم يشغّل خط أنابيب ZION الحالي عبر `startAgent({ log: true })`: ترحيب صوتي، Deepgram STT متدفق، Groq LLM، Groq Orpheus TTS، VAD ومقاطعة، حجز وطلب موظف، وتسجيل المكالمة والمقاطع في Supabase.
4. المتصفح يتصل بالغرفة عبر رمز `/api/livekit/token` ويسمع صوت الوكيل مباشرة (WebRTC).
5. عند الإنهاء: `POST /api/livekit/agent { action:'stop' }` يحذف الاستدعاء من LiveKit Cloud؛ الحاوية توقف الوكيل وتغلق سجل المكالمة (`completed`). وإذا خرج المتصل فقط، يتوقف الوكيل بعد 15 ثانية خمول (`LIVEKIT_IDLE_TIMEOUT_MS=15000`) كي لا تُستهلك دقائق إضافية.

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
- `POST /api/livekit/agent { action:'stop' }` → 200 `stopped: true`، وسجل المكالمة أُغلق `completed` (المدة 35 ثانية، `hangup_cause: livekit_disconnected`).

## ملاحظات وحدود

- خطة LiveKit Cloud المجانية: وكيل منشور واحد و1000 دقيقة وكيل شهرياً. كل مكالمة تستهلك من هذه الدقائق.
- زمن انضمام الوكيل في الاختبار 3–5 ثوانٍ (إقلاع الحاوية/المهمة)؛ المستخدم ينتظر قليلاً حتى يسمع الترحيب.
- إن تعطّل الوكيل السحابي أو نفدت الحصة، تبقى «مكالمة صوتية مباشرة» (عبر محرك الموقع) و«المحادثة النصية» تعملان.
