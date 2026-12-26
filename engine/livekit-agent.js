/**
 * LiveKit — وكيل صوتي على الخادم (Node), بث تدريجي (streaming) مع VAD ومقاطعة (barge-in).
 *
 * - STT: Deepgram Streaming (fallback دفعي إن لم يوجد مفتاح) مع ثقة وفلترة ضجيج.
 * - LLM: Groq بث رموز (stream_tokens).
 * - TTS: Groq Orpheus على مستوى العبارة (ChunkedTtsPipeline) → PCM.
 * - VAD: SpeechSegmenter لكشف بداية/نهاية كلام ومقاطعة (barge-in) بسرعة.
 * - الحجز: يجمع اليوم والوقت ورقم الجوال، يتحقق من الرقم، ثم يسجّل الحجز.
 * - طلب موظف: يسجّل طلب تواصل بصدق (لا وعد تحويل غير ممكن).
 */
import { Room, RoomEvent, TrackKind, TrackSource, AudioStream, AudioSource, LocalAudioTrack, AudioFrame } from '@livekit/rtc-node';
import { AccessToken } from 'livekit-server-sdk';
import { createDeepgramStreaming, createDeepgramBatch } from './providers/deepgram.js';
import { getLLMProvider } from './providers/llm.js';
import { getTTSProvider, ORPHEUS_SA_SAMPLE_RATE } from './providers/tts.js';
import { buildSystemPrompt } from './conversation.js';
import { runLiveWorkflowTurn, triggerForCallSource } from './workflow-runtime.js';
import { assertCallAllowed } from './usage-limits.js';
import { SentenceAssembler } from './realtime/sentences.js';
import { SpeechSegmenter } from './providers/vad.js';
import { createOrpheusPipeline } from './realtime/orpheus-pipeline.js';
import {
  looksLikeNoise, isGreetingOnly, hasGreeting, hasHumanRequest, normalizeArabicText,
} from './voice/arabic-utils.js';
import {
  createBookingFlow, handleBookingTurn, markBookingSaved, bookingSummarySpoken,
} from './voice/booking-flow.js';

const SAMPLE_RATE_IN = 48000;
const TTS_SAMPLE_RATE = ORPHEUS_SA_SAMPLE_RATE;
const SILENCE_THRESHOLD = 0.015;
const LOW_CONFIDENCE = 0.45;
const MAX_CLARIFY = 2;
// نافذة الصدى: بعد توقف صوت الوكيل بقليل قد يعود صوته من مكبر المتصل إلى الميكروفون
const ECHO_TAIL_MS = 700;
const ECHO_TEXT_TAIL_MS = 2500;

function rmsPcm(pcm) {
  if (!pcm || !pcm.length) return 0;
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i] / 32768;
    sum += v * v;
  }
  return Math.sqrt(sum / pcm.length);
}

// تعليمات المكالمة الصوتية فوق تعليمات الوكيل المشتركة.
const VOICE_ADDENDUM = [
  'في هذه المكالمة الصوتية:',
  '- أجب عن سؤال المتصل مباشرة في أول جملة، ثم أضف تفصيلاً قصيراً إن لزم. لا تكتفِ بعبارة عامة مثل «كيف أقدر أساعدك» إذا كان السؤال واضحاً.',
  '- لا تكرر التحية بعد أول رد. إذا سلّم المتصل مرة أخرى فرد «حياك الله» فقط ثم أكمل.',
  '- أجب بجملة أو جملتين مكتملتين. لا تنهِ ردك بنقطة مبتورة.',
  '- لا تقل إنك «ستحوّل الآن»؛ التحويل غير متاح في مكالمة الموقع. عند طلب موظف بشري قل إنك سجّلت طلب تواصل وسيتصل به الفريق، واطلب رقم الجوال إن لم يكن معروفاً.',
  '- للحجز: اجمع الخدمة واليوم والوقت ورقم الجوال. لا تطلب معلومة موجودة في «بيانات المكالمة» أدناه.',
  '- لا تقل إن الحجز تم قبل أن يظهر في «بيانات المكالمة» أنه مسجل برقم مرجعي. النظام يقرأ الملخص ويسأل المتصل «صح؟» — إن كان بانتظار التأكيد فاطلب التأكيد أو التصحيح.',
  '- عند قراءة رقم الجوال اقرأه كلمات (مثال: خمسة صفر واحد...) للتأكيد.',
  '- إذا سجّل النظام الحجز، أكّد للمتصل واذكر رقم الحجز المرجعي مرة واحدة.',
  '- لا تختلق أسعاراً أو مواعيد أو خدمات غير موجودة في معرفة الشركة.',
].join('\n');

