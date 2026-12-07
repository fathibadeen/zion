import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.tsx';
import { handleGoogleRedirect } from './lib/googleAuth.ts';
import { ThemeProvider, getInitialTheme } from './contexts/ThemeContext.tsx';
import ErrorBoundary from './components/ErrorBoundary.tsx';

handleGoogleRedirect();

// منع وميض الثيم الخاطئ: تطبيق فوري قبل أول رسم
(() => {
  const t = getInitialTheme();
  if (t === 'dark') document.documentElement.dataset.theme = 'dark';
  document.documentElement.style.colorScheme = t;
})();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* الحدّ الأعلى: يلتقط أيضًا أخطاء المزوّدات وتحميل الحِزم، فلا تبقى الصفحة فارغة */}
    <ErrorBoundary label="root">
      <ThemeProvider>
        <App />
      </ThemeProvider>
    </ErrorBoundary>
  </StrictMode>
);
