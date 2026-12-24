/**
 * حدّ طلبات موحّد لمسارات الـAPI (نافذة زمنية في ذاكرة العملية).
 *
 * الحاجة: المسارات العامة (الويدجت، رمز LiveKit، تطبيق القوالب) كانت بلا أي
 * حدّ، فيمكن استهلاك حصة STT/TTS أو محاولات العبور بين الشركات بلا سقف.
 *
 * القيود المعروفة: الذاكرة لكل نسخة (serverless) وليست موزعة؛ هذا خط دفاع
 * أول. المفتاح يفضّل معرّف المستخدم ثم IP.
 */
const buckets = new Map();
const MAX_KEYS = 5000;

/** خطأ 429 مستقل عن api-helpers لتفادي الاستيراد الدائري. */
export class RateLimitError extends Error {
  constructor(message, retryAfter) {
    super(message);
    this.statusCode = 429;
    this.retryAfter = retryAfter;
  }
}

function clientIp(req) {
  const headers = (req && req.headers) || {};
  const forwarded = headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim();
  if (Array.isArray(forwarded) && forwarded.length) return String(forwarded[0]).trim();
  return (req && req.socket && req.socket.remoteAddress) || 'unknown';
}

function prune() {
  if (buckets.size < MAX_KEYS) return;
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
  if (buckets.size >= MAX_KEYS) buckets.delete(buckets.keys().next().value);
}

/**
 * يفحص الحدّ ويسجّل الطلب. يعيد { allowed, remaining, retryAfterSeconds }.
 * @param {string} scope اسم المجموعة (مثل livekit-token)
 * @param {string} identity معرّف المستخدم أو معرّف القناة
 * @param {{limit?: number, windowMs?: number}} options
 */
export function checkRateLimit(scope, identity, { limit = 60, windowMs = 60_000 } = {}) {
  const key = `${scope}:${identity || 'anonymous'}`;
  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    prune();
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket);
  }
  bucket.count += 1;
  const allowed = bucket.count <= limit;
  return {
    allowed,
    remaining: Math.max(0, limit - bucket.count),
    retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
  };
}

/**
 * يرفض الطلب بخطأ 429 عند تجاوز الحد.
 * @param {import('http').IncomingMessage} req
 * @param {{scope: string, limit?: number, windowMs?: number, identity?: string}} options
 */
export function enforceRateLimit(req, { scope, limit = 60, windowMs = 60_000, identity } = {}) {
  const who = identity || clientIp(req);
  const result = checkRateLimit(scope, who, { limit, windowMs });
  if (result.allowed) return result;
  throw new RateLimitError('طلبات كثيرة في وقت قصير — أعد المحاولة بعد قليل', result.retryAfterSeconds);
}

/** يفرّغ الذاكرة — للاختبارات فقط. */
export function resetRateLimits() {
  buckets.clear();
}

export { clientIp };
export default { checkRateLimit, enforceRateLimit, resetRateLimits, clientIp, RateLimitError };
