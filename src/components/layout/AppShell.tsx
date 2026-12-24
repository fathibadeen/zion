import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, Link } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BarChart3, BookOpen, Bot, CalendarCheck, ChevronDown, LayoutDashboard, LogOut, Menu, MessageCircle,
  MessageSquareWarning, PhoneCall, PhoneForwarded, Plus, Settings, ShoppingBag, Sparkles, Star, Ticket,
  UserPlus, X, Inbox as InboxIcon, MonitorSmartphone, Code2, Package, Moon, Sun,
  CreditCard,
  Wand2,
  Blocks,
  Layers,
  Stethoscope,
  Workflow,
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useTheme } from '../../contexts/ThemeContext';
import { useOrg } from '../../contexts/OrgContext';
import { useToast } from '../../contexts/ToastContext';
import { useEngineStatus } from '../../hooks/queries';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { Button, Card, Field, Input, Select, Spinner } from '../ui';
import { Avatar, EngineModePill } from '../bits';
import { cn } from '../../lib/utils';

/* الهيكل المعتمد للقائمة الجانبية — ثلاثة أقسام (لا مساحات عمل ولا إضافات هنا) */
const NAV_SECTIONS: { title: string; items: { to: string; label: string; icon: any; end?: boolean }[] }[] = [
  {
    title: 'الرئيسية',
    items: [
      { to: '/app', label: 'الرئيسية', icon: LayoutDashboard, end: true },
      { to: '/app/agents', label: 'الوكلاء', icon: Bot, end: false },
      { to: '/app/templates', label: 'القوالب ومساحات العمل', icon: Layers, end: false },
      { to: '/app/workspace', label: 'مساحة العمل', icon: Stethoscope, end: false },
    ],
  },
  {
    title: 'التواصل',
    items: [
      { to: '/app/calls', label: 'المكالمات', icon: PhoneCall, end: false },
      { to: '/app/numbers', label: 'أرقام الهاتف', icon: PhoneCall, end: false },
      { to: '/app/whatsapp', label: 'قنوات WhatsApp', icon: MessageCircle, end: false },
      { to: '/app/whatsapp/inbox', label: 'المحادثات', icon: InboxIcon, end: false },
      { to: '/app/widget', label: 'ودجت الموقع', icon: MonitorSmartphone, end: false },
    ],
  },
  {
    title: 'المنظومة',
    items: [
      { to: '/app/integrations', label: 'التكاملات', icon: Blocks, end: false },
      { to: '/app/knowledge', label: 'معرفة الشركة', icon: BookOpen, end: false },
      { to: '/app/ops', label: 'الأتمتة والعمليات', icon: Wand2, end: false },
      { to: '/app/workflows', label: 'مسارات العمل', icon: Workflow, end: false },
      { to: '/app/reports', label: 'تقارير الأعمال', icon: BarChart3, end: false },
    ],
  },
];

/* روابط الحساب — انتقلت إلى قائمة الملف الشخصي المنبثقة أسفل القائمة (§5) */
const PROFILE_MENU = [
  { to: '/app/settings', label: 'الملف الشخصي وإدارة الحساب', icon: Settings },
  { to: '/app/usage', label: 'التحليلات والاستهلاك', icon: BarChart3 },
  { to: '/app/billing', label: 'الفوترة والاشتراك', icon: CreditCard },
];

const EXT_ICONS: Record<string, typeof Package> = {
  CalendarCheck, MessageSquareWarning, Ticket, ShoppingBag, UserPlus, PhoneForwarded, Star, Package,
};

/* إعدادات/تولتيب الشريط العلوي (RTL: الجهة اليسرى = نهاية الشريط) */
const TOPBAR_ACTIONS = [
  { to: '/developers', label: 'بوابة المطورين (Developer Portal)', icon: Code2, end: false },
  { to: '/app/settings', label: 'الإعدادات', icon: Settings, end: false },
];

