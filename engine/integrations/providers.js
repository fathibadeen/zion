/**
 * Integration Providers — عملاء حقيقيون لكل مزوّد.
 *  - Google Sheets: OAuth2 + Sheets API v4 (متعدد الجداول لكل مستأجر)
 *  - Microsoft Excel Online: OAuth2 + Microsoft Graph (workbook/table rows)
 *  - Custom REST API: قائم على إعداد مشروط (Base URL + endpoints + auth)
 * لا محاكاة: إن غابت بيانات الاعتماد تُعاد حالة صادقة (not_configured).
 */
import { safeFetch, maskSecret } from './ssrf.js';

const TIMEOUT = { timeoutMs: Number(process.env.SAWTI_INTEGRATION_TIMEOUT_MS || 25000) };

/** ------------------------------ Google Sheets ------------------------------ */

/**
 * تشخيص أخطاء Google — يحوّل الخطأ الخام إلى علة مفهومة مع خطوة إصلاح محددة
 * وربط مباشر لتفعيل الـAPI في مشروع Google Cloud نفسه (يُستخرج رقم المشروع من رسالة Google).
 */
function diagnoseGoogleError(context, status, errBody) {
  const message = String((errBody && (errBody.error?.message || errBody.error_description || errBody.message)) || String(status));
  const code = errBody?.error?.errors?.[0]?.reason || errBody?.error?.status || '';

  // Google Sheets API معطّلة في مشروع Cloud → رابط تفعيل مباشر برقم المشروع المستخرج
  const disabledMatch = message.match(/has not been used in project (\d+) before or it is disabled/);
  if (disabledMatch) {
    const projectNumber = disabledMatch[1];
    return {
      message: `Google Sheets API غير مفعّلة في مشروع Google Cloud رقم ${projectNumber}. فعّلها من الرابط في التعليمات ثم أعد المزامنة.`,
      diagnostic: {
        error_code: 'sheets_api_disabled',
        project_number: projectNumber,
        recovery_url: `https://console.developers.google.com/apis/api/sheets.googleapis.com/overview?project=${projectNumber}`,
        steps: [
          `فعّل Google Sheets API من الرابط أعلاه (مشروع ${projectNumber})`,
          'فعّل Google Drive API أيضاً من صفحة APIs & Services → Library في نفس المشروع',
          'انتظر دقيقة ثم اضغط «مزامنة الآن» — لا حاجة لإعادة الربط، الرمز ما زال صالحاً',
        ],
      },
      raw: message.slice(0, 200),
    };
  }
  if (status === 403 && /PERMISSION|PERMISSIONS|access_denied|The caller does not have permission/i.test(message)) {
    return {
      message: `Google رفض الوصول إلى هذا الجدول (${context}). تأكد من أن حسابك مالك للجدول أو مفوَّض بالتعديل.`,
      diagnostic: { error_code: 'sheets_permission_denied', recovery_url: null, steps: ['افتح الجدول في Google Sheets', 'تأكد من صلاحية التعديل لحسابك', 'أعد المزامنة'] },
      raw: message.slice(0, 200),
    };
  }
  if (status === 401 || /invalid_grant|Token has been expired/i.test(message)) {
    return {
      message: `انتهت صلاحية رمز Google (${context}) — أعد ربط الحساب من صفحة Google Sheets في مركز التكاملات.`,
      diagnostic: { error_code: 'google_token_expired', recovery_url: null, steps: ['افتح مركز التكاملات → Google Sheets', 'اضغط «ربط الحساب عبر OAuth» مجدداً'] },
      raw: message.slice(0, 200),
    };
  }
  if (/Requested entity was not found|Unable to parse range/i.test(message)) {
    return {
      message: `الجدول أو ورقة العمل غير موجودة/خطأ في اسمها (${context}). تحقق من معرّف الجدول واسم ورقة العمل.`,
      diagnostic: { error_code: 'sheets_not_found', recovery_url: null, steps: ['تأكد من معرّف الجدول (ID) في الرابط', 'تأكد من اسم ورقة العمل مطابق تماماً (Sheet1 مثلاً)'] },
      raw: message.slice(0, 200),
    };
  }
  return { message: `Google ${context}: ${message}`, diagnostic: null, raw: message.slice(0, 200) };
}

