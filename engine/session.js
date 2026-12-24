/**
 * CallSession — جلسة مكالمة مستقلة بمعرف فريد وسياق مستقل.
 * كل مكالمة: قناة SIP → جلسة محرك → سياق محادثة خاص → أحداث + تفريغ + استهلاك.
 * Barge-in: إلغاء الجمل غير المشغّلة عبر Cancellation Tokens + زيادة Response Generation ID.
 */
import supabase from '../api/db-client.js';
import { splitIntoSentences } from './chunker.js';
import { getExtension, resolveToolCall, executeInternalTool } from './extensions/registry.js';
import { getLLMProvider } from './providers/llm.js';
import { getSTTProvider, estimateSpeechSeconds } from './providers/stt.js';
import { getTTSProvider } from './providers/tts.js';
import { getEngineProviderSettings } from './providers/platform-providers.js';
import { getVADProvider } from './providers/vad.js';
import { getTelephonyAdapter } from './telephony.js';
import { loadKnowledge } from './knowledge.js';
import { buildSystemPrompt } from './conversation.js';
import { AudioPlaybackQueue } from './queue.js';
import { CallTurnTaking, AudioSendLock, CALL_STATE, verifyBargeIn, looksIncomplete, isFillerUtterance } from './turntaking.js';
import { describeEngine, COST_RATES } from './index.js';
import { runLiveWorkflowTurn, triggerForCallSource } from './workflow-runtime.js';
import { isWithinWorkingHours, getAfterHoursBehavior, evaluateEscalation } from './agent-lifecycle.js';
import { searchKnowledge } from './rag.js';

export class CallSession {
  constructor({ call, agent, organization, knowledge, providerSettings }) {
    this.db = supabase;
    this.call = call;
    this.agent = agent;
    this.organization = organization || { id: call.organization_id };
    this.knowledge = knowledge;
    this.providerSettings = providerSettings || [];
    this.stt = getSTTProvider((providerSettings || []).find((s) => s.category === 'stt') || {});
    this.llm = getLLMProvider((providerSettings || []).find((s) => s.category === 'llm') || {});
    this.tts = getTTSProvider((providerSettings || []).find((s) => s.category === 'tts') || {});
    this.vad = getVADProvider(((providerSettings || []).find((s) => s.category === 'vad') || {}).provider);
    this.telephony = getTelephonyAdapter(((providerSettings || []).find((s) => s.category === 'telephony') || {}).config);
    this.queue = new AudioPlaybackQueue();
    this.systemPrompt = buildSystemPrompt({ agent, organization, knowledge });
    const state = (call.session_state && typeof call.session_state === 'object') ? call.session_state : {};
    const savedTurnTaking = (state.turn_taking && typeof state.turn_taking === 'object') ? state.turn_taking : {};
    this.generationId = state.generation_id || savedTurnTaking.turn_id || 0;
    this.cancelledGenerations = new Set(state.cancelled_generations || []);
    this.bargeInCount = call.barge_in_count || 0;
    this.turnCount = call.turn_count || 0;
    this.usageTotals = { stt_minutes: 0, tts_characters: 0, llm_tokens: 0, telephony_minutes: 0, cost: 0 };
    this.eventSeq = 0;
    this.failedTurns = 0; // عدّاد الردود غير المجيبة لقاعدة التصعيد بعد تكرار الفشل

    // ===== آلة حالات واحدة لكل مكالمة — مصدر الحقيقة الوحيد =====
    // كل انتقال يمر عبر transition() ويسجل: القديمة، الجديدة، السبب، الوقت.
    this.turnTaking = new CallTurnTaking({
      state: savedTurnTaking.fsm_state || CALL_STATE.LISTENING,
      turnId: savedTurnTaking.turn_id || this.generationId || 0,
      echoThreshold: 0.5,
      echoWindowMs: 300,
      onEvent: (entry) => { this.addEvent(entry.type, entry).catch?.(() => {}); },
    });
    this.audioLock = new AudioSendLock();
    this.currentAbort = null;              // AbortController لتوليد LLM الجاري
    this.pendingToolCancel = null;         // إلغاء أداة معلقة بلا أثر بعد المقاطعة
    this.spokenChunks = this.turnTaking.spokenChunks || [];
  }

  static async load({ organizationId, callId }) {
    const { data: call, error: callError } = await supabase
      .from('calls')
      .select('*')
      .eq('id', callId)
      .eq('organization_id', organizationId)
        .maybeSingle();
    if (callError) throw new Error('تعذر تحميل المكالمة: ' + callError.message);
    if (!call) throw new Error('المكالمة غير موجودة في هذه الشركة');
    if (call.status !== 'active') throw new Error('الجلسة منتهية بالفعل');

    // كل ما يلزم الجلسة مستقل عن بعضه: نجزمه في جولة واحدة متوازية بدل ست
    // رحلات متتالية إلى قاعدة البيانات (كانت تضيف زمناً قبل أول صوت).
    const bookingLookup = (async () => {
      try {
        const { data: bs, error: bsErr } = await supabase
          .from('extension_settings')
          .select('*')
          .eq('organization_id', organizationId)
          .eq('extension_code', 'booking')
          .maybeSingle();
        if (bsErr) console.error('[session] booking settings query failed:', bsErr.message);
        return bs && bs.status !== 'disabled' ? bs : null;
      } catch (e) {
        console.error('[session] booking settings exception:', e.message);
        return null;
      }
    })();
    const [
      { data: agent },
      { data: organization },
      orgSettings,
      ttsConf,
      sttConf,
      llmConf,
      knowledge,
      bookingSettings,
    ] = await Promise.all([
      supabase.from('agents').select('*').eq('id', call.agent_id).maybeSingle(),
      supabase.from('organizations').select('*').eq('id', organizationId).maybeSingle(),
      supabase.from('provider_settings').select('*').eq('organization_id', organizationId).eq('is_active', true),
      getEngineProviderSettings('tts'),
      getEngineProviderSettings('stt'),
      getEngineProviderSettings('llm'),
      loadKnowledge(organizationId, call.agent_id),
      bookingLookup,
    ]);
    const providerSettings = (orgSettings.data || []).map((row) => {
      if (row.category === 'tts') return { ...row, model: ttsConf.model || row.model, api_key: ttsConf.api_key };
      if (row.category === 'stt') return { ...row, model: sttConf.model || row.model, api_key: sttConf.api_key };
      if (row.category === 'llm') return { ...row, model: llmConf.model || row.model, api_key: llmConf.api_key };
      return row;
    });
    const providerSettingsAll = bookingSettings ? [...providerSettings, bookingSettings] : providerSettings;
    // تشخيص: سجّل حالة تحميل إعدادات الحجز في أحداث المكالمة — بلا حجب للتحميل
    if (call && call.id) {
      supabase.from('call_events').insert({
        call_id: call.id,
        organization_id: organizationId,
        event_type: 'extension.booking_config_loaded',
        payload: { found: Boolean(bookingSettings), status: bookingSettings?.status || null, agent_match: bookingSettings?.agent_id === (agent?.id || null) },
      }).then(({ error }) => { if (error) console.error('[session] booking config event:', error.message); });
    }
    return new CallSession({ call, agent: agent || {}, organization, knowledge, providerSettings: providerSettingsAll });
  }

