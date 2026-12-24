import test from 'node:test';
import assert from 'node:assert/strict';

import { checkRateLimit, resetRateLimits } from '../api-rate-limit.js';
import { evaluateQuota } from '../usage-limits.js';
import { roomBelongsToOrg } from '../livekit-room.js';

test('حدّ الطلبات يسمح حتى السقف ثم يرفض', () => {
  resetRateLimits();
  const options = { limit: 3, windowMs: 60_000 };
  const results = Array.from({ length: 3 }, () => checkRateLimit('test', 'user-1', options));
  assert.equal(results.every((r) => r.allowed), true);
  const blocked = checkRateLimit('test', 'user-1', options);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);
});

test('الحد مستقل لكل معرّف', () => {
  resetRateLimits();
  const options = { limit: 1, windowMs: 60_000 };
  assert.equal(checkRateLimit('test', 'a', options).allowed, true);
  assert.equal(checkRateLimit('test', 'a', options).allowed, false);
  assert.equal(checkRateLimit('test', 'b', options).allowed, true);
});

test('الحد يُصفّر بعد انتهاء النافذة', async () => {
  resetRateLimits();
  const options = { limit: 1, windowMs: 20 };
  assert.equal(checkRateLimit('test', 'c', options).allowed, true);
  assert.equal(checkRateLimit('test', 'c', options).allowed, false);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(checkRateLimit('test', 'c', options).allowed, true);
});

test('حصة الخطة: بلا دقائق مشمولة لا حدّ مطبّق', () => {
  const decision = evaluateQuota({ includedMinutes: 0, usedSeconds: 99999 });
  assert.equal(decision.allowed, true);
  assert.equal(decision.unlimited, true);
});

test('اسم الغرفة مقيد بالشركة المالكة', () => {
  const org = '96f853f3-bf56-4af8-85b6-01be52416a59';
  assert.equal(roomBelongsToOrg(`sawti-${org}-agent`, org), true);
  assert.equal(roomBelongsToOrg(`widget-${org}-x-y`, org), true);
  assert.equal(roomBelongsToOrg('sawti-other-org-agent', org), false);
  assert.equal(roomBelongsToOrg(`sawti-${org}-x/../evil`, org), false);
  assert.equal(roomBelongsToOrg('', org), false);
});

test('حصة الخطة: تسمح تحت السقف وتمنع عنده', () => {
  const under = evaluateQuota({ includedMinutes: 100, usedSeconds: 59 * 60 });
  assert.equal(under.allowed, true);
  assert.equal(under.remaining_minutes, 41);

  const atLimit = evaluateQuota({ includedMinutes: 100, usedSeconds: 100 * 60 });
  assert.equal(atLimit.allowed, false);
  assert.equal(atLimit.remaining_minutes, 0);

  const over = evaluateQuota({ includedMinutes: 100, usedSeconds: 150 * 60 });
  assert.equal(over.allowed, false);
  assert.equal(over.used_minutes, 150);
});
