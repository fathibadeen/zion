/**
 * Providers API — عمليات المزوّدين الحقيقية:
 *  GET  ?action=spreadsheets        : جداول Google (متعددة لكل مستأجر)
 *  GET  ?action=worksheets&spreadsheet_id=…
 *  GET  ?action=workbooks           : ملفات Excel في OneDrive
 *  GET  ?action=tables&workbook_id=…
 *  POST ?action=rest_test           : اختبار REST حقيقي (قراءة صفحة واحدة)
 *  POST ?action=rest_write_test     : اختبار كتابة REST (بمعرّف سجل)
 * بيانات الاعتماد تُفكّ داخل الخادم فقط ولا تُرجع.
 */
import supabase from '../db-client.js';
import { withApi, requireUser, requireMembership, getOrgId, ApiError } from '../../engine/api-helpers.js';
import { decryptSecret } from '../../engine/admin-auth.js';
import { PROVIDERS } from '../../engine/integrations/providers.js';
import { logIntegration } from '../../engine/integrations/sync-engine.js';

async function loadConnection(id, organizationId) {
  const { data } = await supabase
    .from('integration_connections')
    .select('*').eq('id', id).eq('organization_id', organizationId).maybeSingle();
  if (!data) throw new ApiError(404, 'الاتصال غير موجود في شركتك');
  const creds = {};
  try { Object.assign(creds, data.credentials_encrypted ? JSON.parse(decryptSecret(data.credentials_encrypted) || '{}') : {}); } catch { /* فك فاشل */ }
  return { row: data, creds };
}

function refreshTokenIfNeeded(provider, creds) {
  if (creds.expires_at && new Date(creds.expires_at).getTime() > Date.now() + 60_000) return null;
  if (!creds.refresh_token) return null;
  return 'refresh_required';
}

