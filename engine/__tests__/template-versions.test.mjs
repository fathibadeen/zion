import test from 'node:test';
import assert from 'node:assert/strict';

import {
  snapshotTemplate, checkTemplateRequirements, nextTemplateVersion,
  pickTemplateVersion, mergeWorkspaceSettings, normalizeTemplateRow,
} from '../template-packages.js';

const baseTemplate = {
  id: 'tpl-1',
  code: 'clinic',
  name_ar: 'قالب العيادات',
  tagline: 'حجز مواعيد',
  sector: 'الرعاية الصحية',
  agent_config: { greeting: 'مرحباً', voice_id: 'lulwa' },
  knowledge_seed: { profile: { clinic_name: 'عيادة' } },
  extensions: ['booking'],
  usage_count: 12,
  is_active: true,
  sort_order: 1,
};

test('لقطة الإصدار تحفظ حقول المحتوى فقط بلا معرفات وعدّادات', () => {
  const snapshot = snapshotTemplate(baseTemplate);
  assert.equal(snapshot.code, 'clinic');
  assert.equal(snapshot.agent_config.greeting, 'مرحباً');
  assert.deepEqual(snapshot.extensions, ['booking']);
  assert.equal(snapshot.id, undefined);
  assert.equal(snapshot.usage_count, undefined);
  assert.equal(snapshot.is_active, undefined);
  assert.equal(snapshot.sort_order, undefined);
});

test('تطبيع jsonb النصي قبل اللقطة والفحص', () => {
  const row = normalizeTemplateRow({ ...baseTemplate, agent_config: '{"greeting":"مرحباً"}', extensions: '["booking"]' });
  assert.equal(row.agent_config.greeting, 'مرحباً');
  assert.deepEqual(row.extensions, ['booking']);
});

test('تحقق المتطلبات: قالب سليم يمر والناقص يُوضَّح', () => {
  assert.deepEqual(checkTemplateRequirements(baseTemplate), { ok: true, missing: [] });

  const noName = checkTemplateRequirements({ ...baseTemplate, name_ar: ' ' });
  assert.equal(noName.ok, false);
  assert.ok(noName.missing.some((m) => m.includes('name_ar')));

  const noConfig = checkTemplateRequirements({ ...baseTemplate, agent_config: {} });
  assert.equal(noConfig.ok, false);
  assert.ok(noConfig.missing.some((m) => m.includes('agent_config')));

  const withExtra = checkTemplateRequirements({
    ...baseTemplate,
    agent_config: { ...baseTemplate.agent_config, requirements: ['knowledge_seed.profile', 'knowledge_seed.faqs'] },
  });
  assert.equal(withExtra.ok, false);
  assert.ok(withExtra.missing.some((m) => m.includes('knowledge_seed.faqs')));
});

test('ترقيم الإصدارات: يبدأ من 1 ويتجاوز الأعلى', () => {
  assert.equal(nextTemplateVersion([]), 1);
  assert.equal(nextTemplateVersion(undefined), 1);
  assert.equal(nextTemplateVersion([{ version: 1 }, { version: 3 }]), 4);
});

test('اختيار الإصدار: الحالي افتراضياً، والطلب المفقود 404، والقائمة الفارغة null', () => {
  const versions = [
    { version: 1, is_current: false, snapshot: { tagline: 'v1' } },
    { version: 3, is_current: true, snapshot: { tagline: 'v3' } },
    { version: 2, is_current: false, snapshot: { tagline: 'v2' } },
  ];
  assert.equal(pickTemplateVersion(versions).version, 3);
  assert.equal(pickTemplateVersion(versions, 1).snapshot.tagline, 'v1');
  assert.equal(pickTemplateVersion(versions, '2').version, 2);
  assert.equal(pickTemplateVersion([], null), null);

  const noCurrent = versions.map((v) => ({ ...v, is_current: false }));
  assert.equal(pickTemplateVersion(noCurrent).version, 3);

  assert.throws(() => pickTemplateVersion(versions, 9), (err) => err.statusCode === 404);
  assert.throws(() => pickTemplateVersion([], 1), (err) => err.statusCode === 404);
});

test('دمج إعدادات مساحة العمل لا يمسح المفاتيح القائمة', () => {
  const merged = mergeWorkspaceSettings({ theme: 'dark', template_version: 1 }, { template_code: 'clinic', template_version: 2 });
  assert.deepEqual(merged, { theme: 'dark', template_code: 'clinic', template_version: 2 });
  assert.deepEqual(mergeWorkspaceSettings(null, { a: 1 }), { a: 1 });
  assert.deepEqual(mergeWorkspaceSettings({ a: 1 }, { b: undefined }), { a: 1 });
});
