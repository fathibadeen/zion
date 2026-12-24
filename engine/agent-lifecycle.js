/**
 * دورة حياة الوكيل — ساعات العمل، السلوك خارجها، وقواعد التصعيد.
 * كل الدوال نقية (بلا شبكة/قاعدة) وقابلة للاختبار، وتُقرأ من حقول الوكيل:
 *   working_hours        { enabled, timezone, days: { sun..sat: [{ start:'09:00', end:'18:00' }] } }
 *   after_hours_behavior { mode: 'normal'|'message'|'transfer'|'voicemail', message, transfer_to }
 *   escalation_rules     [{ id, enabled, type: 'keyword'|'intent'|'repeated_failures',
 *                           keywords, intents, after_failures, action: 'transfer'|'message',
 *                           message, destination }]
 */

export const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
export const AFTER_HOURS_MODES = ['normal', 'message', 'transfer', 'voicemail'];
export const ESCALATION_TYPES = ['keyword', 'intent', 'repeated_failures'];
export const ESCALATION_ACTIONS = ['transfer', 'message'];
export const DEFAULT_TIMEZONE = 'Asia/Riyadh';

const DAY_ALIASES = {
  sun: 'sun', sunday: 'sun', 'الأحد': 'sun', 'الاحد': 'sun',
  mon: 'mon', monday: 'mon', 'الاثنين': 'mon', 'الإثنين': 'mon',
  tue: 'tue', tuesday: 'tue', 'الثلاثاء': 'tue',
  wed: 'wed', wednesday: 'wed', 'الأربعاء': 'wed', 'الاربعاء': 'wed',
  thu: 'thu', thursday: 'thu', 'الخميس': 'thu',
  fri: 'fri', friday: 'fri', 'الجمعة': 'fri', 'الجمعه': 'fri',
  sat: 'sat', saturday: 'sat', 'السبت': 'sat',
};

const WEEKDAY_TO_KEY = { Sun: 'sun', Mon: 'mon', Tue: 'tue', Wed: 'wed', Thu: 'thu', Fri: 'fri', Sat: 'sat' };

export function normalizeArabic(text) {
  return String(text || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/** 'HH:MM' أو 'H:MM' → دقائق من منتصف الليل، أو null. */
export function parseTimeToMinutes(value) {
  const m = String(value == null ? '' : value).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

export function minutesToTime(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** تطبيع ساعات العمل — يعيد null إن لم يُمرَّر شيء (أي: يعمل دائماً). */
export function normalizeWorkingHours(input) {
  if (!input || typeof input !== 'object') return null;
  const enabled = input.enabled !== false;
  const timezone = String(input.timezone || DEFAULT_TIMEZONE).trim().slice(0, 60) || DEFAULT_TIMEZONE;
  const rawDays = input.days && typeof input.days === 'object' ? input.days : {};
  const days = {};
  for (const [rawKey, ranges] of Object.entries(rawDays)) {
    const key = DAY_ALIASES[String(rawKey).trim().toLowerCase()] || null;
    if (!key) continue;
    const list = Array.isArray(ranges) ? ranges : [];
    const clean = [];
    for (const range of list) {
      if (!range || typeof range !== 'object') continue;
      const start = parseTimeToMinutes(range.start ?? range.from ?? range.open);
      const end = parseTimeToMinutes(range.end ?? range.to ?? range.close);
      if (start == null || end == null || end <= start) continue;
      clean.push({ start: minutesToTime(start), end: minutesToTime(end) });
    }
    days[key] = clean;
  }
  return { enabled, timezone, days };
}

/** الوقت المحلي (اليوم + الدقائق) في منطقة زمنية محددة. */
export function localTimeParts(at = new Date(), timezone = DEFAULT_TIMEZONE) {
  const date = at instanceof Date ? at : new Date(at);
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(date);
  } catch {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: DEFAULT_TIMEZONE, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
    }).formatToParts(date);
  }
  const get = (type) => (parts.find((p) => p.type === type) || {}).value || '';
  const weekday = get('weekday');
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  return { dayKey: WEEKDAY_TO_KEY[weekday] || 'sun', minutes: hour * 60 + minute };
}

/** هل الوقت الحالي داخل ساعات عمل الوكيل؟ (بلا إعداد = يعمل دائماً) */
export function isWithinWorkingHours(workingHours, at = new Date()) {
  const wh = normalizeWorkingHours(workingHours);
  if (!wh || !wh.enabled) return true;
  const { dayKey, minutes } = localTimeParts(at, wh.timezone);
  const ranges = wh.days[dayKey] || [];
  for (const range of ranges) {
    const start = parseTimeToMinutes(range.start);
    const end = parseTimeToMinutes(range.end);
    if (start != null && end != null && minutes >= start && minutes < end) return true;
  }
  return false;
}

/** السلوك خارج ساعات العمل — افتراضياً normal (لا تغيير). */
export function getAfterHoursBehavior(agent = {}) {
  const raw = agent && agent.after_hours_behavior;
  if (!raw || typeof raw !== 'object') return { mode: 'normal', message: '', transfer_to: null };
  const mode = AFTER_HOURS_MODES.includes(raw.mode) ? raw.mode : 'normal';
  return {
    mode,
    message: String(raw.message || '').trim().slice(0, 600),
    transfer_to: raw.transfer_to ? String(raw.transfer_to).trim().slice(0, 40) : null,
  };
}

/** تطبيع قواعد التصعيد — يتجاهل الصفوف غير الصالحة. */
export function normalizeEscalationRules(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const raw of input.slice(0, 20)) {
    if (!raw || typeof raw !== 'object') continue;
    const type = ESCALATION_TYPES.includes(raw.type) ? raw.type : 'keyword';
    const action = ESCALATION_ACTIONS.includes(raw.action) ? raw.action : 'transfer';
    const keywords = Array.isArray(raw.keywords)
      ? raw.keywords.map((k) => String(k || '').trim()).filter(Boolean).slice(0, 30)
      : String(raw.keywords || '').split(/[،,\n]/).map((k) => k.trim()).filter(Boolean).slice(0, 30);
    const intents = Array.isArray(raw.intents)
      ? raw.intents.map((i) => String(i || '').trim()).filter(Boolean).slice(0, 20)
      : String(raw.intents || '').split(/[،,\s]+/).map((i) => i.trim()).filter(Boolean).slice(0, 20);
    const afterFailures = Math.max(1, Math.min(10, Number(raw.after_failures) || 2));
    if (type === 'keyword' && !keywords.length) continue;
    if (type === 'intent' && !intents.length) continue;
    out.push({
      id: String(raw.id || `rule_${out.length + 1}`).slice(0, 60),
      enabled: raw.enabled !== false,
      type,
      keywords,
      intents,
      after_failures: afterFailures,
      action,
      message: String(raw.message || '').trim().slice(0, 600),
      destination: raw.destination ? String(raw.destination).trim().slice(0, 40) : null,
    });
  }
  return out;
}

