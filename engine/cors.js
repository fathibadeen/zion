/**
 * سياسة CORS موحّدة بقائمة سماح (بدل `*` على كل المسارات).
 *
 * نسمح فقط بـ:
 *  - نفس أصل الطلب (same-origin) — لا يحتاج المتصفح CORS أصلاً.
 *  - الأصول المصرّح بها في SAWTI_ALLOWED_ORIGINS (مفصولة بفواصل).
 *  - SAWTI_FRONTEND_ORIGIN إن وُجد.
 *  - نطاقات المنصة المعروفة (الإنتاج/المعاينة). localhost للتطوير فقط
 *    (غير مسموح عندما NODE_ENV=production، أي في عامل الموقع).
 * إن لم يكن الطلب من أصل مصرّح به لا نُرسل ترويسة Access-Control-Allow-Origin،
 * فيمنع المتصفح القراءة. الطلبات التي بلا Origin (curl/خادم) لا تحتاج CORS
 * ولا نضيف لها الترويسة.
 */
const DEFAULT_ALLOWED = [
  'https://zion-9am9ey.freebuff.site',
  'https://zion-9am9ey-preview.freebuff.site',
  'https://sawti-voice-platform-osyz.arcada.app',
];

// أصول التطوير المحلي — تُسمح فقط خارج الإنتاج (لا اعتماد على localhost في Worker).
const DEV_ALLOWED = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

function normalizeOrigin(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.origin;
  } catch {
    return '';
  }
}

/** مجموعة الأصول المسموحة (تُقرأ عند كل استدعاء حتى تتغير بيئة الاختبار). */
export function allowedOrigins() {
  const fromEnv = String(process.env.SAWTI_ALLOWED_ORIGINS || '')
    .split(',')
    .map(normalizeOrigin)
    .filter(Boolean);
  const single = normalizeOrigin(process.env.SAWTI_FRONTEND_ORIGIN || '');
  const dev = process.env.NODE_ENV === 'production' ? [] : DEV_ALLOWED.map(normalizeOrigin);
  return new Set([
    ...DEFAULT_ALLOWED.map(normalizeOrigin),
    ...dev,
    ...(single ? [single] : []),
    ...fromEnv,
  ]);
}

export function isOriginAllowed(origin, req) {
  const clean = normalizeOrigin(origin);
  if (!clean) return false;
  if (allowedOrigins().has(clean)) return true;
  if (req && req.headers) {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (!host) return false;
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const candidates = [proto, 'http', 'https']
      .filter(Boolean)
      .map((p) => normalizeOrigin(`${p}://${host}`));
    if (candidates.includes(clean)) return true;
  }
  return false;
}

/**
 * يضبط ترويسات CORS وفق القائمة.
 * يعيد true إذا كان أصل الطلب مسموحاً.
 */
export function applyCors(req, res, { allowAll = false } = {}) {
  const origin = req && req.headers ? req.headers.origin : '';
  const clean = normalizeOrigin(origin);
  const allowed = allowAll || (clean ? isOriginAllowed(clean, req) : false);
  if (allowAll) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (allowed) {
    res.setHeader('Access-Control-Allow-Origin', clean);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  return allowed;
}

export default { applyCors, isOriginAllowed, allowedOrigins };
