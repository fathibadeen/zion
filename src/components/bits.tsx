import { AlertTriangle, ArrowDownRight, ArrowUpRight, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../lib/utils';
import { Badge, Button, Card } from './ui';

/* --------------------------------- KPI Card -------------------------------- */
export function KpiCard({ title, value, sub, icon, delta, spark, tone = 'brand' }: {
  title: string;
  value: string;
  sub?: string;
  icon?: ReactNode;
  delta?: number | null;
  spark?: ReactNode;
  tone?: 'brand' | 'teal' | 'amber' | 'slate';
}) {
  const tones = {
    brand: 'text-primary bg-accent-soft border-line',
    teal: 'text-accent bg-accent-soft border-line',
    amber: 'text-warning bg-warning/10 border-line',
    slate: 'text-text-secondary bg-secondary border-line',
  } as const;
  return (
    <Card className="relative overflow-hidden p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-[12px] font-medium text-text-muted">{title}</p>
          <p className="mt-1.5 font-mono text-2xl font-semibold tracking-tight text-text-main">{value}</p>
          <div className="mt-1 flex items-center gap-2">
            {delta != null && delta !== 0 && (
              <span className={cn('inline-flex items-center gap-0.5 text-[11px] font-medium', delta > 0 ? 'text-brand-400' : 'text-red-400')}>
                {delta > 0 ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
                {Math.abs(delta).toFixed(0)}%
              </span>
            )}
            {sub && <span className="truncate text-[11px] text-text-secondary">{sub}</span>}
          </div>
        </div>
        {icon && <div className={cn('rounded-xl border p-2.5', tones[tone])}>{icon}</div>}
      </div>
      {spark && <div className="mt-2 -mb-1">{spark}</div>}
    </Card>
  );
}

/* ------------------------------ Status badges ------------------------------ */
const CALL_STATUS: Record<string, { label: string; tone: 'brand' | 'slate' | 'teal' | 'amber' | 'red' }> = {
  active: { label: 'نشطة', tone: 'brand' },
  completed: { label: 'مكتملة', tone: 'teal' },
  transferred: { label: 'محوّلة لموظف', tone: 'sky' as 'teal' },
  abandoned: { label: 'مهجورة', tone: 'amber' },
  failed: { label: 'فاشلة', tone: 'red' },
  queued: { label: 'بالانتظار', tone: 'slate' },
  ringing: { label: 'رنين', tone: 'slate' },
};

export function CallStatusBadge({ status }: { status: string }) {
  const conf = CALL_STATUS[status] || { label: status, tone: 'slate' as const };
  return (
    <Badge tone={conf.tone}>
      {status === 'active' && <span className="pulse-dot h-1.5 w-1.5 rounded-full bg-brand-400" />}
      {conf.label}
    </Badge>
  );
}

const OUTCOMES: Record<string, { label: string; tone: 'brand' | 'teal' | 'amber' | 'red' | 'slate' }> = {
  resolved: { label: 'حل ذاتي', tone: 'brand' },
  transferred: { label: 'تحويل لموظف', tone: 'teal' },
  answered: { label: 'تم الرد', tone: 'teal' },
  abandoned: { label: 'مهجورة', tone: 'amber' },
  failed: { label: 'فشل', tone: 'red' },
  escalated: { label: 'تصعيد', tone: 'amber' },
};

export function OutcomeBadge({ outcome }: { outcome: string | null }) {
  if (!outcome) return <span className="text-xs text-text-secondary">—</span>;
  const conf = OUTCOMES[outcome] || { label: outcome, tone: 'slate' as const };
  return <Badge tone={conf.tone}>{conf.label}</Badge>;
}

export function SpeakerBadge({ speaker }: { speaker: string }) {
  if (speaker === 'agent') return <Badge tone="brand">الوكيل</Badge>;
  if (speaker === 'caller') return <Badge tone="slate">المتصل</Badge>;
  return <Badge tone="sky">النظام</Badge>;
}

/* -------------------------------- Engine pill ------------------------------ */
export function EngineModePill({ mode, compact }: { mode: string | null | undefined; compact?: boolean }) {
  const isProduction = mode === 'production';
  const isPartial = mode === 'partial';
  return (
    <span className={cn(
      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium',
      isProduction ? 'border-brand-500/30 bg-brand-500/10 text-brand-300' : isPartial ? 'border-sky-500/30 bg-sky-500/10 text-sky-300' : 'border-amber-500/25 bg-amber-500/10 text-amber-300'
    )}>
      <span className={cn('h-1.5 w-1.5 rounded-full', isProduction ? 'bg-brand-400 pulse-dot' : isPartial ? 'bg-sky-400 pulse-dot' : 'bg-amber-400 pulse-dot')} />
      {isProduction ? 'المحرك متصل فعلياً بالمزودين' : isPartial ? (compact ? 'اتصال جزئي' : 'اتصال جزئي — بعض المزودين غير مهيّأ') : (compact ? 'وضع المحاكاة' : 'وضع المحاكاة — بدون مفاتيح مزودين')}
    </span>
  );
}

/* --------------------------------- Waveform -------------------------------- */
export function Waveform({ active, bars = 28, className }: { active: boolean; bars?: number; className?: string }) {
  return (
    <div dir="ltr" className={cn('flex h-8 items-center gap-[3px]', className)}>
      {Array.from({ length: bars }).map((_, i) => {
        const seed = (i * 37) % 11;
        const height = 22 + seed * 6;
        return (
          <span
            key={i}
            className={cn('w-[3px] rounded-full', active ? 'wave-bar bg-gradient-to-t from-brand-600 to-glow-400' : 'bg-white/10')}
            style={{ height: active ? height : 10, animationDelay: `${(i % 9) * 0.09}s` }}
          />
        );
      })}
    </div>
  );
}

/* -------------------------------- Error state ------------------------------ */
export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-red-500/20 bg-red-500/[0.04] px-6 py-10 text-center">
      <AlertTriangle className="h-8 w-8 text-red-400" />
      <div>
        <p className="text-sm font-semibold text-red-300">حدث خطأ</p>
        <p className="mt-1 max-w-md text-[13px] leading-6 text-red-200/70">{message}</p>
      </div>
      {onRetry && (
        <Button variant="outline" size="sm" icon={<RefreshCw className="h-4 w-4" />} onClick={onRetry}>
          إعادة المحاولة
        </Button>
      )}
    </div>
  );
}

/* -------------------------------- Page header ------------------------------ */
export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-text-main sm:text-2xl">{title}</h1>
        {description && <p className="mt-1 max-w-2xl text-[13px] leading-6 text-text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/* --------------------------------- Avatar ---------------------------------- */
export function Avatar({ name, size = 36 }: { name: string | null | undefined; size?: number }) {
  const initials = (name || 'م')
    .split(' ')
    .slice(0, 2)
    .map((p) => p[0])
    .join('')
    .replace(/[a-zA-Z]/g, (c) => c.toUpperCase());
  return (
    <div
      className="flex shrink-0 items-center justify-center rounded-full border border-line bg-gradient-to-br from-ink-600 to-ink-800 font-semibold text-brand-300"
      style={{ width: size, height: size, fontSize: size * 0.36 }}
    >
      {initials || 'ص'}
    </div>
  );
}
