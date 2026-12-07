import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeArabic, similarity, isLikelyEcho } from '../echo-guard.js';

test('normalizeArabic unifies hamza/taa marbuta/diacritics', () => {
  assert.equal(normalizeArabic('أهلاً وسهلاً، كيف حالُك؟'), 'اهلا وسهلا كيف حالك');
  assert.equal(normalizeArabic('إن شاء الله'), 'ان شاء الله');
});

test('verbatim echo of the agent sentence is detected', () => {
  const agent = 'هلا وغلا فيك، كيف أقدر أخدمك اليوم؟';
  assert.equal(isLikelyEcho('كيف أقدر أخدمك اليوم', [agent]), true);
});

test('heavily overlapping echo is detected even with ASR noise', () => {
  const agent = 'حجز موعد في عيادة الأسنان غداً الساعة العاشرة صباحاً';
  assert.equal(isLikelyEcho('حجز موعد في عيادة الأسنان غدا الساعة العاشرة', [agent]), true);
});

test('a genuinely different caller sentence is not filtered', () => {
  const agent = 'حجز موعد في عيادة الأسنان غداً الساعة العاشرة صباحاً';
  assert.equal(isLikelyEcho('أبي أحجز موعد ثاني الأسبوع الجاي', [agent]), false);
});

test('mixed caller/agent words underneath threshold are not filtered', () => {
  const agent = 'الأسعار تبدأ من مئة ريال وتشمل الفحص والتنظيف';
  assert.equal(isLikelyEcho('أبغى أعرف الأسعار والمواعيد', [agent]), false);
});

test('empty or very short caller text is not echo', () => {
  assert.equal(isLikelyEcho('', ['أي نص']), false);
  assert.equal(isLikelyEcho('نعم', ['نعم']), false);
});

test('similarity is symmetric and bounded', () => {
  const a = 'موعد الأسنان غداً';
  const b = 'غداً موعد الأسنان';
  assert.equal(similarity(a, b), 1);
  assert.ok(similarity(a, 'شيء مختلف تماماً') < 0.3);
});
