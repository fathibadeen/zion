/**
 * Runs the existing Vercel-style API handlers (api/**) inside the Sites worker.
 *
 * The handlers expect Node's (req, res) shape: req.headers, req.query, req.body,
 * res.status().json(), res.write() for NDJSON streams. This module builds that
 * shape on top of the Worker fetch API, so the same api/** code runs with no
 * external server and no tunnel.
 *
 * Reliability layer:
 *  - Every request gets an X-Request-Id header and req.requestId.
 *  - Every 5xx response never exposes raw server/DB errors to the client:
 *    it returns a clear Arabic message, a stable code, retryable=true and the
 *    request id. The full error is logged on the server with the same id.
 */
import { Buffer } from 'node:buffer';

const DEFAULT_BODY_LIMIT = 1_000_000;
const AUDIO_BODY_LIMIT = 12_000_000;
const AUDIO_PREFIXES = ['/api/widget/', '/api/engine/stt', '/api/engine/stream', '/api/livekit/'];

/** Error codes whose message is written for the end user and must be kept. */
const EXPOSED_CODES = new Set([
  'voice_agent_unavailable',
  'db_unavailable',
  'MFA_REQUIRED',
  'plan_limit',
  'schema_missing',
]);

function maxBodyBytesFor(pathname = '') {
  return AUDIO_PREFIXES.some((prefix) => pathname.startsWith(prefix)) ? AUDIO_BODY_LIMIT : DEFAULT_BODY_LIMIT;
}

function parseQuery(searchParams) {
  const query = {};
  for (const [key, value] of searchParams) {
    if (!(key in query)) query[key] = value;
    else if (Array.isArray(query[key])) query[key].push(value);
    else query[key] = [query[key], value];
  }
  return query;
}

function parseCookies(header = '') {
  const cookies = {};
  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    const raw = part.slice(index + 1).trim();
    try {
      cookies[name] = decodeURIComponent(raw);
    } catch {
      cookies[name] = raw;
    }
  }
  return cookies;
}

function parseBody(buffer, contentType = '') {
  if (!buffer || !buffer.byteLength) return undefined;
  const type = String(contentType || '').toLowerCase();
  const text = new TextDecoder().decode(buffer);
  if (type.includes('application/json')) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  if (type.includes('application/x-www-form-urlencoded')) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  return text;
}

function buildHeaders(list, status) {
  const headers = new Headers();
  for (const { name, value } of list) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, String(item));
    } else if (value !== undefined && value !== null) {
      headers.set(name, String(value));
    }
  }
  if (status === 204 || status === 304) headers.delete('content-type');
  return headers;
}

