/**
 * محرك محادثة WhatsApp — يستخدم نفس LLM ومعرفة الشركة (المصدر واحد للحقيقة).
 * يلتزم: نافذة خدمة 24 ساعة، سياسات الصياغة، قواعد التصعيد والتحويل البشري،
 * ومنع AI من الرد أثناء استلام موظف (ai_enabled=false للمحادثة/القناة).
 */
import supabase from '../../api/db-client.js';
import { getLLMProvider } from '../providers/llm.js';
import { getPlatformProvider } from '../providers/platform-providers.js';
import { loadKnowledge } from '../knowledge.js';
import { buildSystemPrompt } from '../conversation.js';
import { splitIntoSentences } from '../chunker.js';
import { recordUsage } from './usage.js';
import { runLiveWorkflowTurn } from '../workflow-runtime.js';
import { assertQuotaAllowed } from '../usage-limits.js';

const DEFAULT_SETTINGS = {
  welcome_message: 'هلا وغلا فيك! كيف أقدر خدمك اليوم؟',
  tone_of_voice: 'ودود مهني',
  dialect: 'saudi',
  business_hours: '',
  out_of_office_message: 'شكراً لرسالتك! دوامنا الحين منتهي وبرد عليك بأول يوم عمل.',
  escalation_rules: { keywords: ['موظف', 'شكوى', 'اشتكي', 'إنسان', 'بشري'], auto_after_failed_answers: 2 },
  human_handover: { enabled: true, assign_to: null, note: 'سيتم تحويلك لموظفنا الآن' },
};

export function mergeSettings(raw = {}) {
  const s = raw || {};
  return {
    ...DEFAULT_SETTINGS,
    ...s,
    escalation_rules: { ...DEFAULT_SETTINGS.escalation_rules, ...(s.escalation_rules || {}) },
    human_handover: { ...DEFAULT_SETTINGS.human_handover, ...(s.human_handover || {}) },
  };
}

/** نافذة خدمة WhatsApp: 24 ساعة من آخر رسالة واردة — بعدها تُستخدم القوالب فقط. */
export function withinServiceWindow(conversation) {
  if (!conversation || !conversation.last_interaction_at) return true;
  const hours = (Date.now() - new Date(conversation.last_interaction_at).getTime()) / 3600000;
  return hours < 24;
}

export function withinBusinessHours(settings, now = new Date()) {
  const hours = (settings.business_hours || '').trim();
  if (!hours) return { open: true, note: 'ساعات عمل غير محددة — الرد متاح' };
  const h = now.getHours();
  // تنسيقات مدعومة: "9-21" أو "9ص-9م" أو "من 9 حتى 21"
  const nums = hours.match(/\d+/g)?.map(Number) || [];
  if (nums.length < 2) return { open: true, note: 'ساعات عمل غير مفهومة — الرد متاح' };
  const [from, to] = [nums[0], nums[nums.length - 1]];
  const open = h >= from && h < to;
  return { open, note: open ? `داخل ساعات العمل (${from}-${to})` : `خارج ساعات العمل (${from}-${to})` };
}

async function historyContext(conversationId, limit = 12) {
  const { data } = await supabase
    .from('whatsapp_messages')
    .select('sender, body, timestamp')
    .eq('conversation_id', conversationId)
    .order('timestamp', { ascending: true })
    .limit(50);
  const rows = (data || []).slice(-limit);
  return rows.map((m) => ({ role: m.sender === 'customer' ? 'caller' : 'agent', content: m.body || '' }));
}

/**
 * معالجة رسالة واردة: (منع AI؟) → سياق → LLM → تقسيم جمل → إرسال → تسجيل.
 * يعيد {handled, mode, reply, error} — لا يفشل صامتاً أبداً.
 */
