import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Home, RotateCcw } from 'lucide-react';

/* ============================================================
   Error Boundary عام — يمنع أي خطأ في العرض من إفراغ الصفحة
   (حادثة الهبوط: خطأ داخل مكوّن كان يترك #root فارغًا)
   ============================================================ */

const CRASH_KEY = 'zion:ui-crashes';

export type CrashEntry = {
  at: string;
  label: string;
  path: string;
  message: string;
  stack?: string;
  componentStack?: string;
};

/** آخر 5 أخطاء عرض في الجلسة — للمراجعة بعد وقوع الخطأ */
export function getRecentCrashes(): CrashEntry[] {
  try {
    const raw = sessionStorage.getItem(CRASH_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? (list as CrashEntry[]) : [];
  } catch {
    return [];
  }
}

function rememberCrash(entry: CrashEntry) {
  try {
    const list = getRecentCrashes();
    list.unshift(entry);
    sessionStorage.setItem(CRASH_KEY, JSON.stringify(list.slice(0, 5)));
  } catch {
    /* التخزين غير متاح (وضع خاص) — لا نُفشل الحدّ بسبب سجل تشخيصي */
  }
}

type Props = {
  children: ReactNode;
  /** اسم الموضع الذي يحمي هذا الحدّ (يظهر في السجلات) */
  label?: string;
  /** تغيّره = إعادة محاولة العرض تلقائيًا (مثلًا عند تغيير المسار) */
  resetKey?: string;
  /** واجهة بديلة مخصّصة — الافتراضية شاشة الخطأ العامة */
  fallback?: (error: Error, reset: () => void) => ReactNode;
  onError?: (error: Error, info: ErrorInfo) => void;
};

type State = { error: Error | null; path: string };

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, path: '' };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
      path: typeof window !== 'undefined' ? window.location.pathname + window.location.search : '',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.props.onError?.(error, info);
    rememberCrash({
      at: new Date().toISOString(),
      label: this.props.label ?? 'app',
      path: this.state.path,
      message: error.message,
      stack: error.stack?.slice(0, 2000),
      componentStack: info.componentStack?.slice(0, 4000) ?? undefined,
    });
    // يبقى مرئيًا في الكونسول ومنصات المراقبة
    console.error(`[ZION] لا يمكن عرض الواجهة (${this.props.label ?? 'app'})`, error, info.componentStack);
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.reset();
  }

  reset = () => this.setState({ error: null, path: '' });

  render() {
    const { error, path } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(error, this.reset);

    return (
      <div
        role="alert"
        dir="rtl"
        className="flex min-h-screen items-center justify-center bg-bg px-4 py-10"
      >
        <div className="w-full max-w-lg rounded-2xl border border-line bg-surface p-8 text-center shadow-[var(--shadow-md)]">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-line bg-surface-2 text-warning">
            <AlertTriangle className="h-7 w-7" />
          </div>

          <h1 className="mt-5 text-xl font-bold text-text-main">تعذّر عرض هذه الصفحة</h1>
          <p className="mt-2 text-[13.5px] leading-7 text-text-secondary">
            حدث خطأ غير متوقع أثناء العرض، ولم تفقد بياناتك. جرّب إعادة المحاولة، وإن تكرّر الخطأ
            فأعد تحميل الصفحة أو أبلغ الدعم مع التفاصيل التقنية أدناه.
          </p>

          <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={this.reset}
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-[13px] font-semibold text-white transition hover:bg-primary-hover"
            >
              <RotateCcw className="h-4 w-4" />
              إعادة المحاولة
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 rounded-xl border border-line bg-surface px-4 py-2.5 text-[13px] font-semibold text-text-secondary transition hover:bg-surface-2 hover:text-text-main"
            >
              إعادة تحميل الصفحة
            </button>
            <a
              href="/"
              className="inline-flex items-center gap-2 rounded-xl border border-line bg-surface px-4 py-2.5 text-[13px] font-semibold text-text-secondary transition hover:bg-surface-2 hover:text-text-main"
            >
              <Home className="h-4 w-4" />
              الرئيسية
            </a>
          </div>

          <details className="mt-6 text-right">
            <summary className="cursor-pointer text-[12px] font-semibold text-text-muted hover:text-text-secondary">
              التفاصيل التقنية
            </summary>
            <div className="mt-2 space-y-1 rounded-xl border border-line bg-surface-2 p-3 text-[11.5px] leading-6 text-text-muted">
              <p className="font-mono break-words" dir="ltr">
                {error.message || 'Unknown error'}
              </p>
              {path && (
                <p className="font-mono break-words" dir="ltr">
                  {path}
                </p>
              )}
              <p>
                الموضع: <span className="font-mono" dir="ltr">{this.props.label ?? 'app'}</span>
              </p>
            </div>
          </details>
        </div>
      </div>
    );
  }
}
