// When each source a report reads was last pulled from the portal (table.pulls,
// from pullCoverage.ts): one line per source in the preview's header, the
// months that are partial, failed or not pulled tinted, and a month-by-month
// grid behind a toggle. Every time is India time (src/lib/pullStamp.ts), the
// same words the Excel's "Data pulls" sheet and the PDF's section print.
import React from 'react';
import { ChevronDown, ChevronRight, CloudDownload } from 'lucide-react';
import type { ReportPullStamp } from '@/utils/allClientsReports';
import { cn } from '@/lib/utils';
import {
  formatPulledAt, pullGrid, pullSummaryLine, PULL_STATE_LABEL, summarisePulls, worstState,
} from '@/lib/pullStamp';

const CHIP: Record<ReportPullStamp['state'], string> = {
  saved: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300',
  partial: 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300',
  failed: 'border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300',
  missing: 'border-border bg-muted text-muted-foreground',
};

const DOT: Record<ReportPullStamp['state'], string> = {
  saved: 'bg-emerald-500',
  partial: 'bg-amber-500',
  failed: 'bg-red-500',
  missing: 'bg-muted-foreground/50',
};

/** The tint of one part of a summary line (the parts naming partial / failed / missing months). */
const partState = (part: string): ReportPullStamp['state'] | null =>
  /^\d+ failed\b|last try failed/.test(part) ? 'failed'
    : /^\d+ incomplete\b/.test(part) ? 'partial'
      : /^\d+ not pulled\b|^not pulled$/.test(part) ? 'missing'
        : null;

export const PullStampsStrip: React.FC<{ pulls: ReportPullStamp[] }> = ({ pulls }) => {
  const [open, setOpen] = React.useState(false);
  const sources = React.useMemo(() => summarisePulls(pulls), [pulls]);
  const grid = React.useMemo(() => pullGrid(pulls), [pulls]);
  if (!pulls.length) return null;
  // The grid is worth a toggle only when there is more than one row to it.
  const gridWorthIt = grid.rows.length > 1;
  const showWho = grid.rows.some((r) => r.who);

  return (
    <div className="shrink-0 border-b bg-muted/30 px-4 py-2">
      <div className="flex items-start gap-2">
        <CloudDownload className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Data pulled</div>
          {sources.map((s) => {
            const line = pullSummaryLine(s);
            const parts = line.slice(s.source.length + 2).split(' · ');
            return (
              <div key={s.source} className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs leading-snug" title={line}>
                <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', DOT[worstState(s.stamps)])} aria-hidden />
                <span className="font-medium text-foreground">{s.source}</span>
                {parts.map((p, i) => {
                  const st = partState(p);
                  return st
                    ? <span key={i} className={cn('rounded border px-1.5 py-0.5 text-[11px] leading-none', CHIP[st])}>{p}</span>
                    : <span key={i} className="text-muted-foreground">{i > 0 && <span aria-hidden className="mr-1.5">·</span>}{p}</span>;
                })}
              </div>
            );
          })}
        </div>
        {gridWorthIt && (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
            Month by month
          </button>
        )}
      </div>

      {open && gridWorthIt && (
        <div className="mt-2 max-h-64 overflow-auto rounded-md border bg-background">
          <table className="w-full border-collapse text-[11px]">
            <thead className="sticky top-0 bg-muted">
              <tr>
                <th className="px-2 py-1 text-left font-medium text-muted-foreground">Period</th>
                {showWho && <th className="px-2 py-1 text-left font-medium text-muted-foreground">GSTIN / Client</th>}
                {grid.sources.map((src) => (
                  <th key={src} className="px-2 py-1 text-left font-medium text-muted-foreground">{src}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {grid.rows.map((r) => (
                <tr key={r.key} className="border-t">
                  <td className="whitespace-nowrap px-2 py-1 font-medium">{r.label}</td>
                  {showWho && <td className="whitespace-nowrap px-2 py-1 text-muted-foreground">{r.who ?? 'This client'}</td>}
                  {grid.sources.map((src) => {
                    const c = r.cells[src];
                    if (!c) return <td key={src} className="px-2 py-1 text-muted-foreground">–</td>;
                    const tip = [c.note, c.triedAt ? `Last try ${formatPulledAt(c.triedAt)}` : null].filter(Boolean).join(' · ');
                    return (
                      <td key={src} className="whitespace-nowrap px-2 py-1" title={tip || undefined}>
                        <span className={cn('mr-1.5 rounded border px-1 py-0.5 leading-none', CHIP[c.state])}>{PULL_STATE_LABEL[c.state]}</span>
                        <span className="text-muted-foreground">{c.pulledAt ? formatPulledAt(c.pulledAt) : c.triedAt ? `tried ${formatPulledAt(c.triedAt)}` : ''}</span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

export default PullStampsStrip;
