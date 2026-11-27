/**
 * Developer Portal API — بيانات البوابة: Overview/Webhooks/Explorer/Logs/Usage.
 * كل شيء من مصادر فعلية (api_keys, developer_webhooks, developer_api_logs, usage_records).
 * لا نجاحات محاكاة: Explorer يرسل طلباً فعلياً، والتسليم يحفظ نتيجته الحقيقية.
 */
import crypto from 'node:crypto';
import supabase from './db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, audit, ApiError } from '../engine/api-helpers.js';
import { encryptSecret, maskSecret, decryptSecret } from '../engine/admin-auth.js';

async function getDevAccess(authUser, organizationId, membership) {
  const { data } = await supabase
    .from('developer_access')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('auth_user_id', authUser.id)
    .maybeSingle();
  if (data) return data;
  if (membership.role === 'owner') {
    return { can_view_docs: true, can_manage_keys: true, can_manage_webhooks: true, can_use_explorer: true, environment: 'production' };
  }
  return null;
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  const membership = await requireMembership(authUser, organizationId);
  const access = await getDevAccess(authUser, organizationId, membership);
  if (!access) throw new ApiError(403, 'لا تملك صلاحية بوابة المطورين — اطلبها من مالك الشركة');
  const q = req.query || {};
  const section = q.section || 'overview';
  const environment = access.environment || 'production';

  /* ------------------------------ Overview ------------------------------ */
  if (section === 'overview') {
    const since = new Date(); since.setDate(since.getDate() - 30);
    const [{ data: keys }, { data: logs }, { data: webhooks }, { data: usage }] = await Promise.all([
      supabase.from('api_keys').select('id, name, status, request_count, last_used_at, created_at').eq('organization_id', organizationId),
      supabase.from('developer_api_logs').select('id, endpoint, status_code, duration_ms, error, created_at, request_id').eq('organization_id', organizationId).gte('created_at', since.toISOString()).order('created_at', { ascending: false }).limit(200),
      supabase.from('developer_webhooks').select('*').eq('organization_id', organizationId),
      supabase.from('usage_records').select('usage_type, quantity, estimated_cost, created_at').eq('organization_id', organizationId).gte('created_at', since.toISOString()),
    ]);
    const totalRequests = (logs || []).length;
    const successRate = totalRequests ? Math.round(((logs || []).filter((l) => l.status_code && l.status_code < 400).length / totalRequests) * 100) : null;
    const avgMs = totalRequests ? Math.round((logs || []).reduce((s, l) => s + (l.duration_ms || 0), 0) / totalRequests) : null;
    // حجم الطلبات آخر 14 يوماً
    const byDay = {};
    for (const l of logs || []) {
      const d = new Date(l.created_at); const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      byDay[k] = (byDay[k] || 0) + 1;
    }
    return res.status(200).json({
      environment,
      keys_count: (keys || []).length,
      active_keys: (keys || []).filter((k) => k.status === 'active').length,
      total_requests: totalRequests,
      success_rate: successRate,
      avg_latency_ms: avgMs,
      requests_by_day: Object.keys(byDay).sort().slice(-14).map((k) => ({ date: k, count: byDay[k] })),
      recent_activity: (logs || []).slice(0, 10),
      webhooks: (webhooks || []).map((w) => ({
        id: w.id, url: w.url, status: w.status, events: w.events || [],
        last_delivery_status: w.last_delivery_status, last_delivery_at: w.last_delivery_at,
        delivery_count: w.delivery_count || 0, failure_count: w.failure_count || 0,
      })),
      api_cost: (usage || []).reduce((s, u) => s + (u.estimated_cost || 0), 0),
      capabilities: {
        api_keys: true, webhooks: true, api_explorer: true, api_logs: true, sdk_downloads: false,
        sandbox: false, // لا بيئة اختبار منفصلة في البنية الحالية
      },
      capabilities_note: 'Sandbox وSDK Downloads غير متوفرين في البنية الحالية — معروضون كغير متوفرين لا كمعطلين.',
    });
  }

  /* ------------------------------ Webhooks ------------------------------ */
  if (section === 'webhooks') {
    if (req.method === 'GET') {
      const { data } = await supabase.from('developer_webhooks').select('*').eq('organization_id', organizationId).order('created_at');
      return res.status(200).json({
        webhooks: (data || []).map((w) => ({ ...w, secret_encrypted: undefined, secret_masked: maskSecret(w.secret_encrypted) })),
        supported_events: [
          { event: 'call.started', implemented: true, note: 'عند بدء مكالمة' },
          { event: 'call.ended', implemented: true, note: 'عند إنهاء مكالمة مع النتيجة' },
          { event: 'whatsapp.message.received', implemented: true, note: 'رسالة واردة' },
          { event: 'whatsapp.message.sent', implemented: true, note: 'رد صادر' },
          { event: 'agent.published', implemented: true, note: 'نشر إصدار وكيل' },
          { event: 'extension.operation.created', implemented: true, note: 'عملية إضافة (حجز/شكوى/تذكرة…)' },
        ],
        signing: { implemented: true, algorithm: 'HMAC-SHA256', header: 'X-Sawti-Signature', note: 'يُولّد سر التوقيع عند الإنشاء ويظهر مرة واحدة' },
        can_manage: access.can_manage_webhooks !== false || membership.role === 'owner',
      });
    }
    if (req.method === 'POST') {
      if (!(access.can_manage_webhooks || membership.role === 'owner')) throw new ApiError(403, 'إدارة Webhooks تتطلب صلاحية');
      const body = req.body || {};
      if (body.action === 'create') {
        const url = String(body.url || '').trim();
        if (!/^https?:\/\/.+/.test(url)) throw new ApiError(400, 'رابط Webhook غير صحيح (https مطلوب)');
        const events = Array.isArray(body.events) ? body.events : [];
        if (events.length === 0) throw new ApiError(400, 'اختر حدثاً واحداً على الأقل');
        const secret = 'whsec_' + crypto.randomBytes(24).toString('hex');
        const { data, error } = await supabase
          .from('developer_webhooks')
          .insert({ organization_id: organizationId, url, events, secret_encrypted: encryptSecret(secret), status: 'active' })
          .select()
          .single();
        if (error) throw new ApiError(500, error.message);
        await audit(organizationId, authUser, 'webhook.created', 'developer_webhooks', data.id, { url, events });
        return res.status(201).json({ webhook: { ...data, secret_encrypted: undefined }, secret, note: 'سر التوقيع يظهر مرة واحدة فقط — احفظه الآن' });
      }
      if (body.action === 'test') {
        const id = body.id;
        const { data: hook } = await supabase.from('developer_webhooks').select('*').eq('id', id).eq('organization_id', organizationId).maybeSingle();
        if (!hook) throw new ApiError(404, 'Webhook غير موجود');
        const started = Date.now();
        const payload = { event: 'test.ping', timestamp: new Date().toISOString(), organization_id: organizationId };
        let statusCode = null; let error = null;
        try {
          const resp = await fetch(hook.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Sawti-Signature': 'test' },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(8000),
          });
          statusCode = resp.status;
        } catch (err) {
          error = String(err.message || err).slice(0, 160);
        }
        const ok = statusCode != null && statusCode >= 200 && statusCode < 300;
        await supabase.from('developer_webhooks').update({
          last_delivery_status: ok ? 'success' : 'failed',
          last_delivery_at: new Date().toISOString(),
          delivery_count: (hook.delivery_count || 0) + 1,
          failure_count: ok ? hook.failure_count || 0 : (hook.failure_count || 0) + 1,
        }).eq('id', id);
        return res.status(200).json({ ok, status_code: statusCode, latency_ms: Date.now() - started, error, note: ok ? 'تم استلام الحدث التجريبي' : 'فشل التسليم — تحقق من الرابط' });
      }
      if (body.action === 'delete') {
        await supabase.from('developer_webhooks').delete().eq('id', body.id).eq('organization_id', organizationId);
        await audit(organizationId, authUser, 'webhook.deleted', 'developer_webhooks', body.id, null);
        return res.status(200).json({ ok: true });
      }
    }
  }

  /* ------------------------------ API Logs ------------------------------ */
  if (section === 'logs' && req.method === 'GET') {
    const page = Math.max(1, parseInt(q.page || '1', 10));
    let query = supabase.from('developer_api_logs').select('*', { count: 'exact' }).eq('organization_id', organizationId).order('created_at', { ascending: false }).range((page - 1) * 25, page * 25 - 1);
    if (q.status) query = query.eq('status_code', parseInt(q.status, 10));
    if (q.error_only === 'true') query = query.not('error', 'is', null);
    if (q.endpoint) query = query.ilike('endpoint', `%${q.endpoint}%`);
    const { data, count } = await query;
    const { data: keys } = await supabase.from('api_keys').select('id, name').eq('organization_id', organizationId);
    const keyMap = {}; for (const k of keys || []) keyMap[k.id] = k.name;
    return res.status(200).json({
      logs: (data || []).map((l) => ({ ...l, key_name: l.api_key_id ? keyMap[l.api_key_id] || '—' : 'بوابة المطورين' })),
      total: count || 0, page,
    });
  }

  /* ------------------------------ API Explorer ------------------------------ */
  if (section === 'explorer' && req.method === 'POST') {
    if (access.can_use_explorer === false) throw new ApiError(403, 'استخدام المستكشف غير مسموح لحسابك');
    const body = req.body || {};
    const allowed = [
      { method: 'GET', path: '/api/agents', scopes: 'read' },
      { method: 'GET', path: '/api/calls', scopes: 'read' },
      { method: 'GET', path: '/api/usage-ledger', scopes: 'read' },
      { method: 'GET', path: '/api/knowledge', scopes: 'read' },
      { method: 'GET', path: '/api/engine/status', scopes: 'read' },
      { method: 'POST', path: '/api/engine/session', scopes: 'mutation' },
      { method: 'POST', path: '/api/voices', scopes: 'mutation' },
      { method: 'GET', path: '/api/extension-workspace', scopes: 'read' },
    ];
    const method = String(body.method || 'GET').toUpperCase();
    const path = String(body.path || '');
    const match = allowed.find((e) => e.method === method && e.path === path);
    if (!match) throw new ApiError(400, `المسار غير مسموح في المستكشف — المتاح: ${allowed.map((a) => a.method + ' ' + a.path).join(' · ')}`);
    if (match.scopes === 'mutation' && !(access.can_manage_keys || membership.role === 'owner')) {
      throw new ApiError(403, 'طلبات التعديل في المستكشف تتطلب صلاحية أعلى');
    }
    const requestId = 'req_' + crypto.randomBytes(8).toString('hex');
    const started = Date.now();
    const base = `https://${req.headers.host}`;
    const url = `${base}${path}${path.includes('?') ? '&' : '?'}organization_id=${organizationId}`;
    let statusCode = null; let respBody = null; let error = null;
    try {
      const token = (req.headers.authorization || '').replace('Bearer ', '');
      const resp = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Request-Id': requestId },
        body: method === 'POST' ? JSON.stringify(body.body || {}) : undefined,
        signal: AbortSignal.timeout(20000),
      });
      statusCode = resp.status;
      respBody = await resp.json().catch(() => ({}));
    } catch (err) {
      error = String(err.message || err).slice(0, 200);
    }
    const durationMs = Date.now() - started;
    await supabase.from('developer_api_logs').insert({
      organization_id: organizationId,
      api_key_id: null,
      endpoint: path,
      method,
      status_code: statusCode,
      duration_ms: durationMs,
      request_id: requestId,
      error,
      environment,
    });
    return res.status(200).json({ ok: statusCode != null && statusCode < 400, status_code: statusCode, duration_ms: durationMs, request_id: requestId, response: respBody, error });
  }

  /* ------------------------------ Usage & Limits ------------------------------ */
  if (section === 'usage' && req.method === 'GET') {
    const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0, 0, 0, 0);
    const [{ data: usage }, { data: keys }, { data: logs }, { data: webhooks }] = await Promise.all([
      supabase.from('usage_records').select('usage_type, quantity, estimated_cost').eq('organization_id', organizationId).gte('created_at', monthStart.toISOString()),
      supabase.from('api_keys').select('id, status, rate_limit_per_min, request_count').eq('organization_id', organizationId),
      supabase.from('developer_api_logs').select('id').eq('organization_id', organizationId).gte('created_at', monthStart.toISOString()),
      supabase.from('developer_webhooks').select('delivery_count, failure_count').eq('organization_id', organizationId),
    ]);
    const byType = {};
    for (const u of usage || []) {
      if (!byType[u.usage_type]) byType[u.usage_type] = { quantity: 0, cost: 0 };
      byType[u.usage_type].quantity += u.quantity || 0;
      byType[u.usage_type].cost += u.estimated_cost || 0;
    }
    return res.status(200).json({
      month: monthStart.toISOString().slice(0, 7),
      api_requests: (logs || []).length,
      usage_by_type: Object.keys(byType).map((k) => ({ usage_type: k, quantity: Number(byType[k].quantity.toFixed(2)), cost: Number(byType[k].cost.toFixed(4)) })),
      total_cost: Number((usage || []).reduce((s, u) => s + (u.estimated_cost || 0), 0).toFixed(4)),
      rate_limits: { per_key_per_minute: (keys || [])[0]?.rate_limit_per_min || 60, keys_count: (keys || []).length },
      webhook_deliveries: (webhooks || []).reduce((s, w) => s + (w.delivery_count || 0), 0),
      webhook_failures: (webhooks || []).reduce((s, w) => s + (w.failure_count || 0), 0),
      plan_data_note: 'بيانات الباقة تُعرض من اشتراك الشركة في لوحة الإدارة',
    });
  }

  return res.status(404).json({ error: 'قسم غير معروف' });
});
