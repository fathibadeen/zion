import supabase from '../db-client.js';
import { withAdmin, adminAudit, AdminApiError } from '../../engine/admin-auth.js';

const WRITE_ROLES = ['super_admin', 'admin', 'support_agent'];
const STATUSES = ['open', 'in_progress', 'waiting', 'resolved', 'closed'];
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];

export default withAdmin(WRITE_ROLES, async (req, res, { staff }) => {
  const q = req.query || {};

  if (req.method === 'GET' && q.id) {
    const { data: ticket } = await supabase.from('support_tickets').select('*').eq('id', q.id).maybeSingle();
    if (!ticket) throw new AdminApiError(404, 'التذكرة غير موجودة');
    const [org, assignee] = await Promise.all([
      supabase.from('organizations').select('id, name').eq('id', ticket.organization_id).maybeSingle(),
      ticket.assigned_staff_id ? supabase.from('platform_staff').select('id, full_name, email').eq('id', ticket.assigned_staff_id).maybeSingle() : { data: null },
    ]);
    return res.status(200).json({ ...ticket, organization: org.data || null, assignee: assignee.data || null });
  }

  if (req.method === 'GET') {
    const page = Math.max(1, parseInt(q.page || '1', 10));
    let query = supabase.from('support_tickets').select('*', { count: 'exact' }).order('created_at', { ascending: false }).range((page - 1) * 20, page * 20);
    if (q.status) query = query.eq('status', q.status);
    if (q.priority) query = query.eq('priority', q.priority);
    if (q.organization_id) query = query.eq('organization_id', q.organization_id);
    if (q.search) query = query.or(`subject.ilike.%${q.search}%,number.ilike.%${q.search}%`);
    const { data, count, error } = await query;
    if (error) throw new AdminApiError(500, error.message);
    const orgIds = [...new Set((data || []).map((t) => t.organization_id).filter(Boolean))];
    const staffIds = [...new Set((data || []).map((t) => t.assigned_staff_id).filter(Boolean))];
    const [orgs, staffRows] = await Promise.all([
      orgIds.length ? supabase.from('organizations').select('id, name').in('id', orgIds) : { data: [] },
      staffIds.length ? supabase.from('platform_staff').select('id, full_name').in('id', staffIds) : { data: [] },
    ]);
    const orgMap = {}; for (const o of orgs.data || []) orgMap[o.id] = o.name;
    const staffMap = {}; for (const s of staffRows.data || []) staffMap[s.id] = s.full_name;
    const { data: counts } = await supabase.from('support_tickets').select('status');
    const byStatus = {};
    for (const t of counts || []) byStatus[t.status] = (byStatus[t.status] || 0) + 1;
    return res.status(200).json({
      tickets: (data || []).map((t) => ({
        ...t,
        organization_name: orgMap[t.organization_id] || '—',
        assignee_name: t.assigned_staff_id ? staffMap[t.assigned_staff_id] || '—' : null,
      })),
      total: count || 0,
      page,
      by_status: byStatus,
    });
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    if (!body.organization_id) throw new AdminApiError(400, 'الشركة مطلوبة');
    if (!body.subject || String(body.subject).trim().length < 3) throw new AdminApiError(400, 'عنوان المشكلة مطلوب');
    const number = `TKT-${Date.now().toString(36).toUpperCase()}`;
    const { data, error } = await supabase
      .from('support_tickets')
      .insert({
        number,
        organization_id: body.organization_id,
        type: body.type || 'general',
        priority: PRIORITIES.includes(body.priority) ? body.priority : 'normal',
        status: 'open',
        subject: String(body.subject).trim(),
        description: body.description ? String(body.description) : null,
        assigned_staff_id: body.assigned_staff_id || staff.id,
      })
      .select()
      .single();
    if (error) throw new AdminApiError(500, 'تعذر إنشاء التذكرة: ' + error.message);
    await adminAudit(staff, 'ticket.created', 'support_ticket', data.id, { number, organization_id: body.organization_id });
    return res.status(201).json(data);
  }

  const id = q.id || (req.body && req.body.id);
  const body = req.body || {};
  if (!id) throw new AdminApiError(400, 'معرّف التذكرة مطلوب');

  if (req.method === 'PUT') {
    const patch = {};
    if (body.status && STATUSES.includes(body.status)) {
      patch.status = body.status;
      patch.updated_at = new Date().toISOString();
      if (body.status === 'resolved' || body.status === 'closed') patch.resolved_at = new Date().toISOString();
    }
    if (body.priority && PRIORITIES.includes(body.priority)) patch.priority = body.priority;
    if (body.assigned_staff_id !== undefined) patch.assigned_staff_id = body.assigned_staff_id || null;
    if (body.response) patch.response = String(body.response);
    const { data, error } = await supabase.from('support_tickets').update(patch).eq('id', id).select().single();
    if (error || !data) throw new AdminApiError(500, 'تعذر تحديث التذكرة');
    await adminAudit(staff, 'ticket.updated', 'support_ticket', id, patch);
    return res.status(200).json(data);
  }

  return res.status(405).json({ error: 'الطريقة غير مدعومة' });
});
