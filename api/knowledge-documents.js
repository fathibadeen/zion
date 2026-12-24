/**
 * Knowledge Documents API — رفع الملفات النصية كمصدر معرفة (RAG).
 *  GET    : قائمة المستندات المرفوعة + حالة مزود التضمين
 *  POST   : رفع مستند نصي (text أو content_base64) → تقسيم + تضمين + حفظ
 *  DELETE : حذف مستند ومقاطعه
 * الملفات المدعومة: النصوص (txt, md, csv, json, html). ملفات PDF/Word تحتاج
 * استخراج نص خارجي — نرفضها برسالة واضحة بدل تخزين محتوى غير مقروء.
 */
import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';
import {
  saveDocumentKnowledge, listDocumentKnowledge, deleteDocumentKnowledge, getEmbeddingProvider,
} from '../engine/rag.js';

const TEXT_EXTENSIONS = /\.(txt|md|markdown|csv|tsv|json|html?|xml|log|rtf)$/i;
const MAX_TEXT_CHARS = 400_000;

function decodeUpload(body = {}) {
  const filename = String(body.filename || body.title || 'document.txt').trim().slice(0, 200);
  const mimeType = String(body.mime_type || 'text/plain').slice(0, 100);
  if (body.content_base64) {
    if (!TEXT_EXTENSIONS.test(filename) && !/^text\//i.test(mimeType)) {
      throw new ApiError(400, 'هذا النوع غير مدعوم للاستخراج المباشر — ارفع ملفاً نصياً (txt, md, csv, json) أو ألصق النص');
    }
    let buffer;
    try { buffer = Buffer.from(String(body.content_base64), 'base64'); } catch { throw new ApiError(400, 'محتوى الملف غير صالح'); }
    if (buffer.includes(0)) throw new ApiError(400, 'الملف يبدو ثنائياً (PDF/Word/صورة) — حوّله إلى نص أو ألصق المحتوى');
    return { filename, mimeType, text: buffer.toString('utf8') };
  }
  const text = String(body.text || '').trim();
  if (!text) throw new ApiError(400, 'ألصق نص المستند أو ارفع ملفاً نصياً');
  return { filename, mimeType, text };
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);

  if (req.method === 'GET') {
    await requireMembership(authUser, organizationId);
    const documents = await listDocumentKnowledge(organizationId);
    const provider = await getEmbeddingProvider();
    return res.status(200).json({
      documents,
      embedding_configured: Boolean(provider),
      embedding_model: provider ? provider.model : null,
      supported: 'txt, md, csv, json, html',
    });
  }

  const membership = await requireMembership(authUser, organizationId);
  if (membership.role !== 'owner' && membership.role !== 'admin') {
    throw new ApiError(403, 'إدارة مستندات المعرفة تتطلب صلاحية مالك أو مسؤول');
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    const { filename, mimeType, text } = decodeUpload(body);
    if (text.length > MAX_TEXT_CHARS) throw new ApiError(413, 'النص أكبر من الحد المسموح (400 ألف حرف)');
    let saved;
    try {
      saved = await saveDocumentKnowledge({
        organizationId,
        agentId: body.agent_id || null,
        title: body.title || filename,
        filename,
        mimeType,
        text,
      });
    } catch (err) {
      throw new ApiError(400, err.message || 'تعذر حفظ المستند');
    }
    await audit(organizationId, authUser, 'knowledge.document_uploaded', 'knowledge_document', saved.id, {
      filename, chunks: saved.chunks, embedded: saved.embedded,
    });
    return res.status(201).json({ document: saved });
  }

  if (req.method === 'DELETE') {
    const id = req.query.id || (req.body && req.body.id);
    if (!id) throw new ApiError(400, 'معرّف المستند مطلوب');
    try {
      await deleteDocumentKnowledge({ organizationId, documentId: id });
    } catch (err) {
      throw new ApiError(404, err.message || 'المستند غير موجود');
    }
    await audit(organizationId, authUser, 'knowledge.document_deleted', 'knowledge_document', id, null);
    return res.status(200).json({ ok: true });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
