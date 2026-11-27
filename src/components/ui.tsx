import { AnimatePresence, motion } from 'framer-motion';
import { Loader2, X } from 'lucide-react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';
import { cn } from '../lib/utils';

/* ---------------------------------- Button --------------------------------- */
type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
type ButtonSize = 'sm' | 'md' | 'lg';

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-primary text-text-main hover:bg-primary-hover shadow-[0_6px_20px_-8px_var(--primary)] font-semibold',
  secondary: 'bg-ink-700 text-text-main hover:bg-ink-600 border border-white/5',
  outline: 'border border-brand-500/40 text-brand-300 hover:bg-brand-500/10',
  ghost: 'text-text-main hover:text-text-main hover:bg-white/5',
  danger: 'bg-red-500/90 text-text-main hover:bg-red-500',
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-xs rounded-lg gap-1.5',
  md: 'h-10 px-4 text-sm rounded-xl gap-2',
  lg: 'h-12 px-6 text-base rounded-xl gap-2',
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
}

export function Button({ variant = 'primary', size = 'md', loading, icon, className, children, disabled, ...rest }: ButtonProps) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={cn(
        'inline-flex select-none items-center justify-center whitespace-nowrap transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-400/60 disabled:cursor-not-allowed disabled:opacity-50 active:scale-[0.98]',
        BUTTON_VARIANTS[variant],
        BUTTON_SIZES[size],
        className
      )}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}

/* ----------------------------------- Card ---------------------------------- */
export function Card({ className, children, ...rest }: { className?: string; children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className={cn('rounded-2xl border border-line bg-surface shadow-[var(--shadow-sm)]', className)}>
      {children}
    </div>
  );
}

export function CardHeader({ title, subtitle, action, icon }: { title: string; subtitle?: string; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-line/60 px-5 py-4">
      <div className="flex items-start gap-3">
        {icon && <div className="mt-0.5 rounded-xl bg-brand-500/10 p-2 text-brand-400">{icon}</div>}
        <div>
          <h3 className="text-[15px] font-semibold text-text-main">{title}</h3>
          {subtitle && <p className="mt-0.5 text-xs leading-5 text-text-muted">{subtitle}</p>}
        </div>
      </div>
      {action}
    </div>
  );
}

/* ---------------------------------- Badge ---------------------------------- */
const BADGE_TONES: Record<string, string> = {
  brand: 'bg-brand-500/12 text-brand-300 border-brand-500/25',
  slate: 'bg-white/5 text-text-main border-white/10',
  amber: 'bg-amber-500/10 text-amber-300 border-amber-500/25',
  red: 'bg-red-500/10 text-red-300 border-red-500/25',
  teal: 'bg-glow-500/10 text-glow-300 border-glow-500/25',
  sky: 'bg-sky-500/10 text-sky-300 border-sky-500/25',
};

export function Badge({ tone = 'slate', className, children }: { tone?: keyof typeof BADGE_TONES; className?: string; children: ReactNode }) {
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium leading-5', BADGE_TONES[tone], className)}>
      {children}
    </span>
  );
}

/* ---------------------------------- Inputs --------------------------------- */
const FIELD_BASE =
  'w-full rounded-xl border border-line-strong bg-surface px-3.5 text-sm text-text-main placeholder:text-text-muted transition-colors focus:border-primary/70 focus:outline-none focus:ring-2 focus:ring-[var(--ring)] disabled:opacity-60';

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={cn(FIELD_BASE, 'h-10', className)} />;
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...rest} className={cn(FIELD_BASE, 'min-h-[92px] py-2.5 leading-7', className)} />;
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className="relative">
      <select {...rest} className={cn(FIELD_BASE, 'h-10 appearance-none pe-8', className)}>
        {children}
      </select>
      <svg className="pointer-events-none absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-secondary" viewBox="0 0 20 20" fill="currentColor">
        <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.06l3.71-3.83a.75.75 0 111.08 1.04l-4.25 4.39a.75.75 0 01-1.08 0L5.21 8.27a.75.75 0 01.02-1.06z" clipRule="evenodd" />
      </svg>
    </div>
  );
}

