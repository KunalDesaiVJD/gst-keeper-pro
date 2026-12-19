import React from 'react';
import { Inbox } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Nothing to show: an icon, one line that says why, and at most one action. */
export const EmptyState: React.FC<{ title: string; body?: React.ReactNode; icon?: React.ReactNode; action?: React.ReactNode; className?: string }> = ({ title, body, icon, action, className }) => (
  <div className={cn('flex flex-col items-center gap-2.5 px-6 py-12 text-center', className)}>
    <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10 text-primary" aria-hidden>{icon ?? <Inbox className="h-6 w-6" />}</span>
    <h2 className="text-base font-semibold">{title}</h2>
    {body ? <p className="max-w-xs text-sm text-muted-foreground">{body}</p> : null}
    {action}
  </div>
);
