/**
 * Realtime Conversation State Machine — آلة حالات واحدة لكل جلسة صوتية.
 *
 * الحالات العشر المطلوبة صراحةً في تصميم ZION، ومصدر حقيقة واحد لكل
 * الجلسات (متصفح أو هاتف). كل انتقال يمر عبر transition() وتُسجَّل:
 * from / to / reason / at / seq، والانتقالات غير المسموحة تُرفض وتُسجَّل
 * (rejected) بدل أن تُغيّر الحالة — هذا ما يمنع «ردّين متزامنين» و«الصوت القديم».
 */

export const SESSION_STATE = Object.freeze({
  IDLE: 'IDLE',
  LISTENING: 'LISTENING',
  PROCESSING: 'PROCESSING',
  THINKING: 'THINKING',
  SPEAKING: 'SPEAKING',
  INTERRUPTED: 'INTERRUPTED',
  TOOL_EXECUTING: 'TOOL_EXECUTING',
  RECONNECTING: 'RECONNECTING',
  ENDED: 'ENDED',
  ERROR: 'ERROR',
});

export const STATE_AR = Object.freeze({
  IDLE: 'خاملة',
  LISTENING: 'تستمع',
  PROCESSING: 'تستقبل الكلام',
  THINKING: 'تفكّر',
  SPEAKING: 'تتحدث',
  INTERRUPTED: 'مقاطعة قيد المعالجة',
  TOOL_EXECUTING: 'تنفّذ إجراءً',
  RECONNECTING: 'تعيد الاتصال',
  ENDED: 'منتهية',
  ERROR: 'خطأ',
});

/** الجدول المسموح — كل ما ليس هنا يُرفض. ENDED نهائية بلا خروج. */
const ALLOWED = Object.freeze({
  IDLE: ['LISTENING', 'ERROR', 'ENDED'],
  LISTENING: ['PROCESSING', 'INTERRUPTED', 'RECONNECTING', 'ERROR', 'ENDED'],
  PROCESSING: ['THINKING', 'TOOL_EXECUTING', 'SPEAKING', 'LISTENING', 'INTERRUPTED', 'ERROR', 'ENDED'],
  THINKING: ['SPEAKING', 'TOOL_EXECUTING', 'LISTENING', 'INTERRUPTED', 'ERROR', 'ENDED'],
  TOOL_EXECUTING: ['THINKING', 'SPEAKING', 'LISTENING', 'INTERRUPTED', 'ERROR', 'ENDED'],
  SPEAKING: ['LISTENING', 'PROCESSING', 'INTERRUPTED', 'ERROR', 'ENDED'],
  INTERRUPTED: ['LISTENING', 'PROCESSING', 'ERROR', 'ENDED'],
  RECONNECTING: ['LISTENING', 'PROCESSING', 'ERROR', 'ENDED'],
  ENDED: [],
  ERROR: ['LISTENING', 'RECONNECTING', 'ENDED'],
});

export function canTransition(from, to) {
  if (from === to) return true;
  return (ALLOWED[from] || []).includes(to);
}

export class SessionStateMachine {
  /**
   * @param {{state?: string, onTransition?: (t: object) => void}} options
   */
  constructor({ state, onTransition } = {}) {
    this.state = Object.values(SESSION_STATE).includes(state) ? state : SESSION_STATE.IDLE;
    this.onTransition = typeof onTransition === 'function' ? onTransition : () => {};
    this.seq = 0;
    this.history = [];
    this.rejections = 0;
  }

  /** الانتقال الوحيد — يعيد نتيجة صريحة، ولا يغيّر الحالة عند الرفض. */
  transition(to, reason = '') {
    const from = this.state;
    const at = Date.now();
    if (from === to) return { ok: true, from, to, reason, at, seq: this.seq, noop: true };
    if (!canTransition(from, to)) {
      this.rejections += 1;
      const rejection = { ok: false, from, to, reason, at, seq: this.seq, rejected: true, note: 'انتقال غير مسموح — رُفضت الحالة كما هي' };
      this.history.push(rejection);
      this.onTransition(rejection);
      return rejection;
    }
    this.state = to;
    this.seq += 1;
    const entry = { ok: true, from, to, reason, at, seq: this.seq };
    this.history.push(entry);
    this.onTransition(entry);
    return entry;
  }

  get isTerminal() {
    return this.state === SESSION_STATE.ENDED;
  }

  snapshot() {
    return { state: this.state, seq: this.seq, transitions: this.history.length, rejections: this.rejections };
  }
}

export default { SESSION_STATE, STATE_AR, SessionStateMachine, canTransition };
