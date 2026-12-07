/**
 * Sawti Voice Platform — مساعدات API مشتركة (خادم فقط)
 * الطبقة الأمنية: التحقق من هوية المستخدم + صلاحية العضوية في كل طلب.
 * Multi-tenant: لا يمكن الوصول لبيانات شركة أخرى عبر تغيير UUID لأن كل
 * استعلام يمر عبر requireMembership قبل أي قراءة أو كتابة.
 */
import supabase from '../api/db-client.js';

export class ApiError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function withApi(handler) {
  return async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') return res.status(204).end();
    try {
      return await handler(req, res);
    } catch (err) {
      const status = err && err.statusCode ? err.statusCode : 500;
      console.error('[sawti-api]', err);
      return res.status(status).json({ error: (err && err.message) || 'حدث خطأ غير متوقع في الخادم' });
    }
  };
}

export async function requireUser(req) {
  const token = (req.headers.authorization || '').replace('Bearer ', '').trim();
  if (!token) throw new ApiError(401, 'يجب تسجيل الدخول للمتابعة');
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data || !data.user) throw new ApiError(401, 'الجلسة غير صالحة، سجّل الدخول من جديد');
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
