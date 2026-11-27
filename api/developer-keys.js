/**
 * Developer API Keys — إنشاء/إبطال/تسمية/صلاحيات مبنية على api_keys (tenant-scoped).
 * السر يظهر مرة واحدة (SHA-256 مخزن) — الإبطال فوري.
 */
import crypto from 'node:crypto';
import supabase from './db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';

async function devAccess(authUser, organizationId, membership) {
  const { data } = await supabase.from('developer_access').select('*').eq('organization_id', organizationId).eq('auth_user_id', authUser.id).maybeSingle();
  if (data) return data;
  if (membership.role === 'owner') return { can_manage_keys: true };
  return null;
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  const membership = await requireMembership(authUser, organizationId);
  const access = await devAccess(authUser, organizationId, membership);
  if (!access) throw new ApiError(403, 'لا تملك صلاحية بوابة المطورين');
  const canManage = Boolean(access.can_manage_keys) || membership.role === 'owner';

  if (req.method === 'GET') {
    const { data, error } = await supabase.from('api_keys').select('*').eq('organization_id', organizationId).order('created_at', { ascending: false });
    if (error) throw new ApiError(500, error.message);
    return res.status(200).json({
      keys: (data || []).map((k) => ({
        id: k.id, name: k.name, status: k.status, scopes: k.scopes || [],
        rate_limit_per_min: k.rate_limit_per_min, request_count: k.request_count || 0,
        last_used_at: k.last_used_at, created_at: k.created_at,
        key_preview: k.prefix + '••••••••',
        environment: 'production',
      })),
      can_manage: canManage,
      sandbox_supported: false,
      scope_options: [
        { key: 'agents:read', label: 'قراءة الوكلاء' },
        { key: 'calls:read', label: 'قراءة المكالمات' },
        { key: 'conversations:read', label: 'قراءة المحادثات' },
        { key: 'usage:read', label: 'قراءة الاستهلاك' },
        { key: 'extensions:write', label: 'عمليات الإضافات (كتابة)' },
      ],
      note: 'بيئة Sandbox منفصلة غير متوفرة في البنية الحالية — المفاتيح إنتاجية.',
    });
  }

  if (req.method === 'POST') {
    if (!canManage) throw new ApiError(403, 'إدارة المفاتيح تتطلب صلاحية');
    const body = req.body || {};
    if (body.action === 'create') {
      const name = String(body.name || '').trim();
      if (name.length < 2) throw new ApiError(400, 'اسم المفتاح مطلوب');
      const raw = 'sk_sawti_' + crypto.randomBytes(20).toString('hex');
      const prefix = raw.slice(0, 16);
      const { data, error } = await supabase.from('api_keys').insert({
        organization_id: organizationId, name, prefix, key_hash: crypto.createHash('sha256').update(raw).digest('hex'),
        scopes: Array.isArray(body.scopes) ? body.scopes : [], rate_limit_per_min: parseInt(body.rate_limit_per_min, 10) || 60, status: 'active',
      }).select().single();
      if (error) throw new ApiError(500, error.message);
      await audit(organizationId, authUser, 'api_key.created', 'api_key', data.id, { name, scopes: body.scopes });
      return res.status(201).json({ key: { ...data, key_hash: undefined, key_preview: prefix + '••••••••' }, secret: raw, note: 'المفتاح يظهر مرة واحدة فقط — لن يُعاد' });
    }
    if (body.action === 'revoke') {
      const { data: existing } = await supabase.from('api_keys').select('id, name, status').eq('id', body.id).eq('organization_id', organizationId).maybeSingle();
      if (!existing) throw new ApiError(404, 'المفتاح غير موجود');
      await supabase.from('api_keys').update({ status: 'revoked' }).eq('id', body.id);
      await audit(organizationId, authUser, 'api_key.revoked', 'api_key', body.id, { name: existing.name });
      return res.status(200).json({ ok: true, note: 'الإبطال فوري — المفتاح لن يعمل بعدها' });
    }
    if (body.action === 'rename') {
      const name = String(body.name || '').trim();
      if (name.length < 2) throw new ApiError(400, 'الاسم مطلوب');
      await supabase.from('api_keys').update({ name }).eq('id', body.id).eq('organization_id', organizationId);
      return res.status(200).json({ ok: true });
    }
  }
  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
