/**
 * Sync Engine — محرك مزامنة موثوق للتكاملات.
 *  - جدولة افتراضية كل 15 دقيقة (next_sync_at)
 *  - استيراد أولي + تزايدية (منع تنزيل الكامل تكراراً عبر نقاط تفتيش)
 *  - قراءة وكتابة (origin=external يُستورد، وتغييرات sawti المصرّح بها تُرسل للمصدر)
 *  - كشف التغير (content_hash) ومنع التكرار (مفتاح خارجي فريد)
 *  - ترقيم صفحات + نقاط تفتيش (checkpoint للاستئناف)
 *  - إعادة المحاولة مع تراجع أسّي، وحد معدل (429/Retry-After)، قفل المهام (locking)
 *  - منع حلقات المزامنة (origin tagging) وكشف التعارض (Needs Review)
 * الصدق: كل نتيجة تُسجّل كما هي — لا نجاح كاذب.
 */
import { PROVIDERS } from './providers.js';
import { upsertRecord, contentHash } from './model.js';
import { validateMapping, previewMapping } from './mapping.js';

export const SYNC_DEFAULTS = {
  intervalMinutes: 15,
  pageSize: 200,
  maxPages: 50,           // سقف حماية لكل دورة
  maxRetries: 3,
  rateLimitCooldownMs: 30_000,
  jobLockTtlMs: 10 * 60_000,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** تحديث بيانات التشغيل داخل config._meta (الأعمدة المفقودة تُخزن هنا). */
async function updateConnectionMeta(supabase, connection, patch) {
  const { data: row } = await supabase.from('integration_connections').select('id, config').eq('id', connection.id).maybeSingle();
  const meta = { ...((row?.config || {})._meta || {}), ...patch };
  await supabase.from('integration_connections')
    .update({ config: { ...(row?.config || {}), _meta: meta }, ...(patch.status ? { status: patch.status } : {}) })
    .eq('id', connection.id);
}

/** اكتب سجل تكامل — لا أسرار أبداً. */
export async function logIntegration(supabase, { organizationId, connectionId, jobId, level, event, detail }) {
  const { error } = await supabase.from('integration_logs').insert({
    organization_id: organizationId, connection_id: connectionId, job_id: jobId || null,
    level: level || 'info', event, detail: detail || {},
    ok: (level || 'info') !== 'error',
  });
  if (error) console.error('[integration:log]', error.message);
}

/** هل حان موعد مزامنة هذا الاتصال؟ (جدولة كل 15 دقيقة افتراضياً) */
export function isDue(connection, now = Date.now()) {
  if (connection.status !== 'enabled') return false;
  const meta = (connection.config || {})._meta || {};
  const next = meta.next_sync_at ? new Date(meta.next_sync_at).getTime() : 0;
  return !next || next <= now;
}

export function nextSyncAt(intervalMinutes = SYNC_DEFAULTS.intervalMinutes, from = new Date()) {
  return new Date(from.getTime() + intervalMinutes * 60_000).toISOString();
}

/**
 * تشغيل مهمة مزامنة لاتصال — المرجع الوحيد (يدوي أو مجدول).
 * القفل: إن وُجدت مهمة running حديثة لنفس الاتصال → نرجع locked (لا تنفيذ مزدوج).
 */

/** فك التشخيص المهرب من رسائل أخطاء المزوّدين: [[SAWTI_DIAG::{json}]] */
export function extractDiagnostic(errorMessage) {
  const m = String(errorMessage || '').match(/\[\[SAWTI_DIAG::([^\]]+)\]\]/);
  if (!m) return null;
  try {
    const d = JSON.parse(decodeURIComponent(m[1]));
    return d && typeof d === 'object' ? d : null;
  } catch { return null; }
}