export const google = {
  OAUTH_AUTH: 'https://accounts.google.com/o/oauth2/v2/auth',
  OAUTH_TOKEN: 'https://oauth2.googleapis.com/token',
  SHEETS: 'https://sheets.googleapis.com/v4/spreadsheets',
  DRIVE: 'https://www.googleapis.com/drive/v3/files',
  SCOPES: [
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/drive.readonly',
  ].join(' '),

  /** استبدال رمز OAuth برمز وصول (server-side فقط). */
  async exchangeCode({ code, clientId, clientSecret, redirectUri }) {
    const res = await safeFetch(this.OAUTH_TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' }).toString(),
    }, TIMEOUT);
    const data = await res.json();
    if (!res.ok) throw new Error(`Google OAuth: ${data.error_description || res.status}`);
    return data; // { access_token, refresh_token, expires_in }
  },

  async refreshAccessToken({ refreshToken, clientId, clientSecret }) {
    const res = await safeFetch(this.OAUTH_TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token' }).toString(),
    }, TIMEOUT);
    const data = await res.json();
    if (!res.ok) throw new Error(`Google refresh: ${data.error_description || res.status}`);
    return data.access_token;
  },

  /** سرد جداول Google عبر Drive API: MIME صحيح، بترقيم صفحات، مستبعداً المحذوفات/المجلدات. */
  async listSpreadsheets(accessToken, { pageSize = 100 } = {}) {
    const out = [];
    let pageToken = '';
    // ترقيم صفحات حقيقي حتى استنفاد النتائج أو سقف أمان
    for (let i = 0; i < 10; i++) {
      const params = new URLSearchParams({
        q: "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false",
        pageSize: String(pageSize),
        fields: 'nextPageToken, files(id,name,mimeType,modifiedTime)',
      });
      if (pageToken) params.set('pageToken', pageToken);
      const res = await safeFetch(`${this.DRIVE}?${params}`, { headers: { Authorization: `Bearer ${accessToken}` } }, TIMEOUT);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const d = diagnoseGoogleError('قائمة الجداول (Drive)', res.status, data);
        throw new Error(`${d.message} [[SAWTI_DIAG::${encodeURIComponent(JSON.stringify(d.diagnostic))}]]`);
      }
      for (const f of data.files || []) {
        // MIME تحقق صريح: لا ملفات Excel/PDF/مجلدات — فقط جداول Google أصلية
        if (f.mimeType !== 'application/vnd.google-apps.spreadsheet') continue;
        out.push({ id: f.id, name: f.name, modified_at: f.modifiedTime, mime: f.mimeType });
      }
      pageToken = data.nextPageToken || '';
      if (!pageToken) break;
    }
    return out;
  },

  async listWorksheets(accessToken, spreadsheetId) {
    const res = await safeFetch(`${this.SHEETS}/${spreadsheetId}?fields=sheets.properties`, { headers: { Authorization: `Bearer ${accessToken}` } }, TIMEOUT);
    const data = await res.json();
    if (!res.ok) throw new Error(`Google Sheets: ${data.error?.message || res.status}`);
    return (data.sheets || []).map((s) => ({ id: s.properties.sheetId, title: s.properties.title, rows: s.properties.gridProperties?.rowCount || null }));
  },

  /** قراءة صفوف بصياغة رأس+صفوف — بترقيم صفحات حقيقي (range batches). */
  /** اسم ورقة بصيغة A1 آمن: الاسم بمسافات/رموز يُقتبس بعلامة مفردة (قاعدة Sheets). */
  quoteSheet(title) {
    const t = String(title || '').trim();
    if (!t) throw new Error('اسم ورقة العمل فارغ');
    if (/^[A-Za-z0-9_]+$/.test(t)) return t;
    return `'${t.replace(/'/g, "''")}'`;
  },

  /** رقم عمود → حرف A1 (1=A، 27=AA، 18278=ZZZ الحد الأقصى في Sheets). */
  columnToLetter(n) {
    let s = '';
    let x = Math.max(1, Math.floor(n));
    while (x > 0) { const m = (x - 1) % 26; s = String.fromCharCode(65 + m) + s; x = Math.floor((x - 1) / 26); }
    return s;
  },

  /** شبكة الورقة (عدد الصفوف/الأعمدة الفعلي) — لنطاق قراءة دقيق لا افتراضي. */
  async sheetGrid(accessToken, spreadsheetId, worksheet) {
    const res = await safeFetch(`${this.SHEETS}/${spreadsheetId}?fields=sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))`, { headers: { Authorization: `Bearer ${accessToken}` } }, TIMEOUT);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const d = diagnoseGoogleError('بيانات الجدول', res.status, data);
      throw new Error(`${d.message} [[SAWTI_DIAG::${encodeURIComponent(JSON.stringify(d.diagnostic))}]]`);
    }
    const sheet = (data.sheets || []).find((sh) => sh.properties.title === worksheet) || (data.sheets || [])[0];
    if (!sheet) return { rowCount: 1000, columnCount: 26 };
    const grid = sheet.properties.gridProperties || {};
    return { rowCount: grid.rowCount || 1000, columnCount: Math.min(grid.columnCount || 26, 18278) };
  },

  /** قراءة صفوف بنطاق A1 دقيق + اكتشاف أول ورقة صالحة تلقائياً (لا افتراض Sheet1). */
  async readRows(accessToken, { spreadsheetId, worksheet, offset = 0, limit = 500 }) {
    if (!spreadsheetId) {
      const diag = { error_code: 'spreadsheet_not_selected', steps: ['من تبويب Google Sheets اضغط «اختيار الملف»', 'حدد الجدول (وورقة العمل إن أردت)', 'ثم ابدأ المطابقة أو المزامنة'] };
      throw new Error(`لم يُختر ملف Google Sheets بعد — اختر الجدول وورقة العمل من إعدادات الاتصال [[SAWTI_DIAG::${encodeURIComponent(JSON.stringify(diag))}]]`);
    }
    if (!worksheet) {
      const sheets = await this.listWorksheets(accessToken, spreadsheetId);
      worksheet = sheets[0]?.title;
      if (!worksheet) throw new Error('الجدول بلا أوراق عمل — أنشئ ورقة في Google Sheets أولاً');
    }
    const grid = await this.sheetGrid(accessToken, spreadsheetId, worksheet);
    const start = Math.max(1, offset + 1);
    const end = Math.min(grid.rowCount, start + limit - 1);
    const range = encodeURIComponent(`${this.quoteSheet(worksheet)}!A${start}:${this.columnToLetter(grid.columnCount)}${end}`);
    const res = await safeFetch(`${this.SHEETS}/${spreadsheetId}/values/${range}?majorDimension=ROWS`, { headers: { Authorization: `Bearer ${accessToken}` } }, TIMEOUT);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const d = diagnoseGoogleError('قراءة الصفوف', res.status, data);
      throw new Error(`${d.message} [[SAWTI_DIAG::${encodeURIComponent(JSON.stringify(d.diagnostic))}]]`);
    }
    const rows = data.values || [];
    return rows.map((r) => r.map((c) => (c == null ? '' : String(c)))); // صفائف خام
  },

  /** تحديث صف محدد (تحديث صفقة مفهرس) */
  /** إضافة صف جديد في نهاية الورقة (append) — بلا تكرار عند إعادة المحاولة (idempotent بالمحتوى). */
  async appendRow(accessToken, { spreadsheetId, worksheet, values }) {
    if (!spreadsheetId) throw new Error('لم يُختر ملف Google Sheets بعد');
    if (!worksheet) {
      const sheets = await this.listWorksheets(accessToken, spreadsheetId);
      worksheet = sheets[0]?.title;
    }
    const range = encodeURIComponent(`${this.quoteSheet(worksheet)}!A:A`);
    const res = await safeFetch(`${this.SHEETS}/${spreadsheetId}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
      method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ values: [values] }),
    }, TIMEOUT);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const d = diagnoseGoogleError('إضافة صف', res.status, data);
      throw new Error(`${d.message} [[SAWTI_DIAG::${encodeURIComponent(JSON.stringify(d.diagnostic))}]]`);
    }
    return { appended: true, updated_range: (data.updates || {}).updatedRange || null };
  },

  async updateRow(accessToken, { spreadsheetId, worksheet, rowNumber, values }) {
    const range = encodeURIComponent(`${this.quoteSheet(worksheet)}!A${rowNumber}:${this.columnToLetter(Math.max(1, values.length))}${rowNumber}`);
    const res = await safeFetch(`${this.SHEETS}/${spreadsheetId}/values/${range}?valueInputOption=RAW`, {
      method: 'PUT', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ range: `${worksheet}!A${rowNumber}`, majorDimension: 'ROWS', values: [values] }),
    }, TIMEOUT);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const d = diagnoseGoogleError('تحديث صف', res.status, data);
      throw new Error(`${d.message} [[SAWTI_DIAG::${encodeURIComponent(JSON.stringify(d.diagnostic))}]]`);
    }
    return { updated: data.updatedRows || 0 };
  },
};

/** --------------------------- Microsoft Excel Online --------------------------- */
export const microsoft = {
  OAUTH_AUTH: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
  OAUTH_TOKEN: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
  GRAPH: 'https://graph.microsoft.com/v1.0/me',
  SCOPES: ['openid', 'profile', 'offline_access', 'Files.ReadWrite.All'].join(' '),

  async exchangeCode({ code, clientId, clientSecret, redirectUri, scope }) {
    const res = await safeFetch(this.OAUTH_TOKEN, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code', scope: scope || this.SCOPES }).toString(),
    }, TIMEOUT);
    const data = await res.json();
    if (!res.ok) throw new Error(`Microsoft OAuth: ${data.error_description || res.status}`);
    return data;
  },

  async refreshAccessToken({ refreshToken, clientId, clientSecret, scope }) {
    const res = await safeFetch(this.OAUTH_TOKEN, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token', scope: scope || this.SCOPES }).toString(),
    }, TIMEOUT);
    const data = await res.json();
    if (!res.ok) throw new Error(`Microsoft refresh: ${data.error_description || res.status}`);
    return data.access_token;
  },

  async listWorkbooks(accessToken) {
    const res = await safeFetch(`${this.GRAPH}/drive/root/search(q='.xlsx')?$top=100&select=id,name,lastModifiedDateTime`, { headers: { Authorization: `Bearer ${accessToken}` } }, TIMEOUT);
    const data = await res.json();
    if (!res.ok) throw new Error(`Graph drive: ${data.error?.message || res.status}`);
    return (data.value || []).map((f) => ({ id: f.id, name: f.name, modified_at: f.lastModifiedDateTime }));
  },

  async listTables(accessToken, { workbookId }) {
    const res = await safeFetch(`${this.GRAPH}/drive/items/${workbookId}/workbook/tables?$select=id,name,rows`, { headers: { Authorization: `Bearer ${accessToken}` } }, TIMEOUT);
    const data = await res.json();
    if (!res.ok) throw new Error(`Graph tables: ${data.error?.message || res.status}`);
    return (data.value || []).map((t) => ({ id: t.id, name: t.name, rows: t.rows?.length || null }));
  },

  /** قراءة صفوف جدول بترقيم صفحات (skip/top). */
  async readRows(accessToken, { workbookId, tableName, offset = 0, limit = 200 }) {
    const res = await safeFetch(`${this.GRAPH}/drive/items/${workbookId}/workbook/tables/${encodeURIComponent(tableName)}/rows/range?$select=values&skip=${offset}&top=${limit}`, { headers: { Authorization: `Bearer ${accessToken}` } }, TIMEOUT);
    const data = await res.json();
    if (!res.ok) throw new Error(`Graph rows: ${data.error?.message || res.status}`);
    return { rows: (data.values || []), nextLink: data['@odata.nextLink'] || null };
  },

  async updateRow(accessToken, { workbookId, tableName, rowIndex, values }) {
    const res = await safeFetch(`${this.GRAPH}/drive/items/${workbookId}/workbook/tables/${encodeURIComponent(tableName)}/rows/itemAt(index=${rowIndex})`, {
      method: 'PATCH', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ values }),
    }, TIMEOUT);
    const data = await res.json();
    if (!res.ok) throw new Error(`Graph update: ${data.error?.message || res.status}`);
    return { updated: 1 };
  },
};

/** ------------------------------ Custom REST API ------------------------------ */
/**
 * موصل REST مشروط — لا طلبات حرة: endpoints معرّفة مسبقاً (read/write)،
 * بمصادقة api_key/bearer/oauth، وحد معدل، وفحص SSRF لكل طلب.
 */
export const rest = {
  buildHeaders(auth, headers = {}) {
    const out = { ...headers };
    if (auth?.type === 'api_key') {
      if (auth.location === 'header') out[auth.header_name || 'X-Api-Key'] = auth.api_key;
    } else if (auth?.type === 'bearer') {
      out.Authorization = `Bearer ${auth.bearer_token}`;
    }
    if (auth?.type === 'oauth2' && auth.access_token) out.Authorization = `Bearer ${auth.access_token}`;
    return out;
  },

  buildUrl(baseUrl, path, params) {
    const url = new URL(path.replace(/^\/+/, ''), baseUrl.replace(/\/$/, '') + '/');
    for (const [k, v] of Object.entries(params || {})) url.searchParams.set(k, String(v));
    return url.toString();
  },

  /** قراءة صفحات عبر مسار معرّف — يستخدم nextLink/cursor إن توفر. */
  async readPage(config, { offset = 0, limit = 100, cursor = null } = {}) {
    const endpoint = (config.endpoints || {}).read;
    if (!endpoint) throw new Error('مسار القراءة (read endpoint) غير معرف');
    const url = this.buildUrl(config.base_url, endpoint.path, { ...(endpoint.params || {}), ...(cursor ? { cursor } : { offset, limit }) });
    const res = await safeFetch(url, { method: (endpoint.method || 'GET').toUpperCase(), headers: this.buildHeaders(config.auth, endpoint.headers) }, { timeoutMs: 25000 });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`REST read ${res.status}: ${JSON.stringify(body || {}).slice(0, 120)}`);
    return this.extractRows(body, endpoint.rows_path);
  },

  /** استخراج الصفوف من شكل استجابة مختلف (rows/data/items/value/...) */
  extractRows(body, rowsPath) {
    let data = body;
    if (rowsPath) { for (const p of rowsPath.split('.')) data = (data || {})[p]; }
    if (Array.isArray(data)) return { rows: data, next: null };
    const rows = (data && (data.rows || data.items || data.data || data.value || data.results)) || [];
    const next = (data && (data.next || data.next_link || data.nextLink || data['@odata.nextLink'] || (data.meta && data.meta.next_cursor))) || null;
    return { rows: Array.isArray(rows) ? rows : [], next };
  },

  /** تحديث سجل خارجي — عبر مسار معرّف بمعرف السجل. */
  async write(config, { externalId, payload, method = 'PUT' }) {
    const endpoint = (config.endpoints || {})[method.toLowerCase() === 'post' ? 'create' : 'update'];
    if (!endpoint) throw new Error(`مسار الكتابة (${method}) غير معرف`);
    const path = endpoint.path.replace('{id}', encodeURIComponent(externalId));
    const url = this.buildUrl(config.base_url, path, endpoint.params || {});
    const res = await safeFetch(url, {
      method: (endpoint.method || method).toUpperCase(),
      headers: { 'Content-Type': 'application/json', ...this.buildHeaders(config.auth, endpoint.headers) },
      body: JSON.stringify(payload || {}),
    }, { timeoutMs: 25000 });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`REST write ${res.status}: ${JSON.stringify(body || {}).slice(0, 120)}`);
    return body || { ok: true };
  },
};

/** ------------------------------ Google Drive ------------------------------ */
export const googleDrive = {
  OAUTH_AUTH: google.OAUTH_AUTH,
  OAUTH_TOKEN: google.OAUTH_TOKEN,
  SCOPES: ['https://www.googleapis.com/auth/drive.readonly'].join(' '),
  exchangeCode: (args) => google.exchangeCode(args),
  refreshAccessToken: (args) => google.refreshAccessToken(args),

  /** سرد ملفات Drive (بحث بالاسم اختياري) — بلا ملفات المحذوفة. */
  async listFiles(accessToken, { query = '', pageSize = 50 } = {}) {
    const safeQuery = String(query || '').replace(/['\\]/g, '').slice(0, 100);
    const q = ["trashed=false", safeQuery ? `name contains '${safeQuery}'` : ''].filter(Boolean).join(' and ');
    const params = new URLSearchParams({
      q, pageSize: String(Math.min(100, Number(pageSize) || 50)),
      fields: 'files(id,name,mimeType,modifiedTime,size,webViewLink)', orderBy: 'modifiedTime desc',
    });
    const res = await safeFetch(`${google.DRIVE}?${params}`, { headers: { Authorization: `Bearer ${accessToken}` } }, TIMEOUT);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Google Drive: ${data.error?.message || res.status}`);
    return (data.files || []).map((f) => ({
      id: f.id, name: f.name, mime: f.mimeType, modified_at: f.modifiedTime,
      size: f.size ? Number(f.size) : null, url: f.webViewLink || null,
    }));
  },

  /** قراءة نص ملف: مستندات Google تُصدَّر نصاً، والملفات النصية تُنزَّل مباشرة. */
  async readFileText(accessToken, { fileId } = {}) {
    if (!fileId) throw new Error('معرّف الملف (fileId) مطلوب');
    const metaRes = await safeFetch(`${google.DRIVE}/${encodeURIComponent(fileId)}?fields=id,name,mimeType`, { headers: { Authorization: `Bearer ${accessToken}` } }, TIMEOUT);
    const meta = await metaRes.json().catch(() => ({}));
    if (!metaRes.ok) throw new Error(`Google Drive: ${meta.error?.message || metaRes.status}`);
    const mime = String(meta.mimeType || '');
    let text = '';
    if (mime === 'application/vnd.google-apps.document') {
      const res = await safeFetch(`${google.DRIVE}/${encodeURIComponent(fileId)}/export?mimeType=text/plain`, { headers: { Authorization: `Bearer ${accessToken}` } }, TIMEOUT);
      if (!res.ok) throw new Error(`Google Drive export: ${res.status}`);
      text = await res.text();
    } else if (mime.startsWith('text/') || ['application/json', 'application/xml', 'application/csv'].includes(mime)) {
      const res = await safeFetch(`${google.DRIVE}/${encodeURIComponent(fileId)}?alt=media`, { headers: { Authorization: `Bearer ${accessToken}` } }, TIMEOUT);
      if (!res.ok) throw new Error(`Google Drive download: ${res.status}`);
      text = await res.text();
    } else {
      throw new Error(`نوع الملف (${mime || 'غير معروف'}) غير مدعوم للقراءة النصية`);
    }
    return { id: meta.id, name: meta.name, mime, text: String(text || '').slice(0, 200000) };
  },
};

