import { chromium } from 'playwright';
const H = 'https://y1tt3l.vercel.app';
const browser = await chromium.launch({ executablePath: '/opt/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-linux64/chrome-headless-shell' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message.slice(0, 250)));

await page.goto(H + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.fill('input[type="email"]', 'demo@sawti.sa');
await page.fill('input[type="password"]', 'Sawti#12345');
await page.click('button[type="submit"]');
await page.waitForTimeout(6000);

// صفحة التوثيق
await page.goto(H + '/developers/docs', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(4500);
const body = await page.evaluate(() => document.body.innerText);
const has = (s) => body.includes(s);
console.log('=== /developers/docs ===');
console.log('  "AI Planning & Execution API":', has('AI Planning & Execution API') ? 'ظاهر ✓' : 'غير ظاهر ✗');
console.log('  "المساعد اللوجستي يحوّل":', has('المساعد اللوجستي يحوّل') ? 'ظاهر ✓' : 'غير ظاهر ✗');
console.log('  "/api/ops/plans":', has('/api/ops/plans') ? 'ظاهر ✓' : 'غير ظاهر ✗');
console.log('  "/api/ops/approve":', has('/api/ops/approve') ? 'ظاهر ✓' : 'غير ظاهر ✗');
console.log('  "/api/ops/executions":', has('/api/ops/executions') ? 'ظاهر ✓' : 'غير ظاهر ✗');
// قائمة الأقسام الجانبية
const sections = await page.evaluate(() => Array.from(document.querySelectorAll('button, a, [role="button"]')).map((e) => (e.textContent || '').trim()).filter((t) => t.includes('Planning') || t.includes('Execution') || t.includes('Agents API')));
console.log('  عناوين الأقسام الظاهرة:', JSON.stringify(sections.slice(0, 6)));

// صفحة المساعد داخل التطبيق — لقطة
await page.goto(H + '/app/ops', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(5000);
const opsBody = await page.evaluate(() => document.body.innerText);
console.log('=== /app/ops ===');
console.log('  العنوان:', opsBody.includes('المساعد اللوجستي — الذكاء والتنفيذ') ? 'ظاهر ✓' : '✗');
console.log('  صندوق التعليمات:', opsBody.includes('تعليم جديد') ? 'ظاهر ✓' : '✗');
console.log('  زر بناء الخطة:', opsBody.includes('ابنِ خطة العمليات') ? 'ظاهر ✓' : '✗');
console.log('  سجل التنفيذ:', opsBody.includes('سجل التنفيذ والتشخيص') ? 'ظاهر ✓' : '✗');
console.log('  خطط محفوظة:', (opsBody.match(/خطة عمليات:/g) || []).length);
await page.screenshot({ path: '/tmp/ops-full.png', fullPage: true });
console.log('أخطاء:', errors.length ? errors : 'لا شيء');
await browser.close();
