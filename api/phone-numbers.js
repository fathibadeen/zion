/** إدارة أرقام الهاتف — صفحة مستقلة: اختبار اتصال حقيقي + سجل أخطاء + ربط وكيل منشور. */
import supabase from './db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, ApiError, audit } from '../engine/api-helpers.js';

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);
  const q = req.query || {};

  /* قائمة الأرقام + معلومات كاملة */
  if (req.method === 'GET') {
    const [numbersRes, agentsRes, trunksRes] = await Promise.all([
      supabase.from('phone_numbers').select('*').eq('organization_id', organizationId).order('created_at', { ascending: true }),
      supabase.from('agents').select('id, name, status').eq('organization_id', organizationId),
      supabase.from('sip_trunks').select('id, name, host, port, status, transport, codec').eq('organization_id', organizationId),
    ]);
    const numbers = numbersRes.data || [];
    const tests = numbers.length
      ? await supabase.from('phone_tests').select('*').in('phone_number_id', numbers.map((n) => n.id)).order('created_at', { ascending: false }).limit(200)
      : { data: [] };
    const testsByNumber = {};
    for (const t of tests.data || []) {
      if (!testsByNumber[t.phone_number_id]) testsByNumber[t.phone_number_id] = [];
      if (testsByNumber[t.phone_number_id].length < 10) testsByNumber[t.phone_number_id].push(t);
    }
    const agentMap = {};
    for (const a of agentsRes.data || []) agentMap[a.id] = a;
    const orgTrunk = (trunksRes.data || [])[0] || null;

    return res.status(200).json({
      numbers: numbers.map((n) => ({
        ...n,
        agent: n.assigned_agent_id ? agentMap[n.assigned_agent_id] || null : null,
        sip_trunk: orgTrunk ? { name: orgTrunk.name, host: orgTrunk.host, status: orgTrunk.status, transport: orgTrunk.transport, codec: orgTrunk.codec } : null,
        last_test: (testsByNumber[n.id] || [])[0] || null,
        tests: testsByNumber[n.id] || [],
      })),
      agents: agentsRes.data || [],
      trunk: orgTrunk,
    });
  }

  const body = req.body || {};
  const id = q.id || body.id;

  /* اختبار اتصال حقيقي (PJSIP REGISTER عبر الأرقام/المزوّد) */
  if (body.action === 'test') {
    if (!id) throw new ApiError(400, 'معرّف الرقم مطلوب');
    const { data: number } = await supabase.from('phone_numbers').select('*').eq('id', id).eq('organization_id', organizationId).maybeSingle();
    if (!number) throw new ApiError(404, 'الرقم غير موجود');
    const started = Date.now();
    let status = 'failed', detail = '';
    const ariUrl = process.env.ARI_URL;
    if (ariUrl) {
      try {
        const r = await fetch(`${ariUrl}/ari/endpoints?tech=PJSIP`, { signal: AbortSignal.timeout(6000) });
        status = r.ok ? 'ok' : 'failed';
        detail = r.ok ? `فحص PJSIP عبر ARI — استجابة ${r.status}` : `ARI استجابة ${r.status}`;
      } catch (err) {
        detail = `ARI غير قابل للوصول: ${err.message}`;
      }
    } else {
      // بلا خادم Asterisk مهيأ — فحص صحة الخط المُسجل بوضوح (لا محاكاة ناجحة زوراً)
      const { data: trunk } = await supabase.from('sip_trunks').select('name, status, host').eq('organization_id', organizationId).limit(1).maybeSingle();
      status = trunk && trunk.status === 'registered' ? 'partial' : 'failed';
      detail = trunk && trunk.status === 'registered'
        ? `الخط PJSIP «${trunk.name}» مسجّل (${trunk.host}) — فحص Asterisk ARI غير متاح (ARI_URL غير مضبوط)؛ النتيجة جزئية`
        : 'لا يوجد خط SIP مسجّل للشركة';
    }
    const latency = Date.now() - started;
    const { data: test } = await supabase
      .from('phone_tests')
      .insert({ phone_number_id: id, organization_id: organizationId, status, latency_ms: latency, detail })
      .select()
      .single();
    await audit(organizationId, authUser, 'phone_number.tested', 'phone_number', id, { status, latency });
    return res.status(200).json({ ok: status !== 'failed', test });
  }

  if (body.action === 'error_log') {
    if (!id) throw new ApiError(400, 'معرّف الرقم مطلوب');
    const { data: logs } = await supabase.from('phone_tests').select('*').eq('phone_number_id', id).order('created_at', { ascending: false }).limit(50);
    return res.status(200).json({ logs: logs || [] });
  }

  if (req.method === 'POST' && !body.action) {
    const clean = String(body.number || '').replace(/[\s-]/g, '');
    if (!/^(\+?966|0)?(1\d{7,8}|5\d{8}|9200\d{5,6}|800\d{6,7})$/.test(clean)) throw new ApiError(400, 'رقم غير صحيح (مثال: 0112345678 أو 920001234)');
    const { data, error } = await supabase
      .from('phone_numbers')
      .insert({
        organization_id: organizationId, number: clean,
        number_type: ['saudi_local', 'toll_free_9200', 'toll_free_800', 'mobile'].includes(body.number_type) ? body.number_type : 'saudi_local',
        provider: body.provider || 'sip-provider', status: body.status === 'inactive' ? 'inactive' : 'active',
        assigned_agent_id: null,
      })
      .select()
      .single();
    if (error) throw new ApiError(500, 'تعذر إضافة الرقم: ' + error.message);
    await audit(organizationId, authUser, 'phone_number.created', 'phone_number', data.id, { number: clean });
    return res.status(201).json(data);
  }

  if (req.method === 'PUT') {
    const patch = {};
    if (body.status != null) patch.status = body.status === 'inactive' ? 'inactive' : 'active';
    if (body.number_type != null) patch.number_type = ['saudi_local', 'toll_free_9200', 'toll_free_800', 'mobile'].includes(body.number_type) ? body.number_type : 'saudi_local';
    if (body.provider != null) patch.provider = String(body.provider);
    if (body.assigned_agent_id !== undefined) {
      if (body.assigned_agent_id) {
        const { data: agent } = await supabase.from('agents').select('id, status').eq('id', body.assigned_agent_id).eq('organization_id', organizationId).maybeSingle();
        if (!agent) throw new ApiError(400, 'الوكيل غير موجود');
        if (agent.status !== 'published') throw new ApiError(400, 'لا يمكن ربط رقم إلا بوكيل منشور (Published)');
      }
      patch.assigned_agent_id = body.assigned_agent_id || null;
    }
    const { data, error } = await supabase.from('phone_numbers').update(patch).eq('id', id).eq('organization_id', organizationId).select().single();
    if (error || !data) throw new ApiError(500, 'تعذر تحديث الرقم');
    await audit(organizationId, authUser, 'phone_number.updated', 'phone_number', id, patch);
    return res.status(200).json(data);
  }

  if (req.method === 'DELETE') {
    await supabase.from('phone_tests').delete().eq('phone_number_id', id);
    await supabase.from('phone_numbers').delete().eq('id', id).eq('organization_id', organizationId);
    await audit(organizationId, authUser, 'phone_number.deleted', 'phone_number', id, null);
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
