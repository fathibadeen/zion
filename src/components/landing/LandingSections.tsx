import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { motion, useReducedMotion } from 'framer-motion';
import {
  ArrowLeft, BarChart3 as BarChart3Icon, Bot, Braces, CalendarCheck, Check, ChevronDown, Code2, Database, Globe,
  MicOff as MicOffIcon, Package, PhoneOff as PhoneOffIcon, Volume2 as Volume2Icon,
  KeyRound, LineChart, Lock, MessageCircle, PhoneCall, Plug, Sparkles, Terminal, Workflow, Zap,
} from 'lucide-react';
import { Button } from '../ui';
import { useTheme } from '../../contexts/ThemeContext';
import { Languages } from 'lucide-react';
import LiveVoiceDemo from './LiveVoiceDemo';
import { Moon, Sun } from 'lucide-react';
import { cn } from '../../lib/utils';

/* ============================================================
   ZION — AI Business Operations Platform  ·  LIGHT MODE LANDING
   «شركتك تعمل بذكاء، وتواصل أذكى · عمليات أوصل» — هدوء، مساحات بيضاء، أخضر الهوية
   ============================================================ */


/* لغة صفحة الهبوط — مشتركة بين كل الأقسام (عربي افتراضي) */
/** مصدر واحد لحالة اللغة — قبل ذلك كان لكل مكوّن نسخته المستقلة فلا يتبع التبديل إلا الهيدر */
const LandingLangContext = createContext<{ lang: 'ar' | 'en'; setLang: (l: 'ar' | 'en') => void }>({ lang: 'ar', setLang: () => {} });

export function LandingLangProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<'ar' | 'en'>(() => (localStorage.getItem('sawti.landinglang') as 'ar' | 'en') || 'ar');
  useEffect(() => {
    localStorage.setItem('sawti.landinglang', lang);
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.lang = lang;
  }, [lang]);
  // إعادة RTL الافتراضي عند مغادرة الهبوط (بقية التطبيق عربي)
  useEffect(() => () => { document.documentElement.dir = 'rtl'; document.documentElement.lang = 'ar'; }, []);
  return <LandingLangContext.Provider value={{ lang, setLang }}>{children}</LandingLangContext.Provider>;
}

export function useLandingLang() {
  return useContext(LandingLangContext);
}

/** نص ثنائي اللغة: L({ ar, en }) → يُختار وفق اللغة الحالية */
function L({ ar, en }: { ar: string; en: string }) {
  const { lang } = useLandingLang();
  return lang === 'ar' ? ar : en;
}

/* ---------------------------------- Reveal ---------------------------------- */
function Reveal({ children, delay = 0, y = 20, className }: { children: ReactNode; delay?: number; y?: number; className?: string }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      initial={reduce ? undefined : { opacity: 0, y }}
      whileInView={reduce ? undefined : { opacity: 1, y: 0 }}
      viewport={{ once: true, margin: '-50px' }}
      transition={{ duration: 0.6, delay, ease: [0.21, 0.6, 0.35, 1] }}
      className={className}
    >
      {children}
    </motion.div>
  );
}

function Section({ id, tinted, children, className }: { id?: string; tinted?: boolean; children: ReactNode; className?: string }) {
  return (
    <section id={id} className={cn('relative mx-auto w-full max-w-6xl px-5 py-14 sm:px-8 sm:py-20 lg:py-24', tinted && 'rounded-[32px] bg-surface-3/70 ring-1 ring-line', className)}>
      {children}
    </section>
  );
}

function SectionHead({ title, desc }: { title: ReactNode; desc?: string | { ar: string; en: string } }) {
  return (
    <Reveal className="mx-auto mb-12 max-w-2xl text-center">
      <h2 className="text-balance text-[24px] font-bold leading-[1.3] text-text-main sm:text-[32px]">{title}</h2>
      {desc && <p className="mt-3 text-[14px] leading-8 text-text-secondary">{typeof desc === 'string' ? desc : L(desc)}</p>}
    </Reveal>
  );
}

/* ================================== HEADER ================================== */
export function LandingHeader() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const { theme, toggle } = useTheme();
  const { lang, setLang } = useLandingLang();
  const $lang = lang;
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 10);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  const links = [
    { href: '#experience', ar: 'المشاهد', en: 'Experience' },
    { href: '#platform', ar: 'المنصة', en: 'Platform' },
    { href: '#use-cases', ar: 'الحلول', en: 'Solutions' },
    { href: '#developers', ar: 'للمطورين', en: 'Developers' },
  ];
  return (
    <header className={cn('fixed inset-x-0 top-0 z-50 transition-all duration-300', scrolled ? 'border-b border-line/70 bg-surface/85 backdrop-blur-md' : 'bg-transparent')}>
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-3 px-5 sm:px-8">
        <Link to="/" className="flex items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-accent shadow-sm">
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round"><path d="M4 12v-3M8 12V7M12 12V4M16 12V7M20 12v-3M4 16h16" /></svg>
          </div>
          <div>
            <p className="text-[15px] font-bold leading-4 text-text-main">زيون<span className="text-primary">.</span></p>
            <p className="text-[8px] font-medium tracking-wider text-text-muted">{lang === 'ar' ? 'AI BUSINESS OPERATIONS' : 'INTELLIGENT CONVERSATIONS'}</p>
          </div>
        </Link>
        <nav className="mx-auto hidden items-center gap-1 lg:flex">
          {links.map((l) => (
            <a key={l.href} href={l.href} className="rounded-lg px-3.5 py-2 text-[13px] font-medium text-text-secondary transition hover:bg-secondary hover:text-text-main">
              {$lang === 'ar' ? l.ar : l.en}
            </a>
          ))}
        </nav>
        <div className="flex-1" />
        <button onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')} title="Language / اللغة" aria-label="تغيير اللغة"
          className="flex h-9 items-center gap-1.5 rounded-xl border border-line bg-surface-2 px-2.5 text-[11px] font-medium text-text-secondary transition hover:text-text-main">
          <Languages className="h-3.5 w-3.5" />{lang === 'ar' ? 'EN' : 'ع'}
        </button>
        <button onClick={toggle} title={theme === 'dark' ? 'الوضع الفاتح' : 'الوضع الداكن'} aria-label="تبديل الثيم"
          className="flex h-9 w-9 items-center justify-center rounded-xl border border-line bg-surface text-text-secondary transition-all duration-200 hover:border-line-strong hover:text-primary">
          {theme === 'dark' ? <Sun className="h-[17px] w-[17px]" /> : <Moon className="h-[17px] w-[17px]" />}
        </button>
        <div className="hidden items-center gap-2 sm:flex">
          <Link to="/login"><Button variant="outline" size="sm" className="border-line text-slate-700 hover:bg-secondary">{lang === 'ar' ? 'دخول' : 'Login'}</Button></Link>
          <Link to="/signup"><Button size="sm" className="bg-emerald-600 text-white hover:bg-accent-soft0 shadow-sm">{lang === 'ar' ? 'ابدأ الآن' : 'Get Started'}</Button></Link>
        </div>
        <button onClick={() => setOpen((v) => !v)} className="rounded-lg p-2 text-text-secondary lg:hidden" aria-label="Menu"><ChevronDown className={cn('h-5 w-5 transition', open && 'rotate-180')} /></button>
      </div>
      {open && (
        <div className="border-t border-line bg-white px-5 py-3 lg:hidden">
          {links.map((l) => <a key={l.href} href={l.href} onClick={() => setOpen(false)} className="block rounded-lg px-3 py-2.5 text-[13.5px] text-slate-700">{$lang === 'ar' ? l.ar : l.en}</a>)}
          <div className="mt-2 flex gap-2">
            <Link to="/login" className="flex-1"><Button variant="outline" size="sm" className="w-full">دخول</Button></Link>
            <Link to="/signup" className="flex-1"><Button size="sm" className="w-full bg-emerald-600 text-white hover:bg-accent-soft0">{lang === 'ar' ? 'ابدأ الآن' : 'Get Started'}</Button></Link>
          </div>
        </div>
      )}
    </header>
  );
}

