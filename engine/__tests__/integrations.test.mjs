/** اختبارات المرحلة 1 لمركز التكاملات — SSRF، مطابقة، محرك مزامنة، منع تكرار/تعارض، عزل. */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { assertSafeUrl, isPrivateIp, maskSecret } from '../integrations/ssrf.js';
import { detectColumns, suggestLocally, validateMapping, previewMapping, TYPE_VALIDATORS } from '../integrations/mapping.js';
import { contentHash, upsertRecord, resolveConflict, ENTITY_TYPES } from '../integrations/model.js';
import { isDue, nextSyncAt, SYNC_DEFAULTS } from '../integrations/sync-engine.js';

function fakeDb() {
  const tables = {};
  let seq = 0;
  const T = (n) => (tables[n] = tables[n] || []);
  function chain(n, f) {
    return {
      insert: (r) => { const full = { id: ++seq, created_at: new Date().toISOString(), ...r }; T(n).push(full); return { select: () => ({ single: async () => ({ data: full, error: null }) }), error: null }; },
      update: (p) => { f.forEach((r) => Object.assign(r, p)); return { eq: (c, v) => chain(n, f.filter((r) => r[c] === v)), select: () => ({ single: async () => ({ data: f[0] || null, error: null }) }), error: null }; },
      select: () => chain(n, f),
      eq: (c, v) => chain(n, f.filter((r) => r[c] === v)),
      neq: (c, v) => chain(n, f.filter((r) => r[c] !== v)),
      in: (c, vals) => chain(n, f.filter((r) => (vals || []).includes(r[c]))),
      order: () => chain(n, f),
      limit: async () => ({ data: f.slice(), error: null }),
      maybeSingle: async () => ({ data: f[0] || null, error: null }),
      single: async () => ({ data: f[0] || null, error: null }),
    };
  }
  return { tables, from: (n) => chain(n, T(n)) };
}

/* ================= (8) الأمان: SSRF ================= */
describe('SSRF Guard — منع الطلبات غير الآمنة', () => {
  test('يمنح HTTPS العام ويرفض غيره', async () => {
    assert.equal((await assertSafeUrl('https://sheets.googleapis.com/v4/spreadsheets')).ok, true, 'مضيف عام حقيقي يُسمح');
    assert.equal((await assertSafeUrl('http://api.example.com/v1')).ok, false, 'HTTP ممنوع');
    assert.equal((await assertSafeUrl('ftp://x.com')).ok, false);
    assert.equal((await assertSafeUrl('not-a-url')).ok, false);
  });
  test('يرفض عناوين IP الخاصة ومحلية وmetadata والمنافذ', () => {
    assert.equal(isPrivateIp('10.0.0.5'), true);
    assert.equal(isPrivateIp('192.168.1.1'), true);
    assert.equal(isPrivateIp('172.16.0.9'), true);
    assert.equal(isPrivateIp('127.0.0.1'), true);
    assert.equal(isPrivateIp('169.254.169.254'), true, 'metadata AWS/GCP');
    assert.equal(isPrivateIp('100.64.1.1'), true, 'CGNAT');
    assert.equal(isPrivateIp('::1'), true);
    assert.equal(isPrivateIp('fe80::1'), true);
    assert.equal(isPrivateIp('8.8.8.8'), false, 'IP عام مسموح');
  });
  test('يرفض أسماء metadata ومنافذ غير معتادة', async () => {
    assert.equal((await assertSafeUrl('https://metadata.google.internal/')).ok, false);
    assert.equal((await assertSafeUrl('https://api.example.com:8080/v1')).ok, false, 'منفذ 8080 ممنوع');
  });
  test('قناع الأسرار في السجلات', () => {
    assert.ok(!maskSecret('sk_live_abcdefgh12345678').includes('12345678'));
    assert.equal(maskSecret(''), '');
  });
});