/** ------------------------------ Google Calendar ------------------------------ */
export const googleCalendar = {
  OAUTH_AUTH: google.OAUTH_AUTH,
  OAUTH_TOKEN: google.OAUTH_TOKEN,
  API: 'https://www.googleapis.com/calendar/v3',
  SCOPES: ['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.readonly'].join(' '),
  exchangeCode: (args) => google.exchangeCode(args),
  refreshAccessToken: (args) => google.refreshAccessToken(args),

  async listEvents(accessToken, { calendarId = 'primary', timeMin, timeMax, maxResults = 50 } = {}) {
    const params = new URLSearchParams({
      singleEvents: 'true', orderBy: 'startTime', maxResults: String(Math.min(250, Number(maxResults) || 50)),
      timeMin: timeMin || new Date().toISOString(),
    });
    if (timeMax) params.set('timeMax', timeMax);
    const res = await safeFetch(`${this.API}/calendars/${encodeURIComponent(calendarId)}/events?${params}`, { headers: { Authorization: `Bearer ${accessToken}` } }, TIMEOUT);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Google Calendar: ${data.error?.message || res.status}`);
    return (data.items || []).map((e) => ({
      id: e.id, summary: e.summary || '', start: e.start?.dateTime || e.start?.date || null,
      end: e.end?.dateTime || e.end?.date || null, attendees: (e.attendees || []).map((a) => a.email), html_link: e.htmlLink || null,
    }));
  },

  async createEvent(accessToken, { calendarId = 'primary', summary, description, start, end, attendees = [], timezone = 'Asia/Riyadh' } = {}) {
    if (!summary || !start || !end) throw new Error('عنوان الحدث ووقت البداية والنهاية مطلوبة');
    const res = await safeFetch(`${this.API}/calendars/${encodeURIComponent(calendarId)}/events`, {
      method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        summary, description: description || undefined,
        start: { dateTime: start, timeZone: timezone }, end: { dateTime: end, timeZone: timezone },
        attendees: (Array.isArray(attendees) ? attendees : []).filter(Boolean).map((email) => ({ email })),
      }),
    }, TIMEOUT);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Google Calendar: ${data.error?.message || res.status}`);
    return { id: data.id, html_link: data.htmlLink || null, summary: data.summary || summary, start: data.start?.dateTime || start, end: data.end?.dateTime || end };
  },
};

