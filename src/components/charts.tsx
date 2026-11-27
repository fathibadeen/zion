import { useMemo, useState } from 'react';
import { cn } from '../lib/utils';
import { fmtCompact } from '../lib/format';

/* ------------------------------ BarChart (CSS) ----------------------------- */
export interface BarDatum {
  label: string;
  value: number;
  highlight?: number;
}

export function BarChart({ data, height = 170, format = fmtCompact }: { data: BarDatum[]; height?: number; format?: (v: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(...data.map((d) => d.value), 1);
  if (!data.length) return <div className="py-10 text-center text-xs text-text-secondary">لا توجد بيانات</div>;
  return (
    <div dir="ltr">
      <div className="relative flex items-end gap-[3px]" style={{ height }} onMouseLeave={() => setHover(null)}>
        {data.map((d, i) => {
          const h = Math.max(2, (d.value / max) * (height - 26));
          const highlightH = d.highlight ? Math.max(2, (d.highlight / max) * (height - 26)) : 0;
          return (
            <div
              key={d.label + i}
              className="group relative flex h-full flex-1 cursor-default flex-col justify-end"
              onMouseEnter={() => setHover(i)}
            >
              {hover === i && (
                <div className="absolute -top-1 left-1/2 z-10 -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-lg border border-line-strong bg-surface px-2.5 py-1 text-[11px] text-text-main shadow-[var(--shadow-md)]">
                  <span className="font-mono font-semibold text-brand-300">{format(d.value)}</span>
                  {d.highlight ? <span className="text-glow-300"> · تحويل {d.highlight}</span> : null}
                </div>
              )}
              <div className="relative w-full" style={{ height: h }}>
                <div className="absolute inset-0 rounded-t-[5px] bg-gradient-to-t from-brand-600/70 to-brand-400/90 transition-opacity group-hover:opacity-80" style={{ opacity: hover === null || hover === i ? 1 : 0.45 }} />
                {highlightH > 0 && <div className="absolute bottom-0 left-0 w-full rounded-t-[5px] bg-glow-400/80" style={{ height: (highlightH / h) * 100 + '%' }} />}
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-1.5 flex gap-[3px]">
        {data.map((d, i) => (
          <div key={d.label + i} className="flex-1 text-center text-[9px] text-text-secondary">
            {i % Math.ceil(data.length / 7) === 0 ? d.label : ''}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------- AreaChart (SVG) --------------------------- */
export function AreaChart({ data, height = 64, tone = 'brand' }: { data: { label: string; value: number }[]; height?: number; tone?: 'brand' | 'teal' }) {
  const points = useMemo(() => {
    if (data.length < 2) return [];
    const max = Math.max(...data.map((d) => d.value), 1);
    return data.map((d, i) => ({ x: (i / (data.length - 1)) * 100, y: 40 - (d.value / max) * 34 }));
  }, [data]);
  if (points.length < 2) return <div style={{ height }} className="rounded-lg bg-secondary/40" />;
  const path = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
  const area = `${path} L100,40 L0,40 Z`;
  const color = tone === 'brand' ? '#10B981' : '#2DD4BF';
  return (
    <div dir="ltr" style={{ height }}>
      <svg viewBox="0 0 100 40" preserveAspectRatio="none" className="h-full w-full overflow-visible">
        <defs>
          <linearGradient id={`grad-${tone}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.35" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={area} fill={`url(#grad-${tone})`} />
        <path d={path} fill="none" stroke={color} strokeWidth="1.4" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
        <circle cx={points[points.length - 1].x} cy={points[points.length - 1].y} r="1.6" fill={color} vectorEffect="non-scaling-stroke" />
      </svg>
    </div>
  );
}

/* -------------------------------- DonutChart ------------------------------- */
export function DonutChart({ data, size = 150, centerLabel, centerValue }: { data: { label: string; value: number; color: string }[]; size?: number; centerLabel?: string; centerValue?: string }) {
  const total = data.reduce((s, d) => s + d.value, 0);
  let offset = 0;
  const radius = 15.9155;
  return (
    <div className="flex flex-wrap items-center justify-center gap-6">
      <div className="relative" style={{ width: size, height: size }}>
        <svg viewBox="0 0 42 42" className="h-full w-full -rotate-90">
          <circle cx="21" cy="21" r={radius} fill="none" stroke="rgba(255,255,255,0.04)" strokeWidth="5" />
          {total > 0 &&
            data.map((d) => {
              const fraction = d.value / total;
              const dash = fraction * 100;
              const el = (
                <circle
                  key={d.label}
                  cx="21"
                  cy="21"
                  r={radius}
                  fill="none"
                  stroke={d.color}
                  strokeWidth="5"
                  strokeDasharray={`${dash} ${100 - dash}`}
                  strokeDashoffset={-offset}
                  className="transition-all duration-700"
                />
              );
              offset += dash;
              return el;
            })}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className="font-mono text-xl font-semibold text-text-main">{centerValue ?? total}</span>
          <span className="text-[10px] text-text-secondary">{centerLabel ?? 'إجمالي'}</span>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        {data.map((d) => (
          <div key={d.label} className="flex items-center gap-2 text-xs">
            <span className="h-2.5 w-2.5 rounded-[4px]" style={{ background: d.color }} />
            <span className="text-text-main">{d.label}</span>
            <span className="font-mono text-text-secondary">{fmtCompact(d.value)}</span>
            <span className="text-[10px] text-text-secondary">{total ? `${Math.round((d.value / total) * 100)}%` : '0%'}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------ HorizontalBars ----------------------------- */
export function HorizontalBars({ data, format = (v: number) => fmtCompact(v) }: { data: { label: string; value: number; tone?: string; hint?: string }[]; format?: (v: number) => string }) {
  const max = Math.max(...data.map((d) => d.value), 1);
  return (
    <div className="flex flex-col gap-3.5">
      {data.map((d) => (
        <div key={d.label}>
          <div className="mb-1 flex items-center justify-between text-xs">
            <span className="text-text-main">{d.label}</span>
            <span className="font-mono text-text-main">{format(d.value)}{d.hint ? <span className="ms-1.5 text-[10px] text-text-secondary">{d.hint}</span> : null}</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary/70">
            <div
              className={cn('h-full rounded-full transition-all duration-700', d.tone || 'bg-gradient-to-l from-brand-500 to-glow-400')}
              style={{ width: `${Math.max(2, (d.value / max) * 100)}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

/* -------------------------------- Sparkline -------------------------------- */
export function Sparkline({ data, tone = 'brand' }: { data: number[]; tone?: 'brand' | 'teal' | 'amber' }) {
  if (data.length < 2) return null;
  const max = Math.max(...data, 1);
  const points = data.map((v, i) => `${(i / (data.length - 1)) * 100},${30 - (v / max) * 26}`).join(' ');
  const color = tone === 'brand' ? 'var(--chart-1)' : tone === 'teal' ? 'var(--chart-4)' : 'var(--chart-3)';
  return (
    <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="h-8 w-full">
      <polyline points={points} fill="none" stroke={color} strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" opacity="0.9" />
    </svg>
  );
}
