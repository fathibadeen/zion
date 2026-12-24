/**
 * Sawti Voice Platform — مساعدات API مشتركة (خادم فقط)
 * الطبقة الأمنية: التحقق من هوية المستخدم + صلاحية العضوية في كل طلب.
 * Multi-tenant: لا يمكن الوصول لبيانات شركة أخرى عبر تغيير UUID لأن كل
 * استعلام يمر عبر requireMembership قبل أي قراءة أو كتابة.
 */
import supabase from '../api/db-client.js';
import { enforceRateLimit } from './api-rate-limit.js';
import { applyCors } from './cors.js';

/** خطأ API. رسائل 5xx لا تُعرض للمستخدم إلا إذا كان الخطأ موجهاً له صراحة (expose). */
export class ApiError extends Error {
  constructor(statusCode, message, options = {}) {
    super(message);
    this.statusCode = statusCode;
    this.expose = options.expose === undefined ? statusCode < 500 : Boolean(options.expose);
    if (options.code) this.code = options.code;
  }
}

function newRequestId() {
  try {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID();
  } catch { /* ignore */ }
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function ensureRequestId(req) {
  if (req && req.requestId) return req.requestId;
  const id = newRequestId();
  if (req) req.requestId = id;
  return id;
}

function isDbUnavailable(err) {
  const text = `${(err && err.code) || ''} ${(err && err.message) || ''}`;
  return /DB_UNAVAILABLE|DB_TIMEOUT|fetch failed|timeout|timed out|aborted|ECONNRESET|ECONNREFUSED|ETIMEDOUT|network/i.test(text);
}

function genericMessage(status) {
  if (status === 502 || status === 504) return 'تعذّر الوصول إلى خدمة خارجية يحتاجها الطلب حالياً. أعد المحاولة بعد قليل.';
  if (status === 503) return 'الخدمة غير متاحة مؤقتاً. أعد المحاولة بعد قليل.';
  return 'حدث خطأ في الخادم ولم يكتمل الطلب. أعد المحاولة بعد قليل.';
}

function genericCode(status) {
  if (status === 502 || status === 504) return 'upstream_error';
  if (status === 503) return 'service_unavailable';
  return 'server_error';
}

/** يبني استجابة خطأ آمنة + يسجل الخطأ على الخادم مع معرف الطلب. */
export function sendApiError(req, res, err, fallbackMessage = 'حدث خطأ غير متوقع في الخادم') {
  const requestId = ensureRequestId(req);
  try { if (typeof res.setHeader === 'function') res.setHeader('X-Request-Id', requestId); } catch { /* ignore */ }
  let status = err && err.statusCode ? Number(err.statusCode) : 500;
  if (!Number.isFinite(status) || status < 400 || status > 599) status = 500;
  let code = err && err.code ? String(err.code) : undefined;
  let message = err && err.message ? String(err.message) : fallbackMessage;
  if (status >= 500 && isDbUnavailable(err)) {
    status = 503;
    code = 'db_unavailable';
    message = 'تعذّر الاتصال بقاعدة البيانات حالياً. أعد المحاولة بعد قليل.';
  } else if (status >= 500 && !(err && err.expose === true)) {
    code = genericCode(status);
    message = genericMessage(status);
  }
  if (status >= 500) {
    console.error(`[sawti-api] request_id=${requestId} status=${status} ${req ? req.method : ''} ${req ? req.url || req.path || '' : ''} error=${err && (err.stack || err.message || err)}`);
  } else {
    console.warn(`[sawti-api] request_id=${requestId} status=${status} ${req ? req.method : ''} ${req ? req.url || req.path || '' : ''} error=${String(message).slice(0, 300)}`);
  }
  return res.status(status).json({
    error: message,
    ...(code ? { code } : {}),
    ...(status >= 500 ? { retryable: true } : {}),
    request_id: requestId,
  });
}

/** حد جسم الطلب (بايت). المسارات الصوتية تحتاج حداً أكبر من الطلبات العادية. */
const DEFAULT_BODY_LIMIT = 1_000_000;
const AUDIO_BODY_LIMIT = 12_000_000;
const AUDIO_PREFIXES = ['/api/widget/', '/api/engine/stt', '/api/engine/stream', '/api/livekit/'];

export function maxBodyBytesFor(pathname = '') {
  const p = String(pathname || '');
  return AUDIO_PREFIXES.some((prefix) => p.startsWith(prefix)) ? AUDIO_BODY_LIMIT : DEFAULT_BODY_LIMIT;
}

/** يرفض الطلب مبكراً إذا تجاوز Content-Length الحد المسموح للمسار. */
export function enforceBodySize(req) {
  const raw = req.headers && (req.headers['content-length'] || req.headers['Content-Length']);
  const length = Number(Array.isArray(raw) ? raw[0] : raw);
  if (!Number.isFinite(length) || length <= 0) return;
  const path = req.url || req.path || '';
  const limit = maxBodyBytesFor(path);
  if (length > limit) {
    throw new ApiError(413, `حجم الطلب يتجاوز الحد المسموح (${Math.round(limit / 1_000_000)}MB)`);
  }
}

export function withApi(handler) {
  return async (req, res) => {
    applyCors(req, res);
    const requestId = ensureRequestId(req);
    try { res.setHeader('X-Request-Id', requestId); } catch { /* ignore */ }
    if (req.method === 'OPTIONS') return res.status(204).end();
    try {
      // حدّ عام لكل مستخدم/IP: 300 طلب في الدقيقة. يحمي المسارات المكلفة
      // (توليد، تحويل نص، فحص عضوية) من الحلقة أو الإساءة العرضية.
      enforceRateLimit(req, { scope: 'api-global', limit: 300, windowMs: 60_000 });
      enforceBodySize(req);
      return await handler(req, res);
    } catch (err) {
      if (err && err.retryAfter) res.setHeader('Retry-After', String(err.retryAfter));
      if (err && err.statusCode === 429) {
        return res.status(429).json({ error: err.message, code: 'rate_limited', retryable: true, request_id: requestId });
      }
      return sendApiError(req, res, err);
    }
  };
}

/** هل فشل التحقق من الجلسة بسبب انقطاع الخدمة/الشبكة بدل توكن غير صالح؟ */
export function authServiceUnavailable(error) {
  if (!error) return false;
  const text = `${error.message || ''} ${error.details || ''} ${error.code || ''} ${error.name || ''}`;
  return /DB_UNAVAILABLE|DB_TIMEOUT|fetch failed|timeout|timed out|aborted|ECONNRESET|ECONNREFUSED|ETIMEDOUT|network|status 5\d\d/i.test(text)
    || Number(error.status) >= 500;
}

export async function requireUser(req) {
  const token = (req.headers.authorization || '').replace('Bearer ', '').trim();
  if (!token) throw new ApiError(401, 'يجب تسجيل الدخول للمتابعة');
  let data;
  let error;
  try {
    ({ data, error } = await supabase.auth.getUser(token));
  } catch (e) {
    console.error('[sawti-api] auth service error:', e && (e.stack || e.message || e));
    throw new ApiError(503, 'تعذّر التحقق من الجلسة حالياً. أعد المحاولة بعد قليل.', { expose: true, code: 'db_unavailable' });
  }
  if (error) {
    // انقطاع الشبكة/قاعدة البيانات ليس جلسة غير صالحة: لا نطرد المستخدم من مساحته.
    if (authServiceUnavailable(error)) {
      console.error('[sawti-api] auth service unavailable:', error.message);
      throw new ApiError(503, 'تعذّر التحقق من الجلسة حالياً. أعد المحاولة بعد قليل.', { expose: true, code: 'db_unavailable' });
    }
    throw new ApiError(401, 'الجلسة غير صالحة، سجّل الدخول من جديد');
  }
  if (!data || !data.user) throw new ApiError(401, 'الجلسة غير صالحة، سجّل الدخول من جديد');
  return data.user;
}

export async function ensureUserRow(authUser) {
  const { data: existing } = await supabase
    .from('users')
    .select('id, full_name, email, avatar_url, locale')
    .eq('auth_user_id', authUser.id)
    .maybeSingle();
  if (existing) return existing;
  const { data, error } = await supabase
    .from('users')
    .insert({
      auth_user_id: authUser.id,
      full_name: (authUser.user_metadata && authUser.user_metadata.full_name) || authUser.email || 'مستخدم',
      email: authUser.email || null,
      avatar_url: (authUser.user_metadata && authUser.user_metadata.avatar_url) || null,
    })
    .select('id, full_name, email, avatar_url, locale')
    .single();
  if (error) throw new ApiError(500, 'تعذر إنشاء سجل المستخدم: ' + error.message);
  return data;
}

/**
 * كاش عضوية قصير (30 ثانية) داخل عملية الخادم.
 * التحقق من العضوية استعلام كامل مع join الشركة على كل طلب — بما فيه بدء
 * جلسة اختبار الصوت حيث يقع على المسار الحرج قبل أول صوت. المدة قصيرة حتى
 * لا يتأخر إبطال عضو أو تغيير دوره أكثر من نصف دقيقة. النتائج السلبية
 * (403) لا تُكاش، كي يرى العضو الجديد صلاحيته فوراً.
 */
const MEMBERSHIP_TTL_MS = 30_000;
const MEMBERSHIP_CACHE_MAX = 500;
const membershipCache = new Map();

export function invalidateMembership(authUserId, organizationId) {
  if (authUserId && organizationId) {
    membershipCache.delete(`${authUserId}:${organizationId}`);
    return;
  }
  if (authUserId) {
    for (const key of membershipCache.keys()) {
      if (key.startsWith(`${authUserId}:`)) membershipCache.delete(key);
    }
    return;
  }
  membershipCache.clear();
}

/**
 * التحقق من عضوية المستخدم في الشركة المطلوبة قبل أي عملية.
 * يعيد صف العضوية مع بيانات الشركة، أو خطأ 403.
 */
export async function requireMembership(authUser, organizationId) {
  if (!organizationId) throw new ApiError(400, 'معرّف الشركة (organization_id) مطلوب');
  const key = `${authUser.id}:${organizationId}`;
  const cached = membershipCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const { data, error } = await supabase
    .from('organization_members')
    .select('id, role, status, organization_id, organizations!organization_members_organization_id_fkey(id, name, slug, status, business_type, plan, created_at)')
    .or(`auth_user_id.eq.${authUser.id},invited_email.eq.${authUser.email || 'none@none'}`)
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (error) throw new ApiError(500, 'تعذر التحقق من العضوية: ' + error.message);
  if (!data) throw new ApiError(403, 'لا تملك صلاحية الوصول إلى مساحة عمل هذه الشركة');
  if (membershipCache.size >= MEMBERSHIP_CACHE_MAX) membershipCache.clear();
  membershipCache.set(key, { value: data, expiresAt: Date.now() + MEMBERSHIP_TTL_MS });
  return data;
}

export function getOrgId(req) {
  const q = req.query || {};
  const b = req.body || {};
  return q.organization_id || b.organization_id || null;
}

export async function audit(organizationId, authUser, action, entityType, entityId, details) {
  try {
    await supabase.from('audit_logs').insert({
      organization_id: organizationId,
      user_id: null,
      user_email: (authUser && authUser.email) || null,
      action,
      entity_type: entityType || null,
      entity_id: entityId ? String(entityId) : null,
      details: details || null,
    });
  } catch (e) {
    console.error('[audit] failed', e.message);
  }
}

export function bad(res, message, status = 400) {
  return res.status(status).json({ error: message });
}

export function ok(res, data, status = 200) {
  return res.status(status).json(data);
}
