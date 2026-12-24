/**
 * مسارات العمل (P2) — CRUD + اختبار تشغيل فوق جدولي workflows و workflow_runs (migration 0016).
 *
 * - القراءة لكل أعضاء الشركة؛ الإنشاء/التعديل/الأرشفة للمالك أو المسؤول فقط.
 * - التشغيل الاختباري (action: 'run') متاح لأي عضو ويُنفَّذ بمنفّذين وهميين (dry run)
 *   ويُسجَّل في workflow_runs ليرى المستخدم أثر كل خطوة قبل التفعيل.
 * - إن لم تُطبّق 0016: GET يعيد migration_required=true والكتابة 503 برسالة واضحة.
 */
import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';
import { enforceRateLimit } from '../engine/api-rate-limit.js';
import { invalidateOrgKnowledge } from '../engine/knowledge.js';
import supabase from './db-client.js';
import {
  validateWorkflow, normalizeDefinition, runWorkflow, buildDryRunHandlers,
  WORKFLOW_TRIGGERS, WORKFLOW_STATUSES,
} from '../engine/workflows.js';

const MIGRATION_HINT = 'سير العمل يحتاج تطبيق migration 0016_workflows.sql أولاً';

function isSchemaMissing(error) {
  const text = `${error?.code || ''} ${error?.message || ''}`;
  return /PGRST205|42P01/i.test(text) || (/workflow/i.test(text) && /schema cache|could not find/i.test(text));
}

function cleanWorkflowBody(body = {}, { partial = false } = {}) {
  const out = {};
  if (body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (name.length < 2 || name.length > 120) throw new ApiError(400, 'اسم سير العمل مطلوب (2 إلى 120 حرفاً)');
    out.name = name;
  }
  if (body.description !== undefined) {
    out.description = body.description ? String(body.description).trim().slice(0, 500) : null;
  }
  if (body.trigger !== undefined) {
    if (!WORKFLOW_TRIGGERS.includes(body.trigger)) {
      throw new ApiError(400, `المشغّل غير صحيح — المتاح: ${WORKFLOW_TRIGGERS.join('، ')}`);
    }
    out.trigger = body.trigger;
  }
  if (body.status !== undefined) {
    if (!WORKFLOW_STATUSES.includes(body.status)) throw new ApiError(400, 'حالة سير العمل غير صحيحة');
    out.status = body.status;
  }
  if (body.agent_id !== undefined) out.agent_id = body.agent_id || null;
  if (body.workspace_id !== undefined) out.workspace_id = body.workspace_id || null;
  if (body.definition !== undefined) {
    const check = validateWorkflow(body.definition);
    if (!check.valid) throw new ApiError(400, 'تعريف سير العمل غير صحيح: ' + check.errors.join('؛ '));
    out.definition = normalizeDefinition(body.definition);
  }
  if (!partial && !out.name) throw new ApiError(400, 'اسم سير العمل مطلوب');
  if (!partial && !out.definition) throw new ApiError(400, 'تعريف سير العمل (definition) مطلوب');
  return out;
}

async function assertAgentInOrg(agentId, organizationId) {
  const { data, error } = await supabase
    .from('agents')
    .select('id')
    .eq('id', agentId)
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (error) throw new ApiError(500, 'تعذر التحقق من الوكيل: ' + error.message);
  if (!data) throw new ApiError(404, 'الوكيل غير موجود في هذه الشركة');
}