const GREETING_REPLY_WITH_SALAM = 'وعليكم السلام، حياك الله. وش أقدر أخدمك فيه؟';
const GREETING_REPLY = 'هلا بك، حياك الله. وش أقدر أخدمك فيه؟';
const CLARIFY_REPLY = 'المعذرة، ما سمعتك زين. تعيد لو سمحت؟';
const EMPTY_REPLY_FALLBACK = 'المعذرة، ما وصلني رد واضح. تعيد سؤالك لو سمحت؟';

function abortError() {
  const e = new Error('تم إلغاء الدورة (barge-in)');
  e.name = 'AbortError';
  return e;
}

export class LiveKitAgent {
  constructor({
    url, apiKey, apiSecret, roomName,
    agent = null, organization = null, knowledge = null,
    callId = null, source = 'website_widget',
    onTranscript = null, onEvent = null, onBooking = null, onEnd = null,
  }) {
    this.url = url;
    this.apiKey = apiKey;
    this.apiSecret = apiSecret;
    this.roomName = roomName;
    this.room = null;
    this.audioSource = null;
    this.localTrack = null;
    this.running = false;
    this.stopped = false;
    this.idleTimer = null;
    // في حاوية LiveKit Cloud: مهلة أقصر (LIVEKIT_IDLE_TIMEOUT_MS=15000) كي لا تُحتسب دقائق بعد انتهاء المتصل
    this.idleTimeoutMs = Math.max(5_000, Number(process.env.LIVEKIT_IDLE_TIMEOUT_MS) || 90_000);

    this.agent = agent;
    this.organization = organization;
    this.knowledge = knowledge || { profile: {}, faqs: [] };
    this.callId = callId || null;
    this.channelSource = source || 'website_widget';
    this.workflowTrigger = triggerForCallSource(this.channelSource);
    this.systemPrompt = `${buildSystemPrompt({ agent: agent || {}, organization: organization || {}, knowledge: this.knowledge })}\n${VOICE_ADDENDUM}`;
    this.voiceId = (agent && agent.voice_id) || 'abdullah';
    this.greeting = (agent && agent.greeting) ? String(agent.greeting).trim() : '';
    this.history = [];

    this.llm = getLLMProvider({});
    this.tts = getTTSProvider({});
    this.tts.defaultVoice = this.voiceId;
    this.sttStreamingFactory = () => createDeepgramStreaming({ sampleRate: SAMPLE_RATE_IN });
    this.sttBatch = createDeepgramBatch();

    this.participants = new Map();
    this.agentSpeaking = false;
    this.processing = false;
    this._greetingActive = false;
    this.agentSpeechStartedAt = 0;
    this.abortController = null;
    this.pipeline = null;
    this.keepAliveTimer = null;
    this.pendingText = '';
    this.lastOutputRms = 0;
    this.lastOutputAt = 0;
    this.agentAudioText = '';
    this.lastAbortCause = null;

    // خطّافات التسجيل (لوحة المكالمات) — اختيارية
    this.onTranscript = typeof onTranscript === 'function' ? onTranscript : null;
    this.onEvent = typeof onEvent === 'function' ? onEvent : null;
    this.onBooking = typeof onBooking === 'function' ? onBooking : null;
    this.onEnd = typeof onEnd === 'function' ? onEnd : null;

    // حالة الحجز وطلب الموظف
    this.booking = createBookingFlow();
    this.callback = { requested: false, phone: null, saved: false };
    this.greeted = false;
    this.clarifyCount = 0;
    this.lastClarifyAt = 0;
    this.turnIndex = 0;
  }

  emitEvent(type, payload = {}) {
    if (!this.onEvent) return;
    try { this.onEvent(type, payload); } catch { /* ok */ }
  }

  /** يبثّ نص المحادثة للمتصفح (ويدجت) ويسجّله في قاعدة البيانات. */
  emitTranscript(speaker, text) {
    const content = String(text || '').trim();
    if (!content) return;
    if (this.onTranscript) { try { this.onTranscript(speaker, content); } catch { /* ok */ } }
    try {
      const data = new TextEncoder().encode(JSON.stringify({ type: 'transcript', speaker, text: content }));
      void this.room?.localParticipant?.publishData(data, { reliable: true, topic: 'sawti.transcript' }).catch(() => {});
    } catch { /* ok */ }
  }

  /** بيانات المكالمة التي يعرفها النظام — تُضاف لتعليمات كل دور. */
  contextBlock() {
    const rows = [];
    if (this.booking.service) rows.push(`الخدمة المطلوبة: ${this.booking.service}`);
    if (this.booking.date) rows.push(`اليوم المطلوب: ${this.booking.date}`);
    if (this.booking.time) rows.push(`الوقت المطلوب: ${this.booking.time}`);
    if (this.booking.phone) rows.push(`رقم الجوال: ${this.booking.phone} (مؤكد من النظام)`);
    if (this.booking.awaiting_confirm) rows.push(`الحجز لم يُسجل بعد: بانتظار تأكيد المتصل — ${bookingSummarySpoken(this.booking)}.`);
    if (this.booking.saved && this.booking.code) rows.push(`الحجز مسجل برقم مرجعي: ${this.booking.code} — لا تطلب بيانات الحجز مرة أخرى.`);
    if (this.callback.saved) rows.push('طلب التواصل مع موظف بشري مسجل — لا تكرر الوعد بالتحويل.');
    if (!rows.length) return 'بيانات المكالمة الحالية: لم يُجمع شيء بعد.';
    return `بيانات المكالمة الحالية:\n${rows.map((r) => `- ${r}`).join('\n')}`;
  }