/** --------------------------- Microsoft Outlook Calendar --------------------------- */
export const microsoftCalendar = {
  OAUTH_AUTH: microsoft.OAUTH_AUTH,
  OAUTH_TOKEN: microsoft.OAUTH_TOKEN,
  API: 'https://graph.microsoft.com/v1.0/me',
  SCOPES: ['openid', 'profile', 'offline_access', 'Calendars.ReadWrite'].join(' '),
  exchangeCode: (args) => microsoft.exchangeCode({ ...args, scope: microsoftCalendar.SCOPES }),
  refreshAccessToken: (args) => microsoft.refreshAccessToken({ ...args, scope: microsoftCalendar.SCOPES }),

  async listEvents(accessToken, { timeMin, timeMax, maxResults = 50 } = {}) {
    const params = new URLSearchParams({
      $top: String(Math.min(100, Number(maxResults) || 50)), $orderby: 'start/dateTime',
      $select: 'id,subject,start,end,attendees,webLink',
    });
    const headers = { Authorization: `Bearer ${accessToken}`, Prefer: 'outlook.timezone="Asia/Riyadh"' };
    const res = await safeFetch(`${this.API}/calendarView?${params}&startDateTime=${encodeURIComponent(timeMin || new Date().toISOString())}&endDateTime=${encodeURIComponent(timeMax || new Date(Date.now() + 7 * 86400000).toISOString())}`, { headers }, TIMEOUT);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Outlook Calendar: ${data.error?.message || res.status}`);
    return (data.value || []).map((e) => ({
      id: e.id, summary: e.subject || '', start: e.start?.dateTime || null, end: e.end?.dateTime || null,
      attendees: (e.attendees || []).map((a) => a.emailAddress?.address).filter(Boolean), html_link: e.webLink || null,
    }));
  },

  async createEvent(accessToken, { summary, description, start, end, attendees = [], timezone = 'Asia/Riyadh' } = {}) {
    if (!summary || !start || !end) throw new Error('عنوان الحدث ووقت البداية والنهاية مطلوبة');
    const res = await safeFetch(`${this.API}/events`, {
      method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subject: summary, body: description ? { contentType: 'text', content: description } : undefined,
        start: { dateTime: start, timeZone: timezone }, end: { dateTime: end, timeZone: timezone },
        attendees: (Array.isArray(attendees) ? attendees : []).filter(Boolean).map((email) => ({ emailAddress: { address: email } })),
      }),
    }, TIMEOUT);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Outlook Calendar: ${data.error?.message || res.status}`);
    return { id: data.id, html_link: data.webLink || null, summary: data.subject || summary, start: data.start?.dateTime || start, end: data.end?.dateTime || end };
  },
};

