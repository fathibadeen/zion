/**
 * المعرفة (RAG) — رفع الملفات النصية، التقسيم، التضمين (embeddings)، والبحث الدلالي.
 *
 * - التضمين اختياري وصادق: يُستخدم مزود OpenAI (أو مزود category='embeddings' في ai_providers)
 *   إن وُجد مفتاح؛ وإلا تبقى المقاطع بحالة pending ويعمل البحث بالترتيب المعجمي العربي.
 * - البحث الدلالي يحسب تشابه الجيب (cosine) بين متجه السؤال ومتجهات المقاطع المخزنة (jsonb).
 * - لا يُحقن كل المحتوى في التعليمات: تُسترجع أفضل المقاطع صلةً بكلام المتصل فقط.
 */
import { createHash } from 'node:crypto';
import supabase from '../api/db-client.js';
import { getPlatformProvider } from './providers/platform-providers.js';
import { invalidateKnowledge } from './knowledge.js';
import { normalizeArabic } from './agent-lifecycle.js';

const STOPWORDS = new Set([
  'في', 'من', 'على', 'الي', 'الا', 'عن', 'مع', 'هذا', 'هذه', 'ذلك', 'التي', 'الذي', 'هل', 'ما', 'ماذا',
  'كيف', 'متي', 'اين', 'كم', 'هو', 'هي', 'انا', 'انت', 'نحن', 'او', 'و', 'ثم', 'ان', 'كان', 'يكون',
  'the', 'and', 'for', 'with', 'that', 'this', 'are', 'is', 'of', 'to', 'in', 'on', 'a', 'an',
]);