export async function processInboundMessage({ channel, conversation, message }) {
  const settings = mergeSettings(channel.settings);
  const log = async (status, extra = {}) => {
    await supabase.from('whatsapp_webhook_events').update({ status, ...extra }).eq('id', message.event_id);
  };

  try {
    // 1) منع AI أثناء استلام الموظف
    const aiBlocked = channel.ai_enabled === false || conversation.status === 'assigned_human' || conversation.status === 'waiting_human';
    if (aiBlocked) {
      await log('processed', { error: null });
      return { handled: true, mode: 'human_takeover', reply: null, note: 'AI متوقف — الموظف مسؤول عن المحادثة' };
    }

    // 1.5) فرض حصة الخطة على الواتساب: عند نفاد الدقائق لا نولّد رداً ولا نرسل
    try {
      await assertQuotaAllowed(conversation.organization_id);
    } catch (quotaErr) {
      if (quotaErr && quotaErr.statusCode === 402) {
        await log('processed', { error: `quota_exceeded: ${String(quotaErr.message || '').slice(0, 200)}` });
        return {
          handled: true,
          mode: 'quota_blocked',
          reply: null,
          code: quotaErr.code || 'plan_minutes_exhausted',
          error: quotaErr.message,
          quota: quotaErr.quota || null,
        };
      }
      throw quotaErr;
    }

    const context = await historyContext(conversation.id);
    const knowledge = await loadKnowledge(conversation.organization_id, channel.assigned_agent_id);
    const llmConf = await getPlatformProvider('llm');
    const llmProvider = getLLMProvider({ api_key: llmConf.apiKey, model: llmConf.model });

    // 1.7) سير العمل الحيّ: مسار نشط يطابق مشغّل whatsapp_message → رد حتمي بلا LLM
    let workflowHandled = null;
    try {
      workflowHandled = await runLiveWorkflowTurn({
        organizationId: conversation.organization_id,
        agentId: channel.assigned_agent_id || null,
        trigger: 'whatsapp_message',
        text: message.body || '',
        input: { customer_number: conversation.customer_number || null },
        context: { channel: 'whatsapp', conversation_id: conversation.id, customer_number: conversation.customer_number || null },
        conversationId: conversation.id,
      });
    } catch (wfErr) {
      console.error('[whatsapp:workflow] live turn failed:', wfErr && wfErr.message);
    }

    // 2) سياق + سياسات + معرفة الشركة في System Prompt واحد
    const systemPrompt = [
      buildSystemPrompt({ agent: {}, organization: {}, knowledge }),
      `أنت وكيل واتساب للشركة. نبرة: ${settings.tone_of_voice}. اللهجة: ${settings.dialect === 'saudi' ? 'سعودية' : settings.dialect}.`,
      'قواعد واتساب: ردود قصيرة (1-3 جمل)، بدون عروض غير مطلوبة، اطلب معلومات إضافية عند النقص، لا تخترع معلومات.',
    ].join('\n');

    const usedWorkflow = Boolean(workflowHandled && workflowHandled.handled && workflowHandled.reply);
    let intent = null;
    let shouldEscalate = false;
    let reply;
    if (usedWorkflow) {
      reply = workflowHandled.reply;
      shouldEscalate = Boolean(workflowHandled.transferred);
    } else {
      intent = await llmProvider.classify_intent(message.body || '');
      const escalateKeywords = (settings.escalation_rules.keywords || []).some((k) => (message.body || '').includes(k));
      shouldEscalate = escalateKeywords || intent === 'transfer' || intent === 'complaint';
      if (shouldEscalate && settings.human_handover?.enabled) {
        reply = settings.human_handover?.note || 'سيتم تحويلك لموظفنا الآن، ثواني ويكون معك.';
      } else {
        const outOfHours = !withinBusinessHours(settings).open;
        reply = outOfHours && settings.out_of_office_message && conversation.last_message_direction === 'in'
          ? settings.out_of_office_message
          : await llmProvider.generate_response({ systemPrompt, messages: [...context, { role: 'caller', content: message.body }], knowledge, agent: { name: channel.business_name || 'الشركة' } });
      }
    }

    // 3) تقسيم الجمل وفق سياسات WhatsApp (رسائل قصيرة)
    const parts = splitIntoSentences(reply, 400);
    const sent = [];
    for (const part of parts) {
      const result = await sendChannelMessage({ channel, conversation, text: part, sender: 'ai' });
      sent.push(result);
    }

    // 4) تحويل بشري عند الحاجة (من الوكيل أو من خطوة transfer في سير العمل)
    if ((shouldEscalate && settings.human_handover?.enabled) || workflowHandled?.transferred) {
      await supabase.from('whatsapp_conversations').update({ status: 'waiting_human', assigned_staff: settings.human_handover?.assign_to || null, updated_at: new Date().toISOString() }).eq('id', conversation.id);
    }

    if (!usedWorkflow) {
      await recordUsage({ organization_id: conversation.organization_id, conversation_id: conversation.id, usage_type: 'llm_tokens', quantity: Math.round(((systemPrompt.length + reply.length) / 3.5)) });
    }
    await recordUsage({ organization_id: conversation.organization_id, conversation_id: conversation.id, usage_type: 'whatsapp_messages', quantity: sent.length + 1 });

    await log('processed', { error: !usedWorkflow && llmProvider.lastError ? `LLM: ${llmProvider.lastError}` : null });
    return {
      handled: true,
      mode: usedWorkflow ? 'workflow' : 'ai',
      workflow_id: usedWorkflow ? workflowHandled.workflow_id : null,
      workflow_status: usedWorkflow ? workflowHandled.status : null,
      reply,
      sent_count: sent.length,
      llm_error: usedWorkflow ? null : (llmProvider.lastError || null),
    };
  } catch (err) {
    await log('failed', { error: String(err.message || err).slice(0, 300), retry_count: (message.retry_count || 0) + 1 });
    await supabase.from('whatsapp_conversations').update({ status: 'failed', updated_at: new Date().toISOString() }).eq('id', conversation.id).in('status', ['ai_active']);
    return { handled: false, mode: 'error', error: String(err.message || err) };
  }
}

