/**
 * قاعدة Supabase وهمية في الذاكرة لاختبارات التكامل (HTTP حقيقي عبر dev-api).
 * تنفّذ الحد الأدنى من GoTrue (/auth/v1/user) وPostgREST (/rest/v1/<table>):
 * فلترة eq/neq/gt/gte/lt/lte/is/in/ilike/or، ترتيب، حد، دمج organizations،
 * وإدراج/تحديث/حذف مع إرجاع التمثيل. بلا اعتماديات خارجية وبلا لمس قاعدة حقيقية.
 */
import http from 'node:http';
import crypto from 'node:crypto';

const FILTER_SKIP = new Set(['select', 'order', 'limit', 'offset', 'columns', 'on_conflict']);

function matchesAtomic(row, expr) {
  const match = String(expr).match(/^([^.]+)\.([^.]+)\.(.*)$/s);
  if (!match) return true;
  const [, key, op, rawValue] = match;
  const value = rawValue.replace(/^"|"$/g, '');
  const current = row[key];
  switch (op) {
    case 'eq':
      return String(current ?? '') === value;
    case 'neq':
      return String(current ?? '') !== value;
    case 'gt':
      return current != null && (isNaN(Number(current)) || isNaN(Number(value)) ? String(current) > value : Number(current) > Number(value));
    case 'gte':
      return current != null && String(current) >= value;
    case 'lt':
      return current != null && (isNaN(Number(current)) || isNaN(Number(value)) ? String(current) < value : Number(current) < Number(value));
    case 'lte':
      return current != null && String(current) <= value;
    case 'is':
      if (value === 'null') return current === null || current === undefined;
      return String(current) === value;
    case 'in': {
      const inner = value.replace(/^\(|\)$/g, '');
      const parts = inner.split(',').map((part) => part.trim().replace(/^"|"$/g, ''));
      return parts.includes(String(current ?? ''));
    }
    case 'ilike': {
      const needle = value.replace(/%/g, '').toLowerCase();
      return String(current ?? '').toLowerCase().includes(needle);
    }
    default:
      return true;
  }
}

function matchesOr(row, expr) {
  const inner = String(expr).replace(/^\(|\)$/g, '');
  // تقسيم على الفواصل خارج الأقواس والاقتباس
  const parts = [];
  let depth = 0;
  let quote = false;
  let buffer = '';
  for (const ch of inner) {
    if (ch === '"') quote = !quote;
    if (!quote && ch === '(') depth += 1;
    if (!quote && ch === ')') depth -= 1;
    if (!quote && depth === 0 && ch === ',') {
      parts.push(buffer);
      buffer = '';
      continue;
    }
    buffer += ch;
  }
  if (buffer) parts.push(buffer);
  return parts.some((part) => matchesAtomic(row, part.trim()));
}

function filterRows(rows, params) {
  let result = rows.slice();
  for (const [key, raw] of params.entries()) {
    if (FILTER_SKIP.has(key)) continue;
    if (key === 'or') {
      const expr = raw.startsWith('(') ? raw : `(${raw})`;
      result = result.filter((row) => matchesOr(row, expr));
      continue;
    }
    result = result.filter((row) => matchesAtomic(row, `${key}.${raw}`));
  }
  const order = params.get('order');
  if (order) {
    const [column, dir] = order.split(',')[0].split('.');
    const sign = dir === 'desc' ? -1 : 1;
    result.sort((a, b) => {
      const av = a[column];
      const bv = b[column];
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      return av > bv ? sign : av < bv ? -sign : 0;
    });
  }
  const offset = Number(params.get('offset') || 0) || 0;
  const limit = params.get('limit') ? Number(params.get('limit')) : null;
  if (offset) result = result.slice(offset);
  if (limit != null && Number.isFinite(limit)) result = result.slice(0, limit);
  return result;
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}

/**
 * @param {{ tables?: Record<string, any[]>, tokens?: Record<string, object> }} seed
 */
