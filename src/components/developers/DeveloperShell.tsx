import { useEffect, useState } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Activity, ArrowRight, BookOpen, Code2, Cpu, Database, FileJson, Gauge, KeyRound, Menu, Moon, Sun,
  Package, Plug, Terminal, Volume2, Webhook, X, Globe,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useTheme } from '../../contexts/ThemeContext';
import { useOrg } from '../../contexts/OrgContext';
import { api } from '../../lib/api';
import { Button, Spinner } from '../ui';
import { cn } from '../../lib/utils';

const SECTIONS = [
  { to: '/developers', label: 'Overview', labelAr: 'نظرة عامة', icon: Activity, end: true },
  { to: '/developers/docs', label: 'API Documentation', labelAr: 'التوثيق', icon: BookOpen, end: false },
  { to: '/developers/keys', label: 'API Keys', labelAr: 'المفاتيح', icon: KeyRound, end: false },
  { to: '/developers/webhooks', label: 'Webhooks', labelAr: 'Webhooks', icon: Webhook, end: false },
  { to: '/developers/explorer', label: 'API Explorer', labelAr: 'المستكشف', icon: Terminal, end: false },
  { to: '/developers/logs', label: 'API Logs', labelAr: 'السجلات', icon: FileJson, end: false },
  { to: '/developers/sdks', label: 'SDKs', labelAr: 'SDKs', icon: Package, end: false },
  { to: '/developers/integrations', label: 'Integrations', labelAr: 'التكاملات', icon: Plug, end: false },
  { to: '/developers/widget', label: 'Widget SDK', labelAr: 'ويدجت SDK', icon: Code2, end: false },
  { to: '/developers/extensions', label: 'Extensions API', labelAr: 'واجهة الإضافات', icon: Database, end: false },
  { to: '/developers/voice', label: 'Voice Engine API', labelAr: 'محرك الصوت', icon: Volume2, end: false },
  { to: '/developers/usage', label: 'Usage & Limits', labelAr: 'الاستخدام والحدود', icon: Gauge, end: false },
];

interface DevAccess {
  email: string; name: string; business_role: string; is_owner: boolean;
  developer_access: { can_view_docs: boolean; can_manage_keys: boolean; can_manage_webhooks: boolean; can_use_explorer: boolean; environment: string } | null;
}

