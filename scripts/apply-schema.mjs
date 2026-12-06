#!/usr/bin/env node
/**
 * تطبيق مخطط قاعدة البيانات على مشروع Supabase حقيقي.
 *
 * يحتاج متغيّرَي بيئة (لا تُكتب في الملفات ولا في المحادثة):
 *   SUPABASE_PROJECT_REF    معرّف المشروع (من رابط لوحة Supabase)
 *   SUPABASE_ACCESS_TOKEN   توكن حساب Supabase (Account → Access Tokens)
 *
 * الاستخدام:  node scripts/apply-schema.mjs
 * الملفات تُطبَّق بالترتيب من supabase/migrations/*.sql وهي idempotent.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = 'supabase/migrations';
const ref = process.env.SUPABASE_PROJECT_REF;
const token = process.env.SUPABASE_ACCESS_TOKEN;

if (!ref || !token) {
  console.error('✖ المتغيران SUPABASE_PROJECT_REF و SUPABASE_ACCESS_TOKEN مطلوبان.');
  console.error('  أضفهما في Settings → Project settings → Secrets ثم أعد التشغيل.');
  console.error('  بديل: افتح SQL Editor في Supabase والصق كل ملف من supabase/migrations بالترتيب.');
  process.exit(2);
}

const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
if (!files.length) {
  console.error('✖ لا ملفات ترحيل في ' + dir);
  process.exit(2);
}

let failed = 0;
for (const file of files) {
  const sql = readFileSync(join(dir, file), 'utf8');
  const started = Date.now();
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  });
  const text = await res.text();
  const ok = res.ok;
  console.log(`${ok ? '✔' : '✖'} ${file} — ${Date.now() - started}ms${ok ? '' : '\n  ' + text.slice(0, 800)}`);
  if (!ok) { failed += 1; break; }
}

if (failed) {
  console.error('\n✖ توقف التطبيق عند أول ملف فاشل — لا يُعلن نجاح لأي جزء لم يُطبّق.');
  process.exit(1);
}

// تحقّق فعلي بعد التطبيق: الجداول الموجودة فعلاً
const verify = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
  method: 'POST',
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: "select table_name from information_schema.tables where table_schema = 'public' order by table_name" }),
});
if (verify.ok) {
  const rows = await verify.json();
  const names = (Array.isArray(rows) ? rows : rows?.result || []).map((r) => r.table_name).filter(Boolean);
  console.log(`\n✔ ${names.length} جدولاً في public: ${names.join(', ')}`);
} else {
  console.warn('⚠ طُبّقت الملفات لكن تعذّر التحقق من قائمة الجداول: ' + (await verify.text()).slice(0, 300));
}