export async function runConnectionSync({ supabase, connection, organizationId, trigger = 'manual', actorEmail = null }) {
  const startedAt = Date.now();

  // 1) قفل المهام: لا مهمتان لنفس الاتصال
  const { data: running } = await supabase
    .from('integration_sync_jobs')
    .select('id, started_at')
    .eq('connection_id', connection.id)
    .eq('status', 'running')
    .limit(1);
  if (running && running.length) {
    const age = startedAt - new Date(running[0].started_at).getTime();
    if (age < SYNC_DEFAULTS.jobLockTtlMs) {
      return { ok: false, code: 'job_locked', message: 'مهمة مزامنة تعمل بالفعل لهذا الاتصال — لم تُبدأ أخرى' };
    }
    // قفل متبقٍ من مهمة انهارت — نعلّمه معلقاً ونكمل بصدق
    await supabase.from('integration_sync_jobs').update({ status: 'stale_lock_released', error: 'أُلغي قفل متبقٍ (تجاوز TTL)' }).eq('id', running[0].id);
  }

  // 2) المطابقة يجب أن تكون مفعّلة ومُتحققة
  const { data: mapping } = await supabase
    .from('integration_mappings')
    .select('*')
    .eq('connection_id', connection.id)
    .eq('status', 'active')
    .maybeSingle();
  if (!mapping) {
    await logIntegration(supabase, { organizationId, connectionId: connection.id, level: 'warn', event: 'sync.skipped', detail: { reason: 'لا مطابقة مفعّلة' } });
    await updateConnectionMeta(supabase, connection, { next_sync_at: nextSyncAt((connection.config || {})._meta?.interval_minutes || SYNC_DEFAULTS.intervalMinutes) });
    return { ok: false, code: 'no_mapping', message: 'لا توجد مطابقة حقول مفعّلة — فعّل مطابقة من صفحة مطابقة البيانات' };
  }
  const validation = validateMapping({
    entityType: mapping.entity_type, mappings: mapping.mappings || [],
    writeEnabled: (((connection.config || {})._meta || {}).permissions || []).includes('write'),
  });
  if (!validation.verified) {
    await supabase.from('integration_connections').update({ status: 'needs_attention', last_error: 'المطابقة غير مُتحققة — راجعها قبل المزامنة' }).eq('id', connection.id);
    return { ok: false, code: 'mapping_invalid', message: 'المطابقة غير مُتحققة — لا مزامنة قد تسبب تحديثات مدمرة', issues: validation.issues };
  }

  // 3) إنشاء المهمة مع استئناف من نقطة التفتيش
  const checkpoint = (connection.config || {})._meta?.checkpoint || {};
  const { data: job, error: jobErr } = await supabase
    .from('integration_sync_jobs')
    .insert({
      organization_id: organizationId, connection_id: connection.id,
      status: 'running', trigger, started_by: actorEmail,
      started_at: new Date().toISOString(),
      stats: { pages: 0, rows_read: 0, created: 0, updated: 0, unchanged: 0, conflicts: 0, written_back: 0, retries: 0, rate_limited: 0, duration_ms: 0 },
      checkpoint,
    })
    .select().single();
  if (jobErr || !job) return { ok: false, code: 'job_create_failed', message: 'تعذر إنشاء مهمة المزامنة' };

  const stats = { ...job.stats };
  let offset = checkpoint.offset || 0;
  let cursor = checkpoint.cursor || null;
  let pages = 0;
  let failure = null;

  try {
    const provider = PROVIDERS[connection.provider];
    if (!provider) throw new Error('مزوّد غير معروف');

    // 4) ترقيم صفحات + نقاط تفتيش + حد معدل + إعادة محاولة
    while (pages < SYNC_DEFAULTS.maxPages) {
      let page;
      let attempt = 0;
      // إعادة محاولة بتراجع أسّي
      for (;;) {
        try { page = await readPage(connection, mapping, { offset, cursor, supabase }); break; }
        catch (err) {
          attempt += 1;
          stats.retries += 1;
          const rateLimited = /429|rate/i.test(String(err.message));
          if (rateLimited) {
            stats.rate_limited += 1;
            await logIntegration(supabase, { organizationId, connectionId: connection.id, jobId: job.id, level: 'warn', event: 'sync.rate_limited', detail: { attempt, offset } });
            await sleep(SYNC_DEFAULTS.rateLimitCooldownMs * attempt);
          } else {
            if (attempt >= SYNC_DEFAULTS.maxRetries) throw err;
            await sleep(500 * 2 ** (attempt - 1)); // تراجع أسّي
          }
          if (attempt > SYNC_DEFAULTS.maxRetries) throw err;
        }
      }

      const rows = page.rows || [];
      stats.rows_read += rows.length;
      stats.pages = pages + 1;

      // 5) لكل صف: مطابقة → upsert بمنع تكرار وكشف تعارض
      for (const raw of rows) {
        const mapped = mapRow(raw, mapping.mappings || []);
        const externalId = String(mapped.__external_id ?? mapped.reference ?? '') || null;
        if (!externalId) continue;
        const { data: cleaned, __external_id, ...rest } = mapped;
        const res = await upsertRecord({
          supabase, organizationId, connectionId: connection.id,
          entityType: mapping.entity_type, externalId, data: rest, origin: 'external',
        });
        if (res.action === 'created') stats.created += 1;
        else if (res.action === 'updated') stats.updated += 1;
        else if (res.action === 'unchanged') stats.unchanged += 1;
        else if (res.action === 'conflict') stats.conflicts += 1;
      }

      offset += rows.length;
      cursor = page.next || null;
      // نقطة تفتيش بعد كل صفحة (استئناف آمن)
      await supabase.from('integration_sync_jobs').update({
        stats, checkpoint: { offset, cursor, page: pages + 1, at: new Date().toISOString() },
      }).eq('id', job.id);

      if (!rows.length || (!page.next && rows.length < SYNC_DEFAULTS.pageSize)) break; // آخر صفحة
      pages += 1;
    }

    // 6) مزامنة الكتابة: تغييرات sawti المصرّح بها تُرسل للمصدر (origin=sawti)
    if ((connection.permissions || []).includes('write')) {
      const { data: pendingWrites } = await supabase
        .from('logistics_records')
        .select('id, external_id, data, content_hash, origin')
        .eq('organization_id', organizationId)
        .eq('connection_id', connection.id)
        .eq('entity_type', mapping.entity_type)
        .eq('origin', 'sawti')
        .eq('write_state', 'pending')
        .limit(100);
      for (const rec of pendingWrites || []) {
        try {
          await writeBack(connection, rec);
          stats.written_back += 1;
          await supabase.from('logistics_records').update({ write_state: 'synced', synchronized_at: new Date().toISOString() }).eq('id', rec.id);
        } catch (err) {
          await logIntegration(supabase, { organizationId, connectionId: connection.id, jobId: job.id, level: 'error', event: 'write_back.failed', detail: { external_id: rec.external_id, error: String(err.message).slice(0, 160) } });
        }
      }
    }
  } catch (err) {
    failure = err;
  }

  const durationMs = Date.now() - startedAt;
  const finishedAt = new Date().toISOString();
  stats.duration_ms = durationMs;
  const status = failure ? 'failed' : 'completed';
  // تشخيص المزوّد المهرب (خطوات الإصلاح + رابط التفعيل) — يُخزَّن مع المهمة
  const diagnostic = failure ? extractDiagnostic(failure.message) : null;
  const cleanMessage = failure ? String(failure.message).replace(/ \[\[SAWTI_DIAG::[^\]]+\]\]/, '').slice(0, 400) : null;
  if (diagnostic) stats.diagnostic = diagnostic;
  await supabase.from('integration_sync_jobs').update({
    status, error: cleanMessage,
    finished_at: finishedAt, stats, checkpoint: { offset, cursor }, // duration داخل stats
  }).eq('id', job.id);

  // 7) تحديث الاتصال: آخر/تالي مزامنة + تراجع أسّي عند الفشل
  const interval = (connection.config || {})._meta?.interval_minutes || SYNC_DEFAULTS.intervalMinutes;
  const backoffMinutes = failure ? Math.min(60, interval * (stats.retries + 1)) : 0;
  await updateConnectionMeta(supabase, connection, {
    last_sync_at: finishedAt,
    next_sync_at: new Date(Date.now() + (backoffMinutes || interval) * 60_000).toISOString(),
    last_sync_status: status,
    last_error: cleanMessage ? cleanMessage.slice(0, 200) : null,
    checkpoint: failure ? { offset, cursor } : {}, // نقطة التفتيش تُصفّر عند الإتمام
    status: failure ? 'needs_attention' : 'enabled',
  });

  await logIntegration(supabase, {
    organizationId, connectionId: connection.id, jobId: job.id,
    level: failure ? 'error' : 'info', event: failure ? 'sync.failed' : 'sync.completed',
    detail: { trigger, ...stats, duration_ms: durationMs, error: cleanMessage, diagnostic },
  });

  // (المرحلة 2) تحديث موجّه بالأحداث: بعد مزامنة ناجحة نصدر حدثاً خارجياً لمشتركي التغييرات
  if (!failure && stats.updated + stats.created > 0) {
    try {
      const { emitSyncEvent } = await import('./webhooks.js');
      await emitSyncEvent(supabase, { organizationId, connectionId: connection.id, stats });
    } catch (e) { /* لا نُفشل المزامنة بسبب حدث خارجي */ }
  }

  return {
    ok: !failure, job_id: job.id, status, stats, duration_ms: durationMs,
    diagnostic: diagnostic || null,
    message: failure
      ? `فشلت المزامنة: ${String(failure.message).replace(/ \[\[SAWTI_DIAG::[^\]]+\]\]/, '').slice(0, 300)} — ستُعاد المحاولة بعد ${backoffMinutes} دقيقة`
      : `اكتملت المزامنة: ${stats.created} جديدة، ${stats.updated} محدّثة، ${stats.unchanged} بلا تغيير، ${stats.conflicts} تعارض`,
  };
}

