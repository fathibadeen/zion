/**
 * المسار العام للويدجت (بلا مصادقة — يعمل من موقع العميل).
 * GET  /api/widget/public?token=...  → إعدادات الويدجت والوكيل (بلا أسرار) + التحقق من Origin
 * POST /api/widget/public           → بدء جلسة مكالمة/دورة/إنهاء عبر نفس محرك المنصة.
 * المصدر واحد: CallSession (نفس محرك STT/LLM/TTS والمزودين المهيّأين فعلياً).
 */
import supabase from '../db-client.js';
import { CallSession } from '../../engine/session.js';
import { splitIntoSentences } from '../../engine/chunker.js';
import { COST_RATES } from '../../engine/index.js';
import { realtimeRegistry } from '../../engine/realtime/session.js';
import { runTurn } from '../../engine/realtime/turn.js';
import { isLikelyEcho } from '../../engine/echo-guard.js';
import { enforceRateLimit } from '../../engine/api-rate-limit.js';
import { assertCallAllowed } from '../../engine/usage-limits.js';
import { runLiveWorkflowTurn, triggerForCallSource } from '../../engine/workflow-runtime.js';
import { ORPHEUS_SA_VOICES, DEFAULT_VOICE } from '../../engine/providers/tts.js';
import { getPlatformProvider } from '../../engine/providers/platform-providers.js';
import { transcribeUtterance, handleLiveSttAction, liveSttAvailable } from '../../engine/stt-live.js';
import { warmTtsProvider } from '../../engine/voice-warmup.js';
import { AccessToken } from 'livekit-server-sdk';
import { startAgent, stopAgent, sendAgentText, livekitConfig, agentRuntimeAvailable } from '../../engine/livekit-room.js';

