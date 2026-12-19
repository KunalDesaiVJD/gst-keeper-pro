import React from 'react';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Where a staged piece of work stands (prepared → verified → locked, etc.). */
export const Stepper: React.FC<{ steps: string[]; current: number; className?: string }> = ({ steps, current, className }) => (
  <ol className={cn('flex items-center', className)} aria-label="Progress">
    {steps.map((s, i) => {
      const done = i < current;
      const on = i === current;
      return (
        <li key={s} className="flex min-w-0 flex-1 items-center last:flex-none" aria-current={on ? 'step' : undefined}>
          <span className="flex min-w-0 flex-col items-center gap-1">
            <span className={cn('flex h-6 w-6 items-center justify-center rounded-full border-[1.5px] text-xs font-semibold',
              done ? 'border-success bg-success text-white' : on ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-muted-foreground')}>
              {done ? <Check className="h-3.5 w-3.5" aria-hidden /> : i + 1}
            </span>
            <span className={cn('max-w-[72px] truncate text-[11px]', on ? 'font-semibold text-primary' : 'text-muted-foreground')}>{s}</span>
          </span>
          {i < steps.length - 1 ? <span className={cn('mx-1.5 mb-4 h-0.5 flex-1', done ? 'bg-success' : 'bg-border')} aria-hidden /> : null}
        </li>
      );
    })}
  </ol>
);
