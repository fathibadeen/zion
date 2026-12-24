import test from 'node:test';
import assert from 'node:assert/strict';

import { normalizeLanguage } from '../language.js';
import { maxBodyBytesFor, enforceBodySize } from '../api-helpers.js';

test('توحيد لغة الوكيل: يقبل ar-SA و ar_SA ويعيد ar', () => {
  assert.equal(normalizeLanguage('ar'), 'ar');
  assert.equal(normalizeLanguage('ar-SA'), 'ar');
  assert.equal(normalizeLanguage('ar_SA'), 'ar');
  assert.equal(normalizeLanguage('AR-sa'), 'ar');
});

test('توحيد لغة الوكيل: الإنجليزية وبديل القيم غير المعروفة', () => {
  assert.equal(normalizeLanguage('en'), 'en');
  assert.equal(normalizeLanguage('en-US'), 'en');
  assert.equal(normalizeLanguage('fr'), 'ar');
  assert.equal(normalizeLanguage('', 'en'), 'en');
  assert.equal(normalizeLanguage(null, 'en'), 'en');
});

test('حد جسم الطلب: 1MB للطلبات العادية و12MB للمسارات الصوتية', () => {
  assert.equal(maxBodyBytesFor('/api/agents'), 1_000_000);
  assert.equal(maxBodyBytesFor('/api/workspaces'), 1_000_000);
  assert.equal(maxBodyBytesFor('/api/widget/public'), 12_000_000);
  assert.equal(maxBodyBytesFor('/api/engine/stt'), 12_000_000);
  assert.equal(maxBodyBytesFor('/api/livekit/token'), 12_000_000);
});

test('حد جسم الطلب: يرفض 413 عند تجاوز Content-Length', () => {
  const big = { headers: { 'content-length': '2000000' }, url: '/api/agents' };
  assert.throws(() => enforceBodySize(big), (err) => err.statusCode === 413);

  const audio = { headers: { 'content-length': '2000000' }, url: '/api/widget/public' };
  assert.doesNotThrow(() => enforceBodySize(audio));

  const noHeader = { headers: {}, url: '/api/agents' };
  assert.doesNotThrow(() => enforceBodySize(noHeader));
});
