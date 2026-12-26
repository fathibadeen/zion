#!/usr/bin/env node
/**
 * Production reliability audit against a deployed site (preview or production).
 * Usage: node scripts/audit-prod.mjs https://zion-9am9ey.freebuff.site
 * Never prints secret values or the session token.
 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
try { process.loadEnvFile(path.join(root, '.env')); } catch { /* no .env */ }

const BASE = (process.argv[2] || 'https://zion-9am9ey.freebuff.site').replace(/\/$/, '');
const ORG_ID = '96f853f3-bf56-4af8-85b6-01be52416a59';
const EMAIL = 'fathibadeen@gmail.com';
const label = BASE.includes('preview') ? 'preview' : 'production';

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

async function call(pathname, { method = 'GET', token, body, timeoutMs = 30000 } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const started = performance.now();
  try {
    const res = await fetch(BASE + pathname, {
      method, headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* html or text */ }
    return { status: res.status, requestId: res.headers.get('x-request-id'), ms: Math.round(performance.now() - started), json, bytes: text.length };
  } catch (error) {
    return { status: 0, requestId: null, ms: Math.round(performance.now() - started), json: null, error: String(error && error.message || error), bytes: 0 };
  }
}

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

const report = { base: BASE, at: new Date().toISOString(), health: null, unauth5xx: [], unauth: 0, auth: [], livekit: null, requestIds: null, expiredSession: null, repeatedWorkspace: null, load: {} };
let failures = 0;
const token = await sessionToken();
const org = `organization_id=${ORG_ID}`;

/* 1) Health */
{
  const r = await call('/api/health');
  report.health = { status: r.status, ms: r.ms, requestId: r.requestId, body: r.json };
  if (r.status !== 200 || !r.json?.ok) failures += 1;
  console.log('HEALTH', r.status, `${r.ms}ms`, 'db=' + r.json?.db, 'runtime=' + r.json?.runtime);
}

/* 2) Unauthenticated sweep of every route */
for (const route of routeList) {
  const p = `/api/${route}`;
  const get = await call(p);
  const post = await call(p, { method: 'POST', body: {} });
  report.unauth += 2;
  for (const [m, r] of [['GET', get], ['POST', post]]) {
    if (r.status === 0 || r.status >= 500) {
      failures += 1;
      report.unauth5xx.push({ route, method: m, status: r.status, requestId: r.requestId, error: r.error || r.json?.error || null });
      console.log(`UNAUTH ${m} ${p} -> ${r.status}${r.error ? ' ' + r.error : ''}`);
    }
  }
}
console.log(`UNAUTH_SWEEP routes=${routeList.length} requests=${report.unauth} 5xx=${report.unauth5xx.length}`);

/* 3) Authenticated route sweep */
const checks = [
  ['/api/me'], ['/api/clinic?view=workspace&' + org], ['/api/clinic?view=overview&' + org],
  ['/api/clinic-overview?' + org], ['/api/dashboard?' + org], ['/api/agents?' + org], ['/api/extensions?summary=1&' + org],
  ['/api/team?' + org], ['/api/knowledge?' + org], ['/api/knowledge-documents?' + org], ['/api/calls?' + org],
  ['/api/usage?' + org], ['/api/analytics?' + org], ['/api/billing?mode=overview&' + org], ['/api/workspaces?' + org],
  ['/api/workflows?' + org], ['/api/integrations/connections?' + org], ['/api/integrations/logs?' + org],
  ['/api/engine/status?' + org], ['/api/provider-settings?' + org], ['/api/voices?' + org], ['/api/phone-numbers?' + org],
  ['/api/sip-trunks?' + org], ['/api/transfer-destinations?' + org], ['/api/sector-templates'], ['/api/support'],
  ['/api/developer-access?' + org], ['/api/developer-keys?' + org], ['/api/developer-portal?' + org],
  ['/api/usage-ledger?' + org], ['/api/ops/plans?' + org], ['/api/ops/executions?' + org],
];
for (const [p] of checks) {
  const r = await call(p, { token });
  report.auth.push({ path: p.split('?')[0], status: r.status, ms: r.ms, requestId: Boolean(r.requestId), error: r.status >= 400 ? r.json?.error || r.error || null : null });
  if (r.status === 0 || r.status >= 500) failures += 1;
  console.log(`AUTH GET ${p.split('?')[0].padEnd(28)} ${r.status} ${String(r.ms).padStart(4)}ms${r.status >= 500 || r.status === 0 ? ' <-- FAIL' : ''}`);
}

/* 4) LiveKit agent: cloud dispatch when enabled, or clear 503 when not deployed */
{
  const room = `sawti-${ORG_ID}-audit`;
  const r = await call('/api/livekit/agent', { method: 'POST', token, body: { action: 'start', roomName: room, organizationId: ORG_ID } });
  report.livekit = { status: r.status, started: r.json?.started ?? null, code: r.json?.code || null, retryable: r.json?.retryable ?? null, message: r.json?.error || null, ms: r.ms };
  let ok = false;
  if (r.status === 200 && r.json?.started === true) {
    const s = await call('/api/livekit/agent', { method: 'POST', token, body: { action: 'stop', roomName: room, organizationId: ORG_ID } });
    report.livekit.stopStatus = s.status;
    report.livekit.stopped = s.json?.stopped ?? null;
    ok = s.status === 200;
  } else {
    ok = r.status === 503 && r.json?.code === 'voice_agent_unavailable' && r.json?.retryable === true;
  }
  if (!ok) failures += 1;
  console.log('LIVEKIT_AGENT', ok ? 'PASS' : 'FAIL', JSON.stringify(report.livekit));
}

/* 5) Request IDs on success and error */
{
  const ids = [];
  for (let i = 0; i < 5; i += 1) ids.push((await call('/api/me', { token })).requestId);
  const bad = await call('/api/me', { token: 'invalid-token' });
  report.requestIds = { unique: new Set(ids).size === ids.length && ids.every(Boolean), errorStatus: bad.status, errorHasRequestId: Boolean(bad.json?.request_id && bad.requestId) };
  if (!report.requestIds.unique || !report.requestIds.errorHasRequestId) failures += 1;
  console.log('REQUEST_IDS', JSON.stringify(report.requestIds));
}

/* 6) Expired/invalid session -> 401, then fresh session still works */
{
  const expired = await call('/api/me', { token: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJleHBpcmVkIiwicm9sZSI6ImF1dGhlbnRpY2F0ZWQiLCJleHAiOjF9.invalid' });
  const fresh = await call('/api/me', { token });
  report.expiredSession = { expiredStatus: expired.status, freshStatus: fresh.status };
  if (expired.status !== 401 || fresh.status !== 200) failures += 1;
  console.log('SESSION', JSON.stringify(report.expiredSession));
}

/* 7) Repeated workspace load */
{
  const runs = [];
  for (let i = 0; i < 12; i += 1) {
    const r = await call(`/api/clinic?view=workspace&${org}`, { token });
    runs.push(r);
  }
  const bad = runs.filter((r) => r.status !== 200);
  report.repeatedWorkspace = { runs: runs.length, ok: runs.length - bad.length, failed: bad.length, ms: runs.map((r) => r.ms), maxMs: Math.max(...runs.map((r) => r.ms)) };
  if (bad.length) failures += 1;
  console.log('REPEATED_WORKSPACE', JSON.stringify({ ok: report.repeatedWorkspace.ok, failed: bad.length, maxMs: report.repeatedWorkspace.maxMs }));
}

/* 8) Concurrent load: 10, 25, 50 users */
{
  const targets = [
    ['/api/me', {}],
    [`/api/clinic?view=workspace&${org}`, {}],
    [`/api/dashboard?${org}`, {}],
    [`/api/clinic-overview?${org}`, {}],
    ['/api/health', {}],
  ];
  for (const users of [10, 25, 50]) {
    const started = performance.now();
    const results = await Promise.all(Array.from({ length: users }, (_, i) => {
      const [p, opts] = targets[i % targets.length];
      return call(p, { ...opts, token });
    }));
    const elapsed = Math.round(performance.now() - started);
    const statuses = results.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc; }, {});
    const sorted = results.map((r) => r.ms).sort((a, b) => a - b);
    const summary = { users, elapsedMs: elapsed, statuses, p50: sorted[Math.floor(sorted.length * 0.5)], p95: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))], max: sorted[sorted.length - 1] };
    report.load[users] = summary;
    if (statuses[0] || Object.keys(statuses).some((s) => Number(s) >= 500)) failures += 1;
    console.log(`LOAD ${users} users`, JSON.stringify(summary));
  }
}

fs.mkdirSync(path.join(root, '.cache'), { recursive: true });
fs.writeFileSync(path.join(root, '.cache', `audit-prod-${label}.json`), JSON.stringify(report, null, 2));
console.log(`\nDONE ${label} failures=${failures} routes=${routeList.length}`);
process.exit(failures ? 1 : 0);