export default withApi(async (req, res) => {
  const authUser = await requireUser(req);
  const organizationId = getOrgId(req);
  await requireMembership(authUser, organizationId);
  const action = req.query.action;

  if (req.method === 'GET') {
    const connectionId = req.query.connection_id;
    if (!connectionId) throw new ApiError(400, 'معرّف الاتصال مطلوب');
    const { row, creds } = await loadConnection(connectionId, organizationId);

    if (action === 'spreadsheets') {
      if (!creds.access_token) return res.status(400).json({ error: 'لم يُربط حساب Google بعد — أكمل OAuth أولاً' });
      const sheets = await PROVIDERS.google_sheets.client.listSpreadsheets(creds.access_token);
      return res.status(200).json({ spreadsheets: sheets });
    }
    /* بحث في الورقة عن سجل بمعرّف (Shipment ID / Order ID / رقم العميل) — للوكيل الذكي */
    if (action === 'find_row') {
      const { connection_id, search_value } = req.body || {};
      const { row, creds } = await loadConnection(connection_id, organizationId);
      const cfg = row.config || {};
      const client = PROVIDERS.google_sheets.client;
      const matrix = await client.readRows(creds.access_token, { spreadsheetId: cfg.spreadsheet_id, worksheet: cfg.worksheet, offset: 0, limit: 1000 });
      const header = (matrix[0] || []).map((h) => String(h || '').trim());
      const idx = matrix.findIndex((r, i) => i > 0 && r.some((cell) => String(cell || '').trim() === String(search_value).trim()));
      if (idx === -1) return res.status(200).json({ found: false, message: 'لا يوجد سجل بهذا المعرف في الجدول' });
      return res.status(200).json({
        found: true, row_number: idx + 1, header,
        record: Object.fromEntries(header.map((h, j) => [h, matrix[idx][j] ?? ''])),
      });
    }

    /* تحديث سجل بالصف (تحديث الحالة/رقم التتبع/ملاحظة) — idempotent بالصف */
    if (action === 'write_row') {
      const { connection_id, row_number, values, append } = req.body || {};
      const { row, creds } = await loadConnection(connection_id, organizationId);
      const cfg = row.config || {};
      if (!((row.config || {})._meta || {}).permissions || !((row.config || {})._meta).permissions.includes('write')) {
        throw new ApiError(403, 'الاتصال بلا صلاحية كتابة — فعّلها من إعدادات الاتصال');
      }
      const client = PROVIDERS.google_sheets.client;
      const out = append
        ? await client.appendRow(creds.access_token, { spreadsheetId: cfg.spreadsheet_id, worksheet: cfg.worksheet, values })
        : await client.updateRow(creds.access_token, { spreadsheetId: cfg.spreadsheet_id, worksheet: cfg.worksheet, rowNumber: Number(row_number), values });
      return res.status(200).json({ ok: true, ...out, message: append ? 'أُضيف صف جديد في Google Sheets' : `حُدّث الصف ${row_number} في Google Sheets` });
    }

    if (action === 'worksheets') {
      if (!creds.access_token) return res.status(400).json({ error: 'لم يُربط حساب Google بعد' });
      const sheets = await PROVIDERS.google_sheets.client.listWorksheets(creds.access_token, { spreadsheetId: req.query.spreadsheet_id });
      return res.status(200).json({ worksheets: sheets });
    }
    if (action === 'workbooks') {
      if (!creds.access_token) return res.status(400).json({ error: 'لم يُربط حساب Microsoft بعد — أكمل OAuth أولاً' });
      const books = await PROVIDERS.excel_online.client.listWorkbooks(creds.access_token);
      return res.status(200).json({ workbooks: books });
    }
    if (action === 'tables') {
      if (!creds.access_token) return res.status(400).json({ error: 'لم يُربط حساب Microsoft بعد' });
      const tables = await PROVIDERS.excel_online.client.listTables(creds.access_token, { workbookId: req.query.workbook_id });
      return res.status(200).json({ tables });
    }
    /* ---------------- Google Drive: سرد وقراءة الملفات ---------------- */
    if (action === 'drive_files') {
      if (!creds.access_token) return res.status(400).json({ error: 'لم يُربط حساب Google Drive بعد — أكمل OAuth أولاً' });
      const files = await PROVIDERS.google_drive.client.listFiles(creds.access_token, { query: req.query.q || '', pageSize: req.query.limit });
      return res.status(200).json({ files });
    }
    if (action === 'drive_read') {
      if (!creds.access_token) return res.status(400).json({ error: 'لم يُربط حساب Google Drive بعد' });
      const file = await PROVIDERS.google_drive.client.readFileText(creds.access_token, { fileId: req.query.file_id });
      return res.status(200).json({ file });
    }
    /* ---------------- التقويم (Google / Outlook) ---------------- */
    if (action === 'calendar_events') {
      if (!creds.access_token) return res.status(400).json({ error: 'لم يُربط حساب التقويم بعد — أكمل OAuth أولاً' });
      const client = row.provider === 'microsoft_calendar' ? PROVIDERS.microsoft_calendar.client : PROVIDERS.google_calendar.client;
      const events = await client.listEvents(creds.access_token, {
        calendarId: req.query.calendar_id || 'primary',
        timeMin: req.query.time_min, timeMax: req.query.time_max, maxResults: req.query.limit,
      });
      return res.status(200).json({ events });
    }
    /* ---------------- HubSpot CRM: جهات الاتصال ---------------- */
    if (action === 'hubspot_contacts') {
      if (!creds.access_token) return res.status(400).json({ error: 'لم يُضف رمز HubSpot بعد' });
      const contacts = await PROVIDERS.hubspot.client.listContacts(creds.access_token, { query: req.query.q || '', limit: req.query.limit });
      return res.status(200).json({ contacts });
    }
    return res.status(400).json({ error: 'إجراء غير معروف' });
  }

  if (req.method === 'POST') {
    /* اختيار ملف + ورقة عمل: يخزن الـID الحقيقي في config الاتصال (tenant-scoped) */
    if (action === 'select_file') {
      const { connection_id, spreadsheet_id, worksheet } = req.body || {};
      if (!connection_id || !spreadsheet_id) throw new ApiError(400, 'connection_id و spreadsheet_id مطلوبان');
      const { row, creds } = await loadConnection(connection_id, organizationId);
      // نتحقق فعلياً أن الملف جدول Google صالح لهذا الحساب (لا نصدّق ID من الواجهة بلا تحقق)
      const sheets = await PROVIDERS.google_sheets.client.listSpreadsheets(creds.access_token);
      const found = sheets.find((sh) => sh.id === String(spreadsheet_id));
      if (!found) throw new ApiError(404, 'الملف غير موجود ضمن جداول هذا الحساب — اختر من القائمة');
      const config = { ...(row.config || {}), spreadsheet_id: String(spreadsheet_id), spreadsheet_name: found.name };
      // ورقة العمل إن حُددت تُتحقق من وجودها فعلاً، وإلا تُكتشف تلقائياً عند القراءة
      if (worksheet) {
        const sheetsList = await PROVIDERS.google_sheets.client.listWorksheets(creds.access_token, spreadsheet_id);
        const ws = sheetsList.find((sh) => sh.title === String(worksheet));
        if (!ws) throw new ApiError(404, `ورقة العمل «${worksheet}» غير موجودة — الأوراق المتاحة: ${sheetsList.map((x) => x.title).join('، ')}`);
        config.worksheet = ws.title;
      } else {
        delete config.worksheet; // القراءة ستكتشف أول ورقة صالحة تلقائياً
      }
      await supabase.from('integration_connections').update({ config }).eq('id', connection_id).eq('organization_id', organizationId);
      return res.status(200).json({ ok: true, message: `حُدد الجدول «${found.name}»${config.worksheet ? ` وورقة «${config.worksheet}»` : ''}`, config: { spreadsheet_id: config.spreadsheet_id, spreadsheet_name: config.spreadsheet_name, worksheet: config.worksheet || null } });
    }

    /* معاينة حقيقية: اسم الملف + الورقة + الأعمدة + عدد الصفوف + عينة بيانات */
    if (action === 'preview') {
      const { connection_id } = req.body || {};
      const { row, creds } = await loadConnection(connection_id, organizationId);
      const cfg = row.config || {};
      if (!cfg.spreadsheet_id) throw new ApiError(400, 'اختر ملف Google Sheets أولاً (select_file)');
      const client = PROVIDERS.google_sheets.client;
      const meta = await client.listWorksheets(creds.access_token, cfg.spreadsheet_id);
      const worksheet = cfg.worksheet || meta[0]?.title;
      if (!worksheet) throw new ApiError(404, 'الجدول بلا أوراق عمل');
      const matrix = await client.readRows(creds.access_token, { spreadsheetId: cfg.spreadsheet_id, worksheet, offset: 0, limit: 6 });
      const header = matrix[0] || [];
      const sample = matrix.slice(1, 6);
      const grid = await client.sheetGrid(creds.access_token, cfg.spreadsheet_id, worksheet);
      return res.status(200).json({
        preview: {
          spreadsheet_name: cfg.spreadsheet_name || null,
          spreadsheet_id: cfg.spreadsheet_id,
          worksheet,
          worksheets: meta.map((m) => ({ title: m.title, rows: m.rows })),
          columns: header,
          total_rows: grid.rowCount,
          sample_rows: sample,
        },
      });
    }


    const body = req.body || {};
    const { row, creds } = await loadConnection(body.connection_id, organizationId);

    /* ---------------- اختبار اتصال REST حقيقي (صفحة واحدة) ---------------- */
    if (action === 'rest_test') {
      if (row.provider !== 'custom_api') throw new ApiError(400, 'الاختبار متاح لاتصالات Custom API فقط');
      const perms = ((row.config || {})._meta || {}).permissions || [];
      if (!perms.includes('read')) throw new ApiError(403, 'الاتصال بلا صلاحية قراءة');
      try {
        const { rows, next } = await PROVIDERS.custom_api.client.readPage(
          { ...(row.config || {}), auth: creds.auth }, { offset: 0, limit: 5 },
        );
        await logIntegration(supabase, { organizationId, connectionId: row.id, level: 'info', event: 'rest.test_read', detail: { rows: rows.length } });
        return res.status(200).json({
          ok: true, rows_fetched: rows.length, sample: rows.slice(0, 3), next_page: Boolean(next),
          message: `نجح الاتصال — قرأنا ${rows.length} سجلات من المصدر`,
        });
      } catch (err) {
        await logIntegration(supabase, { organizationId, connectionId: row.id, level: 'error', event: 'rest.test_read_failed', detail: { error: String(err.message).slice(0, 160) } });
        throw new ApiError(502, `فشل الاختبار: ${err.message}`);
      }
    }

    /* ---------------- اختبار كتابة REST (يتطلب معرّفاً خارجياً) ---------------- */
    if (action === 'rest_write_test') {
      if (row.provider !== 'custom_api') throw new ApiError(400, 'الاختبار متاح لاتصالات Custom API فقط');
      const writePerms = ((row.config || {})._meta || {}).permissions || [];
      if (!writePerms.includes('write')) throw new ApiError(403, 'الاتصال بلا صلاحية كتابة');
      const { external_id, payload } = body;
      if (!external_id) throw new ApiError(400, 'معرّف السجل الخارجي مطلوب لاختبار الكتابة');
      try {
        const out = await PROVIDERS.custom_api.client.write(
          { ...(row.config || {}), auth: creds.auth }, { externalId: external_id, payload: payload || {}, method: 'PUT' },
        );
        await logIntegration(supabase, { organizationId, connectionId: row.id, level: 'info', event: 'rest.test_write', detail: { external_id } });
        return res.status(200).json({ ok: true, response: out, message: 'نجح اختبار الكتابة — السجل الخارجي حُدّث فعلاً' });
      } catch (err) {
        await logIntegration(supabase, { organizationId, connectionId: row.id, level: 'error', event: 'rest.test_write_failed', detail: { error: String(err.message).slice(0, 160) } });
        throw new ApiError(502, `فشل اختبار الكتابة: ${err.message}`);
      }
    }

    /* ---------------- إنشاء حدث تقويم (Google / Outlook) ---------------- */
    if (action === 'calendar_create') {
      if (row.provider !== 'google_calendar' && row.provider !== 'microsoft_calendar') {
        throw new ApiError(400, 'إنشاء الحدث متاح لاتصالات التقويم فقط');
      }
      if (!creds.access_token) throw new ApiError(400, 'لم يُربط حساب التقويم بعد');
      const perms = ((row.config || {})._meta || {}).permissions || [];
      if (!perms.includes('write')) throw new ApiError(403, 'الاتصال بلا صلاحية كتابة — فعّلها من إعدادات الاتصال');
      const client = row.provider === 'microsoft_calendar' ? PROVIDERS.microsoft_calendar.client : PROVIDERS.google_calendar.client;
      const event = await client.createEvent(creds.access_token, {
        calendarId: body.calendar_id || 'primary',
        summary: body.summary, description: body.description,
        start: body.start, end: body.end, attendees: body.attendees || [], timezone: body.timezone || 'Asia/Riyadh',
      });
      await logIntegration(supabase, { organizationId, connectionId: row.id, level: 'info', event: 'calendar.event_created', detail: { event_id: event.id } });
      return res.status(200).json({ ok: true, event, message: 'أُنشئ الحدث في التقويم' });
    }

    /* ---------------- HubSpot CRM: إنشاء جهة اتصال ---------------- */
    if (action === 'hubspot_create_contact') {
      if (row.provider !== 'hubspot') throw new ApiError(400, 'إنشاء جهة الاتصال متاح لاتصالات HubSpot فقط');
      if (!creds.access_token) throw new ApiError(400, 'لم يُضف رمز HubSpot بعد');
      const perms = ((row.config || {})._meta || {}).permissions || [];
      if (!perms.includes('write')) throw new ApiError(403, 'الاتصال بلا صلاحية كتابة — فعّلها من إعدادات الاتصال');
      const contact = await PROVIDERS.hubspot.client.createContact(creds.access_token, body.contact || body);
      await logIntegration(supabase, { organizationId, connectionId: row.id, level: 'info', event: 'hubspot.contact_created', detail: { contact_id: contact.id } });
      return res.status(200).json({ ok: true, contact, message: 'أُنشئت جهة الاتصال في HubSpot' });
    }

    /* ---------------- تحديث بيانات اعتماد REST (مشوّرة) ---------------- */
    if (action === 'rest_credentials') {
      const { encryptSecret } = await import('../../engine/admin-auth.js');
      const { auth } = body;
      if (!auth || !auth.type) throw new ApiError(400, 'نوع المصادقة مطلوب');
      const newCreds = { ...creds, auth };
      const { error } = await supabase
        .from('integration_connections')
        .update({ credentials_encrypted: encryptSecret(JSON.stringify(newCreds)), status: 'enabled' })
        .eq('id', row.id);
      if (error) throw new ApiError(500, 'تعذر حفظ بيانات الاعتماد');
      await logIntegration(supabase, { organizationId, connectionId: row.id, level: 'info', event: 'credentials.saved', detail: { type: auth.type } });
      return res.status(200).json({ ok: true, message: 'حُفظت بيانات الاعتماد مشفّرة داخل الخادم' });
    }

    return res.status(400).json({ error: 'إجراء غير معروف' });
  }

  return res.status(405).json({ error: 'Method not allowed' });
});
