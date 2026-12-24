import { createClient } from '@supabase/supabase-js';
import { triggerRestore } from './db-wake.js';

/**
 * Supabase client for api/**.
 *
 * Reliability notes for the Sites worker:
 *  - One client per isolate is created and reused. Supabase-js is stateless
 *    (HTTP/Fetch per query): there is no socket pool to exhaust inside a Worker.
 *  - Every DB request has a hard timeout (ZION_DB_TIMEOUT_MS, default 15s).
 *  - Read requests (GET/HEAD) retry once on a network error or 5xx gateway
 *    error with a short backoff. Writes never retry (no duplicate inserts).
 *  - A failed DB call surfaces as DB_UNAVAILABLE so the API layer answers 503
 *    with a clear retryable message instead of hanging or returning 500.
 */
const DB_TIMEOUT_MS = Math.max(2000, Number(process.env.ZION_DB_TIMEOUT_MS) || 15000);
const RETRY_DELAY_MS = 250;

function dbUnavailable(reason) {
  const error = new Error(`DB_UNAVAILABLE: ${reason}`);
  error.code = 'DB_TIMEOUT';
  error.dbUnavailable = true;
  return error;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithDbGuard(url, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const idempotent = method === 'GET' || method === 'HEAD';
  const attempts = idempotent ? 2 : 1;
  const callerSignal = options.signal;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DB_TIMEOUT_MS);
    let onCallerAbort = null;
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort();
      else {
        onCallerAbort = () => controller.abort();
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });
      }
    }
    try {
      const res = await fetch(url, { ...options, signal: controller.signal });
      if (!res.ok && res.status >= 500) triggerRestore();
      const gatewayFailure = res.status === 500 || res.status === 502 || res.status === 503 || res.status === 504;
      if (idempotent && gatewayFailure && attempt + 1 < attempts) {
        clearTimeout(timer);
        if (onCallerAbort) callerSignal.removeEventListener('abort', onCallerAbort);
        await sleep(RETRY_DELAY_MS);
        continue;
      }
      return res;
    } catch (error) {
      const timedOut = Boolean(error && (error.name === 'AbortError' || controller.signal.aborted));
      if (attempt + 1 < attempts && !(callerSignal && callerSignal.aborted)) {
        clearTimeout(timer);
        if (onCallerAbort) callerSignal.removeEventListener('abort', onCallerAbort);
        await sleep(RETRY_DELAY_MS);
        continue;
      }
      throw dbUnavailable(timedOut ? `database request timed out after ${DB_TIMEOUT_MS}ms` : 'database request failed');
    } finally {
      clearTimeout(timer);
      if (onCallerAbort && callerSignal) callerSignal.removeEventListener('abort', onCallerAbort);
    }
  }
  throw dbUnavailable('database request failed');
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

const supabase = createClient(supabaseUrl, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: {
    fetch: fetchWithDbGuard,
    headers: { 'x-application-name': 'zion-sites-worker' },
  },
});

export { DB_TIMEOUT_MS, fetchWithDbGuard };
export default supabase;