/* ==================================== HERO ==================================== */
export function Hero() {
  const { lang } = useLandingLang();
  return (
    <div className="relative overflow-hidden bg-bg pt-24 pb-10 sm:pt-32 sm:pb-14">
      {/* soft top wash */}
      <div className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[560px]" style={{ background: 'radial-gradient(1200px 480px at 70% -10%, rgba(56,201,232,0.16), transparent 60%), radial-gradient(900px 420px at 15% 0%, rgba(124,143,232,0.14), transparent 65%)' }} />
      <div className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[560px] grid-navy opacity-45" />
      <div className="mx-auto grid max-w-6xl items-center gap-10 px-5 sm:px-8 lg:grid-cols-2 lg:gap-14">
        <div>
          <Reveal>
            <h1 className="text-balance text-[30px] font-bold leading-[1.25] text-text-main sm:text-[44px]">
              {lang === 'ar' ? <>شركتك تعمل بذكاء.<span className="block text-accent">وكل محادثة تتحول إلى إجراء.</span></>
                : <>Your business runs intelligently.<span className="block text-accent">And every conversation becomes an action.</span></>}
            </h1>
          </Reveal>
          <Reveal delay={0.08}>
            <p className="mt-5 max-w-lg text-[14.5px] leading-9 text-text-secondary">
              {lang === 'ar' ? 'منصة ذكاء اصطناعي تجمع وكلاء الصوت والمحادثات وأتمتة العمليات والتكاملات في مكان واحد.' : 'An AI platform that brings voice agents, conversations, operations automation and integrations together in one place.'}
            </p>
          </Reveal>
          {/* شرح سهل للمنصة: كيف تعمل في 3 خطوات مبسطة */}
          <Reveal delay={0.10}>
            <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-2.5">
              {[
                { n: '١', t: 'فعّل وكيلك', d: 'بلهجة سعودية' },
                { n: '٢', t: 'اربط قنواتك', d: 'هاتف · واتساب · موقع' },
                { n: '٣', t: 'شاهد الإجراءات', d: 'حجوزات · شكاوى · تذاكر' },
              ].map((step, i) => (
                <div key={i} className="flex items-center gap-2.5">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-accent/30 bg-accent/10 text-[12px] font-bold text-accent">{step.n}</span>
                  <span>
                    <span className="block text-[12px] font-semibold text-text-main">{step.t}</span>
                    <span className="block text-[9.5px] text-text-muted">{step.d}</span>
                  </span>
                  {i < 2 && <span className="ms-2.5 hidden text-text-muted/30 sm:inline">←</span>}
                </div>
              ))}
            </div>
          </Reveal>

          {/* عبارات إبداعية تشرح المنصة ببساطة */}
          <Reveal delay={0.13}>
            <div className="mt-6 flex flex-wrap gap-2">
              {[
                '🧠 يفهم لهجتك',
                '📞 يرد فوراً 24/7',
                '📅 يحجز مواعيدك',
                '🎧 يحوّل للموظف',
                '📊 يكتب تقرير كل مكالمة',
                '🔗 يتصل بأنظمتك',
              ].map((t, i) => (
                <motion.span key={i}
                  initial={{ opacity: 0, scale: 0.8 }}
                  whileInView={{ opacity: 1, scale: 1 }}
                  viewport={{ once: true }}
                  transition={{ delay: 0.13 + i * 0.05, type: 'spring', bounce: 0.5 }}
                  className="rounded-full border border-line bg-surface/80 px-3 py-1.5 text-[10.5px] font-medium text-text-secondary backdrop-blur-sm"
                >{t}</motion.span>
              ))}
            </div>
          </Reveal>

          <Reveal delay={0.16}>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link to="/signup"><Button size="lg" className="h-12 bg-primary px-8 text-base text-white shadow-[0_10px_30px_-10px_var(--primary)] hover:bg-primary-hover" icon={<Zap className="h-[18px] w-[18px]" />}>{lang === 'ar' ? 'ابدأ البناء مجاناً' : 'Start Building Free'}</Button></Link>
              <a href="#experience"><Button size="lg" variant="outline" className="border-line px-7 text-text-main hover:bg-secondary" icon={<ArrowLeft className="h-4 w-4" />}>{lang === 'ar' ? 'اكتشف المنصة' : 'Explore Platform'}</Button></a>
            </div>
          </Reveal>
          <Reveal delay={0.22}>
            <p className="mt-5 flex items-center gap-2 text-[11.5px] text-text-muted">
              <Check className="h-3.5 w-3.5 text-accent" /> {lang === 'ar' ? 'حساب تجريبي جاهز · بلا بطاقة ائتمانية' : 'Ready demo account · No credit card'}
            </p>
          </Reveal>
        </div>
        <Reveal delay={0.14} y={28}>
          <HeroVisual />
          <div className="mx-auto mt-6 max-w-md sm:mt-8">
            <LiveVoiceDemo token="sawti_demo_voice" agentName="سارة" voiceId="lulwa" />
          </div>
        </Reveal>
      </div>
    </div>
  );
}

/* ---------------------- مشهد واحد متكامل للمنصة (Hero) ---------------------- */


/** مؤقت مكالمة حي — يعد فعلاً من 00:00 (شاشة اتصال حقيقية) */
function CallTimer() {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const mm = String(Math.floor(seconds / 60)).padStart(2, '0');
  const ss = String(seconds % 60).padStart(2, '0');
  return <p className="mt-1 font-mono text-[11px] font-semibold tracking-wider text-text-main" dir="ltr">{mm}:{ss}</p>;
}

/* ============ HeroVisual — تركيبة إبداعية: شخص سعودي + هاتف + دوائر ============ */
export function HeroVisual() {
  const reduce = useReducedMotion();
  return (
    <div className="relative mx-auto max-w-md lg:max-w-none" dir="rtl">
      {/* حلقات دائرية خارجية متوهجة */}
      <div className="pointer-events-none absolute inset-0 -z-10 flex items-center justify-center">
        <motion.div
          animate={reduce ? undefined : { scale: [1, 1.06, 1], opacity: [0.5, 0.85, 0.5] }}
          transition={{ duration: 5, repeat: Infinity, ease: 'easeInOut' }}
          className="h-[290px] w-[290px] rounded-full border border-accent/20 sm:h-[400px] sm:w-[400px]" />
        <motion.div
          animate={reduce ? undefined : { scale: [1.08, 1, 1.08], opacity: [0.3, 0.6, 0.3] }}
          transition={{ duration: 6.5, repeat: Infinity, ease: 'easeInOut', delay: 0.6 }}
          className="absolute h-[230px] w-[230px] rounded-full border border-blue-light/15 sm:h-[320px] sm:w-[320px]" />
        <div className="absolute h-[190px] w-[190px] rounded-full bg-accent/[0.05] blur-2xl sm:h-[260px] sm:w-[260px]" />
      </div>

      {/* رجل الأعمال السعودي — بلا صورة الفتاة */}
      <div className="relative flex items-end justify-center">
        <motion.img
          src="/images/person-saudi-businessman.webp"
          alt="رجل أعمال سعودي بثوب وشماغ يتحدث مع وكيل زيون الصوتي"
          width={320} height={320}
          loading="eager" fetchPriority="high" decoding="sync"
          initial={reduce ? undefined : { opacity: 0, y: 30 }}
          whileInView={reduce ? undefined : { opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.9 }}
          className="z-20 h-60 w-60 object-contain sm:h-72 sm:w-72 lg:h-80 lg:w-80"
          style={{ filter: 'drop-shadow(0 28px 50px rgba(0,0,0,0.55))' }}
        />

        {/* الهاتف: شاشة اتصال حية */}
        <motion.div
          animate={reduce ? undefined : { y: [0, -8, 0] }}
          transition={{ duration: 4.5, repeat: Infinity, ease: 'easeInOut' }}
          className="absolute -bottom-3 start-1/2 z-30 w-44 -translate-x-1/2 sm:w-44 lg:w-48"
        >
          <div className="overflow-hidden rounded-[26px] border border-line-strong bg-surface shadow-[var(--shadow-lg)]">
            <div className="flex justify-center bg-bg-deep py-1.5"><div className="h-1 w-10 rounded-full bg-line-strong" /></div>
            <div className="bg-bg-deep" dir="rtl">
              <div className="flex flex-col items-center pt-3 pb-2">
                <div className="relative mb-1.5">
                  <div className="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-primary/30 to-accent/30 text-[13px] font-bold text-text-main">س</div>
                  <span className="pulse-dot absolute -bottom-0.5 -end-0.5 h-2.5 w-2.5 rounded-full border-2 border-bg-deep bg-success" />
                </div>
                <p className="text-[10px] font-semibold text-text-main">سارة</p>
                <p className="text-[7.5px] text-text-secondary">وكيل صوتي · عيادة النخبة</p>
                <CallTimer />
                <p className="text-[7.5px] text-accent">أستمع إليك…</p>
              </div>
              <div className="flex items-center justify-center gap-[2px] py-2" dir="ltr">
                {Array.from({ length: 18 }).map((_, i) => (
                  <motion.span key={i}
                    animate={reduce ? undefined : { height: [3, 3 + Math.abs(Math.sin(i * 0.8)) * 13, 3] }}
                    transition={{ duration: 1.1, delay: i * 0.04, repeat: Infinity }}
                    className="w-[2px] rounded-full bg-gradient-to-t from-accent/40 to-accent" />
                ))}
              </div>
              <div className="px-2 pb-2">
                <div className="w-fit max-w-[92%] rounded-lg rounded-se-none bg-secondary/80 px-2 py-1.5 text-[7.5px] leading-4 text-text-secondary">"تمام، غداً 10:30 مناسب؟"</div>
              </div>
            </div>
          </div>
        </motion.div>
      </div>

      {/* شرح سهل: عبارات عائمة تشرح ما تفعله المنصة */}
      <div className="pointer-events-none absolute inset-0 z-40">
        <HeroPhrase className="-start-2 top-1 sm:-start-8" delay={0.3} tone="accent" icon="📞">يستقبل مكالماتك</HeroPhrase>
        <HeroPhrase className="-end-2 top-20 sm:-end-6" delay={0.9} tone="primary" icon="💬">يرد على واتساب</HeroPhrase>
        <HeroPhrase className="-start-3 top-44 sm:-start-10" delay={1.5} tone="blue" icon="📅">يسجل الحجوزات</HeroPhrase>
        <HeroPhrase className="-end-1 bottom-28 sm:-end-8" delay={0.6} tone="mint" icon="🔀">يحوّل للموظف</HeroPhrase>
      </div>
    </div>
  );
}

