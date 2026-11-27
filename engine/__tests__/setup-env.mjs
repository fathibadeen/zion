/**
 * تحميل متغيرات البيئة للاختبارات.
 * db-client يُنشئ العميل عند الاستيراد — في الاختبارات لا نلمس الشبكة
 * (نحقن قاعدة وهمية في الجلسة)، لكن يلزم وجود المفاتيح لتفادي خطأ الإنشاء.
 */
if (!process.env.NEXT_PUBLIC_SUPABASE_URL) process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.supabase.co';
if (!process.env.SUPABASE_SERVICE_ROLE_KEY) process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
import { readFileSync } from 'node:fs';
for (const line of readFileSync('.env', 'utf8').split('\n')) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
}
