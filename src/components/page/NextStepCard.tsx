import * as React from 'react';
import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';

/**
 * Where the flow continues (v3): 2B -> ITC summary -> GSTR-3B and the like.
 * One card at the foot of the page with the next screen and why.
 */
export const NextStepCard: React.FC<{
  to: string;
  title: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  className?: string;
}> = ({ to, title, description, icon, className }) => (
  <Link
    to={to}
    className={cn(
      'group flex items-center gap-3 rounded-xl border bg-card px-4 py-3 shadow-sm transition-colors hover:border-primary/40 hover:bg-primary/5',
      className,
    )}
  >
    {icon && <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary [&>svg]:h-4 [&>svg]:w-4">{icon}</span>}
    <span className="min-w-0 flex-1">
      <span className="block text-sm font-semibold text-foreground">Next: {title}</span>
      {description && <span className="block truncate text-xs text-muted-foreground">{description}</span>}
    </span>
    <ArrowRight className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
  </Link>
);