export function Field({ label, hint, error, children, required }: { label: string; hint?: string; error?: string; children: ReactNode; required?: boolean }) {
  return (
    <label className="block">
      <span className="mb-1.5 flex items-center gap-1 text-[13px] font-medium text-text-main">
        {label}
        {required && <span className="text-brand-400">*</span>}
      </span>
      {children}
      {hint && !error && <span className="mt-1.5 block text-[11px] leading-4 text-text-secondary">{hint}</span>}
      {error && <span className="mt-1.5 block text-[11px] leading-4 text-red-400">{error}</span>}
    </label>
  );
}

/* ---------------------------------- Switch --------------------------------- */
export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors duration-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-400/60 disabled:opacity-40',
        checked ? 'border-brand-500/60 bg-brand-500/80' : 'border-white/10 bg-ink-700'
      )}
    >
      <span
        className={cn(
          'absolute h-4.5 w-4.5 rounded-full bg-white shadow transition-all duration-300',
          checked ? 'start-[1.55rem]' : 'start-[0.2rem]'
        )}
        style={{ height: 18, width: 18 }}
      />
    </button>
  );
}

/* ---------------------------------- Modal ---------------------------------- */
export function Modal({ open, onClose, title, subtitle, children, footer, wide }: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex items-end justify-center bg-ink-950/80 p-0 backdrop-blur-sm sm:items-center sm:p-6"
          onClick={onClose}
        >
          <motion.div
            initial={{ opacity: 0, y: 24, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 16, scale: 0.98 }}
            transition={{ type: 'spring', damping: 26, stiffness: 320 }}
            onClick={(e) => e.stopPropagation()}
            className={cn(
              'flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-surface shadow-[var(--shadow-lg)] sm:rounded-2xl',
              wide ? 'sm:max-w-3xl' : 'sm:max-w-lg'
            )}
          >
            <div className="flex items-start justify-between gap-3 border-b border-line/70 px-5 py-4">
              <div>
                <h3 className="text-base font-semibold text-text-main">{title}</h3>
                {subtitle && <p className="mt-0.5 text-xs text-text-muted">{subtitle}</p>}
              </div>
              <button onClick={onClose} className="rounded-lg p-1.5 text-text-muted transition hover:bg-white/5 hover:text-text-main">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
            {footer && <div className="flex items-center justify-end gap-2 border-t border-line/70 bg-surface-2 px-5 py-3.5">{footer}</div>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/* ----------------------------------- Tabs ---------------------------------- */
export function Tabs<T extends string>({ tabs, active, onChange }: { tabs: { id: T; label: string; icon?: ReactNode }[]; active: T; onChange: (id: T) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1 rounded-xl border border-line/70 bg-secondary/70 p-1">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          onClick={() => onChange(tab.id)}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium transition',
            active === tab.id ? 'bg-brand-500/15 text-brand-300' : 'text-text-muted hover:bg-white/5 hover:text-text-main'
          )}
        >
          {tab.icon}
          {tab.label}
        </button>
      ))}
    </div>
  );
}

/* --------------------------------- Feedback -------------------------------- */
export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn('h-5 w-5 animate-spin text-brand-400', className)} />;
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-lg bg-secondary/70', className)} />;
}

export function EmptyState({ icon, title, description, action }: { icon?: ReactNode; title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
      {icon && <div className="rounded-2xl border border-line/70 bg-ink-800/80 p-4 text-text-muted">{icon}</div>}
      <div>
        <p className="text-[15px] font-semibold text-text-main">{title}</p>
        {description && <p className="mt-1 max-w-sm text-[13px] leading-6 text-text-secondary">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function ProgressBar({ value, tone = 'brand' }: { value: number; tone?: 'brand' | 'teal' | 'amber' }) {
  const colors = { brand: 'bg-brand-500', teal: 'bg-glow-500', amber: 'bg-amber-500' } as const;
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
      <div className={cn('h-full rounded-full transition-all duration-700', colors[tone])} style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
    </div>
  );
}
