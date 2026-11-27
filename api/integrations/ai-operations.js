/**
 * AI Operations API — العمليات الذكية فوق التكاملات:
 *  POST ?action=run          : تعليم طبيعي → خطة (محرك التخطيط القائم) → تنفيذ ببواباته
 *  POST ?action=delayed      : «أي الشحنات المتأخرة؟» — من السجلات المتزامنة فعلياً
 *  POST ?action=external_update: طلب تحديث سجل خارجي (حساس → موافقة بشرية)
 *  GET  ?action=plans        : خطط العمليات الناتجة من الأحداث/الطلبات
 */
import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../../engine/api-helpers.js';
import supabase from '../db-client.js';
import { runAiOperation, findDelayedShipments, requestExternalUpdate } from '../../engine/integrations/ai-operations.js';

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);
  const action = req.query.action;

  if (req.method === 'POST') {
    const body = req.body || {};

    /* تعليم → خطة → تنفيذ (محركات قائمة بلا إعادة بناء) */
    if (action === 'run') {
      const instruction = String(body.instruction || '').trim();
      if (!instruction) throw new ApiError(400, 'اكتب التعليم');
      const out = await runAiOperation({
        supabase, organizationId, instruction,
        channel: body.channel || 'webhook', userEmail: authUser.email || 'ai-operations@sawti',
        dryRun: Boolean(body.dry_run),
      });
      return res.status(out.ok ? 200 : 200).json(out);
    }

    /* استعلام ذكي عن الشحنات المتأخرة — بيانات حقيقية متزامنة */
    if (action === 'delayed') {
      const out = await findDelayedShipments(supabase, {
        organizationId, hoursThreshold: Number(body.hours_threshold) || 0,
      });
      return res.status(200).json(out);
    }

    /* تحديث سجل خارجي مصرّح — حساس: يتطلب موافقة بشرية قبل الإرسال */
    if (action === 'external_update') {
      const { patch } = body;
      const connectionId = body.connection_id;
      const externalId = body.external_id;
      if (!connectionId || !externalId) throw new ApiError(400, 'connection_id و external_id مطلوبان');
      const out = await requestExternalUpdate({
        supabase, organizationId, connectionId, externalId, patch: patch || {},
        userEmail: authUser.email,
      });
      return res.status(out.ok ? 200 : out.code === 'record_not_found' ? 404 : 403).json(out);
    }

    return res.status(400).json({ error: 'إجراء غير معروف' });
  }

  if (req.method === 'GET') {
    if (action === 'plans') {
      const { data } = await supabase.from('operation_plans').select('*')
        .eq('organization_id', organizationId)
        .order('created_at', { ascending: false }).limit(20);
      return res.status(200).json({ plans: data || [] });
    }
    return res.status(400).json({ error: 'إجراء غير معروف' });
  }

  return res.status(405).json({ error: 'Method not allowed' });
});
