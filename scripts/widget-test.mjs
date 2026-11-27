import { chromium } from 'playwright';
const H = 'https://y1tt3l.vercel.app';
const browser = await chromium.launch({ executablePath: '/opt/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-linux64/chrome-headless-shell' });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message.slice(0, 150)));
// صفحة بها الويدجت — صفحة الويدجت في التطبيق
await page.goto(H + '/app/widget', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.fill('input[type="email"]', 'demo@sawti.sa').catch(() => {});
await page.fill('input[type="password"]', 'Sawti#12345').catch(() => {});
await page.click('button[type="submit"]').catch(() => {});
await page.waitForTimeout(5000);
await page.goto(H + '/app/widget', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(4500);
const body = await page.evaluate(() => document.body.innerText);
console.log('صفحة الويدجت:', page.url());
console.log('  اسم الوكيل في العنوان:', body.includes('سارة') ? 'ظاهر ✓' : '—');
await page.screenshot({ path: '/tmp/widget-page.png', fullPage: true });
// فتح الويدجت المضمن في الصفحة التسويقية (زر عائم)
await page.goto(H + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(4000);
const opened = await page.evaluate(() => {
  const btn = document.querySelector('.sw-btn, button[aria-label*="مكالمة"], iframe');
  if (btn) { btn.click(); return 'clicked'; }
  return 'no-btn';
});
await page.waitForTimeout(3500);
const w = await page.evaluate(() => {
  const n = document.querySelector('#sw-name');
  const av = document.querySelector('#sw-av-txt');
  const sub = document.querySelector('#sw-sub');
  return { name: n ? n.textContent : null, avatar: av ? av.textContent : null, sub: sub ? sub.textContent : null };
});
console.log('  الويدجت:', JSON.stringify(w));
console.log('أخطاء:', errors.length ? errors : 'لا شيء');
await browser.close();