  promptForTurn() {
    return `${this.systemPrompt}\n\n${this.contextBlock()}`;
  }

  /** يسجّل الحجز بعد تأكيد المتصل، ويسجّل طلب التواصل مرة واحدة. */
  async persistOutcomes() {
    if (!this.booking.saved && this.booking.confirmed) {
      markBookingSaved(this.booking);
      if (this.callback.requested) this.callback.phone = this.booking.phone;
      if (this.onBooking) {
        try {
          await this.onBooking({ kind: 'booking', ...this.booking, requested_at: new Date().toISOString() });
        } catch (e) {
          console.error('[livekit-agent] booking save failed', e && e.message);
        }
      }
    }
    if (!this.callback.saved && this.callback.requested && this.booking.phone) {
      this.callback.saved = true;
      this.callback.phone = this.booking.phone;
      if (this.onBooking) {
        try {
          await this.onBooking({ kind: 'callback', phone: this.callback.phone, requested_at: new Date().toISOString() });
        } catch (e) {
          console.error('[livekit-agent] callback save failed', e && e.message);
        }
      }

    }
  }

  async start() {
    if (this.running) return;
    this.running = true;

    const token = new AccessToken(this.apiKey, this.apiSecret, { identity: 'sawti-agent', name: 'Sawti Agent', ttl: '2h' });
    token.addGrant({ room: this.roomName, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true });
    const jwt = await token.toJwt();

    this.room = new Room();
    this.room.on(RoomEvent.TrackSubscribed, (track, pub, participant) => {
      console.log('[livekit-agent] TrackSubscribed:', track.kind, participant.identity);
      if (track.kind !== TrackKind.KIND_AUDIO) return;
      this.handleAudioTrack(track, participant.identity);
    });
    this.room.on(RoomEvent.TrackSubscriptionFailed, (sid, reason, pub, participant) => {
      console.log('[livekit-agent] TrackSubscriptionFailed:', sid, reason, participant && participant.identity);
    });
    this.room.on(RoomEvent.ParticipantConnected, (p) => {
      console.log('[livekit-agent] ParticipantConnected:', p.identity);
      if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    });
    this.room.on(RoomEvent.ParticipantDisconnected, (p) => {
      this.removeParticipant(p.identity);
      this.scheduleIdleStop();
    });
    this.room.on(RoomEvent.DataReceived, (payload) => {
      try {
        const incoming = JSON.parse(new TextDecoder().decode(payload));
        if (!incoming || incoming.type !== 'text') return;
        const text = String(incoming.text || '').trim();
        if (text) void this.processTurn(text);
      } catch { /* ليست رسالة JSON صالحة */ }
    });
    await this.room.connect(this.url, jwt, { autoSubscribe: true });
    // انقطاع الغرفة (شبكة/رمز) ينهي المكالمة بدل ترك الوكيل يعمل بلا غرفة
    this.room.on(RoomEvent.Disconnected, () => { if (this.running) void this.stop('room_disconnected'); });

    this.audioSource = new AudioSource(TTS_SAMPLE_RATE, 1);
    this.localTrack = LocalAudioTrack.createAudioTrack('agent-voice', this.audioSource);
    await this.room.localParticipant.publishTrack(this.localTrack, { source: TrackSource.SOURCE_MICROPHONE });

    // غرفة بلا متصل بعد 90 ثانية تُغلق تلقائياً — لا وكلاء متروكين يعملون
    this.scheduleIdleStop();

    try { await this.tts.warm?.(); } catch { /* ok */ }
    if (this.greeting) {
      setTimeout(() => { if (this.running) void this.publishText(this.greeting, true); }, 1500);
      this.greeted = true;
      // publishText(isGreeting) يضيف الترحيب للتاريخ مرة واحدة
      this.emitTranscript('agent', this.greeting);
    }
  }

