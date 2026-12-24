/**
 * Connections API — إدارة اتصالات التكامل (إنشاء/قراءة/تحديث/حذف) + اختبار الاتصال.
 * الأمان: عزل مستأجر صارم (requireMembership)، بيانات الاعتماد مشفّرة ولا تُرجع أبداً.
 */
import supabase from '../db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../../engine/api-helpers.js';
import { encryptSecret, decryptSecret } from '../../engine/admin-auth.js';
import { PROVIDERS } from '../../engine/integrations/providers.js';
import { assertSafeUrl, maskSecret } from '../../engine/integrations/ssrf.js';
import { logIntegration } from '../../engine/integrations/sync-engine.js';

const ALLOWED = ['google_sheets', 'google_drive', 'google_calendar', 'excel_online', 'microsoft_calendar', 'hubspot', 'custom_api'];

/** ما يعاد للعميل — بلا أسرار أبداً (قناع فقط). */
function sanitize(c) {
  if (!c) return null;
  const creds = c.credentials || {};
  return {
    id: c.id, provider: c.provider, name: c.name, status: c.status,
    permissions: (c.config || {})._meta?.permissions || [], config: { ...c.config, _meta: undefined },
    last_sync_at: (c.config || {})._meta?.last_sync_at, next_sync_at: (c.config || {})._meta?.next_sync_at,
    last_sync_status: (c.config || {})._meta?.last_sync_status, last_error: (c.config || {})._meta?.last_error,
    sync_interval_minutes: (c.config || {})._meta?.interval_minutes || 15,
    entity_type: (c.config || {})._meta?.entity_type || null,
    created_by: c.created_by, created_at: c.created_at,
    credentials_preview: {
      connected: Boolean(creds.access_token || creds.auth?.api_key || creds.auth?.bearer_token || creds.refresh_token),
      access_token: creds.access_token ? maskSecret(creds.access_token) : null,
      auth_type: creds.auth?.type || (creds.access_token ? 'oauth' : null),
      expires_hint: creds.expires_at ? 'مخزنة داخل الخادم (مشفّرة)' : null,
    },
  };
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);

  /* ------------------------------ قائمة الاتصالات ------------------------------ */
  if (req.method === 'GET') {
    const { data, error } = await supabase
      .from('integration_connections')
      .select('*')
      .eq('organization_id', organizationId)
      .order('id', { ascending: false });
    if (error) throw new ApiError(500, 'تعذر تحميل الاتصالات: ' + error.message);
    return res.status(200).json({ connections: (data || []).map(sanitize) });
  }

  /* ------------------------------ إنشاء/تحديث ------------------------------ */
  if (req.method === 'POST') {
    const body = req.body || {};
    const provider = String(body.provider || '');
    if (!ALLOWED.includes(provider)) throw new ApiError(400, 'مزوّد غير مدعوم');
    const permissions = (body.permissions || []).filter((p) => ['read', 'write'].includes(p));
    if (!permissions.length) throw new ApiError(400, 'حدّد صلاحية واحدة على الأقل (قراءة/كتابة)');

    const config = body.config || {};
    if (provider === 'hubspot' && !body.credentials?.access_token) {
      throw new ApiError(400, 'HubSpot يتطلب رمز Private App (Access Token) — أضفه في بيانات الاعتماد');
    }
    if (provider === 'custom_api') {
      if (!config.base_url) throw new ApiError(400, 'Base URL مطلوب');
      const guard = await assertSafeUrl(config.base_url);
      if (!guard.ok) throw new ApiError(400, `رابط غير آمن: ${guard.reason}`);
      const endpoints = config.endpoints || {};
      if (!endpoints.read || !endpoints.read.path) throw new ApiError(400, 'مسار القراءة (read endpoint) مطلوب');
    }

    // بيانات الاعتماد تُشفّر فوراً — لا تُخزن نصاً ولا تُرجع
    const credentials = {};
    if (body.credentials?.access_token) credentials.access_token = String(body.credentials.access_token);
    if (body.credentials?.refresh_token) credentials.refresh_token = String(body.credentials.refresh_token);
    if (body.credentials?.auth) credentials.auth = body.credentials.auth;
    const credentials_encrypted = Object.keys(credentials).length ? encryptSecret(JSON.stringify(credentials)) : null;

    const configWithMeta = { ...config, _meta: {
      permissions, entity_type: body.entity_type || null,
      interval_minutes: Number(body.sync_interval_minutes) || 15,
    } };
    const { data: created, error } = await supabase
      .from('integration_connections')
      .insert({
        organization_id: organizationId,
        provider, name: String(body.name || PROVIDERS[provider]?.label || 'اتصال').slice(0, 80),
        status: body.status === 'enabled' && credentials_encrypted ? 'enabled' : 'needs_setup',
        config: configWithMeta,
        credentials_encrypted,
        created_by: authUser.email || authUser.id,
      })
      .select()
      .single();
    if (error) throw new ApiError(500, 'تعذر إنشاء الاتصال: ' + error.message);
    await logIntegration(supabase, { organizationId, connectionId: created.id, level: 'info', event: 'connection.created', detail: { provider, permissions } });
    return res.status(201).json({ connection: sanitize(created) });
  }

  /* ------------------------------ تعديل ------------------------------ */
  if (req.method === 'PUT') {
    const body = req.body || {};
    const id = body.id;
    if (!id) throw new ApiError(400, 'معرّف الاتصال مطلوب');
    const { data: existing } = await supabase
      .from('integration_connections').select('id, config').eq('id', id).eq('organization_id', organizationId).maybeSingle();
    if (!existing) throw new ApiError(404, 'الاتصال غير موجود في شركتك');
    const existing_config = existing.config || {};
    const patch = {};
    if (body.name != null) patch.name = String(body.name).slice(0, 80);
    if (body.status != null && ['enabled', 'disabled', 'needs_setup', 'needs_attention'].includes(body.status)) patch.status = body.status;
    const mergedConfig = { ...existing_config, ...(body.config || {}) };
    const mergedMeta = { ...(existing_config._meta || {}) };
    if (body.permissions) mergedMeta.permissions = body.permissions.filter((p) => ['read', 'write'].includes(p));
    if (body.sync_interval_minutes != null) mergedMeta.interval_minutes = Math.max(5, Number(body.sync_interval_minutes) || 15);
    if (body.entity_type != null) mergedMeta.entity_type = body.entity_type;
    patch.config = { ...mergedConfig, _meta: mergedMeta };
    if (body.credentials) {
      const credentials = { ...(body.keep_existing ? decryptCredentials(existing) : {}), ...body.credentials };
      patch.credentials_encrypted = Object.keys(credentials).length ? encryptSecret(JSON.stringify(credentials)) : null;
    }
    const { data: updated, error } = await supabase
      .from('integration_connections').update(patch).eq('id', id).select().single();
    if (error) throw new ApiError(500, 'تعذر تحديث الاتصال');
    await logIntegration(supabase, { organizationId, connectionId: id, level: 'info', event: 'connection.updated', detail: { keys: Object.keys(patch) } });
    return res.status(200).json({ connection: sanitize(updated) });
  }

  /* ------------------------------ حذف ------------------------------ */
  if (req.method === 'DELETE') {
    const id = req.query.id;
    if (!id) throw new ApiError(400, 'معرّف الاتصال مطلوب');
    const { data: existing } = await supabase
      .from('integration_connections').select('id').eq('id', id).eq('organization_id', organizationId).maybeSingle();
    if (!existing) throw new ApiError(404, 'الاتصال غير موجود في شركتك');
    await supabase.from('integration_mappings').delete().eq('connection_id', id);
    const { error } = await supabase.from('integration_connections').delete().eq('id', id);
    if (error) throw new ApiError(500, 'تعذر حذف الاتصال');
    await logIntegration(supabase, { organizationId, connectionId: id, level: 'info', event: 'connection.deleted', detail: {} });
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'Method not allowed' });
});

function decryptCredentials(row) {
  try { return row.credentials_encrypted ? JSON.parse(decryptSecret(row.credentials_encrypted) || '{}') : {}; } catch { return {}; }
}
