/**
 * Extension Workspace API — مساحة عمل واحدة لكل إضافة مفعّلة.
 * GET  ?code=booking&workspace=1 → لوحة المساحة (إحصاءات + عمليات + إعدادات + سجل)
 * POST { code, action: create|update_status|assign|note } → إدارة العمليات
 * Multi-Tenant: عزل كامل + الإضافة يجب أن تكون مفعّلة لهذه الشركة.
 */
import supabase from './db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';
import { getExtension, getRegistry } from '../engine/extensions/registry.js';
import { getWorkspaceMeta, getChannelLabel, buildMetrics } from '../engine/extensions/workspace.js';

const MANAGER_ROLES = ['owner', 'admin'];
const VALID_CHANNELS = ['phone', 'whatsapp', 'widget', 'manual', 'api'];

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  const membership = await requireMembership(authUser, organizationId);
  const q = req.query || {};
  const code = q.code || (req.body && req.body.code);

  if (!code) throw new ApiError(400, 'رمز الإضافة مطلوب');
  const ext = getExtension(code);
  const meta = getWorkspaceMeta(code);
  if (!ext || !meta) throw new ApiError(404, 'لا توجد مساحة عمل لهذه الإضافة');

  /* --------------------------- لوحة مساحة العمل --------------------------- */
  if (req.method === 'GET') {
    const { data: settings } = await supabase
      .from('extension_settings')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('extension_code', code)
      .maybeSingle();
    if (!settings || settings.status !== 'enabled') {
      throw new ApiError(400, 'الإضافة غير مفعّلة لهذه الشركة — فعّلها من مركز الإضافات');
    }

    let opsQuery = supabase
      .from('extension_operations')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('extension_code', code)
      .order('created_at', { ascending: false })
      .limit(300);
    if (q.status) opsQuery = opsQuery.eq('status', q.status);
    if (q.channel) opsQuery = opsQuery.eq('channel', q.channel);
    if (q.search) opsQuery = opsQuery.or(`ref.ilike.%${q.search}%,customer_name.ilike.%${q.search}%,customer_phone.ilike.%${q.search}%,subject.ilike.%${q.search}%`);
    const { data: operations, error: opsError } = await opsQuery;
    if (opsError) throw new ApiError(500, opsError.message);

    const { data: logs } = await supabase
      .from('extension_logs')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('extension_code', code)
      .order('created_at', { ascending: false })
      .limit(50);

    const { data: agents } = await supabase
      .from('agents')
      .select('id, name, status')
      .eq('organization_id', organizationId);

    // أداء الوكلاء: عدد العمليات لكل وكيل (من العمليات الفعلية)
    const byAgent = {};
    for (const op of operations || []) {
      if (!op.agent_id) continue;
      const agent = (agents || []).find((a) => a.id === op.agent_id);
      const key = agent ? agent.name : 'غير معيّن';
      byAgent[key] = (byAgent[key] || 0) + 1;
    }

    return res.status(200).json({
      extension: {
        code: ext.code, name: ext.name, description: ext.description, icon: ext.icon,
        enabled: settings.status === 'enabled',
        external_status: settings.external_status || (ext.requires_external ? 'not_connected' : 'not_applicable'),
        external_provider: ext.external_provider || null,
        requires_external: ext.requires_external,
      },
      workspace: meta,
      metrics: buildMetrics(operations, code),
      operations: (operations || []).map((op) => ({ ...op, channel_label: getChannelLabel(op.channel) })),
      agents: (agents || []).map((a) => ({ id: a.id, name: a.name, status: a.status })),
      agent_performance: byAgent,
      settings: { ...settings, config: settings.config || {}, permissions: settings.permissions || [] },
      logs: logs || [],
      my_role: membership.role,
      can_manage: MANAGER_ROLES.includes(membership.role),
      channel_labels: { phone: 'مكالمة هاتفية', whatsapp: 'WhatsApp', widget: 'Website Widget', manual: 'إجراء يدوي', api: 'API خارجي' },
    });
  }

  /* --------------------------- إدارة العمليات --------------------------- */
  if (req.method === 'POST') {
    const body = req.body || {};
    if (!MANAGER_ROLES.includes(membership.role)) {
      throw new ApiError(403, 'إدارة العمليات متاحة لمدير الشركة أو من يملك الصلاحية');
    }

    if (body.action === 'create') {
      const fields = meta.fields || [];
      for (const f of fields) {
        if (f.required && (!body.data || !String(body.data[f.key] || '').trim())) {
          throw new ApiError(400, `الحقل «${f.label}» مطلوب`);
        }
      }
      const data = body.data || {};
      const ref = `${code === 'booking' ? 'BK' : code === 'complaints' ? 'CMP' : code === 'tickets' ? 'TKT' : 'LD'}-${Date.now().toString(36).toUpperCase()}`;
      const { data: created, error } = await supabase
        .from('extension_operations')
        .insert({
          organization_id: organizationId,
          extension_code: code,
          ref,
          customer_name: data.customer_name || null,
          customer_phone: data.customer_phone || null,
          channel: VALID_CHANNELS.includes(body.channel) ? body.channel : 'manual',
          agent_id: body.agent_id || null,
          status: 'new',
          priority: ['low', 'normal', 'high', 'urgent'].includes(data.priority) ? data.priority : 'normal',
          subject: data.subject || null,
          detail: data,
          scheduled_at: data.scheduled_at ? new Date(data.scheduled_at).toISOString() : null,
        })
        .select()
        .single();
      if (error) throw new ApiError(500, 'تعذر إنشاء العملية: ' + error.message);
      await supabase.from('extension_logs').insert({
        organization_id: organizationId,
        extension_code: code,
        agent_id: body.agent_id || null,
        channel: body.channel || 'manual',
        action: 'operation.created',
        result: 'success',
        detail: { ref, customer: data.customer_name },
      });
      await audit(organizationId, authUser, 'extension.operation_created', 'extension_operation', created.id, { ref, code });
      return res.status(201).json({ ok: true, operation: created });
    }

    const id = body.id;
    if (!id) throw new ApiError(400, 'معرّف العملية مطلوب');
    const { data: existing } = await supabase
      .from('extension_operations')
      .select('*')
      .eq('id', id)
      .eq('organization_id', organizationId)
      .maybeSingle();
    if (!existing) throw new ApiError(404, 'العملية غير موجودة في شركتك');

    if (body.action === 'update_status') {
      if (!meta.statuses.includes(body.status)) throw new ApiError(400, 'حالة غير صحيحة');
      const { data: updated, error } = await supabase
        .from('extension_operations')
        .update({ status: body.status, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select()
        .single();
      if (error) throw new ApiError(500, error.message);
      await supabase.from('extension_logs').insert({
        organization_id: organizationId, extension_code: code, agent_id: existing.agent_id,
        channel: existing.channel, action: 'operation.status_changed', result: 'success',
        detail: { ref: existing.ref, from: existing.status, to: body.status },
      });
      return res.status(200).json({ ok: true, operation: updated });
    }

    if (body.action === 'assign') {
      const { data: updated, error } = await supabase
        .from('extension_operations')
        .update({ assigned_to: body.assigned_to || null, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select()
        .single();
      if (error) throw new ApiError(500, error.message);
      await supabase.from('extension_logs').insert({
        organization_id: organizationId, extension_code: code, agent_id: existing.agent_id,
        channel: existing.channel, action: 'operation.assigned', result: 'success',
        detail: { ref: existing.ref, to: body.assigned_to },
      });
      return res.status(200).json({ ok: true, operation: updated });
    }

    if (body.action === 'priority') {
      if (!['low', 'normal', 'high', 'urgent'].includes(body.priority)) throw new ApiError(400, 'أولوية غير صحيحة');
      const { data: updated, error } = await supabase
        .from('extension_operations')
        .update({ priority: body.priority, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select()
        .single();
      if (error) throw new ApiError(500, error.message);
      return res.status(200).json({ ok: true, operation: updated });
    }

    if (body.action === 'note') {
      const note = String(body.note || '').trim();
      if (!note) throw new ApiError(400, 'الملاحظة فارغة');
      const stamp = `[${new Date().toLocaleString('ar-SA')}] ${note}`;
      const { data: updated, error } = await supabase
        .from('extension_operations')
        .update({ notes: (existing.notes ? existing.notes + '\n' : '') + stamp, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select()
        .single();
      if (error) throw new ApiError(500, error.message);
      await supabase.from('extension_logs').insert({
        organization_id: organizationId, extension_code: code, agent_id: existing.agent_id,
        channel: existing.channel, action: 'operation.note_added', result: 'success',
        detail: { ref: existing.ref, note: note.slice(0, 120) },
      });
      return res.status(200).json({ ok: true, operation: updated });
    }

    throw new ApiError(400, 'إجراء غير معروف');
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
