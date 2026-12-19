import React from 'react';
import { cn } from '@/lib/utils';

/** A view switch (2 to 4 options), full width. */
export function Segmented<K extends string>({ options, value, onChange, label, className }: {
  options: { key: K; label: React.ReactNode }[]; value: K; onChange: (k: K) => void; label: string; className?: string;
}) {
  return (
    <div role="tablist" aria-label={label} className={cn('flex flex-none rounded-[10px] bg-muted p-0.5', className)}>
      {options.map((o) => {
        const on = o.key === value;
        return (
          <button key={o.key} type="button" role="tab" aria-selected={on} onClick={() => onChange(o.key)}
            className={cn('h-9 flex-1 rounded-lg text-[13px] font-medium', on ? 'bg-card font-semibold text-foreground shadow-sm' : 'text-foreground/70')}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