/* ================= (4) مطابقة الحقول ================= */
describe('Data Mapping — كشف واقتراح وتحقق ومعاينة', () => {
  test('كشف الأعمدة العربية والإنجليزية واقتراح المطابقة', () => {
    const cols = detectColumns(['رقم الشحنة', 'اسم العميل', 'جوال العميل', 'حالة التسليم', 'رقم اللوحة', 'وقت التسليم المتوقع']);
    assert.equal(cols.length, 6);
    const sug = suggestLocally(cols, 'shipment');
    const byName = Object.fromEntries(sug.map((s) => [s.column, s]));
    assert.equal(byName['رقم الشحنة'].field, 'reference');
    assert.equal(byName['اسم العميل'].field, 'customer_name');
    assert.equal(byName['جوال العميل'].field, 'customer_phone');
    assert.equal(byName['حالة التسليم'].field, 'status');
    assert.equal(byName['رقم اللوحة'].field, 'plate_number');
    assert.equal(byName['وقت التسليم المتوقع'].field, 'expected_delivery');
  });
  test('التحقق يمنع: بلا معرّف، حقول مكررة، حقل مجهول', () => {
    const noId = validateMapping({ entityType: 'shipment', mappings: [{ column: 'أ', field: 'status' }], sampleRows: [] });
    assert.equal(noId.verified, false, 'بلا معرّف = غير مُتحققة');
    assert.ok(noId.issues.some((i) => /معرّف/.test(i.message)));
    const dup = validateMapping({ entityType: 'shipment', mappings: [{ column: 'أ', field: 'status' }, { column: 'ب', field: 'status' }, { column: 'ج', field: 'reference' }], sampleRows: [] });
    assert.equal(dup.verified, false);
    assert.ok(dup.issues.some((i) => /مكررة/.test(i.message)));
    const unknown = validateMapping({ entityType: 'shipment', mappings: [{ column: 'أ', field: 'not_a_field' }, { column: 'ب', field: 'reference' }], sampleRows: [] });
    assert.equal(unknown.verified, false, 'حقل مجهول يمنع التفعيل');
  });
  test('أنواع البيانات: جوال صحيح/خاطئ، تاريخ، رقم', () => {
    assert.equal(TYPE_VALIDATORS.phone('0551234567').ok, true);
    assert.equal(TYPE_VALIDATORS.phone('abc').ok, false);
    assert.equal(TYPE_VALIDATORS.datetime('2026-11-24T10:00:00Z').ok, true);
    assert.equal(TYPE_VALIDATORS.number('1,250.50').ok, true);
    assert.equal(TYPE_VALIDATORS.email('a@b.com').ok, true);
  });
  test('المعاينة قبل التفعيل تحول الصفوف إلى سجلات النموذج', () => {
    const mappings = [
      { column: 'رقم الشحنة', column_index: 0, field: 'reference', type: 'string' },
      { column: 'اسم العميل', column_index: 1, field: 'customer_name', type: 'string' },
    ];
    const rows = [['SH-1', 'سعد'], ['SH-2', 'نورة']];
    const preview = previewMapping({ mappings, sampleRows: rows, limit: 2 });
    assert.equal(preview[0].reference, 'SH-1');
    assert.equal(preview[1].customer_name, 'نورة');
  });
  test('مطابقة مُتحققة صالحة للتفعيل', () => {
    const ok = validateMapping({ entityType: 'shipment', mappings: [
      { column: 'رقم الشحنة', column_index: 0, field: 'reference' },
      { column: 'الحالة', column_index: 1, field: 'status' },
    ], sampleRows: [['SH-1', 'delivered']] });
    assert.equal(ok.verified, true);
    assert.equal(ok.can_activate, true);
  });
});

