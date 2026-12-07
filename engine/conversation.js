/**
 * Conversation Manager — إدارة سياق المحادثة وبناء التعليمات.
 * يعزل منطق المحادثة عن مزود LLM (انظر providers/llm.js).
 */
import { splitIntoSentences } from './chunker.js';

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

export function buildSystemPrompt({ agent = {}, organization = {}, knowledge = {} } = {}) {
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
