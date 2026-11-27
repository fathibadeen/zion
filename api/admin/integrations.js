import crypto from 'node:crypto';
import supabase from '../db-client.js';
import { withAdmin, adminAudit, AdminApiError } from '../../engine/admin-auth.js';

const WRITE_ROLES = ['super_admin', 'admin', 'technical_operator'];

function hashKey(raw) {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export default withAdmin(WRITE_ROLES, async (req, res, { staff }) => {
  const q = req.query || {};

  if (req.method === 'GET' && q.logs === '1') {
    let query = supabase.from('integration_logs').select('*', { count: 'exact' }).order('created_at', { ascending: false }).limit(100);
    if (q.status === 'failed') query = query.eq('ok', false);
    const { data, count } = await query;
    const keyIds = [...new Set((data || []).map((l) => l.api_key_id).filter(Boolean))];
    const { data: keys } = keyIds.length ? await supabase.from('api_keys').select('id, name, organization_id').in('id', keyIds) : { data: [] };
    const keyMap = {}; for (const k of keys || []) keyMap[k.id] = k;
    const orgIds = [...new Set((data || []).map((l) => l.organization_id).filter(Boolean))];
    const { data: orgs } = orgIds.length ? await supabase.from('organizations').select('id, name').in('id', orgIds) : { data: [] };
    const orgMap = {}; for (const o of orgs || []) orgMap[o.id] = o.name;
    return res.status(200).json({
      logs: (data || []).map((l) => ({ ...l, key_name: keyMap[l.api_key_id]?.name || '—', organization_name: orgMap[l.organization_id] || '—' })),
      total: count || 0,
    });
  }

  if (req.method === 'GET') {
    const page = Math.max(1, parseInt(q.page || '1', 10));
    let query = supabase.from('api_keys').select('*', { count: 'exact' }).order('created_at', { ascending: false }).range((page - 1) * 20, page * 20);
    if (q.organization_id) query = query.eq('organization_id', q.organization_id);
    const { data, count, error } = await query;
    if (error) throw new AdminApiError(500, error.message);
    const orgIds = [...new Set((data || []).map((k) => k.organization_id).filter(Boolean))];
    const { data: orgs } = orgIds.length ? await supabase.from('organizations').select('id, name').in('id', orgIds) : { data: [] };
    const orgMap = {}; for (const o of orgs || []) orgMap[o.id] = o.name;
    const { count: failedRequests } = await supabase.from('integration_logs').select('*', { count: 'exact', head: true }).eq('ok', false);
    const { count: totalRequests } = await supabase.from('integration_logs').select('*', { count: 'exact', head: true });
    return res.status(200).json({
      keys: (data || []).map((k) => ({ ...k, organization_name: orgMap[k.organization_id] || 'منصة', key_preview: `${k.prefix}••••••••` })),
      total: count || 0,
      page,
      failed_requests: failedRequests || 0,
      total_requests: totalRequests || 0,
      note: 'المفتاح الكامل يُعرض مرة واحدة عند الإنشاء فقط — بعد ذلك نسخة مقنعة',
    });
  }

  if (req.method === 'POST' && !req.body?.action) {
    const body = req.body || {};
    if (!body.name || String(body.name).trim().length < 2) throw new AdminApiError(400, 'اسم المفتاح مطلوب');
    const raw = `sk_sawti_${crypto.randomBytes(24).toString('hex')}`;
    const prefix = raw.slice(0, 16);
    const { data, error } = await supabase
      .from('api_keys')
      .insert({
        organization_id: body.organization_id || null,
        name: String(body.name).trim(),
        prefix,
        key_hash: hashKey(raw),
        scopes: body.scopes || ['calls:read'],
        rate_limit_per_min: Number(body.rate_limit_per_min) || 60,
        status: 'active',
      })
      .select()
      .single();
    if (error) throw new AdminApiError(500, 'تعذر إنشاء المفتاح: ' + error.message);
    await adminAudit(staff, 'api_key.created', 'api_key', data.id, { name: data.name, organization_id: data.organization_id });
    return res.status(201).json({ ...data, key_preview: `${prefix}••••••••`, secret: raw, note: 'انسخ المفتاح الآن — لن يظهر مرة أخرى (نخزن بصمة SHA-256 فقط)' });
  }

  const id = q.id || (req.body && req.body.id);
  const body = req.body || {};
  if (!id) throw new AdminApiError(400, 'معرّف المفتاح مطلوب');

  if (body.action === 'revoke') {
    await supabase.from('api_keys').update({ status: 'revoked' }).eq('id', id);
    await adminAudit(staff, 'api_key.revoked', 'api_key', id, null);
    return res.status(200).json({ ok: true });
  }
  if (body.action === 'restore') {
    await supabase.from('api_keys').update({ status: 'active' }).eq('id', id);
    await adminAudit(staff, 'api_key.restored', 'api_key', id, null);
    return res.status(200).json({ ok: true });
  }
  if (req.method === 'PUT') {
    const patch = {};
    if (body.rate_limit_per_min != null) patch.rate_limit_per_min = Number(body.rate_limit_per_min);
    if (body.scopes != null) patch.scopes = body.scopes;
    const { data, error } = await supabase.from('api_keys').update(patch).eq('id', id).select().single();
    if (error) throw new AdminApiError(500, 'تعذر التحديث');
    await adminAudit(staff, 'api_key.updated', 'api_key', id, patch);
    return res.status(200).json({ ...data, key_preview: `${data.prefix}••••••••` });
  }

  if (req.method === 'DELETE' && id) {
    await supabase.from('api_keys').delete().eq('id', id);
    await adminAudit(staff, 'api_key.deleted', 'api_key', id, null);
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
