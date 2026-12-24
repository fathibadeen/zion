/**
 * RealtimeSession + Registry — جلسة مستقلة لكل مكالمة/متصفح.
 *
 * العزل بمستويين:
 *  1) عزل مستأجرين: كل جلسة تحمل organization_id، وget() لا يعيد جلسة شركة أخرى.
 *  2) عزل جلسات: registry بمفتاح session_id، ولكل جلسة سياقها وAbortController
 *     ومعرّف توليد مستقل — لا تسرّب سياق ولا صوت بين جلسات متزامنة.
 *
 * الانتهاء: end() يوقف كل شيء ويُعلَّم ENDED؛ sweep() يحذف الجلسات المنتهية/الخاملة
 * بعد ttlMs (جلسة مهجورة لا تظل في الذاكرة للأبد).
 */
import { SessionStateMachine, SESSION_STATE } from './states.js';
import { SessionMetrics } from './metrics.js';

let autoId = 0;

export class RealtimeSession {
  constructor({ organizationId, conversationId, agentId = null, channel = 'browser', ttlMs = 30 * 60 * 1000, now = () => Date.now(), metrics, log } = {}) {
    this.sessionId = `rts_${Date.now().toString(36)}_${(autoId += 1).toString(36)}`;
    this.conversationId = conversationId || null;
    this.organizationId = organizationId || null;
    this.agentId = agentId || null;
    this.channelType = channel === 'phone' ? 'phone' : 'browser';
    this.now = now;
    this.ttlMs = ttlMs;

    this.state = new SessionStateMachine({ state: SESSION_STATE.IDLE });
    this.transcript = [];          // [{role:'caller'|'agent', content, at, turn_id}]
    this.context = { messages: [], systemPrompt: null };
    this.activeGenerationId = 0;
    this.activeTtsId = null;
    this.controller = null;        // AbortController للتوليد الجاري
    this.pipeline = null;          // ChunkedTtsPipeline الجاري
    this.timestamps = { created_at: this.now(), updated_at: this.now(), ended_at: null, last_turn_at: null };
    this.metrics = metrics || new SessionMetrics({ sessionId: this.sessionId, log });
    this.reconnects = 0;
    this.turns = 0;
  }

  touch() {
    this.timestamps.updated_at = this.now();
  }

  /** دورة جديدة: معرّف يزداد — أي نتيجة بمعرّف أقدم تُهمل. */
  beginGeneration() {
    this.activeGenerationId += 1;
    this.controller = new AbortController();
    this.turns += 1;
    this.timestamps.last_turn_at = this.now();
    this.touch();
    return this.activeGenerationId;
  }

  get signal() {
    return this.controller ? this.controller.signal : null;
  }

  isStale(generationId) {
    return Number(generationId) !== this.activeGenerationId;
  }

  /**
   * مقاطعة فورية: أوقف الإلغاء + ألغِ خط الصوت + ازدد المعرّف.
   * لا تنتظر انتهاء LLM — هذا هو شرط barge-in.
   */
  interrupt(reason = 'barge-in') {
    this.metrics.mark('barge_in_handled');
    this.metrics.count('interrupted');
    const cancelled = this.pipeline ? this.pipeline.cancel(reason) : { cancelled: false };
    if (this.controller && !this.controller.signal.aborted) this.controller.abort(`interrupt:${reason}`);
    this.activeTtsId = null;
    this.activeGenerationId += 1;
    this.state.transition(SESSION_STATE.INTERRUPTED, reason);
    this.state.transition(SESSION_STATE.LISTENING, `${reason} handled`);
    this.touch();
    return { cancelled, generation: this.activeGenerationId };
  }

  addTranscript(role, content, turnId = this.activeGenerationId) {
    const entry = { role, content: String(content || ''), at: this.now(), turn_id: turnId };
    this.transcript.push(entry);
    this.context.messages.push({ role: role === 'caller' ? 'caller' : 'agent', content: entry.content });
    this.touch();
    return entry;
  }

