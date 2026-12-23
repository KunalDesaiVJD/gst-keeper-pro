import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

type Tone = 'ok' | 'warn' | 'error' | 'neutral';

const TONE_TEXT: Record<Tone, string> = {
  ok: 'text-success-strong',
  warn: 'text-foreground',
  error: 'text-destructive-strong',
  neutral: 'text-foreground',
};
const TONE_ICON: Record<Tone, string> = {
  ok: 'bg-success/10 text-success-strong',
  warn: 'bg-warning/15 text-amber-700 dark:text-amber-300',
  error: 'bg-destructive/10 text-destructive-strong',
  neutral: 'bg-primary/[0.08] text-primary',
};
const TONE_BAR: Record<Tone, string> = {
  ok: 'bg-success',
  warn: 'bg-warning',
  error: 'bg-destructive',
  neutral: 'bg-primary',
};
const TONE_EDGE: Record<Tone, string> = {
  ok: 'before:bg-success',
  warn: 'before:bg-warning',
  error: 'before:bg-destructive',
  neutral: 'before:bg-transparent',
};

/**
 * One figure of the register's summary (19 Dec 2026). The whole tile is a
 * filter: pressing it narrows the grid to the clients it counts, pressing it
 * again (or Clear all) takes the filter off. A ratio draws a thin progress bar.
 */
export const SummaryTile: React.FC<{
  icon: LucideIcon;
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  tone?: Tone;
  /** 0..1, drawn as a progress bar under the figure. */
  ratio?: number | null;
  pressed?: boolean;
  onClick?: () => void;
  title?: string;
  /** A second action under the tile (a link button), kept outside the tile's own button. */
  action?: React.ReactNode;
  /** Smaller figure and padding, for rows of many tiles (23 Dec 2026). */
  compact?: boolean;
  /** The left edge's colour instead of the tone's (e.g. a sign-off stage's pipeline colour, `before:bg-info`). */
  edge?: string;
}> = ({ icon: Icon, label, value, sub, tone = 'neutral', ratio, pressed, onClick, title, action, compact, edge }) => (
  <div
    className={cn(
      'relative flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card shadow-sm transition-colors',
      'before:absolute before:inset-y-0 before:left-0 before:w-[3px]',
      edge ?? TONE_EDGE[tone],
      pressed ? 'border-primary ring-2 ring-primary/25' : 'hover:border-primary/40',
    )}
  >
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      aria-pressed={onClick ? !!pressed : undefined}
      title={title}
      className={cn('flex flex-1 flex-col text-left', compact ? 'gap-0.5 px-3 pb-1.5 pt-1.5' : 'gap-1 px-3.5 pb-2 pt-2.5',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default')}
    >
      <span className="flex items-center gap-2">
        <span className={cn('min-w-0 flex-1 truncate font-medium uppercase tracking-wide text-muted-foreground', compact ? 'text-[11px]' : 'text-xs')}>{label}</span>
        <span className={cn('grid shrink-0 place-items-center rounded-md', compact ? 'h-5 w-5' : 'h-6 w-6', TONE_ICON[tone])} aria-hidden>
          <Icon className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
        </span>
      </span>
      <span className={cn('font-heading font-semibold leading-none tabular-nums', compact ? 'text-xl' : 'text-2xl', TONE_TEXT[tone])}>{value}</span>
      {ratio !== undefined && ratio !== null && (
        <span className="mt-1 block h-1 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
          <span className={cn('block h-full rounded-full', TONE_BAR[tone])} style={{ width: `${Math.max(0, Math.min(1, ratio)) * 100}%` }} />
        </span>
      )}
      {sub && <span className="truncate text-xs leading-snug text-muted-foreground">{sub}</span>}
    </button>
    {action && <div className="border-t bg-muted/30 px-3.5 py-1 text-xs">{action}</div>}
  </div>
);

export interface PipelineSegment {
  key: string;
  label: string;
  n: number;
  /** Tailwind background class of the segment and its legend dot. */
  cls: string;
  title?: string;
}

/**
 * Where every working of the year stands, as one stacked bar: each stage a
 * share of the workings to file, its legend entry a filter (19 Dec 2026).
 */
export const PipelineBar: React.FC<{
  label: string;
  total: number;
  segments: PipelineSegment[];
  active: string | null;
  onPick: (key: string) => void;
  right?: React.ReactNode;
  /** Off when tiles below already name each stage (23 Dec 2026). */
  legend?: boolean;
}> = ({ label, total, segments, active, onPick, right, legend = true }) => (
  <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</span>
      <span className="text-xs text-muted-foreground">{total} working{total === 1 ? '' : 's'} to file</span>
      {legend && <div role="group" aria-label={`Filter by ${label.toLowerCase()}`} className="flex flex-wrap gap-0.5">
        {segments.map((s) => (
          <button
            key={s.key}
            type="button"
            aria-pressed={active === s.key}
            onClick={() => onPick(s.key)}
            title={s.title ?? `Show the ${s.n} ${s.label.toLowerCase()}`}
            className={cn(
              'inline-flex h-6 items-center gap-1.5 rounded-md border px-1.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              active === s.key ? 'border-primary bg-primary text-primary-foreground' : 'border-transparent hover:border-border hover:bg-muted',
            )}
          >
            <span aria-hidden className={cn('h-2 w-2 rounded-sm', s.cls)} />
            {s.label}
            <span className={cn('font-semibold tabular-nums', active === s.key ? '' : 'text-foreground')}>{s.n}</span>
          </button>
        ))}
      </div>}
      <span className="flex-1" />
      {right}
    </div>
    <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted" role="img"
      aria-label={segments.map((s) => `${s.label} ${s.n}`).join(', ')}>
      {total > 0 && segments.filter((s) => s.n > 0).map((s) => (
        <span key={s.key} className={cn('h-full border-r-2 border-card last:border-r-0 transition-opacity', s.cls, active && active !== s.key && 'opacity-35')}
          style={{ width: `${(s.n / total) * 100}%` }} title={`${s.label}: ${s.n}`} />
      ))}
    </div>
  </div>
);
