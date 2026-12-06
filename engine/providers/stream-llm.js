/**
 * Groq Streaming Chat Completions (SSE) — البث الحقيقي للرموز.
 *
 * لماذا: `generate_response` القديم ينتظر الرد كاملاً ثم يقسّمه، فالمتصل يسمع
 * الصمت حتى ينتهي النموذج من كل الجمل. هنا نقرأ SSE (`stream: true`) ونصدر
 * كل دلتا نص فور وصولها، ويعمل مع AbortSignal للمقاطعة الفورية.
 *
 * اختيار النموذج بلا رقم صلب: settings.model → GROQ_MODEL → GROQ_LLM_MODEL
 * (نفس ترتيب بقية المحرك) حتى لا يُثبَّت معرّف غير متحقق في الكود.
 */
export const GROQ_SSE_BASE = 'https://api.groq.com/openai/v1';

function sseLines(buffer) {
  // يفصل الأسطر المكتملة ويعيد المتبقي
  const parts = buffer.split('\n');
  const rest = parts.pop();
  return { lines: parts, rest };
}

/**
 * @returns {AsyncGenerator<{text: string}>}
 */
export async function* streamGroqChat({
  apiKey,
  model,
  messages,
  temperature = 0.4,
  maxTokens = 220,
  tools,
  signal,
  fetchImpl = globalThis.fetch,
  baseUrl = GROQ_SSE_BASE,
  onToolCall,
} = {}) {
  if (!apiKey) throw new Error('لا يوجد مفتاح Groq للبث — أضِفه من لوحة الإدارة');
  if (signal && signal.aborted) {
    const err = new Error('تم إلغاء توليد الرد (barge-in)');
    err.name = 'AbortError';
    throw err;
  }
  const body = {
    model,
    messages,
    temperature,
    max_tokens: maxTokens,
    stream: true,
    ...(tools && tools.length ? { tools } : {}),
  };
  const res = await fetchImpl(`${baseUrl}/chat/completions`, {
    method: 'POST',
    signal,
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.text()).replace(/\s+/g, ' ').slice(0, 180);
    } catch {
      /* لا تفاصيل */
    }
    const err = new Error(`Groq stream ${res.status}: ${detail || 'لا توجد تفاصيل'}`);
    err.status = res.status;
    throw err;
  }
  if (!res.body) throw new Error('Groq stream: استجابة بلا جسم');

  const toolCalls = [];
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;

  for await (const raw of res.body) {
    if (signal && signal.aborted) {
      const err = new Error('تم إلغاء توليد الرد (barge-in)');
      err.name = 'AbortError';
      throw err;
    }
    buffer += decoder.decode(raw, { stream: true });
    const { lines, rest } = sseLines(buffer);
    buffer = rest;
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(':')) continue;
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') {
        finished = true;
        break;
      }
      let json;
      try {
        json = JSON.parse(payload);
      } catch {
        continue; // سطر غير مكتمل أو تعليق — لا يكسر البث
      }
      const choice = json.choices && json.choices[0];
      if (!choice) continue;
      const delta = choice.delta || {};
      if (delta.content) yield { text: delta.content };
      // تجميع tool_calls المتدفقة (الوسائط تصل مجزّأة)
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = Number.isFinite(tc.index) ? tc.index : toolCalls.length;
          const slot = (toolCalls[idx] = toolCalls[idx] || { id: null, name: null, arguments: '' });
          if (tc.id) slot.id = tc.id;
          if (tc.function && tc.function.name) slot.name = tc.function.name;
          if (tc.function && tc.function.arguments) slot.arguments += tc.function.arguments;
        }
      }
      if (choice.finish_reason === 'tool_calls' && typeof onToolCall === 'function') {
        for (const call of toolCalls) {
          if (!call || !call.name) continue;
          let args = {};
          try {
            args = call.arguments ? JSON.parse(call.arguments) : {};
          } catch {
            args = { _raw: call.arguments };
          }
          onToolCall({ id: call.id, name: call.name, arguments: args });
        }
      }
    }
    if (finished) break;
  }
}

/** تحويل رسائل المحادثة إلى صيغة OpenAI (نفس تحويل المحرك الحالي). */
export function toChatMessages(systemPrompt, messages = []) {
  return [
    { role: 'system', content: systemPrompt || '' },
    ...messages.map((m) => ({ role: m.role === 'caller' ? 'user' : 'assistant', content: m.content })),
  ];
}

export default { streamGroqChat, toChatMessages, GROQ_SSE_BASE };
