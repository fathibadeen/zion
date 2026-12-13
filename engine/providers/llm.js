/**
 * LLM Provider Interface — منفصل تماماً عن منطق المحادثة.
 * العمليات المطلوبة: generate_response / stream_response / classify_intent / extract_entities.
 * المزود الافتراضي: Groq (GroqLLMAdapter). عند غياب المفتاح يعمل
 * SawtiLocalLLM: محرك ردود بالعربية السعودية قائم على قواعد + استرجاع من
 * معرفة الشركة (FAQ) — لا يختلق معلومات غير موجودة في المعرفة.
 */

/**
 * الافتراضي نموذج متاح فعليًا على Groq لحسابات المفاتيح الجديدة.
 * llama-3.3-70b-versatile لم يعد متاحًا لكل الحسابات، فوضعه افتراضيًا كان
 * يستهلك أول نداء على محاولة فاشلة (404) قبل حل النموذج المتاح.
 */
export const GROQ_LLM_MODEL = 'openai/gpt-oss-120b';
const GROQ_BASE = 'https://api.groq.com/openai/v1';

/**
 * اختيار النموذج بلا معرّف صلب: إعداد المزود ← GROQ_MODEL ← الافتراضي.
 * يسمح بتشغيل openai/gpt-oss-120b أو أي نموذج متاح للمفتاح دون تعديل الكود.
 */
export function resolveGroqModel(settings = {}) {
  return settings.model || process.env.GROQ_MODEL || GROQ_LLM_MODEL;
}

export class LLMProvider {
  get name() { return 'llm-base'; }
  get model() { return null; }
  async generate_response(input) {
    // دعم الإلغاء (AbortSignal) — مطلوب للمقاطعة الذرية: عند barge-in
    // يُجهض طلب التوليد الجاري فوراً بدل انتظار اكتماله.
    const signal = input && input.signal ? input.signal : null;
    if (signal && signal.aborted) {
      const err = new Error('تم إلغاء توليد الرد (barge-in)'); err.name = 'AbortError'; throw err;
    } throw new Error('generate_response غير منفذ'); }
  async *stream_response(input) { const r = await this.generate_response(input); yield r; }
  async classify_intent(text) { throw new Error('classify_intent غير منفذ'); }
  async extract_entities(text) { throw new Error('extract_entities غير منفذ'); }
  async health() { return { provider: this.name, model: this.model, status: 'unknown' }; }
}

import { streamGroqChat, toChatMessages } from './stream-llm.js';

/** Groq Adapter — أي منطق خاص بـ Groq يبقى هنا فقط. */
export class GroqLLMAdapter extends LLMProvider {
  constructor({ apiKey, model = GROQ_LLM_MODEL, fallback } = {}) {
    super();
    this.apiKey = apiKey;
    this.model_ = model;
    this.fallback = fallback;
    this.lastError = null;
    this.lastCallAt = null;
  }
  get name() { return 'groq'; }
  get model() { return this.model_; }

  async _chat(messages, { temperature = 0.4, maxTokens = 220, json = false, signal } = {}) {
    try {
      return await this._chatOnce(this.model_, messages, { temperature, maxTokens, json, signal });
    } catch (err) {
      // النموذج غير متاح لهذا المفتاح → اكتشاف النماذج المتاحة فعلياً وإعادة المحاولة بها مرة واحدة
      if (String(err.message).includes('Groq LLM 404') && /does not exist|model_not_found|not_found/i.test(String(err.message))) {
        const alt = await this._resolveAvailableModel();
        if (alt && alt !== this.model_) {
          this.model_ = alt;
          this.modelResolvedFrom = 'available_models';
          return await this._chatOnce(alt, messages, { temperature, maxTokens, json });
        }
      }
      throw err;
    }
  }

