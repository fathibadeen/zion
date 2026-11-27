import { withApi, requireUser, ensureUserRow, ApiError, audit } from '../engine/api-helpers.js';
import supabase from './db-client.js';
import { createOrganizationForUser } from '../engine/tenant.js';

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const userRow = await ensureUserRow(authUser);

  if (req.method === 'GET') {
    const { data: members, error } = await supabase
      .from('organization_members')
      .select('id, role, status, organization_id, organizations!organization_members_organization_id_fkey(id, name, slug, status, business_type, plan, created_at)')
      .or(`auth_user_id.eq.${authUser.id},invited_email.eq.${authUser.email || 'none@none'}`);
    if (error) throw new ApiError(500, 'تعذر تحميل الشركات: ' + error.message);
    const organizations = (members || []).map((m) => ({
      id: m.organizations && m.organizations.id,
      name: m.organizations && m.organizations.name,
      slug: m.organizations && m.organizations.slug,
      status: m.organizations && m.organizations.status,
      business_type: m.organizations && m.organizations.business_type,
      plan: m.organizations && m.organizations.plan,
      created_at: m.organizations && m.organizations.created_at,
      role: m.role,
      membership_status: m.status,
    })).filter((o) => o.id);
    return res.status(200).json({
      user: {
        id: userRow.id,
        auth_user_id: authUser.id,
        email: authUser.email,
        full_name: userRow.full_name,
        avatar_url: userRow.avatar_url,
        locale: userRow.locale,
      },
      organizations,
    });
  }

  if (req.method === 'POST') {
    const { organization_name, business_type } = req.body || {};
    if (!organization_name || String(organization_name).trim().length < 2) {
      throw new ApiError(400, 'اسم الشركة مطلوب (حرفان على الأقل)');
    }
    const org = await createOrganizationForUser({ authUser, userRowId: userRow.id, name: organization_name, businessType: business_type });
    return res.status(201).json({ organization: org });
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
