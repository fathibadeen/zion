import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity, BarChart3, Bell, Building2, CreditCard, Cpu, FileText, Headphones,
  LayoutDashboard, LogOut, Menu, PhoneCall, Radio, Server, Settings, ShieldAlert, ShieldCheck,
  Users, Wallet, X, PhoneForwarded, Bot,
  Landmark,
  Wand2,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useAdmin, ROLE_LABELS } from './hooks';
import { ABadge, AButton, ASpinner } from './ui';
import { AdminStaffContext, useAdminStaff } from './hooks';
import { cn } from '../lib/utils';

type Staff = { id: string; full_name: string; email: string; role: string; mfa_enabled: boolean; last_login_at: string | null };


const NAV_GROUPS: { title: string; items: { to: string; label: string; icon: typeof LayoutDashboard; end?: boolean }[] }[] = [
  { title: 'الرئيسية', items: [{ to: '/admin', label: 'نظرة عامة', icon: LayoutDashboard, end: true }] },
  { title: 'العملاء', items: [
    { to: '/admin/organizations', label: 'الشركات والعملاء', icon: Building2 },
    { to: '/admin/users', label: 'المستخدمون والمديرون', icon: Users },
    { to: '/admin/agents', label: 'الوكلاء الصوتيون', icon: Bot },
  ] },
  { title: 'المكالمات', items: [
    { to: '/admin/live', label: 'المكالمات المباشرة', icon: Radio },
    { to: '/admin/calls', label: 'سجل المكالمات', icon: PhoneCall },
  ] },
  { title: 'المالية', items: [
    { to: '/admin/plans', label: 'الاشتراكات والباقات', icon: CreditCard },
    { to: '/admin/billing', label: 'بوابة الدفع والضريبة', icon: Landmark },
    { to: '/admin/invoices', label: 'الفواتير والمدفوعات', icon: Wallet },
    { to: '/admin/costs', label: 'الاستهلاك والتكاليف', icon: BarChart3 },
  ] },
  { title: 'البنية التحتية', items: [
    { to: '/admin/providers', label: 'مزودو AI', icon: Cpu },
    { to: '/admin/sip', label: 'الاتصالات SIP & PBX', icon: PhoneForwarded },
    { to: '/admin/integrations', label: 'التكاملات و API', icon: Server },
  ] },
  { title: 'العمليات', items: [
    { to: '/admin/monitoring', label: 'مركز المراقبة', icon: Activity },
    { to: '/admin/ops', label: 'عمليات AI والتنفيذ', icon: Wand2 },
    { to: '/admin/tickets', label: 'الدعم الفني', icon: Headphones },
    { to: '/admin/notifications', label: 'الإشعارات', icon: Bell },
    { to: '/admin/reports', label: 'التقارير', icon: FileText },
  ] },
  { title: 'النظام', items: [
    { to: '/admin/settings', label: 'إعدادات المنصة', icon: Settings },
    { to: '/admin/audit', label: 'سجل العمليات', icon: ShieldAlert },
  ] },
];

const TITLES: Record<string, string> = {
  '/admin': 'نظرة عامة',
  '/admin/organizations': 'الشركات والعملاء',
  '/admin/users': 'المستخدمون',
  '/admin/staff': 'مديرو المنصة',
  '/admin/agents': 'الوكلاء الصوتيون',
  '/admin/live': 'المكالمات المباشرة',
  '/admin/calls': 'سجل المكالمات',
  '/admin/plans': 'الاشتراكات والباقات',
  '/admin/invoices': 'الفواتير والمدفوعات',
  '/admin/costs': 'الاستهلاك والتكاليف',
  '/admin/providers': 'مزودو الخدمات AI',
  '/admin/sip': 'إدارة الاتصالات SIP & PBX',
  '/admin/integrations': 'التكاملات وواجهات API',
  '/admin/monitoring': 'مركز المراقبة',
  '/admin/tickets': 'الدعم الفني',
  '/admin/notifications': 'الإشعارات',
  '/admin/reports': 'التقارير',
  '/admin/settings': 'إعدادات المنصة',
  '/admin/audit': 'سجل العمليات Audit Logs',
};