  scheduleIdleStop() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      const remaining = this.room ? this.room.remoteParticipants.size : 0;
      if (remaining === 0) { console.log('[livekit-agent] idle room — stopping'); void this.stop(); }
    }, this.idleTimeoutMs);
  }

  removeParticipant(identity) {
    const st = this.participants.get(identity);
    if (st) {
      try { st.stt?.close?.(); } catch { /* ok */ }
      try { st.stream?.close?.(); } catch { /* ok */ }
      this.participants.delete(identity);
    }
  }

  handleAudioTrack(track, identity) {
    if (this.participants.has(identity)) return;
    console.log('[livekit-agent] handleAudioTrack:', identity);
    const stt = this.sttStreamingFactory();
    const state = {
      identity,
      stt,
      stream: null,
      // 500ms كلام متواصل قبل اعتبار الصوت مقاطعة: صدى صوت الوكيل من سماعة
      // المتصل كان يُحسب مقاطعة بعد 250ms فيقطع الرد إلى كلمة واحدة.
      segmenter: new SpeechSegmenter({ silenceTimeoutMs: 700, incompleteSilenceTimeoutMs: 1400, minSpeechMs: 180, bargeInGuardMs: 500 }),
      currentText: '',
      confidence: null,
      // آخر لحظة سُمع فيها كلام حقيقي من المتصل (لتمييزه عن صدى صوت الوكيل)
      callerSpeechAt: 0,
      // هل أنهى المتصل جملته (speech_final/UtteranceEnd) وما زالت بانتظار دور الوكيل؟
      utteranceDone: false,
      lastKeepAliveAt: 0,
      running: true,
    };
    this.participants.set(identity, state);

    if (stt) {
      stt.open().then(() => { this.consumeSttEvents(state); }).catch((e) => console.error('[livekit-agent] stt open error', e && e.message));
    }

    const stream = new AudioStream(track, SAMPLE_RATE_IN, 1);
    state.stream = stream;

    (async () => {
      try {
        for await (const frame of stream) {
          if (!this.running || !state.running) break;
          const arr = frame.data; // Int16Array
          const buf = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
          const now = Date.now();
          const energy = rmsPcm(arr);
          // كتم الصدى: أثناء كلام الوكيل وبعيد انتهائه بقليل (ECHO_TAIL_MS) قد يعود
          // صوته من مكبر المتصل إلى الميكروفون. الصوت الأضعف من صوتنا الصادر بمرتين
          // يُعدّ صدى: لا يُرسل إلى STT ولا يُحسب كلاماً من المتصل ولا مقاطعة.
          const echoWindow = this.agentSpeaking || (this.lastOutputAt > 0 && now - this.lastOutputAt < ECHO_TAIL_MS);
          const echoLikely = echoWindow && this.lastOutputRms > 0.01 && energy < this.lastOutputRms * 2;
          if (stt) {
            if (!echoLikely) stt.sendAudio(buf);
            else if (now - state.lastKeepAliveAt > 3000) {
              state.lastKeepAliveAt = now;
              try { stt.keepAlive(); } catch { /* ok */ }
            }
          }
          const callerTalking = energy > SILENCE_THRESHOLD && !echoLikely;
          if (callerTalking) state.callerSpeechAt = now;
          const vad = state.segmenter.push({ speech: callerTalking, energy }, this.agentSpeaking);
          if (vad && vad.type === 'barge_in' && this.agentSpeaking && !this._greetingActive && (Date.now() - this.agentSpeechStartedAt) > 1500) {
            console.log('[livekit-agent] barge-in after', Date.now() - this.agentSpeechStartedAt, 'ms of agent speech');
            this.emitEvent('barge_in', { after_ms: Date.now() - this.agentSpeechStartedAt });
            this.bargeIn();
          }
        }
      } catch (e) {
        console.error('[livekit-agent] audio stream error', e && e.message);
      }
    })();
  }

  /** نص غير موثوق: نطلب التكرار بدل إرسال ضجيج للنموذج. */
  maybeClarify(reason) {
    if (this.agentSpeaking || this.processing) return;
    if (this.clarifyCount >= MAX_CLARIFY) return;
    if (Date.now() - this.lastClarifyAt < 6000) return;
    this.clarifyCount += 1;
    this.lastClarifyAt = Date.now();
    this.emitEvent('stt.low_confidence', { reason });
    void this.publishText(CLARIFY_REPLY);
  }

  /**
   * صدى صوت الوكيل يعود عبر ميكروفون المتصل فيُنسخ كنص. لا نرفض النص إلا إذا:
   * - نحن نرسل صوتاً الآن، و
   * - لم نرَ كلاماً حقيقياً من المتصل حديثاً، و
   * - كلمات النص تشبه كلمات الوكيل المنطوقة.
   * مقارنة مستوى الصوت وحدها كانت ترفض كلام المتصل أثناء دور الوكيل.
   */
  isLikelyEcho(state, text = '') {
    const now = Date.now();
    // يشمل ما بعد انتهاء كلام الوكيل: Deepgram يرسل النص النهائي متأخراً عن الصوت.
    // بلا صوت صادر حديثاً لا يمكن أن يكون النص صدى (مثلاً أثناء توليد الرد قبل TTS).
    if (!this.lastOutputAt || now - this.lastOutputAt > ECHO_TEXT_TAIL_MS) return false;
    const words = normalizeArabicText(text).split(/\s+/).filter((w) => w.length > 1);
    const spoken = new Set(normalizeArabicText(this.agentAudioText).split(/\s+/).filter(Boolean));
    if (!spoken.size) return false;
    if (!words.length) return true;
    const hits = words.filter((w) => spoken.has(w)).length / words.length;
    // كلام متصل حقيقي حديث يرفع العتبة كي لا تُرفض أسئلته التي تعيد كلمات الوكيل
    const recentCaller = state.callerSpeechAt && now - state.callerSpeechAt < 1200;
    return hits >= (recentCaller ? 0.75 : 0.6);
  }

  async consumeSttEvents(state) {
    const stt = state.stt;
    if (!stt) return;
    try {
      for await (const ev of stt.events()) {
        if (!this.running || !state.running) break;
        if (ev.type === 'final' && typeof ev.confidence === 'number') state.confidence = ev.confidence;
        if (ev.type === 'speech_started') {
          // لا نقاطع بسبب صدى صوتنا؛ نقاطع فقط إذا سُمع كلام حقيقي من المتصل
          const callerTalking = state.callerSpeechAt && Date.now() - state.callerSpeechAt < 1500;
          if (this.agentSpeaking && !this._greetingActive && callerTalking && (Date.now() - this.agentSpeechStartedAt) > 800) this.bargeIn();
        } else if (ev.type === 'final') {
          if (ev.text) {
            // نص يصل أثناء دور الوكيل لا يُهمل: إن لم يكن صدى نُبقيه للتكملة
            if (this.isLikelyEcho(state, ev.text)) continue;
            // الأرقام وحدها ليست ضجيجاً: العميل قد يقول الجوال أو الوقت أرقاماً فقط
            if (looksLikeNoise(ev.text) && !/\p{Nd}/u.test(ev.text)) {
              this.maybeClarify('noise');
              if (!this.agentSpeaking) { state.currentText = ''; state.utteranceDone = false; }
              continue;
            }
            state.currentText = (state.currentText + ' ' + ev.text).trim().slice(-600);
          }
          if (ev.speech_final && state.currentText) {
            if (this.agentSpeaking || this.processing) {
              // المتصل أنهى جملته والوكيل ما زال يتكلم: نُبقيها كاملة ونعالجها بعد الدور
              state.utteranceDone = true;
              continue;
            }
            const text = state.currentText;
            const confidence = state.confidence;
            state.currentText = '';
            state.confidence = null;
            state.utteranceDone = false;
            if (typeof confidence === 'number' && confidence < LOW_CONFIDENCE && text.split(' ').length <= 3) {
              this.maybeClarify('low_confidence');
              continue;
            }
            void this.processTurn(text);
          }
        } else if (ev.type === 'utterance_end') {
          if (!state.currentText) continue;
          if (this.agentSpeaking || this.processing) {
            state.utteranceDone = true;
            continue;
          }
          const text = state.currentText;
          state.currentText = '';
          state.confidence = null;
          state.utteranceDone = false;
          void this.processTurn(text);
        } else if (ev.type === 'error') {
          console.error('[livekit-agent] stt error', ev.text);
        }
      }
    } catch (e) {
      console.error('[livekit-agent] stt events error', e && e.message);
    }
  }

  bargeIn() {
    if (!this.agentSpeaking || !this.abortController) return;
    this.lastAbortCause = 'barge-in';
    try { this.abortController.abort('barge-in'); } catch { /* ok */ }
    if (this.pipeline) {
      try { this.pipeline.cancel('barge-in'); } catch { /* ok */ }
    }
    this.agentSpeaking = false;
    if (this.keepAliveTimer) { clearInterval(this.keepAliveTimer); this.keepAliveTimer = null; }
  }

  async processTurn(text) {
    console.log('[livekit-agent] processTurn:', text);
    if (!text || text.length < 2) return;
    if (this.processing) {
      this.pendingText = ((this.pendingText || '') + ' ' + text).trim();
      return;
    }
    this.processing = true;
    this.turnIndex += 1;
    const turnIndex = this.turnIndex;
    this.abortController = new AbortController();
    const signal = this.abortController.signal;
    this.agentSpeaking = true;
    this.agentSpeechStartedAt = Date.now();
    this.agentAudioText = '';

    this.emitTranscript('caller', text);

    // 1) فرض حصة الخطة قبل أي توليد (المكالمة الجارية تتوقف عند نفاد الدقائق)
    if (this.organization && this.organization.id) {
      try {
        await assertCallAllowed(this.organization.id);
      } catch (quotaErr) {
        if (quotaErr && quotaErr.statusCode === 402) {
          const limitMsg = 'انتهت دقائق الخطة لهذا الشهر. رقِّ الخطة أو انتظر بداية الشهر الجديد.';
          this.emitEvent('quota.blocked', { code: quotaErr.code || 'plan_minutes_exhausted', message: quotaErr.message });
          this.history.push({ role: 'caller', content: text });
          this.history.push({ role: 'agent', content: limitMsg });
          await this.speakShortReply(limitMsg);
          void this.stop();
          return;
        }
        throw quotaErr;
      }
    }

    // 2) سير العمل الحيّ: مسار نشط يطابق القناة → رد حتمي بلا LLM
    let workflowHandled = null;
    if (this.organization && this.organization.id) {
      try {
        workflowHandled = await runLiveWorkflowTurn({
          organizationId: this.organization.id,
          agentId: this.agent?.id || null,
          trigger: this.workflowTrigger,
          text,
          input: {},
          context: { call_id: this.callId, channel: this.channelSource },
          callId: this.callId,
        });
      } catch (wfErr) {
        console.error('[livekit-agent] workflow turn failed', wfErr && wfErr.message);
      }
    }
    if (workflowHandled && workflowHandled.handled && workflowHandled.reply) {
      this.emitEvent('workflow.executed', {
        workflow_id: workflowHandled.workflow_id,
        workflow_name: workflowHandled.workflow_name,
        status: workflowHandled.status,
        run_id: workflowHandled.run_id || null,
        transferred: Boolean(workflowHandled.transferred),
        waited_for: workflowHandled.waiting_for || null,
      });
      if (workflowHandled.transferred) this.callback.requested = true;
      this.history.push({ role: 'caller', content: text });
      this.history.push({ role: 'agent', content: workflowHandled.reply });
      await this.speakShortReply(workflowHandled.reply);
      return;
    }

    // الحجز لا يُحفظ قبل تأكيد المتصل للملخص
    const bookingStep = handleBookingTurn(this.booking, text);
    if (hasHumanRequest(text)) this.callback.requested = true;
    if (bookingStep.action === 'save') this.booking.confirmed = true;
    // نسجّل بعد التأكيد قبل الرد، حتى يذكر الوكيل رقم الحجز في نفس الجملة
    await this.persistOutcomes();

    // ملخص التأكيد أو الملخص المعدّل: نقرأه نحن حتى لا يُعاد صياغة يوم أو وقت خطأ
    if (bookingStep.message) {
      this.history.push({ role: 'caller', content: text });
      this.history.push({ role: 'agent', content: bookingStep.message });
      await this.speakShortReply(bookingStep.message);
      return;
    }

    // تحية فقط بعد الترحيب → رد قصير ثابت بدل تكرار الترحيب الكامل
    if (isGreetingOnly(text) && this.turnIndex > 1) {
      const reply = hasGreeting(text) ? GREETING_REPLY_WITH_SALAM : GREETING_REPLY;
      this.history.push({ role: 'caller', content: text });
      this.history.push({ role: 'agent', content: reply });
      await this.speakShortReply(reply);
      return;
    }

    const stt = [...this.participants.values()][0]?.stt;
    if (stt) this.keepAliveTimer = setInterval(() => { try { stt.keepAlive(); } catch { /* ok */ } }, 3000);

    const pipeline = createOrpheusPipeline({
      tts: this.tts,
      voice: this.tts.defaultVoice,
      maxChars: 110,
      prefetch: 3,
      maxQueued: 8,
      onEvent: () => {},
    });
    this.pipeline = pipeline;

    const assembler = new SentenceAssembler({ maxChars: 180, minChars: 12, firstMinChars: 2, firstMaxChars: 56, mergeFirstUnder: 18 });
    const startedAt = Date.now();
    let fullReply = '';
    let spokenText = '';
    let firstTokenMs = null;
    let firstAudioMs = null;

    const producer = (async () => {
      try {
        this.history.push({ role: 'caller', content: text });
        const tokenInput = {
          systemPrompt: this.promptForTurn(),
          messages: this.history.slice(-20),
          agent: this.agent || {},
          knowledge: this.knowledge,
          signal,
        };
        const stream = (typeof this.llm.stream_tokens === 'function')
          ? this.llm.stream_tokens(tokenInput)
          : (async function* () { const r = await this.llm.generate_response(tokenInput); if (r) yield r; }).call(this);
        for await (const token of stream) {
          if (signal.aborted) throw abortError();
          const t = typeof token === 'string' ? token : (token && token.text) || '';
          if (!t) continue;
          if (firstTokenMs == null) firstTokenMs = Date.now() - startedAt;
          fullReply += t;
          for (const seg of assembler.push(t)) {
            if (seg && seg.text) pipeline.push(seg.text, seg.index);
          }
        }
        for (const seg of assembler.flush()) {
          if (seg && seg.text) pipeline.push(seg.text, seg.index);
        }
      } catch (e) {
        if (e && e.name !== 'AbortError') console.error('[livekit-agent] llm error', e && e.message);
      } finally {
        pipeline.close();
      }
    })();

    try {
      for await (const chunk of pipeline.audio()) {
        if (signal.aborted) break;
        if (!chunk || !chunk.pcm) continue;
        if (firstAudioMs == null) firstAudioMs = Date.now() - startedAt;
        await this.publishPcm(chunk.pcm, chunk.sample_rate || TTS_SAMPLE_RATE, signal);
        spokenText += (spokenText ? ' ' : '') + (chunk.text || '');
        if (chunk.text) this.agentAudioText = (this.agentAudioText + ' ' + chunk.text).trim().slice(-500);
      }
    } catch (e) {
      if (e && e.name !== 'AbortError') console.error('[livekit-agent] publish error', e && e.message);
    }

    try { await producer; } catch { /* ok */ }
    if (!fullReply.trim()) console.error('[livekit-agent] llm empty — lastError:', this.llm && this.llm.lastError);

    // النموذج قد يُرجع نصاً بلا صوت (فشل TTS) → ننطق النص مرة واحدة
    if (!spokenText && fullReply.trim() && !signal.aborted) {
      await this.publishText(fullReply.trim());
      spokenText = fullReply.trim();
    }

    // رد فارغ: إعادة محاولة واحدة، ثم رد بديل مفيد (لا صمت ميت ولا جملة عامة بلا سياق)
    let finalReply = (spokenText || fullReply).trim();
    if (!finalReply && !signal.aborted) {
      this.emitEvent('response.empty', { turn: turnIndex, text: text.slice(0, 120) });
      try {
        const retry = await this.llm.generate_response({
          systemPrompt: this.promptForTurn(),
          messages: this.history.slice(-20),
          agent: this.agent || {},
          knowledge: this.knowledge,
        });
        if (retry && String(retry).trim()) {
          await this.publishText(String(retry).trim());
          finalReply = String(retry).trim();
        }
      } catch (e) {
        console.error('[livekit-agent] llm retry failed', e && e.message);
      }
    }
    if (!finalReply && !signal.aborted) {
      const fallback = this.booking.saved && this.booking.code
        ? `تم تسجيل حجزك ${this.booking.service || ''} ${this.booking.date || ''} ${String(this.booking.time || '').replace(/الساعه/g, 'الساعة')}، ورقم الحجز ${this.booking.code}. فريقنا بيتواصل معك للتأكيد.`
        : EMPTY_REPLY_FALLBACK;
      await this.publishText(fallback);
      finalReply = fallback;
    }

    console.log('[livekit-agent] LLM reply (full):', JSON.stringify(fullReply));
    console.log('[livekit-agent] spoken (full):', JSON.stringify(spokenText), '| aborted:', signal.aborted, '| cause:', this.lastAbortCause || 'none');

    if (finalReply) {
      this.history.push({ role: 'agent', content: finalReply });
      if (this.history.length > 40) this.history = this.history.slice(-40);
      this.emitTranscript('agent', finalReply);
      // رد مقطوع بلا نهاية جملة: يُسجَّل ليظهر في اللوحة (نموذج توقف مبكراً)
      if (!/[.!؟…]\s*$/.test(finalReply)) {
        this.emitEvent('response.truncated', { chars: finalReply.length, tail: finalReply.slice(-40) });
      }
    }

    this.emitEvent('metrics.voice_turn', {
      turn: turnIndex,
      first_token_ms: firstTokenMs,
      first_audio_ms: firstAudioMs,
      total_ms: Date.now() - startedAt,
      reply_chars: finalReply.length,
      aborted: signal.aborted,
      cause: this.lastAbortCause || null,
    });

    this.lastAbortCause = null;
    this.agentSpeaking = false;
    if (this.keepAliveTimer) { clearInterval(this.keepAliveTimer); this.keepAliveTimer = null; }
    this.pipeline = null;
    this.abortController = null;
    this.processing = false;
    this.flushPending();
    console.log('[livekit-agent] processTurn done. reply:', finalReply.slice(0, 120));
  }

  /** ينطق جملة ثابتة ثم ينهي الدور (تحية، سؤال تأكيد الحجز). */
  async speakShortReply(text) {
    this.emitTranscript('agent', text);
    await this.publishText(text);
    this.agentSpeaking = false;
    if (this.keepAliveTimer) { clearInterval(this.keepAliveTimer); this.keepAliveTimer = null; }
    this.abortController = null;
    this.processing = false;
    this.flushPending();
  }

  /**
   * بعد انتهاء دور الوكيل: يُرسل ما قاله المتصل أثناءه كاملاً، مرة واحدة.
   * النص الذي لم يُنهِه المتصل يبقى للدور التالي (لا جملة مبتورة).
   */
  flushPending() {
    if (this.agentSpeaking || this.processing) return;
    const parts = [];
    if (this.pendingText) { parts.push(this.pendingText); this.pendingText = ''; }
    for (const [, st] of this.participants) {
      if (!st.currentText || !st.utteranceDone) continue;
      parts.push(st.currentText);
      st.currentText = '';
      st.confidence = null;
      st.utteranceDone = false;
    }
    const text = parts.join(' ').trim();
    if (text) void this.processTurn(text);
  }

  /** نشر نص (ترحيب أو رد) عبر TTS+PCM بدون LLM. */
  async publishText(text, isGreeting = false) {
    if (!text || !this.audioSource) return;
    const ac = new AbortController();
    this.abortController = ac;
    this.agentSpeaking = true;
    this.agentSpeechStartedAt = Date.now();
    // نص المنطوق للمقارنة مع الصدى (الترحيب والردود القصيرة بلا LLM)
    this.agentAudioText = String(text).slice(-500);
    if (isGreeting) this._greetingActive = true;
    const pipeline = createOrpheusPipeline({
      tts: this.tts,
      voice: this.voiceId,
      maxChars: 110,
      prefetch: 3,
      maxQueued: 8,
      onEvent: () => {},
    });
    const assembler = new SentenceAssembler({ maxChars: 180, minChars: 12, firstMinChars: 2, firstMaxChars: 56, mergeFirstUnder: 18 });
    for (const seg of assembler.push(text)) pipeline.push(seg.text, seg.index);
    for (const seg of assembler.flush()) pipeline.push(seg.text, seg.index);
    pipeline.close();
    try {
      for await (const chunk of pipeline.audio()) {
        if (ac.signal.aborted) break;
        if (!chunk || !chunk.pcm) continue;
        await this.publishPcm(chunk.pcm, chunk.sample_rate || TTS_SAMPLE_RATE, ac.signal);
      }
    } catch (e) {
      console.error('[livekit-agent] publishText error', e && e.message);
    }
    this.agentSpeaking = false;
    this.abortController = null;
    this._greetingActive = false;
    if (isGreeting) this.history.push({ role: 'agent', content: text });
    // كلام المتصل أثناء التحية/الرد القصير يُعالج الآن بعد أن انتهى دورنا
    this.flushPending();
  }

  async publishPcm(pcmBuffer, sampleRate, signal) {
    if (!this.audioSource) return;
    const out = new Int16Array(pcmBuffer.buffer, pcmBuffer.byteOffset, Math.floor(pcmBuffer.byteLength / 2));
    let sum = 0;
    for (let i = 0; i < out.length; i += 16) { const v = out[i] / 32768; sum += v * v; }
    // تنعيم المستوى: آخر مقطع قد يكون صمتاً قصيراً فلا نفقد مستوى الصوت الصادر
    this.lastOutputRms = Math.max(Math.sqrt(sum / Math.max(1, Math.ceil(out.length / 16))), this.lastOutputRms * 0.95);
    this.lastOutputAt = Date.now();
    const samples = new Int16Array(pcmBuffer.buffer, pcmBuffer.byteOffset, Math.floor(pcmBuffer.byteLength / 2));
    const frameSamples = Math.max(1, Math.floor(sampleRate * 0.02));
    for (let i = 0; i < samples.length; i += frameSamples) {
      if (signal && signal.aborted) return;
      if (!this.running) return;
      const end = Math.min(i + frameSamples, samples.length);
      const frame = AudioFrame.create(sampleRate, 1, end - i);
      frame.data.set(samples.subarray(i, end));
      try {
        await this.audioSource.captureFrame(frame);
      } catch (e) {
        console.error('[livekit-agent] captureFrame error', e && e.message);
        return;
      }
    }
  }

  async stop(reason = 'livekit_disconnected') {
    if (this.stopped) return;
    this.stopped = true;
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    this.running = false;
    for (const [, st] of this.participants) {
      st.running = false;
      try { st.stt?.close?.(); } catch { /* ok */ }
    }
    this.participants.clear();
    if (this.abortController) {
      this.lastAbortCause = 'stop';
      try { this.abortController.abort('stop'); } catch { /* ok */ }
    }
    if (this.pipeline) {
      try { this.pipeline.cancel('stop'); } catch { /* ok */ }
    }
    if (this.keepAliveTimer) { clearInterval(this.keepAliveTimer); this.keepAliveTimer = null; }
    try { if (this.localTrack) await this.localTrack.close(); } catch { /* ok */ }
    try { if (this.room) await this.room.disconnect(); } catch { /* ok */ }
    this.room = null;
    this.audioSource = null;
    // await so the call record is closed in the database before the job exits
    if (this.onEnd) { try { await this.onEnd(reason); } catch { /* ok */ } }
  }
}

export default { LiveKitAgent };
