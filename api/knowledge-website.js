/**
 * معرفة من موقع إلكتروني أو رابط.
 *
 * GET    /api/knowledge-website            → قائمة المصادر المحفوظة
 * POST   /api/knowledge-website { url }    → جلب الصفحة وحفظ محتواها كمعرفة
 * DELETE /api/knowledge-website?id=<uuid>  → حذف مصدر ومقاطعه
 *
 * الأمان: يتطلب تسجيل دخول وعضوية في الشركة ودوراً أعلى من عضو، ويحدّ الطلبات
 * (الجلب الخارجي مكلف)، ويمنع الروابط الداخلية (SSRF).
 */
import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';
import { fetchPageText, chunkText } from '../engine/web-knowledge.js';
import { importWebsiteKnowledge, deleteWebsiteKnowledge, listWebsiteSources } from '../engine/knowledge.js';
import { enforceRateLimit } from '../engine/api-rate-limit.js';

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  const membership = await requireMembership(authUser, organizationId);
  const canEdit = membership.role !== 'member';

  if (req.method === 'GET') {
    const sources = await listWebsiteSources(organizationId);
    return res.status(200).json({ sources });
  }

  if (!canEdit) throw new ApiError(403, 'تعديل المعرفة يتطلب صلاحية أعلى');

  if (req.method === 'POST') {
    enforceRateLimit(req, { scope: 'knowledge-import', limit: 10, windowMs: 60_000, identity: `org:${organizationId}` });
    const url = (req.body && req.body.url) || '';
    const agentId = (req.body && req.body.agent_id) || null;

    const page = await fetchPageText(url);
    const chunks = chunkText(page.text);
    if (!chunks.length) throw new ApiError(422, 'لم أجد نصاً قابلاً للحفظ في هذه الصفحة');

    const saved = await importWebsiteKnowledge({
      organizationId,
      agentId,
      url: page.url,
      title: page.title,
      chunks,
    });
    await audit(organizationId, authUser, 'knowledge.website_imported', 'knowledge_document', saved.id, { url: page.url, chunks: saved.chunks });
    return res.status(201).json({ source: saved, chars: page.chars, description: page.description });
  }

  if (req.method === 'DELETE') {
    const id = (req.query && req.query.id) || (req.body && req.body.id) || '';
    const result = await deleteWebsiteKnowledge({ organizationId, documentId: id });
    await audit(organizationId, authUser, 'knowledge.website_deleted', 'knowledge_document', result.id, {});
    return res.status(200).json(result);
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
