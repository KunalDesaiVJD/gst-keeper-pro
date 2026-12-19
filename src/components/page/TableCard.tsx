import * as React from 'react';
import { Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/**
 * The v3 table card: title (or tabs) on the left, then search, filters and the
 * card's own actions on one header row, the table, and an optional foot note.
 * Search and filters live here, never in a separate card above the table.
 */
export const TableCard: React.FC<{
  title?: React.ReactNode;
  /** Grey count next to the title. */
  count?: React.ReactNode;
  /** One grey line under the title. */
  description?: React.ReactNode;
  /** Tabs (e.g. a Segmented) in place of the title. */
  tabs?: React.ReactNode;
  search?: { value: string; onChange: (v: string) => void; placeholder?: string; width?: number };
  filters?: React.ReactNode;
  actions?: React.ReactNode;
  /** A one-line banner under the header. */
  banner?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}> = ({ title, count, description, tabs, search, filters, actions, banner, footer, children, className, bodyClassName }) => (
  <section className={cn('rounded-xl border bg-card shadow-sm', className)}>
    <div className="flex flex-wrap items-center gap-2 px-4 pb-3 pt-3.5">
      <div className="mr-auto min-w-0">
        {tabs ?? (
          title && (
            <h2 className="flex items-center gap-2 text-base font-bold text-foreground">
              {title}
              {count !== undefined && count !== null && (
                <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground tabular-nums">{count}</span>
              )}
            </h2>
          )
        )}
        {description && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      </div>
      {filters}
      {search && (
        <div className="relative" style={{ width: search.width ?? 240 }}>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search.value}
            onChange={(e) => search.onChange(e.target.value)}
            placeholder={search.placeholder ?? 'Search'}
            aria-label={search.placeholder ?? 'Search'}
            className="h-9 pl-8"
          />
        </div>
      )}
      {actions}
    </div>
    {banner && <div className="px-4 pb-3">{banner}</div>}
    <div className={cn('px-4 pb-4', bodyClassName)}>{children}</div>
    {footer && <div className="border-t px-4 py-2.5 text-xs text-muted-foreground">{footer}</div>}
  </section>
);