export default function AdminShell() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  const { user, signOut } = useAuth();
  const me = useAdmin<{ staff: Staff; auth_user: { id: string; email: string } }>('/api/admin/staff', { me: 1 });

  useEffect(() => { setMobileOpen(false); }, [location.pathname]);

  if (me.isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F2F6FA]">
        <div className="flex flex-col items-center gap-3"><ASpinner className="h-7 w-7" /><p className="text-[13px] text-slate-500">جارٍ التحقق من صلاحيات موظف المنصة…</p></div>
      </div>
    );
  }

  if (me.isError || !me.data?.staff) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F2F6FA] px-4">
        <div className="max-w-md rounded-2xl border border-amber-200 bg-white p-7 text-center shadow-sm">
          <ShieldAlert className="mx-auto h-9 w-9 text-amber-500" />
          <h1 className="mt-4 text-lg font-bold text-slate-900">لا تملك صلاحية الوصول</h1>
          <p className="mt-2 text-[13px] leading-7 text-slate-500">
            لوحة SAWTI مخصصة لموظفي إدارة المنصة فقط. حسابك مسجّل كمستخدم شركة.
            {(me.error as Error)?.message ? <span className="mt-2 block text-[11.5px] text-amber-600">{(me.error as Error).message}</span> : null}
          </p>
          <div className="mt-5 flex justify-center gap-2">
            <a href="/app"><AButton variant="secondary">لوحة شركتي</AButton></a>
            <a href="/admin/login"><AButton variant="outline">دخول موظف آخر</AButton></a>
          </div>
        </div>
      </div>
    );
  }

  const staff = me.data.staff;
  const title = TITLES[location.pathname] || 'SAWTI';

  const sidebar = (
    <div className="flex h-full flex-col">
      <div className="px-5 py-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-teal-400 shadow-lg shadow-emerald-900/30">
            <svg viewBox="0 0 24 24" className="h-5 w-5 text-slate-900" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
              <path d="M4 12v-3" /><path d="M8 12V6" /><path d="M12 12V3" /><path d="M16 12V6" /><path d="M20 12v-3" /><path d="M4 15h16" opacity="0.55" />
            </svg>
          </div>
          <div>
            <p className="text-[15px] font-bold leading-4 text-white">SAWTI</p>
            <p className="mt-0.5 text-[9px] tracking-[0.18em] text-slate-500">SUPER ADMIN CENTER</p>
          </div>
        </div>
      </div>

      <nav className="flex-1 space-y-4 overflow-y-auto px-3 pb-4">
        {NAV_GROUPS.map((group) => (
          <div key={group.title}>
            <p className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-600">{group.title}</p>
            <div className="space-y-0.5">
              {group.items.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.end}
                  className={({ isActive }) => cn(
                    'flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-medium transition-all',
                    isActive ? 'bg-gradient-to-l from-emerald-500/25 to-transparent text-emerald-300 shadow-[inset_-2px_0_0_0_#10B981]'
                      : 'text-slate-400 hover:bg-white/[0.05] hover:text-slate-200'
                  )}>
                  <item.icon className="h-[17px] w-[17px]" />
                  {item.label}
                </NavLink>
              ))}
            </div>
          </div>
        ))}
      </nav>

      <div className="border-t border-white/[0.06] p-3">
        <div className="rounded-xl bg-white/[0.04] p-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-violet-500 to-fuchsia-500 text-[11px] font-bold text-white">
              {(staff.full_name || 'S').slice(0, 1)}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[12.5px] font-semibold text-white">{staff.full_name}</p>
              <p className="truncate text-[10px] text-slate-500">{ROLE_LABELS[staff.role] || staff.role}</p>
            </div>
          </div>
          <div className="mt-2.5 flex items-center gap-1.5">
            <span className={cn('h-1.5 w-1.5 rounded-full', staff.mfa_enabled ? 'bg-emerald-400' : 'bg-amber-400')} />
            <span className="text-[10px] text-slate-400">{staff.mfa_enabled ? 'MFA مفعّل' : 'MFA غير مفعّل — مطلوب للمديرين'}</span>
          </div>
          <button onClick={() => signOut()} className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/10 py-1.5 text-[11px] text-slate-400 transition hover:border-red-400/40 hover:text-red-300">
            <LogOut className="h-3.5 w-3.5" /> تسجيل خروج الموظف
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <AdminStaffContext.Provider value={{ staff }}>
      <div className="min-h-screen bg-[#F2F6FA] text-slate-900">
        <aside className="fixed inset-y-0 start-0 z-40 hidden w-[268px] overflow-hidden border-e border-slate-900/40 bg-[#0A1120] lg:block">
          {sidebar}
        </aside>

        <AnimatePresence>
          {mobileOpen && (
            <>
              <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                className="fixed inset-0 z-40 bg-slate-900/60 backdrop-blur-sm lg:hidden" onClick={() => setMobileOpen(false)} />
              <motion.aside initial={{ x: '100%' }} animate={{ x: 0 }} exit={{ x: '100%' }} transition={{ type: 'spring', damping: 28, stiffness: 300 }}
                className="fixed inset-y-0 start-0 z-50 w-[280px] bg-[#0A1120] lg:hidden">
                <button onClick={() => setMobileOpen(false)} className="absolute end-3 top-4 z-10 rounded-lg p-1.5 text-slate-400 hover:bg-white/5"><X className="h-5 w-5" /></button>
                {sidebar}
              </motion.aside>
            </>
          )}
        </AnimatePresence>

        <div className="lg:ps-[268px]">
          <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-slate-200/70 bg-white/85 px-4 backdrop-blur-lg sm:px-6">
            <button onClick={() => setMobileOpen(true)} className="rounded-lg p-2 text-slate-500 transition hover:bg-slate-100 lg:hidden"><Menu className="h-5 w-5" /></button>
            <div>
              <h2 className="text-[15px] font-bold text-slate-900">{title}</h2>
              <p className="text-[10.5px] text-slate-400">SAWTI Voice Platform — مركز إدارة المنصة V1.0</p>
            </div>
            <div className="flex-1" />
            <ABadge tone="emerald"><span className="pulse-dot h-1.5 w-1.5 rounded-full bg-emerald-500" />لوحة الإدارة</ABadge>
            <ABadge tone="slate">{user?.email}</ABadge>
          </header>
          <main className="mx-auto max-w-[1500px] px-4 py-6 sm:px-6 lg:px-8">
            <Outlet />
          </main>
        </div>
      </div>
    </AdminStaffContext.Provider>
  );
}

