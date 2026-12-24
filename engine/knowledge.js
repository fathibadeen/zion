/**
 * معرفة الشركة (V1): معلومات الشركة + الأسئلة الشائعة.
 * البنية جاهزة لاستيعاب رفع PDF/Word و RAG المتقدم لاحقاً:
 * knowledge_documents (مصدر الملف) + knowledge_chunks (المقاطع + حالة الـ embedding).
 */
import supabase from '../api/db-client.js';
import { listWorkflowsForAgent } from './workflows.js';

export const PROFILE_FIELDS = ['company_name', 'description', 'working_hours', 'address', 'phone', 'services', 'pricing', 'policies', 'insurance'];

function cachePut(key, value) {
  if (knowledgeCache.size >= KNOWLEDGE_MAX_KEYS) {
    const oldest = knowledgeCache.keys().next().value;
    knowledgeCache.delete(oldest);
  }
  knowledgeCache.set(key, { value, at: Date.now() });
}

async function loadKnowledgeInner(organizationId, agentId = null) {
  const key = `org:${organizationId || 'none'}:agent:${agentId || 'all'}`;
  const hit = knowledgeCache.get(key);
  if (hit && Date.now() - hit.at < KNOWLEDGE_TTL_MS) return hit.value;
  
  const { data: org } = await supabase
    .from('organizations')
    .select('id, name, business_type, status')
    .eq('id', organizationId)
    .maybeSingle();

  // مسارات العمل النشطة تُحقن في تعليمات الوكيل مع المعرفة ([] إن لم يُطبّق 0016)
  const workflows = await listWorkflowsForAgent(organizationId, agentId);

  let docsQuery = supabase
    .from('knowledge_documents')
    .select('*')
    .eq('organization_id', organizationId)
    .in('doc_type', ['company_profile', 'faq', 'website'])
    .eq('status', 'ready');
  // عزل المعرفة: مع وكيل محدد تُقرأ المعرفة العامة (agent_id فارغ) + معرفة الوكيل فقط.
  // بلا وكيل تُقرأ المعرفة العامة فقط — لا تتسرب معرفة وكيل إلى وكيل آخر أو إلى مساحة عامة.
  docsQuery = agentId
    ? docsQuery.or(`agent_id.is.null,agent_id.eq.${agentId}`)
    : docsQuery.is('agent_id', null);
  const { data: docs } = await docsQuery;
  const documents = docs || [];
  if (!documents.length) {
    return { organization: org || null, profile: { company_name: org ? org.name : '' }, faqs: [], web_pages: [], documents: [], workflows };
  }

  const { data: chunks } = await supabase
    .from('knowledge_chunks')
    .select('*')
    .in('document_id', documents.map((d) => d.id))
    .order('chunk_index', { ascending: true });
  const chunkRows = chunks || [];

  // ترتيب الدمج: العام أولاً ثم الخاص بالوكيل — فمعرفة الوكيل تعلو على العامة عند التعارض.
  const profileDocs = documents
    .filter((d) => d.doc_type === 'company_profile')
    .sort((a, b) => Number(Boolean(a.agent_id)) - Number(Boolean(b.agent_id)));
  const profile = { company_name: org ? org.name : '' };
  for (const doc of profileDocs) {
    for (const chunk of chunkRows.filter((c) => c.document_id === doc.id)) {
      if (PROFILE_FIELDS.includes(chunk.question) && String(chunk.answer || '').trim()) {
        profile[chunk.question] = chunk.answer || '';
      }
    }
  }

  const faqDocIds = new Set(documents.filter((d) => d.doc_type === 'faq').map((d) => d.id));
  const faqs = chunkRows
    .filter((c) => faqDocIds.has(c.document_id))
    .map((c) => ({ id: c.id, question: c.question, answer: c.answer, keywords: c.keywords }));

  // صفحات المواقع المستوردة — تُستخدم في الردود مع بقية المعرفة.
  const webPages = documents
    .filter((d) => d.doc_type === 'website')
    .map((doc) => ({
      id: doc.id,
      title: doc.title || 'صفحة موقع',
      url: doc.source_url || doc.storage_path || '',
      agent_id: doc.agent_id || null,
      created_at: doc.created_at,
      chunks: chunkRows
        .filter((c) => c.document_id === doc.id)
        .map((c) => c.answer || c.content || '')
        .filter(Boolean),
    }));

  return { organization: org, profile, faqs, web_pages: webPages, documents, workflows };
}

/**
 * حفظ معرفة الشركة (يستبدل المصدر اليدوي بالكامل — مصدر الملفات يبقى مستقبلاً).
 */
