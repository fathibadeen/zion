/**
 * SAWTI — طبقة صلاحيات لوحة الإدارة (RBAC حقيقي في الخادم)
 * كل مسار /api/admin/* يمر عبر requireStaff: مستخدمو الشركات ممنوعون تماماً.
 * الأدوار: super_admin | admin | support_agent | finance_manager | technical_operator
 */
import supabase from '../api/db-client.js';
import { applyCors } from './cors.js';
import { enforceRateLimit } from './api-rate-limit.js';

export const STAFF_ROLES = ['super_admin', 'admin', 'support_agent', 'finance_manager', 'technical_operator'];

export const ROLE_LABELS = {
  super_admin: 'Super Admin — مدير المنصة',
  admin: 'Admin — مسؤول',
  support_agent: 'Support Agent — دعم فني',
  finance_manager: 'Finance Manager — مدير مالي',
  technical_operator: 'Technical Operator — مشغل تقني',
};

export class AdminApiError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}


/** قراءة مستوى الضمان (aal) من توكن جلست مُتحقّق منه مسبقاً عبر getUser. */
function readAal(token) {
  try {
    const payload = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64').toString('utf8'));
    return payload && payload.aal ? String(payload.aal) : 'aal1';
  } catch {
    return 'aal1';
  }
}

/**
 * تحقق من هوية موظف المنصة وصلاحية دوره + إلزام MFA للمديرين.
 */
/**
 * تحقق من هوية موظف المنصة وصلاحية دوره.
 * @param {import('http').IncomingMessage} req
 * @param {string[]} roles الأدوار المسموحة (فارغة = كل الموظفين للقراءة)
 */
export async function requireStaff(req, roles = []) {
  const token = (req.headers.authorization || '').replace('Bearer ', '').trim();
  if (!token) throw new AdminApiError(401, 'يجب تسجيل الدخول بحساب موظف المنصة');
  let data;
  let error;
  try {
    ({ data, error } = await supabase.auth.getUser(token));
  } catch (e) {
    console.error('[sawti-admin] auth service error:', e && (e.stack || e.message || e));
    throw new AdminApiError(503, 'تعذّر التحقق من الجلسة حالياً. أعد المحاولة بعد قليل.');
  }
  if (error) {
    const text = `${error.message || ''} ${error.details || ''} ${error.code || ''}`;
    if (/DB_UNAVAILABLE|DB_TIMEOUT|fetch failed|timeout|timed out|aborted|ECONNRESET|ECONNREFUSED|ETIMEDOUT|network|status 5\d\d/i.test(text) || (error.status && Number(error.status) >= 500)) {
      console.error('[sawti-admin] auth service unavailable:', error.message);
      throw new AdminApiError(503, 'تعذّر التحقق من الجلسة حالياً. أعد المحاولة بعد قليل.');
    }
    throw new AdminApiError(401, 'الجلسة غير صالحة');
  }
  if (!data || !data.user) throw new AdminApiError(401, 'الجلسة غير صالحة');
  const user = data.user;

  const { data: staff, error: staffError } = await supabase
    .from('platform_staff')
    .select('*')
    .eq('auth_user_id', user.id)
    .maybeSingle();
  if (staffError) throw new AdminApiError(500, 'تعذر التحقق من صلاحيات الموظف');
  if (!staff) throw new AdminApiError(403, 'هذه الواجهة مخصصة لموظفي إدارة المنصة فقط — لا يمكن لمستخدمي الشركات الوصول إليها');
  if (staff.status !== 'active') throw new AdminApiError(403, 'حساب الموظف معطّل — راجع مدير المنصة');
  if (roles && roles.length && !roles.includes(staff.role)) {
    throw new AdminApiError(403, `هذه العملية تتطلب أحد الأدوار: ${roles.map((r) => ROLE_LABELS[r] || r).join(' / ')}`);
  }

  // المصادقة متعددة العوامل وفق إعدادات المنصة — تُطبّق في الخلفية
  // enforce_mfa_for_admins=true للمديرين: بعد وجود عامل TOTP مُحقّق يُرفض أي طلب بدون aal2،
  // وقبل التفعيل يُسمح بالدخول مع علم mfa_setup_pending لتظهر شاشة التفعيل الإلزامية.
  let mfaSetupPending = false;
  if (staff.role === 'super_admin' || staff.role === 'admin') {
    const { data: setting } = await supabase
      .from('platform_settings')
      .select('value')
      .eq('key', 'enforce_mfa_for_admins')
      .maybeSingle();
    const enforced = !setting || setting.value === true || setting.value === 'true';
    if (enforced) {
      let hasVerifiedFactor = staff.mfa_enabled === true;
      try {
        const { data: userData } = await supabase.auth.admin.getUserById(user.id);
        const factors = (userData && userData.factors) || [];
        if (factors.length) {
          hasVerifiedFactor = factors.some((f) => f && (f.status === 'verified' || f.verified === true));
        }
      } catch { /* مفتاح الخدمة غير متاح محلياً — نعتمد علم mfa_enabled */ }
      if (hasVerifiedFactor) {
        if (readAal(token) !== 'aal2') {
          const err = new AdminApiError(403, 'حساب المدير يتطلب المصادقة متعددة العوامل (MFA/TOTP) — سجّل الدخول مع رمز التحقق ثم أعد المحاولة');
          err.code = 'MFA_REQUIRED';
          throw err;
        }
      } else {
        mfaSetupPending = true;
      }
    }
  }
  return { user, staff, mfaSetupPending };
}