export function tokenize(text) {
  return normalizeArabic(text)
    .split(/[^\u0621-\u064Aa-z0-9]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

/** تقسيم النص إلى مقاطع متراكبة عند حدود الفقرات/الجمل. */
export function chunkText(text, { maxChars = 800, overlap = 120 } = {}) {
  const clean = String(text || '').replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const paragraphs = clean.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let current = '';
  const pushCurrent = () => {
    const value = current.trim();
    if (value) chunks.push(value);
    current = '';
  };
  const appendPiece = (piece) => {
    if (!piece) return;
    if (current && current.length + piece.length + 1 > maxChars) {
      const tail = overlap > 0 ? current.slice(-overlap) : '';
      pushCurrent();
      current = tail ? `${tail} ${piece}` : piece;
    } else {
      current = current ? `${current}\n${piece}` : piece;
    }
  };
  for (const para of paragraphs) {
    if (para.length <= maxChars) { appendPiece(para); continue; }
    // فقرة طويلة: نقسمها عند الجمل ثم عند الحد الصلب
    const sentences = para.split(/(?<=[.!؟?؛;])\s+/).filter(Boolean);
    for (const sentence of sentences) {
      if (sentence.length <= maxChars) { appendPiece(sentence); continue; }
      for (let i = 0; i < sentence.length; i += maxChars) {
        appendPiece(sentence.slice(i, i + maxChars));
      }
    }
  }
  pushCurrent();
  return chunks.filter((c) => c.length >= 2);
}

export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 0;
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = Number(a[i]) || 0;
    const y = Number(b[i]) || 0;
    dot += x * y; na += x * x; nb += y * y;
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** مزود التضمين الفعلي إن وُجد مفتاح (ai_providers category='embeddings' أو OPENAI_API_KEY). */
export async function getEmbeddingProvider() {
  let conf = null;
  try { conf = await getPlatformProvider('embeddings'); } catch { conf = null; }
  const apiKey = (conf && conf.apiKey) || process.env.OPENAI_API_KEY || null;
  if (!apiKey) return null;
  return {
    apiKey,
    model: (conf && conf.model) || process.env.EMBEDDING_MODEL || 'text-embedding-3-small',
    baseUrl: (process.env.EMBEDDING_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
  };
}

/** توليد متجهات لمجموعة نصوص — يعيد { ok, vectors } أو { ok:false, reason }. */
export async function embedTexts(texts = []) {
  const list = (Array.isArray(texts) ? texts : []).map((t) => String(t || '').slice(0, 8000));
  if (!list.length) return { ok: true, vectors: [] };
  const provider = await getEmbeddingProvider();
  if (!provider) return { ok: false, reason: 'not_configured', vectors: [] };
  const vectors = [];
  try {
    for (let i = 0; i < list.length; i += 64) {
      const batch = list.slice(i, i + 64);
      const res = await fetch(`${provider.baseUrl}/embeddings`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${provider.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: provider.model, input: batch }),
        signal: AbortSignal.timeout(20000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return { ok: false, reason: 'provider_error', error: data?.error?.message || `HTTP ${res.status}`, vectors: [] };
      const rows = Array.isArray(data.data) ? data.data.slice().sort((x, y) => (x.index || 0) - (y.index || 0)) : [];
      if (rows.length !== batch.length) return { ok: false, reason: 'provider_error', error: 'عدد المتجهات لا يطابق النصوص', vectors: [] };
      for (const row of rows) vectors.push(row.embedding);
    }
    return { ok: true, vectors, model: provider.model };
  } catch (err) {
    return { ok: false, reason: 'network_error', error: err.message, vectors: [] };
  }
}

function isMissingColumn(error) {
  const text = `${error?.code || ''} ${error?.message || ''}`;
  return /42703|PGRST204/i.test(text) || /column .* does not exist|could not find .* column/i.test(text);
}

async function insertChunksSafe(rows) {
  if (!rows.length) return { ok: true, fallback: false };
  const { error } = await supabase.from('knowledge_chunks').insert(rows);
  if (!error) return { ok: true, fallback: false };
  if (isMissingColumn(error)) {
    const fallback = rows.map(({ embedding_status, embedding, embedded_at, ...rest }) => rest);
    const { error: retryError } = await supabase.from('knowledge_chunks').insert(fallback);
    if (retryError) throw new Error('تعذر حفظ مقاطع المعرفة: ' + retryError.message);
    return { ok: true, fallback: true };
  }
  throw new Error('تعذر حفظ مقاطع المعرفة: ' + error.message);
}

/**
 * حفظ ملف نصي كمصدر معرفة: تقسيم + تضمين (إن توفر مزود) + حفظ المستند والمقاطع.
 */
export async function saveDocumentKnowledge({ organizationId, agentId = null, title, filename, mimeType, text }) {
  const cleanText = String(text || '').replace(/\r\n/g, '\n').trim();
  if (cleanText.length < 20) throw new Error('النص قصير جداً — ألصق محتوى أطول أو ارفع ملفاً أكبر');
  if (cleanText.length > 400_000) throw new Error('النص أكبر من الحد المسموح (400 ألف حرف)');
  const chunks = chunkText(cleanText);
  if (!chunks.length) throw new Error('لا يوجد نص قابل للتقسيم');

  const embedding = await embedTexts(chunks);
  const docRow = {
    organization_id: organizationId,
    agent_id: agentId,
    title: String(title || filename || 'مستند').trim().slice(0, 200),
    doc_type: 'document',
    source: 'upload',
    status: 'ready',
    storage_path: String(filename || title || 'document.txt').slice(0, 240),
    mime_type: String(mimeType || 'text/plain').slice(0, 100),
    size_bytes: Buffer.byteLength(cleanText, 'utf8'),
    chunk_count: chunks.length,
    content_hash: createHash('sha256').update(cleanText).digest('hex'),
  };
  let inserted; let docError;
  ({ data: inserted, error: docError } = await supabase.from('knowledge_documents').insert(docRow).select().single());
  if (docError && isMissingColumn(docError)) {
    const { mime_type, size_bytes, chunk_count, content_hash, ...minimal } = docRow;
    ({ data: inserted, error: docError } = await supabase.from('knowledge_documents').insert(minimal).select().single());
  }
  if (docError || !inserted) throw new Error('تعذر حفظ المستند: ' + (docError ? docError.message : 'رد غير متوقع'));

  const rows = chunks.map((content, index) => ({
    document_id: inserted.id,
    organization_id: organizationId,
    agent_id: agentId,
    chunk_index: index,
    question: `مقطع ${index + 1}`,
    answer: content,
    content,
    embedding_status: embedding.ok ? 'ready' : 'pending',
    embedding: embedding.ok ? embedding.vectors[index] : null,
    embedded_at: embedding.ok ? new Date().toISOString() : null,
  }));
  try {
    await insertChunksSafe(rows);
  } catch (err) {
    await supabase.from('knowledge_chunks').delete().eq('document_id', inserted.id);
    await supabase.from('knowledge_documents').delete().eq('id', inserted.id);
    throw err;
  }
  invalidateKnowledge(organizationId, agentId);
  return {
    id: inserted.id,
    title: inserted.title,
    filename: docRow.storage_path,
    chunks: chunks.length,
    embedded: embedding.ok,
    embedding_status: embedding.ok ? 'ready' : 'pending',
    embedding_reason: embedding.ok ? null : (embedding.reason || 'not_configured'),
  };
}

/** قائمة المستندات المرفوعة للشركة. */
export async function listDocumentKnowledge(organizationId) {
  const { data, error } = await supabase
    .from('knowledge_documents')
    .select('id, title, storage_path, agent_id, mime_type, size_bytes, chunk_count, created_at')
    .eq('organization_id', organizationId)
    .eq('doc_type', 'document')
    .order('created_at', { ascending: false });
  if (error) {
    if (isMissingColumn(error)) {
      const { data: fallback } = await supabase
        .from('knowledge_documents')
        .select('id, title, storage_path, agent_id, created_at')
        .eq('organization_id', organizationId)
        .eq('doc_type', 'document')
        .order('created_at', { ascending: false });
      return (fallback || []).map((d) => ({ ...d, filename: d.storage_path, chunk_count: null }));
    }
    throw new Error('تعذر قراءة المستندات: ' + error.message);
  }
  return (data || []).map((d) => ({ ...d, filename: d.storage_path }));
}

/** حذف مستند مرفوع ومقاطعه. */
export async function deleteDocumentKnowledge({ organizationId, documentId }) {
  if (!documentId) throw new Error('معرّف المستند مطلوب');
  const { data: doc } = await supabase
    .from('knowledge_documents')
    .select('id, agent_id, doc_type')
    .eq('id', documentId)
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (!doc || doc.doc_type !== 'document') throw new Error('المستند غير موجود');
  await supabase.from('knowledge_chunks').delete().eq('document_id', doc.id);
  await supabase.from('knowledge_documents').delete().eq('id', doc.id).eq('organization_id', organizationId);
  invalidateKnowledge(organizationId, doc.agent_id || null);
  return { deleted: true, id: doc.id };
}

function lexicalScore(queryTokens, content) {
  if (!queryTokens.length) return 0;
  const hay = normalizeArabic(content);
  let hits = 0;
  for (const token of queryTokens) {
    if (hay.includes(token)) hits += 1;
  }
  return hits / queryTokens.length;
}

/**
 * البحث الدلالي/المعجمي في معرفة الشركة (مستندات + مواقع + أسئلة شائعة).
 * يعيد أفضل المقاطع صلةً بالسؤال مع درجة التشابه.
 */
export async function searchKnowledge({ organizationId, agentId = null, query = '', limit = 4, minScore = 0.25 } = {}) {
  if (!organizationId) return [];
  const queryTokens = tokenize(query);
  if (!queryTokens.length) return [];
  try {
    let docsQuery = supabase
      .from('knowledge_documents')
      .select('id, title, doc_type, agent_id')
      .eq('organization_id', organizationId)
      .in('doc_type', ['document', 'website', 'faq'])
      .eq('status', 'ready');
    docsQuery = agentId
      ? docsQuery.or(`agent_id.is.null,agent_id.eq.${agentId}`)
      : docsQuery.is('agent_id', null);
    const { data: docs, error: docsError } = await docsQuery.limit(200);
    if (docsError || !Array.isArray(docs) || !docs.length) return [];
    const docMap = new Map(docs.map((d) => [d.id, d]));

    const { data: chunks, error: chunksError } = await supabase
      .from('knowledge_chunks')
      .select('id, document_id, content, answer, question, embedding, embedding_status')
      .in('document_id', docs.map((d) => d.id))
      .limit(800);
    if (chunksError || !Array.isArray(chunks) || !chunks.length) return [];

    const embedding = await embedTexts([query]);
    const queryVector = embedding.ok ? embedding.vectors[0] : null;

    const scored = [];
    for (const chunk of chunks) {
      const content = String(chunk.content || chunk.answer || '').trim();
      if (!content) continue;
      const doc = docMap.get(chunk.document_id);
      let score = 0;
      let method = 'lexical';
      if (queryVector && Array.isArray(chunk.embedding) && chunk.embedding.length === queryVector.length) {
        score = cosineSimilarity(queryVector, chunk.embedding);
        method = 'semantic';
        // دمج خفيف مع المعجمي لتحسين الدقة على الأسماء والأرقام
        score = Math.max(score, score * 0.85 + lexicalScore(queryTokens, content) * 0.15);
      } else {
        score = lexicalScore(queryTokens, content);
      }
      if (score >= minScore) {
        scored.push({
          chunk_id: chunk.id,
          document_id: chunk.document_id,
          title: doc ? doc.title : null,
          doc_type: doc ? doc.doc_type : null,
          content: content.slice(0, 1200),
          score: Number(score.toFixed(3)),
          method,
        });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, Math.max(1, Math.min(10, limit)));
  } catch (err) {
    console.warn('[rag] search failed:', err && err.message);
    return [];
  }
}

/** كتلة نصية للمقتطفات المسترجعة تُضاف إلى تعليمات الوكيل. */
export function buildRetrievedBlock(snippets = [], maxChars = 1800) {
  if (!Array.isArray(snippets) || !snippets.length) return '';
  const lines = ['مقتطفات ذات صلة من معرفة الشركة (مرجع معتمد — إن لم يكفِ الجواب اعتذر وحوّل لموظف):'];
  let used = lines[0].length;
  for (const snippet of snippets) {
    const text = String(snippet && snippet.content || '').trim();
    if (!text) continue;
    const label = snippet.title ? `[${snippet.title}] ` : '';
    const line = `${label}${text}`;
    if (used + line.length > maxChars) {
      const remaining = maxChars - used;
      if (remaining > 80) lines.push(line.slice(0, remaining));
      break;
    }
    lines.push(line);
    used += line.length;
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

export default {
  tokenize, chunkText, cosineSimilarity, getEmbeddingProvider, embedTexts,
  saveDocumentKnowledge, listDocumentKnowledge, deleteDocumentKnowledge,
  searchKnowledge, buildRetrievedBlock,
};