/* ============ HeroPhrase — عبارة شرح عائمة إبداعية ============ */
function HeroPhrase({ className, delay, tone, icon, children }: {
  className?: string; delay: number; tone: 'accent' | 'primary' | 'blue' | 'mint'; icon: string; children: React.ReactNode;
}) {
  const reduce = useReducedMotion();
  const tones: Record<string, string> = {
    accent: 'border-accent/40 bg-accent/12 text-accent',
    primary: 'border-primary/40 bg-primary/12 text-primary',
    blue: 'border-blue-light/40 bg-blue-light/12 text-blue-light',
    mint: 'border-mint/40 bg-mint/12 text-mint',
  };
  return (
    <motion.div
      animate={reduce ? undefined : { y: [0, -12, 0] }}
      transition={{ duration: 5.5, delay, repeat: Infinity, ease: 'easeInOut' }}
      className={`absolute flex items-center gap-2 rounded-2xl border px-3.5 py-2 backdrop-blur-md ${tones[tone]} ${className || ''}`}
    >
      <span className="text-sm">{icon}</span>
      <span className="whitespace-nowrap text-[11.5px] font-semibold leading-tight">{children}</span>
    </motion.div>
  );
}

function FloatingOrb({ className, delay, tone, children }: { className?: string; delay?: number; tone?: string; children: React.ReactNode }) {
  const reduce = useReducedMotion();
  const tones: Record<string, string> = {
    accent: 'border-accent/40 bg-accent/15 text-accent',
    primary: 'border-primary/40 bg-primary/15 text-primary',
    blue: 'border-blue-light/40 bg-blue-light/15 text-blue-light',
    mint: 'border-mint/40 bg-mint/15 text-mint',
  };
  return (
    <motion.div
      animate={reduce ? undefined : { y: [0, -10, 0] }}
      transition={{ duration: 5, delay, repeat: Infinity, ease: 'easeInOut' }}
      className={`absolute z-40 flex items-center gap-1.5 rounded-full border px-3 py-2 backdrop-blur-md ${tones[tone || 'accent']} ${className || ''}`}
    >
      {children}
    </motion.div>
  );
}

function PlatformScene() {
  const reduce = useReducedMotion();
  return (
    <div className="relative" dir="ltr">
      {/* Main operations panel */}
      <div className="rounded-2xl border border-line bg-surface p-4 shadow-[var(--shadow-md)]">
        <div className="flex items-center justify-between border-b border-line/60 pb-3">
          <div className="flex items-center gap-2">
            <div className="flex h-6 w-6 items-center justify-center rounded-md bg-accent-soft text-primary"><Sparkles className="h-3.5 w-3.5" /></div>
            <span className="text-[11.5px] font-semibold text-slate-800">Zion Operations</span>
          </div>
          <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[9px] font-medium text-primary">live</span>
        </div>
        <div className="grid grid-cols-3 gap-2.5 py-3">
          {[{ l: 'Calls', v: '423' }, { l: 'Chats', v: '156' }, { l: 'Ops', v: '89' }].map((k) => (
            <div key={k.l} className="rounded-xl border border-line/60 bg-secondary/50 p-2.5">
              <p className="text-[9.5px] font-medium text-text-muted">{k.l}</p>
              <p className="font-mono text-[17px] font-semibold text-text-main">{k.v}</p>
            </div>
          ))}
        </div>
        <div className="flex h-14 items-end gap-1 border-t border-line/60 pt-3">
          {[26, 40, 32, 55, 46, 68, 60, 76, 64, 85, 72, 90].map((h, i) => (
            <div key={i} className="flex-1 rounded-sm bg-gradient-to-t from-accent/30 to-accent" style={{ height: `${h}%` }} />
          ))}
        </div>
      </div>

      {/* Voice mini-card */}
      <div className="absolute -start-4 top-16 w-44 rounded-xl border border-line bg-surface/95 p-3 shadow-[var(--shadow-md)]">
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-accent-soft text-primary"><PhoneCall className="h-3 w-3" /></div>
          <div><p className="text-[10px] font-semibold text-slate-800">سارة · Voice</p><p className="text-[8px] text-primary">00:42 · connected</p></div>
        </div>
        <div className="mt-2 flex h-5 items-center gap-[2px]">
          {Array.from({ length: 18 }).map((_, i) => (
            <span key={i} className="w-[2px] rounded-full bg-accent/70" style={{ height: `${4 + Math.abs(Math.sin(i * 0.8)) * 12}px` }} />
          ))}
        </div>
      </div>

      {/* Booking mini-card */}
      <div className="absolute -bottom-5 end-2 w-46 rounded-xl border border-line bg-surface/95 p-3 shadow-[var(--shadow-md)]" style={{ width: 182 }}>
        <div className="flex items-center gap-2">
          <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-warning/10 text-warning"><CalendarCheck className="h-3 w-3" /></div>
          <p className="text-[10px] font-semibold text-slate-800">BK-9F3K · حجز</p>
        </div>
        <p className="mt-1.5 text-[9px] text-text-secondary">نورة · تنظيف أسنان · غداً 10:30</p>
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-secondary">
          <motion.div animate={reduce ? undefined : { width: ['20%', '70%'] }} transition={{ duration: 2.4, repeat: Infinity, repeatType: 'mirror' }} className="h-full rounded-full bg-gradient-to-l from-warning to-accent" />
        </div>
      </div>

      {/* light connection line */}
      <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 400 300" fill="none">
        <motion.path d="M40 160 C 130 120, 220 100, 360 70" stroke="#10B981" strokeOpacity="0.25" strokeWidth="1" strokeDasharray="3 6"
          animate={reduce ? undefined : { strokeDashoffset: [0, -36] }} transition={{ duration: 2, repeat: Infinity, ease: 'linear' }} />
      </svg>
      <p className="mt-4 text-center text-[9.5px] text-text-muted">عرض توضيحي — المشهد غير متصل</p>
    </div>
  );
}

/* ============================ PRODUCT EXPERIENCE ============================ */

/* ============ DashboardPreview — لوحة التحكم الحقيقية (ref_1) ============ */
export function DashboardPreview() {
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-[var(--shadow-md)]">
      <div className="flex items-center justify-between border-b border-line/60 bg-surface-2 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <div className="flex gap-1.5">{["#f87171", "#fbbf24", "#34d399"].map((c) => (
            <span key={c} className="h-2 w-2 rounded-full" style={{ background: c, opacity: 0.7 }} />
          ))}</div>
          <span className="font-mono text-[9px] text-text-muted" dir="ltr">sawti.app/dashboard</span>
        </div>
        <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[8.5px] font-medium text-primary">live</span>
      </div>
      <img
        src="/images/ref-dashboard.jpg"
        alt="لوحة تحكم زيون — مكالمات ووكلاء وعمليات واستهلاك"
        width={1400} height={818}
        loading="lazy"
        decoding="async"
        className="block w-full"
      />
    </div>
  );
}

