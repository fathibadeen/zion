import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';
import { loadKnowledge, saveKnowledge, PROFILE_FIELDS } from '../engine/knowledge.js';

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);

  if (req.method === 'GET') {
    await requireMembership(authUser, organizationId);
    const knowledge = await loadKnowledge(organizationId, req.query.agent_id || null);
    return res.status(200).json({ ...knowledge, profile_fields: PROFILE_FIELDS });
  }

  const membership = await requireMembership(authUser, organizationId);
  if (membership.role === 'member') throw new ApiError(403, 'تعديل المعرفة يتطلب صلاحية أعلى');

  if (req.method === 'PUT') {
    const body = req.body || {};
    const current = await loadKnowledge(organizationId, body.agent_id || null);
    const profile = { ...current.profile, ...(body.profile || {}) };
    const faqs = Array.isArray(body.faqs) ? body.faqs : current.faqs;
    await saveKnowledge({ organizationId, agentId: body.agent_id || null, profile, faqs });
    await audit(organizationId, authUser, 'knowledge.updated', 'knowledge', organizationId, { fields: Object.keys(body.profile || {}) });
    const knowledge = await loadKnowledge(organizationId, body.agent_id || null);
    return res.status(200).json(knowledge);
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
