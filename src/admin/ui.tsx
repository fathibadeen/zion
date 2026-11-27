import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, ChevronLeft, ChevronRight, Loader2, RefreshCw, X } from 'lucide-react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';
import { cn } from '../lib/utils';

/* ----------------- لوحة الإدارة: هوية فاتحة مع شريط جانبي داكن ----------------- */

export function ACard({ className, children, ...rest }: { className?: string; children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className={cn('rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.06)]', className)}>
      {children}
    </div>
  );
}

export function ACardHeader({ title, subtitle, action, icon }: { title: string; subtitle?: string; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
      <div className="flex items-start gap-3">
        {icon && <div className="mt-0.5 rounded-xl bg-emerald-50 p-2 text-emerald-600">{icon}</div>}
        <div>
          <h3 className="text-[14.5px] font-semibold text-slate-900">{title}</h3>
          {subtitle && <p className="mt-0.5 text-[11.5px] leading-5 text-slate-500">{subtitle}</p>}
        </div>
      </div>
      {action}
    </div>
  );
}

const A_VARIANTS: Record<string, string> = {
  primary: 'bg-emerald-600 text-white hover:bg-emerald-500 shadow-sm font-semibold',
  secondary: 'bg-slate-900 text-white hover:bg-slate-800',
  outline: 'border border-emerald-600/40 text-emerald-700 hover:bg-emerald-50',
  ghost: 'text-slate-600 hover:text-slate-900 hover:bg-slate-100',
  danger: 'bg-red-600 text-white hover:bg-red-500',
};

export function AButton({ variant = 'primary', size = 'md', loading, icon, className, children, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: 'sm' | 'md' | 'lg'; loading?: boolean; icon?: ReactNode }) {
  const sizes = { sm: 'h-8 px-3 text-xs rounded-lg gap-1.5', md: 'h-9.5 px-4 text-[13px] rounded-xl gap-2', lg: 'h-11 px-5 text-sm rounded-xl gap-2' };
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      style={{ height: size === 'md' ? 38 : size === 'sm' ? 32 : 44 }}
      className={cn('inline-flex select-none items-center justify-center whitespace-nowrap transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 disabled:cursor-not-allowed disabled:opacity-50 active:scale-[0.98]', A_VARIANTS[variant] || A_VARIANTS.primary, sizes[size], className)}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}

const A_TONES: Record<string, string> = {
  emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  teal: 'bg-teal-50 text-teal-700 border-teal-200',
  slate: 'bg-slate-100 text-slate-600 border-slate-200',
  amber: 'bg-amber-50 text-amber-700 border-amber-200',
  red: 'bg-red-50 text-red-700 border-red-200',
  sky: 'bg-sky-50 text-sky-700 border-sky-200',
  violet: 'bg-violet-50 text-violet-700 border-violet-200',
};

export function ABadge({ tone = 'slate', children, className }: { tone?: keyof typeof A_TONES; children: ReactNode; className?: string }) {
  return <span className={cn('inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium leading-5', A_TONES[tone], className)}>{children}</span>;
}

const A_FIELD = 'w-full rounded-xl border border-slate-200 bg-white px-3.5 text-[13px] text-slate-900 placeholder:text-slate-400 transition focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:bg-slate-50 disabled:text-slate-500';

export function AInput({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={cn(A_FIELD, 'h-10', className)} />;
}

export function ATextarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={cn(A_FIELD, 'min-h-[90px] py-2.5 leading-7', className)} />;
}

export function ASelect({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className="relative">
      <select {...rest} className={cn(A_FIELD, 'h-10 appearance-none pe-8', className)}>{children}</select>
      <svg className="pointer-events-none absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" viewBox="0 0 20 20" fill="currentColor">
        <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.06l3.71-3.83a.75.75 0 111.08 1.04l-4.25 4.39a.75.75 0 01-1.08 0L5.21 8.27a.75.75 0 01.02-1.06z" clipRule="evenodd" />
      </svg>
    </div>
  );
}

export function AField({ label, hint, error, children, required }: { label: string; hint?: string; error?: string; children: ReactNode; required?: boolean }) {
  return (
    <label className="block">
      <span className="mb-1.5 flex items-center gap-1 text-[12.5px] font-medium text-slate-700">{label}{required && <span className="text-emerald-600">*</span>}</span>
      {children}
      {hint && !error && <span className="mt-1 block text-[11px] text-slate-400">{hint}</span>}
      {error && <span className="mt-1 block text-[11px] text-red-600">{error}</span>}
    </label>
  );
}

export function ASwitch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn('relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 disabled:opacity-40', checked ? 'bg-emerald-600' : 'bg-slate-300')}>
      <span className={cn('absolute h-[18px] w-[18px] rounded-full bg-white shadow transition-all', checked ? 'start-[22px]' : 'start-[3px]')} />
    </button>
  );
}

