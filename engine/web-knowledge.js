/**
 * جلب معرفة من موقع إلكتروني أو رابط (صفحة واحدة لكل طلب).
 *
 * الخطوات: تحقق من الرابط (http/https فقط، ومضيف عام لا خاص) → تنزيل محدود
 * الحجم والزمن → استخراج نص مقروء (بلا HTML/سكربتات) → تقطيع لمقاطع صغيرة
 * تُحفظ في knowledge_documents/knowledge_chunks فتُستخدم في الردود.
 *
 * كل الدوال هنا نقيّة ما عدا fetchPageText، كي تُختبر بلا شبكة.
 */
const BLOCKED_HOSTS = [/^localhost$/i, /^127\./, /^10\./, /^192\.168\./, /^172\.(1[6-9]|2\d|3[01])\./, /^169\.254\./, /^0\./, /^\[?::1\]?$/i, /^\[?f[cd][0-9a-f]{2}:/i, /\.local$/i, /\.internal$/i, /\.localhost$/i];

const DEFAULT_MAX_CHARS = 900;
const DEFAULT_MAX_CHUNKS = 40;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 2_000_000;

/** يقبل رابطاً بلا بروتوكول ويضيف https، ويرفض ما ليس http/https. */
export function normalizeUrl(input) {
  const raw = String(input || '').trim();
  if (!raw) throw new Error('اكتب رابط الموقع أولاً');
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error('الرابط غير صالح — مثال صحيح: https://example.com');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('يُسمح بروابط http و https فقط');
  }
  if (!url.hostname || !url.hostname.includes('.') && !url.hostname.startsWith('[')) {
    throw new Error('الرابط يجب أن يحتوي نطاقاً كاملاً مثل example.com');
  }
  return url.toString();
}

/** يمنع عناوين الشبكة الداخلية (SSRF): localhost والشبكات الخاصة وبيانات السحابة. */
export function isPublicHttpUrl(input) {
  let url;
  try {
    url = new URL(normalizeUrl(input));
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (BLOCKED_HOSTS.some((pattern) => pattern.test(host))) return false;
  // نطاقات بلا نقطة (اسم جهاز داخلي)
  if (!host.includes('.') && !host.startsWith('[')) return false;
  return true;
}

const NAMED_ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', copy: '©', reg: '®', deg: '°', times: '×' };

export function decodeEntities(text) {
  return String(text || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeChar(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeChar(parseInt(dec, 10)))
    .replace(/&([a-z][a-z0-9]*);/gi, (match, name) => NAMED_ENTITIES[name.toLowerCase()] ?? match);
}

function safeChar(code) {
  try {
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  } catch {
    return '';
  }
}

function cleanText(text) {
  return decodeEntities(String(text || '').replace(/\s+/g, ' ')).trim();
}

/** يستخرج العنوان والوصف والنص المقروء من HTML. */
export function extractReadableText(html) {
  const source = String(html || '');
  const titleMatch = source.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = cleanText(titleMatch ? titleMatch[1] : '');
  const descMatch = source.match(/<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']+)["']/i)
    || source.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["'](?:description|og:description)["']/i);
  const description = cleanText(descMatch ? descMatch[1] : '');

  let body = source
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|iframe|canvas|object|embed)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(nav|header|footer|aside|form|button|select)[^>]*>[\s\S]*?<\/\1>/gi, '\n')
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|li|tr|h[1-6]|blockquote|dd|dt|table|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  const lines = body
    .split('\n')
    .map((line) => cleanText(line))
    .filter((line) => line.length > 1);

  // إزالة التكرار المتتالي (قوائم متداخلة تُنتج أسطراً مكررة)
  const unique = lines.filter((line, index) => line !== lines[index - 1]);
  const text = unique.join('\n');
  return { title, description, text };
}

/** يقطّع النص إلى مقاطع بحجم مناسب للـprompt، ويحفظ حدود الفقرات قدر الإمكان. */
export function chunkText(text, { maxChars = DEFAULT_MAX_CHARS, maxChunks = DEFAULT_MAX_CHUNKS } = {}) {
  const paragraphs = String(text || '')
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks = [];
  let current = '';
  for (const paragraph of paragraphs) {
    if (paragraph.length > maxChars) {
      if (current) { chunks.push(current); current = ''; }
      for (const piece of splitLong(paragraph, maxChars)) chunks.push(piece);
      continue;
    }
    if (!current) { current = paragraph; continue; }
    if (current.length + paragraph.length + 1 <= maxChars) {
      current += '\n' + paragraph;
    } else {
      chunks.push(current);
      current = paragraph;
    }
  }
  if (current) chunks.push(current);
  return chunks.slice(0, maxChunks);
}

function splitLong(paragraph, maxChars) {
  const parts = [];
  let rest = paragraph;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf(' ', maxChars);
    if (cut < maxChars / 2) cut = maxChars;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

function looksLikeHtml(contentType, body) {
  if (/html|xml/i.test(contentType)) return true;
  if (contentType && !/text\/plain/i.test(contentType)) return false;
  return /<html|<body|<p[ >]/i.test(body);
}

/**
 * ينزّل الصفحة ويُرجع { url, title, description, text, chars }.
 * يرفض الشبكات الخاصة، والردود الكبيرة، والمحتوى غير النصي.
 */
export async function fetchPageText(inputUrl, options = {}) {
  const {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxBytes = DEFAULT_MAX_BYTES,
    fetchImpl = globalThis.fetch,
  } = options;

  const normalized = normalizeUrl(inputUrl);
  if (!isPublicHttpUrl(normalized)) throw new Error('هذا الرابط داخلي أو غير مسموح — استخدم رابطاً عاماً');
  if (typeof fetchImpl !== 'function') throw new Error('جلب الروابط غير متاح في هذه البيئة');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetchImpl(normalized, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': 'ZionKnowledgeBot/1.0 (+https://sawti.app)',
        accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
        'accept-language': 'ar,en;q=0.8',
      },
    });
  } catch (error) {
    const message = error && error.name === 'AbortError' ? 'انتهت مهلة جلب الصفحة' : 'تعذر الوصول للرابط';
    throw new Error(message);
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) throw new Error(`الموقع رفض الطلب (HTTP ${response.status})`);
  // إعادة التوجيه قد تنتهي بمضيف داخلي — نتحقق من العنوان النهائي أيضاً
  if (response.url && !isPublicHttpUrl(response.url)) throw new Error('الرابط يعيد التوجيه لعنوان داخلي غير مسموح');

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType && !/text|html|xml|json/i.test(contentType)) {
    throw new Error('الرابط لا يعرض صفحة نصية (ملف أو صورة)');
  }

  const body = (await response.text()).slice(0, maxBytes);
  const { title, description, text } = looksLikeHtml(contentType, body)
    ? extractReadableText(body)
    : { title: '', description: '', text: body };

  const finalText = text.trim();
  if (finalText.length < 40) throw new Error('لم أجد نصاً كافياً في الصفحة — جرّب رابط صفحة محتوى');

  return {
    url: response.url || normalized,
    title: (title || new URL(normalized).hostname).slice(0, 200),
    description: description.slice(0, 500),
    text: finalText,
    chars: finalText.length,
  };
}

export default { normalizeUrl, isPublicHttpUrl, extractReadableText, chunkText, fetchPageText, decodeEntities };
