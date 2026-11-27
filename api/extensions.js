/**
 * Extensions API — مركز الإضافات: تصفح/تفعيل/إعداد/اختبار + سجل العمليات.
 * Multi-Tenant: كل شركة لها إعداداتها المستقلة، وفحص العضوية في كل طلب.
 * الأسرار (API Keys) تُشفّر AES-256 ولا تُرجع أبداً — فقط حالتها.
 */
import supabase from './db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';
import { encryptSecret, maskSecret } from '../engine/admin-auth.js';
import { getRegistry, getExtension, getCategories, getFutureExtensions, resolveToolCall, executeInternalTool } from '../engine/extensions/registry.js';

const CHANNEL_LABELS = { phone: 'المكالمات (Asterisk/SIP)', whatsapp: 'WhatsApp', widget: 'Website Widget' };

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);
  const q = req.query || {};

  /* ----------------- حالة الإضافات للقائمة (خفيف ومفهرس) ----------------- */
  if (req.method === 'GET' && q.summary === '1') {
    const { data: rows } = await supabase
      .from('extension_settings')
      .select('extension_code, status, agent_id')
      .eq('organization_id', organizationId);
    const registry = getRegistry();
    const enabled = (rows || []).filter((r) => r.status === 'enabled');
    return res.status(200).json({
      enabled: enabled
        .map((r) => {
          const ext = registry.find((e) => e.code === r.extension_code);
          return ext ? { code: ext.code, name: ext.name, icon: ext.icon, agent_id: r.agent_id, href: '/app/extensions/workspace?code=' + ext.code } : null;
        })
        .filter(Boolean),
      total_enabled: enabled.length,
      my_role: (await requireMembership(authUser, organizationId)).role,
    });
  }

  /* ------------------------------ سجل الإضافات ------------------------------ */
  if (req.method === 'GET' && !q.code) {
    const { data: configs } = await supabase
      .from('extension_settings')
      .select('*')
      .eq('organization_id', organizationId);
    const { data: agents } = await supabase
      .from('agents')
      .select('id, name, status')
      .eq('organization_id', organizationId)
      .eq('status', 'published');
    const registry = getRegistry();
    const byCode = {};
    for (const c of configs || []) {
      if (c.extension_code) byCode[c.extension_code] = c;
    }
    return res.status(200).json({
      extensions: registry.map((ext) => {
        const cfg = byCode[ext.code];
        return {
          ...ext,
          installed: Boolean(cfg),
          status: cfg ? cfg.status : 'not_installed', // enabled | disabled | needs_setup | not_installed
          agent_id: cfg?.agent_id || null,
          allowed_channels: cfg?.allowed_channels || [],
          external_status: cfg?.external_status || (ext.requires_external ? 'not_connected' : 'not_applicable'),
          config: cfg?.config || {},
          // permissions = كائنات السجل (التسميات والوصف) — لا تُستبدل بمفاتيح الشركة
          permissions: ext.permissions || [],
          // المفاتيح الممنوحة فعلياً (نصية) — كما تتوقعها الواجهة
          permissionsList: cfg?.permissions || [],
          granted_permissions: cfg?.permissions || [],
        };
      }),
      categories: getCategories(),
      future: getFutureExtensions(),
      published_agents: (agents || []).map((a) => ({ id: a.id, name: a.name })),
      channel_labels: CHANNEL_LABELS,
    });
  }

  /* ----------------------------- إعدادات إضافة ----------------------------- */
  if (req.method === 'GET' && q.code) {
    const ext = getExtension(q.code);
    if (!ext) throw new ApiError(404, 'الإضافة غير موجودة في السجل');
    const { data: cfg } = await supabase
      .from('extension_settings')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('extension_code', q.code)
      .maybeSingle();
    const { data: logs } = await supabase
      .from('extension_logs')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('extension_code', q.code)
      .order('created_at', { ascending: false })
      .limit(40);
    const { data: agents } = await supabase
      .from('agents')
      .select('id, name, status')
      .eq('organization_id', organizationId);
    return res.status(200).json({
      extension: ext,
      config: cfg ? { ...cfg, config: maskSecretInConfig(cfg.config), external_status: cfg.external_status || 'not_connected' } : null,
      logs: logs || [],
      agents: agents || [],
      channel_labels: CHANNEL_LABELS,
    });
  }

  /* --------------------------- تفعيل/تعطيل/حفظ --------------------------- */
  if (req.method === 'POST') {
    const body = req.body || {};
    const ext = getExtension(body.code);
    if (!ext) throw new ApiError(404, 'الإضافة غير موجودة');
    const action = body.action;

    if (action === 'enable' || action === 'save') {
      // تحقق: وكيل منشور فقط + قنوات يدعمها النظام فعلاً + الصلاحيات ضمن المعروفة
      let agentId = body.agent_id || null;
      if (agentId) {
        const { data: agent } = await supabase.from('agents').select('id, status').eq('id', agentId).eq('organization_id', organizationId).maybeSingle();
        if (!agent) throw new ApiError(400, 'الوكيل غير موجود في شركتك');
        if (agent.status !== 'published') throw new ApiError(400, 'الإضافات تُفعّل لوكلاء منشورين فقط — انشر الوكيل أولاً');
      }
      const channels = Array.isArray(body.allowed_channels) ? body.allowed_channels : [];
      const invalid = channels.filter((ch) => !ext.supports_phone && ch === 'phone' || !ext.supports_whatsapp && ch === 'whatsapp' || !ext.supports_widget && ch === 'widget');
      if (invalid.length) throw new ApiError(400, `القنوات غير المدعومة لهذه الإضافة: ${invalid.join('، ')}`);

      const requestedPerms = (body.permissions || []).map((p) => (typeof p === 'string' ? p : p.key));
      const validPerms = ext.permissions.map((p) => p.key);
      const unknown = requestedPerms.filter((p) => !validPerms.includes(p));
      if (unknown.length) throw new ApiError(400, `صلاحيات غير معروفة: ${unknown.join('، ')}`);

      // الحقول: تشفير أي secret
      const rawConfig = body.config || {};
      const cleanConfig = {};
      const secrets = {};
      for (const field of ext.fields || []) {
        const val = rawConfig[field.key];
        if (val == null || String(val).trim() === '') continue;
        if (field.type === 'secret') {
          secrets[field.key] = encryptSecret(String(val).trim());
          cleanConfig[field.key + '_masked'] = maskSecret(encryptSecret(String(val).trim()));
        } else {
          cleanConfig[field.key] = field.type === 'number' ? Number(val) : String(val).trim();
        }
      }
      const status = action === 'enable' ? 'enabled' : body.status || 'enabled';
      const externalStatus = ext.requires_external ? (rawConfig.api_base_url && rawConfig.api_key ? 'needs_verification' : 'not_connected') : 'not_applicable';

      const { data: existing } = await supabase
        .from('extension_settings')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('extension_code', ext.code)
        .maybeSingle();

      const payload = {
        organization_id: organizationId,
        extension_code: ext.code,
        agent_id: agentId,
        status,
        allowed_channels: channels,
        config: { ...cleanConfig, __secrets: secrets },
        permissions: requestedPerms,
        external_status: externalStatus,
        updated_at: new Date().toISOString(),
      };

      if (existing) {
        const { error } = await supabase.from('extension_settings').update(payload).eq('id', existing.id);
        if (error) throw new ApiError(500, 'تعذر حفظ إعدادات الإضافة: ' + error.message);
      } else {
        const { error } = await supabase.from('extension_settings').insert(payload);
        if (error) throw new ApiError(500, 'تعذر تثبيت الإضافة: ' + error.message);
      }

      await supabase.from('extension_logs').insert({
        organization_id: organizationId,
        extension_code: ext.code,
        agent_id: agentId,
        channel: channels[0] || null,
        action: 'extension.' + action,
        result: 'success',
        detail: { channels, permissions: requestedPerms, external_status: externalStatus },
      });
      await audit(organizationId, authUser, 'extension.' + action, 'extension_config', ext.code, { agent: agentId, channels });
      return res.status(200).json({
        ok: true,
        status,
        external_status: externalStatus,
        note: ext.requires_external && externalStatus !== 'connected'
          ? `الإضافة مفعّلة داخلياً — الربط الخارجي (${ext.external_provider}) غير مربوط: الحالة Not Connected حتى إتمام الربط والتحقق`
          : 'الإضافة مفعّلة وجاهزة للاختبار',
      });
    }

    if (action === 'disable') {
      const { error } = await supabase
        .from('extension_settings')
        .update({ status: 'disabled', updated_at: new Date().toISOString() })
        .eq('organization_id', organizationId)
        .eq('extension_code', body.code);
      if (error) throw new ApiError(500, 'تعذر التعطيل');
      await audit(organizationId, authUser, 'extension.disabled', 'extension_config', body.code, null);
      return res.status(200).json({ ok: true, status: 'disabled' });
    }

    if (action === 'delete') {
      // لا يُحذف سجل العمليات — يبقى للأرشفة
      await supabase.from('extension_settings').delete().eq('organization_id', organizationId).eq('extension_code', body.code);
      await audit(organizationId, authUser, 'extension.deleted', 'extension_config', body.code, null);
      return res.status(200).json({ ok: true, status: 'not_installed' });
    }

    /* ----------------------------- اختبار الإضافة ----------------------------- */
    if (action === 'test') {
      const { data: cfg } = await supabase
        .from('extension_settings')
        .select('*')
        .eq('organization_id', organizationId)
        .eq('extension_code', body.code)
        .maybeSingle();
      if (!cfg) throw new ApiError(400, 'ثبّت الإضافة أولاً قبل الاختبار');
      const resolved = resolveToolCall({
        config: { ...cfg, extension_code: cfg.extension_code },
        agentId: cfg.agent_id || body.agent_id || null,
        channel: body.channel || 'phone',
        toolName: body.tool || (getExtension(body.code).tools[0] || {}).name,
        toolInput: body.input || {},
        confirmed: body.confirmed === true,
      });
      if (!resolved.ok) {
        await supabase.from('extension_logs').insert({
          organization_id: organizationId,
          extension_code: body.code,
          agent_id: cfg.agent_id,
          channel: body.channel || 'phone',
          action: 'test.' + (body.tool || 'test'),
          result: 'failed',
          error_message: resolved.message,
          detail: { code: resolved.code },
        });
        return res.status(200).json({ ok: false, ...resolved, log_status: 'failed' });
      }
      const exec = await executeInternalTool({
        extCode: body.code,
        toolName: body.tool || (getExtension(body.code).tools[0] || {}).name,
        toolInput: body.input || {},
        ctx: { channel: body.channel || 'phone', organization_id: organizationId, agent_id: cfg.agent_id },
        supabase,
        log: async ({ result, action, detail }) => {
          await supabase.from('extension_logs').insert({
            organization_id: organizationId, extension_code: body.code, agent_id: cfg.agent_id,
            channel: body.channel || 'phone', action, result, detail,
          });
        },
      });
      const result = exec.ok ? 'success' : 'pending';
      await supabase.from('extension_logs').insert({
        organization_id: organizationId,
        extension_code: body.code,
        agent_id: cfg.agent_id,
        channel: body.channel || 'phone',
        action: 'test.' + (body.tool || 'test'),
        result,
        detail: { tool: body.tool, input: body.input, output: exec.message || exec.ref || null },
        error_message: exec.ok ? null : exec.message,
      });
      return res.status(200).json({ ok: exec.ok, ...exec, log_status: result });
    }
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});

function maskSecretInConfig(cfg) {
  if (!cfg) return {};
  const out = { ...cfg };
  if (out.__secrets) {
    const keys = Object.keys(out.__secrets);
    out.__secrets_masked = keys.map((k) => ({ field: k }));
    delete out.__secrets;
  }
  for (const k of Object.keys(out)) {
    if (k.endsWith('_masked')) out[k] = out[k];
  }
  return out;
}