const PAGE_TITLES: Record<string, string> = {
  '/app': 'لوحة التحكم',
  '/app/agents': 'الوكلاء الصوتيون',
  '/app/templates': 'القوالب الجاهزة — رؤية 2030',
  '/app/clinic': 'مساحة العمل — حسب قالبك',
  '/app/logistics': 'مساحة العمل — حسب قالبك',
  '/app/workspace': 'مساحة العمل — حسب قالبك',
  '/app/agents/new': 'إنشاء وكيل جديد',
  '/app/agents/edit': 'تعديل الوكيل',
  '/app/agents/test': 'اختبار الوكيل',
  '/app/calls': 'سجل المكالمات',
  '/app/numbers': 'أرقام الهاتف',
  '/app/whatsapp': 'قنوات WhatsApp',
  '/app/whatsapp/inbox': 'المحادثات — WhatsApp Inbox',
  '/app/widget': 'Website Call Widget',
  '/app/developers': 'بوابة المطورين',
  '/app/extensions': 'مركز الإضافات',
  '/app/integrations': 'مركز التكاملات',
  '/app/knowledge': 'معرفة الشركة',
  '/app/usage': 'الاستهلاك والتكلفة',
  '/app/billing': 'الفوترة والدفع',
  '/app/ops': 'المساعد اللوجستي',
  '/app/workflows': 'مسارات العمل',
  '/app/reports': 'تقارير الأعمال',
  '/app/settings': 'الإعدادات',
};

