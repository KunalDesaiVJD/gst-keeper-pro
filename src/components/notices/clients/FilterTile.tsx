// A headline number that is a saved filter (the command centre's TileLink, plus
// an "on" state when its filter is the one shown): the whole tile is a link to
// the list it counts, so the two always agree (rule: every count is a link).
import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
import { cn } from '@/lib/utils';

export type TileAccent = 'destructive' | 'warning' | 'info' | 'primary' | 'success' | 'muted';

// v3 (19 Dec 2026): the kit's tile (KpiTileV3) look, a tone border rather than a left bar.
const ACCENT: Record<TileAccent, string> = {
  destructive: 'border-destructive/40',
  warning: 'border-warning/50',
  info: 'border-info/40',
  primary: '',
  success: 'border-success/40',
  muted: '',
};

export const FilterTile: React.FC<{
  to: string;
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  accent: TileAccent;
  active?: boolean;
  strong?: boolean;
}> = ({ to, label, value, hint, accent, active, strong }) => (
  <Link to={to} aria-current={active ? 'true' : undefined}
    className={cn('group block min-w-0 rounded-xl border bg-card px-4 py-3 shadow-sm transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      ACCENT[accent], active && 'border-primary ring-2 ring-primary/30')}>
    <div className="flex items-center justify-between gap-2 text-xs font-medium text-muted-foreground">
      <span className="truncate">{label}</span>
      <ArrowUpRight className="h-3.5 w-3.5 shrink-0 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden />
    </div>
    <div className={cn('truncate text-2xl font-bold leading-tight tabular-nums', strong && 'text-destructive-strong')}>{value}</div>
    {hint && <div className="truncate text-xs text-muted-foreground" title={typeof hint === 'string' ? hint : undefined}>{hint}</div>}
  </Link>
);

export default FilterTile;
