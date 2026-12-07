import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { VoiceCache } from '../voice-cache.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'voice-cache-'));
}

test('المفتاح ثابت ويتغير بتغير الصوت أو السرعة', () => {
  const base = VoiceCache.key({ text: 'أبشر', voice: 'abdullah', speed: 1, model: 'm', sampleRate: 24000 });
  const same = VoiceCache.key({ text: ' أبشر ', voice: 'abdullah', speed: 1, model: 'm', sampleRate: 24000 });
  const otherVoice = VoiceCache.key({ text: 'أبشر', voice: 'lulwa', speed: 1, model: 'm', sampleRate: 24000 });
  const otherSpeed = VoiceCache.key({ text: 'أبشر', voice: 'abdullah', speed: 1.1, model: 'm', sampleRate: 24000 });
  assert.equal(base, same, 'المسافات الزائدة لا تغيّر المفتاح');
  assert.notEqual(base, otherVoice);
  assert.notEqual(base, otherSpeed);
  assert.match(base, /^[0-9a-f]{40}$/);
});

test('يخزّن ويسترجع من الذاكرة', () => {
  const cache = new VoiceCache({ dir: tmpDir() });
  const key = VoiceCache.key({ text: 'مرحبا', voice: 'abdullah' });
  assert.equal(cache.get(key), null);
  assert.equal(cache.set(key, Buffer.from('audio-bytes')), true);
  assert.equal(cache.get(key).toString(), 'audio-bytes');
  assert.equal(cache.stats().hits, 1);
});

test('يبقى بعد إعادة إنشاء الكائن (قرص)', async () => {
  const dir = tmpDir();
  const first = new VoiceCache({ dir });
  const key = VoiceCache.key({ text: 'ثانية واحدة', voice: 'fahad' });
  first.set(key, Buffer.from('persisted'));
  await new Promise((resolve) => setTimeout(resolve, 80));

  const second = new VoiceCache({ dir });
  const value = second.get(key);
  assert.ok(value, 'يجب أن يوجد على القرص');
  assert.equal(value.toString(), 'persisted');
  assert.equal(second.stats().hits, 1);
});

test('التعطيل الكامل لا يقرأ ولا يكتب', () => {
  const cache = new VoiceCache({ dir: tmpDir(), enabled: false });
  const key = VoiceCache.key({ text: 'x', voice: 'y' });
  assert.equal(cache.set(key, Buffer.from('z')), false);
  assert.equal(cache.get(key), null);
  assert.equal(cache.has(key), false);
});

test('الحد الأقصى للذاكرة يزيح الأقدم ولا يرمي', () => {
  const cache = new VoiceCache({ dir: tmpDir(), maxMemory: 2 });
  for (let i = 0; i < 5; i += 1) {
    cache.set(VoiceCache.key({ text: `عبارة ${i}`, voice: 'abdullah' }), Buffer.from(`v${i}`));
  }
  assert.ok(cache.stats().memory_entries <= 2);
});