export async function saveKnowledge({ organizationId, agentId = null, profile = {}, faqs = [] }) {
  // الحذف مقيّد بنفس نطاق الحفظ: معرفة عامة تستبدل العامة فقط، ومعرفة وكيل تستبدل معرفته فقط.
  let manualQuery = supabase
    .from('knowledge_documents')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('source', 'manual');
  manualQuery = agentId ? manualQuery.eq('agent_id', agentId) : manualQuery.is('agent_id', null);
  const { data: manualDocs } = await manualQuery;
  const manualIds = (manualDocs || []).map((d) => d.id);
  if (manualIds.length) {
    await supabase.from('knowledge_chunks').delete().in('document_id', manualIds);
    await supabase.from('knowledge_documents').delete().in('id', manualIds);
  }

  const profileEntries = PROFILE_FIELDS.filter((f) => profile[f] && String(profile[f]).trim().length > 0);
  const cleanFaqs = (faqs || []).filter((f) => f && f.question && f.answer);

  const docsToInsert = [];
  if (profileEntries.length) {
    docsToInsert.push({ organization_id: organizationId, agent_id: agentId, title: 'معلومات الشركة', doc_type: 'company_profile', source: 'manual', status: 'ready' });
  }
  if (cleanFaqs.length) {
    docsToInsert.push({ organization_id: organizationId, agent_id: agentId, title: 'الأسئلة الشائعة', doc_type: 'faq', source: 'manual', status: 'ready' });
  }
  if (!docsToInsert.length) {
    invalidateKnowledge(organizationId, agentId);
    return { saved: true, documents: [] };
  }

  const { data: insertedDocs, error: docError } = await supabase
    .from('knowledge_documents')
    .insert(docsToInsert)
    .select();
  if (docError) throw new Error('تعذر حفظ مستندات المعرفة: ' + docError.message);

  const profileDoc = insertedDocs.find((d) => d.doc_type === 'company_profile');
  const faqDoc = insertedDocs.find((d) => d.doc_type === 'faq');

  const chunksToInsert = [];
  if (profileDoc) {
    profileEntries.forEach((field, index) => {
      chunksToInsert.push({
        document_id: profileDoc.id,
        organization_id: organizationId,
        question: field,
        answer: String(profile[field]).trim(),
        content: `${field}: ${profile[field]}`,
        chunk_index: index,
        embedding_status: 'pending',
      });
    });
  }
  if (faqDoc) {
    cleanFaqs.forEach((faq, index) => {
      chunksToInsert.push({
        document_id: faqDoc.id,
        organization_id: organizationId,
        question: faq.question.trim(),
        answer: faq.answer.trim(),
        content: `${faq.question}\n${faq.answer}`,
        chunk_index: index,
        keywords: faq.keywords || null,
        embedding_status: 'pending',
      });
    });
  }
  if (chunksToInsert.length) {
    const { error: chunkError } = await supabase.from('knowledge_chunks').insert(chunksToInsert);
    if (chunkError) {
      // توافق مع قاعدة لم تُطبّق عليها migration 0013 بعد: عمود embedding_status
      // كان يمنع أي حفظ للمعرفة. نعيد المحاولة بدونه بدل إفشال عملية المستخدم.
      if (/embedding_status/i.test(chunkError.message || '')) {
        const fallback = chunksToInsert.map(({ embedding_status, ...rest }) => rest);
        const { error: retryError } = await supabase.from('knowledge_chunks').insert(fallback);
        if (retryError) throw new Error('تعذر حفظ محتوى المعرفة: ' + retryError.message);
        console.warn('[knowledge] embedding_status column missing — applied fallback insert. Run supabase/migrations/0013.');
      } else {
        throw new Error('تعذر حفظ محتوى المعرفة: ' + chunkError.message);
      }
    }
  }
  invalidateKnowledge(organizationId, agentId);
  return { saved: true, documents: insertedDocs };
}


/** إدراج مقاطع المعرفة مع تراجع إذا لم يُطبّق عمود embedding_status بعد. */
async function insertChunks(rows) {
  if (!rows.length) return;
  const { error } = await supabase.from('knowledge_chunks').insert(rows);
  if (!error) return;
  if (/embedding_status/i.test(error.message || '')) {
    const fallback = rows.map(({ embedding_status, ...rest }) => rest);
    const { error: retryError } = await supabase.from('knowledge_chunks').insert(fallback);
    if (retryError) throw new Error('تعذر حفظ محتوى المعرفة: ' + retryError.message);
    return;
  }
  throw new Error('تعذر حفظ محتوى المعرفة: ' + error.message);
}

/**
 * استيراد صفحة موقع كن مصدر معرفة (source='website').
 * الرابط يُحفظ في source_url، وفي storage_path أيضاً كي يعمل حتى قبل تطبيق migration 0014.
 */
