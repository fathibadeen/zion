#!/usr/bin/env node
/**
 * Production reliability audit — local run of the exact Sites worker bundle.
 *
 * Usage: node scripts/audit-worker-local.mjs [--routes] [--outage] [--load]
 *
 * Imports freebuff-sites-build/worker.js the same way the Sites runtime does,
 * calls its fetch() with the real environment from .env and the real Supabase
 * project. It never prints secret values or the session token.
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
try { process.loadEnvFile(path.join(root, '.env')); } catch { /* no .env */ }

const ORG_ID = '96f853f3-bf56-4af8-85b6-01be52416a59';
const EMAIL = 'fathibadeen@gmail.com';
const ORIGIN = 'https://zion-9am9ey.freebuff.site';
const args = new Set(process.argv.slice(2));

const { default: worker } = await import(path.join(root, 'freebuff-sites-build/worker.js'));

const env = {};
for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v;
env.ASSETS = { fetch: async () => new Response('asset', { status: 200 }) };

const pending = [];
const ctx = { waitUntil: (p) => { pending.push(p); } };

async function call(pathname, { method = 'GET', token, body, headers = {} } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  if (body !== undefined) h['content-type'] = 'application/json';
  const started = performance.now();
  const res = await worker.fetch(new Request(ORIGIN + pathname, {
    method,
    headers: h,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  }), env, ctx);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, requestId: res.headers.get('x-request-id'), ms: Math.round(performance.now() - started), json, text };
}

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__tests__' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const routeList = walk(path.join(root, 'api'))
  .filter((f) => !/\/(db-client|db-wake)\.js$/.test(f))
  .map((f) => path.relative(path.join(root, 'api'), f).replace(/\\/g, '/').replace(/\.js$/, '').replace(/\/index$/, ''))
  .sort();

async function sessionToken() {
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email: EMAIL });
  if (error) throw new Error('generateLink failed: ' + error.message);
  const { data: verified, error: vErr } = await admin.auth.verifyOtp({ token_hash: data.properties.hashed_token, type: 'magiclink' });
  if (vErr || !verified.session) throw new Error('verifyOtp failed: ' + (vErr && vErr.message));
  return verified.session.access_token;
}

const report = { health: null, unauth: [], auth: [], requestIds: null, outage: null, load: null };
let failures = 0;

/* ------------------------------ 1) Health ------------------------------ */
{
  const r = await call('/api/health');
  report.health = { status: r.status, requestId: r.requestId, ms: r.ms, body: r.json };
  if (r.status !== 200 || !r.json?.ok) failures += 1;
  console.log('HEALTH', r.status, `${r.ms}ms`, 'db=' + r.json?.db, 'checks=' + JSON.stringify(r.json?.checks));
}

/* --------------------- 2) Every route without a token ------------------ */
if (args.has('--routes') || args.size === 0) {
  for (const route of routeList) {
    const p = `/api/${route}`;
    const get = await call(p + (route === 'health' ? '' : ''));
    const post = await call(p, { method: 'POST', body: {} });
    const entry = { route, get: get.status, post: post.status, getError: get.json?.error || null, postError: post.json?.error || null, hasRequestId: Boolean(get.requestId && post.requestId) };
    report.unauth.push(entry);
    const bad = [get.status, post.status].some((s) => s >= 500);
    if (bad) failures += 1;
    if (bad || !args.has('--quiet')) console.log(`UNAUTH ${route}: GET ${get.status}${bad ? ' <-- 5xx' : ''} | POST ${post.status}${bad ? ' <-- 5xx' : ''} | reqId=${entry.hasRequestId ? 'yes' : 'NO'}`);
  }
}

/* ------------------- 3) Authenticated route sweep ---------------------- */
let token = null;
if (args.has('--auth') || args.size === 0) {
  token = await sessionToken();
  const org = `organization_id=${ORG_ID}`;
  const checks = [
    ['/api/me', {}],
    ['/api/me', { method: 'POST', body: {} }],
    [`/api/clinic?view=workspace&${org}`, {}],
    [`/api/clinic?view=overview&${org}`, {}],
    [`/api/clinic-overview?${org}`, {}],
    [`/api/dashboard?${org}`, {}],
    [`/api/agents?${org}`, {}],
    [`/api/agent-versions?${org}`, {}],
    [`/api/extensions?summary=1&${org}`, {}],
    [`/api/extension-workspace?${org}`, {}],
    [`/api/team?${org}`, {}],
    [`/api/knowledge?${org}`, {}],
    [`/api/knowledge-documents?${org}`, {}],
    [`/api/calls?${org}`, {}],
    [`/api/usage?${org}`, {}],
    [`/api/analytics?${org}`, {}],
    [`/api/reports?${org}`, {}],
    [`/api/billing?mode=overview&${org}`, {}],
    [`/api/billing?mode=plans`, {}],
    [`/api/workspaces?${org}`, {}],
    [`/api/workflows?${org}`, {}],
    [`/api/integrations/providers?${org}`, {}],
    [`/api/integrations/connections?${org}`, {}],
    [`/api/integrations/logs?${org}`, {}],
    [`/api/integrations/ai-operations?${org}`, {}],
    [`/api/logistics?view=overview&${org}`, {}],
    [`/api/engine/status?${org}`, {}],
    [`/api/provider-settings?${org}`, {}],
    [`/api/voices?${org}`, {}],
    [`/api/phone-numbers?${org}`, {}],
    [`/api/sip-trunks?${org}`, {}],
    [`/api/transfer-destinations?${org}`, {}],
    [`/api/sector-templates`, {}],
    [`/api/support?${org}`, {}],
    [`/api/developer-access?${org}`, {}],
    [`/api/developer-keys?${org}`, {}],
    [`/api/developer-portal?${org}`, {}],
    [`/api/usage-ledger?${org}`, {}],
    [`/api/settings?${org}`, {}],
    [`/api/ops/plans?${org}`, {}],
    [`/api/ops/executions?${org}`, {}],
    [`/api/admin/overview`, {}],
  ];
  for (const [p, opts] of checks) {
    const r = await call(p, { ...opts, token });
    const ok = r.status < 500;
    if (!ok) failures += 1;
    report.auth.push({ path: p, method: opts.method || 'GET', status: r.status, ms: r.ms, error: r.json?.error || null, code: r.json?.code || null, requestId: Boolean(r.requestId) });
    console.log(`AUTH ${(opts.method || 'GET').padEnd(4)} ${p.split('?')[0].padEnd(28)} ${r.status} ${String(r.ms).padStart(4)}ms${r.body ? '' : ''}${r.status >= 400 ? ' :: ' + String(r.json?.error || '').slice(0, 80) : ''}${r.status >= 500 ? ' <-- 5xx' : ''}`);
  }
}

