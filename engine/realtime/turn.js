/**
 * runTurn — منسّق الدورة الصوتية التدريجية (المحرك المشترك للمتصفح والهاتف).
 *
 * ما يفعله وبأي ترتيب:
 *   LISTENING → PROCESSING (وصل كلام المتصل)
 *   → بث رموز LLM → THINKING عند أول رمز
 *   → تجميع الجمل أثناء التوليد → خط TTS (مرتبط بمزود TTS الحالي، Orpheus افتراضياً)
 *   → SPEAKING عند أول مقطع صوتي (لا انتظار كامل الرد)
 *   → LISTENING بعد نهاية آخر مقطع.
 *
 * المقاطعة: أي abort على signal/الجلسة يوقف البث، يُلغي خط الصوت، ويُهمل كل نتيجة
 * لاحقة (generation id) — ثم يعود إلى LISTENING.
 *
 * أداة (tool): إن مُرِّرت tool.run تُنفَّذ قبل التوليد بحالة TOOL_EXECUTING، ومع
 * تجاوزها patienceMs يُنطق تعليق قصير («لحظة، أشيك لك…») دون حجب، ثم يُنطق الناتج.
 * تنفيذ الأداة يبقى في طبقة الأتمتة/الصلاحيات (هنا نستدعيها فقط) — لا تجاوز للتصاريح.
 */
import { SESSION_STATE } from './states.js';
import { SentenceAssembler } from './sentences.js';
import { createOrpheusPipeline, CLAUSE_MAX_CHARS } from './orpheus-pipeline.js';

function abortError() {
  const err = new Error('أُلغيت الدورة (barge-in)');
  err.name = 'AbortError';
  return err;
}

function toTokenStream(llm, input) {
  if (llm && typeof llm.stream_tokens === 'function') return llm.stream_tokens(input);
  if (llm && typeof llm.stream_response === 'function') return llm.stream_response(input);
  return (async function* fallback() {
    const text = await llm.generate_response(input);
    yield text;
  })();
}

