/**
 * حدود استخدام الخطة — فرض فعلي في الخادم قبل بدء المكالمة/الدورة والرد على واتساب.
 *
 * المصدر الوحيد للحقيقة: اشتراك الشركة (`subscriptions`) وخطته (`plans`).
 * `subscriptions.plan_id` قد يكون معرّف الخطة (uuid) أو رمزها (starter/pro/…)؛
 * ندعم الاثنين. `usage_limit_overrides.included_minutes` يتجاوز دقائق الخطة إن وُجد.
 * بلا اشتراك فعّال أو بخطة بلا دقائق مشمولة (0) لا نفرض حداً — حالة التجربة.
 * عند بلوغ الدقائق نرفض البدء/المعالجة برسالة عربية واضحة (402) بدل استهلاك صامت.
 */
import supabase from '../api/db-client.js';
import { ApiError } from './api-helpers.js';

const INACTIVE_STATUSES = ['canceled', 'cancelled', 'expired', 'suspended'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** حساب قرار الحصة — دالة نقية قابلة للاختبار. */
export function evaluateQuota({ includedMinutes, usedSeconds }) {
  const included = Number(includedMinutes) || 0;
  const used = Math.max(0, Number(usedSeconds) || 0);
  if (included <= 0) return { allowed: true, unlimited: true, included_minutes: null, used_minutes: Math.round(used / 60) };
  const usedMinutes = used / 60;
  return {
    allowed: usedMinutes < included,
    unlimited: false,
    included_minutes: included,
    used_minutes: Math.floor(usedMinutes),
    remaining_minutes: Math.max(0, Math.floor(included - usedMinutes)),
  };
}

/** دقائق الخطة بعد تجاوز الإدارة إن وُجد (0 = بلا حد). */
export function resolveIncludedMinutes(plan, overrides = {}) {
  const override = overrides && overrides.included_minutes;
  if (override !== undefined && override !== null && override !== '' && Number.isFinite(Number(override))) {
    return Number(override);
  }
  return Number(plan && plan.included_minutes) || 0;
}

function monthStartIso() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

/** يقرأ الاستخدام الفعلي (ثواني المكالمات المسجّلة) هذا الشهر. */
export async function readMonthlyUsageSeconds(organizationId) {
  const { data, error } = await supabase
    .from('calls')
    .select('duration_seconds')
    .eq('organization_id', organizationId)
    .gte('started_at', monthStartIso())
    .limit(5000);
  if (error) {
    console.error('[usage-limits] usage read failed:', error.message);
    return null;
  }
  return (data || []).reduce((sum, row) => sum + (Number(row.duration_seconds) || 0), 0);
}

/** يقرأ الخطة برمزها أو بمعرّفها — plan_id في subscriptions قد يحمل الاثنين. */
async function loadPlan(planId) {
  if (!planId) return null;
  const key = String(planId).trim();
  const order = UUID_RE.test(key) ? ['id', 'code'] : ['code', 'id'];
  for (const column of order) {
    const { data, error } = await supabase
      .from('plans')
      .select('id, code, name, included_minutes')
      .eq(column, key)
      .limit(1);
    if (!error && Array.isArray(data) && data.length) return data[0];
  }
  return null;
}

/** اشتراك الشركة وخطته (مع تجاهل الاشتراكات غير الفعّالة). */
export async function loadActiveSubscription(organizationId) {
  const { data, error } = await supabase
    .from('subscriptions')
    .select('id, status, plan_id, usage_limit_overrides')
    .eq('organization_id', organizationId)
    .limit(1);
  if (error || !Array.isArray(data) || !data.length) return { subscription: null, plan: null, inactive: false };
  const subscription = data[0];
  if (subscription.status && INACTIVE_STATUSES.includes(String(subscription.status).toLowerCase())) {
    return { subscription, plan: null, inactive: true };
  }
  const plan = await loadPlan(subscription.plan_id);
  return { subscription, plan, inactive: false };
}

/** حالة الحصة للعرض في الواجهة وللقرار (لا ترمي خطأ). */
export async function getQuotaStatus(organizationId) {
  const { subscription, plan, inactive } = await loadActiveSubscription(organizationId);
  if (inactive) return { enforced: false, allowed: true, plan: null, note: 'الاشتراك غير فعّال — لا حدّ دقائق مطبّق' };
  if (!plan) return { enforced: false, allowed: true, plan: null, note: 'لا اشتراك فعّال — لا حدّ دقائق مطبّق' };
  const overrides = subscription && subscription.usage_limit_overrides ? subscription.usage_limit_overrides : {};
  const includedMinutes = resolveIncludedMinutes(plan, overrides);
  const usedSeconds = await readMonthlyUsageSeconds(organizationId);
  const decision = evaluateQuota({ includedMinutes, usedSeconds: usedSeconds || 0 });
  return {
    enforced: !decision.unlimited,
    ...decision,
    plan: { code: plan.code, name: plan.name },
    usage_readable: usedSeconds !== null,
    overridden: overrides && overrides.included_minutes != null && overrides.included_minutes !== '',
  };
}

/**
 * يرمي خطأ 402 إذا نفدت دقائق الخطة. يُستدعى قبل بدء/استمرار أي مكالمة
 * وقبل توليد رد واتساب (الحصة نفسها تحمي كل القنوات من الاستهلاك).
 * @param {string} organizationId
 */
export async function assertCallAllowed(organizationId) {
  if (!organizationId) return;
  const status = await getQuotaStatus(organizationId);
  if (status.allowed) return status;
  const err = new ApiError(
    402,
    `انتهت دقائق خطتك (${status.used_minutes} من ${status.included_minutes} دقيقة). رقِّ الخطة أو انتظر بداية الشهر الجديد.`
  );
  err.code = 'plan_minutes_exhausted';
  err.quota = status;
  throw err;
}

/** اسم بديل أوضح للاستخدام على قنوات غير المكالمات (واتساب). */
export const assertQuotaAllowed = assertCallAllowed;

export default {
  evaluateQuota, resolveIncludedMinutes, readMonthlyUsageSeconds,
  loadActiveSubscription, getQuotaStatus, assertCallAllowed, assertQuotaAllowed,
};
