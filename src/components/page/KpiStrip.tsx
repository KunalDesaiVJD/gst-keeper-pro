import * as React from 'react';
import { cn } from '@/lib/utils';

export type KpiTone = 'neutral' | 'ok' | 'warn' | 'error' | 'info';

export interface KpiItem {
  key: string;
  label: string;
  value: React.ReactNode;
  /** One short grey line under the value. */
  hint?: React.ReactNode;
  tone?: KpiTone;
}

const TONE_BORDER: Record<KpiTone, string> = {
  neutral: '',
  ok: 'border-success/40',
  warn: 'border-warning/50',
  error: 'border-destructive/40',
  info: 'border-info/40',
};
const TONE_VALUE: Record<KpiTone, string> = {
  neutral: 'text-foreground',
  ok: 'text-success-strong',
  warn: 'text-foreground',
  error: 'text-destructive-strong',
  info: 'text-foreground',
};

/**
 * The v3 KPI tile (redesign, 19 Dec 2026): tone border, coloured value, one
 * grey line. When `onSelect` is given the tile is a filter button for the
 * table under it; `active` marks the filter in force (navy ring).
 */
export const KpiTileV3: React.FC<Omit<KpiItem, 'key'> & { active?: boolean; onSelect?: () => void; className?: string }> = ({
  label, value, hint, tone = 'neutral', active, onSelect, className,
}) => {
  const body = (
    <>
      <span className="block truncate text-xs font-medium text-muted-foreground" title={label}>{label}</span>
      <span className={cn('block truncate text-2xl font-bold leading-tight tabular-nums', TONE_VALUE[tone])}>{value}</span>
      {hint && <span className="block truncate text-xs text-muted-foreground">{hint}</span>}
    </>
  );
  const cls = cn(
    'min-w-0 rounded-xl border bg-card px-4 py-3 text-left shadow-sm transition-colors',
    TONE_BORDER[tone],
    active && 'border-primary ring-2 ring-primary/30',
    onSelect && 'hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
    className,
  );
  return onSelect ? (
    <button type="button" className={cls} aria-pressed={!!active} onClick={onSelect}>{body}</button>
  ) : (
    <div className={cls}>{body}</div>
  );
};

/**
 * Tiles on one row (wraps to two columns on narrow screens). Pass `activeKey`
 * and `onSelect` to make them the table's filter: selecting the active tile
 * again clears it.
 */
export const KpiStrip: React.FC<{
  items: KpiItem[];
  activeKey?: string | null;
  onSelect?: (key: string | null) => void;
  className?: string;
}> = ({ items, activeKey, onSelect, className }) => (
  <div
    className={cn('grid grid-cols-2 gap-3 md:grid-cols-3 lg:[grid-template-columns:repeat(var(--kpi-n),minmax(0,1fr))]', className)}
    style={{ '--kpi-n': items.length } as React.CSSProperties}
  >
    {items.map(({ key, ...it }) => (
      <KpiTileV3
        key={key}
        {...it}
        active={activeKey === key}
        onSelect={onSelect ? () => onSelect(activeKey === key ? null : key) : undefined}
      />
    ))}
  </div>
);
