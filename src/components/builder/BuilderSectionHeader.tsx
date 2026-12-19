import * as React from 'react';
import { cn } from '@/lib/utils';

interface Props {
  title: string;
  /** One line on what the section does, after the title ("Title · subtitle"). */
  subtitle?: string;
  icon?: React.ReactNode;
  actions?: React.ReactNode;
  /** A workspace step rather than its own route. */
  embedded?: boolean;
  compact?: boolean;
  className?: string;
}

/**
 * The heading of a Builder step or page (v3, 19 Dec 2026): one row, a tinted
 * icon tile, "Title · subtitle" and the actions on the right, as PageHeader's
 * compact form. The title stays bold and short; the subtitle follows in a
 * lighter, smaller grey so the eye lands on the step name and the actions, and
 * wraps under the title on a narrow screen rather than being cut off.
 */
export const BuilderSectionHeader: React.FC<Props> = ({ title, subtitle, icon, actions, embedded = false, className }) => (
  // Standalone, it is the page's top line: leave room for the fixed notification bell.
  <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-2', !embedded && 'md:pr-12', className)}>
    <div className="mr-auto flex min-w-0 items-center gap-2.5">
      {icon && (
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary [&>svg]:h-4 [&>svg]:w-4">
          {icon}
        </div>
      )}
      <h2 className={cn('min-w-0 font-heading font-bold leading-tight text-foreground', embedded ? 'text-base' : 'text-lg')}>
        {title}
        {subtitle && (
          <span className="text-sm font-medium text-muted-foreground">
            <span aria-hidden> · </span>
            {subtitle}
          </span>
        )}
      </h2>
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
  </div>
);

export default BuilderSectionHeader;
