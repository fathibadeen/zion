import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Loader2, Mail, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../contexts/AuthContext';
import { Button, Card } from '../components/ui';

interface InviteInfo {
  valid: boolean;
  status: string;
  organization_name: string;
  email: string | null;
  role: string;
  expires_at: string | null;
}

const ROLE_LABELS: Record<string, string> = { owner: 'مالك', admin: 'مسؤول', member: 'عضو' };

export default function Invite() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const { user, loading: authLoading } = useAuth();
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<'accepted' | 'declined' | null>(null);

  useEffect(() => {
    if (!token) { setError('رابط الدعوة ناقص'); setLoading(false); return; }
    api<InviteInfo>(`/api/invitations?token=${encodeURIComponent(token)}`)
      .then(setInfo)
      .catch((err) => setError(err instanceof Error ? err.message : 'تعذر قراءة الدعوة'))
      .finally(() => setLoading(false));
  }, [token]);

  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/api/invitations', { method: 'POST', body: { token } });
      setDone('accepted');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر قبول الدعوة');
    } finally {
      setBusy(false);
    }
  };

  const decline = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/invitations?token=${encodeURIComponent(token)}`, { method: 'DELETE' });
      setDone('declined');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر رفض الدعوة');
    } finally {
      setBusy(false);
    }
  };

  const emailMismatch = Boolean(user?.email && info?.email && user.email.toLowerCase() !== info.email.toLowerCase());

  return (
    <div className="grid-lines flex min-h-screen items-center justify-center bg-ink-950 px-4 py-10">
      <Card className="w-full max-w-md p-7">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-brand-500 to-glow-500">
            <Mail className="h-5 w-5 text-ink-950" />
          </div>
          <div>
            <h1 className="text-lg font-bold text-text-main">دعوة للانضمام</h1>
            <p className="text-xs text-text-secondary">منصة ZION</p>
          </div>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 py-6 text-[13px] text-text-secondary">
            <Loader2 className="h-4 w-4 animate-spin" /> جارٍ قراءة الدعوة…
          </div>
        ) : done === 'accepted' ? (
          <div className="space-y-4">
            <div className="flex items-start gap-2 rounded-xl border border-brand-500/25 bg-brand-500/10 p-4 text-[13px] text-brand-200">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>تم قبول الدعوة — أصبحت عضواً في «{info?.organization_name}».</span>
            </div>
            <Button className="w-full" onClick={() => { window.location.assign('/app'); }}>الانتقال إلى مساحة العمل</Button>
          </div>
        ) : done === 'declined' ? (
          <div className="space-y-4">
            <div className="flex items-start gap-2 rounded-xl border border-line bg-secondary/40 p-4 text-[13px] text-text-secondary">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>تم رفض الدعوة.</span>
            </div>
            <Link to="/" className="block text-center text-[12.5px] text-brand-300 underline">العودة للرئيسية</Link>
          </div>
        ) : error ? (
          <div className="space-y-4">
            <div className="flex items-start gap-2 rounded-xl border border-red-500/25 bg-red-500/10 p-4 text-[13px] text-red-300">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
            <Link to="/" className="block text-center text-[12.5px] text-brand-300 underline">العودة للرئيسية</Link>
          </div>
        ) : info && !info.valid ? (
          <div className="space-y-4">
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 p-4 text-[13px] text-amber-200">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {info.status === 'expired' ? 'انتهت صلاحية هذه الدعوة — اطلب دعوة جديدة من مسؤول الشركة.' : 'هذه الدعوة لم تعد صالحة.'}
              </span>
            </div>
            <Link to="/" className="block text-center text-[12.5px] text-brand-300 underline">العودة للرئيسية</Link>
          </div>
        ) : info ? (
          <div className="space-y-4">
            <p className="text-[13.5px] leading-7 text-text-main">
              دُعيت للانضمام إلى <strong>{info.organization_name}</strong> بصلاحية <strong>{ROLE_LABELS[info.role] || info.role}</strong>.
            </p>
            {info.email && (
              <p className="text-[12px] text-text-secondary">
                الدعوة موجهة إلى: <span dir="ltr" className="font-mono">{info.email}</span>
              </p>
            )}
            {authLoading ? (
              <div className="flex items-center gap-2 text-[12.5px] text-text-secondary"><Loader2 className="h-4 w-4 animate-spin" /> جارٍ التحقق من الجلسة…</div>
            ) : !user ? (
              <div className="space-y-3">
                <p className="rounded-xl border border-line bg-secondary/40 p-3.5 text-[12px] leading-6 text-text-secondary">
                  سجّل الدخول أو أنشئ حساباً بنفس البريد المدعو لقبول الدعوة.
                </p>
                <div className="flex gap-2">
                  <Link to="/login" className="flex-1"><Button className="w-full">تسجيل الدخول</Button></Link>
                  <Link to="/signup" className="flex-1"><Button variant="outline" className="w-full">حساب جديد</Button></Link>
                </div>
              </div>
            ) : emailMismatch ? (
              <div className="space-y-3">
                <p className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-3.5 text-[12px] leading-6 text-amber-200">
                  أنت مسجّل حالياً بـ <span dir="ltr" className="font-mono">{user.email}</span> — والدعوة موجهة إلى <span dir="ltr" className="font-mono">{info.email}</span>. سجّل الدخول بالبريد المدعو.
                </p>
                <Link to="/login" className="block"><Button variant="outline" className="w-full">تبديل الحساب</Button></Link>
              </div>
            ) : (
              <div className="flex gap-2">
                <Button className="flex-1" loading={busy} onClick={accept} icon={<CheckCircle2 className="h-4 w-4" />}>قبول الدعوة</Button>
                <Button variant="ghost" className="flex-1" disabled={busy} onClick={decline}>رفض</Button>
              </div>
            )}
          </div>
        ) : null}
      </Card>
    </div>
  );
}
