/** Minimal node:net replacement used by the SSRF guard. */

export function isIP(input) {
  const value = String(input || '').trim();
  if (!value) return 0;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    const parts = value.split('.').map(Number);
    return parts.every((n) => n >= 0 && n <= 255) ? 4 : 0;
  }
  if (value.includes(':')) {
    if (!/^[0-9a-fA-F:.]+$/.test(value)) return 0;
    if ((value.match(/::/g) || []).length > 1) return 0;
    return 6;
  }
  return 0;
}

export const isIPv4 = (input) => isIP(input) === 4;
export const isIPv6 = (input) => isIP(input) === 6;

export default { isIP, isIPv4, isIPv6 };
