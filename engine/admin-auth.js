/**
 * SAWTI — طبقة صلاحيات لوحة الإدارة (RBAC حقيقي في الخادم)
 * كل مسار /api/admin/* يمر عبر requireStaff: مستخدمو الشركات ممنوعون تماماً.
 * الأدوار: super_admin | admin | support_agent | finance_manager | technical_operator
 */
import supabase from '../api/db-client.js';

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
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data || !data.user) throw new AdminApiError(401, 'الجلسة غير صالحة');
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
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') return res.status(204).end();
    try {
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

function encryptionKey() {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.ADMIN_SECRET || 'sawti-local-dev-secret';
  return crypto.createHash('sha256').update(String(secret)).digest();
}

export function encryptSecret(plain) {
  if (!plain) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptSecret(payload) {
  try {
    if (!payload) return null;
    const [ivHex, tagHex, dataHex] = String(payload).split(':');
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** إرجاع نسخة مقنعة فقط — لا تُرجع القيمة الحقيقية للمتصفح أبداً. */
export function maskSecret(payload) {
  const plain = decryptSecret(payload);
  if (!plain) return null;
  const tail = plain.slice(-4);
  return `sk-••••••••${tail}`;
}

export default { requireStaff, withAdmin, adminAudit, STAFF_ROLES, ROLE_LABELS, encryptSecret, decryptSecret, maskSecret };
