import React, { useEffect, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import { Badge } from '@/components/gstr9/badge';
import type { ReportDefinition } from '@/lib/reportRegistry';
import { loadPullCoverage, monthWords, type CoverageCell } from '@/lib/pullCoverage';

/**
 * A Pull, month by month, while it runs (12 Dec 2026, after KV Infocom's HSN
 * Pull): every month the Pull asked for, read from what the extension writes
 * as it goes (saved, the portal still preparing the file, failed), so a long
 * Pull shows where it stands instead of a spinner. Polls every 20 seconds and
 * stops once every month has an answer, or after 2.5 hours.
 */
export interface PullLiveRun {
  report: ReportDefinition;
  clientId: string | null;
  clientName: string | null;
  months: string[];
  /** ms: the Pull's start; only what was written after it counts as this Pull's answer. */
  startedAt: number;
}

type MonthState = 'saved' | 'preparing' | 'failed' | 'waiting';

const IST = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const after = (iso: string | null | undefined, ms: number) => !!iso && Date.parse(iso) >= ms - 5000;

function stateOf(cells: CoverageCell[], startedAt: number): { state: MonthState; text: string } {
  // A month is saved by this Pull only when every source the report reads was saved after the click.
  if (cells.length && cells.every((c) => (c.state === 'saved' || c.state === 'partial') && after(c.pulledAt, startedAt))) {
    const at = cells.map((c) => c.pulledAt!).sort().pop()!;
    return { state: 'saved', text: `Saved ${IST(at)}` };
  }
  const tried = cells.filter((c) => after(c.triedAt, startedAt));
  const failed = tried.find((c) => c.state === 'failed');
  if (failed) return { state: 'failed', text: failed.note || 'Failed' };
  // An older file is held, and this Pull has not brought the new one: say how its own try stands.
  const over = tried.find((c) => c.state === 'partial' && !after(c.pulledAt, startedAt));
  if (over) return { state: /still preparing/i.test(over.note || '') ? 'preparing' : 'failed', text: over.note || 'The earlier pull is kept' };
  const prep = tried.find((c) => /^Last Pull:/i.test(c.note || ''));
  if (prep) return { state: 'preparing', text: (prep.note || '').replace(/^Last Pull:\s*/i, '') };
  return { state: 'waiting', text: 'Not reached yet' };
}

const TONE: Record<MonthState, 'success' | 'warning' | 'destructive' | 'outline'> = { saved: 'success', preparing: 'warning', failed: 'destructive', waiting: 'outline' };
const WORD: Record<MonthState, string> = { saved: 'Saved', preparing: 'Portal preparing', failed: 'Not pulled', waiting: 'Waiting' };

export function PullLiveStatus({ run, onClose }: { run: PullLiveRun; onClose: () => void }) {
  const [rows, setRows] = useState<{ month: string; state: MonthState; text: string }[]>(() => run.months.map((m) => ({ month: m, state: 'waiting', text: 'Not reached yet' })));
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      try {
        const cov = await loadPullCoverage(run.report, { clientId: run.clientId, periods: run.months });
        if (!alive.current) return;
        const next = run.months.map((m) => {
          const cells = cov.cells.filter((c) => c.period === m && (!run.clientId || c.clientId === run.clientId));
          return { month: m, ...stateOf(cells, run.startedAt) };
        });
        setRows(next);
        setCheckedAt(Date.now());
        setError(null);
        // Every month answered (saved or failed), or a month the portal had not prepared written as the Pull's last word.
        const settled = next.every((r) => r.state === 'saved' || r.state === 'failed' || (r.state === 'preparing' && /Pull again/i.test(r.text)));
        if (settled || Date.now() - run.startedAt > 150 * 60 * 1000) { setDone(true); return; }
      } catch (err) {
        if (alive.current) setError(err instanceof Error ? err.message : String(err));
      }
      if (alive.current) timer = setTimeout(tick, 20000);
    };
    void tick();
    return () => { alive.current = false; if (timer) clearTimeout(timer); };
  }, [run]);

  const n = (s: MonthState) => rows.filter((r) => r.state === s).length;
  return (
    <div className="rounded-md border bg-card">
      <div className="flex items-center gap-2 border-b bg-muted px-3 py-1.5">
        {!done && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
        <div className="flex-1 text-xs font-semibold text-foreground/80">
          {done ? 'Pull finished' : 'Pull running'}: {run.report.title}{run.clientName ? ` · ${run.clientName}` : ''}
          <span className="ml-2 font-normal text-muted-foreground">
            {n('saved')} of {rows.length} saved{n('preparing') ? ` · ${n('preparing')} being prepared by the portal` : ''}{n('failed') ? ` · ${n('failed')} not pulled` : ''}
            {checkedAt ? ` · checked ${new Date(checkedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })} IST` : ''}
          </span>
        </div>
        <button type="button" aria-label="Close" className="rounded p-0.5 hover:bg-muted-foreground/10" onClick={onClose}>
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="grid grid-cols-1 gap-x-4 gap-y-1 px-3 py-2 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map((r) => (
          <div key={r.month} className="flex min-w-0 items-center gap-2 text-xs">
            <span className="w-16 shrink-0 font-medium tabular-nums">{monthWords(r.month)}</span>
            <Badge variant={TONE[r.state]} className="shrink-0 px-1.5 py-0 text-[11px]">{WORD[r.state]}</Badge>
            <span className="truncate text-muted-foreground" title={r.text}>{r.text}</span>
          </div>
        ))}
      </div>
      {(error || (done && rows.some((r) => r.state !== 'saved'))) && (
        <div className="border-t px-3 py-1.5 text-[11px] text-muted-foreground">
          {error ? `Could not read the months just now (${error}); trying again.` : 'Click Pull again and choose Fetch missing: only the months not saved are asked for; the portal keeps a file it has prepared, so they usually come at once.'}
        </div>
      )}
    </div>
  );
}
