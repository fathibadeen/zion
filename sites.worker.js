/**
 * عامل Freebuff Sites: يقدّم الواجهة المبنية (dist) ويشغّل دوال api/** داخله.
 *
 * لماذا: الخادم المحلي والنفق العام كانا ينقطعان (VM يتوقف، نفق مجاني يدور عنوانه)
 * فتظهر 520/502. الآن كل الطلبات تُعالَج داخل العامل نفسه، بلا خادم خارجي.
 *
 * - المسارات العادية: تُقدَّم من الأصول المبنية (env.ASSETS).
 * - مسارات /api: تُنفَّذ دوال Vercel-style عبر worker/api-router.js.
 * - الأسرار (Supabase، مفاتيح المزودين) تُضبط كأسرار Worker في Sites.
 */
async function importHandlers() {
  return import('virtual:api-handlers');
}

/** يوصل متغيّرات env إلى process.env كما تتوقعها دوال api/**. */
function ensureProcessEnv(env) {
  const g = globalThis;
  try {
    if (!g.process) {
      g.process = {
        env: {},
        argv: [],
        platform: 'worker',
        versions: {},
        cwd: () => '/',
        nextTick: (fn, ...args) => queueMicrotask(() => fn(...args)),
      };
    }
    if (!g.process.env) g.process.env = {};
    if (typeof g.process.cwd !== 'function') g.process.cwd = () => '/';
    for (const key of Object.keys(env || {})) {
      const value = env[key];
      if (typeof value !== 'string') continue;
      if (g.process.env[key] === undefined) {
        try { g.process.env[key] = value; } catch { /* بيئة للقراءة فقط */ }
      }
    }
    try {
      if (!g.process.env.VOICE_CACHE) g.process.env.VOICE_CACHE = 'off';
      if (!g.process.env.NODE_ENV) g.process.env.NODE_ENV = 'production';
      if (!g.process.env.ZION_WORKER) g.process.env.ZION_WORKER = '1';
    } catch { /* بيئة للقراءة فقط */ }
  } catch { /* لا نمنع الطلب */ }
}

async function handleApi(request, env, ctx) {
  ensureProcessEnv(env);
  let handlers;
  try {
    ({ handlers } = await importHandlers());
  } catch (error) {
    console.error('[worker] failed to load api handlers', error && (error.stack || error.message));
    return new Response(JSON.stringify({ error: 'تعذّر تحميل واجهة API' }), {
      status: 500,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });
  }
  const { handleApiRequest } = await import('./worker/api-router.js');
  return handleApiRequest(request, handlers, ctx);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');
    if (!isApi) return env.ASSETS.fetch(request);
    return handleApi(request, env, ctx);
  },
};
