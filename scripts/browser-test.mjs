import { chromium } from 'playwright';
const H = 'https://y1tt3l.vercel.app';
const browser = await chromium.launch({
  executablePath: '/opt/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-linux64/chrome-headless-shell',
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message.slice(0, 200)));
page.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text().slice(0, 200)); });

// دخول
await page.goto(H + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.fill('input[type="email"]', 'demo@sawti.sa');
await page.fill('input[type="password"]', 'Sawti#12345');
await page.click('button[type="submit"]');
await page.waitForTimeout(6000);
await page.waitForTimeout(3500);
console.log('بعد الدخول:', page.url());

// هل عنصر «المساعد اللوجستي» في الشريط الجانبي؟
const nav = await page.evaluate(() => {
  const links = Array.from(document.querySelectorAll('a[href]'));
  return links.map((a) => ({ href: a.getAttribute('href'), text: (a.textContent || '').trim() })).filter((l) => l.href && l.href.includes('/app'));
});
console.log('روابط التطبيق الظاهرة:', nav.length);
console.log(JSON.stringify(nav, null, 1).slice(0, 900));
const ops = nav.find((n) => n.href.includes('/app/ops'));
console.log('عنصر المساعد اللوجستي:', ops ? 'ظاهر ✓ (' + ops.text + ')' : 'غير ظاهر ✗');
await page.screenshot({ path: '/tmp/after-login.png' });

// زيارة الصفحة مباشرة
await page.goto(H + '/app/ops', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(4000);
const body = await page.evaluate(() => document.body.innerText.slice(0, 700));
console.log('--- محتوى /app/ops (آخر 600 حرف) ---');
console.log(body.slice(-600));
console.log('أخطاء:', errors.length ? errors.slice(0, 5) : 'لا شيء');
await page.screenshot({ path: '/tmp/ops-page.png' });
await browser.close();
