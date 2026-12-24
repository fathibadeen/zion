import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeUrl, isPublicHttpUrl, extractReadableText, chunkText, fetchPageText } from '../web-knowledge.js';

test('الرابط بلا بروتوكول يُقبل ويُضاف له https', () => {
  assert.equal(normalizeUrl('example.com/services'), 'https://example.com/services');
  assert.equal(normalizeUrl('  https://example.com  '), 'https://example.com/');
});

test('يُرفض ما ليس http/https أو بلا نطاق', () => {
  assert.throws(() => normalizeUrl('ftp://example.com'), /http/);
  assert.throws(() => normalizeUrl('javascript:alert(1)'), /http/);
  assert.throws(() => normalizeUrl(''), /رابط/);
  assert.throws(() => normalizeUrl('localhost'), /نطاق/);
});

test('الشبكات الداخلية وأسماء الأجهزة مرفوضة', () => {
  for (const bad of ['http://localhost:3000', 'http://127.0.0.1', 'http://10.0.0.5', 'http://192.168.1.4', 'http://172.16.0.1', 'http://169.254.169.254/latest/meta-data', 'http://printer.local']) {
    assert.equal(isPublicHttpUrl(bad), false, bad);
  }
  assert.equal(isPublicHttpUrl('https://example.com/page'), true);
  assert.equal(isPublicHttpUrl('https://sawti.app'), true);
});

test('استخراج النص يحذف السكربتات والستايل ويعيد العنوان', () => {
  const html = `<!doctype html><html><head><title>عيادة النخبة</title>
    <meta name="description" content="أسعار الكشف والمواعيد">
    <style>.a{color:red}</style></head>
    <body><nav>قائمة</nav><script>var x = 1;</script>
    <h1>المواعيد</h1><p>نفتح من ٩ صباحاً حتى ٩ مساءً&amp; نستقبل بوبا.</p>
    <footer>حقوق</footer></body></html>`;
  const { title, description, text } = extractReadableText(html);
  assert.equal(title, 'عيادة النخبة');
  assert.equal(description, 'أسعار الكشف والمواعيد');
  assert.match(text, /المواعيد/);
  assert.match(text, /بوبا/);
  assert.doesNotMatch(text, /var x|color:red|قائمة|حقوق/);
});

test('التقطيع يحفظ حجم المقطع وحدّ المقاطع', () => {
  const text = Array.from({ length: 20 }, (_, i) => `فقرة رقم ${i} ` + 'كلمة '.repeat(40)).join('\n');
  const chunks = chunkText(text, { maxChars: 300, maxChunks: 30 });
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(chunk.length <= 300, `طويل: ${chunk.length}`);
  const limited = chunkText(text, { maxChars: 300, maxChunks: 3 });
  assert.equal(limited.length, 3);
});

test('جلب الروابط الداخلية يُرفض قبل أي اتصال', async () => {
  let called = false;
  const fakeFetch = async () => { called = true; return new Response('ok'); };
  await assert.rejects(() => fetchPageText('http://127.0.0.1/admin', { fetchImpl: fakeFetch }), /داخلي/);
  assert.equal(called, false);
});

test('جلب صفحة عامة يعيد نصاً وعنواناً', async () => {
  const fakeFetch = async () => new Response('<html><head><title>الخدمات</title></head><body><p>نقدم استشارات وطب أسنان وتنظيف الأسنان في الرياض.</p></body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
  const page = await fetchPageText('https://example.com/services', { fetchImpl: fakeFetch });
  assert.equal(page.title, 'الخدمات');
  assert.match(page.text, /استشارات/);
  assert.ok(page.chars > 20);
});

test('ردّ غير ناجح أو صفحة فارغة يرفع خطأ واضحاً', async () => {
  const notFound = async () => new Response('no', { status: 404 });
  await assert.rejects(() => fetchPageText('https://example.com', { fetchImpl: notFound }), /HTTP 404/);

  const empty = async () => new Response('<html><body></body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
  await assert.rejects(() => fetchPageText('https://example.com', { fetchImpl: empty }), /نصاً كافياً/);
});
