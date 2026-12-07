/**
 * عامل نشر الواجهة الثابتة (Vite SPA) على Freebuff Sites.
 * لا منطق تطبيق هنا: كل الصوت يعمل على خادم Node خارجي، وهذا الموقع
 * يقدّم الواجهة فقط (Sites لا ينفّذ /api).
 */
export default {
  async fetch(request, env) {
    return env.ASSETS.fetch(request);
  },
};
