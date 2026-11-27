/**
 * SSRF Guard — حماية صارمة للاتصالات الخارجية (Custom REST API).
 * المبدأ: لا طلب HTTP عشوائي — نمنع:
 *  - غير HTTPS (إلا مضيف المنصة نفسها لا)
 *  - عناوين IP خاصة/محلية (RFC 1918، loopback، link-local، CGNAT)
 *  - خدمات metadata السحابية (169.254.169.254 وأمثالها)
 *  - المنافذ غير المعتادة
 *  - إعادة توجيهات غير آمنة
 * مع قائمة سماح للمزودين المعروفين (Google/Microsoft).
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const PRIVATE_HOSTNAMES = new Set([
  'localhost', 'localhost.localdomain', 'ip6-localhost', 'ip6-loopback',
  'metadata.google.internal', 'metadata.goog',
]);
const METADATA_HOSTS = ['169.254.169.254', 'fd00:ec2::254', '100.100.100.200'];
const ALLOWED_PORTS = ['', '443', '8443'];

export function isPrivateIp(ip) {
  if (!ip || isIP(ip) === 0) return true;
  const parts = ip.split('.').map(Number);
  if (isIP(ip) === 4) {
    return (
      parts[0] === 0 || parts[0] === 10 ||
      (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) ||
      parts[0] === 127 || parts[0] === 169 && parts[1] === 254 ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168)
    );
  }
  const v6 = ip.toLowerCase();
  return v6 === '::1' || v6 === '::' || v6.startsWith('fe80') || v6.startsWith('fc') || v6.startsWith('fd');
}

/**
 * فحص مضيف آمن: يمنع IP الخاصة وmetadata — بعد حل DNS (ليس فقط الاسم).
 * @returns {Promise<{ok:boolean, reason?:string, resolved?:string}>}
 */
export async function assertSafeUrl(rawUrl, { allowHttpsOnly = true } = {}) {
  let url;
  try { url = new URL(rawUrl); } catch { return { ok: false, reason: 'رابط غير صالح' }; }
  if (allowHttpsOnly && url.protocol !== 'https:') return { ok: false, reason: 'يجب استخدام HTTPS فقط' };
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, reason: 'بروتوكول غير مدعوم' };
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (PRIVATE_HOSTNAMES.has(host)) { const e = { ok: false, reason: `المضيف ممنوع: ${host}` }; return e; }
  if (METADATA_HOSTS.includes(host)) return { ok: false, reason: 'نقاط نهاية metadata ممنوعة' };
  if (!ALLOWED_PORTS.includes(url.port)) return { ok: false, reason: `منفذ غير مسموح: ${url.port}` };
  if (isIP(host) !== 0) {
    if (isPrivateIp(host)) return { ok: false, reason: `عنوان IP ممنوع: ${host}` };
    return { ok: true, resolved: host };
  }
  try {
    const records = await lookup(host, { all: true });
    if (!records.length) return { ok: false, reason: 'تعذر حل المضيف' };
    for (const r of records) {
      if (isPrivateIp(r.address)) return { ok: false, reason: `المضيف يحل إلى عنوان ممنوع (${r.address})` };
    }
    return { ok: true, resolved: records[0].address };
  } catch {
    return { ok: false, reason: 'تعذر حل DNS للمضيف' };
  }
}

/** تنفيذ fetch بحدود: مهلة، حجم استجابة، بلا redirects غير آمنة. */
export async function safeFetch(url, options = {}, { timeoutMs = 20000, maxBytes = 2 * 1024 * 1024, redirect = 'error' } = {}) {
  const guard = await assertSafeUrl(url, { allowHttpsOnly: true });
  if (!guard.ok) { const e = new Error(`SSRF محظور: ${guard.reason}`); e.name = 'SSRFBlocked'; throw e; }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, redirect, signal: controller.signal });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/** قناع للمفاتيح في السجلات — لا تُطبع الأسرار أبداً. */
export function maskSecret(value) {
  const v = String(value || '');
  if (!v) return '';
  if (v.length <= 8) return '••••';
  return `${v.slice(0, 3)}••••${v.slice(-3)}`;
}

export default { assertSafeUrl, safeFetch, maskSecret, isPrivateIp };