/** إرسال رسالة صادرة عبر المزود المُعدّ (Cloud API) وتسجيلها — الإرسال الحقيقي فقط. */
export async function sendChannelMessage({ channel, conversation, text, sender = 'ai', sentBy = null }) {
  const { getWhatsAppProvider, decryptSecret } = await import('./provider.js');
  const provider = getWhatsAppProvider(channel.provider);
  const accessToken = decryptSecret(channel.access_token_encrypted) || null;

  if (!accessToken || !channel.phone_number_id) {
    throw new Error('القناة غير مهيأة للإرسال — أكمل بيانات Cloud API (Phone Number ID + Access Token) من إعدادات القناة');
  }
  if (!withinServiceWindow(conversation)) {
    throw new Error('خارج نافذة خدمة 24 ساعة — يلزم قالب معتمد لإعادة التواصل (استخدم إرسال قالب)');
  }

  const result = await provider.sendMessage({
    phoneNumberId: channel.phone_number_id,
    accessToken,
    to: conversation.customer_number,
    text,
  });

  await supabase.from('whatsapp_messages').insert({
    conversation_id: conversation.id,
    organization_id: conversation.organization_id,
    direction: 'out',
    sender,
    body: text,
    status: result.status,
    provider_message_id: result.provider_message_id,
    sent_by: sentBy,
    timestamp: new Date().toISOString(),
  });
  await supabase.from('whatsapp_conversations').update({ last_message: text, last_interaction_at: new Date().toISOString(), unread_count: 0, updated_at: new Date().toISOString() }).eq('id', conversation.id);
  return result;
}

export default { processInboundMessage, sendChannelMessage, mergeSettings, withinServiceWindow, withinBusinessHours };
