/**
 * Logistics API — مساحة عمل اللوجستيات (ZION) + مصدر بيانات الشحن.
 * Multi-tenant: كل استعلام مشروط بالمنظمة + عضوية المستخدم.
 * لا يُخزن أي سر هنا — الاتصالات تُدار من Integration Hub الحالي.
 */
import supabase from './db-client.js';
import { randomUUID } from 'crypto';
import { applyCors } from '../engine/cors.js';
import { enforceRateLimit } from '../engine/api-rate-limit.js';
import { authServiceUnavailable } from '../engine/api-helpers.js';
import {
  SHIPMENT_FIELDS, MAPPING_HINTS, autoSuggestMapping, DEFAULT_POLICIES, POLICY_LABELS,
  shipmentStatusInfo, getLogisticsSettings, searchShipments,
} from '../engine/logistics/core.js';

export default async function handler(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).end();

  try {
    enforceRateLimit(req, { scope: 'logistics', limit: 300, windowMs: 60_000 });
    const token = req.headers.authorization?.replace('Bearer ', '');
    if (!token) return res.status(401).json({ error: 'يجب تسجيل الدخول' });
    const { data: { user }, error: authErr } = await supabase.auth.getUser(token).catch((e) => ({ data: { user: null }, error: e }));
    if (authErr && authServiceUnavailable(authErr)) return res.status(503).json({ error: 'تعذّر التحقق من الجلسة حالياً. أعد المحاولة بعد قليل.', code: 'db_unavailable', retryable: true });
    if (authErr || !user) return res.status(401).json({ error: 'جلسة غير صالحة' });
    const organizationId = req.query.organization_id || req.body?.organization_id;
    if (!organizationId) return res.status(400).json({ error: 'organization_id مطلوب' });
    const { data: member } = await supabase.from('organization_members')
      .select('id, role').or(`auth_user_id.eq.${user.id},invited_email.eq.${user.email || 'none@none'}`)
      .eq('organization_id', organizationId).maybeSingle();
    if (!member) return res.status(403).json({ error: 'لا تملك صلاحية على هذه الشركة' });

    const view = req.query.view || 'workspace';

    /* ═══ مساحة العمل: بيانات فعلية من ذاكرة المزامنة أو Empty State صادقة ═══ */
    if (req.method === 'GET' && view === 'workspace') {
      const settings = await getLogisticsSettings(supabase, organizationId);
      const { data: shipments } = await supabase.from('logistics_records')
        .select('id, external_id, data, synchronized_at').eq('organization_id', organizationId)
        .eq('entity_type', 'shipment').order('synchronized_at', { ascending: false }).limit(400);
      const { data: drivers } = await supabase.from('logistics_records')
        .select('id, external_id, data').eq('organization_id', organizationId).eq('entity_type', 'driver').limit(100);
      const { data: customers } = await supabase.from('logistics_records')
        .select('id, external_id, data').eq('organization_id', organizationId).eq('entity_type', 'customer').limit(200);
      const { data: logs } = await supabase.from('extension_logs')
        .select('action, result, created_at, detail, extension_code').eq('organization_id', organizationId)
        .in('extension_code', ['logistics', 'integration']).order('created_at', { ascending: false }).limit(30);
      const { data: approvals } = await supabase.from('extension_operations')
        .select('ref, status, subject, detail, created_at').eq('organization_id', organizationId)
        .eq('extension_code', 'logistics').eq('status', 'pending')
        .like('ref', 'APR-%').order('created_at', { ascending: false }).limit(20);

      const all = (shipments || []).map((r) => ({ external_id: r.external_id, ...(r.data || {}), synchronized_at: r.synchronized_at }));
      const bucketOf = (s) => shipmentStatusInfo(s.status).bucket;
      const kpis = {
        total: all.length,
        moving: all.filter((s) => bucketOf(s) === 'moving').length,
        delayed: all.filter((s) => shipmentStatusInfo(s.status).key === 'delayed').length,
        attention: all.filter((s) => bucketOf(s) === 'attention').length,
        delivered: all.filter((s) => bucketOf(s) === 'done').length,
      };
      const lastSync = (shipments || [])[0]?.synchronized_at || null;

      // حالة الاتصال — من بيانات الاتصال الفعلية لا الادعاء
      let connection = null;
      if (settings?.connection_id) {
        const { data: conn } = await supabase.from('integration_connections')
          .select('id, provider, name, status')
          .eq('id', settings.connection_id).eq('organization_id', organizationId).maybeSingle();
        connection = conn || null;
      }
      return res.status(200).json({
        settings,
        kpis,
        shipments: all.slice(0, 100),
        drivers: (drivers || []).map((r) => ({ external_id: r.external_id, ...(r.data || {}) })),
        customers: (customers || []).map((r) => ({ external_id: r.external_id, ...(r.data || {}) })),
        logs: logs || [],
        approvals: approvals || [],
        connection,
        data_source: {
          configured: !!settings?.connection_id,
          status: settings?.connection_id ? (connection ? (connection.status === 'connected' ? 'connected' : connection.status) : 'not_connected') : 'not_configured',
          last_read_at: settings?.last_read_at || lastSync || null,
          last_read_status: settings?.last_read_status || null,
          last_error: settings?.last_error || null,
          stale_notice: lastSync ? 'بيانات المصدر كما في آخر مزامنة/قراءة — قد لا تكون لحظية' : null,
        },
        fields: SHIPMENT_FIELDS,
        policies: (settings?.policies || DEFAULT_POLICIES),
        policy_labels: POLICY_LABELS,
      });
    }

    /* ═══ إعدادات مصدر البيانات: اختيار اتصال قائم من Integration Hub (§5) ═══ */
    if (req.method === 'GET' && view === 'sources') {
      const { data: connections } = await supabase.from('integration_connections')
        .select('id, provider, name, status, last_sync_at, last_sync_status, last_error, config, external_status')
        .eq('organization_id', organizationId).order('created_at');
      return res.status(200).json({
        connections: (connections || []).map((c) => ({
          id: c.id, provider: c.provider, name: c.name || c.provider, status: c.status,
          last_sync_at: c.last_sync_at, last_sync_status: c.last_sync_status, last_error: c.last_error,
          ready: c.status === 'connected' || c.status === 'active',
        })),
        fields: SHIPMENT_FIELDS,
        hints: MAPPING_HINTS,
        policies: DEFAULT_POLICIES,
        policy_labels: POLICY_LABELS,
      });
    }

    /* ═══ حفظ إعدادات المصدر + مطابقة الحقول + السياسات (§5، §6، §11) ═══ */
    if (req.method === 'POST' && view === 'source') {
      const { connection_id, workspace_name, mapping, policies, required_fields, resource_path } = req.body || {};
      if (!connection_id) return res.status(400).json({ error: 'اختر اتصالاً من التكاملات أولاً' });
      const { data: conn } = await supabase.from('integration_connections').select('id, provider, status')
        .eq('id', connection_id).eq('organization_id', organizationId).maybeSingle();
      if (!conn) return res.status(404).json({ error: 'الاتصال غير موجود في تكاملات شركتك' });

      let settings = await getLogisticsSettings(supabase, organizationId);
      const patch = {
        connection_id, workspace_name: workspace_name || 'مساحة اللوجستيات',
        mapping: mapping || null, policies: policies || DEFAULT_POLICIES,
        required_fields: required_fields || null, resource_path: resource_path || null,
        status: 'configured', setup_step: 3, setup_completed: true,
      };
      let row;
      if (settings) row = await supabase.from('logistics_settings').update(patch).eq('id', settings.id).eq('organization_id', organizationId).select('*').single();
      else row = await supabase.from('logistics_settings').insert({ id: randomUUID(), organization_id: organizationId, ...patch }).select('*').single();
      if (row.error) return res.status(400).json({ error: row.error.message });
      await supabase.from('audit_logs').insert({ organization_id: organizationId, actor_email: user.email, action: 'logistics.source.configured', entity_type: 'logistics_settings', entity_id: row.data.id, details: { connection_id } });
      return res.status(200).json({ ok: true, settings: row.data });
    }

    /* ═══ اكتشاف أعمدة المصدر + اقتراح المطابقة (§5.4، §6) ═══ */
    if (req.method === 'POST' && view === 'discover') {
      const { connection_id, resource_path } = req.body || {};
      if (!connection_id) return res.status(400).json({ error: 'اتصال مطلوب' });
      const { data: conn } = await supabase.from('integration_connections').select('*')
        .eq('id', connection_id).eq('organization_id', organizationId).maybeSingle();
      if (!conn) return res.status(404).json({ error: 'الاتصال غير موجود' });
      // قراءة عينة من المصدر عبر محرك المزامنة القائم (لا محرك جديد)
      const { readPage } = await import('../engine/integrations/sync-engine.js');
      try {
        const page = await readPage(conn, { path: resource_path || null, fields: null }, { offset: 0, supabase });
        const rows = page?.rows || [];
        const columns = rows.length ? [...new Set(rows.flatMap((r) => Object.keys(r || {})))] : [];
        const suggested = autoSuggestMapping(columns);
        await supabase.from('logistics_settings').update({ last_read_at: new Date().toISOString(), last_read_status: 'ok', last_error: null })
          .eq('organization_id', organizationId).eq('connection_id', connection_id);
        return res.status(200).json({ ok: true, columns, sample: rows.slice(0, 3), suggested_mapping: suggested, rows_found: rows.length });
      } catch (err) {
        await supabase.from('logistics_settings').update({ last_read_status: 'error', last_error: String(err.message || err).slice(0, 300) })
          .eq('organization_id', organizationId).eq('connection_id', connection_id);
        return res.status(400).json({ error: 'تعذّرت القراءة من المصدر: ' + String(err.message || err).slice(0, 160) });
      }
    }

    /* ═══ بحث الشحنات من الواجهة ═══ */
    if (req.method === 'GET' && view === 'shipments') {
      const r = await searchShipments(supabase, { organizationId, query: req.query.q, status: req.query.status, limit: Number(req.query.limit || 50) });
      if (!r.ok) return res.status(400).json({ error: r.message });
      return res.status(200).json(r);
    }

    /* ═══ تحديث السياسات فقط (§11) ═══ */
    if (req.method === 'POST' && view === 'policies') {
      const settings = await getLogisticsSettings(supabase, organizationId);
      if (!settings) return res.status(404).json({ error: 'اضبط مصدر البيانات أولاً' });
      const allowed = ['auto', 'approval', 'forbidden'];
      const incoming = req.body?.policies || {};
      const clean = {};
      for (const [op, val] of Object.entries(incoming)) if (allowed.includes(val)) clean[op] = val;
      const { error } = await supabase.from('logistics_settings').update({ policies: { ...(settings.policies || {}), ...clean } }).eq('id', settings.id).eq('organization_id', organizationId);
      if (error) return res.status(400).json({ error: error.message });
      await supabase.from('audit_logs').insert({ organization_id: organizationId, actor_email: user.email, action: 'logistics.policies.updated', entity_type: 'logistics_settings', entity_id: settings.id, details: { changed: clean } });
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'طريقة غير مدعومة' });
  } catch (err) {
    console.error('[logistics-api]', err);
    return res.status(500).json({ error: err.message });
  }
}
