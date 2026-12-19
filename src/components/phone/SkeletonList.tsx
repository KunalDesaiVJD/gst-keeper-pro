import React from 'react';
import { cn } from '@/lib/utils';

/** Loading: grey rows in the shape of the list to come. */
export const SkeletonList: React.FC<{ rows?: number; className?: string }> = ({ rows = 5, className }) => (
  <div role="status" aria-label="Loading" className={cn('overflow-hidden rounded-2xl border border-border/60 bg-card', className)}>
    {Array.from({ length: rows }, (_, i) => (
      <div key={i} className="flex min-h-[60px] items-center gap-3 border-b border-border/60 px-4 py-3 last:border-b-0">
        <span className="h-9 w-9 flex-none animate-pulse rounded-full bg-muted" />
        <span className="flex flex-1 flex-col gap-2">
          <span className="h-3.5 w-3/5 animate-pulse rounded bg-muted" />
          <span className="h-3 w-2/5 animate-pulse rounded bg-muted" />
        </span>
      </div>
    ))}
    <span className="sr-only">Loading</span>
  </div>
);
