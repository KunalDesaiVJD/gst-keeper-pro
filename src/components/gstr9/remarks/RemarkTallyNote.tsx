import React from 'react';
import { CheckCircle2, CircleHelp, Scale } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/gstr9/badge';
import type { DiffLine } from '@/lib/gstr9/engine';
import { tallyHeadLabel, tallyLine, tallyMoney, tallyNeedsLook } from '@/lib/gstr9/remarkTally';
import { useWorkspace } from '../WorkspaceContext';

/** The lines whose saved remark names figures that do not come to the difference. */
export const useRemarksToCheck = (): DiffLine[] => {
  const { workings: w } = useWorkspace();
  return React.useMemo(() => w.diffs.filter((d) => tallyNeedsLook(tallyLine(d, w.tolerance))), [w.diffs, w.tolerance]);
};

/** A small mark beside a line's status, only when its remark does not tally. */
export const RemarkTallyMark: React.FC<{ line: DiffLine }> = ({ line }) => {
  const { workings } = useWorkspace();
  const t = tallyLine(line, workings.tolerance);
  if (!t || !tallyNeedsLook(t)) return null;
  return (
    <Badge variant="warning" className="ml-1 px-1 text-[10px]" title={`${t.short}. ${t.text}`} aria-label={t.short}>
      <Scale className="h-3 w-3" aria-hidden />
    </Badge>
  );
};

/** One line under a saved remark: tallies, or by how much it does not. */
export const RemarkTallyChip: React.FC<{ line: DiffLine }> = ({ line }) => {
  const { workings } = useWorkspace();
  const t = tallyLine(line, workings.tolerance);
  if (!t || t.status === 'no_figure') return null;
  const look = tallyNeedsLook(t);
  return (
    <span className="mr-1.5 mt-1 inline-flex items-center gap-1 text-[11px]" title={[t.text, t.hint].filter(Boolean).join(' ')}>
      <Badge variant={look ? 'warning' : t.status === 'tallies' ? 'success' : 'outline'} className="h-4 gap-1 px-1.5 text-[10px] font-medium">
        <Scale className="h-2.5 w-2.5" aria-hidden />
        {t.short}
      </Badge>
    </span>
  );
};

/**
 * Under a remark box: the remark's figures against the difference as it is now, head by head. It follows the typing,
 * and only informs: it changes neither the remark nor any figure, and stops no save or sign-off.
 */
export const RemarkTallyNote: React.FC<{ line: DiffLine; remark: string; className?: string }> = ({ line, remark, className }) => {
  const { workings } = useWorkspace();
  const t = React.useMemo(() => tallyLine(line, workings.tolerance, remark), [line, workings.tolerance, remark]);
  if (!t) return null;
  const look = tallyNeedsLook(t);
  const Icon = t.status === 'tallies' ? CheckCircle2 : look ? Scale : CircleHelp;
  return (
    <div
      role="status"
      className={cn(
        'space-y-1 rounded-md border px-2.5 py-1.5 text-xs',
        look ? 'border-warning/60 bg-warning/10' : t.status === 'tallies' ? 'border-success/50 bg-success/10' : 'border-border bg-muted/40 text-muted-foreground',
        className,
      )}
    >
      <p className="flex items-start gap-1.5">
        <Icon className={cn('mt-0.5 h-3.5 w-3.5 shrink-0', t.status === 'tallies' && 'text-success-strong')} aria-hidden />
        <span>{t.text}</span>
      </p>
      {look && t.rows.length > 1 && (
        <table className="w-full max-w-md tabular-nums" aria-label="Remark against the difference">
          <thead>
            <tr className="text-muted-foreground">
              <th className="text-left font-medium">Head</th>
              <th className="pl-2 text-right font-medium">Difference</th>
              <th className="pl-2 text-right font-medium">Remark</th>
              <th className="pl-2 text-right font-medium">Left</th>
            </tr>
          </thead>
          <tbody>
            {t.rows.map((r) => (
              <tr key={r.head} className="border-t border-border/60">
                <td className="text-left">{r.head === 'cs' ? 'CGST, SGST each' : tallyHeadLabel(r.head)}</td>
                <td className="pl-2 text-right">{tallyMoney(Math.abs(r.diff))}</td>
                <td className="pl-2 text-right">{r.said === null ? 'Not given' : tallyMoney(r.said)}</td>
                <td className={cn('pl-2 text-right', !r.ok && 'font-medium')}>{r.ok ? 'Nil' : tallyMoney(r.left)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {t.hint && <p className={cn(look && 'font-medium')}>{t.hint}</p>}
    </div>
  );
};

/** On Review: how many remarks do not tally. A warning only. */
export const RemarkTallyAlert: React.FC = () => {
  const n = useRemarksToCheck().length;
  if (!n) return null;
  return (
    <div role="status" className="flex items-start gap-1.5 rounded-md border border-warning/60 bg-warning/10 px-3 py-2 text-xs">
      <Scale className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>
        <span className="font-medium">{n === 1 ? 'The figures in 1 remark do' : `The figures in ${n} remarks do`} not tally with {n === 1 ? 'its difference' : 'their differences'}.</span>{' '}
        See Differences &rsaquo; Remark to check. This is a warning; it does not stop the sign-off.
      </span>
    </div>
  );
};
