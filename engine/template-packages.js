/**
 * حزم القوالب (P1-3): لقطات إصدارات، تحقق متطلبات، واختيار الإصدار عند التطبيق.
 * تعريف الإصدار = لقطة كاملة من محتوى القالب في `template_versions`؛ التطبيق
 * ينسخ المحتوى إلى صفوف الشركة (وكيل/معرفة/مساحة عمل) فلا تُغيّر تعديلات القالب
 * اللاحقة ما طُبّق سابقاً — التخصيص منفصل عن الأصل.
 */
import supabase from '../api/db-client.js';

export class TemplatePackageError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.statusCode = statusCode;
  }
}

/** الحقول التي تُحفظ في الإصدار (كل ما يلزم لتطبيق القالب). */
export const SNAPSHOT_FIELDS = [
  'code', 'sector', 'sector_en', 'name_ar', 'tagline', 'vision2030_alignment',
  'use_cases', 'sample_prompts', 'agent_config', 'knowledge_seed', 'extensions',
  'kpis', 'gradient_from', 'gradient_to',
];

const JSON_FIELDS = ['use_cases', 'sample_prompts', 'agent_config', 'knowledge_seed', 'extensions', 'kpis'];

/** تطبيع صف القالب: بعض الطبقات تعيد jsonb نصاً. */
export function normalizeTemplateRow(raw = {}) {
  const out = { ...raw };
  for (const field of JSON_FIELDS) {
    if (typeof out[field] === 'string') {
      try { out[field] = JSON.parse(out[field]); } catch { /* نتركه كما هو */ }
    }
  }
  return out;
}

/** لقطة الإصدار: الحقول المحتوى فقط بلا معرفات/عدّادات. */
export function snapshotTemplate(template = {}) {
  const row = normalizeTemplateRow(template || {});
  const snapshot = {};
  for (const field of SNAPSHOT_FIELDS) {
    if (row[field] !== undefined) snapshot[field] = row[field];
  }
  return snapshot;
}

/**
 * تحقق متطلبات القالب قبل التطبيق أو النشر.
 * المتطلبات الأساسية: الاسم وإعداد وكيل غير فارغ. القالب قد يضيف حقولاً مطلوبة
 * عبر agent_config.requirements (مسارات مثل "knowledge_seed.profile").
 */
export function checkTemplateRequirements(template = {}) {
  const row = normalizeTemplateRow(template || {});
  const missing = [];
  if (!row.name_ar || String(row.name_ar).trim().length < 2) missing.push('اسم القالب (name_ar)');
  const cfg = row.agent_config;
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg) || Object.keys(cfg).length === 0) {
    missing.push('إعداد الوكيل (agent_config)');
  }
  const extra = Array.isArray(cfg?.requirements) ? cfg.requirements : [];
  for (const path of extra) {
    const value = String(path || '').split('.').reduce((acc, key) => (acc == null ? acc : acc[key]), row);
    const empty = value === undefined || value === null
      || (typeof value === 'string' && !value.trim())
      || (Array.isArray(value) && value.length === 0);
    if (empty) missing.push(`حقل مطلوب: ${path}`);
  }
  return { ok: missing.length === 0, missing };
}

export function nextTemplateVersion(versions = []) {
  const max = (Array.isArray(versions) ? versions : []).reduce((m, v) => Math.max(m, Number(v?.version) || 0), 0);
  return max + 1;
}

/**
 * يختار إصداراً من قائمة الإصدارات.
 * - بلا رقم: الإصدار الحالي (is_current) أو الأعلى رقماً.
 * - برقم: يجب أن يوجد وإلا خطأ 404.
 * - قائمة فارغة بلا رقم: null (قاعدة قديمة بلا إصدارات).
 */
export function pickTemplateVersion(versions = [], requested = null) {
  const list = Array.isArray(versions) ? versions : [];
  if (requested !== null && requested !== undefined && requested !== '') {
    const number = Number(requested);
    const found = list.find((v) => Number(v.version) === number);
    if (!found) throw new TemplatePackageError(404, `إصدار القالب ${requested} غير موجود`);
    return found;
  }
  if (!list.length) return null;
  return list.find((v) => v.is_current) || [...list].sort((a, b) => Number(b.version) - Number(a.version))[0];
}

/** دمج إعدادات مساحة العمل بلا مسح مفاتيح قائمة. */
export function mergeWorkspaceSettings(existing = {}, patch = {}) {
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};
  const out = { ...base };
  for (const [key, value] of Object.entries(patch || {})) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

export function isTemplateVersionsMissing(error) {
  const text = `${error?.code || ''} ${error?.message || ''}`;
  return /PGRST205|42P01/i.test(text) || (/template_versions/i.test(text) && /schema cache|could not find/i.test(text));
}

/** إصدارات قالب (الأحدث أولاً). عند عدم تطبيق 0017 تعيد migration_required. */
export async function listTemplateVersions(code) {
  const { data, error } = await supabase
    .from('template_versions')
    .select('*')
    .eq('template_code', code)
    .order('version', { ascending: false });
  if (error) {
    if (isTemplateVersionsMissing(error)) return { versions: [], migration_required: true };
    throw new TemplatePackageError(500, 'تعذر تحميل إصدارات القالب: ' + error.message);
  }
  return { versions: data || [], migration_required: false };
}

/** يحمّل الإصدار المطلوب (أو null إن لم توجد إصدارات ولم يُطلب رقم). */
export async function loadTemplateVersion(code, requested = null) {
  const { versions, migration_required } = await listTemplateVersions(code);
  if (migration_required) {
    if (requested) throw new TemplatePackageError(503, 'إصدارات القوالب تحتاج تطبيق migration 0017_template_versions.sql أولاً');
    return null;
  }
  return pickTemplateVersion(versions, requested);
}

/** ينشر إصداراً جديداً من محتوى القالب الحالي ويجعله الحالي. */
export async function publishTemplateVersion({ template, changelog = null, publishedBy = 'system' }) {
  const row = normalizeTemplateRow(template);
  const { versions, migration_required } = await listTemplateVersions(row.code);
  if (migration_required) throw new TemplatePackageError(503, 'إصدارات القوالب تحتاج تطبيق migration 0017_template_versions.sql أولاً');
  const version = nextTemplateVersion(versions);
  await supabase.from('template_versions').update({ is_current: false }).eq('template_code', row.code);
  const { data, error } = await supabase
    .from('template_versions')
    .insert({
      template_id: row.id,
      template_code: row.code,
      version,
      snapshot: snapshotTemplate(row),
      changelog: changelog ? String(changelog).slice(0, 500) : null,
      is_current: true,
      published_by: publishedBy || 'system',
      published_at: new Date().toISOString(),
    })
    .select()
    .single();
  if (error) throw new TemplatePackageError(500, 'تعذر نشر إصدار القالب: ' + error.message);
  return data;
}

export default {
  SNAPSHOT_FIELDS, normalizeTemplateRow, snapshotTemplate, checkTemplateRequirements,
  nextTemplateVersion, pickTemplateVersion, mergeWorkspaceSettings,
  listTemplateVersions, loadTemplateVersion, publishTemplateVersion, TemplatePackageError,
};
