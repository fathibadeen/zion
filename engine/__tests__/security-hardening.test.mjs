/**
 * أمان الإنتاج — اختبارات CORS بقائمة سماح، وتدوير مفتاح التشفير، ومتانة حد الطلبات.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { applyCors, isOriginAllowed } from '../cors.js';
import { encryptSecret, decryptSecret, reencryptSecret, secretNeedsRotation } from '../admin-auth.js';
import { clientIp } from '../api-rate-limit.js';

function fakeRes() {
  const headers = {};
  return {
    headers,
    setHeader(k, v) { headers[k] = v; },
    getHeader(k) { return headers[k]; },
  };
}

test('CORS: يعكس الأصل المسموح ولا يرسل ترويسة لأصل غير مسموح', () => {
  const prev = process.env.SAWTI_ALLOWED_ORIGINS;
  process.env.SAWTI_ALLOWED_ORIGINS = 'https://app.example.com';
  try {
    const okRes = fakeRes();
    const allowed = applyCors({ headers: { origin: 'https://app.example.com' } }, okRes);
    assert.equal(allowed, true);
    assert.equal(okRes.headers['Access-Control-Allow-Origin'], 'https://app.example.com');
    assert.equal(okRes.headers.Vary, 'Origin');

    const badRes = fakeRes();
    const denied = applyCors({ headers: { origin: 'https://evil.example.net' } }, badRes);
    assert.equal(denied, false);
    assert.equal(badRes.headers['Access-Control-Allow-Origin'], undefined);
  } finally {
    if (prev === undefined) delete process.env.SAWTI_ALLOWED_ORIGINS;
    else process.env.SAWTI_ALLOWED_ORIGINS = prev;
  }
});

test('CORS: يسمح بنفس الأصل وبلا Origin لا يضيف ترويسة', () => {
  const res = fakeRes();
  const same = applyCors({ headers: { origin: 'https://zion.example.app', host: 'zion.example.app', 'x-forwarded-proto': 'https' } }, res);
  assert.equal(same, true);
  assert.equal(res.headers['Access-Control-Allow-Origin'], 'https://zion.example.app');

  const noOriginRes = fakeRes();
  assert.equal(applyCors({ headers: {} }, noOriginRes), false);
  assert.equal(noOriginRes.headers['Access-Control-Allow-Origin'], undefined);

  assert.equal(isOriginAllowed('https://evil.example.net', { headers: { host: 'zion.example.app' } }), false);
});

test('CORS: allowAll يعيد السلوك العام (للويدجت العامة فقط)', () => {
  const res = fakeRes();
  applyCors({ headers: { origin: 'https://any.example.com' } }, res, { allowAll: true });
  assert.equal(res.headers['Access-Control-Allow-Origin'], '*');
});

test('التشفير: مفتاح مخصص v2 + فك النص القديم المشتق من مفتاح الخدمة', () => {
  const prevKey = process.env.SAWTI_ENCRYPTION_KEY;
  const prevOld = process.env.SAWTI_ENCRYPTION_KEYS_OLD;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';
  try {
    // نص قديم مشفر بالمشتق القديم (بلا بادئة)
    const legacyKey = crypto.createHash('sha256').update(serviceKey).digest();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', legacyKey, iv);
    const enc = Buffer.concat([cipher.update('legacy-secret', 'utf8'), cipher.final()]);
    const legacyPayload = `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${enc.toString('hex')}`;

    delete process.env.SAWTI_ENCRYPTION_KEYS_OLD;
    process.env.SAWTI_ENCRYPTION_KEY = 'a'.repeat(64);

    assert.equal(decryptSecret(legacyPayload), 'legacy-secret');
    assert.equal(secretNeedsRotation(legacyPayload), true);

    const fresh = encryptSecret('new-secret');
    assert.ok(fresh.startsWith('v2:'));
    assert.equal(decryptSecret(fresh), 'new-secret');
    assert.equal(secretNeedsRotation(fresh), false);
    assert.equal(reencryptSecret(legacyPayload).startsWith('v2:'), true);
    assert.equal(decryptSecret(reencryptSecret(legacyPayload)), 'legacy-secret');
  } finally {
    if (prevKey === undefined) delete process.env.SAWTI_ENCRYPTION_KEY;
    else process.env.SAWTI_ENCRYPTION_KEY = prevKey;
    if (prevOld === undefined) delete process.env.SAWTI_ENCRYPTION_KEYS_OLD;
    else process.env.SAWTI_ENCRYPTION_KEYS_OLD = prevOld;
  }
});

test('التشفير: تدوير المفتاح — فك النص القديم بالمفتاح السابق', () => {
  const prevKey = process.env.SAWTI_ENCRYPTION_KEY;
  const prevOld = process.env.SAWTI_ENCRYPTION_KEYS_OLD;
  try {
    process.env.SAWTI_ENCRYPTION_KEY = 'b'.repeat(64);
    delete process.env.SAWTI_ENCRYPTION_KEYS_OLD;
    const oldCipher = encryptSecret('rotatable');

    // تدوير: مفتاح جديد + القديم في القائمة القديمة
    process.env.SAWTI_ENCRYPTION_KEY = 'c'.repeat(64);
    process.env.SAWTI_ENCRYPTION_KEYS_OLD = 'b'.repeat(64);
    assert.equal(decryptSecret(oldCipher), 'rotatable');
    const next = reencryptSecret(oldCipher);
    assert.ok(next.startsWith('v2:'));
    assert.equal(decryptSecret(next), 'rotatable');

    // إزالة المفتاح القديم بعد اكتمال التدوير
    delete process.env.SAWTI_ENCRYPTION_KEYS_OLD;
    assert.equal(decryptSecret(next), 'rotatable');
    assert.equal(decryptSecret(oldCipher), null);
  } finally {
    if (prevKey === undefined) delete process.env.SAWTI_ENCRYPTION_KEY;
    else process.env.SAWTI_ENCRYPTION_KEY = prevKey;
    if (prevOld === undefined) delete process.env.SAWTI_ENCRYPTION_KEYS_OLD;
    else process.env.SAWTI_ENCRYPTION_KEYS_OLD = prevOld;
  }
});

test('حد الطلبات: clientIp لا يتعطل عند غياب الترويسات', () => {
  assert.equal(clientIp({}), 'unknown');
  assert.equal(clientIp({ headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' } }), '203.0.113.7');
});
