// Every Reports Hub Pull asks first (30 Nov 2026): the period range, a month by
// month list of what is held (with its last pull date and time) and what this
// Pull will fetch, and the choice between fetching only what is missing,
// pulling every month again, or picking months. Nothing starts until the
// person presses Start pull, so a run of fewer months than the year is never a
// surprise.
import React from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Label } from '@/components/ui/label';
import { AlertTriangle, CloudDownload, Info, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { PullJob, PullPlan, ReportDefinition } from '@/lib/reportRegistry';
import {
  forcedPlan, monthWords, monthsRange, planMonths, runsQueue, PULL_QUEUE_VERSION,
  type CoverageCell, type PullChoice, type PullCoverage,
} from '@/lib/pullCoverage';
import { formatPulledAt } from '@/lib/pullStamp';
import { describeJob } from '@/utils/gstr2aVs2bReports';
import { portalAllowed } from '@/lib/device';
import { DeskOnlyNote } from '@/components/phone/DeskOnlyNote';

export interface PullConfirmState {
  report: ReportDefinition;
  clientName: string | null;
  coverage: PullCoverage;
  /** The report's own plan: only what is missing (or the action asked for). */
  plan: PullPlan;
  /** The action button that opened it (e.g. "Re-pull every month"), if any. */
  actionLabel?: string | null;
}

export interface PullConfirmDialogProps {
  state: PullConfirmState | null;
  loading: boolean;
  extVersion: string | null;
  onCancel: () => void;
  onConfirm: (plan: PullPlan, choice: PullChoice) => void;
}

const STATE_WORDS: Record<CoverageCell['state'], string> = { saved: 'Pulled', partial: 'Incomplete', failed: 'Last pull failed', missing: 'Not pulled' };
const STATE_TONE: Record<CoverageCell['state'], string> = {
  saved: 'bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-200 dark:ring-emerald-900',
  partial: 'bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900',
  failed: 'bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/40 dark:text-red-200 dark:ring-red-900',
  missing: 'bg-muted text-muted-foreground ring-border',
};

const Cell: React.FC<{ c: CoverageCell | undefined }> = ({ c }) => {
  if (!c) return <span className="text-muted-foreground">·</span>;
  return (
    <div className="flex flex-col items-start gap-0.5" title={c.note ?? undefined}>
      <span className={cn('rounded px-1.5 py-0.5 text-[10px] font-semibold ring-1 ring-inset', STATE_TONE[c.state])}>{STATE_WORDS[c.state]}</span>
      {c.pulledAt && <span className="text-[10px] tabular-nums text-muted-foreground">{formatPulledAt(c.pulledAt)}</span>}
      {!c.pulledAt && c.triedAt && <span className="text-[10px] tabular-nums text-muted-foreground">tried {formatPulledAt(c.triedAt)}</span>}
      {(c.state === 'partial' || c.state === 'failed' || (c.state === 'missing' && c.note)) && c.note && (
        <span className={cn('max-w-[16rem] text-[10px] leading-snug', c.state === 'partial' ? 'text-amber-800 dark:text-amber-300' : c.state === 'failed' ? 'text-red-700 dark:text-red-300' : 'text-muted-foreground')}>{c.note}</span>
      )}
      {c.pulledAt && c.triedAt && <span className="text-[10px] tabular-nums text-red-700 dark:text-red-300">failed again {formatPulledAt(c.triedAt)}</span>}
    </div>
  );
};

/** The rows of the grid: one per period key (month, year or "All periods"), per client when several. */
function gridRows(cov: PullCoverage) {
  const keys: { clientId: string; who: string | null; period: string | null; label: string }[] = [];
  const seen = new Set<string>();
  for (const c of cov.cells) {
    const k = `${c.clientId}|${c.period ?? ''}`;
    if (seen.has(k)) continue;
    seen.add(k);
    keys.push({ clientId: c.clientId, who: c.who ?? null, period: c.period, label: c.periodLabel });
  }
  const order = (p: string | null) => {
    if (!p) return -1;
    const m = /^(\d{2})\/(\d{4})$/.exec(p);
    if (m) return Number(m[2]) * 12 + Number(m[1]);
    const fy = /FY (\d{4})/.exec(p);
    return fy ? (Number(fy[1]) + 1) * 12 + 3.5 : 0;
  };
  const clientOrder = new Map(cov.clients.map((c, i) => [c.id, i]));
  keys.sort((a, b) => (clientOrder.get(a.clientId)! - clientOrder.get(b.clientId)!) || order(a.period) - order(b.period));
  return keys;
}

const jobLine = (j: PullJob) => describeJob(j);

export const PullConfirmDialog: React.FC<PullConfirmDialogProps> = ({ state, loading, extVersion, onCancel, onConfirm }) => {
  const [kind, setKind] = React.useState<PullChoice['kind']>('missing');
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  React.useEffect(() => {
    setKind('missing');
    setPicked(new Set(state?.coverage.incomplete ?? []));
  }, [state]);

  const cov = state?.coverage ?? null;
  const months = cov?.months ?? [];
  const byMonth = cov?.scope === 'selected' || cov?.scope === 'fy' || cov?.scope === 'fy-ledger';
  const canForce = !!state && byMonth && months.length > 0 && forcedPlan(state.report, state.coverage, months, extVersion) !== null;

  const plan: PullPlan | null = React.useMemo(() => {
    if (!state) return null;
    if (kind === 'missing' || !canForce) return state.plan;
    const ms = kind === 'all' ? months : months.filter((m) => picked.has(m));
    return forcedPlan(state.report, state.coverage, ms, extVersion);
  }, [state, kind, picked, months, canForce, extVersion]);

  const fetching = React.useMemo(() => planMonths(plan), [plan]);
  const queue = runsQueue(extVersion);
  const jobs = plan?.jobs ?? [];
  const allClientsJobs = jobs.filter((j) => j.clientIds).length;
  const runsNow = queue && !allClientsJobs ? jobs.length : Math.min(1, jobs.length);
  const rows = cov ? gridRows(cov) : [];
  const cellOf = (clientId: string, period: string | null, key: string) =>
    cov?.cells.find((c) => c.clientId === clientId && c.period === period && c.key === key);
  const multi = (cov?.clients.length ?? 0) > 1;
  const pickedCount = months.filter((m) => picked.has(m)).length;
  const willFetch = (period: string | null) => {
    if (!period) return jobs.length ? 'Yes' : '';
    const fy = /^FY (\d{4})/.exec(period);
    if (fy) {
      const end = `03/${Number(fy[1]) + 1}`;
      return fetching.get(end) ? [...fetching.get(end)!].join(', ') : '';
    }
    return fetching.get(period) ? [...fetching.get(period)!].join(', ') : '';
  };

  return (
    <Dialog open={!!state || loading} onOpenChange={(o) => { if (!o) onCancel(); }}>
      <DialogContent className="max-w-4xl max-h-[90vh] overflow-hidden flex flex-col gap-3">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <CloudDownload className="h-4 w-4 text-primary" />
            Pull from the GST portal{state ? `: ${state.report.title}` : ''}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {state ? (
              <>
                {state.clientName ? <><span className="font-medium text-foreground">{state.clientName}</span> · </> : null}
                Period: <span className="font-medium text-foreground">{state.coverage.rangeLabel}</span>
                {state.coverage.notYet.length ? <> · {monthsRange(state.coverage.notYet)} cannot be pulled yet (not filed or not started)</> : null}
              </>
            ) : 'Checking what is already pulled…'}
          </DialogDescription>
        </DialogHeader>

        {loading && !state ? (
          <div className="flex items-center gap-2 py-10 justify-center text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Reading what is already saved…</div>
        ) : state && cov ? (
          <>
            <div className="min-h-0 flex-1 overflow-auto rounded-md border">
              <table className="w-full text-xs">
                <thead className="sticky top-0 z-10 bg-muted/80 backdrop-blur">
                  <tr className="text-left">
                    {kind === 'pick' && <th className="w-8 px-2 py-1.5" />}
                    <th className="px-2 py-1.5 font-semibold">{cov.scope === 'none' ? 'Data' : cov.scope === 'once-per-fy' ? 'Year' : 'Month'}</th>
                    {cov.sources.map((s) => <th key={s} className="px-2 py-1.5 font-semibold">{cov.cells.find((c) => c.key === s)?.source ?? s}</th>)}
                    <th className="px-2 py-1.5 font-semibold">This pull fetches</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const newClient = multi && (i === 0 || rows[i - 1].clientId !== r.clientId);
                    const isMonth = !!r.period && /^\d{2}\/\d{4}$/.test(r.period);
                    const fetch = willFetch(r.period);
                    return (
                      <React.Fragment key={`${r.clientId}|${r.period}`}>
                        {newClient && (
                          <tr className="bg-muted/40"><td colSpan={cov.sources.length + 2 + (kind === 'pick' ? 1 : 0)} className="px-2 py-1 font-semibold">{r.who ?? (cov.clients[0]?.name || 'Client picked')}</td></tr>
                        )}
                        <tr className={cn('border-t align-top', fetch && 'bg-primary/5')}>
                          {kind === 'pick' && (
                            <td className="px-2 py-1.5">
                              {isMonth && (multi ? i === rows.findIndex((x) => x.period === r.period) : true) && (
                                <Checkbox
                                  checked={picked.has(r.period!)}
                                  aria-label={`Pull ${r.label}`}
                                  onCheckedChange={(v) => setPicked((cur) => { const n = new Set(cur); if (v) n.add(r.period!); else n.delete(r.period!); return n; })}
                                />
                              )}
                            </td>
                          )}
                          <td className="px-2 py-1.5 font-medium whitespace-nowrap">{r.label}</td>
                          {cov.sources.map((s) => <td key={s} className="px-2 py-1.5"><Cell c={cellOf(r.clientId, r.period, s)} /></td>)}
                          <td className="px-2 py-1.5 text-[11px]">{fetch ? <span className="font-medium text-primary">{fetch}</span> : <span className="text-muted-foreground">Kept as is</span>}</td>
                        </tr>
                      </React.Fragment>
                    );
                  })}
                  {!rows.length && (
                    <tr><td colSpan={cov.sources.length + 2} className="px-2 py-6 text-center text-muted-foreground">Nothing this report reads is kept by month: the Pull fetches the client's current data.</td></tr>
                  )}
                </tbody>
              </table>
            </div>

            <RadioGroup value={canForce ? kind : 'missing'} onValueChange={(v) => setKind(v as PullChoice['kind'])} className="grid gap-1.5 sm:grid-cols-3">
              <Label className={cn('flex cursor-pointer items-start gap-2 rounded-md border p-2 text-xs', kind === 'missing' && 'border-primary bg-primary/5')}>
                <RadioGroupItem value="missing" className="mt-0.5" />
                <span>
                  <span className="block font-semibold">{state.actionLabel ?? (byMonth ? 'Fetch only what is missing' : 'Pull now')}</span>
                  <span className="text-muted-foreground">
                    {state.actionLabel ? 'As the button says.' : byMonth
                      ? (cov.incomplete.length ? `${cov.incomplete.length} of ${months.length} month${months.length === 1 ? '' : 's'} not held in full.` : 'Everything is held: the report picks what to refresh.')
                      : 'Fetches the latest from the portal.'}
                  </span>
                </span>
              </Label>
              {canForce && (
                <Label className={cn('flex cursor-pointer items-start gap-2 rounded-md border p-2 text-xs', kind === 'all' && 'border-primary bg-primary/5')}>
                  <RadioGroupItem value="all" className="mt-0.5" />
                  <span>
                    <span className="block font-semibold">Re-pull all {months.length} month{months.length === 1 ? '' : 's'}</span>
                    <span className="text-muted-foreground">Every source of {monthsRange(months)}, months already pulled included.</span>
                  </span>
                </Label>
              )}
              {canForce && (
                <Label className={cn('flex cursor-pointer items-start gap-2 rounded-md border p-2 text-xs', kind === 'pick' && 'border-primary bg-primary/5')}>
                  <RadioGroupItem value="pick" className="mt-0.5" />
                  <span>
                    <span className="block font-semibold">Pick months</span>
                    <span className="text-muted-foreground">{kind === 'pick' ? `${pickedCount} picked: tick them in the list.` : 'Tick the months to pull in the list.'}</span>
                  </span>
                </Label>
              )}
            </RadioGroup>

            <div className="rounded-md border bg-muted/30 p-2 text-xs space-y-1">
              <div className="font-semibold">
                {jobs.length ? `This Pull runs ${jobs.length} job${jobs.length === 1 ? '' : 's'} in the portal tab:` : 'Nothing to fetch with this choice.'}
              </div>
              {jobs.length > 0 && (
                <ol className="list-decimal pl-5 space-y-0.5">
                  {jobs.map((j, i) => (
                    <li key={i} className={cn(i >= runsNow && 'text-muted-foreground')}>
                      {jobLine(j)}{i >= runsNow ? ' (next click)' : ''}
                    </li>
                  ))}
                </ol>
              )}
              {plan?.note && <p className="flex gap-1.5 text-muted-foreground"><Info className="mt-0.5 h-3 w-3 shrink-0" />{plan.note}</p>}
              {plan?.blocked && <p className="flex gap-1.5 text-destructive"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />{plan.blocked}</p>}
              {jobs.length > runsNow && (
                <p className="flex gap-1.5 text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  {allClientsJobs
                    ? 'The all-clients run takes one month at a time: this click pulls the first; click Pull again for the next.'
                    : `Extension ${extVersion ?? '(not found)'} runs one job per click: this click runs job 1, and Pull again runs the rest. Update to ${PULL_QUEUE_VERSION} or later to run them all in one go.`}
                </p>
              )}
              <p className="text-muted-foreground">Type the CAPTCHA once at login{multi ? ' (once for each other GSTIN or client)' : ''}. Times are Indian Standard Time.</p>
            </div>
          </>
        ) : null}

        {/* Phone app: what is held may be read; a Pull never starts here (the owner, 19 Dec 2026). */}
        {!portalAllowed() ? <DeskOnlyNote kind="pull" /> : null}
        <DialogFooter className="gap-2">
          <Button variant="outline" size="sm" onClick={onCancel}>{portalAllowed() ? 'Cancel' : 'Close'}</Button>
          {portalAllowed() && <Button
            size="sm"
            disabled={!state || !plan || !jobs.length || (kind === 'pick' && !pickedCount)}
            onClick={() => { if (state && plan) onConfirm(plan, kind === 'pick' ? { kind, months: months.filter((m) => picked.has(m)) } : { kind } as PullChoice); }}
          >
            <CloudDownload className="mr-1.5 h-3.5 w-3.5" />
            Start pull{jobs.length ? ` (${runsNow} job${runsNow === 1 ? '' : 's'})` : ''}
          </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** Month words, for the page's toasts. */
export const monthList = (ms: string[]): string => ms.map(monthWords).join(', ');
