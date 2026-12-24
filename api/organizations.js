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
    if (membership.role !== 'owner' && membership.role !== 'admin') {
      throw new ApiError(403, 'تعديل بيانات الشركة يتطلب صلاحية مالك أو مسؤول');
    }
    const { name, business_type, status } = req.body || {};
    const patch = {};
    if (name !== undefined) {
      const clean = String(name).trim();
      if (clean.length < 2) throw new ApiError(400, 'اسم الشركة مطلوب (حرفان على الأقل)');
      patch.name = clean;
    }
    if (business_type !== undefined) patch.business_type = business_type ? String(business_type).trim() : null;
    if (status !== undefined) {
      // تعليق الشركة أو إعادة تنشيطها قرار مالك فقط — لا يُسمح به لعضو أو مسؤول
      if (membership.role !== 'owner') throw new ApiError(403, 'تغيير حالة الشركة متاح للمالك فقط');
      if (!['active', 'suspended'].includes(status)) throw new ApiError(400, 'حالة الشركة غير صحيحة');
      patch.status = status;
    }
    if (Object.keys(patch).length === 0) throw new ApiError(400, 'لا توجد حقول للتحديث');
    const { data, error } = await supabase.from('organizations').update(patch).eq('id', organizationId).select().single();
    if (error) throw new ApiError(500, 'تعذر تحديث الشركة: ' + error.message);
    await audit(organizationId, authUser, 'organization.updated', 'organization', organizationId, patch);
    return res.status(200).json(data);
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