export async function importWebsiteKnowledge({ organizationId, agentId = null, url, title, chunks = [] }) {
  const cleanChunks = (chunks || []).map((chunk) => String(chunk || '').trim()).filter(Boolean);
  if (!cleanChunks.length) throw new Error('لا يوجد نص قابل للحفظ من هذا الرابط');

  const documentRow = {
    organization_id: organizationId,
    agent_id: agentId,
    title: (title || url).slice(0, 200),
    doc_type: 'website',
    source: 'website',
    status: 'ready',
    source_url: url,
    storage_path: url,
  };

  let inserted;
  let docError;
  ({ data: inserted, error: docError } = await supabase.from('knowledge_documents').insert(documentRow).select().single());
  if (docError && /source_url/i.test(docError.message || '')) {
    const { source_url, ...withoutUrl } = documentRow;
    ({ data: inserted, error: docError } = await supabase.from('knowledge_documents').insert(withoutUrl).select().single());
  }
  if (docError || !inserted) throw new Error('تعذر حفظ مصدر الموقع: ' + (docError ? docError.message : 'رد غير متوقع'));

  try {
    await insertChunks(cleanChunks.map((text, index) => ({
      document_id: inserted.id,
      organization_id: organizationId,
      agent_id: agentId,
      chunk_index: index,
      question: `قسم ${index + 1}`,
      answer: text,
      content: text,
      embedding_status: 'pending',
    })));
  } catch (error) {
    // لا نُبقي مستنداً بلا محتوى
    await supabase.from('knowledge_documents').delete().eq('id', inserted.id);
    throw error;
  }

  invalidateKnowledge(organizationId, agentId);
  return { id: inserted.id, title: inserted.title, url, chunks: cleanChunks.length };
}

/** حذف مصدر موقع بكل مقاطعه (مقيّد بالشركة). */
export async function deleteWebsiteKnowledge({ organizationId, documentId }) {
  if (!documentId) throw new Error('معرّف المصدر مطلوب');
  const { data: doc } = await supabase
    .from('knowledge_documents')
    .select('id, agent_id, doc_type')
    .eq('id', documentId)
    .eq('organization_id', organizationId)
    .maybeSingle();
  if (!doc || doc.doc_type !== 'website') throw new Error('المصدر غير موجود');
  await supabase.from('knowledge_chunks').delete().eq('document_id', doc.id);
  await supabase.from('knowledge_documents').delete().eq('id', doc.id).eq('organization_id', organizationId);
  invalidateKnowledge(organizationId, doc.agent_id || null);
  return { deleted: true, id: doc.id };
}

/** قائمة مصادر المواقع المحفوظة للشركة. */
export async function listWebsiteSources(organizationId) {
  const { data, error } = await supabase
    .from('knowledge_documents')
    // storage_path يحمل الرابط دائمًا (يكتبه الاستيراد) — لا نعتمد على source_url كي يعمل قبل migration 0014
    .select('id, title, storage_path, agent_id, created_at')
    .eq('organization_id', organizationId)
    .eq('doc_type', 'website')
    .order('created_at', { ascending: false });
  if (error) throw new Error('تعذر قراءة مصادر المواقع: ' + error.message);
  return (data || []).map((doc) => ({
    id: doc.id,
    title: doc.title || 'صفحة موقع',
    url: doc.source_url || doc.storage_path || '',
    agent_id: doc.agent_id || null,
    created_at: doc.created_at,
  }));
}

/** يبطل كاش المعرفة بعد أي حفظ — وإلا أعاد المحرك النسخة القديمة لدقيقة كاملة. */
export function invalidateKnowledge(organizationId, agentId = null) {
  knowledgeCache.delete(`org:${organizationId || 'none'}:agent:${agentId || 'all'}`);
}

/** يبطل كاش كل معرفة/مسارات الشركة (كل الوكلاء) — يُستخدم بعد تغيير مسارات العمل. */
export function invalidateOrgKnowledge(organizationId) {
  const prefix = `org:${organizationId || 'none'}:`;
  for (const key of knowledgeCache.keys()) {
    if (key.startsWith(prefix)) knowledgeCache.delete(key);
  }
}

/** كاش قصير المدى (60 ثانية) — المعرفة تُقرأ في كل مكالمة وهذه يوفر 3 استعلامات للجلسة. */
const knowledgeCache = new Map();
const KNOWLEDGE_TTL_MS = 60_000;
const KNOWLEDGE_MAX_KEYS = 200;

export async function loadKnowledge(organizationId, agentId) {
  const key = `org:${organizationId || 'none'}:agent:${agentId || 'all'}`;
  const hit = knowledgeCache.get(key);
  if (hit && Date.now() - hit.at < KNOWLEDGE_TTL_MS) return hit.value;
  if (knowledgeCache.size >= KNOWLEDGE_MAX_KEYS) {
    const oldest = knowledgeCache.keys().next().value;
    knowledgeCache.delete(oldest);
  }
  const value = await loadKnowledgeInner(organizationId, agentId);
  knowledgeCache.set(key, { value, at: Date.now() });
  return value;
}

export default { loadKnowledge, saveKnowledge, invalidateKnowledge, PROFILE_FIELDS, importWebsiteKnowledge, deleteWebsiteKnowledge, listWebsiteSources };