const SCENES = [
  {
    id: 'voice', label: 'Voice AI', ar: 'لوحة التحكم', icon: PhoneCall,
    fn: 'كل مؤشرات عملك في مكان واحد — مكالمات ووكلاء وعمليات واستهلاك ببيانات حقيقية.',
    render: () => (
      <div className="space-y-2.5">
        <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-[var(--shadow-md)]">
          <div className="flex items-center justify-between border-b border-line/60 bg-surface-2 px-4 py-2">
            <div className="flex items-center gap-2">
              <div className="flex gap-1.5">{['#f87171', '#fbbf24', '#34d399'].map((c) => (
                <span key={c} className="h-2 w-2 rounded-full" style={{ background: c, opacity: 0.7 }} />
              ))}</div>
              <span className="font-mono text-[9px] text-text-muted" dir="ltr">sawti.app/dashboard</span>
            </div>
            <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[8.5px] font-medium text-primary">live</span>
          </div>
          <img
            src="/images/ref-dashboard.jpg"
            alt="لوحة تحكم زيون — مؤشرات المكالمات والوكلاء والعمليات والاستهلاك"
            width={1400} height={818}
            loading="lazy"
            decoding="async"
            className="block w-full"
          />
        </div>
        <p className="text-center text-[9.5px] text-text-muted">لقطة حقيقية من لوحة تحكم زيون</p>
      </div>
    ),
  },
  {
    id: 'whatsapp', label: 'WhatsApp AI', ar: 'واتساب', icon: MessageCircle,
    fn: 'يرد على رسائل عملائك بنافذة 24 ساعة ويحوّل للموظف عند الحاجة.',
    render: () => (
      <div className="mx-auto flex h-full max-w-sm flex-col justify-center">
        <div className="rounded-2xl border border-line bg-surface p-3 shadow-[var(--shadow-sm)]">
          <div className="flex items-center gap-2 border-b border-line/60 pb-2.5">
            <div className="h-8 w-8 rounded-full bg-emerald-100" />
            <div><p className="text-[11.5px] font-semibold text-text-main">عيادة النخبة · AI</p><p className="text-[9px] text-primary">online · replies instantly</p></div>
          </div>
          <div className="space-y-2 py-3">
            <div className="ms-auto w-fit max-w-[75%] rounded-lg rounded-ss-none bg-accent-soft px-3 py-2 text-[11px] text-slate-800">السلام عليكم، أبغى موعد</div>
            <div className="w-fit max-w-[75%] rounded-lg rounded-se-none bg-secondary px-3 py-2 text-[11px] text-slate-700">وعليكم السلام 🌟 متى يناسبك؟</div>
            <div className="ms-auto w-fit max-w-[75%] rounded-lg rounded-ss-none bg-accent-soft px-3 py-2 text-[11px] text-slate-800">بكرة الصبح لو فيه</div>
            <div className="w-fit max-w-[75%] rounded-lg rounded-se-none bg-secondary px-3 py-2 text-[11px] text-slate-700">تم ✓ سجلت طلبك</div>
          </div>
          <p className="border-t border-line/60 pt-2 text-center text-[8.5px] text-text-muted">Meta Cloud API · نافذة 24 ساعة</p>
        </div>
      </div>
    ),
  },
  {
    id: 'ops', label: 'Business Operations', ar: 'العمليات', icon: Database,
    fn: 'كل محادثة تصبح عملية موثّقة: حجز، شكوى، تذكرة، أو عميل محتمل.',
    render: () => (
      <div className="flex h-full flex-col justify-center gap-2" dir="rtl">
        <div className="grid grid-cols-4 gap-2">
          {[{ l: 'إجمالي', v: 89 }, { l: 'جديدة', v: 12 }, { l: 'قيد التنفيذ', v: 7 }, { l: 'مكتملة', v: 68 }].map((m) => (
            <div key={m.l} className="rounded-lg border border-line/60 bg-secondary/50 px-2 py-2 text-center">
              <p className="text-[9px] text-text-muted">{m.l}</p><p className="font-mono text-[14px] font-semibold text-text-main">{m.v}</p>
            </div>
          ))}
        </div>
        {[{ r: 'BK-9F3K', n: 'نورة العتيبي', s: 'تنظيف أسنان', t: 'مؤكد', tone: 'text-primary bg-accent-soft' },
          { r: 'CMP-4X2', n: 'خالد الدوسري', s: 'شكوى تأخير', t: 'قيد المعالجة', tone: 'text-warning bg-warning/10' },
          { r: 'TKT-8H1', n: 'سمر الحربي', s: 'استفسار فاتورة', t: 'مفتوحة', tone: 'text-accent bg-accent-soft' },
          { r: 'LD-7Q9', n: 'فهد القحطاني', s: 'عميل محتمل', t: 'للمبيعات', tone: 'text-text-secondary bg-secondary' }].map((r) => (
          <div key={r.r} className="flex items-center gap-2.5 rounded-xl border border-line/60 bg-white px-3 py-2.5">
            <span className="font-mono text-[9.5px] text-text-muted" dir="ltr">{r.r}</span>
            <span className="flex-1 text-[11.5px] text-slate-700">{r.n} · <span className="text-text-muted">{r.s}</span></span>
            <span className={cn('rounded-full px-2 py-0.5 text-[9.5px] font-medium', r.tone)}>{r.t}</span>
          </div>
        ))}
      </div>
    ),
  },
  {
    id: 'dev', label: 'Developer Platform', ar: 'للمطورين', icon: Terminal,
    fn: 'REST API وWebhooks حقيقيان مع مفاتيح بصلاحيات وسجل طلبات فعلي.',
    render: () => (
      <div className="flex h-full flex-col justify-center" dir="ltr">
        <div className="overflow-hidden rounded-xl border border-line bg-white shadow-sm">
          <div className="flex items-center gap-2 border-b border-line/60 px-3 py-1.5">
            <Terminal className="h-3 w-3 text-primary" /><span className="font-mono text-[9px] text-text-muted">POST /api/engine/turn</span>
            <span className="flex-1" /><span className="rounded bg-accent-soft px-1.5 py-0.5 font-mono text-[8px] text-primary">200 · 599ms</span>
          </div>
          <pre className="p-3 font-mono text-[9.5px] leading-5 text-slate-700">{`{
  "reply": "تمام، أي وقت الصبح يناسبك؟",
  "intent": "booking",
  "provider_status": { "llm": { "live": true } }
}`}</pre>
        </div>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {['REST APIs', 'Webhooks', 'API Keys', 'API Logs', 'Widget SDK'].map((t) => (
            <span key={t} className="rounded-md border border-line bg-white px-2 py-1 font-mono text-[9px] text-text-secondary">{t}</span>
          ))}
        </div>
        <p className="mt-2 text-[9.5px] text-text-muted">Sandbox وحزم SDK غير متوفرة — معلنة بصدق</p>
      </div>
    ),
  },
];

export function ProductExperience() {
  const [active, setActive] = useState(0);
  const scene = SCENES[active];
  return (
    <Section id="experience" tinted>
      <SectionHead title={<>{<L ar="جرب المنصة " en="Try the platform " />}<span className="text-primary">{<L ar="مشهدًا مشهدًا" en="scene by scene" />}</span></>} />
      <Reveal>
        <div className="mb-6 flex flex-wrap justify-center gap-2">
          {SCENES.map((s, i) => (
            <button key={s.id} onClick={() => setActive(i)}
              className={cn('flex items-center gap-2 rounded-xl border px-4 py-2.5 text-[12.5px] font-medium transition',
                active === i ? 'border-accent/50 bg-accent-soft text-primary' : 'border-line bg-white text-text-secondary hover:border-line-strong hover:text-text-main')}>
              <s.icon className="h-4 w-4" />{s.label} <span className="text-[9.5px] text-text-muted">{s.ar}</span>
            </button>
          ))}
        </div>
      </Reveal>
      <Reveal delay={0.08}>
        <div className="overflow-hidden rounded-2xl border border-line bg-white shadow-[var(--shadow-md)]">
          <div className="flex items-center gap-2.5 border-b border-line/60 px-5 py-3.5">
            <div className={cn('flex h-8 w-8 items-center justify-center rounded-lg', 'bg-accent-soft text-primary')}><scene.icon className="h-4 w-4" /></div>
            <p className="text-[13px] font-semibold text-slate-800">{scene.fn}</p>
          </div>
          <motion.div key={scene.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }} className="min-h-[280px] p-6">
            {scene.render()}
          </motion.div>
        </div>
      </Reveal>
      <p className="mt-4 text-center text-[10.5px] text-text-muted">معاينة توضيحية — المشاهد غير متصلة</p>
    </Section>
  );
}

/* ============================= PLATFORM CAPABILITIES ============================= */
const MODULES = [
  {
    icon: Bot, title: 'AI Agents', en: 'AI Agents Engine', href: '/signup',
    desc: 'وكلاء صوتيون ومحادثات بلهجة سعودية، بدورة حياة كاملة ومكالمات طبيعية مع مقاطعة فورية.',
    art: <AgentArt />,
  },
  {
    icon: Database, title: 'Business Operations', en: 'Operations', href: '/app/extensions',
    desc: 'حجوزات وشكاوى وتذاكر وعملاء محتملون في لوحات تشغيلية، بصلاحيات دقيقة وسجل لكل إجراء.',
    art: <OpsArt />,
  },
  {
    icon: Plug, title: 'Embedded Operations', en: 'Embedded', href: '/app/widget',
    desc: 'ويدجت مكالمة بسطر واحد في موقعك، وقنوات WhatsApp متعددة مع تحويل لموظف بشري.',
    art: <EmbedArt />,
  },
  {
    icon: Code2, title: 'Developer Platform', en: 'Developers', href: '/developers',
    desc: 'توثيق قابل للبحث، مفاتيح API بصلاحيات، وWebhooks بتوقيع HMAC ومستكشف حقيقي.',
    art: <DevArt />,
  },
];

