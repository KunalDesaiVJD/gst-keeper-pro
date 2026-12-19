import React from 'react';
import { cn } from '@/lib/utils';

/** The one number that matters, biggest (Poppins, tabular). A tile with onClick is a button. */
export const KpiTile: React.FC<{ label: React.ReactNode; value: React.ReactNode; sub?: React.ReactNode; onClick?: () => void; className?: string }> = ({ label, value, sub, onClick, className }) => {
  const body = (
    <>
      <span className="text-[13px] font-medium text-muted-foreground">{label}</span>
      <span className="font-heading text-[26px] font-semibold leading-8 tabular-nums text-foreground">{value}</span>
      {sub ? <span className="text-xs text-muted-foreground">{sub}</span> : null}
    </>
  );
  const cls = cn('flex min-h-[44px] flex-col gap-1 rounded-2xl border border-border/60 bg-card px-4 py-3.5 text-left shadow-sm', onClick && 'active:bg-muted', className);
  return onClick ? <button type="button" onClick={onClick} className={cls}>{body}</button> : <div className={cls}>{body}</div>;
};
