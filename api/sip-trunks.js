import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';
import supabase from './db-client.js';

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);

  if (req.method === 'GET') {
    await requireMembership(authUser, organizationId);
    const { data, error } = await supabase
      .from('sip_trunks')
      .select('*')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: true });
    if (error) throw new ApiError(500, error.message);
    return res.status(200).json(data || []);
  }

  const membership = await requireMembership(authUser, organizationId);
  if (membership.role === 'member') throw new ApiError(403, 'إدارة خطوط SIP تتطلب صلاحية أعلى');

  if (req.method === 'POST') {
    const { name, host, port, username, transport, codec, status, max_concurrent } = req.body || {};
    if (!name || String(name).trim().length < 2) throw new ApiError(400, 'اسم الخط مطلوب');
    if (!host || !/^[a-zA-Z0-9.\-_]+$/.test(String(host))) throw new ApiError(400, 'عنوان الخط (host) غير صحيح');
    const { data, error } = await supabase
      .from('sip_trunks')
      .insert({
        organization_id: organizationId,
        name: String(name).trim(),
        host: String(host).trim(),
        port: Math.min(65535, Math.max(1, parseInt(port || '5060', 10) || 5060)),
        username: username ? String(username).trim() : null,
        transport: ['udp', 'tcp', 'tls'].includes(transport) ? transport : 'tls',
        codec: ['opus', 'g722', 'alaw', 'ulaw'].includes(codec) ? codec : 'opus',
        status: ['registered', 'down', 'disabled'].includes(status) ? status : 'registered',
        max_concurrent: Math.min(500, Math.max(1, parseInt(max_concurrent || '10', 10) || 10)),
      })
      .select()
      .single();
    if (error) throw new ApiError(500, 'تعذر إضافة الخط: ' + error.message);
    await audit(organizationId, authUser, 'sip_trunk.created', 'sip_trunk', data.id, { name, host });
    return res.status(201).json(data);
  }

  const id = req.query.id || (req.body && req.body.id);
  if (!id) throw new ApiError(400, 'معرّف الخط مطلوب');

  if (req.method === 'PUT') {
    const body = req.body || {};
    const patch = {};
    for (const key of ['name', 'host', 'username']) if (body[key] != null) patch[key] = String(body[key]).trim();
    if (body.port != null) patch.port = Math.min(65535, Math.max(1, parseInt(body.port, 10) || 5060));
    if (body.transport != null) patch.transport = ['udp', 'tcp', 'tls'].includes(body.transport) ? body.transport : 'tls';
    if (body.codec != null) patch.codec = ['opus', 'g722', 'alaw', 'ulaw'].includes(body.codec) ? body.codec : 'opus';
    if (body.status != null) patch.status = ['registered', 'down', 'disabled'].includes(body.status) ? body.status : 'registered';
    if (body.max_concurrent != null) patch.max_concurrent = Math.min(500, Math.max(1, parseInt(body.max_concurrent, 10) || 10));
    const { data, error } = await supabase
      .from('sip_trunks')
      .update(patch)
      .eq('id', id)
      .eq('organization_id', organizationId)
      .select()
      .single();
    if (error || !data) throw new ApiError(500, 'تعذر تحديث الخط');
    await audit(organizationId, authUser, 'sip_trunk.updated', 'sip_trunk', id, patch);
    return res.status(200).json(data);
  }

  if (req.method === 'DELETE') {
    const { error } = await supabase.from('sip_trunks').delete().eq('id', id).eq('organization_id', organizationId);
    if (error) throw new ApiError(500, 'تعذر حذف الخط');
    await audit(organizationId, authUser, 'sip_trunk.deleted', 'sip_trunk', id, null);
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
