/**
 * مساحات العمل (P1-1) — CRUD فوق جدول workspaces (migration 0015).
 *
 * - كل استعلام مقيّد بالشركة (organization_id) بعد التحقق من العضوية.
 * - الإنشاء والتعديل والأرشفة للمالك أو المسؤول فقط، وكل تغيير يُسجَّل في audit_logs.
 * - إن لم تُطبّق migration 0015 بعد: GET يعيد قائمة فارغة مع علَم migration_required،
 *   والكتابة تعيد 503 برسالة واضحة — لا أخطاء 500 غامضة.
 */
import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';
import { normalizeTemplateCode, TEMPLATE_CODES } from '../engine/template-codes.js';
import supabase from './db-client.js';

const STATUSES = ['active', 'archived'];

function isSchemaMissing(error) {
  const text = `${error?.code || ''} ${error?.message || ''}`;
  return /PGRST205|42P01/i.test(text) || (/workspaces/i.test(text) && /schema cache|could not find/i.test(text));
}

function cleanWorkspace(body = {}) {
  const out = {};
  if (body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (name.length < 2 || name.length > 120) throw new ApiError(400, 'اسم مساحة العمل مطلوب (2 إلى 120 حرفاً)');
    out.name = name;
  }
  if (body.template_code !== undefined) out.template_code = body.template_code ? String(body.template_code).trim().slice(0, 80) : null;
  if (body.description !== undefined) out.description = body.description ? String(body.description).trim().slice(0, 500) : null;
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) throw new ApiError(400, 'حالة مساحة العمل غير صحيحة');
    out.status = body.status;
  }
  if (body.settings !== undefined) {
    if (!body.settings || typeof body.settings !== 'object' || Array.isArray(body.settings)) {
      throw new ApiError(400, 'إعدادات مساحة العمل يجب أن تكون كائناً');
    }
    out.settings = body.settings;
  }
  return out;
}

/**
 * توحيد رمز القالب مع sector_templates.code: الرموز القديمة (clinic, logistics…)
 * تُحوَّل إلى رمز القالب القياسي، والرمز غير المعروف يُرفض برسالة واضحة.
 */
async function canonicalTemplateCode(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  let allowed = TEMPLATE_CODES;
  try {
    const { data, error } = await supabase.from('sector_templates').select('code');
    if (!error && Array.isArray(data) && data.length) allowed = data.map((row) => row.code).filter(Boolean);
  } catch { /* الكتالوج غير متاح — نستخدم القائمة القياسية */ }
  const normalized = normalizeTemplateCode(value, { allowed });
  if (!normalized) throw new ApiError(400, `رمز القالب غير معروف: ${value}`);
  return normalized;
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  const membership = await requireMembership(authUser, organizationId);
  const canManage = membership.role === 'owner' || membership.role === 'admin';

  if (req.method === 'GET') {
    const id = req.query.id;
    let query = supabase
      .from('workspaces')
      .select('*')
      .eq('organization_id', organizationId);
    if (id) query = query.eq('id', id);
    const { data: workspaces, error } = await query.order('created_at', { ascending: true });
    if (error) {
      if (isSchemaMissing(error)) {
        return res.status(200).json({ workspaces: [], migration_required: true, my_role: membership.role });
      }
      throw new ApiError(500, 'تعذر تحميل مساحات العمل: ' + error.message);
    }

    // عدد الوكلاء لكل مساحة (عزل بالشركة نفسها)
    let counts = {};
    const { data: agents, error: agentsError } = await supabase
      .from('agents')
      .select('id, workspace_id')
      .eq('organization_id', organizationId);
    if (!agentsError) {
      for (const row of agents || []) {
        if (!row.workspace_id) continue;
        counts[row.workspace_id] = (counts[row.workspace_id] || 0) + 1;
      }
    }
    return res.status(200).json({
      workspaces: (workspaces || []).map((w) => {
        const code = normalizeTemplateCode(w.template_code) || w.template_code;
        const settings = w.settings && typeof w.settings === 'object' && w.settings.template_code
          ? { ...w.settings, template_code: normalizeTemplateCode(w.settings.template_code) || w.settings.template_code }
          : w.settings;
        return { ...w, template_code: code, settings, agents_count: counts[w.id] || 0 };
      }),
      migration_required: false,
      can_manage: canManage,
      my_role: membership.role,
    });
  }

  if (!canManage) {
    throw new ApiError(403, 'إدارة مساحات العمل تتطلب صلاحية مالك أو مسؤول');
  }

  if (req.method === 'POST') {
    const payload = cleanWorkspace({ name: req.body?.name, template_code: req.body?.template_code, description: req.body?.description, settings: req.body?.settings });
    if ('template_code' in payload) payload.template_code = await canonicalTemplateCode(payload.template_code);
    const { data, error } = await supabase
      .from('workspaces')
      .insert({ ...payload, organization_id: organizationId, status: 'active' })
      .select()
      .single();
    if (error) {
      if (isSchemaMissing(error)) throw new ApiError(503, 'مساحات العمل تحتاج تطبيق migration 0015_workspaces.sql أولاً', { expose: true, code: 'schema_missing' });
      throw new ApiError(500, 'تعذر إنشاء مساحة العمل: ' + error.message);
    }
    await audit(organizationId, authUser, 'workspace.created', 'workspace', data.id, { name: data.name, template_code: data.template_code });
    return res.status(201).json(data);
  }

  const id = req.query.id || req.body?.id;
  if (!id) throw new ApiError(400, 'معرّف مساحة العمل (id) مطلوب');

  const { data: existing, error: findError } = await supabase
    .from('workspaces')
    .select('id, name, status')
    .eq('id', id)
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (findError) {
    if (isSchemaMissing(findError)) throw new ApiError(503, 'مساحات العمل تحتاج تطبيق migration 0015_workspaces.sql أولاً', { expose: true, code: 'schema_missing' });
    throw new ApiError(500, 'تعذر قراءة مساحة العمل: ' + findError.message);
  }
  if (!existing) throw new ApiError(404, 'مساحة العمل غير موجودة في هذه الشركة');

  if (req.method === 'PUT') {
    const payload = cleanWorkspace(req.body || {});
    if (Object.keys(payload).length === 0) throw new ApiError(400, 'لا توجد حقول للتحديث');
    if ('template_code' in payload) payload.template_code = await canonicalTemplateCode(payload.template_code);
    const { data, error } = await supabase
      .from('workspaces')
      .update({ ...payload, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('organization_id', organizationId)
      .select()
      .single();
    if (error) throw new ApiError(500, 'تعذر تحديث مساحة العمل: ' + error.message);
    await audit(organizationId, authUser, 'workspace.updated', 'workspace', id, payload);
    return res.status(200).json(data);
  }

  if (req.method === 'DELETE') {
    // أرشفة ناعمة — لا حذف فعلي كي لا تُفقد ربط الوكلاء والمعرفة
    const { data, error } = await supabase
      .from('workspaces')
      .update({ status: 'archived', updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('organization_id', organizationId)
      .select()
      .single();
    if (error) throw new ApiError(500, 'تعذر أرشفة مساحة العمل: ' + error.message);
    await audit(organizationId, authUser, 'workspace.archived', 'workspace', id, { name: existing.name });
    return res.status(200).json({ ok: true, workspace: data });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