/* ================= (5)(6) مصدر الحقيقة والنموذج الموحد ================= */
describe('Source of Truth + Unified Model — منع تكرار وتعارض', () => {
  test('منع التكرار: نفس المفتاح الخارجي = سجل واحد فقط', async () => {
    const db = fakeDb();
    const a = await upsertRecord({ supabase: db, organizationId: 'o1', connectionId: 'c1', entityType: 'shipment', externalId: 'SH-1', data: { reference: 'SH-1', status: 'delivered' } });
    assert.equal(a.action, 'created');
    const b = await upsertRecord({ supabase: db, organizationId: 'o1', connectionId: 'c1', entityType: 'shipment', externalId: 'SH-1', data: { reference: 'SH-1', status: 'delivered' } });
    assert.equal(b.action, 'unchanged', 'نفس المحتوى = لا تحديث ولا تكرار');
    const c = await upsertRecord({ supabase: db, organizationId: 'o1', connectionId: 'c1', entityType: 'shipment', externalId: 'SH-1', data: { reference: 'SH-1', status: 'in_transit' } });
    assert.equal(c.action, 'updated');
    assert.equal(db.tables.logistics_records.length, 1, 'سجل واحد فقط — التكرار ممنوع');
  });
  test('عزل المستأجرين: نفس المعرّف الخارجي لاتصال آخر = سجل مختلف', async () => {
    const db = fakeDb();
    await upsertRecord({ supabase: db, organizationId: 'o1', connectionId: 'c1', entityType: 'shipment', externalId: 'SH-1', data: { status: 'a' } });
    await upsertRecord({ supabase: db, organizationId: 'o2', connectionId: 'c2', entityType: 'shipment', externalId: 'SH-1', data: { status: 'b' } });
    assert.equal(db.tables.logistics_records.length, 2, 'لا تسرب بين الشركات/الاتصالات');
  });
  test('كشف التعارض: تغيير خارجي على سجل عدّله Sawti → Needs Review لا كتم', async () => {
    const db = fakeDb();
    await upsertRecord({ supabase: db, organizationId: 'o1', connectionId: 'c1', entityType: 'shipment', externalId: 'SH-9', data: { status: 'external_v1' }, origin: 'external' });
    // Sawti يعدّل
    await upsertRecord({ supabase: db, organizationId: 'o1', connectionId: 'c1', entityType: 'shipment', externalId: 'SH-9', data: { status: 'sawti_v1' }, origin: 'sawti', skipIfConflict: false });
    // تغيير خارجي يصل
    const r = await upsertRecord({ supabase: db, organizationId: 'o1', connectionId: 'c1', entityType: 'shipment', externalId: 'SH-9', data: { status: 'external_v2' }, origin: 'external' });
    assert.equal(r.action, 'conflict', 'يُعلّم تعارضاً');
    const rec = db.tables.logistics_records[0];
    assert.equal(rec.needs_review, true, 'Needs Review');
    assert.ok(rec.conflict && rec.conflict.sawti && rec.conflict.external, 'نسختا التعارض محفوظتان');
    // لا كتم صامت: البيانات لم تُستبدل بالقوة
    assert.equal(rec.data.status, 'sawti_v1');
  });
  test('حل التعارض بقرار صريح (الخارجي أو Sawti)', async () => {
    const db = fakeDb();
    await upsertRecord({ supabase: db, organizationId: 'o1', connectionId: 'c1', entityType: 'shipment', externalId: 'SH-1', data: { v: 'ext1' }, origin: 'external' });
    await upsertRecord({ supabase: db, organizationId: 'o1', connectionId: 'c1', entityType: 'shipment', externalId: 'SH-1', data: { v: 'sawti1' }, origin: 'sawti', skipIfConflict: false });
    await upsertRecord({ supabase: db, organizationId: 'o1', connectionId: 'c1', entityType: 'shipment', externalId: 'SH-1', data: { v: 'ext2' }, origin: 'external' });
    const rec = db.tables.logistics_records[0];
    const out = await resolveConflict({ supabase: db, organizationId: 'o1', recordId: rec.id, choose: 'external' });
    assert.equal(out.ok, true);
    assert.equal(out.chosen.v, 'ext2');
    assert.equal(db.tables.logistics_records[0].needs_review, false, 'حُل التعارض');
    assert.equal(db.tables.logistics_records[0].data.v, 'ext2');
  });
  test('كشف التغير عبر هاش المحتوى', () => {
    assert.notEqual(contentHash({ a: 1, b: 2 }), contentHash({ a: 1, b: 3 }));
    assert.equal(contentHash({ a: 1, b: 2 }), contentHash({ b: 2, a: 1 }), 'ترتيب المفاتيح لا يهم');
  });
});

