import React from 'react';
import { cn } from '@/lib/utils';

export interface Chip<K extends string = string> { key: K; label: React.ReactNode; count?: number }

/** Filters as a horizontal row of chips (first is usually "All"); scrolls sideways, never wraps. */
export function ChipRow<K extends string>({ chips, value, onChange, label, className }: {
  chips: Chip<K>[]; value: K; onChange: (k: K) => void; label: string; className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('-mx-4 flex flex-none gap-2 overflow-x-auto px-4 pb-0.5 [scrollbar-width:none]', className)}>
      {chips.map((c) => {
        const on = c.key === value;
        return (
          <button key={c.key} type="button" role="radio" aria-checked={on} onClick={() => onChange(c.key)}
            className={cn('inline-flex h-[34px] flex-none items-center gap-1.5 whitespace-nowrap rounded-full border px-3.5 text-sm font-medium',
              on ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-foreground/80')}>
            {c.label}{typeof c.count === 'number' ? <span className="tabular-nums opacity-80">{c.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
