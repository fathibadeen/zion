import test from 'node:test';
import assert from 'node:assert/strict';

import { RateLimiter, parseRetryAfterHeader, sleep } from '../rate-limit.js';

test('parseRetryAfterHeader يفهم الثواني والأرقام والصيغ المركبة', () => {
  assert.equal(parseRetryAfterHeader('3'), 3000);
  assert.equal(parseRetryAfterHeader('0.5'), 500);
  assert.equal(parseRetryAfterHeader('3.1s'), 3100);
  assert.equal(parseRetryAfterHeader('1m2s'), 62_000);
  assert.equal(parseRetryAfterHeader('9h36m'), (9 * 60 + 36) * 60_000);
  // لا تنسيق معروف → البديل، ولا NaN
  assert.equal(parseRetryAfterHeader('غير معروف', 750), 750);
  assert.equal(parseRetryAfterHeader(null, 700), 700);
});

test('لا يتجاوز حد التزامن أبداً', async () => {
  const limiter = new RateLimiter({ maxConcurrent: 2 });
  let active = 0;
  let peak = 0;
  const job = async () => {
    active += 1;
    peak = Math.max(peak, active);
    await sleep(15);
    active -= 1;
  };
  await Promise.all(Array.from({ length: 8 }, () => limiter.run(job)));
  assert.equal(peak, 2);
  assert.equal(limiter.snapshot().active, 0);
  assert.equal(limiter.snapshot().queued, 0);
});

test('يحافظ على الترتيب الفعلي للطلبات المسموح بها', async () => {
  const limiter = new RateLimiter({ maxConcurrent: 1 });
  const order = [];
  await Promise.all(
    [1, 2, 3, 4].map((n) => limiter.run(async () => {
      order.push(n);
      await sleep(5);
    })),
  );
  assert.deepEqual(order, [1, 2, 3, 4]);
});

test('التباعد الأدنى بين بدايات الطلبات يُحترم', async () => {
  const limiter = new RateLimiter({ maxConcurrent: 4, minIntervalMs: 40 });
  const starts = [];
  await Promise.all(
    [1, 2, 3].map(() => limiter.run(async () => { starts.push(Date.now()); })),
  );
  const sorted = [...starts].sort((a, b) => a - b);
  for (let i = 1; i < sorted.length; i += 1) {
    assert.ok(sorted[i] - sorted[i - 1] >= 30, `تباعد ${sorted[i] - sorted[i - 1]}ms أقل من المطلوب`);
  }
});

test('الخطأ في المهمة لا يعلّق المنظم', async () => {
  const limiter = new RateLimiter({ maxConcurrent: 1 });
  await assert.rejects(() => limiter.run(async () => { throw new Error('فشل المزود'); }), /فشل المزود/);
  const value = await limiter.run(async () => 'ok');
  assert.equal(value, 'ok');
  assert.equal(limiter.snapshot().active, 0);
});