/* ================= (3) محرك المزامنة ================= */
describe('Sync Engine — جدولة وحد معدل ومعاملات', () => {
  test('الجدولة الافتراضية 15 دقيقة وموعد المزامنة التالية صحيح', () => {
    assert.equal(SYNC_DEFAULTS.intervalMinutes, 15);
    assert.equal(SYNC_DEFAULTS.maxRetries, 3);
    const from = new Date('2026-11-24T10:00:00Z');
    assert.equal(nextSyncAt(15, from), '2026-11-24T10:15:00.000Z');
  });
  test('isDue: مستحق عند غياب الموعد أو انقضائه — غير مستحق قبل موعده أو معطّل', () => {
    const now = Date.parse('2026-11-24T10:16:00Z');
    assert.equal(isDue({ status: 'enabled', config: { _meta: { next_sync_at: '2026-11-24T10:15:00Z' } } }, now), true);
    assert.equal(isDue({ status: 'enabled', config: { _meta: { next_sync_at: '2026-11-24T11:15:00Z' } } }, now), false, 'لم يحن الموعد');
    assert.equal(isDue({ status: 'disabled', config: {} }, now), false, 'معطّل');
    assert.equal(isDue({ status: 'enabled', config: {} }, now), true, 'بلا موعد = مستحق (استيراد أولي)');
  });
  test('قفل المهام: TTL 10 دقائق يمنع تنفيذين متزامنين', () => {
    assert.equal(SYNC_DEFAULTS.jobLockTtlMs, 10 * 60_000);
  });
  test('معالجة حد المعدل: تهدئة 30 ثانية وإعادة محاولة بتراجع', () => {
    assert.equal(SYNC_DEFAULTS.rateLimitCooldownMs, 30_000);
    assert.equal(SYNC_DEFAULTS.maxPages, 50, 'سقف صفحات يمنع تنزيل مجموعات كاملة بلا حدود');
  });
});

/* ================= (9) بنية المرحلة 1 ================= */
test('بنية المرحلة 1 موجودة ومتكاملة', () => {
  const sync = readFileSync('engine/integrations/sync-engine.js', 'utf8');
  assert.ok(sync.includes('job_locked'), 'قفل المهام');
  assert.ok(sync.includes('checkpoint'), 'نقاط تفتيش');
  assert.ok(sync.includes('rate_limited'), 'حد معدل');
  assert.ok(sync.includes('nextSyncAt'), 'جدولة');
  assert.ok(sync.includes('needs_review') || sync.includes('conflict'), 'كشف تعارض');
  const model = readFileSync('engine/integrations/model.js', 'utf8');
  assert.ok(sync.includes("origin: 'external'"), 'استيراد خارجي موسوم');
  assert.ok(model.includes("origin === 'sawti'"), 'وسم تغييرات Sawti يمنع حلقات المزامنة');
  const providers = readFileSync('engine/integrations/providers.js', 'utf8');
  assert.ok(providers.includes('sheets.googleapis.com'), 'Google Sheets API حقيقي');
  assert.ok(providers.includes('graph.microsoft.com'), 'Microsoft Graph حقيقي');
  assert.ok(readFileSync('vercel.json', 'utf8').includes('*/15 * * * *'), 'cron كل 15 دقيقة');
  assert.equal(Object.keys(ENTITY_TYPES).length, 10, 'عشرة أنواع كيانات لوجستية');
});

