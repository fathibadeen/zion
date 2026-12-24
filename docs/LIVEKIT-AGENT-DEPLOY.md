# تشغيل وكيل LiveKit الصوتي خارج Worker

## الحقيقة التقنية

وكيل LiveKit الصوتي (`engine/livekit-agent.js`) عملية طويلة التشغيل:
- يفتح غرفة WebRTC دائمة عبر `@livekit/rtc-node` (إضافة Node أصلية).
- يبث الصوت ثنائي الاتجاه مع VAD ومقاطعة (barge-in).
- يحتاج مقابس وذاكرة وعمليات مستمرة.

Cloudflare Worker (حيث يعمل موقع ZION الآن) لا يدعم أيًّا من ذلك:
لا مقابس دائمة، لا إضافات أصلية، ولا عمليات خلفية. لذلك:

| الطبقة | مكانها | الحالة |
|---|---|---|
| الواجهة، `/api/**`، إصدار رمز LiveKit، تسجيل المكالمات | Sites Worker (`zion-9am9ey.freebuff.site`) | تعمل |
| محادثة الاختبار النصية `/api/engine/turn` و`/api/engine/stream` | Sites Worker | تعمل |
| وكيل LiveKit الصوتي (WebRTC) | خادم Node مستقل | غير منشور |

في Worker:
- `GET /api/widget/public` يعيد `engine.livekit: false`.
- `POST /api/livekit/agent` (بدء) و`POST /api/widget/public` بالإجراء `livekit`
  يعيدان `503` مع `code: "voice_agent_unavailable"` ورسالة عربية واضحة.
- لا تُنشأ مكالمة ولا تُخصم حصة عند الرفض.
- بقية الصفحات (لوحة التحكم، العيادة، الوكلاء، التكاملات) لا تتأثر.

## البنية الموصى بها

1. **إصدار الرموز وتسجيل المكالمات** يبقيان في Worker (كما هما الآن).
2. **الوكيل الصوتي** يعمل كخدمة Node مستقلة (Docker) على منصة استضافة طويلة التشغيل:
   Fly.io، Railway، Render، أو VPS مع systemd/PM2.
3. الخدمة المستقلة تستقبل أمر البدء/الإيقاف عبر HTTP موقّع (HMAC بمفتاح
   `ZION_AGENT_CONTROL_SECRET`) من Worker، أو تنضم مباشرة إلى غرف LiveKit
   المُنشأة عبر `LIVEKIT_URL` + `LIVEKIT_API_KEY` + `LIVEKIT_API_SECRET`.
4. متغيرات الخدمة المستقلة:
   - `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`
   - `GROQ_API_KEY`, `GROQ_MODEL`, `DEEPGRAM_API_KEY`
   - `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SAWTI_ENCRYPTION_KEY`
   - `VOICE_CACHE_DIR` (قرص دائم) إن رغبت بكاش صوتي دائم
5. في Worker تبقى `LIVEKIT_*` مطلوبة فقط لإصدار الرموز. إذا أردت تعطيل
   المسار الصوتي في Worker صراحةً: `ZION_VOICE_AGENT_RUNTIME=off`.

## يعمل الآن بلا خادم إضافي

- صفحة اختبار الوكيل تعرض تبويب «مكالمة صوتية مباشرة» (افتراضي) يعمل بضغطة واحدة:
  الميكروفون في المتصفح → `/api/engine/stt` (تعرّف بالمقطع: Deepgram REST ثم Groq Whisper) →
  `/api/engine/stream` (رد صوتي PCM متدفق + نص) → تسجيل المكالمة وإنهاؤها عبر `/api/engine/end`.
- تبويب «محادثة نصية» يستخدم `/api/engine/session` و`/api/engine/turn` مع نفس المحرك.
- تبويب «LiveKit WebRTC» يظهر في الصفحة فقط إذا أعلن `/api/health` أن الوكيل المستقل متاح.
- الودجت يعرض رسالة الخطأ بوضوح ولا يعلق.

## التحقق بعد نشر الخدمة المستقلة

1. `POST /api/livekit/token` يعيد `token` و`url` (يعمل الآن على Worker).
2. `POST /api/livekit/agent` من صفحة اختبار الوكيل يعيد `{ ok: true, started: true }`.
3. سجّل دخولاً بحساب تجربة وشغّل مكالمة: يجب أن يظهر ترحيب صوتي وتُسجَّل
   المقاطع في `/app/calls`.