export async function startMockSupabase({ tables = {}, tokens = {} } = {}) {
  const state = {
    tables: {},
    tokens: new Map(Object.entries(tokens)),
    missingTables: new Set(),
    requests: [],
  };
  for (const [name, rows] of Object.entries(tables)) state.tables[name] = rows.map((row) => ({ ...row }));

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    state.requests.push(`${req.method} ${url.pathname}${url.search}`);
    const send = (status, payload, headers = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(payload === undefined ? '' : JSON.stringify(payload));
    };

    // تحكم الاختبار: حذف جداول مؤقتاً لمحاكاة migration غير مطبّقة
    if (url.pathname === '/__mock/missing' && req.method === 'POST') {
      const body = await readJson(req);
      state.missingTables = new Set(Array.isArray(body?.tables) ? body.tables : []);
      return send(200, { ok: true, missing: [...state.missingTables] });
    }

    if (url.pathname === '/auth/v1/user' && req.method === 'GET') {
      const token = String(req.headers.authorization || '').replace('Bearer ', '').trim();
      const user = state.tokens.get(token);
      if (!user) return send(401, { message: 'Invalid JWT' });
      return send(200, {
        id: user.id,
        aud: 'authenticated',
        role: 'authenticated',
        email: user.email,
        user_metadata: user.user_metadata || {},
        app_metadata: {},
      });
    }

    const restMatch = url.pathname.match(/^\/rest\/v1\/([^/]+)$/);
    if (!restMatch) return send(404, { message: 'not found' });
    const table = restMatch[1];
    if (state.missingTables.has(table) || !state.tables[table]) {
      return send(404, {
        code: 'PGRST205',
        details: null,
        hint: null,
        message: `Could not find the table 'public.${table}' in the schema cache`,
      });
    }

    const rows = state.tables[table];
    const params = url.searchParams;
    const wantsObject = String(req.headers.accept || '').includes('pgrst.object+json');
    const wantsRepresentation = String(req.headers.prefer || '').includes('return=representation')
      || wantsObject
      || req.method === 'GET';

    const respondRows = (payloadRows, status = 200, emptyStatus = 200) => {
      if (!wantsRepresentation) return send(emptyStatus, undefined);
      if (wantsObject) {
        if (payloadRows.length !== 1) {
          return send(406, {
            code: 'PGRST116',
            details: `The result contains ${payloadRows.length} rows`,
            hint: null,
            message: 'JSON object requested, multiple (or no) rows returned',
          });
        }
        return send(status, payloadRows[0]);
      }
      return send(status, payloadRows);
    };

    const embedOrganizations = (list) => {
      const select = params.get('select') || '';
      if (!select.includes('organizations!')) return list;
      const orgs = state.tables.organizations || [];
      return list.map((row) => {
        const found = orgs.find((org) => org.id === row.organization_id);
        return { ...row, organizations: found ? { ...found } : null };
      });
    };

    if (req.method === 'GET') {
      const filtered = filterRows(rows, params);
      const embedded = embedOrganizations(filtered);
      if (wantsObject) {
        if (embedded.length !== 1) {
          return send(406, {
            code: 'PGRST116',
            details: `The result contains ${embedded.length} rows`,
            hint: null,
            message: 'JSON object requested, multiple (or no) rows returned',
          });
        }
        return send(200, embedded[0]);
      }
      return send(200, embedded);
    }

    if (req.method === 'POST') {
      const body = await readJson(req);
      const items = Array.isArray(body) ? body : body ? [body] : [];
      const inserted = items.map((item) => ({
        id: crypto.randomUUID(),
        created_at: new Date().toISOString(),
        ...item,
      }));
      rows.push(...inserted);
      return respondRows(inserted.map((r) => ({ ...r })), 201, 201);
    }

    if (req.method === 'PATCH') {
      const body = (await readJson(req)) || {};
      const matched = filterRows(rows, params);
      for (const row of matched) Object.assign(row, body);
      return respondRows(matched.map((r) => ({ ...r })), 200, 204);
    }

    if (req.method === 'DELETE') {
      const matched = filterRows(rows, params);
      for (const row of matched) {
        const index = rows.indexOf(row);
        if (index !== -1) rows.splice(index, 1);
      }
      return respondRows(matched.map((r) => ({ ...r })), 200, 204);
    }

    return send(405, { message: 'method not allowed' });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    state,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

/** منفذ حر على 127.0.0.1 لسيرفر dev-api في الاختبار. */
export async function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = http.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}
