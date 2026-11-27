/**
 * Mapping API — مطابقة الحقول بمساعدة AI:
 *  GET  ?action=detect&connection_id=…     : كشف الأعمدة من صف الرأس الفعلي
 *  GET  ?action=suggest&connection_id=…&entity_type=… : اقتراحات (محلي + AI)
 *  POST ?action=validate                    : تحقق + معاينة قبل التفعيل
 *  POST ?action=save / ?action=activate     : حفظ/تفعيل (ممنوع تفعيل غير مُتحققة)
 *  GET  ?action=templates / ?action=load_template
 *  POST ?action=save_template               : قالب قابل لإعادة الاستخدام
 *  POST ?action=resolve_conflict            : حل تعارض سجل
 */
import supabase from '../db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../../engine/api-helpers.js';
import { decryptSecret } from '../../engine/admin-auth.js';
import { detectColumns, suggestLocally, suggestWithAI, validateMapping, previewMapping } from '../../engine/integrations/mapping.js';
import { ENTITY_TYPES, ENTITY_FIELDS, resolveConflict } from '../../engine/integrations/model.js';
import { readPage } from '../../engine/integrations/sync-engine.js';
import { getLLMProvider } from '../../engine/providers/llm.js';

async function loadConnection(id, organizationId) {
  const { data } = await supabase
    .from('integration_connections').select('*').eq('id', id).eq('organization_id', organizationId).maybeSingle();
  if (!data) throw new ApiError(404, 'الاتصال غير موجود في شركتك');
  let creds = {};
  try { creds = data.credentials_encrypted ? JSON.parse(decryptSecret(data.credentials_encrypted) || '{}') : {}; } catch { /* فك فاشل */ }
  return { row: data, creds };
}

