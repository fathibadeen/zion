/**
 * SessionMetrics — قياسات أداء الجلسة الصوتية لكل مرحلة.
 * القيم مقياسية، والعتبات قابلة للضبط (لا وعود بزمن مضمون):
 *   VOICE_BUDGET_FIRST_TOKEN_MS   (افتراضي 700)
 *   VOICE_BUDGET_FIRST_AUDIO_MS   (افتراضي 1200)
 *   VOICE_BUDGET_INTERRUPTION_MS  (افتراضي 150)
 *
 * كل سجل منظم يحمل session_id + turn_id فقط — بلا مفاتيح ولا صوت خام
 * ولا أرقام جوال (تقنيع أي نص قد يحويها في المفتاح `text_masked`).
 */

export function maskPhone(text, keep = 4) {
  const s = String(text || '');
  return s.replace(/(\+?\d{2,4})?(\d{4,})(\d{4})/g, (m) => {
    const digits = m.replace(/\D/g, '');
    if (digits.length < 7) return m;
    return '•••' + digits.slice(-keep);
  });
}

export function latencyBudgets() {
  return {
    first_token_ms: Number(process.env.VOICE_BUDGET_FIRST_TOKEN_MS || 700),
    first_audio_ms: Number(process.env.VOICE_BUDGET_FIRST_AUDIO_MS || 1200),
    interruption_ms: Number(process.env.VOICE_BUDGET_INTERRUPTION_MS || 150),
    stt_final_ms: Number(process.env.VOICE_BUDGET_STT_FINAL_MS || 900),
  };
}

export class SessionMetrics {
  constructor({ sessionId, turnId = 0, budgets = latencyBudgets(), log = console } = {}) {
    this.sessionId = sessionId || null;
    this.turnId = turnId;
    this.budgets = budgets;
    this.log = log;
    this.marks = {};
    this.counters = { reconnects: 0, provider_errors: 0, audio_chunks: 0, interrupted: 0, stale_dropped: 0 };
    this.queueLength = 0;
    this.queuePeak = 0;
    this.providerErrors = [];
  }

  mark(name, at = Date.now()) {
    this.marks[name] = at;
    return at;
  }

  /** الفرق بين علامتين بالمللي ثانية، أو null إن غابت إحداهما. */
  between(from, to) {
    const a = this.marks[from];
    const b = this.marks[to];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    return Math.max(0, b - a);
  }

  count(name, by = 1) {
    this.counters[name] = (this.counters[name] || 0) + by;
  }

  noteQueue(length) {
    this.queueLength = Math.max(0, Number(length) || 0);
    this.queuePeak = Math.max(this.queuePeak, this.queueLength);
  }

  recordProviderError({ provider, category, message }) {
    this.count('provider_errors');
    this.providerErrors.push({ provider: provider || null, category: category || null, message: maskPhone(String(message || '').slice(0, 160)) });
  }

  /** لقطة كاملة — تُرسل للواجهة وتُسجَّل في أحداث المكالمة. */
  snapshot() {
    const firstToken = this.between('stt_final', 'llm_first_token') ?? this.between('turn_start', 'llm_first_token');
    const firstAudio = this.between('stt_final', 'tts_first_audio') ?? this.between('turn_start', 'tts_first_audio');
    const e2e = this.between('speech_end', 'tts_first_audio') ?? firstAudio;
    return {
      session_id: this.sessionId,
      turn_id: this.turnId,
      capture_ms: this.between('speech_start', 'speech_end'),
      stt_first_interim_ms: this.between('speech_start', 'stt_first_interim'),
      stt_final_ms: this.between('stt_first_interim', 'stt_final'),
      llm_first_token_ms: firstToken,
      tts_first_audio_ms: firstAudio,
      time_to_first_audio_ms: e2e,
      interruption_detected_ms: this.between('barge_in_speech', 'barge_in_handled'),
      audio_chunks: this.counters.audio_chunks,
      queue_length: this.queueLength,
      queue_peak: this.queuePeak,
      reconnects: this.counters.reconnects,
      provider_errors: this.counters.provider_errors,
      interruptions: this.counters.interrupted,
      stale_dropped: this.counters.stale_dropped,
      budgets: this.budgets,
      within_budget: {
        first_token: firstToken == null ? null : firstToken <= this.budgets.first_token_ms,
        first_audio: firstAudio == null ? null : firstAudio <= this.budgets.first_audio_ms,
      },
    };
  }

  /** سجل منظم — يعيد الكائن نفسه ليسهل تأكيده في الاختبارات. */
  logEvent(event, extra = {}) {
    const entry = {
      level: extra.level || 'info',
      event,
      session_id: this.sessionId,
      turn_id: this.turnId,
      at: new Date().toISOString(),
      ...extra,
    };
    if (entry.text != null) {
      entry.text_masked = maskPhone(entry.text);
      delete entry.text;
    }
    try {
      (this.log && typeof this.log.info === 'function' ? this.log.info : this.log.log).call(this.log, '[voice]', JSON.stringify(entry));
    } catch {
      /* التسجيل لا يُسقط الجلسة أبداً */
    }
    return entry;
  }
}

export default { SessionMetrics, latencyBudgets, maskPhone };
