import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, Eye, EyeOff, Mail } from 'lucide-react';
import supabase from '../lib/supabase';
import { signInWithGoogle } from '../lib/googleAuth';
import { Button, Card, Field, Input } from '../components/ui';

export default function Login() {
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.includes('@')) { setError('أدخل بريداً إلكترونياً صحيحاً'); return; }
    if (password.length < 6) { setError('كلمة المرور 6 أحرف على الأقل'); return; }
    setBusy(true);
    setError(null);
    try {
      const { error: authError } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (authError) throw new Error(authError.message === 'Invalid login credentials' ? 'البريد أو كلمة المرور غير صحيحة' : authError.message);
      navigate('/app');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تسجيل الدخول');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid-lines flex min-h-screen items-center justify-center bg-ink-950 px-4 py-10">
      <div className="glow-orb absolute inset-x-0 top-0 h-72 blur-3xl" />
      <Card className="relative w-full max-w-md p-7">
        <Link to="/" className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-glow-500">
            <svg viewBox="0 0 24 24" className="h-5 w-5 text-ink-950" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
              <path d="M4 12v-3" /><path d="M8 12V6" /><path d="M12 12V3" /><path d="M16 12V6" /><path d="M20 12v-3" /><path d="M4 15h16" opacity="0.55" />
            </svg>
          </div>
          <div>
            <p className="text-[16px] font-bold leading-4">صوتي</p>
            <p className="text-[9px] tracking-widest text-text-secondary">ZION VOICE PLATFORM</p>
          </div>
        </Link>

        <h1 className="mt-6 text-lg font-bold text-text-main">تسجيل الدخول</h1>
        <p className="mt-1 text-[13px] text-text-secondary">ادخل إلى مساحة عمل شركتك</p>

        <form onSubmit={submit} className="mt-6 space-y-4">
          <Field label="البريد الإلكتروني" required>
            <div className="relative">
              <Input type="email" dir="ltr" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="demo@sawti.sa" className="ps-10" />
              <Mail className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" />
            </div>
          </Field>
          <Field label="كلمة المرور" required>
            <div className="relative">
              <Input
                type={showPassword ? 'text' : 'password'}
                dir="ltr"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="ps-10 pe-10"
              />
              <button type="button" onClick={() => setShowPassword((v) => !v)} className="absolute end-3 top-1/2 -translate-y-1/2 text-text-secondary hover:text-text-main">
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </Field>

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-red-500/20 bg-red-500/5 p-3 text-[12px] leading-5 text-red-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{error}
            </div>
          )}

          <Button type="submit" className="w-full" size="lg" loading={busy}>تسجيل الدخول</Button>
        </form>

        <div className="my-5 flex items-center gap-3 text-[11px] text-text-secondary">
          <span className="h-px flex-1 bg-white/[0.06]" /> أو <span className="h-px flex-1 bg-white/[0.06]" />
        </div>

        <Button variant="secondary" className="w-full" size="lg" onClick={() => signInWithGoogle('Zion Voice Platform')}>
          <svg className="h-5 w-5" viewBox="0 0 24 24">
            <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
            <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
            <path fill="#FBBC05" d="M5.84 14.1c-.22-.66-.35-1.36-.35-2.1s.13-1.44.35-2.1V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l3.66-2.84z" />
            <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
          </svg>
          الدخول بحساب Google
        </Button>

        <p className="mt-6 text-center text-[13px] text-text-secondary">
          ما عندك حساب؟ <Link to="/signup" className="font-medium text-brand-400 hover:text-brand-300">أنشئ حساباً جديداً</Link>
        </p>
        <p className="mt-3 rounded-xl border border-line/60 bg-secondary/40 p-3 text-center text-[11px] leading-5 text-text-secondary">
          حساب تجريبي جاهز: <span className="font-mono text-text-muted">demo@sawti.sa</span> / <span className="font-mono text-text-muted">Sawti#12345</span>
        </p>
        <Link to="/admin/login" className="mt-4 block text-center text-[11.5px] text-text-secondary transition hover:text-emerald-300">
          موظف إدارة المنصة؟ دخول مركز زيون ←
        </Link>
      </Card>
    </div>
  );
}
