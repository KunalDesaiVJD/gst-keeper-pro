import React from 'react';
import { CheckCircle2, Lock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { fmtWhen } from '@/lib/gstr9/portalImport';
import { ANNUAL_PULL_NOT_LOCKED } from '@/lib/gstr9/filedStatus';
import { AnnualPullButton } from '../portal/AnnualPullDialog';
import { useWorkspace } from '../WorkspaceContext';

/**
 * One line above the GSTR-9C tables: 5Q, 7F, 9Q, 12E and 14S come from the filed GSTR-9 on the
 * portal and cannot be typed (the 9C utility's help; the portal checks them). Shows when it was
 * pulled, or offers the Pull while it is not (until then the cells show the working's GSTR-9 and
 * the JSON is refused).
 */
export const FiledG9Strip: React.FC = () => {
  const { workings, filedG9Loaded, locked } = useWorkspace();
  const T = workings.gstr9c.g9Tie;
  if (!filedG9Loaded) return null;

  if (T.legacy) {
    return (
      <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
        <Lock className="h-3.5 w-3.5 shrink-0" />
        Locked before 10 Dec 2026: 5Q and 9Q keep the figures typed from the filed GSTR-9. Unlock to read 5Q, 7F, 9Q, 12E and 14S from the pulled return.
      </div>
    );
  }

  const pulled = T.pull;
  const complete = !T.missing;
  const button = (
    <AnnualPullButton keys={['ownFiled']} variant={complete ? 'outline' : 'default'} className="h-7 shrink-0 px-2.5 text-xs" disabled={!locked}
      title={locked ? undefined : ANNUAL_PULL_NOT_LOCKED}>
      {complete ? 'Pull again' : 'Pull filed GSTR-9'}
    </AnnualPullButton>
  );
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-2.5 py-1.5 text-xs',
        complete ? 'border-success/30 bg-success/5' : 'border-warning/40 bg-warning/10',
      )}
    >
      {complete && <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success-strong" />}
      <span className="min-w-0 flex-1">
        <span className="font-semibold">5Q, 7F, 9Q, 12E and 14S come from the filed GSTR-9 on the portal</span>
        <span className="text-muted-foreground"> and cannot be typed. </span>
        {complete && pulled
          ? <span className="text-muted-foreground">Pulled {fmtWhen(pulled.pulledAt)}{pulled.arn ? ` · ARN ${pulled.arn}` : ''}.</span>
          : pulled
            ? <span>Pulled {fmtWhen(pulled.pulledAt)}, but {pulled.unread.join(', ') || 'some tables'} did not come back: the cells marked “Not pulled” show the working’s GSTR-9.</span>
            : !locked
              ? <span>Until the working is <span className="font-semibold">Reviewed &amp; locked</span> the cells show the working’s GSTR-9 as <span className="font-semibold">provisional</span>, and the filed GSTR-9 cannot be pulled. Lock the working, file the GSTR-9, then pull it; only the portal JSON waits for the pull.</span>
              : <span>The cells show the working’s GSTR-9 as <span className="font-semibold">provisional</span>. Once the GSTR-9 is filed, pull it; only the portal JSON waits for the pull.</span>}
      </span>
      {button}
    </div>
  );
};