export default function AppShell() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [userMenu, setUserMenu] = useState(false);
  const [orgMenu, setOrgMenu] = useState(false);
  const location = useLocation();
  const { user, signOut } = useAuth();
  const { me, organizations, activeOrg, loading, error: orgError, refresh: refreshOrg, createOrganization, setActiveOrg } = useOrg();
  const { push } = useToast();
  const engineStatus = useEngineStatus(activeOrg?.id);
  const { theme, toggle } = useTheme();
  const extensionsQuery = useQuery<{ enabled: { code: string; name: string; icon: string; agent_id: string | null; href: string }[]; total_enabled: number; my_role: string }>({
    queryKey: ['extensions-summary', activeOrg?.id],
    queryFn: () => api('/api/extensions?summary=1', { orgId: activeOrg?.id }),
    enabled: Boolean(activeOrg),
    refetchInterval: 15000,
  });

  useEffect(() => {
    setMobileOpen(false);
    setUserMenu(false);
    setOrgMenu(false);
  }, [location.pathname]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-ink-950">
        <div className="flex flex-col items-center gap-3">
          <Spinner className="h-7 w-7" />
          <p className="text-sm text-text-secondary">جارٍ تحميل مساحة عملك…</p>
        </div>
      </div>
    );
  }

  if (!organizations.length) {
    if (orgError) return <WorkspaceLoadError error={orgError} onRetry={refreshOrg} />;
    return <Onboarding onCreate={(name, type) => createOrganization(name, type).then(() => push('تم إنشاء مساحة العمل بنجاح', 'success'))} email={user?.email} />;
  }

  const title = PAGE_TITLES[location.pathname] || 'زيون';

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-3 px-5 py-5">
        <div className="relative flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-glow-500 shadow-[0_8px_20px_-6px_rgba(16,185,129,0.5)]">
          <svg viewBox="0 0 24 24" className="h-5 w-5 text-ink-950" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
            <path d="M4 12v-3" /><path d="M8 12V6" /><path d="M12 12V3" /><path d="M16 12V6" /><path d="M20 12v-3" />
            <path d="M4 15h16" opacity="0.55" />
          </svg>
        </div>
        <div>
          <p className="text-[15px] font-bold leading-5 text-text-main">زيون</p>
          <p className="text-[10px] tracking-wide text-text-secondary">ZION VOICE PLATFORM</p>
        </div>
      </div>

      <nav className="flex-1 space-y-1 overflow-y-auto px-3 pb-2">
        {NAV_SECTIONS.map((section) => (
          <div key={section.title} className="mb-1">
            <div className="mb-1.5 flex items-center gap-2 px-2" title={section.title}>
              <span className="text-[9.5px] font-bold uppercase tracking-wider text-text-secondary">{section.title}</span>
              <span className="h-px flex-1 bg-white/[0.06]" />
            </div>
            {section.items.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                title={item.label}
                className={({ isActive }) =>
                  cn(
                    'group flex items-center gap-3 rounded-xl px-3 py-2.5 text-[13.5px] font-medium transition-all',
                    isActive
                      ? 'bg-accent-soft text-primary font-semibold shadow-[inset_-3px_0_0_0_var(--primary)]'
                      : 'text-text-secondary hover:bg-secondary hover:text-text-main'
                  )
                }
              >
                <item.icon className="h-[18px] w-[18px] shrink-0" />
                <span className="truncate">{item.label}</span>
              </NavLink>
            ))}
          </div>
        ))}

        {/* وحدات العمليات (المواعيد/الطلبات/الشكاوى...) داخل مساحات العمل المناسبة حسب القالب — §3/§8 */}

      </nav>

      <div className="mx-3 mb-3 rounded-xl border border-line/60 bg-surface-2/70 p-3">
        <EngineModePill mode={engineStatus.data?.engine.mode} compact />
        <p className="mt-2 text-[10.5px] leading-4 text-text-secondary">
          {engineStatus.data?.engine.mode === 'production'
            ? 'المحرك يعمل بمزودي Groq الفعليين'
            : 'المحرك يعمل بمحاكاة ذكية لكل المسار (STT/LLM/TTS) — أضف GROQ_API_KEY للتشغيل الفعلي'}
        </p>
      </div>

      <div className="border-t border-line/60 px-3 py-3">
        <button onClick={() => setUserMenu((v) => !v)} className="flex w-full items-center gap-3 rounded-xl p-2 text-start transition hover:bg-secondary/60">
          <Avatar name={me?.user.full_name || user?.email} size={34} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-medium text-text-main">{me?.user.full_name || 'مستخدم'}</p>
            <p className="truncate text-[11px] text-text-secondary">{user?.email}</p>
          </div>
          <ChevronDown className="h-4 w-4 text-text-secondary" />
        </button>
        {userMenu && (
          <div className="mt-1 space-y-0.5 rounded-xl border border-line/60 bg-surface/80 p-1.5">
            {PROFILE_MENU.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={() => setUserMenu(false)}
                className={({ isActive }) =>
                  cn(
                    'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[12.5px] transition',
                    isActive ? 'bg-accent-soft text-primary font-semibold' : 'text-text-secondary hover:bg-secondary hover:text-text-main'
                  )
                }
              >
                <item.icon className="h-4 w-4" />
                {item.label}
              </NavLink>
            ))}
            <button
              onClick={async () => { await signOut(); }}
              className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-[12.5px] text-red-300 transition hover:bg-red-500/10"
            >
              <LogOut className="h-4 w-4" /> تسجيل الخروج
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-ink-950 text-text-main">
      {/* Sidebar — desktop */}
      <aside className="fixed inset-y-0 start-0 z-40 hidden w-[264px] border-e border-line/60 bg-surface-2/80 backdrop-blur-xl lg:block">
        {sidebar}
      </aside>

      {/* Sidebar — mobile */}
      <AnimatePresence>
        {mobileOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-40 bg-ink-950/70 backdrop-blur-sm lg:hidden"
              onClick={() => setMobileOpen(false)}
            />
            <motion.aside
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', damping: 28, stiffness: 300 }}
              className="fixed inset-y-0 start-0 z-50 w-[280px] border-e border-line/70 bg-surface-2 lg:hidden"
            >
              <button onClick={() => setMobileOpen(false)} className="absolute end-3 top-4 rounded-lg p-1.5 text-text-muted hover:bg-white/5">
                <X className="h-5 w-5" />
              </button>
              {sidebar}
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      {/* Main */}
      <div className="lg:ps-[264px]">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-line/60 bg-ink-950/85 px-4 backdrop-blur-xl sm:px-6">
          <button onClick={() => setMobileOpen(true)} className="rounded-lg p-2 text-text-muted transition hover:bg-white/5 hover:text-text-main lg:hidden">
            <Menu className="h-5 w-5" />
          </button>
          <h2 className="text-[15px] font-semibold text-text-main">{title}</h2>
          <div className="flex-1" />
          {organizations.length > 1 ? (
            <div className="relative">
              <button onClick={() => setOrgMenu((v) => !v)} className="flex items-center gap-2 rounded-xl border border-line bg-surface px-3 py-1.5 text-[13px] text-text-main border border-line transition hover:border-line-strong">
                <span className="max-w-[160px] truncate">{activeOrg?.name}</span>
                <ChevronDown className="h-4 w-4 text-text-secondary" />
              </button>
              {orgMenu && (
                <div className="absolute end-0 top-full mt-2 w-56 overflow-hidden rounded-xl border border-line bg-ink-850 py-1 shadow-2xl">
                  {organizations.map((org) => (
                    <button
                      key={org.id}
                      onClick={() => { setOrgMenu(false); setActiveOrg(org.id); }}
                      className={cn('flex w-full items-center gap-2 px-3 py-2 text-start text-[13px] transition hover:bg-white/5', org.id === activeOrg?.id ? 'text-brand-300' : 'text-text-main')}
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-70" />
                      <span className="truncate">{org.name}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            activeOrg && (
              <div className="hidden items-center gap-2 rounded-xl border border-line bg-ink-850 px-3 py-1.5 sm:flex">
                <span className="h-1.5 w-1.5 rounded-full bg-brand-400" />
                <span className="max-w-[200px] truncate text-[13px] text-text-main">{activeOrg.name}</span>
              </div>
            )
          )}
          <div className="hidden md:block">
            <EngineModePill mode={engineStatus.data?.engine.mode} compact />
          </div>

          {/* مفتاح الثيم — واضح في الواجهة الرئيسية */}
          <button onClick={toggle} title={theme === 'dark' ? 'الوضع الفاتح' : 'الوضع الداكن'} aria-label="تبديل الثيم"
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-line bg-surface text-text-secondary transition-all duration-200 hover:border-line-strong hover:text-primary">
            {theme === 'dark' ? <Sun className="h-[18px] w-[18px]" /> : <Moon className="h-[18px] w-[18px]" />}
          </button>

          {/* Developers + Settings — الجهة اليسرى في RTL (نهاية الشريط) مع Tooltip */}
          <nav className="ms-1 flex items-center gap-1">
            {TOPBAR_ACTIONS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                title={item.label}
                aria-label={item.label}
                className={({ isActive }) =>
                  cn(
                    'relative flex h-9 w-9 items-center justify-center rounded-xl border transition-all',
                    isActive
                      ? 'border-brand-500/35 bg-brand-500/[0.12] text-brand-300'
                      : 'border-line bg-ink-850 text-text-muted hover:border-line-strong hover:text-text-main'
                  )
                }
              >
                <item.icon className="h-[18px] w-[18px]" />
                <span className="pointer-events-none absolute top-full mt-1.5 whitespace-nowrap rounded-lg border border-line bg-ink-800 px-2 py-1 text-[10.5px] text-text-main opacity-0 transition-opacity group-hover:opacity-100" />
              </NavLink>
            ))}
          </nav>
        </header>
        <main className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6 lg:px-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

/* --------------------------- خطأ تحميل مساحة العمل --------------------------- */
function WorkspaceLoadError({ error, onRetry }: { error: string; onRetry: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    setBusy(true);
    try { await onRetry(); } finally { setBusy(false); }
  };
  return (
    <div className="grid-lines flex min-h-screen items-center justify-center bg-ink-950 px-4 py-10">
      <Card className="w-full max-w-md p-7 text-center">
        <h1 className="text-lg font-bold text-text-main">تعذّر تحميل مساحة عملك</h1>
        <p className="mt-2 text-[13px] leading-6 text-text-muted">
          حدث خطأ مؤقت في الاتصال بالخادم. مساحتك محفوظة، وسنعيد المحاولة تلقائياً.
        </p>
        <p className="mt-2 text-[11.5px] text-red-400">{error}</p>
        <Button className="mt-5 w-full" size="lg" loading={busy} onClick={retry}>إعادة المحاولة الآن</Button>
      </Card>
    </div>
  );
}

/* ------------------------------- Onboarding ------------------------------- */
function Onboarding({ onCreate, email }: { onCreate: (name: string, type?: string) => Promise<unknown>; email?: string | null }) {
  const [name, setName] = useState('');
  const [type, setType] = useState('clinic');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (name.trim().length < 2) { setError('اكتب اسم شركتك أولاً'); return; }
    setBusy(true);
    setError(null);
    try {
      await onCreate(name.trim(), type);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر إنشاء مساحة العمل');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid-lines flex min-h-screen items-center justify-center bg-ink-950 px-4 py-10">
      <Card className="w-full max-w-md p-7">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-glow-500">
            <Plus className="h-5 w-5 text-ink-950" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-text-main">أنشئ مساحة عملك</h1>
            <p className="text-xs text-text-secondary">{email}</p>
          </div>
        </div>
        <p className="mb-5 text-[13px] leading-6 text-text-muted">
          كل شركة تحصل على مساحة عمل معزولة تماماً: وكلاؤها، مكالماتها، معرفتها، واستهلاكها.
        </p>
        <div className="space-y-4">
          <Field label="اسم الشركة" required error={error || undefined}>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="مثال: عيادة النخبة الطبية" />
          </Field>
          <Field label="طبيعة النشاط">
            <Select value={type} onChange={(e) => setType(e.target.value)}>
              <option value="clinic">عيادة / مركز طبي</option>
              <option value="restaurant">مطعم / كافيه</option>
              <option value="retail">متجر / تجزئة</option>
              <option value="services">شركة خدمات</option>
              <option value="realestate">عقارات</option>
              <option value="other">أخرى</option>
            </Select>
          </Field>
          <Button className="w-full" size="lg" loading={busy} onClick={submit}>إنشاء مساحة العمل</Button>
        </div>
      </Card>
    </div>
  );
}