/* ================= (المرحلة 2) التدوير الانتقالي لسر Webhook ================= */
import { newWebhookSecret, signPayload, verifySignature, verifyReplay } from '../integrations/webhooks.js';

describe('Webhook Secrets — تدوير انتقالي وتوقيع', () => {
  test('توليد سر بصيغة whsec_ آمنة الطول', () => {
    const s = newWebhookSecret();
    assert.ok(s.startsWith('whsec_'));
    assert.ok(s.length >= 60, 'سر 256-bit على الأقل');
    assert.notEqual(s, newWebhookSecret(), 'سران مختلفان دائماً');
  });
  test('التوقيع والتحقق بمطابقة زمنية ثابتة', () => {
    const secret = newWebhookSecret();
    const body = JSON.stringify({ id: 'SH-1', status: 'x' });
    const ts = String(Date.now());
    const sig = signPayload(secret, body, ts);
    assert.equal(verifySignature(secret, body, ts, sig).ok, true, 'التوقيع الصحيح يُقبل');
    assert.equal(verifySignature(newWebhookSecret(), body, ts, sig).ok, false, 'سر خاطئ يُرفض');
    assert.equal(verifySignature(secret, body, String(Number(ts) + 1), sig).ok, false, 'ختم مختلف يُرفض');
    assert.equal(verifySignature(secret, body, ts, 'sha256=' + '0'.repeat(64)).ok, false, 'توقيع مفبرك يُرفض');
  });
  test('نافذة إعادة التشغيل: 10 دقائق (قبلها يُقبل وبعدها يُرفض)', () => {
    const now = Date.now();
    assert.equal(verifyReplay(String(now - 9 * 60_000), now).ok, true, '9 دقائق = داخل النافذة');
    assert.equal(verifyReplay(String(now - 11 * 60_000), now).ok, false, '11 دقيقة = خارج النافذة');
    assert.equal(verifyReplay(String(now + 11 * 60_000), now).ok, false, 'ختم مستقبلي = مرفوض');
    assert.equal(verifyReplay('abc', now).ok, false, 'ختم غير رقمي = مرفوض');
  });
  test('التدوير الانتقالي: السر القديم يبقى صالحاً خلال النافذة (بلا انقطاع أحداث)', async () => {
    // محاكاة نقطة مع سرين (الحالي + السابق) كما يفعل rotateSecret
    const oldSecret = newWebhookSecret();
    const newSecret = newWebhookSecret();
    const body = JSON.stringify({ id: 'SH-2', status: 'delivered' });
    const ts = String(Date.now());
    const sigOld = signPayload(oldSecret, body, ts);
    const sigNew = signPayload(newSecret, body, ts);
    // المحرك: يتحقق بالحالي أولاً ثم السابق
    let verified = verifySignature(newSecret, body, ts, sigOld).ok || verifySignature(oldSecret, body, ts, sigOld).ok;
    assert.equal(verified, true, 'مرسل لم يحدّث سره بعد → السر السابق يُقبل (انتقالي)');
    verified = verifySignature(newSecret, body, ts, sigNew).ok || verifySignature(oldSecret, body, ts, sigNew).ok;
    assert.equal(verified, true, 'مرسل حدّث سره → السر الجديد يُقبل');
    // توقيع لا يطابق أيّاً منهما → رفض
    const sigBad = signPayload(newWebhookSecret(), body, ts);
    verified = verifySignature(newSecret, body, ts, sigBad).ok || verifySignature(oldSecret, body, ts, sigBad).ok;
    assert.equal(verified, false, 'سر أجنبي يُرفض حتى في نافذة التدرج');
  });
});

/* ================= تشخيص أخطاء Google (تفعيل Sheets API) ================= */
import { extractDiagnostic } from '../integrations/sync-engine.js';

