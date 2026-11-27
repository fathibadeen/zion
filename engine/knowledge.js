/**
 * معرفة الشركة (V1): معلومات الشركة + الأسئلة الشائعة.
 * البنية جاهزة لاستيعاب رفع PDF/Word و RAG المتقدم لاحقاً:
 * knowledge_documents (مصدر الملف) + knowledge_chunks (المقاطع + حالة الـ embedding).
 */
import supabase from '../api/db-client.js';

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

  let docsQuery = supabase
    .from('knowledge_documents')
    .select('*')
    .eq('organization_id', organizationId)
    .in('doc_type', ['company_profile', 'faq'])
    .eq('status', 'ready');
  if (agentId) {
    docsQuery = docsQuery.or(`agent_id.is.null,agent_id.eq.${agentId}`);
  }
  const { data: docs } = await docsQuery;
  const documents = docs || [];
  if (!documents.length) {
    return { organization: org || null, profile: { company_name: org ? org.name : '' }, faqs: [], documents: [] };
  }

  const { data: chunks } = await supabase
    .from('knowledge_chunks')
    .select('*')
    .in('document_id', documents.map((d) => d.id))
    .order('chunk_index', { ascending: true });
  const chunkRows = chunks || [];

  const profileDoc = documents.find((d) => d.doc_type === 'company_profile');
  const profile = { company_name: org ? org.name : '' };
  if (profileDoc) {
    for (const chunk of chunkRows.filter((c) => c.document_id === profileDoc.id)) {
      if (PROFILE_FIELDS.includes(chunk.question)) {
        profile[chunk.question] = chunk.answer || '';
      }
    }
  }

  const faqDoc = documents.find((d) => d.doc_type === 'faq');
  const faqs = faqDoc
    ? chunkRows.filter((c) => c.document_id === faqDoc.id).map((c) => ({ id: c.id, question: c.question, answer: c.answer, keywords: c.keywords }))
    : [];

  return { organization: org, profile, faqs, documents };
}

/**
 * حفظ معرفة الشركة (يستبدل المصدر اليدوي بالكامل — مصدر الملفات يبقى مستقبلاً).
 */
export async function saveKnowledge({ organizationId, agentId = null, profile = {}, faqs = [] }) {
  const { data: manualDocs } = await supabase
    .from('knowledge_documents')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('source', 'manual');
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
  if (!docsToInsert.length) return { saved: true, documents: [] };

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
    if (chunkError) throw new Error('تعذر حفظ محتوى المعرفة: ' + chunkError.message);
  }
  return { saved: true, documents: insertedDocs };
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

export default { loadKnowledge, saveKnowledge, PROFILE_FIELDS };
