/**
 * Turn-Taking Core — آلة حالات واحدة لكل مكالمة + أدوات منع الصدى والمقاطعة.
 *
 * المشكلة التي يعالجها هذا الملف:
 * كان المحرك يفتقر إلى "مصدر حقيقة واحد" لحالة المكالمة، فكانت مكونات
 * STT/LLM/TTS تعمل خارج سياق بعضها: ردّان متزامنان، صدى الوكيل يُعالج كلاماً
 * للمتصل، ومقاطعة يُعلنها العميل بلا تحقق. هذا الملف يفرض:
 *   LISTENING ⇄ THINKING → SPEAKING → LISTENING (وINTERRUPTED للمعالجة الذرية).
 * كل انتقال يمر عبر transition() واحدة تسجّل: القديمة، الجديدة، السبب، الوقت.
 */

/* ---------------------------- نص عربي معياري ---------------------------- */

export function normalizeArabic(text) {
  return String(text || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')   // تشكيل وتطويل
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\u0621-\u064Aa-zA-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function tokens(text) {
  return normalizeArabic(text).split(' ').filter((w) => w.length > 1);
}

/** هل تنتهي الجملة بمؤشر "كلام ناقص"؟ (يستدعي تمديد مهلة الصمت) */
export function looksIncomplete(text) {
  const t = normalizeArabic(text);
  if (!t) return false;
  const last = t.split(' ').pop() || '';
  const incompleteTails = ['و', 'او', 'ثم', 'بس', 'يعني', 'ابي', 'ابغى', 'ابغي', 'بغيت', 'ودي', 'كنت', 'عن', 'في', 'من', 'على', 'ان', 'لكن', 'حتى', 'الا', 'يا', 'هو', 'هي'];
  return incompleteTails.includes(last) || /[،,;؛]$/.test(String(text).trim());
}

/** أصوات التردد والسعال — ليست نهاية دور ولا تُرسل للنموذج. */
const FILLERS = new Set(['ممم', 'همم', 'امم', 'مم', 'هم', 'اه', 'اهه', 'ايه', 'اي', 'آه', 'اهم', 'اها', 'اههه', 'مممم', 'يعني', 'يع', 'بس', 'طيب', 'hmm', 'uh', 'كحه', 'كح', 'اتخشى', 'اخ']);
export function isFillerUtterance(text) {
  const t = normalizeArabic(text).replace(/\s+/g, ' ').trim();
  if (!t) return true;
  const words = t.split(' ');
  if (words.length > 3) return false;
  return words.every((w) => FILLERS.has(w) || /^(م|ه|ا|اه)+$/.test(w) || w.length <= 1);
}

/** تشابه نص STT مع ما ينطقه الوكيل (صدى). */
export function echoSimilarity(a, b) {
  const ta = tokens(a);
  const tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  const setB = new Set(tb);
  let hits = 0;
  for (const w of ta) if (setB.has(w)) hits += 1;
  const coverage = hits / ta.length;
  const jaccard = hits / (new Set([...ta, ...tb]).size);
  return Math.max(coverage, 0.35 * coverage + 0.65 * jaccard);
}

export function isEchoOfSpoken(sttText, spokenText, { threshold = 0.5 } = {}) {
  if (!spokenText || !sttText) return false;
  return echoSimilarity(sttText, spokenText) >= threshold;
}

/* ------------------------- آلة الحالات (FSM) ------------------------- */

export const CALL_STATE = {
  LISTENING: 'LISTENING',
  THINKING: 'THINKING',
  SPEAKING: 'SPEAKING',
  INTERRUPTED: 'INTERRUPTED',
};

const ALLOWED_TRANSITIONS = {
  [CALL_STATE.LISTENING]:  [CALL_STATE.THINKING, CALL_STATE.INTERRUPTED],
  [CALL_STATE.THINKING]:   [CALL_STATE.SPEAKING, CALL_STATE.INTERRUPTED, CALL_STATE.LISTENING],
  [CALL_STATE.SPEAKING]:   [CALL_STATE.INTERRUPTED, CALL_STATE.LISTENING],
  [CALL_STATE.INTERRUPTED]: [CALL_STATE.LISTENING],
};

const STATE_AR = {
  LISTENING: 'الاستماع',
  THINKING: 'التفكير',
  SPEAKING: 'النطق',
  INTERRUPTED: 'مقاطعة قيد المعالجة',
};

export class CallTurnTaking {
  /**
   * @param {{ state?: string, turnId?: number, onEvent?: Function, echoThreshold?: number, echoWindowMs?: number }} options
   */
  constructor({ state, turnId, onEvent, echoThreshold = 0.5, echoWindowMs = 300 } = {}) {
    this.state = state && Object.values(CALL_STATE).includes(state) ? state : CALL_STATE.LISTENING;
    this.turnId = Number.isFinite(turnId) ? turnId : 0;
    // معرّفات الأدوار التي أُلغيت بمقاطعة — نتيجتها لا تُنطق حتى لو لم تكن الأداة مسجلة بعد
    this.cancelledTurnIds = new Set();
    this.onEvent = typeof onEvent === 'function' ? onEvent : () => {};
    this.echoThreshold = echoThreshold;
    this.echoWindowMs = echoWindowMs;

    this.spokenText = '';
    this.spokenChunks = [];
    this.inboundMutedUntil = 0;
    this.callerSpeechEndedAt = null;
    this.agentAudioStartedAt = null;
    this.lastLatencyMs = null;
    this.transitionCount = 0;
  }

  /** الانتقال الوحيد المسموح — يسجّل القديمة/الجديدة/السبب/الوقت. */
  transition(next, reason) {
    const from = this.state;
    if (from === next) return { ok: true, from, to: next, reason, at: Date.now() };
    const allowed = ALLOWED_TRANSITIONS[from] || [];
    if (!allowed.includes(next)) {
      this.onEvent({ type: 'fsm.transition_rejected', from, to: next, reason, note: 'انتقال غير مسموح — الرفض يحمي من تداخل الأدوار' });
      return { ok: false, from, to: next, reason, at: Date.now() };
    }
    this.state = next;
    this.transitionCount += 1;
    this.onEvent({ type: 'fsm.state_changed', from, to: next, reason, at: Date.now(), state_ar: STATE_AR[next], seq: this.transitionCount });
    return { ok: true, from, to: next, reason, at: Date.now() };
  }

  get isListening() { return this.state === CALL_STATE.LISTENING; }
  get isThinking() { return this.state === CALL_STATE.THINKING; }
  get isSpeaking() { return this.state === CALL_STATE.SPEAKING; }
  get isInterrupted() { return this.state === CALL_STATE.INTERRUPTED; }

  /* --------------------------- منع الصدى --------------------------- */

  /** نافذة حظر قصيرة بعد بدء كل مقطع TTS — الصوت الوارد فيها لا يصل STT. */
  muteInbound(ms = this.echoWindowMs, at = Date.now()) { this.inboundMutedUntil = at + ms; }
  isInboundMuted(at = Date.now()) { return at < this.inboundMutedUntil; }

  setSpokenText(text) { this.spokenText = String(text || ''); }
  appendSpokenChunk(chunk) {
    const c = String(chunk || '').trim();
    if (!c) return;
    this.spokenChunks.push(c);
    this.spokenText = this.spokenChunks.join(' ');
  }
  get spokenSoFar() { return this.spokenChunks.join(' '); }
  resetSpoken() { this.spokenText = ''; this.spokenChunks = []; }

  /** فحص الصدى: هل نص STT يطابق ما ينطقه الوكيل؟ */
  checkEcho(sttText, at = Date.now()) {
    if (this.isInboundMuted(at)) {
      return { echo: true, similarity: 1, reason: 'echo_window' };
    }
    const similarity = echoSimilarity(sttText, this.spokenText);
    if (this.spokenText && similarity >= this.echoThreshold) {
      return { echo: true, similarity, reason: 'text_match' };
    }
    return { echo: false, similarity };
  }

  /* ------------------------ معرفات الأدوار ------------------------ */

  /** كل رد يحمل معرّفاً يزداد تدريجياً — أي استجابة بمعرّف أقدم تُتجاهل. */
  beginTurn() {
    this.turnId += 1;
    return this.turnId;
  }
  isStale(turnId) {
    const id = Number(turnId);
    return id !== this.turnId || this.cancelledTurnIds.has(id);
  }
  /** إبطال دور جارٍ بمقاطعة: أي نتيجة تصل بعده تُعتبر قديمة ولا تُنطق. */
  cancelTurn(turnId = this.turnId) {
    this.cancelledTurnIds.add(Number(turnId));
    if (this.cancelledTurnIds.size > 50) {
      const oldest = this.cancelledTurnIds.values().next().value;
      this.cancelledTurnIds.delete(oldest);
    }
  }
  get currentTurnId() { return this.turnId; }

  /* --------------------- زمن الاستجابة (Latency) --------------------- */

  markCallerSpeechEnd(at = Date.now()) { this.callerSpeechEndedAt = at; }
  markAgentAudioStart(at = Date.now()) {
    this.agentAudioStartedAt = at;
    if (this.callerSpeechEndedAt) {
      this.lastLatencyMs = Math.max(0, at - this.callerSpeechEndedAt);
    }
  }
  get responseLatencyMs() { return this.lastLatencyMs; }

  snapshot() {
    return {
      fsm_state: this.state,
      turn_id: this.turnId,
      transitions: this.transitionCount,
      spoken_chars: this.spokenText.length,
    };
  }
}

/* --------------------- قفل إرسال الصوت للمتصل --------------------- */

/** Mutex: لا يُرسل صوتان للمتصل في نفس الوقت أبداً. */
export class AudioSendLock {
  constructor() { this.queue = Promise.resolve(); this.busy = false; }
  withLock(fn) {
    const run = this.queue.then(async () => {
      this.busy = true;
      try { return await fn(); } finally { this.busy = false; }
    });
    this.queue = run.catch(() => {});
    return run;
  }
  get isBusy() { return this.busy; }
}

/* --------------- تحقق المقاطعة (Barge-in Verification) --------------- */

export const BARGE_IN_DEFAULTS = {
  minSpeechMs: 250,        // كلام متواصل ≥ 250ms
  maxMinSpeechMs: 300,
  energyFactor: 1.8,       // قوة أعلى من أرضية الضجيج
};

/**
 * المقاطعة الحقيقية تستوفي: مدة + طاقة + ليست صدى.
 * أي شيء آخر أثناء SPEAKING يُتجاهل (ضجيج/تنحنح/صدى).
 */
export function verifyBargeIn({ speechDurationMs = 0, energy = 0, noiseFloor = 0, isFinal = false, echo = false, agentSpeaking = true, minSpeechMs = BARGE_IN_DEFAULTS.minSpeechMs, energyFactor = BARGE_IN_DEFAULTS.energyFactor }) {
  const reasons = [];
  if (!agentSpeaking) reasons.push('agent_not_speaking');
  if (echo) reasons.push('echo_of_agent');
  if (speechDurationMs < minSpeechMs) reasons.push(`speech_${Math.round(speechDurationMs)}ms<${minSpeechMs}`);
  if (noiseFloor > 0 && energy < noiseFloor * energyFactor) reasons.push('energy_below_noise');
  if (!isFinal) reasons.push('partial_not_final');
  return { verified: reasons.length === 0, reasons };
}

export default { CallTurnTaking, AudioSendLock, CALL_STATE, verifyBargeIn, normalizeArabic, looksIncomplete, isFillerUtterance, isEchoOfSpoken, echoSimilarity, BARGE_IN_DEFAULTS };
