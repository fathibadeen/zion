import { chromium } from 'playwright';
const H = 'https://y1tt3l.vercel.app';
const browser = await chromium.launch({ executablePath: '/opt/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-linux64/chrome-headless-shell' });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
await page.goto(H + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.fill('input[type="email"]', 'demo@sawti.sa');
await page.fill('input[type="password"]', 'Sawti#12345');
await page.click('button[type="submit"]');
await page.waitForTimeout(6000);
await page.goto(H + '/app/extensions', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(5000);
const body = await page.evaluate(() => document.body.innerText);
console.log('=== مركز الإضافات (لوحة العميل) ===');
console.log('  «المساعد اللوجستي (AI والتنفيذ)»:', body.includes('المساعد اللوجستي (AI والتنفيذ)') ? 'ظاهر ✓' : 'غير ظاهر ✗');
console.log('  زر «افتح المساعد اللوجستي»:', body.includes('افتح المساعد اللوجستي') ? 'ظاهر ✓' : 'غير ظاهر ✗');
const i = body.indexOf('المساعد اللوجستي (AI والتنفيذ)');
if (i > -1) console.log('  سياق البطاقة:', JSON.stringify(body.slice(i, i + 130)));
const links = await page.evaluate(() => Array.from(document.querySelectorAll('a[href="/app/ops"]')).map((a) => (a.textContent || '').trim()));
console.log('  روابط إلى /app/ops:', links.length ? JSON.stringify(links) : '—');
// فتح المساعد من المركز
const btn = await page.$('a[href="/app/ops"]');
if (btn) { await btn.click(); await page.waitForTimeout(4000); console.log('  بعد النقر:', page.url()); }
console.log('  أخطاء:', errors.length ? errors : 'لا شيء');
await page.screenshot({ path: '/tmp/ext-center.png', fullPage: true });
await browser.close();