export function AModal({ open, onClose, title, subtitle, children, footer, wide }: { open: boolean; onClose: () => void; title: string; subtitle?: string; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-0 backdrop-blur-sm sm:items-center sm:p-6" onClick={onClose}>
          <motion.div initial={{ opacity: 0, y: 24, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 16, scale: 0.98 }}
            transition={{ type: 'spring', damping: 26, stiffness: 320 }} onClick={(e) => e.stopPropagation()}
            className={cn('flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-2xl border border-slate-200 bg-white shadow-2xl sm:rounded-2xl', wide ? 'sm:max-w-3xl' : 'sm:max-w-lg')}>
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
              <div><h3 className="text-[15.5px] font-semibold text-slate-900">{title}</h3>{subtitle && <p className="mt-0.5 text-[12px] text-slate-500">{subtitle}</p>}</div>
              <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"><X className="h-5 w-5" /></button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
            {footer && <div className="flex items-center justify-end gap-2 border-t border-slate-100 bg-slate-50 px-5 py-3">{footer}</div>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function ASkeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-lg bg-slate-100', className)} />;
}

export function ASpinner({ className }: { className?: string }) {
  return <Loader2 className={cn('h-5 w-5 animate-spin text-emerald-600', className)} />;
}

export function AEmpty({ icon, title, description, action }: { icon?: ReactNode; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2.5 px-6 py-12 text-center">
      {icon && <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5 text-slate-400">{icon}</div>}
      <p className="text-[14px] font-semibold text-slate-700">{title}</p>
      {description && <p className="max-w-sm text-[12.5px] leading-6 text-slate-500">{description}</p>}
      {action}
    </div>
  );
}

export function AError({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-red-200 bg-red-50 px-6 py-9 text-center">
      <AlertTriangle className="h-7 w-7 text-red-500" />
      <p className="text-[13.5px] font-semibold text-red-700">حدث خطأ</p>
      <p className="max-w-md text-[12.5px] leading-6 text-red-600/80">{message}</p>
      {onRetry && <AButton variant="outline" size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={onRetry}>إعادة المحاولة</AButton>}
    </div>
  );
}

export function APagination({ page, total, limit, onPage }: { page: number; total: number; limit: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / limit));
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-center gap-2 border-t border-slate-100 px-4 py-3">
      <AButton variant="secondary" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)} icon={<ChevronRight className="h-3.5 w-3.5" />} aria-label="السابق" />
      <span className="px-2 font-mono text-[12px] text-slate-500">{page} / {pages} — {total} سجل</span>
      <AButton variant="secondary" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)} icon={<ChevronLeft className="h-3.5 w-3.5" />} aria-label="التالي" />
    </div>
  );
}

export function AKpi({ title, value, sub, icon, tone = 'emerald', delta }: { title: string; value: string; sub?: string; icon?: ReactNode; tone?: 'emerald' | 'teal' | 'amber' | 'slate' | 'violet'; delta?: number | null }) {
  const tones = {
    emerald: 'bg-emerald-50 text-emerald-600 border-emerald-100',
    teal: 'bg-teal-50 text-teal-600 border-teal-100',
    amber: 'bg-amber-50 text-amber-600 border-amber-100',
    slate: 'bg-slate-100 text-slate-500 border-slate-200',
    violet: 'bg-violet-50 text-violet-600 border-violet-100',
  } as const;
  return (
    <ACard className="p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-[11.5px] font-medium text-slate-500">{title}</p>
          <p className="mt-1 font-mono text-[22px] font-bold tracking-tight text-slate-900">{value}</p>
          <div className="mt-0.5 flex items-center gap-1.5">
            {delta != null && delta !== 0 && (
              <span className={cn('text-[10.5px] font-semibold', delta > 0 ? 'text-emerald-600' : 'text-red-500')}>
                {delta > 0 ? '▲' : '▼'} {Math.abs(delta).toFixed(0)}%
              </span>
            )}
            {sub && <span className="truncate text-[10.5px] text-slate-400">{sub}</span>}
          </div>
        </div>
        {icon && <div className={cn('rounded-xl border p-2.5', tones[tone])}>{icon}</div>}
      </div>
    </ACard>
  );
}