export function DeveloperShell() {
  const { activeOrg } = useOrg();
  const { user, loading } = useAuth();
  const { theme, toggle } = useTheme();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [lang, setLang] = useState<'ar' | 'en'>(() => (localStorage.getItem('sawti.devlang') as 'ar' | 'en') || 'ar');
  const [access, setAccess] = useState<DevAccess | null>(null);
  const [denied, setDenied] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => { localStorage.setItem('sawti.devlang', lang); }, [lang]);

  useEffect(() => {
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    return () => { document.documentElement.dir = 'rtl'; };
  }, [lang]);

  useEffect(() => {
    if (loading || !user || !activeOrg) return;
    let cancelled = false;
    (async () => {
      try {
        const data = await api<DevAccess>('/api/developer-access?me=1', { orgId: activeOrg.id });
        if (!cancelled) { setAccess(data); setDenied(null); }
      } catch (err) {
        if (!cancelled) setDenied(err instanceof Error ? err.message : 'تعذر التحقق من صلاحياتك');
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();
    return () => { cancelled = true; };
  }, [user, loading, activeOrg]);

  const t = (ar: string, en: string) => (lang === 'ar' ? ar : en);

  if (loading || !activeOrg) {
    return <div className="flex min-h-screen items-center justify-center bg-ink-950"><Spinner className="h-7 w-7" /></div>;
  }

  if (checking) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-ink-950">
        <Spinner className="h-7 w-7" />
        <p className="text-[13px] text-text-secondary">{t('جارٍ التحقق من صلاحيات البوابة…', 'Verifying portal access…')}</p>
      </div>
    );
  }

  if (denied || !access?.developer_access) {
    return (
      <div className="grid-lines flex min-h-screen items-center justify-center bg-ink-950 px-4" dir="rtl">
        <div className="max-w-md rounded-2xl border border-amber-500/25 bg-amber-500/[0.04] p-8 text-center">
          <KeyRound className="mx-auto h-8 w-8 text-amber-400" />
          <p className="mt-4 text-[15px] font-semibold text-amber-200">{t('لا تملك صلاحية بوابة المطورين', 'Developer portal access required')}</p>
          <p className="mt-2 text-[12.5px] leading-6 text-amber-300/70">{denied || 'اطلبها من مالك شركة'}</p>
          <Link to="/app"><Button className="mt-5">{t('العودة لمساحة العمل', 'Back to Business Workspace')}</Button></Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-bg transition-colors duration-200" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
      {/* الشريط العلوي الخاص بالبوابة */}
      <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-line/60 bg-bg/90 px-4 backdrop-blur-xl">
        <button onClick={() => setMobileOpen(true)} className="rounded-lg p-2 text-text-muted transition hover:bg-white/5 lg:hidden"><Menu className="h-5 w-5" /></button>
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-glow-500/25 bg-glow-500/[0.08] text-glow-300"><Code2 className="h-4 w-4" /></div>
          <div className="hidden sm:block">
            <p className="text-[13.5px] font-bold leading-4 text-text-main">{t('بوابة مطوري زيون', 'Zion Developer Portal')}</p>
            <p className="text-[9.5px] tracking-wide text-text-secondary">{activeOrg.name} · {access.developer_access.environment}</p>
          </div>
        </div>
        <div className="flex-1" />
        {/* مفتاح اللغة */}
        <button onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')} title="Language" className="flex h-8 items-center gap-1.5 rounded-lg border border-line px-2.5 text-[11px] text-text-muted transition hover:text-text-main">
          <Globe className="h-3.5 w-3.5" />{lang === 'ar' ? 'EN' : 'ع'}
        </button>
        <button onClick={toggle} title={theme === 'dark' ? 'الوضع الفاتح' : 'الوضع الداكن'} aria-label="تبديل الثيم"
          className="flex h-8 w-8 items-center justify-center rounded-lg border border-line text-text-muted transition hover:text-text-main">
          {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
        {/* Back to Business Workspace */}
        <button onClick={() => navigate('/app')} title={t('العودة لمساحة العمل', 'Back to Business Workspace')}
          className="flex h-8 items-center gap-1.5 rounded-lg border border-brand-500/30 bg-brand-500/[0.1] px-3 text-[11.5px] font-medium text-brand-300 transition hover:bg-brand-500/[0.18]">
          <ArrowRight className="h-3.5 w-3.5 rtl:hidden" /><ArrowRight className="hidden h-3.5 w-3.5 rotate-180 rtl:block" />
          <span className="hidden sm:inline">{t('مساحة العمل', 'Workspace')}</span>
        </button>
      </header>

      <div className="flex">
        {/* الشريط الجانبي الخاص بالبوابة */}
        <aside className={cn('fixed inset-y-0 z-40 w-64 border-e border-line bg-surface-2 pt-14 lg:sticky lg:top-14 lg:translate-x-0 lg:pt-0',
          'start-0 transition-transform lg:visible', mobileOpen ? 'translate-x-0 visible' : 'translate-x-full rtl:-translate-x-full invisible lg:visible rtl:lg:translate-x-0')}>
          <nav className="h-full space-y-0.5 overflow-y-auto p-3">
            <p className="mb-2 px-3 text-[9.5px] font-semibold uppercase tracking-wider text-text-secondary">{t('البوابة', 'Portal')}</p>
            {SECTIONS.map((s) => (
              <Link key={s.to} to={s.to} onClick={() => setMobileOpen(false)}
                className={cn('flex items-center gap-2.5 rounded-lg px-3 py-2 text-[12.5px] font-medium transition-all',
                  location.pathname === s.to
                    ? 'bg-glow-500/[0.12] text-glow-300 shadow-[inset_-2px_0_0_0_theme(colors.glow.500)]'
                    : 'text-text-muted hover:bg-secondary/60 hover:text-text-main')}>
                <s.icon className="h-4 w-4" />
                <span>{lang === 'ar' ? s.labelAr : s.label}</span>
              </Link>
            ))}
          </nav>
        </aside>

        {mobileOpen && <div className="fixed inset-0 z-30 bg-black/60 lg:hidden" onClick={() => setMobileOpen(false)} />}

        <main className="min-w-0 flex-1 p-4 sm:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

export { SECTIONS };
