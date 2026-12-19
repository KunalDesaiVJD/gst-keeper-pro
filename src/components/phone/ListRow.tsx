import React from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * One row of a phone list: leading badge or avatar, a two-line cell (title,
 * sub line), and a trailing value or chevron. A row with `to` or `onClick` is
 * a real link or button, at least 60 px high. Wrap rows in <ListGroup>.
 */
export interface ListRowProps {
  title: React.ReactNode;
  sub?: React.ReactNode;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
  to?: string;
  onClick?: () => void;
  /** Show the chevron (default: when the row opens something). */
  chevron?: boolean;
  className?: string;
  'aria-label'?: string;
}

export const ListRow: React.FC<ListRowProps> = ({ title, sub, leading, trailing, to, onClick, chevron, className, ...rest }) => {
  const opens = !!to || !!onClick;
  const inner = (
    <>
      {leading ? <span className="flex flex-none items-center">{leading}</span> : null}
      <span className="flex min-w-0 flex-1 flex-col text-left leading-[18px]">
        <span className="truncate text-[15px] font-semibold text-foreground">{title}</span>
        {sub ? <span className="truncate text-[13px] text-muted-foreground">{sub}</span> : null}
      </span>
      {trailing ? <span className="flex flex-none items-center text-[15px] tabular-nums">{trailing}</span> : null}
      {(chevron ?? opens) ? <ChevronRight className="h-[18px] w-[18px] flex-none text-muted-foreground" aria-hidden /> : null}
    </>
  );
  const cls = cn('flex min-h-[60px] w-full items-center gap-3 border-b border-border/60 px-4 py-3 last:border-b-0', opens && 'active:bg-muted', className);
  if (to) return <Link to={to} className={cls} aria-label={rest['aria-label']}>{inner}</Link>;
  if (onClick) return <button type="button" onClick={onClick} className={cls} aria-label={rest['aria-label']}>{inner}</button>;
  return <div className={cls}>{inner}</div>;
};

/** A white rounded group of ListRows, with an optional section label above. */
export const ListGroup: React.FC<{ label?: React.ReactNode; aside?: React.ReactNode; children: React.ReactNode; className?: string }> = ({ label, aside, children, className }) => (
  <section className={cn('flex flex-col gap-1.5', className)}>
    {label ? (
      <div className="flex items-center justify-between px-1 pt-2 text-[13px] font-semibold text-muted-foreground">
        <h2>{label}</h2>{aside}
      </div>
    ) : null}
    <div className="overflow-hidden rounded-2xl border border-border/60 bg-card">{children}</div>
  </section>
);