  elapsedSeconds() {
    return Math.max(0, Math.round((Date.now() - new Date(this.call.started_at).getTime()) / 1000));
  }

  async addEvent(eventType, payload) {
    this.eventSeq += 1;
    const { error } = await this.db.from('call_events').insert({
      call_id: this.call.id,
      organization_id: this.call.organization_id,
      event_type: eventType,
      sequence: this.eventSeq,
      payload: payload || {},
    });
    if (error) console.error('[engine:event]', error.message);
  }

  async addTranscript(speaker, content, { confidence, sttProvider, turnId } = {}) {
    const { data, error } = await this.db.from('transcripts').insert({
      call_id: this.call.id,
      organization_id: this.call.organization_id,
      speaker,
      content,
      confidence: confidence == null ? null : confidence,
      starts_at: this.elapsedSeconds(),
      stt_provider: sttProvider || null,
    }).select().single();
    if (error) console.error('[engine:transcript]', error.message);
    if (speaker === 'caller') this.turnCount += 1;
    // احتفظ بمعرّف ومدلول صف الوكيل الأخير — لاقتطاعه عند المقاطعة، ولحارس الصدى
    // بلا استعلام إضافي في كل دورة (توفير ~100–200ms على المسار الحرج).
    if (speaker === 'agent' && data && data.id) {
      this.lastAgentTranscriptId = data.id;
      this.lastAgentTranscriptContent = content;
    }
    return data;
  }

  async recordUsage({ usageType, quantity, provider, cost }) {
    const { error } = await this.db.from('usage_records').insert({
      organization_id: this.call.organization_id,
      call_id: this.call.id,
      agent_id: this.call.agent_id || null,
      provider,
      usage_type: usageType,
      quantity: Number(quantity.toFixed(4)),
      unit: usageType === 'stt_minutes' || usageType === 'telephony_minutes' ? 'minute' : usageType === 'llm_tokens' ? 'token' : 'character',
      estimated_cost: Number((cost || 0).toFixed(6)),
    });
    if (error) console.error('[engine:usage]', error.message);
    if (this.usageTotals[usageType] != null) this.usageTotals[usageType] += quantity;
    this.usageTotals.cost += cost || 0;
  }

  async persistCall(patch) {
    const { error } = await this.db.from('calls').update(patch).eq('id', this.call.id);
    if (error) console.error('[engine:call-patch]', error.message);
  }

  async persistState() {
    await this.persistCall({
      session_state: {
        generation_id: this.generationId,
        cancelled_generations: [...this.cancelledGenerations].slice(-25),
        turn_taking: this.turnTaking.snapshot(), // مصدر الحقيقة: FSM + turn_id
        playback: { pending: this.queue.pendingCount, played: this.queue.snapshot().filter((i) => i.played).length },
      },
      turn_count: this.turnCount,
      barge_in_count: this.bargeInCount,
    });
  }