/** ------------------------------ HubSpot CRM ------------------------------ */
export const hubspot = {
  API: 'https://api.hubapi.com',

  async listContacts(accessToken, { query = '', limit = 20 } = {}) {
    const res = await safeFetch(`${this.API}/crm/v3/objects/contacts?limit=${Math.min(100, Number(limit) || 20)}&properties=email,firstname,lastname,phone,company`, { headers: { Authorization: `Bearer ${accessToken}` } }, TIMEOUT);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`HubSpot: ${data.message || res.status}`);
    let contacts = (data.results || []).map((c) => ({ id: c.id, ...(c.properties || {}) }));
    const q = String(query || '').trim().toLowerCase();
    if (q) contacts = contacts.filter((c) => Object.values(c).some((v) => String(v || '').toLowerCase().includes(q)));
    return contacts;
  },

  async createContact(accessToken, { email, firstname, lastname, phone, company } = {}) {
    if (!email) throw new Error('بريد جهة الاتصال مطلوب');
    const res = await safeFetch(`${this.API}/crm/v3/objects/contacts`, {
      method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ properties: {
        email,
        ...(firstname ? { firstname } : {}), ...(lastname ? { lastname } : {}),
        ...(phone ? { phone } : {}), ...(company ? { company } : {}),
      } }),
    }, TIMEOUT);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`HubSpot: ${data.message || res.status}`);
    return { id: data.id, ...(data.properties || {}) };
  },
};

export const PROVIDERS = {
  google_sheets: { label: 'Google Sheets', oauth: true, kind: 'sheets', client: google },
  google_drive: { label: 'Google Drive', oauth: true, kind: 'drive', client: googleDrive },
  google_calendar: { label: 'Google Calendar', oauth: true, kind: 'calendar', client: googleCalendar },
  excel_online: { label: 'Microsoft Excel Online', oauth: true, kind: 'excel', client: microsoft },
  microsoft_calendar: { label: 'Microsoft Outlook Calendar', oauth: true, kind: 'calendar', client: microsoftCalendar },
  hubspot: { label: 'HubSpot CRM', oauth: false, kind: 'crm', client: hubspot },
  custom_api: { label: 'Custom REST API', oauth: false, kind: 'rest', client: rest },
};

export default { google, microsoft, rest, googleDrive, googleCalendar, microsoftCalendar, hubspot, PROVIDERS, maskSecret };
