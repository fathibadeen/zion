/**
 * Conversation Manager — إدارة سياق المحادثة وبناء التعليمات.
 * يعزل منطق المحادثة عن مزود LLM (انظر providers/llm.js).
 */
import { splitIntoSentences } from './chunker.js';
import { summarizeWorkflowsForPrompt } from './workflows.js';
import { buildRetrievedBlock } from './rag.js';

const DIALECT_LABELS = {
  saudi: 'اللهجة السعودية العامية (خليجي محترم ومهني)',
  saudi_formal: 'عربية فصحى مبسطة بلمسة سعودية',
  hijazi: 'اللهجة الحجازية',
  najdi: 'اللهجة النجدية',
  msa: 'العربية الفصحى',
};

const PERSONALITY_PRESETS = {
  professional: 'مهني، واثق، مختصر، يستخدم عبارات تعاطف قصيرة عند الحاجة.',
  friendly: 'ودود، قريب من العميل، يستخدم عبارات ترحيب دافئة دون مبالغة.',
  concise: 'عملي جداً، يذهب للهدف مباشرة، جمل قصيرة جداً.',
  playful: 'مرح وخفيف الظل مع الحفاظ على الاحترام المهني.',
};

export function buildSystemPrompt({ agent = {}, organization = {}, knowledge = {}, workflows = [], retrieved = null } = {}) {
  const profile = knowledge.profile || {};
  const faqs = knowledge.faqs || [];
  const dialect = DIALECT_LABELS[agent.dialect] || DIALECT_LABELS.saudi;
  const personality = agent.system_prompt || PERSONALITY_PRESETS[agent.personality] || PERSONALITY_PRESETS.professional;

  const lines = [
    `أنت "${agent.name || 'الوكيل'}" — وكيل هاتفي صوتي يمثل "${profile.company_name || organization.name || 'الشركة'}".`,
    `تتحدث مع المتصل هاتفياً بـ${dialect}.`,
    `شخصيتك: ${personality}`,
    'قواعد صارمة:',
    '1) جملك قصيرة (جملة أو جملتان كحد أقصى في كل رد) لأن المتصل يسمعك ولا يراك.',
    '2) لا تختلق أي معلومة غير موجودة في معرفة الشركة أدناه — إن لم تعرف، اعتذر بأسلوب سعودي مهني واعرض التحويل لموظف.',
    '3) لا تقاطع المتصل، وانتظر نهاية كلامه.',
    '4) إذا طلب المتصل موظفاً بشرياً أو شكا بشيء يتطلب تدخلاً، اعرض التحويل فوراً وبشكل مهني.',
    '5) عند الحجز أو الطلبات، اجمع اليوم والوقت ورقم الجوال فقط، وأكد له أن الفريق سيتواصل للتأكيد.',
    '6) ابدأ كل رد بعبارة قصيرة جداً (كلمتان إلى ثلاث) مثل «أبشر»، «ولا يهمك»، «تحت أمرك» ثم أكمل الجواب — المتصل يسمع أول كلمة قبل اكتمال الرد، وهذا يقلل الإحساس بالانتظار.',
    '7) لا تكتب رموزاً أو تعداداً أو تعليمات تنسيق — أنت تتكلم بصوت مسموع، والأرقام تُكتب كلمات عند الحاجة.',
  ];

  if (profile.working_hours) lines.push(`- ساعات العمل: ${profile.working_hours}`);
  if (profile.services) lines.push(`- الخدمات: ${profile.services}`);
  if (profile.pricing) lines.push(`- الأسعار: ${profile.pricing}`);
  if (profile.policies) lines.push(`- السياسات: ${profile.policies}`);
  if (profile.address) lines.push(`- العنوان: ${profile.address}`);
  if (profile.phone) lines.push(`- جوال الشركة: ${profile.phone}`);
  if (faqs.length) {
    lines.push('الأسئلة الشائعة المعتمدة:');
    for (const faq of faqs.slice(0, 30)) lines.push(`س: ${faq.question}\nج: ${faq.answer}`);
  }

  // محتوى المواقع المستوردة — بحد أقصى للحجم كي لا يتضخم الطلب للـLLM.
  const webPages = knowledge.web_pages || [];
  if (webPages.length) {
    const WEB_BUDGET = 3500;
    let used = 0;
    const webLines = [];
    for (const page of webPages) {
      if (used >= WEB_BUDGET) break;
      const text = (page.chunks || []).join('\n');
      if (!text) continue;
      const slice = text.slice(0, Math.min(1200, WEB_BUDGET - used));
      used += slice.length;
      webLines.push(`[${page.title || 'موقع الشركة'}] ${slice}`);
    }
    if (webLines.length) {
      lines.push('معلومات من موقع الشركة (مرجع معتمد — إن لم تجد الجواب فيه اعتذر وحوّل لموظف):');
      lines.push(...webLines);
    }
  }

  // مقتطفات RAG المسترجعة لكلام المتصل (أفضل المقاطع صلةً فقط — لا المحتوى كله)
  const snippets = Array.isArray(retrieved) ? retrieved : (Array.isArray(knowledge.retrieved) ? knowledge.retrieved : []);
  const retrievedBlock = buildRetrievedBlock(snippets);
  if (retrievedBlock) lines.push(retrievedBlock);

  // مسارات العمل الموجهة (P2): ملخص مضغوط من المسارات النشطة للوكيل/الشركة
  const workflowBlock = summarizeWorkflowsForPrompt(
    Array.isArray(workflows) && workflows.length ? workflows : (knowledge.workflows || [])
  );
  if (workflowBlock) lines.push(workflowBlock);

  return lines.join('\n');
}

export class ConversationManager {
  constructor({ llm, agent, organization, knowledge }) {
    this.llm = llm;
    this.agent = agent;
    this.organization = organization;
    this.knowledge = knowledge;
    this.systemPrompt = buildSystemPrompt({ agent, organization, knowledge });
    this.history = [];
  }

  setHistory(messages) { this.history = messages || []; }

  async respond(callerText) {
    const intent = await this.llm.classify_intent(callerText);
    const entities = await this.llm.extract_entities(callerText);
    const reply = await this.llm.generate_response({
      systemPrompt: this.systemPrompt,
      messages: this.history,
      agent: this.agent,
      knowledge: this.knowledge,
      intent,
      entities,
    });
    const chunks = splitIntoSentences(reply, 200);
    return { reply, chunks, intent, entities };
  }

  async *streamRespond(callerText) {
    const { reply, intent, entities } = await this.respond(callerText);
    for await (const part of this.llm.stream_response({
      systemPrompt: this.systemPrompt, messages: this.history, agent: this.agent, knowledge: this.knowledge,
    })) {
      yield part;
    }
    return { reply, intent, entities };
  }
}

export default { ConversationManager, buildSystemPrompt, PERSONALITY_PRESETS, DIALECT_LABELS };