/* ------------------------- 4) Request ID checks ------------------------ */
if (token) {
  const ids = [];
  for (let i = 0; i < 5; i += 1) ids.push((await call('/api/me', { token })).requestId);
  const unique = new Set(ids).size === ids.length && ids.every(Boolean);
  // An error response must carry the request id as well.
  const bad = await call('/api/me', { token: 'invalid-token' });
  report.requestIds = { unique, successIds: ids.length, errorRequestId: bad.json?.request_id || null, errorHeader: bad.requestId, status: bad.status };
  if (!unique || !bad.json?.request_id) failures += 1;
  console.log('REQUEST_IDS', JSON.stringify(report.requestIds));
}

/* ---------------------- 5) Database outage simulation ------------------ */
if (args.has('--outage') && token) {
  const realFetch = globalThis.fetch;
  let blocked = false;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (blocked && url.includes('.supabase.co')) {
      const err = new Error('simulated network outage');
      err.name = 'TypeError';
      throw err;
    }
    return realFetch(input, init);
  };
  const before = await call('/api/me', { token });
  blocked = true;
  const during = await call('/api/me', { token });
  const duringClinic = await call(`/api/clinic?view=workspace&organization_id=${ORG_ID}`, { token });
  const healthDuring = await call('/api/health');
  blocked = false;
  globalThis.fetch = realFetch;
  // wait out the short retry/backoff window, then confirm recovery
  const after = await call('/api/me', { token });
  report.outage = {
    before: before.status,
    during: { status: during.status, body: during.json, requestId: during.requestId },
    duringClinic: { status: duringClinic.status, code: duringClinic.json?.code, retryable: duringClinic.json?.retryable },
    healthDuring: { status: healthDuring.status, ok: healthDuring.json?.ok },
    after: after.status,
  };
  const ok = before.status === 200 && during.status === 503 && during.json?.code === 'db_unavailable'
    && during.json?.retryable === true && !/simulated|fetch failed|DB_UNAVAILABLE/i.test(String(during.json?.error))
    && healthDuring.status === 503 && after.status === 200;
  if (!ok) failures += 1;
  console.log('OUTAGE', ok ? 'PASS' : 'FAIL', JSON.stringify(report.outage));
}

/* ---------------------------- 6) Load test ----------------------------- */
if (args.has('--load') && token) {
  const targets = [`/api/me`, `/api/clinic?view=workspace&organization_id=${ORG_ID}`, `/api/dashboard?organization_id=${ORG_ID}`, `/api/health`];
  for (const users of [10, 25, 50]) {
    const started = performance.now();
    const results = await Promise.all(Array.from({ length: users }, (_, i) => call(targets[i % targets.length], { token })));
    const elapsed = Math.round(performance.now() - started);
    const statuses = results.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc; }, {});
    const sorted = results.map((r) => r.ms).sort((a, b) => a - b);
    const summary = { users, elapsedMs: elapsed, statuses, p50: sorted[Math.floor(sorted.length * 0.5)], p95: sorted[Math.floor(sorted.length * 0.95)], max: sorted[sorted.length - 1] };
    report.load = report.load || {};
    report.load[users] = summary;
    if (Object.keys(statuses).some((s) => Number(s) >= 500 || Number(s) === 0)) failures += 1;
    console.log(`LOAD ${users} users:`, JSON.stringify(summary));
  }
}

await Promise.allSettled(pending);
fs.mkdirSync(path.join(root, '.cache'), { recursive: true });
fs.writeFileSync(path.join(root, '.cache', 'audit-local-worker.json'), JSON.stringify(report, null, 2));
console.log(`\nDONE failures=${failures} routeCount=${routeList.length}`);
process.exit(failures ? 1 : 0);
