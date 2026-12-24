/**
 * بدء جلسة اختبار الوكيل من المتصفح — ينشئ مكالمة حقيقية في قاعدة البيانات
 * ويمر عبر نفس مسار المحرك (بداية من الترحيب) ويسجّل الأحداث والاستهلاك.
 */
import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../../engine/api-helpers.js';
import supabase from '../db-client.js';
import { splitIntoSentences } from '../../engine/chunker.js';
import { describeEngine, resolveEngineStatus, COST_RATES } from '../../engine/index.js';
import { loadKnowledge } from '../../engine/knowledge.js';
import { buildSystemPrompt } from '../../engine/conversation.js';
import { CallSession } from '../../engine/session.js';
import { realtimeRegistry } from '../../engine/realtime/session.js';
import { warmTtsProvider } from '../../engine/voice-warmup.js';
import { assertCallAllowed } from '../../engine/usage-limits.js';

export default withApi(async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'استخدم POST لبدء جلسة' });
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);

  const { agent_id, caller_name } = req.body || {};
  if (!agent_id) throw new ApiError(400, 'معرّف الوكيل مطلوب');

  const { data: agent, error: agentError } = await supabase
    .from('agents')
    .select('*')
    .eq('id', agent_id)
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (agentError) throw new ApiError(500, agentError.message);
  if (!agent) throw new ApiError(404, 'الوكيل غير موجود في هذه الشركة');

  // فرض حصة الخطة قبل إنشاء أي جلسة مكالمة جديدة
  await assertCallAllowed(organizationId);

  const knowledge = await loadKnowledge(organizationId, agent_id);
  const sessionId = `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const now = new Date().toISOString();

  const { data: call, error: callError } = await supabase
    .from('calls')
    .insert({
      organization_id: organizationId,
      agent_id: agent.id,
      provider_call_id: `test_${Math.random().toString(36).slice(2, 10)}`,
      session_id: sessionId,
      caller_number: caller_name ? `TEST-${String(caller_name).slice(0, 18)}` : 'TEST-BROWSER',
      destination_number: 'browser-test',
      direction: 'inbound',
      source: 'browser_test',
      status: 'active',
      started_at: now,
      answered_at: now,
      session_state: { generation_id: 1, cancelled_generations: [] },
    })
    .select()
    .single();
  if (callError) throw new ApiError(500, 'تعذر إنشاء الجلسة: ' + callError.message);

  const greeting = (agent.greeting || 'هلا وغلا فيك، كيف أقدر خدمك؟').trim();
  const chunks = splitIntoSentences(greeting, 200);
  // تسخين مزود الصوت بالتوازي مع كتابة الجلسة — يقصّر أول صوت بمقدار التهيئة الباردة
  void warmTtsProvider(agent.voice_id);

  // جهّز جلسة المحرك الآن (بالتوازي مع كتابة الترحيب) — أول دورة لا تنتظر تحميلها
  const rt = realtimeRegistry.open({ organizationId, conversationId: call.id, agentId: agent.id, channel: 'browser' });
  const sessionPrep = CallSession.load({ organizationId, callId: call.id })
    .then((loaded) => { rt.callSession = loaded; return loaded; })
    .catch((err) => { console.error('[engine:session] preload:', err.message); return null; });

  const events = [
    { event_type: 'channel.answered', payload: { source: 'browser_test', via: 'WebRTC (اختبار متصفح)' } },
    { event_type: 'engine.session_started', payload: { session_id: sessionId, agent: agent.name, voice: agent.voice_id, dialect: agent.dialect } },
    { event_type: 'telephony.external_media', payload: { format: 'slin16', sample_rate: 16000, transport: 'websocket' } },
    { event_type: 'vad.started', payload: { provider: 'silero', silence_timeout_ms: 700 } },
    { event_type: 'tts.queued', payload: { voice: agent.voice_id, sentences: chunks.length, generation_id: 1, note: 'تشغيل على مستوى الجملة' } },
    { event_type: 'playback.started', payload: { generation_id: 1, sentence: chunks[0] || greeting, index: 0 } },
  ];
  const logStart = (p) => p.then((r) => { if (r && r.error) console.error('[engine:session] start logging:', r.error.message); }, (e) => console.error('[engine:session] start logging:', e.message));
  // الكتابات الثلاث وحالة المحرك وتحميل الجلسة كلها مستقلة: جولة واحدة متوازية
  // بدل ست رحلات متتالية، فلا يتأخر أول صوت بسبب سجلات لا يحتاجها التوليد.
  const [greetingRow, engineStatus, , , loaded] = await Promise.all([
    supabase.from('transcripts').insert({
      call_id: call.id,
      organization_id: organizationId,
      speaker: 'agent',
      content: greeting,
      starts_at: 0,
    }).select('id').single(),
    resolveEngineStatus(),
    logStart(supabase.from('call_events').insert(events.map((e, i) => ({
      call_id: call.id,
      organization_id: organizationId,
      event_type: e.event_type,
      sequence: i + 1,
      payload: e.payload,
    })))),
    logStart(supabase.from('usage_records').insert({
      organization_id: organizationId,
      call_id: call.id,
      agent_id: agent.id,
      provider: 'groq-preview',
      usage_type: 'tts_characters',
      quantity: greeting.length,
      unit: 'character',
      estimated_cost: Number((greeting.length * COST_RATES.tts_per_character).toFixed(6)),
    })),
    sessionPrep,
  ]);
  void audit(organizationId, authUser, 'engine.test_session_started', 'call', call.id, { agent: agent.name });
  const greetingTranscriptId = (greetingRow && greetingRow.data && greetingRow.data.id) || null;
  // معرّف صف الترحيب يُسلَّم للجلسة المحمّلة: أول دورة لا تستعلم عن آخر نص للوكيل
  if (loaded && greetingTranscriptId) {
    loaded.lastAgentTranscriptId = greetingTranscriptId;
    loaded.lastAgentTranscriptContent = greeting;
  }
  realtimeRegistry.sweep();
  return res.status(201).json({
    call_id: call.id,
    realtime_session_id: rt.sessionId,
    session_id: sessionId,
    greeting,
    greeting_transcript_id: greetingTranscriptId,
    chunks,
    generation_id: 1,
    agent: { id: agent.id, name: agent.name, voice_id: agent.voice_id, dialect: agent.dialect, personality: agent.personality },
    system_prompt_preview: buildSystemPrompt({ agent, knowledge }).slice(0, 400),
    engine: { ...describeEngine(engineStatus.mode), mode: engineStatus.mode, providers: engineStatus.providers, summary: engineStatus.summary, missing: engineStatus.missing },
  });
});