export function PlatformCapabilities() {
  const reduce = useReducedMotion();
  return (
    <Section id="platform">
      <SectionHead
        title={<L ar="الإضافات — تعمل من أول مكالمة" en="Extensions — working from the first call" />}
        desc={{ ar: 'وحدات جاهزة تُفعّل من لوحة التحكم، والوكيل يستخدمها فوراً في محادثاته.', en: 'Ready-to-enable modules from your dashboard — the agent uses them instantly in conversation.' }}
      />

      {/* تخطيط حر غير منظم — أوامر/أيقونات مبعثرة بتدوير وتحريك تقني فريد */}
      <div className="relative min-h-[420px] overflow-hidden rounded-[28px] border border-line bg-surface p-6 sm:p-10" dir="rtl">

        {/* شبكة تقنية خلفية متحركة */}
        <div className="pointer-events-none absolute inset-0 -z-10">
          <div className="absolute inset-0" style={{ backgroundImage: 'linear-gradient(rgba(56,201,232,0.06) 1px, transparent 1px), linear-gradient(90deg, rgba(56,201,232,0.06) 1px, transparent 1px)', backgroundSize: '36px 36px' }} />
          <motion.div
            animate={reduce ? undefined : { rotate: 360 }}
            transition={{ duration: 60, repeat: Infinity, ease: 'linear' }}
            className="absolute -top-20 -start-20 h-64 w-64 rounded-full border border-dashed border-accent/20"
          />
          <motion.div
            animate={reduce ? undefined : { rotate: -360 }}
            transition={{ duration: 90, repeat: Infinity, ease: 'linear' }}
            className="absolute -bottom-24 -end-24 h-72 w-72 rounded-full border border-dashed border-blue-light/15"
          />
        </div>

        {/* عناصر الإضافات — مبعثرة بتدويرات وزوايا حرة */}
        <div className="relative flex flex-wrap items-start justify-center gap-3 sm:gap-5">

          {/* الحجوزات — كبيرة، مائلة يمين */}
          <FloatingExtension
            className="order-1 -rotate-2 translate-y-2"
            icon="📅" name="الحجوزات" desc="مواعيد وحجز وتأكيد" status="مفعّلة"
            tone="emerald" size="lg" delay={0}
            angle="-2deg"
          />

          {/* الشكاوى — مائلة يسار */}
          <FloatingExtension
            className="order-2 rotate-3 -translate-y-1"
            icon="⚠️" name="الشكاوى" desc="تصنيف وأولوية ومتابعة" status="مفعّلة"
            tone="amber" size="md" delay={0.1}
            angle="3deg"
          />

          {/* التذاكر — أعلى منتصف */}
          <FloatingExtension
            className="order-3 sm:order-3 -rotate-1 translate-y-4"
            icon="🎫" name="التذاكر" desc="دعم وتصعيد بشري" status="مفعّلة"
            tone="teal" size="md" delay={0.2}
            angle="-1deg"
          />

          {/* الطلبات — أسفل يمين */}
          <FloatingExtension
            className="order-5 sm:order-4 rotate-2 translate-y-1"
            icon="🛍️" name="الطلبات" desc="استعلام وتحديث حالة" status="قريباً"
            tone="blue" size="md" delay={0.3}
            angle="2deg"
          />

          {/* العملاء المحتملون — وسط */}
          <FloatingExtension
            className="order-4 sm:order-5 -rotate-3 -translate-y-3"
            icon="👤" name="العملاء" desc="تسجيل وتحويل للمبيعات" status="مفعّلة"
            tone="violet" size="lg" delay={0.4}
            angle="-3deg"
          />

          {/* التقييمات — صغيرة، أسفل يسار */}
          <FloatingExtension
            className="order-6 rotate-4 translate-y-3"
            icon="⭐" name="التقييمات" desc="رضا وملاحظات وتقارير" status="مفعّلة"
            tone="rose" size="sm" delay={0.5}
            angle="4deg"
          />

          {/* التحويل البشري — متأخرة */}
          <FloatingExtension
            className="order-7 -rotate-2 translate-y-6"
            icon="🔀" name="التحويل البشري" desc="ملخص وسبب التحويل" status="مفعّلة"
            tone="cyan" size="md" delay={0.6}
            angle="-2deg"
          />
        </div>

        {/* خطوط اتصال متحركة بين العناصر */}
        <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 600 400" fill="none" preserveAspectRatio="none">
          {[
            'M120,80 Q200,40 280,90', 'M280,90 Q360,130 440,100',
            'M120,80 Q160,160 100,220', 'M440,100 Q480,180 420,240',
            'M280,90 Q320,200 240,280', 'M100,220 Q180,300 280,280',
          ].map((d, i) => (
            <motion.path key={i} d={d} stroke="url(#extflow)" strokeWidth="1" strokeDasharray="4 8"
              animate={reduce ? undefined : { strokeDashoffset: [0, -24] }}
              transition={{ duration: 2 + i * 0.3, repeat: Infinity, ease: 'linear' }}
            />
          ))}
          <defs>
            <linearGradient id="extflow" x1="0" y1="0" x2="1" y2="0">
              <stop stopColor="#2ED3A5" stopOpacity="0" />
              <stop offset="0.5" stopColor="#38C9E8" stopOpacity="0.5" />
              <stop offset="1" stopColor="#2ED3A5" stopOpacity="0" />
            </linearGradient>
          </defs>
        </svg>

        {/* رابط الإدارة */}
        <div className="mt-8 flex justify-center">
          <Link to="/app/extensions">
            <Button variant="outline" className="border-line-strong text-primary hover:bg-accent-soft" icon={<Package className="h-4 w-4" />}>
              إدارة الإضافات من لوحة التحكم
            </Button>
          </Link>
        </div>
      </div>
    </Section>
  );
}

/* ============ FloatingExtension — بطاقة إضافة حرة بتدوير وتحريك ============ */
function FloatingExtension({ className, icon, name, desc, status, tone, size, delay, angle }: {
  className?: string; icon: string; name: string; desc: string; status: string;
  tone: 'emerald' | 'amber' | 'teal' | 'blue' | 'violet' | 'rose' | 'cyan'; size: 'sm' | 'md' | 'lg'; delay: number; angle: string;
}) {
  const reduce = useReducedMotion();
  const sizes = {
    sm: 'w-32 p-3',
    md: 'w-40 p-4',
    lg: 'w-48 p-5',
  };
  const tones = {
    emerald: 'border-accent/30 bg-accent/8 shadow-[0_8px_24px_-8px_rgba(46,211,165,0.3)]',
    amber: 'border-warning/30 bg-warning/8 shadow-[0_8px_24px_-8px_rgba(224,180,92,0.3)]',
    teal: 'border-blue-light/30 bg-blue-light/8 shadow-[0_8px_24px_-8px_rgba(109,169,229,0.3)]',
    blue: 'border-blue-accent/30 bg-blue-accent/8 shadow-[0_8px_24px_-8px_rgba(57,121,185,0.3)]',
    violet: 'border-[#7C8FE8]/30 bg-[#7C8FE8]/8 shadow-[0_8px_24px_-8px_rgba(124,143,232,0.3)]',
    rose: 'border-danger/25 bg-danger/6 shadow-[0_8px_24px_-8px_rgba(224,124,124,0.25)]',
    cyan: 'border-accent/25 bg-accent/6 shadow-[0_8px_24px_-8px_rgba(56,201,232,0.25)]',
  };
  return (
    <motion.div
      initial={reduce ? undefined : { opacity: 0, scale: 0.7, rotate: 0 }}
      whileInView={reduce ? undefined : { opacity: 1, scale: 1 }}
      viewport={{ once: true, margin: '-30px' }}
      transition={{ delay, duration: 0.5, type: 'spring', bounce: 0.4 }}
      whileHover={reduce ? undefined : { scale: 1.08, rotate: 0, y: -6, transition: { duration: 0.2 } }}
      className={`relative flex flex-col items-center gap-1.5 rounded-2xl border text-center backdrop-blur-sm transition-colors ${sizes[size]} ${tones[tone]} ${className || ''}`}
      style={{ transform: reduce ? undefined : `rotate(${angle})` }}
    >
      <span className={`leading-none ${size === 'lg' ? 'text-3xl' : size === 'md' ? 'text-2xl' : 'text-xl'}`}>{icon}</span>
      <p className={`font-bold text-text-main ${size === 'lg' ? 'text-[13px]' : 'text-[11.5px]'}`}>{name}</p>
      <p className="text-[9px] leading-4 text-text-secondary">{desc}</p>
      <span className={`mt-0.5 flex items-center gap-1 rounded-full px-2 py-0.5 text-[8px] font-medium ${
        status === 'مفعّلة' ? 'bg-success/15 text-success' : 'bg-warning/15 text-warning'
      }`}>
        <span className={`h-1 w-1 rounded-full ${status === 'مفعّلة' ? 'bg-success' : 'bg-warning'}`} />
        {status}
      </span>
    </motion.div>
  );
}