function newRequestId() {
  try {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID();
  } catch { /* ignore */ }
  return `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function genericMessage(status) {
  if (status === 502 || status === 504) return 'تعذّر الوصول إلى خدمة خارجية يحتاجها الطلب حالياً. أعد المحاولة بعد قليل.';
  if (status === 503) return 'الخدمة غير متاحة مؤقتاً. أعد المحاولة بعد قليل.';
  return 'حدث خطأ في الخادم ولم يكتمل الطلب. أعد المحاولة بعد قليل.';
}

function genericCode(status) {
  if (status === 502 || status === 504) return 'upstream_error';
  if (status === 503) return 'service_unavailable';
  return 'server_error';
}

function isDbUnavailable(error) {
  const text = `${(error && error.code) || ''} ${(error && error.message) || ''}`;
  return /DB_UNAVAILABLE|DB_TIMEOUT|fetch failed|timeout|timed out|aborted|ECONNRESET|ECONNREFUSED|ETIMEDOUT|network/i.test(text);
}

function jsonResponse(payload, status, requestId) {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  if (requestId) headers['x-request-id'] = requestId;
  return new Response(JSON.stringify(payload), { status, headers });
}

function createRes(request, signal, meta) {
  const requestId = meta.requestId;
  let statusCode = 200;
  const headerList = [];
  const headerIndex = new Map();
  let bodyBytes = null;
  let stream = null;
  let streamController = null;
  let ended = false;
  let closeFired = false;
  const closeListeners = [];
  let resolveReady;
  const ready = new Promise((resolve) => { resolveReady = resolve; });

  const setHeader = (name, value) => {
    const key = String(name).toLowerCase();
    if (headerIndex.has(key)) {
      headerList[headerIndex.get(key)].value = value;
    } else {
      headerIndex.set(key, headerList.length);
      headerList.push({ name, value });
    }
  };

  const fireClose = () => {
    if (closeFired) return;
    closeFired = true;
    for (const listener of closeListeners) {
      try { listener(); } catch { /* ignore */ }
    }
  };

  const build = () => {
    const status = Number(statusCode) || 200;
    const headers = buildHeaders(headerList, status);
    if (!headers.has('cache-control')) headers.set('cache-control', 'no-store');
    if (!headers.has('x-request-id')) headers.set('x-request-id', requestId);
    if (request.method === 'HEAD' || status === 204 || status === 304) {
      return new Response(null, { status, headers });
    }
    if (stream) return new Response(stream, { status, headers });
    return new Response(bodyBytes, { status, headers });
  };

  const startStream = () => {
    if (stream) return;
    stream = new ReadableStream({
      start(controller) { streamController = controller; },
      cancel() { fireClose(); },
    });
    resolveReady(build());
  };

  const api = {
    get statusCode() { return statusCode; },
    set statusCode(value) { statusCode = value; },
    get headersSent() { return ended || Boolean(stream); },
    get writableEnded() { return ended; },
    get ready() { return ready; },
    status(code) { statusCode = code; return api; },
    setHeader,
    getHeader(name) {
      const entry = headerIndex.get(String(name).toLowerCase());
      return entry === undefined ? undefined : headerList[entry].value;
    },
    removeHeader(name) {
      const key = String(name).toLowerCase();
      const index = headerIndex.get(key);
      if (index === undefined) return;
      headerList.splice(index, 1);
      headerIndex.clear();
      headerList.forEach((entry, i) => headerIndex.set(entry.name.toLowerCase(), i));
    },
    writeHead(code, reasonOrHeaders, maybeHeaders) {
      statusCode = Number(code) || statusCode;
      const headers = typeof reasonOrHeaders === 'object' && reasonOrHeaders ? reasonOrHeaders : maybeHeaders;
      if (headers) {
        for (const [name, value] of Object.entries(headers)) setHeader(name, value);
      }
      return api;
    },
    flushHeaders() {
      if (!ended) startStream();
    },
    write(chunk) {
      if (ended) return false;
      startStream();
      if (chunk === undefined || chunk === null) return true;
      const bytes = chunk instanceof Uint8Array
        ? chunk
        : Buffer.isBuffer(chunk) ? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength) : new TextEncoder().encode(String(chunk));
      try { streamController.enqueue(bytes); } catch { return false; }
      return true;
    },
    end(chunk) {
      if (ended) return api;
      ended = true;
      if (stream) {
        if (chunk !== undefined && chunk !== null) {
          const bytes = chunk instanceof Uint8Array ? chunk : new TextEncoder().encode(String(chunk));
          try { streamController.enqueue(bytes); } catch { /* closed */ }
        }
        try { streamController.close(); } catch { /* already closed */ }
        resolveReady(build());
        return api;
      }
      if (chunk !== undefined && chunk !== null) {
        bodyBytes = chunk instanceof Uint8Array ? chunk : new TextEncoder().encode(String(chunk));
      }
      resolveReady(build());
      return api;
    },
    json(payload) {
      if (!headerIndex.has('content-type') && !headerIndex.has('Content-Type')) {
        setHeader('Content-Type', 'application/json; charset=utf-8');
      }
      ended = true;
      const status = Number(statusCode) || 200;
      // Raw handlers (not wrapped by withApi) may return err.message with a 5xx
      // status. Never send raw server/DB errors to the browser: log them with the
      // request id and send a clear message instead.
      if (status >= 500 && payload && typeof payload === 'object' && !Array.isArray(payload)
        && typeof payload.error === 'string' && !payload.request_id
        && !EXPOSED_CODES.has(payload.code)) {
        console.error(`[worker-api] request_id=${requestId} status=${status} ${meta.method} ${meta.pathname} error=${payload.error.slice(0, 600)}`);
        if (/DB_UNAVAILABLE|DB_TIMEOUT|fetch failed|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED/i.test(payload.error)) {
          statusCode = 503;
          payload = {
            ...payload,
            error: 'تعذّر الاتصال بقاعدة البيانات حالياً. أعد المحاولة بعد قليل.',
            code: 'db_unavailable',
            retryable: true,
            request_id: requestId,
          };
        } else {
          const generic = genericMessage(status);
          payload = {
            ...payload,
            error: generic,
            code: payload.code || genericCode(status),
            retryable: true,
            request_id: requestId,
          };
          if (typeof payload.message === 'string') payload.message = generic;
        }
      } else if (status >= 400 && payload && typeof payload === 'object' && !Array.isArray(payload) && !payload.request_id) {
        payload = { ...payload, request_id: requestId };
        if (status >= 500) console.error(`[worker-api] request_id=${requestId} status=${status} ${meta.method} ${meta.pathname} error=${String(payload.error || '').slice(0, 600)}`);
      }
      bodyBytes = new TextEncoder().encode(JSON.stringify(payload === undefined ? null : payload));
      resolveReady(build());
      return api;
    },
    send(payload) {
      if (payload !== null && typeof payload === 'object' && !Buffer.isBuffer(payload) && !(payload instanceof Uint8Array)) {
        return api.json(payload);
      }
      if (payload === undefined || payload === null) return api.end();
      return api.end(payload);
    },
    redirect(location, code = 302) {
      statusCode = code;
      setHeader('Location', location);
      return api.end();
    },
    on(event, listener) {
      if (event !== 'close' || typeof listener !== 'function') return api;
      if (signal && signal.aborted) queueMicrotask(listener);
      else {
        closeListeners.push(listener);
        if (signal) signal.addEventListener('abort', fireClose, { once: true });
      }
      return api;
    },
    once(event, listener) { return api.on(event, listener); },
    /** Called by the router when the handler returns a normal (non-stream) response. */
    finish() {
      if (ended) return;
      if (stream) {
        ended = true;
        try { streamController.close(); } catch { /* closed */ }
        return;
      }
      ended = true;
      resolveReady(build());
    },
  };

  return api;
}

/**
 * Route /api/** to its handler, using the same file resolution as scripts/dev-api.mjs:
 * api/<rel>.js or api/<rel>/index.js.
 */
export async function handleApiRequest(request, handlers, ctx) {
  const url = new URL(request.url);
  const pathname = url.pathname;
  const incomingId = request.headers.get('x-request-id');
  const requestId = incomingId && /^[\w.-]{8,96}$/.test(incomingId) ? incomingId : newRequestId();

  const rel = pathname.replace(/^\/api(?:\/|$)/, '').replace(/\/+$/, '');
  const handler = handlers[rel] || (rel ? handlers[`${rel}/index`] : null);
  if (typeof handler !== 'function') {
    return jsonResponse({ error: `لا توجد دالة لهذا المسار: ${pathname}`, request_id: requestId }, 404, requestId);
  }

  const headers = {};
  for (const [name, value] of request.headers) headers[name.toLowerCase()] = value;
  const host = url.host;
  if (!headers.host) headers.host = host;
  if (!headers['x-forwarded-host']) headers['x-forwarded-host'] = host;
  if (!headers['x-forwarded-proto']) headers['x-forwarded-proto'] = url.protocol.replace(':', '');
  if (!headers['x-forwarded-for'] && headers['cf-connecting-ip']) headers['x-forwarded-for'] = headers['cf-connecting-ip'];
  if (!headers['x-forwarded-for']) headers['x-forwarded-for'] = '0.0.0.0';
  headers['x-request-id'] = requestId;

  const limit = maxBodyBytesFor(pathname);
  let rawBody = null;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const declared = Number(headers['content-length']);
    if (Number.isFinite(declared) && declared > limit) {
      return jsonResponse({ error: `حجم الطلب يتجاوز الحد المسموح (${Math.round(limit / 1_000_000)}MB)`, code: 'payload_too_large', request_id: requestId }, 413, requestId);
    }
    try {
      const buffer = await request.arrayBuffer();
      if (buffer.byteLength > limit) {
        return jsonResponse({ error: `حجم الطلب يتجاوز الحد المسموح (${Math.round(limit / 1_000_000)}MB)`, code: 'payload_too_large', request_id: requestId }, 413, requestId);
      }
      rawBody = buffer.byteLength ? new Uint8Array(buffer) : null;
    } catch {
      rawBody = null;
    }
  }

  const req = {
    method: request.method,
    url: pathname + url.search,
    path: pathname,
    requestId,
    query: parseQuery(url.searchParams),
    headers,
    cookies: parseCookies(headers.cookie),
    body: parseBody(rawBody, headers['content-type']),
    socket: { remoteAddress: headers['cf-connecting-ip'] || headers['x-forwarded-for'] || 'unknown' },
  };

  const res = createRes(request, request.signal, { requestId, method: request.method, pathname });

  const run = (async () => {
    try {
      await handler(req, res);
      res.finish();
    } catch (error) {
      let status = error && error.statusCode ? error.statusCode : 500;
      let message = (error && error.message) || 'حدث خطأ غير متوقع في الخادم';
      let code = error && error.code ? String(error.code) : undefined;
      if (status >= 500 && isDbUnavailable(error)) {
        status = 503;
        message = 'تعذّر الاتصال بقاعدة البيانات حالياً. أعد المحاولة بعد قليل.';
        code = 'db_unavailable';
      }
      const exposed = error && error.expose === true;
      if (status >= 500) {
        console.error(`[worker-api] request_id=${requestId} status=${status} ${request.method} ${pathname} error=${error && (error.stack || error.message || error)}`);
      } else {
        console.warn(`[worker-api] request_id=${requestId} status=${status} ${request.method} ${pathname} error=${String(message).slice(0, 300)}`);
      }
      if (!res.headersSent) {
        if (status >= 500 && !exposed) {
          res.status(status).json({ error: genericMessage(status), code: code && EXPOSED_CODES.has(code) ? code : genericCode(status), retryable: true, request_id: requestId });
        } else {
          res.status(status).json({ error: message, ...(code ? { code } : {}), ...(status >= 500 ? { retryable: true } : {}), request_id: requestId });
        }
      } else {
        res.finish();
      }
    }
  })();

  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(run.catch(() => undefined));
  return res.ready;
}
