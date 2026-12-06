# ZION — محرك الصوت المتدفق: التشخيص والبنية

> هذا المستند يوثّق ما تغيّر فعلياً وما لم يُختبر حيّاً. لا يوجد فيه زمن استجابة
> «مضمون»: كل الأرقام مقاييس قابلة للضبط عبر `VOICE_BUDGET_*`.

## 1. التشخيص (قبل التعديل)

| المشكلة | السبب الجذري | الدليل في الكود |
|---|---|---|
| المتصل ينتظر نهاية السؤال | لا يوجد STT بثّي: Whisper يعمل على مقطع مكتمل، وWeb Speech لا يُطلق إلا نتيجة نهائية | `engine/providers/stt.js`، `voiceCallEngine.setupRecognition` |
| الوكيل ينتظر اكتمال رده | `generate_response` دفعة واحدة ثم `splitIntoSentences` | `engine/providers/llm.js`, `engine/session.js` |
| زمن استجابة عالٍ لكل دور | ثلاث نداءات LLM متتالية (نية + كيانات + رد) | `engine/session.js:handleCallerUtterance` |
| الصوت لا يبدأ إلا بعد وصول الرد كامل | الواجهة تطلب `/api/engine/turn` وتنتظر JSON كامل | `src/lib/voiceCallEngine.ts:processTurn` |
| فواصل صمت بين الجمل | كل جملة تُطلب من `/api/voices` بعد انتهاء التي قبلها | `voiceCallEngine.playNext` |
| تشويه صوت الهاتف | معادلة فك µ-law كانت تُسقط `(BIAS << exponent)` | `engine/audio.js:decodeMulaw` |
| المقاطعة تعتمد على العميل فقط | لا إلغاء على الخادم لتيار التوليد | `api/engine/turn.js` |

## 2. البنية بعد التعديل

```
Browser (mic مستمر)                      Phone (SIP → Asterisk → media)
        │  Web Speech / نص                      │  µ-law 8k frames
        ▼                                       ▼
POST /api/engine/stream  (NDJSON)      TelephonyMediaSession
        │                                (VAD → نص → نفس المحرك)
        ▼
runTurn()  ──  SessionsRegistry (عزل مستأجر/جلسة، TTL)
   │  Groq SSE (stream_tokens) → SentenceAssembler (≤180 حرف)
   │  → ChunkedTtsPipeline (ترتيب + prefetch + إلغاء)
   ▼
Orpheus Arabic Saudi (Groq)  ← الافتراضي، أصوات: Abdullah, Fahad, Sultan, Lulwa, Noura, Aisha
```

- **حالات صريحة**: `engine/realtime/states.js` — IDLE, LISTENING, PROCESSING, THINKING,
  SPEAKING, INTERRUPTED, TOOL_EXECUTING, RECONNECTING, ENDED, ERROR، مع رفض
  الانتقالات غير المسموحة وتسجيلها.
- **المقاطعة**: انقطاع طلب المتصفح أو `interrupt` صريح → إلغاء AbortController،
  `pipeline.cancel()`، إسقاط كل نتيجة لاحقة (generation id)، اقتطاع سجل الوكيل إلى
  ما نُطق فعلاً، ثم LISTENING.
- **Orpheus**: لم يُستبدل ولم يُخفَّض. التقسيم إلى مقاطع ≤180 حرفاً (هامش تحت 200)
  هو ما يجعل «أول صوت» يبدأ أثناء التوليد. ليس بثاً صوتياً أصلياً — بل تركيب مقسّم.
- **Cartesia / Deepgram**: محوّلات جاهزة خلف نفس الواجهات، لا تُستخدم افتراضياً
  ولا تُفعّل بلا مفتاح.

## 3. الإعداد

انسخ `.env.example` إلى `.env` واملأ: `GROQ_API_KEY` (LLM + Orpheus)، و
`DEEPGRAM_API_KEY` للبثّي، و`SUPABASE_SERVICE_ROLE_KEY` لدوال الخادم.
لا يوضع أي مفتاح في كود الواجهة.

## 4. التشغيل المحلي

```bash
npm run dev:api   # دوال api/** — المنفذ 3001
npm run dev       # Vite — المنفذ 3000 (يمرّر /api)
npm run build
node --import ./engine/__tests__/setup-env.mjs --test engine/__tests__/*.test.mjs
```

## 5. ما لم يُختبر حيّاً (بصراحة)

- **Groq/Orpheus حيّاً**: `ai_providers` فارغ ولا يوجد `GROQ_API_KEY` في هذه البيئة،
  فالمسار يعمل بمزوّد محلي. اختبارات البث تستخدم SSE وهمياً بنفس صيغة Groq.
- **Deepgram/Cartesia حيّاً**: بلا مفاتيح — الاختبارات بمقبس وWebSocket وهميين.
- **Asterisk/ARI**: لا PBX في البيئة؛ `TelephonyMediaSession` مُختبر بالإطارات
  والترميز، لكن ربط ARI نفسه يبقى كما كان (`SimulatedARIAdapter`).
- **المتصفح**: STT ما زال Web Speech في المتصفح (مفتاح Deepgram يجب أن يبقى في
  الخادم، ولا يوجد WebSocket خادم على Vercel). الصوت والفواصل والمقاطعة تعمل عبر
  مسار البث.