/* -------------------------------- Module arts -------------------------------- */
function AgentArt() {
  return (
    <div className="flex h-full items-center justify-center gap-4">
      <div className="flex h-16 items-center gap-[2px]" dir="ltr">
        {Array.from({ length: 22 }).map((_, i) => (
          <span key={i} className="w-[3px] rounded-full bg-gradient-to-t from-accent/30 to-accent" style={{ height: `${5 + Math.abs(Math.cos(i * 0.6)) * 38}px` }} />
        ))}
      </div>
      <div className="space-y-1.5">
        {['draft', 'published', 'paused'].map((s, i) => (
          <div key={s} className="flex items-center gap-2 rounded-lg border border-line/60 bg-surface px-2.5 py-1.5">
            <span className={cn('h-1.5 w-1.5 rounded-full', i === 1 ? 'bg-accent-soft0' : i === 2 ? 'bg-warning' : 'bg-slate-300')} />
            <span className="font-mono text-[9px] text-text-secondary" dir="ltr">v{i + 1} · {s}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
function OpsArt() {
  return (
    <div className="flex h-full flex-col justify-center gap-2">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex items-center gap-2.5 rounded-lg border border-line/60 bg-white px-3 py-2">
          <span className="font-mono text-[8.5px] text-text-muted" dir="ltr">{['BK-9F3K', 'CMP-4X2', 'TKT-8H1'][i]}</span>
          <div className="h-1 flex-1 overflow-hidden rounded-full bg-secondary">
            <div className="h-full rounded-full bg-gradient-to-l from-amber-300 to-emerald-400" style={{ width: `${[70, 45, 85][i]}%` }} />
          </div>
          <span className={cn('rounded-full px-2 py-0.5 text-[8.5px] font-medium', ['bg-accent-soft text-primary', 'bg-warning/10 text-warning', 'bg-teal-50 text-teal-700'][i])}>
            {['مؤكد', 'معالجة', 'مفتوحة'][i]}
          </span>
        </div>
      ))}
    </div>
  );
}
function EmbedArt() {
  return (
    <div className="flex h-full items-center justify-center gap-3">
      {[PhoneCall, MessageCircle, Globe].map((I, i) => (
        <div key={i} className="flex h-11 w-11 items-center justify-center rounded-2xl border border-line bg-white text-primary">
          <I className="h-4.5 w-4.5 h-[18px] w-[18px]" />
        </div>
      ))}
      <div className="h-px w-6 bg-slate-200" />
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-primary to-accent text-white shadow-sm">
        <Sparkles className="h-5 w-5" />
      </div>
    </div>
  );
}
function DevArt() {
  return (
    <div className="flex h-full items-center justify-center">
      <div className="w-52 overflow-hidden rounded-xl border border-line bg-white p-2.5 shadow-sm" dir="ltr">
        <div className="flex gap-1.5 pb-1.5">{['#f87171', '#fbbf24', '#34d399'].map((c) => <span key={c} className="h-1.5 w-1.5 rounded-full" style={{ background: c, opacity: 0.7 }} />)}</div>
        {['curl -X POST \\', '  -H "Authorization: Bearer …" \\', '  /api/engine/turn'].map((l, i) => <p key={i} className="font-mono text-[8.5px] leading-4 text-text-secondary">{l}</p>)}
        <p className="mt-1 rounded bg-accent-soft px-1.5 py-0.5 font-mono text-[8px] text-primary">→ 200 OK · 599ms</p>
      </div>
    </div>
  );
}

/* ============================== BUSINESS USE CASES ============================== */
const USE_CASES = [
  { t: 'العيادات والرعاية الصحية', d: 'حجز المواعيد والتأكيد والتذكير وأسئلة التأمين والأسعار.' },
  { t: 'التجارة الإلكترونية والتجزئة', d: 'استفسارات الطلبات والأسعار وتسجيل الشكاوى والعملاء المحتملين.' },
  { t: 'الخدمات اللوجستية والتوصيل', d: 'تحديثات الحالة واستقبال طلبات الخدمة والتنسيق مع التشغيل.' },
  { t: 'العقارات', d: 'تأهيل العملاء المحتملين وحجز المعاينات وتحويل الجادين للمستشارين.' },
  { t: 'الخدمات المهنية', d: 'استقبال الاستشارات وتصنيف الطلبات ومتابعة الحالات حتى الإغلاق.' },
  { t: 'فرق خدمة العملاء', d: 'تخفيف الحمل عن الفريق ومعالجة الروتين والتصعيد الذكي للبشر.' },
];
export function UseCases() {
  return (
    <Section id="use-cases" tinted>
      <SectionHead
        title={<L ar="صُممت للسوق السعودي" en="Built for the Saudi market" />}
        desc={{ ar: 'سيناريوهات جاهزة بلهجتك وبيئتك.', en: 'Ready scenarios in your dialect and environment.' }}
      />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {USE_CASES.map((s, i) => (
          <Reveal key={s.t} delay={i * 0.05}>
            <div className="h-full rounded-2xl border border-line bg-white p-5 transition hover:border-accent/40">
              <p className="text-[14px] font-semibold text-text-main">{s.t}</p>
              <p className="mt-1.5 text-[12px] leading-7 text-text-secondary">{s.d}</p>
            </div>
          </Reveal>
        ))}
      </div>
    </Section>
  );
}

/* ================================ INTEGRATIONS ================================ */
const INTEGRATIONS = [
  { label: 'Communication', status: 'live' }, { label: 'Custom APIs', status: 'live' },
  { label: 'WhatsApp', status: 'live' }, { label: 'Automation', status: 'api_ready' },
  { label: 'CRM', status: 'not_connected' }, { label: 'ERP', status: 'not_connected' },
  { label: 'E-commerce', status: 'not_connected' }, { label: 'Calendars', status: 'not_connected' },
];
export function Integrations() {
  const reduce = useReducedMotion();
  return (
    <Section id="integrations">
      <SectionHead
        title={<>{<L ar="زيون في " en="Zion at the " />}<span className="text-primary">{<L ar="المركز" en="center" />}</span></>}
        desc={{ ar: 'ما يعمل فعلاً معلّم Live وما يُبنى عبر API معلّم بوضوح — بلا ادعاءات.', en: 'What actually runs is marked Live; what is API-powered is clearly marked — no exaggeration.' }}
      />
      <Reveal>
        <div className="relative mx-auto max-w-2xl">
          <div className="relative z-10 mx-auto flex h-20 w-20 items-center justify-center rounded-3xl bg-gradient-to-br from-primary to-accent text-white shadow-md">
            <div className="text-center"><p className="text-[14px] font-bold">زيون</p><p className="text-[7px] opacity-80">CORE</p></div>
          </div>
          <div className="relative mx-auto h-64">
            {INTEGRATIONS.map((n, i) => {
              const angle = (i / INTEGRATIONS.length) * Math.PI * 2;
              const x = 50 + Math.cos(angle) * 42; const y = 50 + Math.sin(angle) * 44;
              return (
                <div key={n.label} className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: `${x}%`, top: `${y}%` }}>
                  <div className={cn('flex items-center gap-1.5 rounded-xl border bg-surface px-2.5 py-1.5 shadow-sm',
                    n.status === 'live' ? 'border-accent/40' : n.status === 'api_ready' ? 'border-teal-200' : 'border-line')}>
                    <span className={cn('h-1.5 w-1.5 rounded-full', n.status === 'live' ? 'bg-accent-soft0' : n.status === 'api_ready' ? 'bg-teal-400' : 'bg-slate-300')} />
                    <span className="text-[10.5px] font-medium text-slate-700">{n.label}</span>
                  </div>
                </div>
              );
            })}
            <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 100 100" fill="none">
              {INTEGRATIONS.map((n, i) => {
                const angle = (i / INTEGRATIONS.length) * Math.PI * 2;
                const x = 50 + Math.cos(angle) * 42; const y = 50 + Math.sin(angle) * 44;
                return <motion.line key={i} x1="50" y1="50" x2={x} y2={y} stroke={n.status === 'live' ? '#10B981' : '#CBD5E1'} strokeWidth="0.25" strokeDasharray="1 1.5" opacity={0.5}
                  animate={reduce ? undefined : { strokeDashoffset: [0, -5] }} transition={{ duration: 1.8, repeat: Infinity, ease: 'linear' }} />;
              })}
            </svg>
          </div>
          <div className="flex flex-wrap justify-center gap-4 text-[10px]">
            <span className="flex items-center gap-1.5 text-text-secondary"><span className="h-1.5 w-1.5 rounded-full bg-accent-soft0" />Live — مربوط فعلاً</span>
            <span className="flex items-center gap-1.5 text-text-secondary"><span className="h-1.5 w-1.5 rounded-full bg-teal-400" />Build via API</span>
            <span className="flex items-center gap-1.5 text-text-muted"><span className="h-1.5 w-1.5 rounded-full bg-slate-300" />Not Connected</span>
          </div>
        </div>
      </Reveal>
    </Section>
  );
}