/**
 * تقييم قواعد التصعيد على كلام المتصل/النية/عدد المحاولات الفاشلة.
 * يعيد أول قاعدة مطابقة أو null.
 */
export function evaluateEscalation({ agent = {}, text = '', intent = null, failedTurns = 0 } = {}) {
  const rules = normalizeEscalationRules(agent.escalation_rules);
  if (!rules.length) return null;
  const normalizedText = normalizeArabic(text);
  for (const rule of rules) {
    if (!rule.enabled) continue;
    let matched = false;
    if (rule.type === 'keyword') {
      matched = rule.keywords.some((kw) => {
        const n = normalizeArabic(kw);
        return n.length > 1 && normalizedText.includes(n);
      });
    } else if (rule.type === 'intent') {
      matched = Boolean(intent) && rule.intents.includes(String(intent));
    } else if (rule.type === 'repeated_failures') {
      matched = Number(failedTurns || 0) >= rule.after_failures;
    }
    if (matched) return { matched: true, rule };
  }
  return null;
}

/** تحقق وتنظيف حقول دورة الحياة القادمة من الـAPI. */
export function sanitizeLifecyclePayload(body = {}) {
  const out = {};
  if (body.working_hours !== undefined) {
    out.working_hours = body.working_hours === null ? null : normalizeWorkingHours(body.working_hours);
  }
  if (body.after_hours_behavior !== undefined) {
    if (body.after_hours_behavior === null) out.after_hours_behavior = null;
    else {
      const raw = body.after_hours_behavior || {};
      const mode = AFTER_HOURS_MODES.includes(raw.mode) ? raw.mode : 'normal';
      out.after_hours_behavior = {
        mode,
        message: String(raw.message || '').trim().slice(0, 600),
        transfer_to: raw.transfer_to ? String(raw.transfer_to).trim().slice(0, 40) : null,
      };
    }
  }
  if (body.escalation_rules !== undefined) {
    out.escalation_rules = body.escalation_rules === null ? null : normalizeEscalationRules(body.escalation_rules);
  }
  return out;
}

export default {
  DAY_KEYS, AFTER_HOURS_MODES, ESCALATION_TYPES, ESCALATION_ACTIONS, DEFAULT_TIMEZONE,
  normalizeArabic, parseTimeToMinutes, minutesToTime, normalizeWorkingHours, localTimeParts,
  isWithinWorkingHours, getAfterHoursBehavior, normalizeEscalationRules, evaluateEscalation,
  sanitizeLifecyclePayload,
};
