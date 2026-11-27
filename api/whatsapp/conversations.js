import supabase from '../db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, ApiError, audit } from '../../engine/api-helpers.js';
import { sendChannelMessage, mergeSettings } from '../../engine/whatsapp/engine.js';

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);
  const q = req.query || {};
  const body = req.body || {};

  /* --------------------------- قائمة المحادثات --------------------------- */
  if (req.method === 'GET' && !q.id) {
    let query = supabase
      .from('whatsapp_conversations')
      .select('*', { count: 'exact' })
      .eq('organization_id', organizationId)
      .order('last_interaction_at', { ascending: false })
      .range((parseInt(q.page || '1', 10) - 1) * 20, parseInt(q.page || '1', 10) * 20);
    if (q.status) query = query.eq('status', q.status);
    if (q.channel_id) query = query.eq('channel_id', q.channel_id);
    if (q.search) query = query.or(`customer_name.ilike.%${q.search}%,customer_number.ilike.%${q.search}%`);
    const { data, count, error } = await query;
    if (error) throw new ApiError(500, error.message);

    const channelIds = [...new Set((data || []).map((c) => c.channel_id))];
    const agentIds = [...new Set((data || []).map((c) => c.assigned_agent_id).filter(Boolean))];
    const [channels, agents, { data: msgCounts }] = await Promise.all([
      channelIds.length ? supabase.from('whatsapp_channels').select('id, name, whatsapp_number, ai_enabled, settings').in('id', channelIds) : { data: [] },
      agentIds.length ? supabase.from('agents').select('id, name').in('id', agentIds) : { data: [] },
      supabase.from('whatsapp_messages').select('conversation_id, id').eq('organization_id', organizationId).limit(5000),
    ]);
    const channelMap = {};
    for (const c of channels.data || []) channelMap[c.id] = c;
    const agentMap = {};
    for (const a of agents.data || []) agentMap[a.id] = a.name;
    const msgMap = {};
    for (const m of msgCounts || []) msgMap[m.conversation_id] = (msgMap[m.conversation_id] || 0) + 1;

    return res.status(200).json({
      conversations: (data || []).map((c) => ({
        ...c,
        channel_name: channelMap[c.channel_id]?.name || '—',
        channel_ai_enabled: channelMap[c.channel_id]?.ai_enabled !== false,
        agent_name: c.assigned_agent_id ? agentMap[c.assigned_agent_id] || '—' : null,
        messages_count: msgMap[c.id] || 0,
      })),
      total: count || 0,
      page: parseInt(q.page || '1', 10),
    });
  }

  /* --------------------------- تفاصيل المحادثة --------------------------- */
  if (req.method === 'GET' && q.id) {
    const { data: conversation } = await supabase.from('whatsapp_conversations').select('*').eq('id', q.id).eq('organization_id', organizationId).maybeSingle();
    if (!conversation) throw new ApiError(404, 'المحادثة غير موجودة');
    const [messages, channel, agent] = await Promise.all([
      supabase.from('whatsapp_messages').select('*').eq('conversation_id', conversation.id).order('timestamp', { ascending: true }).limit(300),
      supabase.from('whatsapp_channels').select('id, name, whatsapp_number, ai_enabled, settings, business_name').eq('id', conversation.channel_id).maybeSingle(),
      conversation.assigned_agent_id ? supabase.from('agents').select('id, name').eq('id', conversation.assigned_agent_id).maybeSingle() : { data: null },
    ]);
    return res.status(200).json({
      conversation,
      messages: messages.data || [],
      channel: channel.data ? { ...channel.data, effective_settings: mergeSettings(channel.data.settings) } : null,
      agent: agent.data || null,
    });
  }

  const id = q.id || body.id;
  if (!id) throw new ApiError(400, 'معرّف المحادثة مطلوب');
  const { data: conversation } = await supabase.from('whatsapp_conversations').select('*').eq('id', id).eq('organization_id', organizationId).maybeSingle();
  if (!conversation) throw new ApiError(404, 'المحادثة غير موجودة');

  /* --------------------------- إجراءات المحادثة --------------------------- */
  if (body.action === 'send_message') {
    if (!body.text || String(body.text).trim().length < 1) throw new ApiError(400, 'اكتب الرسالة');
    const { data: channel } = await supabase.from('whatsapp_channels').select('*').eq('id', conversation.channel_id).maybeSingle();
    try {
      const result = await sendChannelMessage({ channel, conversation, text: String(body.text).trim(), sender: 'human', sentBy: authUser.email });
      // رسالة موظف → يستلم الموظف المحادثة ويتوقف AI حتى إعادة تفعيله
      await supabase.from('whatsapp_conversations').update({ status: 'assigned_human', assigned_staff: authUser.email, unread_count: 0, updated_at: new Date().toISOString() }).eq('id', id);
      await audit(organizationId, authUser, 'whatsapp.message_sent_by_human', 'whatsapp_conversation', id, { provider_message_id: result.provider_message_id });
      return res.status(200).json({ ok: true, provider_message_id: result.provider_message_id });
    } catch (err) {
      return res.status(502).json({ ok: false, error: String(err.message || err).slice(0, 250) });
    }
  }

  if (body.action === 'set_status') {
    const valid = ['ai_active', 'waiting_human', 'assigned_human', 'resolved', 'closed', 'failed'];
    if (!valid.includes(body.status)) throw new ApiError(400, 'حالة غير صحيحة');
    await supabase.from('whatsapp_conversations').update({ status: body.status, updated_at: new Date().toISOString() }).eq('id', id);
    await audit(organizationId, authUser, 'whatsapp.conversation_status', 'whatsapp_conversation', id, { status: body.status });
    return res.status(200).json({ ok: true });
  }

  if (body.action === 'assign_staff') {
    await supabase.from('whatsapp_conversations').update({ assigned_staff: body.staff || authUser.email, status: 'assigned_human', updated_at: new Date().toISOString() }).eq('id', id);
    await audit(organizationId, authUser, 'whatsapp.conversation_assigned', 'whatsapp_conversation', id, { staff: body.staff || authUser.email });
    return res.status(200).json({ ok: true });
  }

  if (body.action === 'pause_ai') {
    await supabase.from('whatsapp_conversations').update({ status: 'assigned_human', updated_at: new Date().toISOString() }).eq('id', id);
    const { data: ch } = await supabase.from('whatsapp_channels').select('id, ai_enabled').eq('id', conversation.channel_id).maybeSingle();
    if (ch) await supabase.from('whatsapp_channels').update({ ai_enabled: false }).eq('id', ch.id);
    await audit(organizationId, authUser, 'whatsapp.ai_paused', 'whatsapp_conversation', id, null);
    return res.status(200).json({ ok: true, note: 'AI متوقف — الموظف مسؤول حتى إعادة التفعيل' });
  }

  if (body.action === 'resume_ai') {
    await supabase.from('whatsapp_conversations').update({ status: 'ai_active', assigned_staff: null, updated_at: new Date().toISOString() }).eq('id', id);
    const { data: ch } = await supabase.from('whatsapp_channels').select('id').eq('id', conversation.channel_id).maybeSingle();
    if (ch) await supabase.from('whatsapp_channels').update({ ai_enabled: true }).eq('id', ch.id);
    await audit(organizationId, authUser, 'whatsapp.ai_resumed', 'whatsapp_conversation', id, null);
    return res.status(200).json({ ok: true, note: 'AI مُفعّل — سيرد على الرسائل القادمة' });
  }

  if (body.action === 'add_note') {
    const notes = `${conversation.notes || ''}\n[${new Date().toISOString()}] ${authUser.email}: ${String(body.note || '').trim()}`.trim();
    await supabase.from('whatsapp_conversations').update({ notes, updated_at: new Date().toISOString() }).eq('id', id);
    return res.status(200).json({ ok: true, notes });
  }

  if (body.action === 'mark_read') {
    await supabase.from('whatsapp_conversations').update({ unread_count: 0, updated_at: new Date().toISOString() }).eq('id', id);
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
