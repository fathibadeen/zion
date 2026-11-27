import supabase from '../db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../../engine/api-helpers.js';
import { getRates } from '../../engine/whatsapp/usage.js';

export default withApi(async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ error: 'الطريقة غير مدعومة' });
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);

  const days = Math.min(90, Math.max(1, parseInt(req.query.days || '30', 10)));
  const since = new Date(); since.setDate(since.getDate() - days);

  const [conversations, messages, channels, usage] = await Promise.all([
    supabase.from('whatsapp_conversations').select('id, status, channel_id, created_at, last_interaction_at, assigned_agent_id').eq('organization_id', organizationId).gte('created_at', since.toISOString()).limit(2000),
    supabase.from('whatsapp_messages').select('conversation_id, direction, sender, status, timestamp').eq('organization_id', organizationId).gte('timestamp', since.toISOString()).limit(5000),
    supabase.from('whatsapp_channels').select('id, name, whatsapp_number, connection_status, webhook_status').eq('organization_id', organizationId),
    supabase.from('usage_records').select('usage_type, quantity, estimated_cost').eq('organization_id', organizationId).eq('provider', 'whatsapp').gte('created_at', since.toISOString()).limit(2000),
  ]);

  const convs = conversations.data || [];
  const msgs = messages.data || [];
  const incoming = msgs.filter((m) => m.direction === 'in').length;
  const outgoing = msgs.filter((m) => m.direction === 'out').length;

  // متوسط زمن الرد: الفرق بين أول رسالة واردة ورد AI/الموظف في نفس المحادثة
  const byConv = {};
  for (const m of msgs) {
    if (!byConv[m.conversation_id]) byConv[m.conversation_id] = [];
    byConv[m.conversation_id].push(m);
  }
  let responseTotalMs = 0, responseCount = 0;
  const templateUsage = { sent: outgoing, text: outgoing, templates: 0 };
  for (const list of Object.values(byConv)) {
    const sorted = list.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    for (let i = 0; i < sorted.length - 1; i++) {
      if (sorted[i].direction === 'in' && sorted[i + 1].direction === 'out') {
        responseTotalMs += new Date(sorted[i + 1].timestamp) - new Date(sorted[i].timestamp);
        responseCount += 1;
        break;
      }
    }
  }

  const rates = await getRates();
  const waUsage = (usage.data || []).filter((u) => u.usage_type === 'whatsapp_messages');
  const providerCost = (usage.data || []).reduce((s, u) => s + (u.estimated_cost || 0), 0);
  const customerFee = waUsage.reduce((s, u) => s + u.quantity * ((rates.whatsapp_messages?.customer_fee_per_unit) || 0), 0);

  return res.status(200).json({
    days,
    channels: (channels.data || []).length,
    total_conversations: convs.length,
    incoming_messages: incoming,
    outgoing_messages: outgoing,
    ai_resolved: convs.filter((c) => c.status === 'resolved' || c.status === 'closed').length,
    human_transfers: convs.filter((c) => ['waiting_human', 'assigned_human'].includes(c.status)).length,
    failed: convs.filter((c) => c.status === 'failed').length,
    avg_response_seconds: responseCount ? Number((responseTotalMs / responseCount / 1000).toFixed(1)) : null,
    template_usage: templateUsage,
    provider_cost: Number(providerCost.toFixed(4)),
    customer_fee: Number(customerFee.toFixed(2)),
    definitions: {
      total_conversations: 'عدد المحادثات الجديدة في الفترة',
      avg_response_seconds: 'متوسط الفرق بين أول رسالة واردة وأول رد صادر في المحادثة',
      ai_resolved: 'محادثات انتهت بنتيجة (resolved/closed)',
      human_transfers: 'محادثات انتقلت لموظف (waiting/assigned)',
      provider_cost: 'من سجلات الاستخدام الفعلية بأسعار الجدول المُدار',
    },
  });
});
