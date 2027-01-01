import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, CloudDownload, Loader2, MinusCircle, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { cn } from '@/lib/utils';
import { formatPulledAt } from '@/lib/pullStamp';
import {
  grouped, heldWords, leftOf, pullJobs, resultWord, tally, tallyWords, type PullChoice, type PullKey, type PullLine, type RunCell, type RunItem,
} from '@/lib/gstr9/annualPull';
import type { KeptFigure } from '@/lib/gstr9/annualPullLoad';
import { fmtMoney } from '../grid/money';
import { Note } from '../ui';
import { useWorkspace } from '../WorkspaceContext';
import { useAnnualPull } from './annualPullContext';

const th = 'sticky top-0 z-10 bg-muted px-2 py-1.5 text-left font-semibold text-muted-foreground';
const td = 'border-t px-2 py-1.5 align-top';

const Parts: React.FC<{ list: Array<{ word: string; periods: string }> }> = ({ list }) => (
  <ul className="space-y-0.5">
    {list.map((g) => <li key={g.word}>{g.periods ? <><span className="font-medium">{g.periods}</span>: </> : null}{g.word}</li>)}
  </ul>
);

const Ask: React.FC<{ lines: PullLine[]; kind: PullChoice['kind']; picked: Set<PullKey>; onPick: (k: PullKey, on: boolean) => void; going: Map<PullKey, string[]> }> = ({ lines, kind, picked, onPick, going }) => {
  const [more, setMore] = useState<PullKey | null>(null);
  return (
    <table className="w-full border-collapse text-xs" aria-label="What is held and what this pull fetches">
      <thead>
        <tr>
          {kind === 'pick' && <th className={cn(th, 'w-8')}><span className="sr-only">Pick</span></th>}
          <th className={th}>From the portal</th>
          <th className={th}>Held now</th>
          <th className={th}>Last pulled</th>
          <th className={th}>This pull</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((l) => {
          const h = heldWords(l);
          const can = l.cells.some((c) => !c.na);
          const n = going.get(l.key);
          const why = grouped(l.cells, (c) => c.na ?? c.need ?? c.held?.note ?? null);
          return (
            <tr key={l.key} className={cn(n && 'bg-primary/5', !can && 'text-muted-foreground')}>
              {kind === 'pick' && (
                <td className={td}><Checkbox checked={picked.has(l.key)} disabled={!can} aria-label={`Pull ${l.label}`} onCheckedChange={(v) => onPick(l.key, v === true)} /></td>
              )}
              <td className={td}><div className="font-medium">{l.label}</div><div className="text-[11px] text-muted-foreground">{l.use}</div></td>
              <td className={td}>
                <span className={cn(can && h.whole && 'text-success-strong')}>{h.text}</span>
                {l.cells.length > 1 && why.length > 0 && (
                  <button type="button" className="ml-1.5 text-[11px] text-primary underline-offset-2 hover:underline" aria-expanded={more === l.key} onClick={() => setMore(more === l.key ? null : l.key)}>{more === l.key ? 'Hide' : 'Months'}</button>
                )}
                {more === l.key && <div className="mt-1 max-w-md text-[11px] text-muted-foreground"><Parts list={why} /></div>}
              </td>
              <td className={cn(td, 'whitespace-nowrap tabular-nums')}>{h.at ? formatPulledAt(h.at) : ''}</td>
              <td className={cn(td, 'whitespace-nowrap')}>{!can ? 'Not asked' : n ? <span className="font-medium text-primary">{n.length > 1 ? `Fetches ${n.length} months` : 'Fetches'}</span> : <span className="text-muted-foreground">Kept as is</span>}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};

const mark = (cells: RunCell[], running: boolean) => {
  const c = 'mt-0.5 h-3.5 w-3.5 shrink-0';
  if (cells.some((x) => x.result === 'waiting')) return <Loader2 className={cn(c, 'text-muted-foreground', running && 'animate-spin')} aria-hidden />;
  if (cells.some((x) => x.result === 'failed')) return <XCircle className={cn(c, 'text-destructive-strong')} aria-hidden />;
  if (cells.some((x) => x.result === 'saved')) return <CheckCircle2 className={cn(c, 'text-success-strong')} aria-hidden />;
  return <MinusCircle className={cn(c, 'text-muted-foreground')} aria-hidden />;
};

/** The result of every item in the same few words, with the reason of each that was not saved. */
export const PullResults: React.FC<{ items: RunItem[]; now?: string | null; running?: boolean }> = ({ items, now, running = false }) => (
  <table className="w-full border-collapse text-xs" aria-label="Result of the portal pull">
    <thead><tr><th className={th}>From the portal</th><th className={th}>Result</th></tr></thead>
    <tbody>
      {items.map((i) => (
        <tr key={i.key} className={cn(running && now === i.label && 'bg-primary/5')}>
          <td className={cn(td, 'w-[46%]')}><span className="flex gap-1.5">{mark(i.cells, running && now === i.label)}<span className="font-medium">{i.label}</span></span></td>
          <td className={td}><Parts list={grouped(i.cells, resultWord)} /></td>
        </tr>
      ))}
    </tbody>
  </table>
);

const Kept: React.FC<{ kept: KeptFigure[] }> = ({ kept }) => (kept.length ? (
  <details className="rounded-md border px-3 py-2 text-xs" open={kept.length <= 6}>
    <summary className="cursor-pointer font-semibold">{kept.length} typed figure{kept.length === 1 ? '' : 's'} kept, different from the portal</summary>
    <table className="mt-1.5 w-full border-collapse">
      <thead><tr className="text-left text-muted-foreground"><th className="py-1 font-semibold">Figure</th><th className="py-1 text-right font-semibold">In the working</th><th className="py-1 text-right font-semibold">Portal</th></tr></thead>
      <tbody>{kept.map((k) => <tr key={k.label} className="border-t"><td className="py-1">{k.label}</td><td className="py-1 text-right tabular-nums">{fmtMoney(k.held)}</td><td className="py-1 text-right tabular-nums">{fmtMoney(k.portal)}</td></tr>)}</tbody>
    </table>
    <p className="mt-1 text-muted-foreground">To take the portal&apos;s figure, use Apply on the Portal data step and tick it.</p>
  </details>
) : null);

const CHOICES: Array<[PullChoice['kind'], string, string]> = [
  ['missing', 'Fetch what is missing', 'Not pulled yet, not whole, or read too long ago'],
  ['all', 'Fetch everything again', 'Every item and month, held ones too'],
  ['pick', 'Choose items', 'Tick them in the list'],
];

/** Asks once before the pull, follows it, and shows its result. `asked`: items another button opened it for. */
export const AnnualPullDialog: React.FC<{ open: boolean; onOpenChange: (o: boolean) => void; asked: PullKey[] | null; onAsk: (k: PullKey[] | null) => void }> = ({ open, onOpenChange, asked, onAsk }) => {
  const { client, financialYear, readOnly } = useWorkspace();
  const P = useAnnualPull()!;
  const { lines, run, results, last, kept } = P;
  const [kind, setKind] = useState<PullChoice['kind']>('missing');
  const [picked, setPicked] = useState<Set<PullKey>>(new Set());
  const [view, setView] = useState<'ask' | 'result'>('ask');
  useEffect(() => {
    if (!open) return;
    setKind(asked ? 'pick' : 'missing');
    setPicked(new Set(asked ?? []));
  }, [open, asked]);
  useEffect(() => { if (open) setView(run ? 'result' : 'ask'); }, [open, run?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const choice = useMemo<PullChoice>(() => (kind === 'pick' ? { kind, keys: [...picked] } : { kind }), [kind, picked]);
  const jobs = useMemo(() => (lines ? pullJobs(lines, choice) : []), [lines, choice]);
  const going = useMemo(() => new Map(jobs.map((j) => [j.key, j.period_months])), [jobs]);
  const left = !run && results ? leftOf(results) : [];
  const showResult = view === 'result' && !!results;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] max-w-4xl flex-col gap-3 overflow-hidden">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base"><CloudDownload className="h-4 w-4 text-primary" aria-hidden /> {showResult ? (run ? 'Pulling from the GST portal' : 'Last pull from the GST portal') : 'Pull everything for 9/9C'}</DialogTitle>
          <DialogDescription className="text-xs">
            <span className="font-medium text-foreground">{client.name}</span>, FY {financialYear}.{' '}
            {showResult
              ? run ? 'Type the CAPTCHA in the portal tab if it asks. You can close this window and go on working.' : last ? `Started ${formatPulledAt(last.startedAt)} by ${last.byName ?? 'Staff'}${last.finishedAt ? '' : '; its end was not recorded'}.` : ''
              : 'One login. What is not filed or not generated is skipped, the rest goes on, and a failure is tried once more at the end.'}
          </DialogDescription>
        </DialogHeader>

        {P.error && <Note tone="warn">Could not read what is held: {P.error}</Note>}
        {showResult ? (
          <>
            <p className="text-sm font-medium" role="status">{tallyWords(tally(results!))}{run?.now ? `. Now: ${run.now}` : ''}</p>
            <div className="min-h-0 flex-1 overflow-auto rounded-md border"><PullResults items={results!} now={run?.now} running={!!run} /></div>
            <Kept kept={kept} />
            {!run && last && last.filled > 0 && <p className="text-xs text-muted-foreground">{last.filled} figure{last.filled === 1 ? '' : 's'} went into the working by {last.filled === 1 ? 'itself' : 'themselves'}.</p>}
          </>
        ) : !lines ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Reading what is held…</div>
        ) : (
          <>
            <RadioGroup value={kind} onValueChange={(v) => setKind(v as PullChoice['kind'])} className="grid gap-1.5 sm:grid-cols-3">
              {CHOICES.map(([k, label, sub]) => (
                <Label key={k} className={cn('flex cursor-pointer items-start gap-2 rounded-md border p-2 text-xs', kind === k && 'border-primary bg-primary/5')}>
                  <RadioGroupItem value={k} className="mt-0.5" />
                  <span><span className="block font-semibold">{label}</span><span className="font-normal text-muted-foreground">{sub}</span></span>
                </Label>
              ))}
            </RadioGroup>
            <div className="min-h-0 flex-1 overflow-auto rounded-md border">
              <Ask lines={lines} kind={kind} picked={picked} going={going}
                onPick={(k, on) => setPicked((s) => { const n = new Set(s); if (on) n.add(k); else n.delete(k); return n; })} />
            </div>
            <p className="text-xs text-muted-foreground">
              {readOnly
                ? 'This working cannot be changed now: the data is saved to Reports and no figure of the working moves.'
                : 'Figures go into the working by themselves where the cell is blank or holds an earlier portal figure. A typed figure is kept and listed at the end.'}
            </p>
          </>
        )}

        <DialogFooter className="gap-2 sm:justify-between">
          <div>
            {!run && results && <Button variant="ghost" size="sm" onClick={() => setView(showResult ? 'ask' : 'result')}>{showResult ? 'New pull' : 'Last result'}</Button>}
            {run && <Button variant="ghost" size="sm" onClick={P.stopWatching} title="The portal tab goes on by itself; close it to stop the pull">Stop waiting</Button>}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Close</Button>
            {showResult && left.length > 0 && <Button size="sm" onClick={() => { onAsk(left); setKind('pick'); setPicked(new Set(left)); setView('ask'); }}>Fetch what is left ({left.length})</Button>}
            {!showResult && !run && <Button size="sm" disabled={!jobs.length} onClick={() => P.start(choice)}>{jobs.length ? `Start pull (${jobs.length} item${jobs.length === 1 ? '' : 's'})` : 'Nothing to fetch'}</Button>}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** The button, wherever a 9 / 9C screen asks the portal for something; shows the run while one goes on. */
export const AnnualPullButton: React.FC<{ keys?: PullKey[]; children?: React.ReactNode; className?: string; variant?: 'default' | 'outline'; disabled?: boolean; title?: string }> = ({ keys, children, className, variant = 'default', disabled, title }) => {
  const P = useAnnualPull();
  if (!P) return null;
  const t = P.run && P.results ? tally(P.results) : null;
  return (
    <Button type="button" size="sm" variant={P.run ? 'outline' : variant} className={className} title={title} disabled={disabled && !P.run} onClick={() => P.open(keys)}>
      {P.run ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" aria-hidden /> : <CloudDownload className="mr-1 h-3.5 w-3.5" aria-hidden />}
      {t ? `Pulling: ${t.saved + t.skipped + t.failed} of ${t.saved + t.skipped + t.failed + t.waiting} in` : children ?? 'Pull everything for 9/9C'}
    </Button>
  );
};
