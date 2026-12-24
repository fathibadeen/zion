/**
 * اختبارات المزودات الإضافية للتكاملات: Google Drive، Google Calendar،
 * Microsoft Outlook Calendar، وHubSpot CRM — بعملاء HTTP حقيقيين وfetch محاكى.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PROVIDERS, googleDrive, googleCalendar, microsoftCalendar, hubspot,
} from '../integrations/providers.js';

function withFetch(handler, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => handler(String(url), opts);
  return Promise.resolve()
    .then(fn)
    .finally(() => { globalThis.fetch = original; });
}

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('المزودات الجديدة مسجلة في PROVIDERS', () => {
  for (const key of ['google_drive', 'google_calendar', 'microsoft_calendar', 'hubspot']) {
    assert.ok(PROVIDERS[key], `المزود ${key} غير مسجل`);
    assert.ok(PROVIDERS[key].label);
    assert.ok(PROVIDERS[key].client);
  }
  assert.equal(PROVIDERS.google_drive.oauth, true);
  assert.equal(PROVIDERS.google_calendar.oauth, true);
  assert.equal(PROVIDERS.microsoft_calendar.oauth, true);
  assert.equal(PROVIDERS.hubspot.oauth, false);
});

test('Google Drive: سرد الملفات وقراءة مستند Google نصاً', async () => {
  const calls = [];
  await withFetch(async (url, opts) => {
    calls.push({ url, method: opts.method || 'GET' });
    if (url.includes('/files?') && url.includes('fields=files')) {
      return jsonResponse({ files: [{ id: 'f1', name: 'دليل', mimeType: 'application/vnd.google-apps.document', modifiedTime: '2026-12-01T00:00:00Z', webViewLink: 'https://docs.google.com/x' }] });
    }
    if (url.includes('fields=id,name,mimeType')) {
      return jsonResponse({ id: 'f1', name: 'دليل', mimeType: 'application/vnd.google-apps.document' });
    }
    if (url.includes('/export?mimeType=text/plain')) {
      return new Response('محتوى الدليل النصي', { status: 200 });
    }
    return jsonResponse({ error: { message: 'unexpected ' + url } }, 400);
  }, async () => {
    const files = await googleDrive.listFiles('tok', { query: 'دليل' });
    assert.equal(files.length, 1);
    assert.equal(files[0].id, 'f1');
    assert.match(calls[0].url, /name(\+|%20)contains/);
    const file = await googleDrive.readFileText('tok', { fileId: 'f1' });
    assert.equal(file.name, 'دليل');
    assert.equal(file.text, 'محتوى الدليل النصي');
  });
});

test('Google Drive: نوع ملف غير مدعوم يعطي خطأ واضحاً', async () => {
  await withFetch(async (url) => {
    if (url.includes('fields=id,name,mimeType')) return jsonResponse({ id: 'f2', name: 'صورة', mimeType: 'image/png' });
    return jsonResponse({}, 400);
  }, async () => {
    await assert.rejects(() => googleDrive.readFileText('tok', { fileId: 'f2' }), /غير مدعوم/);
  });
});

test('Google Calendar: قراءة الأحداث وإنشاء حدث', async () => {
  let createdBody = null;
  await withFetch(async (url, opts) => {
    if (url.includes('/events?') && (opts.method || 'GET') === 'GET') {
      return jsonResponse({ items: [{ id: 'e1', summary: 'موعد', start: { dateTime: '2026-12-20T10:00:00+03:00' }, end: { dateTime: '2026-12-20T10:30:00+03:00' }, attendees: [{ email: 'a@b.c' }] }] });
    }
    if (url.endsWith('/events') && opts.method === 'POST') {
      createdBody = JSON.parse(opts.body);
      return jsonResponse({ id: 'e2', summary: createdBody.summary, htmlLink: 'https://calendar.google.com/x', start: createdBody.start, end: createdBody.end });
    }
    return jsonResponse({}, 400);
  }, async () => {
    const events = await googleCalendar.listEvents('tok', { timeMin: '2026-12-20T00:00:00Z' });
    assert.equal(events.length, 1);
    assert.equal(events[0].summary, 'موعد');
    assert.deepEqual(events[0].attendees, ['a@b.c']);
    const created = await googleCalendar.createEvent('tok', {
      summary: 'حجز جديد', start: '2026-12-20T10:00:00+03:00', end: '2026-12-20T10:30:00+03:00', attendees: ['p@x.sa'],
    });
    assert.equal(created.id, 'e2');
    assert.equal(createdBody.attendees[0].email, 'p@x.sa');
    assert.equal(createdBody.start.timeZone, 'Asia/Riyadh');
    await assert.rejects(() => googleCalendar.createEvent('tok', { summary: 'ناقص' }), /مطلوبة/);
  });
});

test('Microsoft Outlook Calendar: قراءة الأحداث وإنشاء حدث عبر Graph', async () => {
  let createdBody = null;
  await withFetch(async (url, opts) => {
    if (url.includes('/calendarView?')) {
      return jsonResponse({ value: [{ id: 'm1', subject: 'اجتماع', start: { dateTime: '2026-12-20T10:00:00' }, end: { dateTime: '2026-12-20T10:30:00' }, attendees: [{ emailAddress: { address: 'x@y.z' } }] }] });
    }
    if (url.endsWith('/events') && opts.method === 'POST') {
      createdBody = JSON.parse(opts.body);
      return jsonResponse({ id: 'm2', subject: createdBody.subject, webLink: 'https://outlook.x' });
    }
    return jsonResponse({}, 400);
  }, async () => {
    const events = await microsoftCalendar.listEvents('tok');
    assert.equal(events.length, 1);
    assert.equal(events[0].summary, 'اجتماع');
    const created = await microsoftCalendar.createEvent('tok', { summary: 'حجز', start: '2026-12-20T10:00:00', end: '2026-12-20T10:30:00', attendees: ['p@x.sa'] });
    assert.equal(created.id, 'm2');
    assert.equal(createdBody.attendees[0].emailAddress.address, 'p@x.sa');
  });
});

test('Microsoft Calendar OAuth: طلب الرمز يستخدم صلاحية التقويم', async () => {
  let sentBody = '';
  await withFetch(async (url, opts) => {
    sentBody = String(opts.body || '');
    return jsonResponse({ access_token: 'at', refresh_token: 'rt', expires_in: 3600 });
  }, async () => {
    const token = await microsoftCalendar.exchangeCode({ code: 'c', clientId: 'id', clientSecret: 's', redirectUri: 'https://x/api/integrations/oauth' });
    assert.equal(token.access_token, 'at');
    assert.match(sentBody, /Calendars\.ReadWrite/);
  });
});

test('HubSpot CRM: قراءة جهات الاتصال وإنشاء جهة اتصال', async () => {
  let createdBody = null;
  await withFetch(async (url, opts) => {
    if (url.includes('/crm/v3/objects/contacts?') && (opts.method || 'GET') === 'GET') {
      return jsonResponse({ results: [{ id: '1', properties: { email: 'a@b.c', firstname: 'أحمد', lastname: 'علي', phone: '0500000000' } }] });
    }
    if (url.endsWith('/crm/v3/objects/contacts') && opts.method === 'POST') {
      createdBody = JSON.parse(opts.body);
      return jsonResponse({ id: '2', properties: createdBody.properties });
    }
    return jsonResponse({ message: 'unexpected' }, 400);
  }, async () => {
    const contacts = await hubspot.listContacts('pat', { query: 'أحمد' });
    assert.equal(contacts.length, 1);
    assert.equal(contacts[0].email, 'a@b.c');
    const created = await hubspot.createContact('pat', { email: 'new@x.sa', firstname: 'سارة', phone: '0555' });
    assert.equal(created.id, '2');
    assert.equal(createdBody.properties.email, 'new@x.sa');
    await assert.rejects(() => hubspot.createContact('pat', { firstname: 'بلا بريد' }), /البريد|بريد/);
  });
});