export function AdminLogin() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const boot = useAdminBootstrap();

  // إعداد أول مدير
  const [setupForm, setSetupForm] = useState({ setup_token: '', email: '', full_name: '', password: '' });
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [setupDone, setSetupDone] = useState<string | null>(null);

  // MFA
  const [mfa, setMfa] = useState<{ secret: string; factorId: string; qr: string } | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaBusy, setMfaBusy] = useState(false);
  const [mfaError, setMfaError] = useState<string | null>(null);
  const [mfaOptional, setMfaOptional] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.includes('@')) { setError('أدخل بريد موظف المنصة'); return; }
    if (password.length < 6) { setError('كلمة المرور 6 أحرف على الأقل'); return; }
    setBusy(true);
    try {
      const { default: supabase } = await import('../lib/supabase');
      const { error: authError } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (authError) throw new Error('البريد أو كلمة المرور غير صحيحة');
      // التحقق الفوري من صلاحية الموظف + كشف متطلب MFA من الخلفية
      const { data: session } = await supabase.auth.getSession();
      const token = session.session?.access_token;
      const res = await fetch('/api/admin/staff?me=1', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (payload.code === 'MFA_REQUIRED') {
          setError(null);
          startMfaEnrollment();
          return;
        }
        throw new Error(payload.error || 'هذا الحساب ليس من موظفي إدارة المنصة');
      }
      if (payload.staff?.mfa_setup_pending) {
        // MFA مطلوب وفق إعدادات المنصة ولم يُفعّل بعد — شاشة التفعيل الإلزامية
        setError(null);
        setMfaOptional(true);
        startMfaEnrollment();
        return;
      }
      window.location.href = '/admin';
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل الدخول');
    } finally {
      setBusy(false);
    }
  };

  const startMfaEnrollment = async () => {
    setMfaError(null);
    try {
      const { default: supabase } = await import('../lib/supabase');
      const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'SAWTI Super Admin' });
      if (error) throw new Error(error.message);
      setMfa({ secret: data.totp.secret, factorId: data.id, qr: data.totp.qr_code });
    } catch (err) {
      setMfaError(err instanceof Error ? err.message : 'تعذر بدء تفعيل MFA');
    }
  };

  const verifyMfa = async () => {
    if (!mfa) return;
    setMfaBusy(true); setMfaError(null);
    try {
      const { default: supabase } = await import('../lib/supabase');
      const { data: challenge, error: chError } = await supabase.auth.mfa.challenge({ factorId: mfa.factorId });
      if (chError) throw new Error(chError.message);
      const { error: vError } = await supabase.auth.mfa.verify({
        factorId: mfa.factorId, challengeId: challenge.id, code: mfaCode.trim(),
      });
      if (vError) throw new Error('الرمز غير صحيح — تأكد من تطبيق المصادقة');
      // تسجيل التفعيل في سجل الموظفين
      const { data: session } = await supabase.auth.getSession();
      const token = session.session?.access_token;
      await fetch('/api/admin/staff?me=1', { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      window.location.href = '/admin';
    } catch (err) {
      setMfaError(err instanceof Error ? err.message : 'تعذر التحقق');
    } finally {
      setMfaBusy(false);
    }
  };

  const runSetup = async () => {
    setSetupBusy(true); setSetupError(null);
    try {
      const res = await fetch('/api/admin/bootstrap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(setupForm),
      });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || 'تعذر الإعداد');
      setSetupDone(payload.super_admin?.email || 'تم');
    } catch (err) {
      setSetupError(err instanceof Error ? err.message : 'تعذر الإعداد');
    } finally {
      setSetupBusy(false);
    }
  };

  return (
    <div className="grid-lines flex min-h-screen items-center justify-center bg-[#0A1120] px-4 py-8">
      <div className="glow-orb absolute inset-x-0 top-0 h-72 blur-3xl" />
      <div className="relative w-full max-w-lg rounded-2xl border border-white/10 bg-[#0E1626] p-7 shadow-2xl">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-500 to-teal-400">
            <svg viewBox="0 0 24 24" className="h-5 w-5 text-slate-900" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
              <path d="M4 12v-3" /><path d="M8 12V6" /><path d="M12 12V3" /><path d="M16 12V6" /><path d="M20 12v-3" /><path d="M4 15h16" opacity="0.55" />
            </svg>
          </div>
          <div>
            <p className="text-[16px] font-bold leading-4 text-white">SAWTI</p>
            <p className="text-[9px] tracking-[0.18em] text-slate-500">SUPER ADMIN CONTROL CENTER</p>
          </div>
        </div>
        <h1 className="mt-6 text-lg font-bold text-white">دخول موظفي المنصة</h1>
        <p className="mt-1 text-[13px] text-slate-500">واجهة منفصلة تماماً عن لوحة الشركات — الدخول بحساب موظف إدارة فقط</p>

        {mfa ? (
          <div className="mt-6 space-y-4">
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/[0.07] p-4">
              <p className="text-[13px] font-semibold text-emerald-200">تفعيل المصادقة متعددة العوامل (إلزامي للمديرين)</p>
              <p className="mt-1 text-[11.5px] leading-6 text-emerald-100/70">
                أضف المفتاح التالي في تطبيق المصادقة (Google Authenticator أو غيره)، ثم أدخل الرمز المكوّن من 6 أرقام.
              </p>
              <p className="mt-3 break-all rounded-lg bg-ink-950/70 p-3 text-center font-mono text-[13px] tracking-wider text-emerald-300" dir="ltr">{mfa.secret}</p>
              <p className="mt-1.5 break-all text-center text-[10px] text-slate-500" dir="ltr">{mfa.qr}</p>
            </div>
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-slate-300">رمز التحقق</label>
              <input dir="ltr" value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} placeholder="000000" maxLength={6}
                className="h-11 w-full rounded-xl border border-white/10 bg-[#080D18] px-3.5 text-center font-mono text-lg tracking-[0.4em] text-white focus:border-emerald-500/50 focus:outline-none focus:ring-2 focus:ring-emerald-500/20" />
            </div>
            {mfaError && <p className="rounded-xl border border-red-500/20 bg-red-500/5 p-3 text-[12px] text-red-300">{mfaError}</p>}
            <AButton size="lg" className="w-full" loading={mfaBusy} onClick={verifyMfa} icon={<ShieldAlert className="h-4 w-4" />}>تفعيل MFA والدخول</AButton>
            {mfaOptional && (
              <button onClick={() => { window.location.href = '/admin'; }} className="w-full text-center text-[11.5px] text-slate-500 underline transition hover:text-slate-300">
                متابعة الآن وتفعيل MFA لاحقاً من ملف الموظف — الرفض الصارم يبدأ فور تفعيل أول عامل تحقق
              </button>
            )}
          </div>
        ) : setupDone ? (
          <div className="mt-6 space-y-4">
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/[0.07] p-4">
              <p className="text-[14px] font-semibold text-emerald-200">تم إنشاء حساب Super Admin</p>
              <p className="mt-1 font-mono text-[12.5px] text-emerald-100" dir="ltr">{setupDone}</p>
              <ol className="mt-3 space-y-1.5 text-[11.5px] leading-6 text-emerald-100/70">
                <li>1. سجّل الدخول من النموذج بالبريد وكلمة المرور التي اخترتها</li>
                <li>2. عند أول دخول سيُطلب تفعيل MFA — إلزامي ويُطبّق في الخلفية</li>
                <li>3. لا توجد بيانات دخول افتراضية — احفظ كلمة مرورك في مدير كلمات مرور</li>
              </ol>
            </div>
            <AButton size="lg" className="w-full" onClick={() => { setSetupForm((f) => ({ ...f, email: setupDone, password: '' })); }}>
              الانتقال لتسجيل الدخول
            </AButton>
          </div>
        ) : boot.status === 'not_setup' ? (
          <div className="mt-6 space-y-4">
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-4">
              <p className="text-[13.5px] font-semibold text-amber-200">لم يُنشأ مدير المنصة بعد — إعداد أول مرة</p>
              <p className="mt-1.5 text-[11.5px] leading-6 text-amber-100/75">{boot.instructions}</p>
              {boot.setupToken && (
                <div className="mt-3">
                  <p className="mb-1 text-[10.5px] text-amber-200/70">توكن الإعداد (يُعرض مرة واحدة):</p>
                  <p className="break-all rounded-lg bg-ink-950/60 p-2.5 font-mono text-[11px] text-amber-300" dir="ltr">{boot.setupToken}</p>
                  <button onClick={() => { if (boot.setupToken) navigator.clipboard?.writeText(boot.setupToken); }} className="mt-1.5 text-[11px] text-amber-300 underline">نسخ التوكن</button>
                </div>
              )}
            </div>
            <div className="grid gap-3.5">
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-slate-300">توكن الإعداد *</label>
                <input dir="ltr" value={setupForm.setup_token} onChange={(e) => setSetupForm((f) => ({ ...f, setup_token: e.target.value }))} placeholder="sawti_setup_…"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#080D18] px-3.5 font-mono text-[12px] text-white placeholder:text-slate-600 focus:border-emerald-500/50 focus:outline-none" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1.5 block text-[12.5px] font-medium text-slate-300">اسم المدير *</label>
                  <input value={setupForm.full_name} onChange={(e) => setSetupForm((f) => ({ ...f, full_name: e.target.value }))} placeholder="سلطان القحطاني"
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#080D18] px-3.5 text-[13px] text-white placeholder:text-slate-600 focus:border-emerald-500/50 focus:outline-none" />
                </div>
                <div>
                  <label className="mb-1.5 block text-[12.5px] font-medium text-slate-300">البريد *</label>
                  <input dir="ltr" type="email" value={setupForm.email} onChange={(e) => setSetupForm((f) => ({ ...f, email: e.target.value }))} placeholder="owner@sawti.sa"
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#080D18] px-3.5 text-[13px] text-white placeholder:text-slate-600 focus:border-emerald-500/50 focus:outline-none" />
                </div>
              </div>
              <div>
                <label className="mb-1.5 block text-[12.5px] font-medium text-slate-300">كلمة المرور * (10+ أحرف)</label>
                <input dir="ltr" type="password" value={setupForm.password} onChange={(e) => setSetupForm((f) => ({ ...f, password: e.target.value }))} placeholder="••••••••••"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#080D18] px-3.5 text-[13px] text-white placeholder:text-slate-600 focus:border-emerald-500/50 focus:outline-none" />
              </div>
              {setupError && <p className="rounded-xl border border-red-500/20 bg-red-500/5 p-3 text-[12px] text-red-300">{setupError}</p>}
              <AButton size="lg" loading={setupBusy} onClick={runSetup} icon={<ShieldCheck className="h-4 w-4" />}>إنشاء حساب Super Admin الأول</AButton>
            </div>
            <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3.5 text-[11px] leading-6 text-slate-500">
              <p className="mb-1 font-medium text-slate-400">للخادم (مرة واحدة) — المسار الإنتاجي الموصى به</p>
              عيّن متغير البيئة <span className="font-mono text-slate-300">SAWTI_SETUP_TOKEN</span> في الخادم ثم استخدم التوكن ذاته هنا؛ حينها لا يخرج أي توكن من الخادم.
              التفاصيل في <span className="font-mono text-slate-300">docs/ADMIN-SETUP.md</span>.
            </div>
          </div>
        ) : (
          <form onSubmit={submit} className="mt-6 space-y-4">
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-slate-300">البريد الإلكتروني</label>
              <input type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="owner@sawti.sa"
                className="h-10 w-full rounded-xl border border-white/10 bg-[#080D18] px-3.5 text-[13px] text-white placeholder:text-slate-600 focus:border-emerald-500/50 focus:outline-none focus:ring-2 focus:ring-emerald-500/20" />
            </div>
            <div>
              <label className="mb-1.5 block text-[12.5px] font-medium text-slate-300">كلمة المرور</label>
              <input type="password" dir="ltr" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••"
                className="h-10 w-full rounded-xl border border-white/10 bg-[#080D18] px-3.5 text-[13px] text-white placeholder:text-slate-600 focus:border-emerald-500/50 focus:outline-none focus:ring-2 focus:ring-emerald-500/20" />
            </div>
            {error && <p className="rounded-xl border border-red-500/20 bg-red-500/5 p-3 text-[12px] text-red-300">{error}</p>}
            <AButton type="submit" size="lg" loading={busy} className="w-full">دخول مركز الإدارة</AButton>
            {boot.status === 'token_consumed' && (
              <p className="rounded-xl border border-amber-500/25 bg-amber-500/[0.05] p-3 text-[11.5px] leading-6 text-amber-200">{boot.instructions}</p>
            )}
          </form>
        )}

        <div className="mt-5 rounded-xl border border-white/[0.06] bg-white/[0.02] p-3.5 text-[11px] leading-6 text-slate-500">
          <p className="mb-1 font-medium text-slate-400">لا تعرف بيانات الدخول؟</p>
          {boot.status === 'already_initialized'
            ? 'تم إعداد مدير المنصة مسبقاً — استخدم بريد المدير وكلمة مروره. فقدت البيانات؟ يطبّق مسؤول الخادم خطوات الاستعادة الموثّقة في docs/ADMIN-SETUP.md (إعادة تعيين من الخادم مع تسجيل العملية في سجل التدقيق).'
            : 'لم يُنشأ المدير بعد — أكمل نموذج إعداد أول Super Admin أعلاه (مرة واحدة فقط).'}
        </div>
        <a href="/login" className="mt-4 block text-center text-[12px] text-slate-600 transition hover:text-slate-400">دخول لوحة الشركات ←</a>
      </div>
    </div>
  );
}

function useAdminBootstrap() {
  const [state, setState] = useState<{ status: string; instructions: string; setupToken: string | null }>({
    status: 'loading', instructions: '', setupToken: null,
  });
  useEffect(() => {
    fetch('/api/admin/bootstrap')
      .then((r) => r.json())
      .then((d) => setState({ status: d.status || 'error', instructions: d.instructions || '', setupToken: d.setup_token || null }))
      .catch(() => setState({ status: 'error', instructions: 'تعذر فحص حالة الإعداد — تحقق من الاتصال', setupToken: null }));
  }, []);
  return state;
}

export function AdminNoAccess({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-6 py-12 text-center">
      <ShieldAlert className="h-8 w-8 text-amber-500" />
      <p className="text-[14px] font-semibold text-amber-800">هذا القسم يتطلب صلاحية أعلى</p>
      <p className="max-w-md text-[12.5px] leading-6 text-amber-700">{children}</p>
    </div>
  );
}
