/**
 * POST /api/engine/stream — دورة محادثة صوتية متدفقة (NDJSON).
 *
 * لماذا مسار جديد بدل تغيير /api/engine/turn؟
 *  - /turn يحافظ على عميله الحالي وعقده (اختبارات قائمة + توافق نشر).
 *  - /stream يعيد الأحداث فور حدوثها: state, segment, audio, metrics, done.
 *    أول حدث صوت يصل بعد أول جملة من LLM لا بعد الرد كامل.
 *
 * الأمان: نفس تحقق /turn (مستخدم + عضوية الشركة) والجلسة تعمل على
 * CallSession.load المعزول بـorganization_id. لا مفتاح مزود يصل للمتصفح.
 *
 * المقاطعة: انقطاع الطلب (abort من المتصفح) يُلغي الجلسة على الخادم فوراً
 * عبر res.on('close') — لا يبقى توليد يعمل في الخلفية بعد إغلاق المقبس.
 */
import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../../engine/api-helpers.js';
import { CallSession } from '../../engine/session.js';
import { realtimeRegistry } from '../../engine/realtime/session.js';
import { runTurn } from '../../engine/realtime/turn.js';
import { isLikelyEcho } from '../../engine/echo-guard.js';
import { SESSION_STATE } from '../../engine/realtime/states.js';
import { DEFAULT_VOICE } from '../../engine/providers/tts.js';
import { COST_RATES } from '../../engine/index.js';
import { assertCallAllowed } from '../../engine/usage-limits.js';
import { runLiveWorkflowTurn, triggerForCallSource } from '../../engine/workflow-runtime.js';

function writeEvent(res, event) {
  try {
    res.write(JSON.stringify(event) + '\n');
    return true;
  } catch {
    return false;
  }
}