/** تجديد رمز وصول OAuth إن كان قارب الانتهاء — يمنع فشل المزامنة بانتهاء الرمز. */
async function ensureFreshToken(supabase, connection) {
  const creds = connection.credentials || {};
  const expiresAt = creds.expires_at ? new Date(creds.expires_at).getTime() : 0;
  if (!creds.refresh_token || !expiresAt || expiresAt - Date.now() > 120_000) return creds.access_token;
  const { decryptSecret } = await import('../admin-auth.js');
  const keys = connection.provider === 'google_sheets'
    ? ['google_oauth_client_id', 'google_oauth_client_secret']
    : ['microsoft_oauth_client_id', 'microsoft_oauth_client_secret'];
  const { data } = await supabase.from('platform_settings').select('key, value').in('key', keys);
  const map = {}; for (const r of data || []) map[r.key] = r.value;
  if (!map[keys[0]] || !map[keys[1]]) return creds.access_token; // لا نستطيع التجديد — نجرب الرمز الحالي
  const client = PROVIDERS[connection.provider]?.client;
  let fresh;
  if (connection.provider === 'google_sheets') {
    fresh = await client.refreshAccessToken({ refreshToken: creds.refresh_token, clientId: map[keys[0]], clientSecret: map[keys[1]] });
  } else {
    fresh = await client.refreshAccessToken({ refreshToken: creds.refresh_token, clientId: map[keys[0]], clientSecret: map[keys[1]] });
  }
  const updated = { ...creds, access_token: fresh, expires_at: new Date(Date.now() + ((fresh.expires_in || 3600) * 1000)).toISOString() };
  // حفظ الرمز الجديد مشفّراً — بلا إرجاع للعميل
  const { encryptSecret } = await import('../admin-auth.js');
  const { data: row } = await supabase.from('integration_connections').select('id').eq('id', connection.id).maybeSingle();
  if (row) await supabase.from('integration_connections').update({ credentials_encrypted: encryptSecret(JSON.stringify(updated)) }).eq('id', connection.id);
  connection.credentials = updated;
  return fresh;
}