  async _chatOnce(model, messages, { temperature, maxTokens, json, signal }) {
    if (signal && signal.aborted) { const e = new Error('تم إلغاء توليد الرد (barge-in)'); e.name = 'AbortError'; throw e; }
    const res = await fetch(`${GROQ_BASE}/chat/completions`, {
      method: 'POST',
      signal,
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages,
        temperature,
        max_tokens: maxTokens,
        ...(json ? { response_format: { type: 'json_object' } } : {}),
      }),
    });
    if (!res.ok) {
      const detail = (await res.text()).replace(/\s+/g, ' ').slice(0, 180);
      throw new Error(`Groq LLM ${res.status}: ${detail || 'لا توجد تفاصيل'}`);
    }
    const data = await res.json();
    return data.choices[0].message.content || '';
  }

  /** يستعلم /models بالمفتاح المهيّأ ويختار أول نموذج محادثة متاح فعلاً. */
  async _resolveAvailableModel() {
    try {
      const res = await fetch(`${GROQ_BASE}/models`, { headers: { Authorization: `Bearer ${this.apiKey}` }, signal: AbortSignal.timeout(Number(process.env.SAWTI_LLM_HEALTH_TIMEOUT_MS || 8000)) });
      if (!res.ok) return null;
      const data = await res.json();
      const ids = (data.data || []).map((m) => m.id).filter(Boolean);
      const preferred = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b', 'allam-2-7b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'];
      for (const p of preferred) if (ids.includes(p)) return p;
      const chatLike = ids.find((id) => /llama|gpt|gemma|qwen|mistral/i.test(id) && !/whisper|tts|guard|embed/i.test(id));
      return chatLike || null;
    } catch {
      return null;
    }
  }

  /**
   * بث الرموز الحقيقي عبر SSE — الكلام يبدأ بعد أول جملة لا بعد الرد كامل.
   * عند فشل البث (شبكة/مزود) نرجع للتوليد الدفعي مرة واحدة حتى لا تموت المكالمة.
   */
  async *stream_tokens(input) {
    const signal = input && input.signal ? input.signal : null;
    if (signal && signal.aborted) { const err = new Error('تم إلغاء توليد الرد (barge-in)'); err.name = 'AbortError'; throw err; }
    this.lastError = null;
    this.lastCallAt = new Date().toISOString();
    const messages = toChatMessages(input.systemPrompt, input.messages);
    try {
      let sawText = false;
      for await (const part of streamGroqChat({
        apiKey: this.apiKey,
        model: this.model_,
        messages,
        temperature: input.agent && input.agent.temperature != null ? Number(input.agent.temperature) : 0.4,
        maxTokens: 420,
        signal,
        tools: input.tools,
        onToolCall: input.onToolCall,
      })) {
        if (part.text) { sawText = true; yield part.text; }
      }
      if (!sawText) {
        const reply = await this.generate_response(input);
        if (reply) yield reply;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      this.lastError = String(err.message || err);
      const reply = this.fallback ? await this.fallback.generate_response(input) : await this.generate_response(input);
      if (reply) yield reply;
    }
  }

  async generate_response(input) {
    // دعم الإلغاء (AbortSignal) — مطلوب للمقاطعة الذرية: عند barge-in
    // يُجهض طلب التوليد الجاري فوراً بدل انتظار اكتماله.
    const signal = input && input.signal ? input.signal : null;
    if (signal && signal.aborted) {
      const err = new Error('تم إلغاء توليد الرد (barge-in)'); err.name = 'AbortError'; throw err;
    }
    this.lastError = null;
    this.lastCallAt = new Date().toISOString();
    try {
      const messages = [{ role: 'system', content: input.systemPrompt },
        ...input.messages.map((m) => ({ role: m.role === 'caller' ? 'user' : 'assistant', content: m.content }))];
      // 420 توكن: بعض النماذج تستهلك ميزانية الرموز في التفكير وتُرجع نصاً فارغاً
      // عند 220 — فيسمع المتصل صمتاً بدل رد.
      const reply = await this._chat(messages, { temperature: input.agent && input.agent.temperature != null ? Number(input.agent.temperature) : 0.4, maxTokens: 420, signal });
      return reply.trim();
    } catch (err) {
      // تسجيل الخطأ بوضوح بدل الكتم — الواجهة تعرضه بدل الإيحاء بأن الاتصال حقيقي
      this.lastError = String(err.message || err);
      if (this.fallback) return this.fallback.generate_response(input);
      throw err;
    }
  }

  async classify_intent(text) {
    try {
      const out = await this._chat([
        { role: 'system', content: 'صنّف نية المتصل في مكالمة هاتفية سعودية. أعد JSON فقط: {"intent":"greeting|hours|booking|reschedule|cancel|pricing|insurance|services|location|doctor|policy|complaint|transfer|confirm|farewell|unknown"}' },
        { role: 'user', content: text },
      ], { temperature: 0, maxTokens: 30, json: true });
      const parsed = JSON.parse(out.match(/\{[\s\S]*\}/)[0]);
      return parsed.intent || 'unknown';
    } catch {
      return this.fallback ? this.fallback.classify_intent(text) : 'unknown';
    }
  }

  async extract_entities(text) {
    try {
      const out = await this._chat([
        { role: 'system', content: 'استخرج الكيانات من كلام المتصل. أعد JSON فقط: {"datetime":null,"phone":null,"person":null,"service":null}. اترك القيمة null إن لم توجد.' },
        { role: 'user', content: text },
      ], { temperature: 0, maxTokens: 120, json: true });
      return JSON.parse(out.match(/\{[\s\S]*\}/)[0]);
    } catch {
      return this.fallback ? this.fallback.extract_entities(text) : {};
    }
  }

  async health() { return { provider: this.name, model: this.model_, status: 'ready' }; }
}