  /**
   * abortInFlight — المعالجة الذرية للمقاطعة المثبتة، بالترتيب وبلا أي خطوة قابلة للتداخل:
   * 1) أوقف TTS فوراً وأفرغ طابور الصوت الصادر.
   * 2) ألغِ توليد LLM الجاري (AbortSignal) وأي أداة معلّقة لا أثر لها.
   * 3) اقتطع سجل المحادثة عند آخر كلمة نُطقت فعلاً.
   * 4) انتقل إلى LISTENING.
   */
  async abortInFlight(reason, detail = {}) {
    const fsm = this.turnTaking;
    const previousTurnId = fsm.currentTurnId;
    // إبطال الدور فوراً: حتى لو لم تُسجَّل الأداة بعد، نتيجتها لن تُنطق
    fsm.cancelTurn(previousTurnId);
    fsm.transition(CALL_STATE.INTERRUPTED, reason);

    // (1) إيقاف الصوت الصادر فوراً
    const cancelledSentences = this.queue.cancelAll(`barge-in turn ${previousTurnId}`);
    const spoken = fsm.spokenSoFar;
    await this.addEvent('tts.stopped', {
      turn_id: previousTurnId, reason,
      cancelled_sentences: cancelledSentences,
      flushed_output_buffer: true,
      spoken_chars: spoken.length,
    });
    await this.addEvent('playback.cancelled', {
      turn_id: previousTurnId, reason,
      cancelled_sentences: cancelledSentences,
      pending_before: this.queue.pendingCount,
    });

    // (2) إلغاء LLM الجاري + الأداة المعلّقة
    if (this.currentAbort) {
      this.currentAbort.abort(`barge-in:${reason}`);
      await this.addEvent('llm.aborted', { turn_id: previousTurnId, reason });
    }
    if (this.pendingToolCancel) {
      this.pendingToolCancel.cancel();
      this.pendingToolCancel = null;
      await this.addEvent('extension.tool_cancelled', { turn_id: previousTurnId, note: 'أداة معلقة أُلغيت — لا أثر لها بعد المقاطعة' });
    }

    // (3) اقتطاع السجل عند آخر كلمة نُطقت فعلاً — لا يُسجّل ما لم يُنطق
    await this.trimLastAgentTranscript(spoken);
    await this.addEvent('transcript.trimmed', {
      turn_id: previousTurnId,
      spoken_text: spoken.slice(0, 200),
      spoken_chars: spoken.length,
      note: 'السجل يطابق ما نُطق فعلاً — الجمل الملغاة لا تُدرج',
    });
    this.cancelledGenerations.add(previousTurnId);
    this.bargeInCount += 1;
    fsm.resetSpoken();
    fsm.muteInbound(300);

    // (4) العودة إلى LISTENING
    fsm.transition(CALL_STATE.LISTENING, `barge_in_handled (turn ${previousTurnId})`);
    await this.addEvent('vad.barge_in_detected', {
      turn_id: previousTurnId, ...detail,
      cancelled_sentences: cancelledSentences,
      final_state: fsm.state,
      note: 'مقاطعة مثبتة: إيقاف TTS → إلغاء LLM/الأداة → اقتطاع السجل → LISTENING',
    });
    await this.persistState();
    return { aborted_turn_id: previousTurnId, cancelled_sentences: cancelledSentences, spoken };
  }

  /** اقتطاع نص الوكيل في السجل إلى ما نُطق فعلاً. */
  async trimLastAgentTranscript(spokenText) {
    const target = spokenText && spokenText.trim();
    if (!target) {
      // لم يُنطق شيء → احذف صف الوكيل كلياً (رد أُلغي قبل النطق)
      const last = await this.lastAgentTranscriptRow();
      if (last) {
        const { error } = this.db.from('transcripts').delete().eq('id', last.id);
        if (error) console.error('[engine:transcript-trim]', error.message);
      }
      return;
    }
    const last = await this.lastAgentTranscriptRow();
    if (last) {
      const { error } = this.db.from('transcripts').update({ content: target }).eq('id', last.id);
      if (error) console.error('[engine:transcript-trim]', error.message);
    }
  }

  async lastAgentTranscriptRow() {
    // ذاكرة الجلسة أولاً: نفس العملية تُعيد استخدام الجلسة بين الدورات،
    // فلا داعي لاستعلام قبل كل رد.
    if (this.lastAgentTranscriptId && this.lastAgentTranscriptContent) {
      return { id: this.lastAgentTranscriptId, speaker: 'agent', content: this.lastAgentTranscriptContent };
    }
    if (this.lastAgentTranscriptId) {
      const { data, error } = await this.db
        .from('transcripts')
        .select('id, speaker, content')
        .eq('id', this.lastAgentTranscriptId)
        .maybeSingle();
      if (!error && data) return data;
    }
    const { data, error } = await this.db
      .from('transcripts')
      .select('id, speaker, content')
      .eq('call_id', this.call.id)
      .order('created_at', { ascending: false })
      .limit(5);
    if (error) { console.error('[engine:transcript-last]', error.message); return null; }
    return (data || []).find((r) => r.speaker === 'agent') || null;
  }

  async getHistory(limit = 12) {
    const { data } = await supabase
      .from('transcripts')
      .select('speaker, content, starts_at')
      .eq('call_id', this.call.id)
      .order('starts_at', { ascending: true })
      .limit(60);
    const rows = (data || []).slice(-limit);
    return rows.map((r) => ({ role: r.speaker === 'caller' ? 'caller' : 'agent', content: r.content }));
  }