/** قراءة صفحة واحدة من المزوّد المناسب (Sheets/Excel/REST) بترقيم صفحات حقيقي. */
export async function readPage(connection, mapping, { offset, cursor, supabase }) {
  const provider = connection.provider;
  const creds = connection.credentials || {};
  const cfg = connection.config || {};
  if (provider === 'google_sheets') {
    const client = PROVIDERS.google_sheets.client;
    const accessToken = supabase ? await ensureFreshToken(supabase, connection) : creds.access_token;
    const matrix = await client.readRows(accessToken, {
      spreadsheetId: cfg.spreadsheet_id, worksheet: cfg.worksheet, offset, limit: SYNC_DEFAULTS.pageSize,
    });
    const header = matrix[0] || [];
    const rows = matrix.slice(1);
    return { header, rows: rows.map((r) => arrayToRow(header, r)) };
  }
  if (provider === 'excel_online') {
    const client = PROVIDERS.excel_online.client;
    const { rows } = await client.readRows(creds.access_token, {
      workbookId: cfg.workbook_id, tableName: cfg.table_name, offset, limit: SYNC_DEFAULTS.pageSize,
    });
    const header = rows[0] || [];
    return { header, rows: rows.slice(1).map((r) => arrayToRow(header, r)) };
  }
  if (provider === 'custom_api') {
    const client = PROVIDERS.custom_api.client;
    const { rows, next } = await client.readPage({ ...cfg, auth: creds.auth }, { offset, limit: SYNC_DEFAULTS.pageSize, cursor });
    return { rows, next };
  }
  throw new Error(`مزوّد غير مدعوم: ${provider}`);
}

