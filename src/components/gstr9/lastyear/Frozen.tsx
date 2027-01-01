import React from 'react';
import { Lock } from 'lucide-react';
import { Badge } from '@/components/gstr9/badge';
import { frozenTitle, type LastYearKey } from '@/lib/gstr9/lastYear';
import { useWorkspace } from '../WorkspaceContext';
import { StepLink } from '../annexures/StepLink';

/** What froze a figure brought from last year's return, if anything (docs/GSTR9_9C_WORKINGS.md §90). */
export const useFrozenRow = () => useWorkspace().frozenRow;

/** Marks a figure that came from last year and is frozen. `words` says it in full with the way to change it. */
export const LastYearChip: React.FC<{ k: LastYearKey; words?: boolean }> = ({ k, words }) => {
  const row = useFrozenRow()(k);
  if (!row) return null;
  const title = frozenTitle(row);
  if (words) {
    return (
      <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
        <Lock className="h-3 w-3 shrink-0" aria-hidden /> <span>{title}</span> <StepLink step="portal" extra={{ portaltab: 'lastyear' }}>Open</StepLink>
      </p>
    );
  }
  return (
    <Badge variant={row.changed ? 'warning' : 'secondary'} title={title} className="gap-1 whitespace-nowrap px-1.5 py-0 text-[10px] font-normal">
      <Lock className="h-2.5 w-2.5" aria-hidden /> {row.changed ? 'Changed by duty' : 'Last year, frozen'}
    </Badge>
  );
};
