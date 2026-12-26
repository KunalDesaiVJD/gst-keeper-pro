import React, { useMemo } from 'react';
import { cn } from '@/lib/utils';
import { CARPET_SOURCE_LABEL, carpetPct, carpetSplitRows, carpetSplits } from '@/lib/gstr9/builderCarpet';
import { useWorkspace } from '../WorkspaceContext';
import { fmtMoney } from '../grid/money';
import { useGoStep } from './helpers';

/**
 * Builder on Partial ITC only: the residential / commercial carpet area behind the "Carpet area: due"
 * columns. `workings.carpet` is null for every other client, so nothing is shown for them.
 */
const CarpetSplitBox: React.FC = () => {
  const { workings } = useWorkspace();
  const goStep = useGoStep();
  const { carpet, carpetRatios } = workings;
  const splits = useMemo(() => (carpet ? carpetSplits(carpet.periods, carpetRatios) : []), [carpet, carpetRatios]);
  // The areas are still being read until ctx.builderCarpet is set: say nothing rather than "no carpet area".
  if (!carpet || !workings.ctx.builderCarpet || !splits.length) return null;
  const rows = carpetSplitRows(splits);
  const several = splits.length > 1;
  const sources = [...new Set(splits.map((s) => CARPET_SOURCE_LABEL[s.ratio.source]))].join(', ');
  const none = splits.every((s) => s.ratio.source === 'none');
  const th = 'border-b px-2 py-1 text-right font-semibold text-muted-foreground';
  return (
    <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
      <div className="max-w-full overflow-x-auto rounded-md border">
        <table className="border-collapse text-xs" aria-label="Carpet area split">
          <thead className="bg-muted">
            {several && (
              <tr>
                <th className="border-b px-2 py-1" />
                {splits.map((s) => <th key={s.label} colSpan={2} className="border-b border-l px-2 py-1 text-center font-semibold text-muted-foreground">{s.label}</th>)}
              </tr>
            )}
            <tr>
              <th className={cn(th, 'text-left')}>Carpet area</th>
              {splits.map((s) => (
                <React.Fragment key={s.label}>
                  <th className={cn(th, 'border-l')}>Sq m</th>
                  <th className={th}>Share</th>
                </React.Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className={cn(r.kind === 'total' && 'border-t bg-muted/50 font-semibold', r.kind === 'project' && 'border-t')}>
                <td className={cn('px-2 py-1', r.kind === 'project' && 'font-semibold', r.kind === 'of' && 'pl-5 text-muted-foreground')}>{r.label}</td>
                {r.cells.map((c, i) => (
                  <React.Fragment key={splits[i].label}>
                    <td className="border-l px-2 py-1 text-right tabular-nums">{c ? fmtMoney(c.area) : ''}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{c ? carpetPct(c.share) : ''}</td>
                  </React.Fragment>
                ))}
              </tr>
            ))}
            <tr className="border-t bg-primary/5 font-semibold">
              <td className="px-2 py-1">Reversal share (E ÷ F)</td>
              {splits.map((s) => (
                <React.Fragment key={s.label}>
                  <td className="border-l px-2 py-1 text-right tabular-nums">{fmtMoney(s.ratio.e)}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{carpetPct(s.ratio.ratio)}</td>
                </React.Fragment>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <div className="min-w-[16rem] flex-1 space-y-1 text-xs text-muted-foreground">
        <p>
          <span className="font-medium text-foreground">Carpet area: due = common credit × reversal share.</span>{' '}
          Common credit is the month&rsquo;s 4A of the as-filed GSTR-3B, RCM credit included, less 4B(2), without blocked credit and credit for commercial units only. Hover a due figure to see its own working.
        </p>
        <p className={cn(none && 'font-medium text-warning')}>
          {none ? 'No carpet area is entered: add it on Builder › Projects or the client profile.' : `Areas from: ${sources}.`}
        </p>
        <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => goStep('itc', { itctab: 'rule42' })}>
          Open the carpet working
        </button>
      </div>
    </div>
  );
};

export default CarpetSplitBox;