export default withApi(async (req, res) => {
  if (req.method !== 'POST') throw new ApiError(405, 'استخدم POST لبدء دورة متدفقة');

  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);
  // فرض حصة الخطة على كل دورة متدفقة
  await assertCallAllowed(organizationId);

  const body = req.body || {};
  const callId = body.call_id;
  if (!callId) throw new ApiError(400, 'معرّف الجلسة (call_id) مطلوب');

  // جلسة المحرك المشتركة: تُنشأ مرة وتُعاد استخدامها بنفس المعرّف من العميل
  let session = body.realtime_session_id ? realtimeRegistry.get(String(body.realtime_session_id), organizationId) : null;

  // إعادة استخدام CallSession بين الدورات — تحميلها (9+ استعلامات) في كل دورة
  // يؤخر أول صوت ثواني بلا داعٍ. نفس المكالمة فقط.
  let call = session && session.callSession && session.callSession.call && session.callSession.call.id === callId ? session.callSession : null;
  if (!call) {
    try {
      call = await CallSession.load({ organizationId, callId });
    } catch (err) {
      throw new ApiError(400, err.message);
    }
  }

  if (!session) {
    session = realtimeRegistry.open({
      organizationId,
      conversationId: callId,
      agentId: call.agent_id,
      channel: body.channel === 'phone' ? 'phone' : 'browser',
    });
  } else {
    session.touch();
  }
  session.callSession = call;
  realtimeRegistry.sweep();

  // مقاطعة صريحة (المتصفح سمع كلاماً أثناء SPEAKING) قبل حالة جديدة
  if (body.interrupt && session.state.state === SESSION_STATE.SPEAKING) {
    session.interrupt('explicit_interrupt');
  }

  const utterance = String(body.utterance || '').trim();
  if (!utterance) throw new ApiError(400, 'لا يوجد كلام لمعالجته');

  if (session.state.state === SESSION_STATE.IDLE) session.state.transition(SESSION_STATE.LISTENING, 'session_ready');
  if (session.state.state === SESSION_STATE.ENDED) throw new ApiError(409, 'الجلسة منتهية — ابدأ جلسة جديدة');

  // اسمح فقط بدورة من LISTENING أو STATE مسموح (PROCESSING يُرفض لأن الدور جارٍ)
  if (![SESSION_STATE.LISTENING, SESSION_STATE.INTERRUPTED, SESSION_STATE.RECONNECTING, SESSION_STATE.ERROR].includes(session.state.state)) {
    throw new ApiError(409, `المحرك في حالة ${session.state.state} — أنهِ الدور الجاري أو قاطع أولاً`);
  }

  // نفس حماية الودجت: جملة مطابقة لآخر نطق للوكيل = صدى ميكروفون، لا دورة جديدة.
  const lastAgentRow = await call.lastAgentTranscriptRow();
  if (isLikelyEcho(utterance, [lastAgentRow && lastAgentRow.content])) {
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-transform');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    const sendEcho = (ev) => { try { res.write(JSON.stringify(ev) + '\n'); } catch { /* مقبس مغلق */ } };
    sendEcho({ type: 'session', realtime_session_id: session.sessionId, state: session.state.state, channel: session.channelType });
    sendEcho({ type: 'echo_ignored', text: utterance.slice(0, 240) });
    sendEcho({ type: 'done', reply: '', echo_ignored: true, generation_id: session.activeGenerationId });
    await call.addEvent('stt.echo_ignored', { source: body.stt_source || 'realtime-stream', chars: utterance.length });
    return res.end();
  }

  // سير العمل الحيّ: مسار نشط يطابق القناة → رد حتمي يُنطق بلا LLM
  let workflowHandled = null;
  try {
    workflowHandled = await runLiveWorkflowTurn({
      organizationId,
      agentId: call.agent?.id || call.call?.agent_id || null,
      trigger: triggerForCallSource(call.call?.source),
      text: utterance,
      context: { call_id: callId, channel: call.call?.source || 'phone' },
      callId,
    });
  } catch (wfErr) {
    console.error('[engine:stream] workflow:', wfErr && wfErr.message);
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

  session.context.systemPrompt = call.systemPrompt;
  session.metrics.turnId = session.turns + 1;
  session.metrics.mark('speech_end');
  const history = await call.getHistory(12, { excludeLastAgent: true });

  // التسجيل ليس شرطاً لبدء التوليد: انتظار كتابات قاعدة البيانات كان يضيف
  // ~1.9s مقاسة قبل أول حرف من الرد (اختبار حي على /api/widget/public).
  void Promise.all([
    call.addTranscript('caller', utterance, { sttProvider: call.stt.name }),
    call.addEvent('stt.completed', {
      provider: call.stt.name,
      model: call.stt.model,
      source: body.stt_source || 'realtime-stream',
      language: body.language || 'ar-SA',
      interim_used: Boolean(body.had_interim),
    }),
    call.addEvent('engine.stream_opened', {
      realtime_session_id: session.sessionId,
      channel: session.channelType,
      state: session.state.state,
    }),
  ]).catch((err) => console.error('[engine:stream] logging:', err.message));

  // رؤوس NDJSON — بلا تخزين ولا ضغط كي تصل الأحداث فوراً
  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  writeEvent(res, { type: 'session', realtime_session_id: session.sessionId, state: session.state.state, channel: session.channelType });

  let clientGone = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      clientGone = true;
      session.interrupt('client_disconnected');
    }
  });

  const voice = body.voice_id && String(body.voice_id) ? String(body.voice_id) : call.agent.voice_id || DEFAULT_VOICE;
  // العميل الجديد يطلب PCM16 جاهزاً: بلا فك WAV ولا تضخّم base64 للـWAV في كل مقطع
  const wantPcm = body.audio_format === 'pcm16';
  let spoken = '';
  let audioBytes = 0;
  let interrupted = false;
  let doneEvent = null;

  try {
    for await (const event of runTurn({
      session,
      callerText: utterance,
      llm: call.llm,
      tts: call.tts,
      systemPrompt: call.systemPrompt,
      history,
      agent: call.agent,
      knowledge: call.knowledge,
      voice,
      tool: workflowTool,
      onEvent: () => {},
    })) {
      if (clientGone) break;
      if (event.type === 'audio') {
        spoken += (spoken ? ' ' : '') + event.text;
        if (event.audio) audioBytes += event.audio.length;
        const usePcm = wantPcm && event.pcm && event.pcm.length;
        writeEvent(res, {
          type: 'audio',
          index: event.index,
          text: event.text,
          format: usePcm ? 'pcm16' : event.format,
          mode: event.mode,
          sample_rate: usePcm ? event.sample_rate : null,
          generation_id: event.generation_id,
          first_audio_ms: event.first_audio_ms,
          queue_length: event.queue_length,
          audio_base64: usePcm
            ? Buffer.from(event.pcm).toString('base64')
            : (event.audio ? Buffer.from(event.audio).toString('base64') : null),
          error: event.error,
        });
        continue;
      }
      if (event.type === 'interrupted') interrupted = true;
      if (event.type === 'done') doneEvent = event;
      writeEvent(res, event);
    }
  } catch (err) {
    writeEvent(res, { type: 'error', message: String((err && err.message) || err).slice(0, 200) });
  } finally {
    await call.addTranscript('agent', interrupted ? spoken : (doneEvent && doneEvent.spoken) || spoken, { sttProvider: null });
    if (spoken) {
      await call.recordUsage({
        usageType: 'tts_characters',
        quantity: spoken.length,
        provider: call.tts.name,
        cost: spoken.length * COST_RATES.tts_per_character,
      });
    }
    await call.addEvent(interrupted ? 'response.interrupted' : 'response.completed', {
      realtime_session_id: session.sessionId,
      generation_id: session.activeGenerationId,
      spoken_chars: spoken.length,
      audio_bytes: audioBytes,
      client_disconnected: clientGone,
      metrics: session.metrics.snapshot(),
    });
    if (!res.writableEnded) res.end();
  }
});