async function fetchHeaderAndSample(connection, creds, limit = 10, supabase) {
  // نمرر supabase لتجديد رموز OAuth تلقائياً — وقبلها تحقق صريح من اختيار الملف
  if (connection.provider === 'google_sheets' && !(connection.config || {}).spreadsheet_id) {
    const diag = { error_code: 'spreadsheet_not_selected', steps: ['من تبويب Google Sheets اضغط «اختيار الملف»', 'حدد الجدول (وورقة العمل إن أردت)', 'ثم عد إلى مطابقة البيانات'] };
    throw new Error(`اختر ملف Google Sheets لهذا الاتصال أولاً [[SAWTI_DIAG::${encodeURIComponent(JSON.stringify(diag))}]]`);
  }
  const page = await readPage({ ...connection, credentials: creds }, null, { offset: 0, cursor: null, supabase });
  const rows = page.rows || [];
  // رؤوس الأعمدة من المصدر نفسه (page.header) لـSheets/Excel؛ REST يكشفها من أول سجل
  const header = page.header && page.header.length ? page.header : Object.keys(rows[0] || {});
  return { header, sample: rows.slice(0, limit).map((r) => header.map((h) => r[h])) };
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);
  const action = req.query.action;

  if (req.method === 'GET') {
    /* أنواع الكيانات المتاحة (النموذج الموحد) */
    if (action === 'entities') {
      return res.status(200).json({ entity_types: ENTITY_TYPES, entity_fields: ENTITY_FIELDS });
    }

    /* كشف الأعمدة + اقتراحات */
    if (action === 'detect' || action === 'suggest') {
      const connectionId = req.query.connection_id;
      const entityType = req.query.entity_type || 'shipment';
      if (!connectionId) throw new ApiError(400, 'معرّف الاتصال مطلوب');
      const { row, creds } = await loadConnection(connectionId, organizationId);
      if (!ENTITY_TYPES[entityType]) throw new ApiError(400, 'نوع كيان غير معروف');

      let header = [];
      let sample = [];
      let sourceError = null;
      try {
        const fetched = await fetchHeaderAndSample(row, creds, 10, supabase);
        header = fetched.header;
        sample = fetched.sample;
      } catch (err) {
        sourceError = String(err.message).slice(0, 160);
      }

      const columns = detectColumns(header);
      const suggestions = suggestLocally(columns, entityType);
      return res.status(200).json({
        entity_type: entityType,
        columns,
        suggestions,
        sample,
        source_error: sourceError,
        note: sourceError
          ? 'تعذر قراءة الرؤوس من المصدر — استخدم الأعمدة اليدوية أو أكمل إعداد الاتصال'
          : 'كشف تلقائي من صف الرأس الفعلي — يدعم الأسماء العربية والإنجليزية',
      });
    }

    /* قوالب المطابقة المحفوظة */
    if (action === 'templates') {
      const { data } = await supabase
        .from('integration_mappings')
        .select('id, name, entity_type, is_template, created_at')
        .eq('organization_id', organizationId)
        .eq('is_template', true)
        .order('created_at', { ascending: false });
      return res.status(200).json({ templates: data || [] });
    }
    if (action === 'load_template') {
      const { data } = await supabase
        .from('integration_mappings').select('mappings, entity_type, name')
        .eq('id', req.query.template_id).eq('organization_id', organizationId).maybeSingle();
      if (!data) throw new ApiError(404, 'القالب غير موجود');
      return res.status(200).json(data);
    }

    /* المطابقة الحالية لاتصال */
    if (action === 'current') {
      const { data } = await supabase
        .from('integration_mappings').select('*')
        .eq('connection_id', req.query.connection_id).eq('organization_id', organizationId)
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
      return res.status(200).json({ mapping: data || null });
    }
    return res.status(400).json({ error: 'إجراء غير معروف' });
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const body = req.body || {};

  /* اقتراح بمساعدة AI (Groq إن توفر مفتاحه — وإلا المحلي) */
  if (action === 'suggest_ai') {
    const { columns, entity_type } = body;
    if (!Array.isArray(columns) || !columns.length) throw new ApiError(400, 'الأعمدة مطلوبة');
    const llmSettings = (await supabase.from('ai_providers').select('*').eq('category', 'llm').eq('is_default', true).maybeSingle()).data;
    const llm = llmSettings ? getLLMProvider({ api_key: llmSettings.api_key_encrypted ? undefined : undefined, model: llmSettings.model }) : null;
    const out = await suggestWithAI(columns.map((c) => ({ name: c, name_norm: c })), entity_type || 'shipment', { llm });
    return res.status(200).json(out);
  }

  /* تحقق + معاينة قبل التفعيل */
  if (action === 'validate') {
    const { mappings, entity_type, sample_rows, write_enabled } = body;
    const validation = validateMapping({ entityType: entity_type, mappings: mappings || [], sampleRows: sample_rows || [], writeEnabled: Boolean(write_enabled) });
    const preview = previewMapping({ mappings: mappings || [], sampleRows: sample_rows || [] });
    return res.status(200).json({ validation, preview });
  }

  /* حفظ (draft/active) — التفعيل مشروط بالتحقق */
  if (action === 'save' || action === 'activate') {
    const { connection_id, entity_type, mappings, sample_rows, name, as_template } = body;
    if (!connection_id) throw new ApiError(400, 'معرّف الاتصال مطلوب');
    const { row } = await loadConnection(connection_id, organizationId);
    const writeEnabled = (row.permissions || []).includes('write');
    const validation = validateMapping({ entityType: entity_type, mappings: mappings || [], sampleRows: sample_rows || [], writeEnabled });

    const activating = action === 'activate';
    // المبدأ: لا تفعيل لمطابقة غير مُتحققة قد تسبب تحديثات مدمرة
    if (activating && !validation.verified) {
      return res.status(400).json({ ok: false, code: 'not_verified', validation, message: 'لا يمكن التفعيل — صحّح أخطاء المطابقة أولاً' });
    }

    const payload = {
      organization_id: organizationId, connection_id,
      entity_type, mappings: mappings || [], status: activating ? 'active' : 'draft',
      is_template: Boolean(as_template), name: name || `مطابقة ${ENTITY_TYPES[entity_type] || entity_type}`,
      verified_at: activating ? new Date().toISOString() : null,
      updated_by: authUser.email,
    };
    // is_template قد يكون NULL — نستثني القوالب فقط إن كانت true صراحة
    const { data: rows } = await supabase
      .from('integration_mappings').select('id, is_template')
      .eq('connection_id', connection_id).eq('organization_id', organizationId);
    const existing = (rows || []).find((r) => r.is_template !== true);
    const saved = existing
      ? (await supabase.from('integration_mappings').update(payload).eq('id', existing.id).select().single()).data
      : (await supabase.from('integration_mappings').insert(payload).select().single()).data;
    return res.status(200).json({
      ok: true, mapping: saved, validation,
      message: activating ? 'فُعّلت المطابقة بعد التحقق — بدأت المزامنة في موعدها' : 'حُفظت المطابقة كمسودة — راجعها ثم فعّلها',
    });
  }

  /* حل تعارض سجل */
  if (action === 'resolve_conflict') {
    const { record_id, choose } = body;
    if (!['external', 'sawti'].includes(choose)) throw new ApiError(400, 'الحل يجب أن يكون external أو sawti');
    const out = await resolveConflict({ supabase, organizationId, recordId: record_id, choose });
    return res.status(out.ok ? 200 : 400).json(out);
  }

  return res.status(400).json({ error: 'إجراء غير معروف' });
});
