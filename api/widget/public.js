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
import { ORPHEUS_SA_VOICES, DEFAULT_VOICE } from '../../engine/providers/tts.js';

function cors(res, origin) {
  res.setHeader('Access-Control-Allow-Origin', origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  return res;
}

async function findByToken(token) {
  if (!token) return null;
  const { data } = await supabase
    .from('whatsapp_channels')
    .select('*')
    .eq('verify_token', String(token))
    .eq('provider', 'website')
    .maybeSingle();
  return data || null;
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
        engine: { stt: 'browser', tts: 'server', llm: 'server' },
      });
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'الطريقة غير مدعومة' });

    const body = req.body || {};
    const action = body.action;

    /* بدء الجلسة — نفس مسار اختبار المتصفح (سجل مكالمة حقيقي) */
    if (action === 'start') {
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
      // جهّز جلسة المحرك الآن (بالتوازي مع كتابة الترحيب) — أول دورة تبدأ فورًا
      const rt = realtimeRegistry.open({ organizationId: orgId, conversationId: call.id, agentId: agent.id, channel: 'browser' });
      const sessionPrep = CallSession.load({ organizationId: orgId, callId: call.id })
        .then((loaded) => { rt.callSession = loaded; return loaded; })
        .catch((err) => { console.error('[widget] session preload:', err.message); return null; });
      await supabase.from('call_events').insert([
        { call_id: call.id, organization_id: orgId, event_type: 'channel.answered', sequence: 1, payload: { source: 'website_widget', via: 'WebSocket (browser mic)' } },
        { call_id: call.id, organization_id: orgId, event_type: 'engine.session_started', sequence: 2, payload: { session_id: sessionId, agent: agent.name, channel: 'website_widget', voice: agent.voice_id } },
        { call_id: call.id, organization_id: orgId, event_type: 'browser.stt_active', sequence: 3, payload: { provider: 'web-speech-api', note: 'التعرف على الكلام في المتصفح ثم المعالجة في المحرك' } },
      ]);
      await supabase.from('transcripts').insert({ call_id: call.id, organization_id: orgId, speaker: 'agent', content: greeting, starts_at: 0 });
      await supabase.from('usage_records').insert({
        organization_id: orgId, call_id: call.id, agent_id: agent.id, provider: 'groq-preview',
        usage_type: 'tts_characters', quantity: greeting.length, unit: 'character',
        estimated_cost: Number((greeting.length * COST_RATES.tts_per_character).toFixed(6)),
      });
      await sessionPrep;
      realtimeRegistry.sweep();
      return res.status(201).json({ call_id: call.id, realtime_session_id: rt.sessionId, session_id: sessionId, greeting, chunks: splitIntoSentences(greeting, 200), generation_id: 1, agent: { name: agent.name, voice_id: agent.voice_id, dialect: agent.dialect } });
    }

    /*
     * دورة متدفقة (NDJSON): أول جملة تُنطَق فور اكتمالها بدل انتظار الرد كامل.
     * نفس محرك الجلسة والوكيل — لا مسار موازٍ ولا مزود آخر.
     */
    if (action === 'stream') {
      if (!body.call_id) return res.status(400).json({ error: 'معرّف الجلسة مطلوب' });
      const utterance = String(body.utterance || '').trim();
      if (!utterance) return res.status(400).json({ error: 'لا يوجد كلام لمعالجته' });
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
      // الاستعلامات الثلاثة بالتوازي — لا تُسلسل قبل بدء التوليد
      const [history] = await Promise.all([
        call.getHistory(12, { excludeLastAgent: true }),
        call.addTranscript('caller', utterance, { sttProvider: call.stt.name }),
        call.addEvent('stt.completed', {
          provider: call.stt.name, model: call.stt.model,
          source: body.stt_source || 'website-widget', language: 'ar-SA',
        }),
      ]);
      await call.addEvent('engine.stream_opened', {
        realtime_session_id: rt.sessionId, channel: 'website_widget', state: rt.state.state,
      });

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
        })) {
          if (gone) break;
          if (event.type === 'audio') {
            spoken += (spoken ? ' ' : '') + event.text;
            if (event.audio) audioBytes += event.audio.length;
            send({
              type: 'audio',
              index: event.index,
              text: event.text,
              format: event.format,
              mode: event.mode,
              generation_id: event.generation_id,
              first_audio_ms: event.first_audio_ms,
              audio_base64: event.audio ? Buffer.from(event.audio).toString('base64') : null,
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
    console.error('[widget]', err);
    return res.status(500).json({ error: String(err.message || err).slice(0, 200) });
  }
}
