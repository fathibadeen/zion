/**
 * DNS lookup over DNS-over-HTTPS (Cloudflare) for the Sites worker.
 * Used by engine/integrations/ssrf.js to reject hostnames that resolve to private IPs.
 */
export async function lookup(hostname, options = {}) {
  const all = Boolean(options && options.all);
  const name = encodeURIComponent(String(hostname || ''));
  const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${name}&type=A`, {
    headers: { accept: 'application/dns-json' },
  });
  if (!res.ok) throw new Error(`DNS lookup failed: HTTP ${res.status}`);
  const data = await res.json();
  const answers = Array.isArray(data && data.Answer) ? data.Answer : [];
  const records = answers
    .filter((a) => a && (a.type === 1 || a.type === 28) && typeof a.data === 'string')
    .map((a) => ({ address: a.data, family: a.type === 1 ? 4 : 6 }));
  if (!records.length) {
    const error = new Error('DNS lookup returned no records');
    error.code = 'ENOTFOUND';
    throw error;
  }
  return all ? records : records[0];
}

export default { lookup };