function cors(res, origin) {
  res.setHeader('Access-Control-Allow-Origin', origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  return res;
}

/*
 * كاش رمز الويدجت: كل طلب في مكالمة واحدة (فتح جلسة STT + إطار كل 100ms +
 * دورة + إنهاء) كان يستعلم Supabase أولاً. قياس حي: 145ms لكل إطار منفردًا،
 * وهي تُضاف مباشرة إلى زمن «توقف الكلام → رد». الكاش 20 ثانية (لا تعطيل
 * فوري للويدجت يتأخر أكثر من ذلك).
 */
const TOKEN_CACHE_TTL_MS = 20_000;
const TOKEN_CACHE_MAX = 300;
const tokenCache = new Map();

async function fetchByToken(token) {
  const { data } = await supabase
    .from('whatsapp_channels')
    .select('*')
    .eq('verify_token', String(token))
    .eq('provider', 'website')
    .maybeSingle();
  return data || null;
}

async function findByToken(token) {
  if (!token) return null;
  const key = String(token);
  const hit = tokenCache.get(key);
  if (hit && Date.now() - hit.at < TOKEN_CACHE_TTL_MS) return hit.row;
  const row = await fetchByToken(key);
  if (row) {
    tokenCache.set(key, { row, at: Date.now() });
    if (tokenCache.size > TOKEN_CACHE_MAX) tokenCache.delete(tokenCache.keys().next().value);
  }
  return row;
}

function originAllowed(channel, origin) {
  const allowed = (channel.settings && channel.settings.allowed_origins) || ['*'];
  if (allowed.includes('*')) return true;
  if (!origin) return false;
  return allowed.some((a) => String(a).toLowerCase() === String(origin).toLowerCase());
}

export default async function handler(req, res) {
  const origin = req.headers.origin;
  if (req.method === 'OPTIONS') {
    cors(res, '*' === origin ? '*' : '*');
    return res.status(204).end();
  }

  try {
    const q = req.query || {};
    const token = q.token || (req.body && req.body.token);
    const channel = await findByToken(token);
    if (!channel) return res.status(404).json({ error: 'رمز الويدجت غير صالح' });
    if (channel.ai_enabled === false) return res.status(403).json({ error: 'الويدجت معطّل حالياً من قبل الشركة' });
    if (!originAllowed(channel, origin)) return res.status(403).json({ error: 'النطاق غير مصرّح لهذا الويدجت' });
    cors(res, origin || '*');

    // حدّ عام للزوار: يمنع استهلاك حصة STT/TTS أو تخمين الرمز بلا سقف
    enforceRateLimit(req, { scope: 'widget-public', identity: channel.id, limit: 120, windowMs: 60_000 });

    const orgId = channel.organization_id;

    /* GET: إعدادات عامة بلا أسرار */
    if (req.method === 'GET') {
      const { data: agent } = channel.assigned_agent_id
        ? await supabase.from('agents').select('id, name, greeting, voice_id, dialect, status').eq('id', channel.assigned_agent_id).maybeSingle()
        : { data: null };
      if (!agent || agent.status !== 'published') {
        return res.status(409).json({ error: 'لا يوجد وكيل منشور مرتبط بالويدجت — اطلب من الشركة نشر وكيل وربطه' });
      }
      return res.status(200).json({
        ok: true,
        agent: { name: agent.name, greeting: agent.greeting, voice_id: agent.voice_id, dialect: agent.dialect },
        welcome_message: (channel.settings && channel.settings.welcome_message) || 'مرحباً! اضغط للاتصال بوكيلنا الصوتي.',
        theme: (channel.settings && channel.settings.theme) || { primary: '#10B981', dark: true },
        engine: { stt: liveSttAvailable() ? 'deepgram-stream' : 'browser', tts: 'server', llm: 'server', livekit: agentRuntimeAvailable() },
      });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'الطريقة غير مدعومة' });

    const body = req.body || {};
    const action = body.action;

    /*
     * مكالمة الويدجت عبر LiveKit WebRTC — المسار الافتراضي الآن.
     * الخادم يصدر رمز الغرفة ويشغّل الوكيل الصوتي (نفس محرك STT/LLM/TTS)،
     * والمتصفح يبث الميكروفون مباشرة. الرمز لا يكشف أي مفتاح.
     */
    if (action === 'livekit') {
      await assertCallAllowed(orgId);
      const { data: agent } = channel.assigned_agent_id
        ? await supabase.from('agents').select('*').eq('id', channel.assigned_agent_id).maybeSingle()
        : { data: null };
      if (!agent || agent.status !== 'published') {
        return res.status(409).json({ error: 'لا يوجد وكيل منشور مرتبط بالويدجت — اطلب من الشركة نشر وكيل وربطه' });
      }
      const cfg = livekitConfig();
      if (!cfg) return res.status(503).json({ error: 'الخدمة الصوتية المباشرة غير مهيّأة حالياً', code: 'voice_agent_unavailable', retryable: true });
      if (!agentRuntimeAvailable()) {
        return res.status(503).json({ error: 'المكالمة الصوتية المباشرة غير متاحة مؤقتاً على هذا الخادم. استخدم المحادثة النصية أو أعد المحاولة لاحقاً.', code: 'voice_agent_unavailable', retryable: true });
      }
      const visitor = String(body.visitor || 'guest').slice(0, 16).replace(/[^\w-]/g, '') || 'guest';
      const identity = `visitor-${visitor}-${Math.random().toString(36).slice(2, 8)}`;
      const roomName = `widget-${orgId}-${String(agent.id).slice(0, 8)}-${Math.random().toString(36).slice(2, 8)}`;
      const at = new AccessToken(cfg.apiKey, cfg.apiSecret, { identity, name: 'زائر الموقع', ttl: '2h' });
      at.addGrant({ room: roomName, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true });
      const jwt = await at.toJwt();
      const started = await startAgent({
        roomName,
        agentId: agent.id,
        organizationId: orgId,
        identity,
        source: 'website_widget',
        log: true,
      });
      return res.status(201).json({
        ok: true,
        url: cfg.url,
        token: jwt,
        room_name: roomName,
        call_id: started.callId || null,
        greeting: String(agent.greeting || '').trim(),
        agent: { name: agent.name, voice_id: agent.voice_id, dialect: agent.dialect },
      });
    }

    if (action === 'livekit_stop') {
      const roomName = String(body.room_name || '');
      if (!roomName.startsWith(`widget-${orgId}-`)) return res.status(403).json({ error: 'غرفة غير مصرّح بها' });
      const result = await stopAgent(roomName);
      return res.status(200).json({ ok: true, ...result });
    }

    /* نص مكتوب من زائر الموقع — يُعالج في الوكيل الصوتي نفسه */
    if (action === 'livekit_text') {
      const roomName = String(body.room_name || '');
      if (!roomName.startsWith(`widget-${orgId}-`)) return res.status(403).json({ error: 'غرفة غير مصرّح بها' });
      const text = String(body.text || '').trim().slice(0, 800);
      if (!text) return res.status(400).json({ error: 'لا يوجد نص' });
      await assertCallAllowed(orgId);
      const ok = await sendAgentText(roomName, text);
      return res.status(ok ? 200 : 404).json({ ok, error: ok ? undefined : 'المكالمة غير نشطة' });
    }

    /* نصوص المحادثة (للترجمة المكتوبة في الويدجت) — مقصورة على مكالمات نفس الشركة */
    if (action === 'livekit_transcripts') {
      const callId = String(body.call_id || '').trim();
      if (!callId) return res.status(400).json({ error: 'call_id مطلوب' });
      const { data: call } = await supabase.from('calls').select('id').eq('id', callId).eq('organization_id', orgId).maybeSingle();
      if (!call) return res.status(404).json({ error: 'المكالمة غير موجودة' });
      const { data: rows } = await supabase
        .from('transcripts')
        .select('id, speaker, content, created_at')
        .eq('call_id', callId)
        .order('created_at', { ascending: true })
        .limit(200);
      return res.status(200).json({ ok: true, transcripts: rows || [] });
    }

    /*
     * بث STT حي (Deepgram Nova-3) — يُقلّل زمن «توقّف الكلام → النص» إلى
     * ~300ms بدل انتظار مؤقّت الصمت 750ms في المتصفح. نفس رمز الويدجت.
     */
    const live = await handleLiveSttAction(String(action || ''), body);
    if (live) {
      if (live.status >= 400) console.error('[widget] stt-live', action, live.body && live.body.error);
      return res.status(live.status).json(live.body);
    }

    /*
     * تحويل مقطع صوتي إلى نص عبر الخادم — Deepgram REST أولًا ثم Groq Whisper
     * (نفس السلوك السابق حين لا يوجد مفتاح Deepgram). لا مفتاح مزود للعميل.
     */
    if (action === 'stt') {
      const audioBase64 = String(body.audio_base64 || '');
      if (!audioBase64) return res.status(400).json({ error: 'مقطع صوتي مطلوب' });
      const pcm = Buffer.from(audioBase64, 'base64');
      if (pcm.length > 8 * 1024 * 1024) return res.status(413).json({ error: 'المقطع الصوتي كبير جداً' });
      if (pcm.length < 6400) return res.status(200).json({ ok: true, text: '', reason: 'too_short' });
      const stt = await getPlatformProvider('stt');
      if (!stt.apiKey && !process.env.GROQ_API_KEY && !process.env.DEEPGRAM_API_KEY) {
        return res.status(503).json({ error: 'مزود التعرف على الكلام غير مهيأ' });
      }
      try {
        const result = await transcribeUtterance(pcm, {
          sampleRate: Number(body.sample_rate) || 48000,
          language: 'ar',
          sttSettings: { apiKey: stt.apiKey, model: stt.model },
        });
        return res.status(200).json({
          ok: true,
          text: result.text,
          confidence: result.confidence,
          provider: result.provider,
          model: result.model,
          fallback: Boolean(result.fallback),
        });
      } catch (err) {
        return res.status(502).json({ error: String((err && err.message) || err).slice(0, 160) });
      }
    }

    /* بدء الجلسة — نفس مسار اختبار المتصفح (سجل مكالمة حقيقي) */
    if (action === 'start') {
      await assertCallAllowed(orgId);
      const { data: agent } = channel.assigned_agent_id
        ? await supabase.from('agents').select('*').eq('id', channel.assigned_agent_id).maybeSingle()
        : { data: null };
      if (!agent || agent.status !== 'published') throw new Error('لا يوجد وكيل منشور مرتبط');
      const sessionId = `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const now = new Date().toISOString();
      const { data: call, error } = await supabase
        .from('calls')
        .insert({
          organization_id: orgId,
          agent_id: agent.id,
          provider_call_id: `web_${Math.random().toString(36).slice(2, 10)}`,
          session_id: sessionId,
          caller_number: `WEB-${String(body.visitor || 'visitor').slice(0, 18)}`,
          destination_number: 'website-widget',
          direction: 'inbound',
          source: 'website_widget',
          status: 'active',
          started_at: now,
          answered_at: now,
          session_state: { generation_id: 1, cancelled_generations: [] },
        })
        .select()
        .single();
      if (error) throw new Error('تعذر إنشاء الجلسة: ' + error.message);
      const greeting = (agent.greeting || 'هلا وغلا فيك، كيف أقدر خدمك؟').trim();
      // تسخين مزود الصوت بالتوازي مع التجهيز — أول عبارة لا تدفع TLS/تهيئة النموذج
      void warmTtsProvider(agent.voice_id);
      // جهّز جلسة المحرك الآن (بالتوازي مع كتابة الترحيب) — أول دورة تبدأ فورًا
      const rt = realtimeRegistry.open({ organizationId: orgId, conversationId: call.id, agentId: agent.id, channel: 'browser' });
      const sessionPrep = CallSession.load({ organizationId: orgId, callId: call.id })
        .then((loaded) => { rt.callSession = loaded; return loaded; })
        .catch((err) => { console.error('[widget] session preload:', err.message); return null; });
      const logStart = (p) => p.then((r) => { if (r && r.error) console.error('[widget] start logging:', r.error.message); }, (e) => console.error('[widget] start logging:', e.message));
      // كل كتابات البدء بالتوازي مع تحميل الجلسة: كانت متسلسلة (أحداث ← ترحيب ←
      // استهلاك ← تحميل) فتؤخّر أول صوت. صف الترحيب نُعيد معرّفه إلى الجلسة
      // المحمّلة كي لا يستعلم حارس الصدى عن آخر نص للوكيل في أول دورة.
      const [greetingRow, , , loaded] = await Promise.all([
        supabase.from('transcripts').insert({ call_id: call.id, organization_id: orgId, speaker: 'agent', content: greeting, starts_at: 0 }).select('id').single(),
        logStart(supabase.from('call_events').insert([
          { call_id: call.id, organization_id: orgId, event_type: 'channel.answered', sequence: 1, payload: { source: 'website_widget', via: 'WebSocket (browser mic)' } },
          { call_id: call.id, organization_id: orgId, event_type: 'engine.session_started', sequence: 2, payload: { session_id: sessionId, agent: agent.name, channel: 'website_widget', voice: agent.voice_id } },
          { call_id: call.id, organization_id: orgId, event_type: 'browser.stt_active', sequence: 3, payload: { provider: 'web-speech-api', note: 'التعرف على الكلام في المتصفح ثم المعالجة في المحرك' } },
        ])),
        logStart(supabase.from('usage_records').insert({
          organization_id: orgId, call_id: call.id, agent_id: agent.id, provider: 'groq-preview',
          usage_type: 'tts_characters', quantity: greeting.length, unit: 'character',
          estimated_cost: Number((greeting.length * COST_RATES.tts_per_character).toFixed(6)),
        })),
        sessionPrep,
      ]);
      const greetingTranscriptId = (greetingRow && greetingRow.data && greetingRow.data.id) || null;
      if (loaded && greetingTranscriptId) {
        loaded.lastAgentTranscriptId = greetingTranscriptId;
        loaded.lastAgentTranscriptContent = greeting;
      }
      realtimeRegistry.sweep();
      return res.status(201).json({ call_id: call.id, realtime_session_id: rt.sessionId, session_id: sessionId, greeting, greeting_transcript_id: greetingTranscriptId, chunks: splitIntoSentences(greeting, 200), generation_id: 1, agent: { name: agent.name, voice_id: agent.voice_id, dialect: agent.dialect } });
    }

    /*
     * دورة متدفقة (NDJSON): أول جملة تُنطَق فور اكتمالها بدل انتظار الرد كامل.
     * نفس محرك الجلسة والوكيل — لا مسار موازٍ ولا مزود آخر.
     */
    if (action === 'stream') {
      if (!body.call_id) return res.status(400).json({ error: 'معرّف الجلسة مطلوب' });
      const utterance = String(body.utterance || '').trim();
      if (!utterance) return res.status(400).json({ error: 'لا يوجد كلام لمعالجته' });
      // فرض حصة الخطة على كل دورة متدفقة
      await assertCallAllowed(orgId);
      let rt = body.realtime_session_id ? realtimeRegistry.get(String(body.realtime_session_id), orgId) : null;
      if (!rt) {
        rt = realtimeRegistry.open({
          organizationId: orgId,
          conversationId: body.call_id,
          agentId: channel.assigned_agent_id,
          channel: 'browser',
        });
      } else {
        rt.touch();
      }
      realtimeRegistry.sweep();
      if (body.interrupt) { try { rt.interrupt('widget_interrupt'); } catch { /* ok */ } }

      // جلسة المحرك تُعاد استخدامها بين الدورات: تحميل CallSession (9+ استعلامات)
      // في كل دورة كان يضيف ثواني قبل أول صوت. نفس المكالمة فقط، وإلا تُحمَّل من جديد.
      let call = rt.callSession && rt.callSession.call && rt.callSession.call.id === body.call_id ? rt.callSession : null;
      if (!call) {
        const { data: callRow } = await supabase.from('calls').select('id').eq('id', body.call_id).eq('organization_id', orgId).maybeSingle();
        if (!callRow) return res.status(404).json({ error: 'الجلسة غير موجودة' });
        try {
          call = await CallSession.load({ organizationId: orgId, callId: body.call_id });
        } catch (err) {
          return res.status(409).json({ error: String(err.message || err).slice(0, 160) });
        }
        rt.callSession = call;
      }

      const requestedVoice = body.voice_id || call.agent.voice_id;
      const voice = ORPHEUS_SA_VOICES.some((v) => v.id === requestedVoice) ? requestedVoice : DEFAULT_VOICE;
      // العميل الجديد يطلب PCM16 جاهزاً: بلا فك WAV ولا تضخّم base64 للـWAV في كل مقطع
      const wantPcm = body.audio_format === 'pcm16';

      // حارس الصدى وتاريخ المحادثة مستقلان → جلب واحد متوازٍ بدل استعلامين متتاليين.
      // الذاكرة تكفي لآخر نص للوكيل بعد أول دورة، والاستعلام احتياط عند فقد الجلسة.
      const [lastAgent, history] = await Promise.all([
        call.lastAgentTranscriptRow(),
        call.getHistory(12, { excludeLastAgent: true }),
      ]);

      // طبقة حماية خادمية: جملة مطابقة لما نطقه الوكيل قبل لحظات = صدى ميكروفون.
      // العميل يمنعها أساساً (نصف-مزدوج)؛ هذا يحمي العملاء القدامى والمتصفحات
      // التي تُسلّم نتائج STT متأخرة بعد إيقاف التعرف.
      if (isLikelyEcho(utterance, [lastAgent && lastAgent.content])) {
        res.status(200);
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store, no-transform');
        if (typeof res.flushHeaders === 'function') res.flushHeaders();
        const sendEcho = (ev) => { try { res.write(JSON.stringify(ev) + '\n'); } catch { /* مقبس مغلق */ } };
        sendEcho({ type: 'session', realtime_session_id: rt.sessionId, state: rt.state.state, channel: 'website_widget', voice });
        sendEcho({ type: 'echo_ignored', text: utterance.slice(0, 240) });
        sendEcho({ type: 'done', reply: '', echo_ignored: true, generation_id: rt.activeGenerationId });
        await call.addEvent('stt.echo_ignored', { source: 'website_widget', chars: utterance.length });
        if (!res.writableEnded) res.end();
        return;
      }

      // سير العمل الحيّ: مسار نشط يطابق الودجت → رد حتمي يُنطق بلا LLM
      let workflowHandled = null;
      try {
        workflowHandled = await runLiveWorkflowTurn({
          organizationId: orgId,
          agentId: call.agent?.id || channel.assigned_agent_id || null,
          trigger: triggerForCallSource('website_widget'),
          text: utterance,
          context: { call_id: body.call_id, channel: 'website_widget' },
          callId: body.call_id,
        });
      } catch (wfErr) {
        console.error('[widget] workflow:', wfErr && wfErr.message);
      }
      let workflowTool = null;
      if (workflowHandled && workflowHandled.handled && workflowHandled.reply) {
        await call.addEvent('workflow.executed', {
          workflow_id: workflowHandled.workflow_id,
          workflow_name: workflowHandled.workflow_name,
          status: workflowHandled.status,
          run_id: workflowHandled.run_id || null,
          transferred: Boolean(workflowHandled.transferred),
          waited_for: workflowHandled.waiting_for || null,
        });
        if (workflowHandled.transferred) await call.persistCall({ transfer_requested: true });
        const wfReply = workflowHandled.reply;
        workflowTool = { name: 'workflow', patienceMs: 1000, run: async () => ({ ok: true, speech: wfReply }) };
      }

      // تاريخ المحادثة مطلوب قبل التوليد؛ أما الكتابة في السجل فليست شرطاً لبدء الصوت.
      // انتظارها كان يضيف ~1.9s مقاسة قبل أول حرف من الرد (اختبار حي).
      void Promise.all([
        call.addTranscript('caller', utterance, { sttProvider: call.stt.name }),
        call.addEvent('stt.completed', {
          provider: call.stt.name, model: call.stt.model,
          source: body.stt_source || 'website-widget', language: 'ar-SA',
        }),
        call.addEvent('engine.stream_opened', {
          realtime_session_id: rt.sessionId, channel: 'website_widget', state: rt.state.state,
        }),
      ]).catch((err) => console.error('[widget] logging:', err.message));

      res.status(200);
      res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-transform');
      res.setHeader('X-Accel-Buffering', 'no');
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      const send = (ev) => { try { res.write(JSON.stringify(ev) + '\n'); } catch { /* مقبس مغلق */ } };
      send({ type: 'session', realtime_session_id: rt.sessionId, state: rt.state.state, channel: 'website_widget', voice });

      let gone = false;
      res.on('close', () => {
        if (!res.writableEnded) { gone = true; try { rt.interrupt('widget_disconnected'); } catch { /* ok */ } }
      });

      let spoken = '';
      let audioBytes = 0;
      let interrupted = false;
      let doneEvent = null;
      try {
        for await (const event of runTurn({
          session: rt,
          callerText: utterance,
          llm: call.llm,
          tts: call.tts,
          systemPrompt: call.systemPrompt,
          history,
          agent: call.agent,
          knowledge: call.knowledge,
          voice,
          tool: workflowTool,
        })) {
          if (gone) break;
          if (event.type === 'audio') {
            spoken += (spoken ? ' ' : '') + event.text;
            if (event.audio) audioBytes += event.audio.length;
            const usePcm = wantPcm && event.pcm && event.pcm.length;
            send({
              type: 'audio',
              index: event.index,
              text: event.text,
              format: usePcm ? 'pcm16' : event.format,
              mode: event.mode,
              sample_rate: usePcm ? event.sample_rate : null,
              generation_id: event.generation_id,
              first_audio_ms: event.first_audio_ms,
              audio_base64: usePcm
                ? Buffer.from(event.pcm).toString('base64')
                : (event.audio ? Buffer.from(event.audio).toString('base64') : null),
              error: event.error,
            });
            continue;
          }
          if (event.type === 'interrupted') interrupted = true;
          if (event.type === 'done') doneEvent = event;
          send(event);
        }
      } catch (err) {
        send({ type: 'error', message: String((err && err.message) || err).slice(0, 200) });
      } finally {
        await call.addTranscript('agent', interrupted ? spoken : (doneEvent && doneEvent.reply) || spoken, {});
        if (spoken) {
          await call.recordUsage({
            usageType: 'tts_characters',
            quantity: spoken.length,
            provider: call.tts.name,
            cost: spoken.length * COST_RATES.tts_per_character,
          });
        }
        await call.addEvent(interrupted ? 'response.interrupted' : 'response.completed', {
          realtime_session_id: rt.sessionId,
          generation_id: rt.activeGenerationId,
          spoken_chars: spoken.length,
          audio_bytes: audioBytes,
          client_disconnected: gone,
          metrics: rt.metrics.snapshot(),
        });
        if (!res.writableEnded) res.end();
      }
      return;
    }

    /* دورة محادثة دفعية (احتياطي للعملاء القدامى) — نفس CallSession */
    if (action === 'turn') {
      if (!body.call_id) return res.status(400).json({ error: 'معرّف الجلسة مطلوب' });
      const { data: call } = await supabase.from('calls').select('id, organization_id').eq('id', body.call_id).eq('organization_id', orgId).maybeSingle();
      if (!call) return res.status(404).json({ error: 'الجلسة غير موجودة' });
      await assertCallAllowed(orgId);
      const session = await CallSession.load({ organizationId: orgId, callId: body.call_id });
      const result = await session.handleCallerUtterance({
        text: String(body.utterance || '').trim(),
        interrupted: Boolean(body.interrupted),
        sttSource: 'website-widget',
        speechDurationMs: Number(body.speech_duration_ms) || 0,
        energy: Number(body.energy) || 0,
        isFinal: body.is_final !== false,
        noiseFloor: Number(body.noise_floor) || 0.006,
      });
      return res.status(200).json(result);
    }

    /* إنهاء */
    if (action === 'end') {
      let session;
      try {
        session = await CallSession.load({ organizationId: orgId, callId: body.call_id });
      } catch (err) {
        realtimeRegistry.endByConversation(body.call_id, orgId, 'call_ended');
        return res.status(200).json({ ok: true, already_ended: true });
      }
      const summary = await session.endCall({ outcome: body.outcome === 'resolved' ? 'resolved' : 'answered', hangupCause: 'website_widget' });
      realtimeRegistry.endByConversation(body.call_id, orgId, 'call_ended');
      return res.status(200).json({ ok: true, ...summary });
    }

    return res.status(400).json({ error: 'إجراء غير معروف' });
  } catch (err) {
    const status = err && err.statusCode ? err.statusCode : 500;
    if (err && err.retryAfter) res.setHeader('Retry-After', String(err.retryAfter));
    if (status === 402 && err.quota) {
      return res.status(402).json({ error: String(err.message), code: err.code || 'plan_limit', quota: err.quota });
    }
    if (status >= 500) console.error('[widget]', err);
    return res.status(status).json({ error: String((err && err.message) || err).slice(0, 200), code: err && err.code });
  }
}