async function assertWorkspaceInOrg(workspaceId, organizationId) {
  const { data, error } = await supabase
    .from('workspaces')
    .select('id')
    .eq('id', workspaceId)
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (error) {
    if (/PGRST205|42P01|workspace/i.test(`${error.code || ''} ${error.message || ''}`)) {
      throw new ApiError(503, 'مساحات العمل تحتاج تطبيق migration 0015_workspaces.sql أولاً', { expose: true, code: 'schema_missing' });
    }
    throw new ApiError(500, 'تعذر التحقق من مساحة العمل: ' + error.message);
  }
  if (!data) throw new ApiError(404, 'مساحة العمل غير موجودة في هذه الشركة');
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  const membership = await requireMembership(authUser, organizationId);
  const canManage = membership.role === 'owner' || membership.role === 'admin';
  const q = req.query || {};
  const body = req.body || {};

  if (req.method === 'GET') {
    if (q.id) {
      const { data: workflow, error } = await supabase
        .from('workflows')
        .select('*')
        .eq('id', q.id)
        .eq('organization_id', organizationId)
        .maybeSingle();
      if (error) {
        if (isSchemaMissing(error)) {
          return res.status(200).json({ workflow: null, runs: [], migration_required: true, my_role: membership.role });
        }
        throw new ApiError(500, 'تعذر تحميل سير العمل: ' + error.message);
      }
      if (!workflow) throw new ApiError(404, 'سير العمل غير موجود في هذه الشركة');
      const { data: runs, error: runsError } = await supabase
        .from('workflow_runs')
        .select('*')
        .eq('workflow_id', workflow.id)
        .eq('organization_id', organizationId)
        .order('started_at', { ascending: false })
        .limit(20);
      if (runsError && !isSchemaMissing(runsError)) {
        throw new ApiError(500, 'تعذر تحميل سجل التشغيل: ' + runsError.message);
      }
      return res.status(200).json({ workflow, runs: runs || [], can_manage: canManage, my_role: membership.role, migration_required: false });
    }

    let query = supabase
      .from('workflows')
      .select('*')
      .eq('organization_id', organizationId);
    if (q.agent_id) query = query.eq('agent_id', q.agent_id);
    if (q.workspace_id) query = query.eq('workspace_id', q.workspace_id);
    if (q.status) query = query.eq('status', q.status);
    const { data: workflows, error } = await query.order('created_at', { ascending: false });
    if (error) {
      if (isSchemaMissing(error)) {
        return res.status(200).json({ workflows: [], runs: [], migration_required: true, can_manage: canManage, my_role: membership.role });
      }
      throw new ApiError(500, 'تعذر تحميل مسارات العمل: ' + error.message);
    }

    let runsQuery = supabase
      .from('workflow_runs')
      .select('*')
      .eq('organization_id', organizationId)
      .order('started_at', { ascending: false })
      .limit(20);
    if (q.runs_for) runsQuery = runsQuery.eq('workflow_id', q.runs_for);
    const { data: runs, error: runsError } = await runsQuery;
    if (runsError && !isSchemaMissing(runsError)) {
      throw new ApiError(500, 'تعذر تحميل سجل التشغيل: ' + runsError.message);
    }
    return res.status(200).json({
      workflows: workflows || [],
      runs: runs || [],
      migration_required: false,
      can_manage: canManage,
      my_role: membership.role,
    });
  }

  /* ------------------------- تشغيل اختباري (dry run) ------------------------- */
  if (req.method === 'POST' && body.action === 'run') {
    enforceRateLimit(req, { scope: 'workflow-run', identity: authUser.id, limit: 30, windowMs: 60_000 });
    const id = body.id || q.id;
    if (!id) throw new ApiError(400, 'معرّف سير العمل (id) مطلوب');
    const { data: workflow, error } = await supabase
      .from('workflows')
      .select('*')
      .eq('id', id)
      .eq('organization_id', organizationId)
      .maybeSingle();
    if (error) {
      if (isSchemaMissing(error)) throw new ApiError(503, MIGRATION_HINT, { expose: true, code: 'schema_missing' });
      throw new ApiError(500, 'تعذر قراءة سير العمل: ' + error.message);
    }
    if (!workflow) throw new ApiError(404, 'سير العمل غير موجود في هذه الشركة');

    const input = body.input && typeof body.input === 'object' && !Array.isArray(body.input) ? body.input : {};
    const startedAt = new Date();
    const result = await runWorkflow(workflow, {
      input,
      context: { organization_id: organizationId, agent_id: workflow.agent_id || null, dry_run: true },
      handlers: buildDryRunHandlers(workflow.definition),
    });
    const durationMs = Date.now() - startedAt.getTime();

    let runId = null;
    let persisted = false;
    try {
      const { data: run, error: runError } = await supabase
        .from('workflow_runs')
        .insert({
          organization_id: organizationId,
          workflow_id: workflow.id,
          agent_id: workflow.agent_id || null,
          status: result.status,
          trigger: 'test',
          is_test: true,
          input,
          output: result.output || null,
          steps: result.steps || [],
          waiting_for: result.waiting_for || null,
          error: result.error || null,
          duration_ms: durationMs,
          started_at: startedAt.toISOString(),
          finished_at: new Date().toISOString(),
        })
        .select()
        .single();
      if (!runError && run) {
        runId = run.id;
        persisted = true;
      }
    } catch (e) {
      console.warn('[workflows] run not persisted:', e.message);
    }
    return res.status(200).json({ ok: result.status !== 'failed', result, run_id: runId, persisted });
  }

  if (!canManage) throw new ApiError(403, 'إدارة مسارات العمل تتطلب صلاحية مالك أو مسؤول');

  if (req.method === 'POST') {
    const payload = cleanWorkflowBody(body);
    if (payload.agent_id) await assertAgentInOrg(payload.agent_id, organizationId);
    if (payload.workspace_id) await assertWorkspaceInOrg(payload.workspace_id, organizationId);
    const { data, error } = await supabase
      .from('workflows')
      .insert({
        ...payload,
        organization_id: organizationId,
        trigger: payload.trigger || 'manual',
        status: payload.status || 'draft',
        created_by: authUser.email || null,
      })
      .select()
      .single();
    if (error) {
      if (isSchemaMissing(error)) throw new ApiError(503, MIGRATION_HINT, { expose: true, code: 'schema_missing' });
      throw new ApiError(500, 'تعذر إنشاء سير العمل: ' + error.message);
    }
    invalidateOrgKnowledge(organizationId);
    await audit(organizationId, authUser, 'workflow.created', 'workflow', data.id, { name: data.name, trigger: data.trigger });
    return res.status(201).json(data);
  }

  const id = q.id || body.id;
  if (!id) throw new ApiError(400, 'معرّف سير العمل (id) مطلوب');

  const { data: existing, error: findError } = await supabase
    .from('workflows')
    .select('id, name, agent_id, status')
    .eq('id', id)
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (findError) {
    if (isSchemaMissing(findError)) throw new ApiError(503, MIGRATION_HINT, { expose: true, code: 'schema_missing' });
    throw new ApiError(500, 'تعذر قراءة سير العمل: ' + findError.message);
  }
  if (!existing) throw new ApiError(404, 'سير العمل غير موجود في هذه الشركة');

  if (req.method === 'PUT') {
    const payload = cleanWorkflowBody(body, { partial: true });
    if (Object.keys(payload).length === 0) throw new ApiError(400, 'لا توجد حقول للتحديث');
    if (payload.agent_id) await assertAgentInOrg(payload.agent_id, organizationId);
    if (payload.workspace_id) await assertWorkspaceInOrg(payload.workspace_id, organizationId);
    const { data, error } = await supabase
      .from('workflows')
      .update({ ...payload, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('organization_id', organizationId)
      .select()
      .single();
    if (error) throw new ApiError(500, 'تعذر تحديث سير العمل: ' + error.message);
    invalidateOrgKnowledge(organizationId);
    await audit(organizationId, authUser, 'workflow.updated', 'workflow', id, { name: data.name, status: data.status });
    return res.status(200).json(data);
  }

  if (req.method === 'DELETE') {
    const { data, error } = await supabase
      .from('workflows')
      .update({ status: 'archived', updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('organization_id', organizationId)
      .select()
      .single();
    if (error) throw new ApiError(500, 'تعذر أرشفة سير العمل: ' + error.message);
    invalidateOrgKnowledge(organizationId);
    await audit(organizationId, authUser, 'workflow.archived', 'workflow', id, { name: existing.name });
    return res.status(200).json({ ok: true, workflow: data });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
