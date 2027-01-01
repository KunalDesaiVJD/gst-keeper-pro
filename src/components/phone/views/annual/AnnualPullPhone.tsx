// Annual return › Portal data on the phone: the result of the last one portal pull (docs/GSTR9_9C_WORKINGS.md §88).
// A pull itself never starts here.
import React, { useCallback, useEffect, useState } from 'react';
import { ListGroup, ListRow } from '@/components/phone';
import { useWorkspace } from '@/components/gstr9/WorkspaceContext';
import { grouped, resultWord, tally, tallyWords, type RunCell } from '@/lib/gstr9/annualPull';
import { loadRuns, type PullRun } from '@/lib/gstr9/annualPullLoad';
import { useLiveChanges } from '@/lib/live/useLive';
import { formatPulledAt } from '@/lib/pullStamp';
import { inr, ToneBadge } from '../phase4Ui';

const tone = (cells: RunCell[]): { t: 'ok' | 'warn' | 'bad' | 'muted'; w: string } => {
  const has = (r: RunCell['result']) => cells.some((c) => c.result === r);
  if (has('failed')) return { t: 'bad', w: 'Failed' };
  if (has('waiting')) return { t: 'warn', w: 'Waiting' };
  if (has('saved')) return { t: 'ok', w: 'Saved' };
  return { t: 'muted', w: has('not_filed') ? 'Not filed' : has('not_generated') ? 'Not generated' : 'Not applicable' };
};

export const AnnualPullPhone: React.FC = () => {
  const { client, financialYear } = useWorkspace();
  const [run, setRun] = useState<PullRun | null>(null);
  const read = useCallback(async () => {
    try { setRun((await loadRuns(client.id, financialYear, 1))[0] ?? null); } catch { /* the desktop says why */ }
  }, [client.id, financialYear]);
  useEffect(() => { void read(); }, [read]);
  useLiveChanges(['annual_pull_runs'], { clientId: client.id, fy: financialYear, minGapMs: 10_000 }, read);
  if (!run) return null;
  return (
    <>
      <ListGroup label={`Last portal pull · ${formatPulledAt(run.startedAt)}`}>
        <ListRow title={tallyWords(tally(run.items))} sub={`By ${run.byName ?? 'Staff'}${run.filled ? `. ${run.filled} figures went into the working` : ''}`} />
        {run.items.map((i) => {
          const s = tone(i.cells);
          const words = grouped(i.cells.filter((c) => c.result !== 'saved' && c.result !== 'not_applicable'), resultWord).map((g) => (g.periods ? `${g.periods}: ${g.word}` : g.word)).join('. ');
          return <ListRow key={i.key} title={i.label} sub={words || undefined} trailing={<ToneBadge tone={s.t}>{s.w}</ToneBadge>} />;
        })}
      </ListGroup>
      {run.kept.length ? (
        <ListGroup label={`Typed figures kept · ${run.kept.length}`}>
          {run.kept.slice(0, 60).map((k) => <ListRow key={k.label} title={k.label} sub={`Portal ${inr(k.portal)}`} trailing={inr(k.held)} />)}
        </ListGroup>
      ) : null}
    </>
  );
};