/* ============================== DEVELOPER PLATFORM ============================== */
export function DeveloperPlatform() {
  return (
    <Section id="developers" tinted>
      <Reveal>
        <div className="overflow-hidden rounded-2xl border border-line bg-white shadow-[var(--shadow-md)]">
          <div className="grid lg:grid-cols-2">
            <div className="p-6 sm:p-8">
              <p className="text-[10.5px] font-semibold tracking-wide text-primary" dir="ltr">DEVELOPER PLATFORM</p>
              <h3 className="mt-2 text-[20px] font-bold text-text-main">ابنِ فوق منصة مفتوحة فعلياً</h3>
              <p className="mt-2.5 text-[13px] leading-8 text-text-secondary">
                REST APIs وWebhooks وAPI Keys وAPI Logs وWidget SDK وExtensions API — كل قسم موجود فعلاً في بوابة المطورين، والقيم غير المنفذة معلنة بصدق.
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                <Link to="/developers"><Button className="bg-emerald-600 text-white hover:bg-accent-soft0" icon={<Code2 className="h-4 w-4" />}>استكشف بوابة المطورين</Button></Link>
                <Link to="/signup"><Button variant="outline" className="border-line text-slate-700 hover:bg-secondary">إنشاء حساب</Button></Link>
              </div>
            </div>
            <div className="border-t border-line/60 bg-secondary/50 p-6 lg:border-s lg:border-t-0" dir="ltr">
              <div className="overflow-hidden rounded-xl border border-line bg-white">
                <div className="flex items-center gap-2 border-b border-line/60 px-3 py-2">
                  <Braces className="h-3 w-3 text-primary" /><span className="font-mono text-[9px] text-text-muted">developer-portal · api keys</span>
                </div>
                <pre className="p-3 font-mono text-[9.5px] leading-5 text-slate-700">{`POST /api/developer-keys
{
  "name": "ERP Integration",
  "scopes": ["calls:read", "extensions:write"]
}
→ 201 { "secret": "sk_sawti_…" }  // shown once`}</pre>
              </div>
            </div>
          </div>
        </div>
      </Reveal>
    </Section>
  );
}

/* ================================= FINAL CTA ================================= */
export function FinalCta() {
  return (
    <Section>
      <Reveal>
        <div className="relative overflow-hidden rounded-3xl border border-line bg-white p-10 text-center shadow-[var(--shadow-md)] sm:p-16">
          <div className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-40 bg-gradient-to-b from-emerald-50/70 to-transparent" />
          <h2 className="text-balance text-[24px] font-bold leading-tight text-text-main sm:text-[34px]">
            {<L ar="اجعل كل محادثة تعمل لأعمالك." en="Make every conversation work for your business." />}
          </h2>
          <p className="mx-auto mt-3 max-w-lg text-[13.5px] leading-8 text-text-secondary">
            {<L ar="كل مكالمة وكل رسالة تتحول إلى إجراء حقيقي داخل عملياتك — بذكاء يفهم لهجتك وصلاحيات تحفظ بياناتك." en="Every call and message becomes a real action in your operations — with intelligence that understands your dialect and permissions that protect your data." />}
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <Link to="/signup"><Button size="lg" className="bg-emerald-600 px-7 text-white hover:bg-accent-soft0 shadow-sm" icon={<Zap className="h-4 w-4" />}>ابدأ الآن · Get Started</Button></Link>
            <a href="mailto:hello@sawti.sa"><Button size="lg" variant="outline" className="border-line px-7 text-text-main hover:bg-secondary" icon={<CalendarCheck className="h-4 w-4" />}>احجز عرضاً توضيحياً</Button></a>
          </div>
          <p className="mt-5 text-[11px] text-text-muted">الأسعار: Contact Sales — بلا باقات مختلقة · تجربة بلا بطاقة ائتمانية</p>
        </div>
      </Reveal>
    </Section>
  );
}

