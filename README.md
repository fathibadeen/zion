# ZION Voice Platform — React + TypeScript + Vite على Sites Worker

## المعمارية الحيّة (بلا خادم محلي ولا نفق)

- الواجهة المبنية (`dist/`) يُقدّمها Sites Worker عبر `env.ASSETS`.
- كل مسارات `/api/**` تُنفَّذ داخل العامل نفسه: `sites.worker.js` ← `worker/api-router.js` ← معالجات `api/**` المجمّعة في `freebuff-sites-build/worker.js`.
- لا اعتماد على `localhost` أو `cloudflared` أو خادم مؤقت في المسار الحي. سكربتا `scripts/api-tunnel.mjs` و`scripts/dev-api.mjs` للتطوير المحلي فقط.
- مكتبات Node غير المدعومة في Worker لها بدائل صريحة في `worker/shims/` (fs يرفض الكتابة، DNS عبر DNS-over-HTTPS، QR كـ SVG، و`@livekit/rtc-node` يرفض التشغيل بوضوح).

### البناء والنشر

```bash
npm ci
npm run build          # tsc -b && vite build → dist/
node scripts/build-worker.mjs   # يجمع العامل → freebuff-sites-build/worker.js
```

انشر عبر Sites بمُعرّف طلب جديد لكل بيئة: `manifestPath` = `sites.manifest.json`.
الترتيب: preview ثم production. بعد النشر تحقق من `/api/health` ثم شغّل:

```bash
node scripts/audit-worker-local.mjs --routes --auth --outage   # اختبار الحزمة محلياً
node scripts/audit-prod.mjs https://zion-9am9ey.freebuff.site   # طرق API + حمل 10/25/50
node scripts/audit-browser.mjs https://zion-9am9ey.freebuff.site # متصفح حقيقي
```

### الأسرار المطلوبة في Sites (preview و production)

`NEXT_PUBLIC_SUPABASE_URL`، `SUPABASE_SERVICE_ROLE_KEY`، `SAWTI_ENCRYPTION_KEY`، `GROQ_API_KEY`، `GROQ_MODEL`، `DEEPGRAM_API_KEY`، `LIVEKIT_URL`، `LIVEKIT_API_KEY`، `LIVEKIT_API_SECRET`.
تُضبط من Sites → Secrets (أو أداة Sites `set_secret`). لا تُوضع في Git ولا في الواجهة.

### LiveKit

وكيل الصوت (WebRTC) عملية Node مستقلة ولا يعمل داخل Worker. التفاصيل في `docs/LIVEKIT-AGENT-DEPLOY.md`.
تقرير التدقيق والاختبارات في `docs/PRODUCTION-RELIABILITY-AUDIT.md`.

## React + TypeScript + Vite (القالب)

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Babel](https://babeljs.io/) (or [oxc](https://oxc.rs) when used in [rolldown-vite](https://vite.dev/guide/rolldown)) for Fast Refresh
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/) for Fast Refresh

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type-aware lint rules:

```js
export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...

      // Remove tseslint.configs.recommended and replace with this
      tseslint.configs.recommendedTypeChecked,
      // Alternatively, use this for stricter rules
      tseslint.configs.strictTypeChecked,
      // Optionally, add this for stylistic rules
      tseslint.configs.stylisticTypeChecked,

      // Other configs...
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```

You can also install [eslint-plugin-react-x](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-x) and [eslint-plugin-react-dom](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-dom) for React-specific lint rules:

```js
// eslint.config.js
import reactX from 'eslint-plugin-react-x'
import reactDom from 'eslint-plugin-react-dom'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...
      // Enable lint rules for React
      reactX.configs['recommended-typescript'],
      // Enable lint rules for React DOM
      reactDom.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```
