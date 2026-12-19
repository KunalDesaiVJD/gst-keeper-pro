import React from 'react';
import { cn } from '@/lib/utils';

export interface KeyValue { label: React.ReactNode; value: React.ReactNode; /** Figures: tabular, right-aligned. */ numeric?: boolean }

/** Facts as a key/value list in a card (never paragraphs); at most one muted line of explanation. */
export const KeyValueCard: React.FC<{ title?: React.ReactNode; rows: KeyValue[]; note?: React.ReactNode; className?: string }> = ({ title, rows, note, className }) => (
  <section className={cn('rounded-2xl border border-border/60 bg-card px-4 py-3.5 shadow-sm', className)}>
    {title ? <h2 className="mb-1.5 text-[15px] font-semibold">{title}</h2> : null}
    <dl className="divide-y divide-border/60">
      {rows.map((r, i) => (
        <div key={i} className="flex items-baseline justify-between gap-3 py-2 text-[15px]">
          <dt className="text-muted-foreground">{r.label}</dt>
          <dd className={cn('min-w-0 text-right font-medium text-foreground', r.numeric && 'tabular-nums whitespace-nowrap')}>{r.value}</dd>
        </div>
      ))}
    </dl>
    {note ? <p className="mt-1.5 text-xs text-muted-foreground">{note}</p> : null}
  </section>
);