/* ================================== FOOTER ================================== */
export function LandingFooter() {
  return (
    <footer className="border-t border-line bg-surface py-10">
      <div className="mx-auto max-w-6xl px-5 sm:px-8">
        <div className="grid gap-8 md:grid-cols-4">
          <div>
            <div className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-primary to-accent">
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round"><path d="M4 12v-3M8 12V7M12 12V4M16 12V7M20 12v-3M4 16h16" /></svg>
              </div>
              <p className="text-[14px] font-bold text-text-main">زيون</p>
            </div>
            <p className="mt-2 text-[11px] leading-6 text-text-muted">AI Business Operations Platform<br />Intelligent Conversations. Connected Operations.</p>
          </div>
          {[
            { h: 'المنصة', links: [['AI Agents', '/signup'], ['Business Operations', '/app/extensions'], ['Website Widget', '/app/widget'], ['Developer Portal', '/developers']] },
            { h: 'الحساب', links: [['دخول', '/login'], ['إنشاء حساب', '/signup'], ['عرض توضيحي', 'mailto:hello@sawti.sa']] },
            { h: 'الموارد', links: [['التكاملات', '#integrations'], ['للمطورين', '#developers'], ['تواصل', 'mailto:hello@sawti.sa']] },
          ].map((col) => (
            <div key={col.h}>
              <p className="text-[11.5px] font-semibold text-slate-800">{col.h}</p>
              <ul className="mt-2.5 space-y-2">
                {col.links.map(([label, href]) => (
                  <li key={label}>
                    {href.startsWith('mailto') || href.startsWith('#')
                      ? <a href={href} className="text-[11.5px] text-text-secondary transition hover:text-primary">{label}</a>
                      : <Link to={href} className="text-[11.5px] text-text-secondary transition hover:text-primary">{label}</Link>}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <div className="mt-8 flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-5 text-[10.5px] text-text-muted">
          <p>© 2026 Zion Voice Platform — V1.0</p>
          <p dir="ltr">Asterisk · PJSIP · Groq · WhatsApp Cloud API · PostgreSQL</p>
        </div>
      </div>
    </footer>
  );
}

export { Reveal, Section, SectionHead };

/* ============================ LIVE VOICE DEMO (حقيقي) ============================ */
export function LiveDemoSection() {
  return (
    <Section id="live-demo">
      <SectionHead
        title={<>{<L ar="جرّب وكيلك " en="Try your agent " />}<span className="text-primary">{<L ar="الآن — بلا تسجيل" en="now — no sign-up" />}</span></>}
        desc={{ ar: 'مكالمة حقيقية عبر محرك الصوت الفعلي للمنصة (Groq Orpheus) — ليست محاكاة.', en: 'A real call over the actual voice engine (Groq Orpheus) — not a simulation.' }}
      />
      <Reveal>
        <div className="mx-auto max-w-md">
          <LiveVoiceDemo token="sawti_demo_voice" agentName="سارة" voiceId="lulwa" />
          <p className="mt-3 text-center text-[10.5px] text-text-muted">
            يتصل بقناة الويدجت الفعلية — إن لم تكن مهيأة ستظهر حالة عدم التوفر بوضوح.
          </p>
        </div>
      </Reveal>
    </Section>
  );
}

/* ============================ JOURNEY (رحلة متصلة) ============================ */
const JOURNEY = [
  { icon: PhoneCall, t: 'Customer Interaction', ar: 'تفاعل العميل', d: 'مكالمة أو واتساب أو موقعك' },
  { icon: Bot, t: 'AI Agent', ar: 'الوكيل الذكي', d: 'بصوت سعودي ومعرفة شركتك' },
  { icon: Braces, t: 'Understanding', ar: 'الفهم', d: 'النية والكيانات من سياق المحادثة' },
  { icon: Workflow, t: 'Business Action', ar: 'إجراء الأعمال', d: 'حجز، شكوى، تذكرة، تحويل' },
  { icon: Database, t: 'Connected Systems', ar: 'الأنظمة المتصلة', d: 'API وWebhooks وأنظمتك' },
];
export function JourneySection() {
  const reduce = useReducedMotion();
  return (
    <Section tinted>
      <SectionHead title={<L ar="رحلة متصلة من المحادثة إلى النظام" en="A connected journey from conversation to your system" />} />
      <div className="relative">
        <div className="absolute inset-x-0 top-6 hidden h-px bg-gradient-to-l from-transparent via-line-strong to-transparent lg:block" />
        <div className="grid gap-4 md:grid-cols-3 lg:grid-cols-5">
          {JOURNEY.map((s, i) => (
            <Reveal key={s.t} delay={i * 0.08}>
              <div className="relative rounded-2xl border border-line bg-surface p-4 text-center shadow-[var(--shadow-sm)]">
                <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-accent-soft text-primary"><s.icon className="h-4.5 w-4.5 h-[18px] w-[18px]" /></div>
                <p className="mt-2.5 text-[12px] font-semibold text-text-main" dir="ltr">{s.t}</p>
                <p className="text-[10.5px] text-primary">{s.ar}</p>
                <p className="mt-1 text-[10.5px] leading-6 text-text-secondary">{s.d}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </div>
    </Section>
  );
}

/* ============================== USE STORIES (قصص استخدام) ============================== */
const STORIES = [
  { t: 'عيادة تتلقى 60 مكالمة يومياً', d: 'الوكيل يحجز ويعيد الجدولة ويؤكد المواعيد ويرفع الأسئلة الطبية للاستقبال — ويتفرغ الفريق للحالات.' },
  { t: 'متجر إلكتروني في موسم الذروة', d: 'استفسارات الطلبات والأسعار عبر واتساب تُجاب فوراً، والشكاوى تُفتح بتذاكر وتُصعّد عند الغضب.' },
  { t: 'شركة خدمات بمواعيد ميدانية', d: 'تنسيق الفنيين وتحديث حالة الطلب من المحادثة مباشرة، مع تحويل الجادين للمبيعات.' },
  { t: 'شركة توصيل وخدمات لوجستية', d: 'متابعة الشحنات وتسجيل طلبات الخدمة وتحديثات الحالة للعملاء بلهجتهم.' },
];
export function UseStories() {
  return (
    <Section id="use-cases">
      <SectionHead
        title={<L ar="قصص استخدام عملية" en="Practical use cases" />}
        desc={{ ar: 'سيناريوهات من واقع السوق السعودي — بلا أرقام مختلقة.', en: 'Real scenarios from the Saudi market — no made-up numbers.' }}
      />
      <div className="grid gap-4 md:grid-cols-2">
        {STORIES.map((s, i) => (
          <Reveal key={s.t} delay={i * 0.06}>
            <div className="h-full rounded-2xl border border-line bg-surface p-5 shadow-[var(--shadow-sm)] transition hover:border-accent/40">
              <p className="text-[14px] font-semibold text-text-main">{s.t}</p>
              <p className="mt-2 text-[12.5px] leading-8 text-text-secondary">{s.d}</p>
            </div>
          </Reveal>
        ))}
      </div>
    </Section>
  );
}

/* ================================== FAQ ================================== */
const FAQS = [
  { q: 'هل الوكيل يفهم اللهجة السعودية؟', a: 'نعم — يفهم ويرد باللهجة السعودية (أو فصحى مبسطة) بصوت من Groq Orpheus، ويستخدم معرفة شركتك فلا يختلق معلومات.' },
  { q: 'هل يمكن تجربة المكالمة قبل التسجيل؟', a: 'نعم — قسم «جرّب وكيلك الآن» في هذه الصفحة يتصل بمحرك الصوت الفعلي عبر قناة الويدجت، بلا تسجيل وبلا محاكاة.' },
  { q: 'كيف تُعزل بيانات شركتي؟', a: 'مساحة عمل معزولة لكل شركة مع فحص عضوية في كل طلب، وعبور معرّف شركة آخر يُرفض فوراً — مطبّق ومختبر.' },
  { q: 'هل تتكامل مع أنظمتي الحالية؟', a: 'قسم التكاملات يعرض الحالة الحقيقية لكل خدمة: ما هو مربوط فعلاً، وما يمكن بناؤه عبر REST API وWebhooks، وما هو غير مربوط.' },
  { q: 'من يتحكم في صلاحيات الوكلاء؟', a: 'أدوار محددة (مالك/مسؤول/عضو) وصلاحيات مطورين مستقلة، وكل عملية حساسة تُسجَّل في سجل التدقيق.' },
];
export function FaqSection() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <Section tinted id="faq">
      <SectionHead title={<L ar="الأسئلة الشائعة" en="Frequently asked questions" />} />
      <div className="mx-auto max-w-3xl space-y-2.5">
        {FAQS.map((f, i) => (
          <Reveal key={f.q} delay={i * 0.05}>
            <div className="overflow-hidden rounded-2xl border border-line bg-surface">
              <button onClick={() => setOpen(open === i ? null : i)} className="flex w-full items-center justify-between gap-3 px-5 py-4 text-start">
                <span className="text-[13.5px] font-semibold text-text-main">{f.q}</span>
                <ChevronDown className={cn('h-4 w-4 shrink-0 text-text-secondary transition', open === i && 'rotate-180')} />
              </button>
              {open === i && <p className="border-t border-line/60 px-5 py-4 text-[12.5px] leading-8 text-text-secondary">{f.a}</p>}
            </div>
          </Reveal>
        ))}
      </div>
    </Section>
  );
}

/* ============================= SECURITY & ROLES ============================= */
const TRUST = [
  { icon: Database, t: 'عزل بيانات الشركات', d: 'مساحة معزولة وفحص عضوية في كل طلب — مُختبر فعلياً.' },
  { icon: Lock, t: 'صلاحيات حسب الدور', d: 'مالك/مسؤول/عضو + صلاحيات مطورين مستقلة عن التشغيل.' },
  { icon: KeyRound, t: 'مفاتيح API آمنة', d: 'بصمة SHA-256 وأسرار مشفرة AES-256 لا تُرجع أبداً.' },
  { icon: Braces, t: 'سجل تدقيق كامل', d: 'كل عملية حساسة بفاعلها ووقتها وتفاصيلها.' },
];
export function TrustSection() {
  return (
    <Section id="trust">
      <SectionHead
        title={<L ar="الأمان والصلاحيات — تنفيذ لا وعود" en="Security & permissions — implementation, not promises" />}
        desc={{ ar: 'ما نعرضه هنا هو المطبّق فعلاً داخل المنصة.', en: 'Everything shown here is actually implemented in the platform.' }}
      />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {TRUST.map((s, i) => (
          <Reveal key={s.t} delay={i * 0.06}>
            <div className="h-full rounded-2xl border border-line bg-surface p-5 shadow-[var(--shadow-sm)]">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent-soft text-primary"><s.icon className="h-[18px] w-[18px]" /></div>
              <p className="mt-3 text-[13.5px] font-semibold text-text-main">{s.t}</p>
              <p className="mt-1.5 text-[11.5px] leading-7 text-text-secondary">{s.d}</p>
            </div>
          </Reveal>
        ))}
      </div>
    </Section>
  );
}

/* ============================ REQUEST A DEMO ============================ */
export function RequestDemo() {
  const { lang } = useLandingLang();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  return (
    <Section tinted>
      <Reveal>
        <div className="relative overflow-hidden rounded-3xl border border-line bg-surface p-10 text-center shadow-[var(--shadow-md)] sm:p-14">
          <div className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-32 bg-gradient-to-b from-accent-soft/60 to-transparent" />
          <h2 className="text-balance text-[24px] font-bold text-text-main sm:text-[32px]">اجعل كل محادثة تعمل لأعمالك.</h2>
          <p className="mx-auto mt-3 max-w-lg text-[13.5px] leading-8 text-text-secondary">
            نعرض لك المنصة على بياناتك وسيناريو عملك الفعلية — أو ابدأ البناء بنفسك الآن.
          </p>
          <div className="mx-auto mt-7 flex max-w-md flex-col gap-2.5 sm:flex-row">
            <input value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr" placeholder="you@company.sa"
              className="h-11 flex-1 rounded-xl border border-line bg-secondary px-4 text-[13px] text-text-main outline-none transition focus:border-accent" />
            <a href={`mailto:hello@sawti.sa?subject=عرض توضيحي&body=${encodeURIComponent('البريد: ' + email)}`}>
              <Button size="lg" className="h-11 bg-primary px-6 text-white hover:bg-primary-hover">اطلب عرضاً توضيحياً</Button>
            </a>
          </div>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <Link to="/signup"><Button size="lg" className="h-12 bg-primary px-8 text-base text-white shadow-[0_10px_30px_-10px_var(--primary)] hover:bg-primary-hover" icon={<Zap className="h-4.5 w-4.5 h-[18px] w-[18px]" />}>{lang === 'ar' ? 'ابدأ البناء مجاناً' : 'Start Building Free'}</Button></Link>
          </div>
          {sent && <p className="mt-3 text-[12px] text-success">شكراً — سنتواصل معك قريباً</p>}
        </div>
      </Reveal>
    </Section>
  );
}