export async function* runTurn({
  session,
  callerText,
  llm,
  tts,
  systemPrompt,
  history = [],
  agent = {},
  knowledge = {},
  signal,
  voice,
  tool = null,
  maxChars = CLAUSE_MAX_CHARS,
  prefetch = 3,
  maxQueued = 8,
  onEvent,
  now = () => Date.now(),
}) {
  const metrics = session.metrics;
  const generationId = session.beginGeneration();
  const ownController = session.controller;
  const abortSignal = signal || (ownController ? ownController.signal : null);
  const emit = (event) => {
    if (typeof onEvent === 'function') onEvent(event);
    return event;
  };
  const isCancelled = () => Boolean(abortSignal && abortSignal.aborted) || session.isStale(generationId);

  metrics.mark('turn_start');
  metrics.logEvent('turn.started', { text: String(callerText || '').slice(0, 120) });
  session.state.transition(SESSION_STATE.PROCESSING, 'utterance_received');
  yield emit({ type: 'state', state: session.state.state, generation_id: generationId });

  const pipeline = createOrpheusPipeline({
    tts,
    voice,
    maxChars,
    prefetch,
    maxQueued,
    now,
    onEvent: (e) => emit({ type: 'pipeline', ...e }),
  });
  session.pipeline = pipeline;
  session.activeTtsId = `tts_${generationId}`;

  let fullReply = '';
  let spokenText = '';
  let firstToken = false;
  let firstAudio = false;
  let pipelineError = null;
  let aborted = false;

  // أول مقطع ≤ 56 حرفاً: زمن أول صوت لا ينتظر اكتمال جملة كاملة (180 حرفاً).
  const assembler = new SentenceAssembler({ maxChars, firstMinChars: 2, firstMaxChars: 56 });

  const tokenInput = {
    systemPrompt,
    messages: history,
    agent,
    knowledge,
    signal: abortSignal,
  };

  /* ---------------------- أدوات الأتمتة (اختيارية) ---------------------- */
  let toolText = null;
  if (tool && typeof tool.run === 'function') {
    session.state.transition(SESSION_STATE.TOOL_EXECUTING, `tool:${tool.name || 'action'}`);
    yield emit({ type: 'state', state: session.state.state, generation_id: generationId });
    metrics.mark('tool_start');
    const patience = Number(tool.patienceMs || 1500);
    let patienceHit = false;
    const timer = new Promise((resolve) => setTimeout(() => resolve('__slow__'), patience));
    const runPromise = Promise.resolve()
      .then(() => tool.run())
      .then((result) => ({ ok: true, result }))
      .catch((error) => ({ ok: false, error }));
    let settled = await Promise.race([runPromise, timer]);
    if (settled === '__slow__') {
      patienceHit = true;
      const filler = tool.filler || 'لحظة، أشيك لك…';
      pipeline.push(filler, assembler.index++);
      yield emit({ type: 'segment', text: filler, patched: true, tool: true });
      fullReply += filler + ' ';
      settled = await runPromise;
    }
    metrics.mark('tool_end');
    if (isCancelled()) {
      pipeline.cancel('cancelled during tool');
      yield emit({ type: 'interrupted', reason: 'cancelled_during_tool', generation_id: generationId });
      return { interrupted: true, reply: fullReply, generation_id: generationId };
    }
    if (!settled.ok) {
      metrics.recordProviderError({ provider: tool.name || 'tool', category: 'tool', message: settled.error && settled.error.message });
      session.state.transition(SESSION_STATE.THINKING, 'tool_failed');
      yield emit({ type: 'tool_error', message: String((settled.error && settled.error.message) || 'tool failed').slice(0, 160) });
    } else {
      const result = settled.result || {};
      toolText = typeof result === 'string' ? result : result.speech || result.message || null;
      yield emit({ type: 'tool_result', ok: result.ok !== false, code: result.code || null, ref: result.ref || null, patience_hit: patienceHit });
    }
  }

  /* --------------- منتج: بث الرموز → مقاطع جاهزة → خط TTS --------------- */
  const producer = (async () => {
    try {
      if (toolText) {
        fullReply = fullReply ? `${fullReply} ${toolText}` : toolText;
        for (const seg of assembler.push(toolText)) pipeline.push(seg.text, seg.index);
        for (const seg of assembler.flush()) pipeline.push(seg.text, seg.index);
        return;
      }
      const stream = toTokenStream(llm, tokenInput);
      for await (const token of stream) {
        if (isCancelled()) throw abortError();
        const text = typeof token === 'string' ? token : (token && token.text) || '';
        if (!text) continue;
        if (!firstToken) {
          firstToken = true;
          metrics.mark('llm_first_token');
          session.state.transition(SESSION_STATE.THINKING, 'first_token');
          emit({ type: 'state', state: session.state.state, generation_id: generationId, first_token_ms: metrics.between('turn_start', 'llm_first_token') });
        }
        fullReply += text;
        for (const seg of assembler.push(text)) pipeline.push(seg.text, seg.index);
      }
      for (const seg of assembler.flush()) pipeline.push(seg.text, seg.index);
    } catch (error) {
      pipelineError = error;
    } finally {
      pipeline.close();
    }
  })();

  /* ------------------------- استهلاك الصوت بالترتيب ------------------------- */
  try {
    for await (const chunk of pipeline.audio()) {
      if (isCancelled()) break;
      if (!firstAudio) {
        firstAudio = true;
        metrics.mark('tts_first_audio');
        if (session.state.state !== SESSION_STATE.TOOL_EXECUTING) session.state.transition(SESSION_STATE.THINKING, 'audio_ready');
        session.state.transition(SESSION_STATE.SPEAKING, 'first_audio');
        yield emit({ type: 'state', state: session.state.state, generation_id: generationId });
      }
      metrics.count('audio_chunks');
      metrics.noteQueue(pipeline.queueLength);
      spokenText += (spokenText ? ' ' : '') + chunk.text;
      yield emit({
        type: 'audio',
        index: chunk.index,
        text: chunk.text,
        generation_id: generationId,
        audio: chunk.audio || null,
        pcm: chunk.pcm || null,
        sample_rate: chunk.sample_rate || null,
        format: chunk.format,
        mode: chunk.mode,
        error: chunk.error ? String(chunk.error.message || chunk.error).slice(0, 160) : null,
        first_audio_ms: metrics.between('turn_start', 'tts_first_audio'),
        queue_length: pipeline.queueLength,
      });
    }
  } finally {
    if (aborted === false && isCancelled()) aborted = true;
    if (session.pipeline === pipeline) {
      session.activeTtsId = null;
      if (!isCancelled()) pipeline.cancel('turn_finished');
    }
  }

  try {
    await producer;
  } catch {
    /* producer لا يرمي — يُسجّل الخطأ */
  }

  if (isCancelled() || aborted) {
    metrics.count('stale_dropped');
    // نُسجّل ما نُطق فعلاً فقط — وما لم يُنطق لا يدخل السجل (لا نصّ وهمي للوكيل)
    if (spokenText) session.addTranscript('agent', spokenText, generationId);
    else session.trimAgentTranscript('');
    session.state.transition(SESSION_STATE.LISTENING, 'interrupted');
    yield emit({ type: 'interrupted', reason: 'barge-in', generation_id: generationId, spoken: spokenText });
    return { interrupted: true, reply: spokenText, full_reply: fullReply, generation_id: generationId };
  }

  if (pipelineError && !fullReply) {
    metrics.recordProviderError({ provider: llm && llm.name, category: 'llm', message: pipelineError.message });
    session.state.transition(SESSION_STATE.ERROR, 'llm_failed');
    yield emit({ type: 'error', message: String(pipelineError.message || pipelineError).slice(0, 180), generation_id: generationId });
    return { error: pipelineError, generation_id: generationId };
  }

  if (fullReply.trim()) {
    session.addTranscript('agent', spokenText || fullReply.trim(), generationId);
  }
  session.state.transition(SESSION_STATE.LISTENING, 'turn_completed');
  const metricsSnapshot = metrics.snapshot();
  yield emit({ type: 'state', state: session.state.state, generation_id: generationId });
  yield emit({ type: 'metrics', metrics: metricsSnapshot, generation_id: generationId });
  yield emit({ type: 'done', reply: fullReply.trim(), spoken: spokenText, generation_id: generationId, metrics: metricsSnapshot });
  return { reply: fullReply.trim(), spoken: spokenText, generation_id: generationId, metrics: metricsSnapshot };
}

export default { runTurn };
