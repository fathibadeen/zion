import supabase from '../db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, ApiError, audit } from '../../engine/api-helpers.js';
import { getWhatsAppProvider, decryptSecret } from '../../engine/whatsapp/provider.js';
import { mergeSettings } from '../../engine/whatsapp/engine.js';

const WRITE_ROLES_NOTE = 'يتطلب صلاحية مالك/مسؤول في الشركة';

function maskToken(payload) {
  const plain = decryptSecret(payload);
  if (!plain) return null;
  return `EAAG…${plain.slice(-4)}`;
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);
  const q = req.query || {};

  /* ------------------------------ القنوات ------------------------------ */
  if (req.method === 'GET' && !q.id) {
    const { data, error } = await supabase
      .from('whatsapp_channels')
      .select('*')
      .eq('organization_id', organizationId)
      .order('created_at', { ascending: true });
    if (error) throw new ApiError(500, error.message);
    const { data: agents } = await supabase.from('agents').select('id, name, status').eq('organization_id', organizationId);
    const agentMap = {};
    for (const a of agents || []) agentMap[a.id] = a;
    const { data: counts } = await supabase.from('whatsapp_conversations').select('channel_id, status, unread_count');
    return res.status(200).json({
      channels: (data || []).map((c) => ({
        ...c,
        access_token_encrypted: undefined,
        app_secret_encrypted: undefined,
        access_token_masked: maskToken(c.access_token_encrypted),
        has_app_secret: Boolean(c.app_secret_encrypted),
        assigned_agent: c.assigned_agent_id ? agentMap[c.assigned_agent_id] || null : null,
        conversations_count: (counts || []).filter((x) => x.channel_id === c.id).length,
        unread_total: (counts || []).filter((x) => x.channel_id === c.id).reduce((s, x) => s + (x.unread_count || 0), 0),
        effective_settings: mergeSettings(c.settings),
      })),
      agents: agents || [],
    });
  }

  if (req.method === 'GET' && q.id) {
    const { data: channel } = await supabase.from('whatsapp_channels').select('*').eq('id', q.id).eq('organization_id', organizationId).maybeSingle();
    if (!channel) throw new ApiError(404, 'القناة غير موجودة');
    return res.status(200).json({
      ...channel,
      access_token_encrypted: undefined,
      app_secret_encrypted: undefined,
      access_token_masked: maskToken(channel.access_token_encrypted),
      has_app_secret: Boolean(channel.app_secret_encrypted),
      effective_settings: mergeSettings(channel.settings),
    });
  }

  const body = req.body || {};

  /* ------------------------------ إضافة قناة ------------------------------ */
  if (req.method === 'POST' && !body.action) {
    if (!body.name || String(body.name).trim().length < 2) throw new ApiError(400, 'اسم القناة مطلوب');
    if (!/^\+?\d{8,15}$/.test(String(body.whatsapp_number || '').replace(/[\s-]/g, ''))) throw new ApiError(400, 'رقم واتساب غير صحيح (مع رمز الدولة، مثال: 9665XXXXXXXX)');
    // حد القنوات بحسب الباقة (خطط) — بلا حدود متخيلة
    const { data: sub } = await supabase.from('subscriptions').select('plan_id').eq('organization_id', organizationId).maybeSingle();
    const { data: plan } = sub && sub.plan_id ? await supabase.from('plans').select('max_integrations').eq('id', sub.plan_id).maybeSingle() : { data: null };
    const { count } = await supabase.from('whatsapp_channels').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId);
    const limit = plan?.max_integrations != null ? Math.max(1, plan.max_integrations) : 2;
    if ((count || 0) >= limit) throw new ApiError(403, `حد الباقة ${limit} قناة واتساب — راجع ترقية الاشتراك`);

    const { encryptSecret } = await import('../../engine/whatsapp/provider.js');
    const { data: row, error } = await supabase
      .from('whatsapp_channels')
      .insert({
        organization_id: organizationId,
        name: String(body.name).trim(),
        whatsapp_number: String(body.whatsapp_number).replace(/[\s-]/g, ''),
        business_name: body.business_name ? String(body.business_name).trim() : null,
        provider: ['meta_cloud', 'bsp'].includes(body.provider) ? body.provider : 'meta_cloud',
        waba_id: body.waba_id ? String(body.waba_id) : null,
        phone_number_id: body.phone_number_id ? String(body.phone_number_id) : null,
        access_token_encrypted: body.access_token ? encryptSecret(String(body.access_token)) : null,
        app_secret_encrypted: body.app_secret ? encryptSecret(String(body.app_secret)) : null,
        verify_token: body.verify_token || `sawti_${Math.random().toString(36).slice(2, 12)}`,
        connection_status: body.access_token && body.phone_number_id ? 'pending' : 'disconnected',
        assigned_agent_id: body.assigned_agent_id || null,
        ai_enabled: body.ai_enabled !== false,
        settings: body.settings ? mergeSettings(body.settings) : mergeSettings({}),
      })
      .select()
      .single();
    if (error) throw new ApiError(500, 'تعذر إنشاء القناة: ' + error.message);
    await audit(organizationId, authUser, 'whatsapp_channel.created', 'whatsapp_channel', row.id, { name: row.name, provider: row.provider });
    return res.status(201).json({
      ...row,
      access_token_encrypted: undefined,
      app_secret_encrypted: undefined,
      access_token_masked: maskToken(row.access_token_encrypted),
      note: row.phone_number_id ? 'أكمل التحقق من الاتصال وزبط الويبهوك' : 'أضف Phone Number ID و Access Token للتحقق من الاتصال',
    });
  }

  /* ------------------------------ الإجراءات ------------------------------ */
  const id = q.id || body.id;
  if (!id) throw new ApiError(400, 'معرّف القناة مطلوب');
  const { data: channel } = await supabase.from('whatsapp_channels').select('*').eq('id', id).eq('organization_id', organizationId).maybeSingle();
  if (!channel) throw new ApiError(404, 'القناة غير موجودة في هذه الشركة');

  // التحقق من الاتصال — نداء حقيقي إلى Graph API (لا محاكاة)
  if (body.action === 'verify_connection') {
    const accessToken = decryptSecret(channel.access_token_encrypted);
    if (!accessToken || !channel.phone_number_id) {
      const patch = { connection_status: 'error', last_error: 'بيانات Cloud API ناقصة — أضف Phone Number ID و Access Token' };
      await supabase.from('whatsapp_channels').update(patch).eq('id', id);
      throw new ApiError(400, patch.last_error);
    }
    try {
      const provider = getWhatsAppProvider(channel.provider);
      const result = await provider.verifyConnection({ phoneNumberId: channel.phone_number_id, accessToken });
      await supabase.from('whatsapp_channels').update({ connection_status: 'connected', last_error: null, last_sync_at: new Date().toISOString(), business_name: result.verified_name || channel.business_name }).eq('id', id);
      await audit(organizationId, authUser, 'whatsapp_channel.verified', 'whatsapp_channel', id, { connected: true });
      return res.status(200).json({ ok: true, connected: true, verified_name: result.verified_name, display_phone_number: result.display_phone_number, quality_rating: result.quality_rating });
    } catch (err) {
      const message = String(err.message || err);
      await supabase.from('whatsapp_channels').update({ connection_status: 'error', last_error: message.slice(0, 300) }).eq('id', id);
      return res.status(502).json({ ok: false, connected: false, error: message.slice(0, 300) });
    }
  }

  if (body.action === 'rotate_token') {
    const { encryptSecret } = await import('../../engine/whatsapp/provider.js');
    if (!body.access_token || String(body.access_token).length < 20) throw new ApiError(400, 'Access Token غير صالح');
    await supabase.from('whatsapp_channels').update({ access_token_encrypted: encryptSecret(String(body.access_token)), connection_status: 'pending', last_error: null }).eq('id', id);
    await audit(organizationId, authUser, 'whatsapp_channel.token_rotated', 'whatsapp_channel', id, null);
    return res.status(200).json({ ok: true, access_token_masked: maskToken(encryptSecret(String(body.access_token))) });
  }

  if (body.action === 'set_agent') {
    if (body.assigned_agent_id) {
      const { data: agent } = await supabase.from('agents').select('id, status').eq('id', body.assigned_agent_id).eq('organization_id', organizationId).maybeSingle();
      if (!agent) throw new ApiError(400, 'الوكيل غير موجود');
      if (agent.status !== 'published') throw new ApiError(400, 'اربط القناة بوكيل منشور (Published) — الوكلاء المسودات لا يستقبلون رسائل');
    }
    await supabase.from('whatsapp_channels').update({ assigned_agent_id: body.assigned_agent_id || null }).eq('id', id);
    await audit(organizationId, authUser, 'whatsapp_channel.agent_assigned', 'whatsapp_channel', id, { agent_id: body.assigned_agent_id });
    return res.status(200).json({ ok: true });
  }

  if (body.action === 'toggle_ai') {
    const next = body.ai_enabled !== undefined ? Boolean(body.ai_enabled) : !channel.ai_enabled;
    await supabase.from('whatsapp_channels').update({ ai_enabled: next }).eq('id', id);
    await audit(organizationId, authUser, next ? 'whatsapp_channel.ai_enabled' : 'whatsapp_channel.ai_disabled', 'whatsapp_channel', id, null);
    return res.status(200).json({ ok: true, ai_enabled: next });
  }

  if (body.action === 'update_settings') {
    const merged = mergeSettings({ ...(channel.settings || {}), ...(body.settings || {}) });
    await supabase.from('whatsapp_channels').update({ settings: merged, updated_at: new Date().toISOString() }).eq('id', id);
    await audit(organizationId, authUser, 'whatsapp_channel.settings_updated', 'whatsapp_channel', id, { keys: Object.keys(body.settings || {}) });
    return res.status(200).json({ ok: true, settings: merged });
  }

  if (req.method === 'PUT') {
    const patch = {};
    for (const key of ['name', 'business_name', 'waba_id', 'phone_number_id', 'whatsapp_number']) if (body[key] != null) patch[key] = String(body[key]).trim();
    if (body.provider && ['meta_cloud', 'bsp'].includes(body.provider)) patch.provider = body.provider;
    if (body.verify_token) patch.verify_token = String(body.verify_token);
    const { data, error } = await supabase.from('whatsapp_channels').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).eq('organization_id', organizationId).select().single();
    if (error) throw new ApiError(500, error.message);
    await audit(organizationId, authUser, 'whatsapp_channel.updated', 'whatsapp_channel', id, patch);
    return res.status(200).json({ ...data, access_token_encrypted: undefined, app_secret_encrypted: undefined, access_token_masked: maskToken(data.access_token_encrypted) });
  }

  if (req.method === 'DELETE') {
    await supabase.from('whatsapp_channels').delete().eq('id', id).eq('organization_id', organizationId);
    await audit(organizationId, authUser, 'whatsapp_channel.deleted', 'whatsapp_channel', id, null);
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
