import { chromium } from 'playwright';
const H = 'https://y1tt3l.vercel.app';
const browser = await chromium.launch({ executablePath: '/opt/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-linux64/chrome-headless-shell' });
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message.slice(0, 120)));
await page.goto(H + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(5000);

const read = () => page.evaluate(() => ({
  dir: document.documentElement.dir,
  lang: document.documentElement.lang,
  body: document.body.innerText,
}));

const before = await read();
console.log('=== قبل التبديل ===');
console.log('  dir:', before.dir, '| lang attr:', before.lang);
console.log('  عنوان الهيرو عربي:', before.body.includes('شركتك تعمل بذكاء') ? '✓' : '✗');

// النقر على زر اللغة (EN)
const clicked = await page.evaluate(() => {
  const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === 'EN' || (b.getAttribute('title') || '').includes('Language'));
  if (btn) { btn.click(); return true; }
  return false;
});
await page.waitForTimeout(2500);
const after = await read();
console.log('=== بعد التبديل (EN) ===');
console.log('  تم النقر:', clicked ? 'نعم' : 'لا — الزر غير موجود');
console.log('  dir:', after.dir, '| lang attr:', after.lang);
console.log('  عنوان الهيرو إنجليزي:', after.body.includes('Your business runs intelligently') ? '✓' : '✗');
console.log('  روابط الهيدر إنجليزية:', after.body.includes('Experience') && after.body.includes('Platform') ? '✓' : '✗');
const checks = [
  ['الإضافات', 'Extensions — working from the first call'],
  ['صُممت للسوق السعودي', 'Built for the Saudi market'],
  ['قصص استخدام', 'Practical use cases'],
  ['الأسئلة الشائعة', 'Frequently asked questions'],
  ['الأمان والصلاحيات', 'Security & permissions'],
  ['رحلة متصلة', 'A connected journey'],
  ['تسعير واضح', 'Clear pricing in SAR'],
  ['قوالب جاهزة', 'Ready templates for Vision 2030'],
  ['دعم بالعربية', 'Arabic support over WhatsApp'],
  ['اجعل كل محادثة', 'Make every conversation'],
];
for (const [ar, en] of checks) {
  const wasAr = before.body.includes(ar);
  const nowEn = after.body.includes(en);
  console.log(`  ${en.slice(0, 34).padEnd(36)} عربي:${wasAr ? '✓' : '—'} → إنجليزي:${nowEn ? '✓' : '✗'}`);
}
// العودة للعربية
await page.evaluate(() => {
  const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').trim() === 'ع' || (b.textContent || '').includes('ع'));
  if (btn) btn.click();
});
await page.waitForTimeout(2000);
const back = await read();
console.log('=== العودة للعربية ===');
console.log('  dir:', back.dir, '| عنوان الهيرو عربي:', back.body.includes('شركتك تعمل بذكاء') ? '✓' : '✗');
console.log('أخطاء:', errors.length ? errors : 'لا شيء');
await page.screenshot({ path: '/tmp/lang-en.png', fullPage: true });
await browser.close();