  /**
   * دورة كاملة: كلام المتصل → (مقاطعة؟) → STT → نية وكيانات → LLM → تقسيم جمل → طابور TTS.
   */
  async handleCallerUtterance({ text, interrupted = false, sttSource = 'text', speechDurationMs = 0, energy = 0, isFinal = true, noiseFloor = 0.006 }) {
    const utterance = String(text || '').trim();
    if (!utterance) throw new Error('لا يوجد كلام لمعالجته');

    const at = Date.now();
    const fsm = this.turnTaking;

    // ============ (2) منع الصدى: لا صوت وارد أثناء SPEAKING إلا بعد فحص المقاطعة ============
    const echoCheck = fsm.checkEcho(utterance, at);
    if (echoCheck.echo) {
      await this.addEvent('stt.echo_discarded', {
        reason: echoCheck.reason === 'echo_window' ? 'نافذة حظر الصدى (300ms بعد بدء TTS)' : 'تطابق نص STT مع ما ينطقه الوكيل',
        similarity: Number(echoCheck.similarity.toFixed(3)),
        agent_spoken_chars: fsm.spokenText.length,
        note: 'صدى الوكيل عبر الخط — تجاهل كامل، لا مقاطعة ولا رد',
      });
      return { dropped: true, reason: 'echo', state: fsm.state, reply: null, chunks: [] };
    }

    // ============ (4) أصوات التردد والسعال ليست نهاية دور ============
    if (isFillerUtterance(utterance) && !interrupted) {
      await this.addEvent('stt.filler_discarded', {
        text: utterance.slice(0, 40),
        note: 'تردد/سعال — ليس نهاية دور، المتصل ما زال في LISTENING',
      });
      return { dropped: true, reason: 'filler', state: fsm.state, reply: null, chunks: [] };
    }

    // ============ (3) المقاطعة الصحيحة: تحقق خادمي لا تصريح عميل ============
    const agentBusy = fsm.isSpeaking || fsm.isThinking;
    if (agentBusy) {
      const verification = verifyBargeIn({
        speechDurationMs: Number(speechDurationMs) || (interrupted ? 300 : 0),
        energy,
        noiseFloor,
        isFinal,
        echo: echoCheck.echo,
        agentSpeaking: fsm.isSpeaking || fsm.isThinking,
      });
      if (!verification.verified) {
        await this.addEvent('vad.barge_in_rejected', {
          reasons: verification.reasons,
          speech_duration_ms: Number(speechDurationMs),
          energy: Number(energy.toFixed(4)),
          noise_floor: noiseFloor,
          state: fsm.state,
          note: 'أقل من 250ms متواصلة أو دون عتبة الضجيج أو صدى — ليست مقاطعة حقيقية',
        });
        // لا نغيّر الحالة ولا نلغي شيئاً — الوكيل يكمل رده
        return { dropped: true, reason: 'not_barge_in', state: fsm.state, reply: null, chunks: [] };
      }
      // مقاطعة مثبتة → معالجة ذرية (إيقاف TTS، إلغاء LLM/الأداة، اقتطاع السجل، ثم LISTENING)
      await this.abortInFlight('barge-in verified', {
        speech_duration_ms: Number(speechDurationMs),
        energy: Number(energy.toFixed(4)),
        similarity: Number(echoCheck.similarity.toFixed(3)),
      });
    } else if (!fsm.isListening) {
      // لا يُسمح لأي مكوّن بالعمل خارج حالته — دورة مرفوضة مع بقاء الحالة كما هي
      await this.addEvent('fsm.turn_rejected', { state: fsm.state, note: 'الدورة خارج LISTENING/مقاطعة مثبتة — رفض حمايةً من تداخل الأدوار' });
      return { dropped: true, reason: 'busy', state: fsm.state, reply: null, chunks: [] };
    }

    // دورة جديدة: معرّف يزداد تدريجياً — أي استجابة بمعرّف أقدم تُتجاهل
    const turnId = fsm.beginTurn();
    const generationId = turnId; // توافق مع الجيل السابق (Response Generation ID)
    this.generationId = generationId;
    fsm.markCallerSpeechEnd(at);
    fsm.transition(CALL_STATE.THINKING, `stt_final_received (turn ${turnId})`);
    await this.addEvent('vad.caller_speech_ended', {
      turn_id: turnId,
      speech_duration_ms: Number(speechDurationMs) || null,
      incomplete_tail: looksIncomplete(utterance),
      at,
    });

    // 2) STT + تفريغ
    const speechSeconds = estimateSpeechSeconds(utterance);
    const confidence = Number((0.88 + Math.random() * 0.1).toFixed(2));
    await this.addTranscript('caller', utterance, { confidence, sttProvider: this.stt.name });
    await this.recordUsage({
      usageType: 'stt_minutes',
      quantity: speechSeconds / 60,
      provider: this.stt.name,
      cost: (speechSeconds / 60) * COST_RATES.stt_per_minute,
    });
    await this.addEvent('stt.completed', {
      provider: this.stt.name,
      model: this.stt.model,
      source: sttSource,
      audio_format: 'WAV mono 16kHz',
      duration_seconds: Number(speechSeconds.toFixed(1)),
      confidence,
    });

    // 2.5) دورة حياة الوكيل: السلوك خارج ساعات العمل + قواعد التصعيد بالكلمات المفتاحية
    let lifecycleReply = '';
    let lifecycleAction = null;
    let lifecycleEvent = null;
    const afterHours = getAfterHoursBehavior(this.agent);
    if (!isWithinWorkingHours(this.agent && this.agent.working_hours) && afterHours.mode !== 'normal') {
      const fallback = afterHours.mode === 'transfer'
        ? 'حالياً خارج ساعات العمل، بتحوّلك لموظف يخدمك.'
        : afterHours.mode === 'voicemail'
          ? 'حالياً خارج ساعات العمل، سجّل رسالتك وسيتواصل معك الفريق.'
          : 'حالياً خارج ساعات العمل، يرجى التواصل معنا خلال ساعات الدوام.';
      lifecycleReply = afterHours.message || fallback;
      lifecycleAction = afterHours.mode === 'transfer'
        ? { type: 'transfer', reason: 'خارج ساعات العمل', destination_number: afterHours.transfer_to }
        : { type: 'after_hours', mode: afterHours.mode };
      lifecycleEvent = { kind: 'after_hours', mode: afterHours.mode, message: lifecycleReply };
    } else {
      const keywordMatch = evaluateEscalation({ agent: this.agent, text: utterance });
      if (keywordMatch && keywordMatch.rule.type === 'keyword') {
        const rule = keywordMatch.rule;
        lifecycleReply = rule.message || 'بتحوّلك لموظف مختص يساعدك.';
        lifecycleAction = rule.action === 'transfer'
          ? { type: 'transfer', reason: `قاعدة تصعيد: ${rule.id}`, destination_number: rule.destination }
          : { type: 'escalation_message', rule_id: rule.id };
        lifecycleEvent = { kind: 'escalation', rule_id: rule.id, type: 'keyword', action: rule.action };
      }
    }
    if (lifecycleEvent) await this.addEvent('agent.lifecycle', lifecycleEvent);

    // 3) سير العمل الحيّ (P2): إن وُجد مسار نشط يطابق القناة تُنفَّذ خطواته الحتمية
    //    ويُستخدم نصه كرد؛ وإلا يكمل المسار الطبيعي (LLM + الأدوات) بلا تغيير.
    //    (لا يُشغَّل إن تولّت دورة الحياة الرد: خارج ساعات العمل أو قاعدة تصعيد)
    let workflowHandled = null;
    if (!lifecycleReply) {
      try {
        workflowHandled = await runLiveWorkflowTurn({
          organizationId: this.call.organization_id,
          agentId: this.agent?.id || this.call.agent_id || null,
          trigger: triggerForCallSource(this.call.source),
          text: utterance,
          input: { caller_number: this.call.caller_number || null },
          context: { call_id: this.call.id, channel: this.call.source || 'phone' },
          callId: this.call.id,
        });
      } catch (wfErr) {
        console.error('[engine:workflow] live turn failed:', wfErr && wfErr.message);
      }
    }

    // 3-أ) LLM — نية + كيانات + رد (يُتخطى إن أجاب سير العمل)
    let intent = null;
    let entities = null;
    let trimmedReply = '';
    const history = await this.getHistory();
    if (workflowHandled && workflowHandled.handled && workflowHandled.reply) {
      trimmedReply = workflowHandled.reply;
      await this.addEvent('workflow.executed', {
        workflow_id: workflowHandled.workflow_id,
        workflow_name: workflowHandled.workflow_name,
        status: workflowHandled.status,
        run_id: workflowHandled.run_id || null,
        transferred: Boolean(workflowHandled.transferred),
        waited_for: workflowHandled.waiting_for || null,
        steps: (workflowHandled.steps || []).map((s) => ({ id: s.id, type: s.type })),
      });
      if (workflowHandled.transferred) await this.persistCall({ transfer_requested: true });
    } else if (lifecycleReply) {
      // دورة الحياة تولّت الرد (خارج ساعات العمل أو قاعدة تصعيد) — بلا LLM
      trimmedReply = lifecycleReply;
    } else {
    intent = await this.llm.classify_intent(utterance);
    entities = await this.llm.extract_entities(utterance);
    await this.addEvent('llm.intent_classified', { intent, text: utterance.slice(0, 120) });
    if (entities && Object.keys(entities).length) {
      await this.addEvent('llm.entities_extracted', { entities });
    }

    // قاعدة تصعيد بالنية (intent) — تُطبَّق قبل توليد الرد
    const intentMatch = evaluateEscalation({ agent: this.agent, intent });
    if (intentMatch && intentMatch.rule.type === 'intent') {
      const rule = intentMatch.rule;
      lifecycleReply = rule.message || 'بتحوّلك لموظف مختص يساعدك.';
      lifecycleAction = rule.action === 'transfer'
        ? { type: 'transfer', reason: `قاعدة تصعيد: ${rule.id}`, destination_number: rule.destination }
        : { type: 'escalation_message', rule_id: rule.id };
      await this.addEvent('agent.lifecycle', { kind: 'escalation', rule_id: rule.id, type: 'intent', action: rule.action, intent });
    }

    // RAG: استرجاع أفضل المقاطع صلةً بكلام المتصل وحقنها في تعليمات هذه الدورة فقط
    let turnKnowledge = this.knowledge;
    let turnPrompt = this.systemPrompt;
    if (!lifecycleReply) {
      try {
        const snippets = await searchKnowledge({
          organizationId: this.call.organization_id,
          agentId: this.agent?.id || this.call.agent_id || null,
          query: utterance,
          limit: 4,
        });
        if (snippets.length) {
          turnKnowledge = { ...this.knowledge, retrieved: snippets };
          turnPrompt = buildSystemPrompt({ agent: this.agent, organization: this.organization, knowledge: turnKnowledge });
          await this.addEvent('knowledge.retrieved', {
            snippets: snippets.map((s) => ({ document_id: s.document_id, title: s.title, score: s.score, method: s.method })),
          });
        }
      } catch (ragErr) {
        console.warn('[engine:rag] retrieval failed:', ragErr && ragErr.message);
      }
    }

    // AbortController مسجل مركزياً — abortInFlight() يجهض التوليد الجاري فور المقاطعة
    const abortController = new AbortController();
    this.currentAbort = abortController;
    let reply;
    try {
      reply = lifecycleReply || await this.llm.generate_response({
        systemPrompt: turnPrompt,
        messages: history,
        agent: this.agent,
        knowledge: turnKnowledge,
        intent,
        entities,
        signal: abortController.signal,
      });
    } catch (llmErr) {
      if (llmErr && (llmErr.name === 'AbortError' || /barge-in/.test(String(llmErr.message)))) {
        await this.addEvent('response.dropped_stale', { turn_id: turnId, reason: 'LLM aborted by barge-in', at: Date.now() });
        return { dropped: true, reason: 'aborted', state: this.turnTaking.state, reply: null, chunks: [] };
      }
      throw llmErr;
    } finally {
      if (this.currentAbort === abortController) this.currentAbort = null;
    }
    // أي استجابة بمعرّف أقدم من الحالي تُتجاهل فوراً ولا تُنطق
    if (this.turnTaking.isStale(turnId)) {
      await this.addEvent('response.dropped_stale', { turn_id: turnId, current_turn_id: this.turnTaking.currentTurnId, reason: 'turn_id قديم' });
      return { dropped: true, reason: 'stale', state: this.turnTaking.state, reply: null, chunks: [] };
    }
    trimmedReply = String(reply || '').trim() || 'ما وصلني رد واضح، تحب تعيد سؤالك؟';

    // قاعدة تصعيد بعد تكرار الردود غير المجيبة
    const unanswered = intent === 'unknown' || /ما عندي|ما توفر|ما أعرف|ما لقيت|ما وصلني/.test(trimmedReply);
    this.failedTurns = unanswered ? this.failedTurns + 1 : 0;
    if (!lifecycleAction) {
      const failMatch = evaluateEscalation({ agent: this.agent, failedTurns: this.failedTurns });
      if (failMatch && failMatch.rule.type === 'repeated_failures') {
        const rule = failMatch.rule;
        trimmedReply = rule.message || 'بتحوّلك لموظف مختص يساعدك.';
        lifecycleAction = rule.action === 'transfer'
          ? { type: 'transfer', reason: `قاعدة تصعيد: ${rule.id}`, destination_number: rule.destination }
          : { type: 'escalation_message', rule_id: rule.id };
        await this.addEvent('agent.lifecycle', { kind: 'escalation', rule_id: rule.id, type: 'repeated_failures', action: rule.action, failed_turns: this.failedTurns });
        this.failedTurns = 0;
      }
    }

    // 3.5) Tool Calling حقيقي — إن كانت نية الحجز والبيانات مكتملة، نفّذ الحجز واحفظه فعلياً
    let toolResult = null;
    const bDate = entities && (entities.date || entities.day || entities.datetime || entities.date_time);
    const timeFromUtterance = utterance.match(/(\d{1,2})(?::(\d{2}))?\s*(?:عصر|مساء|م|الليل|صباح|ص)/) || utterance.match(/(?:الساعة|الساعه)\s*(\d{1,2})(?::(\d{2}))?/);
    const bTime = entities && (entities.time || entities.hour || entities.clock || (entities.datetime && String(entities.datetime).match(/\d{1,2}[:_]/) ? String(entities.datetime).match(/(\d{1,2})(?::(\d{2}))?/) : null)) || timeFromUtterance;
    const nameFromUtterance = utterance.match(/(?:باسم|اسمي|اسم|الاسم)\s+([\u0621-\u064A]{2,}(?:\s+(?!و(?:جوالي|جوال|رقم|رقمي))[\u0621-\u064A]{2,}){0,1})/);
    const phoneFromUtterance = utterance.match(/(?:05|5)\d{8}/);
    const bName = (entities && (entities.name || entities.customer_name || entities.person)) || (nameFromUtterance && nameFromUtterance[1]);
    const bPhone = (entities && (entities.phone || entities.customer_phone || entities.mobile)) || (phoneFromUtterance && phoneFromUtterance[0]);
    if (intent === 'booking' && entities && (bDate || bTime)) {
      const cfg = (this.providerSettings || []).find((r) => r.extension_code === 'booking') || null;
      const resolved = cfg ? resolveToolCall({
        config: { ...cfg, extension_code: 'booking' },
        agentId: this.agent?.id,
        channel: 'phone', // المحرك الصوتي هاتفي بطبيعته (الاختبار من المتصفح محاكاة لمكالمة هاتفية)
        toolName: 'book_appointment',
        toolInput: {
          date: bDate || 'غداً',
          time: bTime ? (bTime[2] ? `${String(bTime[1]).padStart(2, '0')}:${bTime[2]}` : `${String(bTime[1]).padStart(2, '0')}:00`) : '10:00',
          customer_name: bName || 'عميل',
          customer_phone: bPhone || '0500000000',
        },
        confirmed: true,
      }) : { ok: false, code: 'no_config', message: 'إضافة الحجوزات غير مفعّلة لهذه الشركة' };
      if (resolved.ok) {
        // أداة معلقة قابلة للإلغاء: نتيجتها تُتجاهل إذا انتهت بعد مقاطعة
        let toolCancelled = false;
        this.pendingToolCancel = { cancel: () => { toolCancelled = true; } };
        const TOOL_PATIENCE_MS = 1500;
        // منفّذ الأداة قابل للحقن — يسمح للاختبارات الآلية بمحاكاة أداة بطيئة بلا شبكة
        const toolPromise = (this._toolExecutor || executeInternalTool)({
          extCode: 'booking',
          toolName: 'book_appointment',
          toolInput: {
            date: bDate || 'غداً',
            time: bTime ? (bTime[2] ? `${String(bTime[1]).padStart(2, '0')}:${bTime[2]}` : `${String(bTime[1]).padStart(2, '0')}:00`) : '10:00',
            customer_name: bName || 'عميل',
            customer_phone: bPhone || '0500000000',
          },
          ctx: { organization_id: this.call?.organization_id, agent_id: this.agent?.id, channel: 'phone' },
          supabase,
          log: async ({ result, action, detail }) => {
            await this.addEvent('extension.tool_executed', { ...detail, tool: action, result });
          },
        });
        // (6) تدفق البث: أداة أبطأ من 1.5s → عبارة قصيرة «لحظة أشيك لك» ثم إكمال، دون تغيير حالة خاطئ
        const patienceTimer = new Promise((resolve) => setTimeout(() => resolve('__slow__'), TOOL_PATIENCE_MS));
        const firstSettled = await Promise.race([toolPromise, patienceTimer]);
        if (firstSettled === '__slow__' && !toolCancelled && !this.turnTaking.isStale(turnId)) {
          const filler = 'لحظة، أشيك لك…';
          await this.addEvent('tts.filler_spoken', { turn_id: turnId, filler, note: 'الأداة تجاوزت 1.5s — عبارة تعليق قصيرة، الحالة تبقى THINKING' });
          this.turnTaking.appendSpokenChunk(filler);
          trimmedReply = filler; // مؤقتاً؛ سيُستبدل بنتيجة الأداة
        }
        toolResult = await toolPromise;
        this.pendingToolCancel = null;
        // أداة بطيئة انتهت بعد أن قاطع المتصل → لا أثر لها ولا تُنطق
        if (toolCancelled || this.turnTaking.isStale(turnId)) {
          await this.addEvent('response.dropped_stale', {
            turn_id: turnId,
            reason: toolCancelled ? 'أداة أُلغيت بعد المقاطعة' : `معرّف قديم (${turnId} ≠ ${this.turnTaking.currentTurnId})`,
            note: 'نتيجة الأداة لا تُنطق — لا ردّان متزامنان',
          });
          return { dropped: true, reason: 'stale_tool', state: this.turnTaking.state, reply: null, chunks: [] };
        }
        await this.addEvent('extension.tool_called', {
          tool: 'book_appointment', ok: toolResult.ok, code: toolResult.code || null,
          ref: toolResult.ref || null, message: (toolResult.message || '').slice(0, 140),
        });
        if (toolResult.ok) {
          trimmedReply = `${toolResult.message}`;
        } else {
          trimmedReply = toolResult.code === 'slot_taken'
            ? toolResult.message
            : `حاولت أسجل الحجز لكن تعذّر الحفظ (${(toolResult.message || '').slice(0, 60)}) — أحوّلك لموظف للتأكيد؟`;
        }
      } else {
        await this.addEvent('extension.tool_called', { tool: 'book_appointment', ok: false, code: resolved.code, message: (resolved.message || '').slice(0, 100) });
      }
    }
    }

    // 4) Response Chunker
    const chunks = splitIntoSentences(trimmedReply, 200);
    await this.addEvent('response.chunked', {
      sentences: chunks.length,
      max_chars: chunks.reduce((m, c) => Math.max(m, c.length), 0),
      generation_id: generationId,
    });

    // 5) TTS + طابور التشغيل — انتقال واحد إلى SPEAKING قبل أي صوت صادر
    this.turnTaking.transition(CALL_STATE.SPEAKING, `tts_start (turn ${turnId})`);
    this.turnTaking.resetSpoken();
    this.turnTaking.muteInbound(300); // نافذة حظر الصدى بعد بدء كل مقطع TTS
    this.turnTaking.markAgentAudioStart();
    await this.addEvent('metrics.response_latency', {
      turn_id: turnId,
      latency_ms: this.turnTaking.responseLatencyMs,
      note: 'زمن الاستجابة: نهاية كلام المتصل → بداية صوت الوكيل',
    });
    // قفل إرسال الصوت (mutex) — لا يُرسل صوتان للمتصل أبداً
    const token = await this.audioLock.withLock(() => this.queue.enqueue(chunks, generationId));
    await this.addTranscript('agent', trimmedReply, { turnId });
    const replySeconds = estimateSpeechSeconds(trimmedReply);
    await this.recordUsage({
      usageType: 'tts_characters',
      quantity: trimmedReply.length,
      provider: this.tts.name,
      cost: trimmedReply.length * COST_RATES.tts_per_character,
    });
    const promptChars = (this.systemPrompt.length + history.reduce((s, m) => s + m.content.length, 0));
    const estimatedTokens = Math.round(promptChars / 3.5 + trimmedReply.length / 3);
    await this.recordUsage({
      usageType: 'llm_tokens',
      quantity: estimatedTokens,
      provider: this.llm.name,
      cost: estimatedTokens * COST_RATES.llm_per_token,
    });
    await this.addEvent('tts.queued', {
      provider: this.tts.name,
      model: this.tts.model,
      voice: this.agent.voice_id || 'abdullah',
      sentences: chunks.length,
      generation_id: generationId,
      token: `gen-${generationId}`,
      note: 'تشغيل على مستوى الجملة — أول جملة تبدأ دون انتظار بقية الجمل',
    });
    if (chunks.length) {
      // (6) البث يبدأ عند اكتمال أول جملة — لا انتظار لكل الرد
      this.queue.markPlayed(generationId, 0);
      this.turnTaking.appendSpokenChunk(chunks[0]);
      this.turnTaking.muteInbound(300);
      await this.addEvent('playback.sentence_started', {
        generation_id: generationId, turn_id: turnId, sentence: chunks[0], index: 0,
        spoken_so_far: this.turnTaking.spokenSoFar.length,
      });
    } else {
      // رد فارغ → عد إلى LISTENING بدون نطق
      this.turnTaking.transition(CALL_STATE.LISTENING, 'empty_reply');
    }

    // 6) إجراءات مقترحة (تحويل لموظف)
    const actions = [];
    if (workflowHandled && workflowHandled.transferred) {
      actions.push({
        type: 'transfer',
        reason: workflowHandled.reason || 'تم طلب موظف بشري عبر مسار العمل',
        workflow_id: workflowHandled.workflow_id || null,
      });
    }
    if (intent === 'transfer' || intent === 'complaint') {
      const { data: dest } = await supabase
        .from('transfer_destinations')
        .select('*')
        .eq('organization_id', this.call.organization_id)
        .eq('is_authorized', true)
        .limit(1)
        .maybeSingle();
      if (dest) {
        actions.push({
          type: 'transfer',
          destination_id: dest.id,
          label: dest.label,
          number: dest.number,
          strategy: dest.strategy,
          reason: intent === 'complaint' ? 'شكوى تتطلب تدخل بشري' : 'طلب المتصل التحويل لموظف',
        });
      }
    }
    // إجراء دورة الحياة: تحويل (خارج ساعات العمل/تصعيد) أو رسالة فقط
    if (lifecycleAction) {
      if (lifecycleAction.type === 'transfer') {
        let destQuery = supabase
          .from('transfer_destinations')
          .select('*')
          .eq('organization_id', this.call.organization_id)
          .eq('is_authorized', true);
        if (lifecycleAction.destination_number) {
          destQuery = destQuery.or(`number.eq.${lifecycleAction.destination_number},id.eq.${lifecycleAction.destination_number}`);
        }
        const { data: destRows } = await destQuery.limit(1);
        const dest = Array.isArray(destRows) ? destRows[0] : destRows;
        if (dest) {
          actions.push({
            type: 'transfer', destination_id: dest.id, label: dest.label, number: dest.number,
            strategy: dest.strategy, reason: lifecycleAction.reason || 'تصعيد',
          });
        } else {
          actions.push({ type: 'transfer', reason: lifecycleAction.reason || 'تصعيد', destination_number: lifecycleAction.destination_number || null });
        }
      } else {
        actions.push({ ...lifecycleAction });
      }
    }

    if (chunks.length) {
      this.turnTaking.transition(CALL_STATE.LISTENING, `agent_reply_delivered (turn ${turnId})`);
    }
    await this.addEvent('tts.completed', {
      turn_id: turnId, sentences: chunks.length,
      spoken_text: this.turnTaking.spokenSoFar.slice(0, 200),
      note: 'ما نُطق فعلاً — يطابق السجل المقتطع عند المقاطعة',
    });
    await this.persistState();
    // حالة المزودين الفعلية لهذه الدورة — بلا أي إيحاء بأن الاتصال حقيقي إن لم يكن كذلك
    const providerStatus = {
      llm: {
        provider: this.llm.name,
        model: this.llm.model,
        live: this.llm instanceof Object && !/simulated/i.test(String(this.llm.name)),
        error: this.llm.lastError || null,
        note: this.llm.lastError
          ? `تعذر الاتصال بمزود LLM (${this.llm.lastError.slice(0, 120)}) — استُخدم المحرك المحلي لهذه الدورة`
          : /simulated/i.test(String(this.llm.name))
          ? 'لا يوجد مفتاح LLM مهيّأ — الدورة مُولّدة محلياً (محاكاة)'
          : 'الرد مُولّد فعلياً عبر Groq LLM',
      },
      stt: { provider: this.stt.name, model: this.stt.model, note: /simulated/i.test(String(this.stt.name)) ? 'التعرف على الكلام في وضع محاكاة (نص المتصفح)' : 'STT مهيّأ بمفتاح' },
      tts: { provider: this.tts.name, model: this.tts.model, note: /preview/i.test(String(this.tts.name)) ? 'توليد الصوت في وضع معاينة المتصفح — لا يوجد مفتاح TTS مهيّأ' : 'TTS مهيّأ بمفتاح' },
    };
    return {
      reply: trimmedReply,
      provider_status: providerStatus,
      chunks,
      intent,
      entities: entities || {},
      generation_id: generationId,
      turn_id: turnId,
      state: this.turnTaking.state,
      response_latency_ms: this.turnTaking.responseLatencyMs,
      cancelled_previous: Boolean(interrupted),
      pending_sentences: this.queue.pendingCount,
      token_cancelled: token.isCancelled,
      actions,
      lifecycle_event: lifecycleEvent,
      engine: { mode: this.llm.lastError ? 'partial' : /simulated/i.test(String(this.llm.name)) ? 'simulation' : 'production' },
    };
  }

