import * as React from 'react';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * One context bar per page (v3): the Client / Month (or FY) pickers, status
 * chips, the save stamp and the page's own actions on one row. Replaces the
 * repeated picker cards.
 */
export const ContextBar: React.FC<{
  pickers?: React.ReactNode;
  chips?: React.ReactNode;
  stamp?: React.ReactNode;
  actions?: React.ReactNode;
  /** A second row inside the bar (e.g. a step strip). */
  below?: React.ReactNode;
  className?: string;
}> = ({ pickers, chips, stamp, actions, below, className }) => (
  <section className={cn('rounded-xl border bg-card shadow-sm', className)}>
    <div className="flex flex-wrap items-center gap-2 px-3 py-2.5">
      {pickers}
      {chips && <div className="flex flex-wrap items-center gap-1.5">{chips}</div>}
      <div className="flex-1" />
      {stamp}
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
    {below && <div className="border-t px-2 py-1.5">{below}</div>}
  </section>
);

/** "Saved 16 Dec, 4:56 pm" (or a custom line) in the bar's grey stamp style. */
export const SaveStamp: React.FC<{ children: React.ReactNode; icon?: React.ReactNode; className?: string }> = ({ children, icon, className }) => (
  <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground', className)}>
    {icon ?? <Check className="h-3.5 w-3.5" />}
    {children}
  </span>
);
