/**
 * عامل نشر الواجهة الثابتة (Vite SPA) على Freebuff Sites.
 *
 * - المسارات العادية: تُقدَّم من الأصول المبنية (dist).
 * - مسارات /api: تُمرَّر إلى خادم Node خارجي إن ضُبط المتغيّر API_ORIGIN
 *   (Sites لا ينفّذ دوال serverless ولا خوادم Node). الوكيل هنا يحفظ نفس
 *   الأصل للمتصفح فلا حاجة لتعديل كود الواجهة ولا لـCORS.
 * - بلا API_ORIGIN: ردّ 404 JSON صريح — لا HTML بحالة 200.
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');

    if (!isApi) return env.ASSETS.fetch(request);

    const origin = env.API_ORIGIN ? String(env.API_ORIGIN).replace(/\/+$/, '') : '';
    if (!origin) {
      return new Response(
        JSON.stringify({ error: 'واجهة API تعمل على خادم Node منفصل — اضبط API_ORIGIN لهذا الموقع' }),
        { status: 404, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } }
      );
    }

    const target = origin + url.pathname + url.search;
    const headers = new Headers(request.headers);
    // ترويسات الوكيل التي لا يجب تمريرها كما هي
    headers.delete('host');
    headers.delete('cf-connecting-ip');
    headers.delete('cf-ray');
    headers.delete('cf-visitor');
    headers.delete('cf-ipcountry');
    headers.delete('x-forwarded-proto');

    const upstream = await fetch(target, {
      method: request.method,
      headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
      redirect: 'manual',
    });

    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.delete('content-encoding');
    responseHeaders.delete('content-length');
    responseHeaders.delete('transfer-encoding');
    responseHeaders.set('cache-control', 'no-store');

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  },
};