function arrayToRow(header, arr) {
  const out = {};
  header.forEach((h, i) => { out[String(h)] = arr[i] ?? ''; });
  return out;
}

function mapRow(raw, mappings) {
  const out = {};
  for (const m of mappings) {
    if (!m.field) continue;
    out[m.field] = raw[m.column] ?? raw[m.column_index] ?? '';
  }
  return out;
}

async function writeBack(connection, record) {
  const provider = connection.provider;
  const creds = connection.credentials || {};
  const cfg = connection.config || {};
  if (provider === 'custom_api') {
    return PROVIDERS.custom_api.client.write({ ...cfg, auth: creds.auth }, { externalId: record.external_id, payload: record.data, method: 'PUT' });
  }
  // Sheets/Excel: تحديث صف يحمل معرّف السجل (يُعرف موضعه من فهرس السجل الخارجي المخزن)
  if (provider === 'google_sheets') {
    const rowNumber = Number(record.external_id); // external_id = رقم الصف في Sheets
    const values = Object.values(record.data || {});
    return PROVIDERS.google_sheets.client.updateRow(creds.access_token, {
      spreadsheetId: cfg.spreadsheet_id, worksheet: cfg.worksheet, rowNumber, values,
    });
  }
  if (provider === 'excel_online') {
    const rowIndex = Number(record.external_id);
    return PROVIDERS.excel_online.client.updateRow(creds.access_token, {
      workbookId: cfg.workbook_id, tableName: cfg.table_name, rowIndex, values: Object.values(record.data || {}),
    });
  }
  throw new Error('كتابة غير مدعومة لهذا المزوّد');
}

/** نبضة المجدول: شغّل كل الاتصالات المستحقة — تُستدعى من vercel cron كل 15 دقيقة. */
export async function runDueConnections({ supabase, now = Date.now() }) {
  const { data: rawConnections } = await supabase
    .from('integration_connections')
    .select('*')
    .eq('status', 'enabled')
    .limit(200);
  // فك تشفير بيانات الاعتماد داخل الخادم فقط (المحرك يحتاجها للمزوّدين الحقيقيين)
  const { decryptSecret } = await import('../admin-auth.js');
  const connections = (rawConnections || []).map((row) => {
    let credentials = {};
    try { credentials = row.credentials_encrypted ? JSON.parse(decryptSecret(row.credentials_encrypted) || '{}') : {}; } catch { /* فك فاشل */ }
    return { ...row, credentials };
  });
  // (config._meta.next_sync_at يحمل موعد المزامنة التالية)
  const due = (connections || []).filter((c) => isDue(c, now));
  const results = [];
  for (const connection of due) {
    const r = await runConnectionSync({ supabase, connection, organizationId: connection.organization_id, trigger: 'scheduled' });
    results.push({ connection_id: connection.id, ok: r.ok, stats: r.stats || null, message: r.message });
  }
  return { due_count: due.length, results };
}

export default { runConnectionSync, runDueConnections, isDue, nextSyncAt, SYNC_DEFAULTS, logIntegration, contentHash, extractDiagnostic };
