/**
 * سيرفر تطوير محلي لدوال Vercel في `api/**`.
 *
 * لماذا: `vite dev` لا ينفّذ دوال serverless، وكان يقدّم ملفات `api/*.js`
 * نفسها كوحدة JS مع 200، فيحسبها العميل استجابة ناجحة ويقرأ كائناً فارغاً.
 * هذا السيرفر ينفّذ الدوال فعلياً على المنفذ 3001، وVite يمرّر `/api` إليه
 * عبر `server.proxy` في `vite.config.ts`.
 *
 * التشغيل (نافذتان):
 *   npm run dev:api     # هذا السيرفر — المنفذ 3001
 *   npm run dev         # Vite — المنفذ 3000
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

// متغيّرات البيئة تُقرأ عند تحميل الدوال (api/db-client.js)، فتُحمَّل قبل أي import.
// DEV_API_SKIP_ENV=1 يمنع تحميل .env (تستخدمه اختبارات التكامل مع قاعدة وهمية).
if (process.env.DEV_API_SKIP_ENV !== '1') {
  for (const file of ['.env.local', '.env']) {
    try {
      process.loadEnvFile(path.join(root, file));
    } catch {
      /* الملف غير موجود — نكمل بمتغيّرات البيئة الحالية */
    }
  }
}

if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
  console.error(
    '[api] تنبيه: NEXT_PUBLIC_SUPABASE_URL أو SUPABASE_SERVICE_ROLE_KEY غير موجود في .env — ' +
      'الدوال التي تحتاج قاعدة البيانات سترجع أخطاء 500.'
  );
}

const PORT = Number(process.env.DEV_API_PORT || 3001);
const HOST = process.env.DEV_API_HOST || '127.0.0.1';
const modules = new Map();

/** يحوّل /api/admin/agents إلى api/admin/agents.js أو api/admin/agents/index.js */
function resolveHandlerFile(pathname) {
  const rel = pathname.replace(/^\/api(?:\/|$)/, '').replace(/\/+$/, '');
  const base = path.join(root, 'api', rel);
  const candidates = rel ? [`${base}.js`, path.join(base, 'index.js'), path.join(base, 'index.mjs')] : [];
  for (const candidate of candidates) {
    const normalized = path.resolve(candidate);
    if (!normalized.startsWith(path.join(root, 'api'))) continue; // لا خروج عن مجلد api
    if (fs.existsSync(normalized) && fs.statSync(normalized).isFile()) return normalized;
  }
  return null;
}

/** import مع كسر الكاش عند تغيّر الملف، فتظهر تعديلاتك بلا إعادة تشغيل. */
async function loadHandler(file) {
  const stamp = fs.statSync(file).mtimeMs;
  const cached = modules.get(file);
  if (cached && cached.stamp === stamp) return cached.module;
  const module = await import(`${pathToFileURL(file).href}?t=${stamp}`);
  modules.set(file, { stamp, module });
  return module;
}

/** حد جسم الطلب — نفس حدود engine/api-helpers (المسارات الصوتية أكبر). */
const DEFAULT_BODY_LIMIT = 1_000_000;
const AUDIO_BODY_LIMIT = 12_000_000;
const AUDIO_PREFIXES = ['/api/widget/', '/api/engine/stt', '/api/engine/stream', '/api/livekit/'];
function maxBodyBytesFor(pathname = '') {
  return AUDIO_PREFIXES.some((prefix) => pathname.startsWith(prefix)) ? AUDIO_BODY_LIMIT : DEFAULT_BODY_LIMIT;
}
class BodyTooLargeError extends Error {}

async function readBody(req, maxBytes = DEFAULT_BODY_LIMIT) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) throw new BodyTooLargeError();
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new BodyTooLargeError();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseBody(buffer, contentType = '') {
  if (!buffer.length) return undefined;
  const type = contentType.toLowerCase();
  const text = buffer.toString('utf8');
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
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

/** يعطي req/res نفس الشكل الذي تتوقعه دوال Vercel. */
function decorate(rawReq, rawRes, url) {
  const req = rawReq;
  req.query = parseQuery(url.searchParams);
  req.cookies = parseCookies(rawReq.headers.cookie);
  req.path = url.pathname;

  rawRes.status = (code) => {
    rawRes.statusCode = code;
    return rawRes;
  };
  rawRes.json = (payload) => {
    if (!rawRes.headersSent) rawRes.setHeader('Content-Type', 'application/json; charset=utf-8');
    rawRes.end(JSON.stringify(payload));
    return rawRes;
  };
  rawRes.send = (payload) => {
    if (payload !== null && typeof payload === 'object' && !Buffer.isBuffer(payload)) return rawRes.json(payload);
    rawRes.end(payload);
    return rawRes;
  };
  rawRes.redirect = (location, code = 302) => {
    rawRes.statusCode = code;
    rawRes.setHeader('Location', location);
    rawRes.end();
    return rawRes;
  };
  return { req, res: rawRes };
}

const server = http.createServer(async (rawReq, rawRes) => {
  const started = Date.now();
  const url = new URL(rawReq.url || '/', `http://${rawReq.headers.host || `${HOST}:${PORT}`}`);
  const log = (status) =>
    console.log(`[api] ${rawReq.method} ${url.pathname}${url.search} → ${status} (${Date.now() - started}ms)`);

  if (!url.pathname.startsWith('/api/') && url.pathname !== '/api') {
    rawRes.statusCode = 404;
    rawRes.setHeader('Content-Type', 'application/json; charset=utf-8');
    rawRes.end(JSON.stringify({ error: 'سيرفر التطوير يقدّم مسارات /api فقط' }));
    return log(404);
  }

  const file = resolveHandlerFile(url.pathname);
  if (!file) {
    rawRes.statusCode = 404;
    rawRes.setHeader('Content-Type', 'application/json; charset=utf-8');
    rawRes.end(JSON.stringify({ error: `لا توجد دالة لهذا المسار: ${url.pathname}` }));
    return log(404);
  }

  const { req, res } = decorate(rawReq, rawRes, url);
  try {
    const module = await loadHandler(file);
    const handler = module.default;
    if (typeof handler !== 'function') throw new Error('الملف لا يصدّر دالة افتراضية');
    if (rawReq.method !== 'GET' && rawReq.method !== 'HEAD') {
      req.body = parseBody(await readBody(rawReq, maxBodyBytesFor(url.pathname)), rawReq.headers['content-type']);
    }
    await handler(req, res);
    if (!res.writableEnded) res.end();
    log(res.statusCode);
  } catch (error) {
    const tooLarge = error instanceof BodyTooLargeError;
    const message = tooLarge
      ? `حجم الطلب يتجاوز الحد المسموح (${Math.round(maxBodyBytesFor(url.pathname) / 1_000_000)}MB)`
      : error && error.message ? error.message : String(error);
    const status = tooLarge ? 413 : 500;
    if (!tooLarge) console.error(`[api] ✗ ${rawReq.method} ${url.pathname}:`, (error && error.stack) || error);
    if (!res.headersSent) {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: message }));
    } else if (!res.writableEnded) {
      res.end();
    }
    log(status);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[api] دوال api/** تعمل على http://${HOST}:${PORT}`);
});
