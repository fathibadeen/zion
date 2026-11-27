import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';
import supabase from './db-client.js';

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);

  if (req.method === 'GET') {
    const { data: members } = await supabase
      .from('organization_members')
      .select('id, role, status, organization_id, organizations!organization_members_organization_id_fkey(id, name, slug, status, business_type, plan, created_at)')
      .or(`auth_user_id.eq.${authUser.id},invited_email.eq.${authUser.email || 'none@none'}`);
    return res.status(200).json({ organizations: (members || []).map((m) => m.organizations).filter(Boolean) });
  }

  const organizationId = getOrgId(req);
  const membership = await requireMembership(authUser, organizationId);

  if (req.method === 'PUT') {
    const { name, business_type, status } = req.body || {};
    const patch = {};
    if (name) patch.name = String(name).trim();
    if (business_type) patch.business_type = business_type;
    if (status && ['active', 'suspended'].includes(status)) patch.status = status;
    const { data, error } = await supabase.from('organizations').update(patch).eq('id', organizationId).select().single();
    if (error) throw new ApiError(500, 'تعذر تحديث الشركة: ' + error.message);
    await audit(organizationId, authUser, 'organization.updated', 'organization', organizationId, patch);
    return res.status(200).json(data);
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
