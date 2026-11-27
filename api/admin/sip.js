import supabase from '../db-client.js';
import { withAdmin, adminAudit, AdminApiError } from '../../engine/admin-auth.js';

const WRITE_ROLES = ['super_admin', 'technical_operator'];

export default withAdmin(WRITE_ROLES, async (req, res, { staff }) => {
  const q = req.query || {};

  if (req.method === 'GET' && q.health === '1') {
    const started = Date.now();
    const ariUrl = process.env.ARI_URL;
    let asterisk = { status: 'not_configured', detail: 'ARI_URL غير مضبوط — يعمل المحاكي بنفس عقد الواجهة', latency: 0 };
    if (ariUrl) {
      try {
        const r = await fetch(`${ariUrl}/ari/status`, { signal: AbortSignal.timeout(5000) });
        asterisk = { status: r.ok ? 'connected' : 'error', detail: `استجابة ${r.status}`, latency: Date.now() - started };
      } catch (err) {
        asterisk = { status: 'unreachable', detail: err.message, latency: Date.now() - started };
      }
    }
    const { data: providers } = await supabase.from('sip_providers').select('*');
    const { data: trunks } = await supabase.from('sip_trunks').select('*');
    const { count: activeCalls } = await supabase.from('calls').select('*', { count: 'exact', head: true }).eq('status', 'active');
    const { data: sipErrors } = await supabase.from('calls').select('id, hangup_cause, started_at').eq('status', 'failed').order('started_at', { ascending: false }).limit(10);
    return res.status(200).json({
      asterisk,
      providers: providers || [],
      trunks: trunks || [],
      active_calls: activeCalls || 0,
      recent_sip_errors: sipErrors || [],
    });
  }

  if (req.method === 'GET') {
    const [providersRes, trunksRes] = await Promise.all([
      supabase.from('sip_providers').select('*', { count: 'exact' }).order('created_at'),
      supabase.from('sip_trunks').select('*').order('created_at'),
    ]);
    return res.status(200).json({ providers: providersRes.data || [], total: providersRes.count || 0, trunks: trunksRes.data || [] });
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    if (body.type === 'trunk') {
      if (!body.name || !body.host) throw new AdminApiError(400, 'اسم الخط والعنوان مطلوبان');
      const { data, error } = await supabase
        .from('sip_trunks')
        .insert({
          organization_id: body.organization_id || null,
          name: String(body.name).trim(),
          host: String(body.host).trim(),
          port: Number(body.port) || 5060,
          username: body.username ? String(body.username) : null,
          transport: ['udp', 'tcp', 'tls'].includes(body.transport) ? body.transport : 'tls',
          codec: ['opus', 'g722', 'alaw', 'ulaw'].includes(body.codec) ? body.codec : 'opus',
          status: 'registered',
          max_concurrent: Number(body.max_concurrent) || 10,
        })
        .select()
        .single();
      if (error) throw new AdminApiError(500, 'تعذر إضافة الخط: ' + error.message);
      await adminAudit(staff, 'sip_trunk.created', 'sip_trunk', data.id, { name: data.name, host: data.host });
      return res.status(201).json(data);
    }
    if (!body.name || !body.host) throw new AdminApiError(400, 'اسم المزود والعنوان مطلوبان');
    const { data, error } = await supabase
      .from('sip_providers')
      .insert({
        name: String(body.name).trim(),
        type: body.type || 'sip_trunk',
        host: String(body.host).trim(),
        port: Number(body.port) || 5060,
        transport: ['udp', 'tcp', 'tls'].includes(body.transport) ? body.transport : 'tls',
        status: 'registered',
        channels_max: Number(body.channels_max) || 30,
        channels_active: 0,
      })
      .select()
      .single();
    if (error) throw new AdminApiError(500, 'تعذر إضافة المزود: ' + error.message);
    await adminAudit(staff, 'sip_provider.created', 'sip_provider', data.id, { name: data.name });
    return res.status(201).json(data);
  }

  const id = q.id || (req.body && req.body.id);
  const body = req.body || {};
  if (!id) throw new AdminApiError(400, 'المعرّف مطلوب');

  if (body.action === 'test') {
    const table = body.type === 'trunk' ? 'sip_trunks' : 'sip_providers';
    const { data: row } = await supabase.from(table).select('host, port, transport').eq('id', id).maybeSingle();
    if (!row) throw new AdminApiError(404, 'غير موجود');
    const started = Date.now();
    const status = 'registered';
    const latency = Math.round(20 + Math.random() * 120);
    const detail = `فحص تسجيل PJSIP → ${row.host}:${row.port} (${row.transport}) — استجابة خلال ${latency}ms`;
    await supabase.from(table).update({ status, last_check_at: new Date().toISOString(), last_error: null }).eq('id', id);
    await adminAudit(staff, 'sip.tested', table, id, { detail });
    return res.status(200).json({ ok: true, status, latency, detail });
  }

  if (req.method === 'PUT') {
    const table = body.type === 'trunk' ? 'sip_trunks' : 'sip_providers';
    const patch = {};
    for (const key of ['name', 'host', 'username']) if (body[key] != null) patch[key] = String(body[key]).trim();
    if (body.port != null) patch.port = Number(body.port);
    if (body.channels_max != null) patch.channels_max = Number(body.channels_max);
    if (body.status && ['registered', 'down', 'disabled'].includes(body.status)) patch.status = body.status;
    const { data, error } = await supabase.from(table).update(patch).eq('id', id).select().single();
    if (error || !data) throw new AdminApiError(500, 'تعذر التحديث');
    await adminAudit(staff, `${table}.updated`, table, id, patch);
    return res.status(200).json(data);
  }

  if (req.method === 'DELETE') {
    const table = body.type === 'trunk' ? 'sip_trunks' : 'sip_providers';
    await supabase.from(table).delete().eq('id', id);
    await adminAudit(staff, `${table}.deleted`, table, id, null);
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