/* ------------------------------------------------------------------ */
/* SawtiLocalLLM — محرك الردود القاعدي (وضع المحاكاة بدون مفتاح Groq)   */
/* ------------------------------------------------------------------ */

function normalizeAr(text) {
  return String(text || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim();
}

const INTENT_RULES = [
  { intent: 'transfer', words: ['موظف', 'انسان', 'بشري', 'عبرني', 'حولني', 'حولني ل', 'مسؤول', 'مشرف', 'شخص يتكلم', 'واحد يكلمني', 'تحويل'] },
  { intent: 'complaint', words: ['شكوي', 'اشتكي', 'تعبت', 'سيء', 'زعلان', 'مشكل', 'تاخير', 'استهتار'] },
  { intent: 'cancel', words: ['الغاء', 'الغي', 'كنسل', 'الغاء الحجز', 'ابغى الغي'] },
  { intent: 'reschedule', words: ['تغيير الموعد', 'ابدل الموعد', 'اجل الموعد', 'اعد جدول', 'تاجيل', 'تغيير موعد'] },
  { intent: 'booking', words: ['حجز', 'احجز', 'موعد', 'مواعيد', 'احجزلي', 'ابي موعد', 'ابغي موعد', 'افحص'] },
  { intent: 'hours', words: ['ساعات', 'الدوام', 'دوام', 'تفتحون', 'تقفلون', 'وقت العمل', 'متي تفتح', 'متي تقفل', 'شغالين'] },
  { intent: 'pricing', words: ['سعر', 'اسعار', 'بكم', 'كم', 'رسوم', 'تسعير', 'كلفه', 'فلوس', 'باقه', 'تكل', 'ماهي'] },
  { intent: 'insurance', words: ['تامين', 'بوبا', 'bupa', 'تعاونيه', 'ملاد', 'اكو', 'غطا', 'استرداد', 'فاتوره تامين'] },
  { intent: 'location', words: ['وين', 'موقع', 'عنوان', 'موقعكم', 'فرع', 'فروع', 'لوكيشن', 'خريطه', 'اقرب'] },
  { intent: 'doctor', words: ['دكتور', 'طبيب', 'دكتوره', 'اخصائي', 'استشاري'] },
  { intent: 'services', words: ['خدمات', 'خدمه', 'علاج', 'تخصص', 'تقدمون', 'وش عندكم', 'ايش عندكم', 'عيادات', 'تنظيف', 'تبييض'] },
  { intent: 'policy', words: ['سياسه', 'شروط', 'تعليمات', 'قواعد', 'ضمان', 'استرجاع'] },
  { intent: 'greeting', words: ['السلام عليكم', 'هلا', 'هلو', 'مرحبا', 'مرحبتين', 'صباح الخير', 'مساء الخير', 'اهلا'] },
  { intent: 'farewell', words: ['مع السلامه', 'شكرا', 'مشكور', 'الله يعطيك العافيه', 'خلاص', 'بس كذا', 'تم كذا', 'طيب كذا'] },
];

const CONFIRM_WORDS = ['نعم', 'ايه', 'ايوه', 'اكيد', 'تم', 'صح', 'اوكي', 'اوه', 'ابيه', 'اي ابغى', 'اي ابي'];

const TIME_WORDS = {
  'الصبح': 'الصباح', 'الصباح': 'الصباح', 'الظهر': 'الظهر', 'العصر': 'العصر',
  'المغرب': 'المغرب', 'المسا': 'المساء', 'المساء': 'المساء', 'الليل': 'الليل',
  'بكرا': 'غداً', 'بكره': 'غداً', 'بكرة': 'غداً', 'غدا': 'غداً',
  'اليوم': 'اليوم', 'الاثنين': 'يوم الاثنين', 'الثلاثاء': 'يوم الثلاثاء', 'الاربعاء': 'يوم الأربعاء',
  'الخميس': 'يوم الخميس', 'الجمعة': 'يوم الجمعة', 'الجمعه': 'يوم الجمعة', 'السبت': 'يوم السبت', 'الاحد': 'يوم الأحد',
};

export class SawtiLocalLLM extends LLMProvider {
  constructor() { super(); }
  get name() { return 'groq-simulated'; }
  get model() { return GROQ_LLM_MODEL; }

  async classify_intent(text) {
    const n = normalizeAr(text);
    if (!n) return 'unknown';
    for (const rule of INTENT_RULES) {
      for (const w of rule.words) {
        if (n.includes(normalizeAr(w))) return rule.intent;
      }
    }
    if (CONFIRM_WORDS.some((c) => n === normalizeAr(c) || n.startsWith(normalizeAr(c)))) return 'confirm';
    return 'unknown';
  }

  async extract_entities(text) {
    const n = normalizeAr(text);
    const entities = {};
    for (const [word, label] of Object.entries(TIME_WORDS)) {
      if (n.includes(normalizeAr(word))) { entities.datetime = label; break; }
    }
    const clock = text.match(/(\d{1,2})[:؛](\d{2})/);
    if (clock) entities.datetime = `${entities.datetime || ''} الساعة ${clock[1]}:${clock[2]}`.trim();
    const phone = text.match(/(\+?966|0)?\s?5\d{2}\s?\d{3}\s?\d{3}/);
    if (phone) entities.phone = phone[0].replace(/\s/g, '');
    const nameMatch = text.match(/(?:اسمي|انا|أنا)\s+([\u0621-\u064A]{2,15})/);
    if (nameMatch) entities.person = nameMatch[1];
    const digits = text.match(/\d+/);
    if (digits && Number(digits[0]) > 0 && Number(digits[0]) <= 10 && !entities.datetime) entities.count = Number(digits[0]);
    return entities;
  }

  _bestFaq(text, faqs = []) {
    if (!faqs || !faqs.length) return null;
    const tokens = normalizeAr(text).split(/[^\u0621-\u064Aa-zA-Z0-9]+/).filter((t) => t.length > 2);
    let best = null;
    let bestScore = 0;
    for (const faq of faqs) {
      const hay = normalizeAr(`${faq.question} ${faq.answer || ''} ${faq.keywords || ''}`);
      let score = 0;
      for (const t of tokens) if (hay.includes(t)) score += 1;
      const norm = score / Math.max(3, tokens.length);
      if (norm > bestScore) { bestScore = norm; best = faq; }
    }
    return bestScore >= 0.3 ? best : null;
  }

  async *stream_tokens(input) {
    const reply = await this.generate_response(input);
    const pieces = String(reply || '').split(/(?<=[.!؟?،,])\s*/);
    for (const piece of pieces) if (piece) yield piece;
  }

  async generate_response({ messages = [], agent = {}, knowledge = {}, intent, entities, signal } = {}) {
    if (signal && signal.aborted) {
      const err = new Error('تم إلغاء توليد الرد (barge-in)'); err.name = 'AbortError'; throw err;
    }
    const profile = knowledge.profile || {};
    const faqs = knowledge.faqs || [];
    const agentName = agent.name || 'الوكيل';
    const company = profile.company_name || (knowledge.organization && knowledge.organization.name) || 'الشركة';

    const callerMsgs = messages.filter((m) => m.role === 'caller');
    const lastCaller = callerMsgs[callerMsgs.length - 1]?.content || '';
    const agentMsgs = messages.filter((m) => m.role === 'agent');
    const lastAgent = agentMsgs[agentMsgs.length - 1]?.content || '';

    const theIntent = intent || await this.classify_intent(lastCaller);
    const ents = entities || await this.extract_entities(lastCaller);
    const faq = this._bestFaq(lastCaller, faqs);

    const working = profile.working_hours || null;
    const services = profile.services || null;
    const pricing = profile.pricing || null;
    const policies = profile.policies || null;
    const address = profile.address || null;

    switch (theIntent) {
      case 'greeting':
        return `هلا وغلا فيك مع ${company}، أنا ${agentName}. كيف أقدر خدمك اليوم؟`;

      case 'hours':
        if (working) return `دوامنا ${working}. تحب أحجز لك موعد ضمن الأوقات هذي؟`;
        return `أوقات الدوام ما توفر عندي حالياً، تحب أحولك لموظف يفيدك؟`;

      case 'booking': {
        if (ents && ents.datetime) {
          return `تمام، سجلت طلبك ${ents.datetime}، وبيتواصل معك فريقنا لتأكيد الموعد. تحب أضيف شي ثاني؟`;
        }
        const sug = working ? ` عندنا مواعيد متاحة ضمن دوامنا (${working}).` : '';
        return `ولك! أعطني اليوم والوقت المناسب لك وأسجل طلبك.${sug}`;
      }

      case 'reschedule':
        return `أقدر أعدل لك الموعد. أعطني الموعد الجديد اللي يناسبك وأسجله، أو تحب أحولك لموظف يتم التعديل فوراً؟`;

      case 'cancel':
        return `أقدر أسجل طلب إلغاء الحجز. تأكّد لي الاسم أو رقم الجوال المسجّل فيه الموعد وأرسله للموظف المختص.`;

      case 'pricing':
        if (faq && faq.answer) return faq.answer;
        if (pricing) return `أسعارنا ${pricing}. تحب تفاصيل أكثر عن باقة معينة؟`;
        return `الأسعار تختلف حسب الخدمة، تحب أحوّلك لموظف يعطيك التسعيرة الدقيقة؟`;

      case 'insurance':
        if (faq && faq.answer) return faq.answer;
        return `نتعامل مع أكثر من جهة تأمين. أعطني اسم شركة التأمين عندك وأتحقق لك من التغطية، أو أحوّلك لموظف التأمين.`;

      case 'services':
        if (faq && faq.answer) return faq.answer;
        if (services) return `نقدم ${services}. أي خدمة تبغى تفاصيلها؟`;
        return `خدماتنا متنوعة، تحب أعددها لك أو أحوّلك لموظف يشرح لك بالتفصيل؟`;

      case 'location':
        if (address) return `موقعنا ${address}. تحتاج دلالات إضافية للوصول؟`;
        if (faq && faq.answer) return faq.answer;
        return `ما عندي العنوان الدقيق حالياً، بتحويلك لموظف يفيدك بالموقع.`;

      case 'doctor':
        if (faq && faq.answer) return faq.answer;
        return `عندنا أكثر من طبيب حسب التخصص. وش التخصص اللي تبغاه حتى أعطيك أقرب موعد متاح؟`;

      case 'policy':
        if (faq && faq.answer) return faq.answer;
        if (policies) return `سياستنا ${policies}`;
        return `بخصوص السياسات أحوّلك لموظف يوضح لك التفاصيل بالضبط.`;

      case 'complaint':
        return `أعتذر منك بصراحة، سجلت ملاحظتك برقم متابعة، وبحوّلك لمشرف يتابعها معك حالاً. تسمح لي أحوّلك؟`;

      case 'transfer':
        return `ولا يهمك، بتحوّلك الحين لموظف يقدر يساعدك أكثر. ثواني ويكون معك.`;

      case 'confirm':
        if (normalizeAr(lastAgent).includes('حو') || normalizeAr(lastAgent).includes('موظف')) {
          return `تمام، بتحوّلك الحين للموظف. معك ثواني فقط.`;
        }
        if (normalizeAr(lastAgent).includes('موعد')) {
          return `سجلت طلبك، وبيتواصل معك فريقنا لتأكيد الموعد. خدمتك بأي وقت ثاني.`;
        }
        return `أكيد، أعطني تفاصيل طلبك وأساعدك.`;

      case 'farewell':
        return `العفو! نخدمك بأي وقت. مع السلامة.`;

      default: {
        if (faq && faq.answer) return `${faq.answer} تحب شي ثاني؟`;
        return `ما عندي هالمعلومة بالضبط، ما أبغى أعطيك معلومة غير متأكد منها. تحب أحوّلك لموظف يساعدك؟`;
      }
    }
  }

  async *stream_response(input) {
    const full = await this.generate_response(input);
    const words = full.split(' ');
    let buf = '';
    for (const w of words) {
      buf += (buf ? ' ' : '') + w;
      if (buf.length > 24) { yield buf; buf = ''; }
    }
    if (buf) yield buf;
  }

  async health() { return { provider: this.name, model: this.model, status: 'simulated' }; }
}

export function getLLMProvider(settings = {}) {
  const apiKey = settings.api_key || process.env.GROQ_API_KEY;
  const local = new SawtiLocalLLM();
  if (apiKey) return new GroqLLMAdapter({ apiKey, model: resolveGroqModel(settings), fallback: local });
  return local;
}

export default { LLMProvider, GroqLLMAdapter, SawtiLocalLLM, getLLMProvider, resolveGroqModel, GROQ_LLM_MODEL };