export function APageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-[20px] font-bold tracking-tight text-slate-900 sm:text-[22px]">{title}</h1>
        {description && <p className="mt-1 max-w-3xl text-[12.5px] leading-6 text-slate-500">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function ATable({ head, children, minWidth = 800 }: { head: string[]; children: ReactNode; minWidth?: number }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]" style={{ minWidth }}>
        <thead>
          <tr className="border-b border-slate-100 text-[11px] uppercase tracking-wide text-slate-400">
            {head.map((h) => <th key={h} className="px-4 py-2.5 text-start font-semibold">{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-50">{children}</tbody>
      </table>
    </div>
  );
}

/* ------------------------------ رسوم فاتحة ------------------------------ */
export function LightBarChart({ data, height = 160, format }: { data: { label: string; value: number; sub?: number }[]; height?: number; format?: (v: number) => string }) {
  const max = Math.max(...data.map((d) => d.value), 1);
  if (!data.length) return <p className="py-8 text-center text-[12px] text-slate-400">لا توجد بيانات</p>;
  return (
    <div dir="ltr">
      <div className="flex items-end gap-[3px]" style={{ height }}>
        {data.map((d, i) => (
          <div key={i} className="group relative flex h-full flex-1 flex-col justify-end">
            <div className="absolute inset-x-0 -top-1 hidden justify-center group-hover:flex">
              <span className="whitespace-nowrap rounded-md bg-slate-900 px-2 py-0.5 text-[10px] text-white shadow">{format ? format(d.value) : d.value}{d.sub != null ? ` / ${d.sub}` : ''}</span>
            </div>
            <div className="w-full rounded-t-[4px] bg-gradient-to-t from-emerald-600/80 to-teal-400/90 transition group-hover:opacity-75" style={{ height: Math.max(2, (d.value / max) * (height - 18)) }} />
          </div>
        ))}
      </div>
      <div className="mt-1.5 flex gap-[3px]">
        {data.map((d, i) => (
          <div key={i} className="flex-1 text-center text-[9px] text-slate-400">{i % Math.ceil(data.length / 7) === 0 ? d.label : ''}</div>
        ))}
      </div>
    </div>
  );
}

export function LightDonut({ data, size = 140, centerValue, centerLabel }: { data: { label: string; value: number; color: string }[]; size?: number; centerValue?: string; centerLabel?: string }) {
  const total = data.reduce((s, d) => s + d.value, 0);
  let offset = 0;
  const radius = 15.9155;
  return (
    <div className="flex flex-wrap items-center justify-center gap-5">
      <div className="relative" style={{ width: size, height: size }}>
        <svg viewBox="0 0 42 42" className="h-full w-full -rotate-90">
          <circle cx="21" cy="21" r={radius} fill="none" stroke="#F1F5F9" strokeWidth="5" />
          {total > 0 && data.map((d) => {
            const dash = (d.value / total) * 100;
            const el = <circle key={d.label} cx="21" cy="21" r={radius} fill="none" stroke={d.color} strokeWidth="5" strokeDasharray={`${dash} ${100 - dash}`} strokeDashoffset={-offset} />;
            offset += dash;
            return el;
          })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="font-mono text-lg font-bold text-slate-900">{centerValue ?? total}</span>
          <span className="text-[10px] text-slate-400">{centerLabel ?? 'إجمالي'}</span>
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        {data.map((d) => (
          <div key={d.label} className="flex items-center gap-2 text-[11.5px]">
            <span className="h-2.5 w-2.5 rounded-[4px]" style={{ background: d.color }} />
            <span className="text-slate-600">{d.label}</span>
            <span className="font-mono text-slate-800">{d.value}</span>
            <span className="text-[10px] text-slate-400">{total ? `${Math.round((d.value / total) * 100)}%` : '0%'}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function LightHBars({ data, format }: { data: { label: string; value: number; hint?: string }[]; format?: (v: number) => string }) {
  const max = Math.max(...data.map((d) => d.value), 1);
  return (
    <div className="space-y-3">
      {data.map((d) => (
        <div key={d.label}>
          <div className="mb-1 flex items-center justify-between text-[12px]">
            <span className="text-slate-600">{d.label}</span>
            <span className="font-mono text-slate-800">{format ? format(d.value) : d.value}{d.hint && <span className="ms-1.5 text-[10px] text-slate-400">{d.hint}</span>}</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
            <div className="h-full rounded-full bg-gradient-to-l from-emerald-600 to-teal-400" style={{ width: `${Math.max(2, (d.value / max) * 100)}%` }} />
          </div>
        </div>
      ))}
      {data.length === 0 && <p className="py-6 text-center text-[12px] text-slate-400">لا توجد بيانات</p>}
    </div>
  );
}

export function LightArea({ data, height = 56 }: { data: number[]; height?: number }) {
  if (data.length < 2) return <div style={{ height }} className="rounded-lg bg-slate-50" />;
  const max = Math.max(...data, 1);
  const points = data.map((v, i) => `${(i / (data.length - 1)) * 100},${34 - (v / max) * 30}`).join(' ');
  return (
    <div dir="ltr" style={{ height }}>
      <svg viewBox="0 0 100 38" preserveAspectRatio="none" className="h-full w-full overflow-visible">
        <defs><linearGradient id="agrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#059669" stopOpacity="0.25" /><stop offset="100%" stopColor="#059669" stopOpacity="0" /></linearGradient></defs>
        <polygon points={`0,38 ${points} 100,38`} fill="url(#agrad)" />
        <polyline points={points} fill="none" stroke="#059669" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
      </svg>
    </div>
  );
}