/** تسجيل عملية حساسة في سجل تدقيق المنصة. */
export async function adminAudit(staff, action, entityType, entityId, details) {
  try {
    await supabase.from('platform_audit_logs').insert({
      staff_id: staff ? staff.id : null,
      staff_email: staff ? staff.email : 'system',
      role: staff ? staff.role : null,
      action,
      entity_type: entityType || null,
      entity_id: entityId ? String(entityId) : null,
      details: details || null,
    });
  } catch (e) {
    console.error('[admin-audit]', e.message);
  }
}

export function withAdmin(roles, handler) {
  return async (req, res) => {
    applyCors(req, res);
    if (req.method === 'OPTIONS') return res.status(204).end();
    try {
      enforceRateLimit(req, { scope: 'admin-global', limit: 300, windowMs: 60_000 });
      const ctx = await requireStaff(req, req.method === 'GET' ? [] : roles);
      return await handler(req, res, ctx);
    } catch (err) {
      const status = err && err.statusCode ? err.statusCode : 500;
      console.error('[sawti-admin-api]', err);
      return res.status(status).json({ error: err.message || 'خطأ غير متوقع في لوحة الإدارة', code: err && err.code ? err.code : undefined });
    }
  };
}

/* ------------------------- تشفير مفاتيح المزودين ------------------------- */
import crypto from 'node:crypto';

/**
 * تشفير الأسرار — AES-256-GCM بمفتاح مخصص قابل للتدوير.
 *
 * - المفتاح الأساسي: SAWTI_ENCRYPTION_KEY (أو ENCRYPTION_KEY).
 * - المفاتيح القديمة أثناء التدوير: SAWTI_ENCRYPTION_KEYS_OLD (مفصولة بفواصل).
 * - توافق رجعي: النصوص القديمة (بلا بادئة) تُفك بمشتق SUPABASE_SERVICE_ROLE_KEY.
 * - لا بديل ضعيف في الإنتاج: غياب كل المفاتيح يرمي خطأ بدل استخدام مفتاح معروف.
 * - النصوص الجديدة تُكتب ببادئة v2: لتمييزها عن القديمة.
 */
function deriveKey(secret) {
  return crypto.createHash('sha256').update(String(secret)).digest();
}

function explicitKeyMaterial() {
  return String(process.env.SAWTI_ENCRYPTION_KEY || process.env.ENCRYPTION_KEY || '').trim();
}

function oldKeyMaterials() {
  return String(process.env.SAWTI_ENCRYPTION_KEYS_OLD || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function legacyKeyMaterial() {
  const fromEnv = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.ADMIN_SECRET || '';
  if (fromEnv) return String(fromEnv);
  // البديل المحلي مسموح فقط خارج الإنتاج (للاختبارات والتطوير).
  return process.env.NODE_ENV === 'production' ? '' : 'sawti-local-dev-secret';
}

function primaryKey() {
  const explicit = explicitKeyMaterial();
  if (explicit) return { id: 'v2', key: deriveKey(explicit) };
  const legacy = legacyKeyMaterial();
  if (legacy) return { id: 'legacy', key: deriveKey(legacy) };
  throw new Error('مفتاح التشفير غير مضبوط — أضف SAWTI_ENCRYPTION_KEY');
}

export function encryptSecret(plain) {
  if (!plain) return null;
  const { id, key } = primaryKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const body = `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
  return id === 'v2' ? `v2:${body}` : body;
}

export function decryptSecret(payload) {
  if (!payload) return null;
  try {
    const text = String(payload);
    const isV2 = text.startsWith('v2:');
    const body = isV2 ? text.slice(3) : text;
    const [ivHex, tagHex, dataHex] = body.split(':');
    if (!ivHex || !tagHex || !dataHex) return null;
    const keys = [];
    if (isV2) {
      const explicit = explicitKeyMaterial();
      if (explicit) keys.push(deriveKey(explicit));
      for (const old of oldKeyMaterials()) keys.push(deriveKey(old));
    } else {
      const legacy = legacyKeyMaterial();
      if (legacy) keys.push(deriveKey(legacy));
      const explicit = explicitKeyMaterial();
      if (explicit) keys.push(deriveKey(explicit));
    }
    for (const key of keys) {
      try {
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'));
        decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
        return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
      } catch {
        // جرّب المفتاح التالي
      }
    }
  } catch {
    return null;
  }
  return null;
}

/** يعيد تشفير نص بالمفتاح الأساسي الحالي (للتدوير). يعيد null إذا تعذّر الفك. */
export function reencryptSecret(payload) {
  const plain = decryptSecret(payload);
  if (plain === null) return null;
  return encryptSecret(plain);
}

/** هل النص مشفّر بالمفتاح الأساسي الحالي؟ (لتفادي إعادة كتابة غير لازمة) */
export function secretNeedsRotation(payload) {
  if (!payload) return false;
  const text = String(payload);
  const explicit = explicitKeyMaterial();
  if (explicit) return !text.startsWith('v2:');
  return text.startsWith('v2:');
}

/** إرجاع نسخة مقنعة فقط — لا تُرجع القيمة الحقيقية للمتصفح أبداً. */
export function maskSecret(payload) {
  const plain = decryptSecret(payload);
  if (!plain) return null;
  const tail = plain.slice(-4);
  return `sk-••••••••${tail}`;
}

export default { requireStaff, withAdmin, adminAudit, STAFF_ROLES, ROLE_LABELS, encryptSecret, decryptSecret, reencryptSecret, secretNeedsRotation, maskSecret };