  /** اقتطاع نص الوكيل إلى ما نُطق فعلاً عند المقاطعة. */
  trimAgentTranscript(spokenText) {
    const last = [...this.transcript].reverse().find((t) => t.role === 'agent');
    if (!last) return null;
    if (!spokenText) {
      this.transcript = this.transcript.filter((t) => t !== last);
      this.context.messages = this.transcript.map((t) => ({ role: t.role === 'caller' ? 'caller' : 'agent', content: t.content }));
      return { removed: true };
    }
    last.content = spokenText;
    this.context.messages = this.transcript.map((t) => ({ role: t.role === 'caller' ? 'caller' : 'agent', content: t.content }));
    return { trimmed: true, content: spokenText };
  }

  end(reason = 'session ended') {
    if (this.state.isTerminal) return { already: true };
    if (this.pipeline) this.pipeline.cancel(reason);
    if (this.controller && !this.controller.signal.aborted) this.controller.abort(reason);
    this.state.transition(SESSION_STATE.ENDED, reason);
    this.timestamps.ended_at = this.now();
    this.touch();
    return { ended: true };
  }

  get isExpired() {
    const ref = this.timestamps.ended_at || this.timestamps.updated_at;
    return this.now() - ref > this.ttlMs;
  }

  snapshot() {
    return {
      session_id: this.sessionId,
      conversation_id: this.conversationId,
      organization_id: this.organizationId,
      channel_type: this.channelType,
      state: this.state.state,
      generation_id: this.activeGenerationId,
      turns: this.turns,
      transcript: this.transcript,
      timestamps: this.timestamps,
      metrics: this.metrics.snapshot(),
    };
  }
}

export class RealtimeSessionRegistry {
  constructor({ ttlMs = 30 * 60 * 1000, maxSessions = 250, now = () => Date.now(), log } = {}) {
    this.ttlMs = ttlMs;
    this.maxSessions = Math.max(1, Number(maxSessions) || 250);
    this.now = now;
    this.log = log;
    this.sessions = new Map();
  }

  open({ organizationId, conversationId, agentId, channel = 'browser' } = {}) {
    if (!organizationId) throw new Error('organizationId مطلوب لعزل الجلسة');
    // سقف صلب للذاكرة داخل Worker: نظّف المنتهي أولاً ثم أزل الأقدم إن لزم
    if (this.sessions.size >= this.maxSessions) this.sweep();
    while (this.sessions.size >= this.maxSessions) {
      const oldest = this.sessions.keys().next().value;
      if (oldest === undefined) break;
      this.sessions.delete(oldest);
    }
    const session = new RealtimeSession({ organizationId, conversationId, agentId, channel, ttlMs: this.ttlMs, now: this.now, log: this.log });
    this.sessions.set(session.sessionId, session);
    return session;
  }

  /** وصول مقيد بالمستأجر: جلسة شركة أخرى تُعامل كغير موجودة. */
  get(sessionId, organizationId) {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    if (organizationId && session.organizationId !== organizationId) return null;
    if (session.state.state === SESSION_STATE.ENDED) return null;
    return session;
  }

  end(sessionId, organizationId, reason) {
    const session = this.get(sessionId, organizationId);
    if (!session) return null;
    const result = session.end(reason);
    return { ...result, session_id: sessionId };
  }

  /** إنهاء جلسات محرك مكالمة معيّنة عند إنهاء المكالمة — لا سياق يبقى معلقاً. */
  endByConversation(conversationId, organizationId, reason = 'call_ended') {
    let ended = 0;
    for (const session of this.sessions.values()) {
      if (session.conversationId !== conversationId) continue;
      if (organizationId && session.organizationId !== organizationId) continue;
      if (session.state.state === SESSION_STATE.ENDED) continue;
      session.end(reason);
      ended += 1;
    }
    return ended;
  }

  /** تنظيف الدوري — يمنع تراكم جلسات مهجورة. */
  sweep() {
    let removed = 0;
    for (const [id, session] of this.sessions) {
      if (session.state.state === SESSION_STATE.ENDED || session.isExpired) {
        this.sessions.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  get size() {
    return this.sessions.size;
  }

  get activeCount() {
    return [...this.sessions.values()].filter((s) => s.state.state !== SESSION_STATE.ENDED).length;
  }
}

/** سجل عام للعملية الحالية (Vercel: لكل نسخة — والجلسات قصيرة العمر). */
export const realtimeRegistry = new RealtimeSessionRegistry();

export default { RealtimeSession, RealtimeSessionRegistry, realtimeRegistry };