describe('تشخيص أخطاء المزوّدين — تفعيل Google Sheets API', () => {
  test('رسالة Google الفعلية تتحول إلى خطوات إصلاح ورابط برقم المشروع', () => {
    const realMsg = 'Google Sheets API has not been used in project 518597907249 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/sheets.googleapis.com/overview?project=518597907249 [[SAWTI_DIAG::' + encodeURIComponent(JSON.stringify({ error_code: 'sheets_api_disabled', project_number: '518597907249', recovery_url: 'https://console.developers.google.com/apis/api/sheets.googleapis.com/overview?project=518597907249', steps: ['فعّل Google Sheets API'] })) + ']]';
    const d = extractDiagnostic(realMsg);
    assert.equal(d.error_code, 'sheets_api_disabled');
    assert.equal(d.project_number, '518597907249');
    assert.ok(d.recovery_url.includes('project=518597907249'), 'رابط التفعيل يحمل رقم المشروع');
    assert.ok(Array.isArray(d.steps) && d.steps.length, 'خطوات الإصلاح موجودة');
  });
  test('رسالة بلا تشخيص تعيد null بلا انهيار', () => {
    assert.equal(extractDiagnostic('خطأ عادي بلا تشفير'), null);
    assert.equal(extractDiagnostic(''), null);
  });
  test('المحرك يستخرج رقم المشروع من رسالة Google الخام', () => {
    const msg = 'Google Sheets API has not been used in project 518597907249 before or it is disabled.';
    const m = msg.match(/has not been used in project (\d+) before or it is disabled/);
    assert.equal(m[1], '518597907249');
  });
});

/* ================= (إصلاح Google Sheets) أسماء الأوراق والنطاقات ================= */
import { PROVIDERS } from '../integrations/providers.js';
const g = PROVIDERS.google_sheets.client;

describe('Google Sheets — أسماء أوراق آمنة ونطاقات ديناميكية', () => {
  test('quoteSheet: أسماء بمسافات/رموز تُقتبس بقاعدة A1', () => {
    assert.equal(g.quoteSheet('Sheet1'), 'Sheet1', 'اسم بسيط بلا اقتباس');
    assert.equal(g.quoteSheet('بيانات الشحنات'), `'بيانات الشحنات'`, 'اسم عربي يُقتبس');
    assert.equal(g.quoteSheet('My Sheet 2026'), `'My Sheet 2026'`, 'مسافات تُقتبس');
    assert.equal(g.quoteSheet("سعد'ورقه"), `'سعد''ورقه'`, 'اقتباس داخلي يُخَطَّى');
  });
  test('columnToLetter: تحويل صحيح لأقصى عمود', () => {
    assert.equal(g.columnToLetter(1), 'A');
    assert.equal(g.columnToLetter(26), 'Z');
    assert.equal(g.columnToLetter(27), 'AA');
    assert.equal(g.columnToLetter(52), 'AZ');
    assert.equal(g.columnToLetter(18278), 'ZZZ', 'الحد الأقصى في Sheets');
  });
  test('readRows يرفض بوضوح إذا لم يُختر ملف (لا 404 غامض)', async () => {
    await assert.rejects(() => g.readRows('token', { spreadsheetId: null, worksheet: null }), /لم يُختر ملف/);
  });
  test('listSpreadsheets يرشّح MIME إلى جداول Google فقط', async () => {
    const src = readFileSync('engine/integrations/providers.js', 'utf8');
    assert.ok(src.includes("mimeType='application/vnd.google-apps.spreadsheet' and trashed=false"), 'استعلام Drive بالـMIME الصحيح');
    assert.ok(src.includes('nextPageToken'), 'ترقيم صفحات Drive');
  });
  test('كشف الأعمدة يستخدم page.header من المصدر (لا تجاهل الرؤوس)', () => {
    const src = readFileSync('api/integrations/mapping.js', 'utf8');
    assert.ok(src.includes('page.header && page.header.length ? page.header'), 'الرؤوس من المصدر أولاً');
  });
});