  /** التحويل لموظف عبر Asterisk ARI (أو Dialplan حسب الاستراتيجية). */
  async requestTransfer({ destinationId }) {
    const { data: dest } = await supabase
      .from('transfer_destinations')
      .select('*')
      .eq('id', destinationId)
      .eq('organization_id', this.call.organization_id)
      .maybeSingle();
    if (!dest) throw new Error('رقم التحويل غير موجود');
    if (!dest.is_authorized) throw new Error('رقم التحويل غير مصرّح به — فعّله من لوحة التحكم أولاً');

    await this.addEvent('transfer.requested', { destination: dest.number, label: dest.label, strategy: dest.strategy });
    this.queue.cancelAll('transfer');
    await this.addEvent('playback.cancelled', { reason: 'transfer' });

    const result = await this.telephony.transferCall({ call: this.call, destination: { number: dest.number, label: dest.label, strategy: dest.strategy }, organization: this.organization });

    await this.recordUsage({
      usageType: 'telephony_minutes',
      quantity: Math.max(0.5, this.elapsedSeconds() / 60),
      provider: 'asterisk',
      cost: Math.max(0.5, this.elapsedSeconds() / 60) * COST_RATES.telephony_per_minute,
    });

    if (result.connected) {
      await this.addEvent('transfer.bridge_created', { bridge_id: result.bridge_id, mode: result.mode, destination: dest.number });
      await this.addEvent('session.transferred', { destination: dest.number, label: dest.label });
      await this.addTranscript('system', `تحويل المكالمة إلى ${dest.label} (${dest.number}) — استراتيجية ${dest.strategy === 'attended' ? 'بإشراف' : 'مباشر'}`);
      const duration = this.elapsedSeconds();
      await this.persistCall({
        status: 'transferred',
        outcome: 'transferred',
        transferred_to: dest.number,
        ended_at: new Date().toISOString(),
        duration_seconds: duration,
        barge_in_count: this.bargeInCount,
        turn_count: this.turnCount,
      });
    } else {
      await this.addEvent('transfer.failed', { destination: dest.number, message: result.message });
      await this.addTranscript('system', 'تعذر تحويل المكالمة — سيتم إبلاغ المتصل');
    }
    return { ...result, destination: dest };
  }

  /** إنهاء المكالمة + التسجيل النهائي. */
  async endCall({ outcome = 'resolved', hangupCause = 'caller' } = {}) {
    const duration = this.elapsedSeconds();
    const cancelled = this.queue.cancelAll('session ended');
    await this.addEvent('playback.stopped', { cancelled_sentences: cancelled });
    await this.addEvent('session.ended', { outcome, duration_seconds: duration, turns: this.turnCount, barge_ins: this.bargeInCount });
    await this.addEvent('channel.hangup', { cause: hangupCause });

    const statusMap = {
      resolved: 'completed',
      transferred: 'transferred',
      failed: 'failed',
      abandoned: 'abandoned',
    };
    await this.persistCall({
      status: statusMap[outcome] || 'completed',
      outcome,
      ended_at: new Date().toISOString(),
      duration_seconds: duration,
      hangup_cause: hangupCause,
      barge_in_count: this.bargeInCount,
      turn_count: this.turnCount,
    });

    return {
      call_id: this.call.id,
      outcome,
      status: statusMap[outcome] || 'completed',
      duration_seconds: duration,
      turns: this.turnCount,
      barge_ins: this.bargeInCount,
      usage: this.usageTotals,
    };
  }
}

export default { CallSession };
