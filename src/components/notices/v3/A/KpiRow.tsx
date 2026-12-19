// v3 (19 Dec 2026): a row of KPI tiles where some tiles filter the list below
// and others only state a figure. KpiStrip makes every tile a filter once it
// has onSelect; this row lets each tile choose. Same tile (KpiTileV3), same grid.
import * as React from 'react';
import { KpiTileV3, type KpiItem } from '@/components/page';
import { cn } from '@/lib/utils';

export interface KpiRowItem extends KpiItem {
  /** A filter tile: called when picked. A tile without it is a plain figure. */
  onSelect?: () => void;
  active?: boolean;
  /** Leave the tile out. */
  hidden?: boolean;
  loading?: boolean;
}

export const KpiRow: React.FC<{ items: KpiRowItem[]; className?: string; label?: string }> = ({ items, className, label }) => {
  const shown = items.filter((i) => !i.hidden);
  return (
    <div
      role="group"
      aria-label={label}
      className={cn('grid grid-cols-2 gap-3 md:grid-cols-3 lg:[grid-template-columns:repeat(var(--kpi-n),minmax(0,1fr))]', className)}
      style={{ '--kpi-n': shown.length } as React.CSSProperties}
    >
      {shown.map(({ hidden: _h, loading, value, ...it }) => (
        <KpiTileV3 key={it.key} {...it} value={loading ? <span className="mt-1 inline-block h-7 w-12 animate-pulse rounded-md bg-muted" aria-label="Loading" /> : value} />
      ))}
    </div>
  );
};

export default KpiRow;
