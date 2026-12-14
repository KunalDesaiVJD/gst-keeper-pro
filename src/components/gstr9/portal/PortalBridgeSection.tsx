import React, { useState } from 'react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { Download, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { compareVersions } from '@/lib/extensionVersion';
import { anyGap, periodWord, periodsOfFy, nextFyAmendPeriods, type BridgeRow, type BridgeTotalRow } from '@/lib/gstr9/portalBridge';
import type { ValTax } from '@/lib/gstr9/types';
import { Money, Note, SectionCard } from '../ui';
import { useWorkspace } from '../WorkspaceContext';
import type { PullBridge } from './Gstr9Section';
import { BridgeHints } from './BridgeHints';
import { bridgeQueryKey, usePortalBridge } from './usePortalBridge';

/** gstr1_full_pull (0.19.1) reads every section of a month; gstr1a_pull is 0.21.4's. */
const G1_MIN = '0.19.1';
const G1A_MIN = '0.21.4';

type PullKind = 'g1' | 'g1next' | 'g1a';
const PULL_LABEL: Record<PullKind, string> = { g1: 'GSTR-1 of this FY', g1next: 'GSTR-1 of next FY, April to November', g1a: 'GSTR-1A figures' };

/** The 3B line a GSTR-9 row is part of (3B has no row-wise split of 3.1(a)). */
const IN_3B: Partial<Record<BridgeRow['key'], string>> = {
  't4.b2c': '3.1(a)', 't4.b2b': '3.1(a)', 't4.exp': '3.1(b)', 't4.sez': '3.1(b)', 't4.deemed': '3.1(a)', 't4.at': '3.1(a)',
  't4.cr_nt': '3.1(a)/(b)', 't4.dr_nt': '3.1(a)/(b)', 't4.amd_pos': '3.1(a)/(b)', 't4.amd_neg': '3.1(a)/(b)',
  't4.ecom': '3.1.1', 't5.ecom_14': '3.1.1', 't5.zero_rtd': '3.1(b)', 't5.sez': '3.1(b)',
  't5.exmt': '3.1(c)', 't5.nil': '3.1(c)', 't5.non_gst': '3.1(e)',
};

const tax = (v: ValTax | null | undefined): number | null => (v ? v.i + v.c + v.s + v.x : null);
const th = 'border-b border-r px-2 py-1.5 text-right font-semibold text-muted-foreground whitespace-nowrap';
const td = 'border-b border-r px-2 py-1 text-right align-top tabular-nums whitespace-nowrap';

/**
 * Portal data › GSTR-9 vs GSTR-1 / 3B: the system-computed GSTR-9, row by row, against the
 * portal's own filed GSTR-1, GSTR-1A and GSTR-3B, with the likely cause of each gap.
 * Hints only (docs/GSTR9_9C_WORKINGS.md §18): no figure of the working is changed here.
 */
export const PortalBridgeSection: React.FC<{ bridge: PullBridge }> = ({ bridge: ext }) => {
  const { client, financialYear, readOnly } = useWorkspace();
  const { bridge, loading, error, refetch } = usePortalBridge();
  const qc = useQueryClient();
  const [ask, setAsk] = useState<PullKind | null>(null);

  if (loading) return <p className="px-1 text-xs text-muted-foreground">Reading the pulled GSTR-1 and GSTR-1A…</p>;
  if (error || !bridge) return <Note tone="warn">Could not read the pulled GSTR-1 / GSTR-1A: {error ?? 'unknown error'}.</Note>;

  const fyPeriods = periodsOfFy(financialYear);
  const nextPeriods = nextFyAmendPeriods(financialYear);
  // GSTR-1A exists from July 2024.
  const g1aPeriods = fyPeriods.filter((p) => Number(p.slice(3)) * 100 + Number(p.slice(0, 2)) >= 202407);
  const plan: Record<PullKind, { all: string[]; missing: string[]; mode: string; min: string }> = {
    g1: { all: fyPeriods, missing: bridge.g1Missing, mode: 'gstr1_full_pull', min: G1_MIN },
    g1next: { all: nextPeriods, missing: bridge.g1NextMissing, mode: 'gstr1_full_pull', min: G1_MIN },
    g1a: { all: g1aPeriods, missing: g1aPeriods.filter((p) => !bridge.g1aFiled.some((x) => x.period === p && x.figures)), mode: 'gstr1a_pull', min: G1A_MIN },
  };

  const start = (kind: PullKind, periods: string[]) => {
    setAsk(null);
    if (!periods.length) return;
    const p = plan[kind];
    if (!ext.ready) { toast.error('The GST Keeper browser extension was not detected. Install or enable it to pull from the portal.'); return; }
    if (!ext.version || compareVersions(ext.version, p.min) < 0) {
      toast.error(`Extension ${ext.version ? `v${ext.version}` : '(an old version)'} cannot pull ${PULL_LABEL[kind]}. Update it to v${p.min} or later (chrome://extensions → Reload).`);
      return;
    }
    ext.start({ mode: p.mode, period_month: periods[0], period_months: periods }, (ok, err) => {
      if (ok) toast.success(`A GST portal tab is opening for ${PULL_LABEL[kind]} (${periods.length} month${periods.length === 1 ? '' : 's'}). Use Refresh here when it finishes.`);
      else toast.error(`Could not start the pull: ${err || 'the extension did not answer'}`);
    });
  };

  const refresh = () => { void qc.invalidateQueries({ queryKey: bridgeQueryKey(client.id, financialYear) }); refetch(); };

  const coverage: Array<{ kind: PullKind; text: string; ok: boolean }> = [
    { kind: 'g1', text: `GSTR-1 ${bridge.g1Held.length}/12`, ok: !bridge.g1Missing.length },
    { kind: 'g1a', text: bridge.g1aFiled.length ? `GSTR-1A filed ${bridge.g1aFiled.length} · figures ${bridge.g1aFiled.filter((x) => x.figures).length}` : 'GSTR-1A none seen', ok: bridge.g1aFiled.every((x) => x.figures) },
    { kind: 'g1next', text: `Next FY GSTR-1 ${bridge.g1NextHeld.length}/8`, ok: !bridge.g1NextMissing.length },
  ];

  const rowCell = (v: number | null | undefined) => (v === null || v === undefined ? <span className="text-muted-foreground">—</span> : <Money value={v} signed />);
  const diffTone = (r: BridgeRow | BridgeTotalRow) => (r.diff && anyGap(r.diff, true) && !r.notCompared ? 'bg-warning/10 font-semibold' : '');

  return (
    <div className="space-y-3">
      <SectionCard
        title="System-computed GSTR-9 against GSTR-1, GSTR-1A and GSTR-3B"
        description="Why the portal's Table 4 / 5 differs from the monthly returns. Hints only: no figure of the working changes here."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {coverage.map((c) => (
              <button
                key={c.kind}
                type="button"
                disabled={readOnly}
                onClick={() => setAsk(c.kind)}
                title={`Pull ${PULL_LABEL[c.kind]}`}
                className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]', c.ok ? 'border-success/40 text-success-strong' : 'border-warning/50 text-foreground')}
              >
                <Download className="h-3 w-3" aria-hidden /> {c.text}
              </button>
            ))}
            <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={refresh}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Refresh
            </Button>
          </div>
        }
      >
        {ask && (
          <div className="rounded-md border bg-muted/40 px-3 py-2 text-xs">
            <p className="font-semibold">Pull {PULL_LABEL[ask]}?</p>
            <p className="mt-0.5 text-muted-foreground">
              Held: {plan[ask].all.filter((p) => !plan[ask].missing.includes(p)).map(periodWord).join(', ') || 'none'}. Missing: {plan[ask].missing.map(periodWord).join(', ') || 'none'}.
            </p>
            <div className="mt-1.5 flex flex-wrap gap-2">
              <Button size="sm" className="h-7 text-xs" disabled={!plan[ask].missing.length} onClick={() => start(ask, plan[ask].missing)}>Fetch missing ({plan[ask].missing.length})</Button>
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => start(ask, plan[ask].all)}>Re-pull all ({plan[ask].all.length})</Button>
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setAsk(null)}>Cancel</Button>
            </div>
          </div>
        )}

        <BridgeHints tab="portal" />

        <div className="overflow-x-auto rounded-md border">
          <table className="w-full min-w-[980px] border-collapse text-xs" aria-label="GSTR-9 against GSTR-1 and 3B, row by row">
            <thead className="bg-muted">
              <tr>
                <th className={cn(th, 'text-left')}>GSTR-9 row</th>
                <th className={th}>System computed</th>
                <th className={th}>GSTR-1 / IFF</th>
                <th className={th}>GSTR-1A</th>
                <th className={th}>3B</th>
                <th className={th}>Difference (value)</th>
                <th className={th}>Difference (tax)</th>
                <th className="border-b px-2 py-1.5 text-left font-semibold text-muted-foreground">Likely cause</th>
              </tr>
            </thead>
            <tbody>
              <tr className="bg-muted/60">
                <td colSpan={8} className="border-b px-2 py-1.5 text-left font-semibold">
                  GSTR-3B 3.1 against GSTR-9, year totals
                  <span className="ml-2 font-normal text-muted-foreground">3B has no row-wise split of 3.1(a), so its figures are compared here with the sum of the GSTR-9 rows each line covers.</span>
                </td>
              </tr>
              {bridge.totals.map((r) => (
                <tr key={r.key}>
                  <td className="border-b border-r px-2 py-1 align-top">
                    <div className="font-medium">{r.label}</div>
                    <div className="text-[11px] text-muted-foreground">{r.rowsText}</div>
                  </td>
                  <td className={td}>{rowCell(r.calc?.t)}</td>
                  <td className={td}>{rowCell(r.g1.t)}</td>
                  <td className={td}>{rowCell(r.g1a.t)}</td>
                  <td className={td}>
                    {rowCell(r.threeB?.t)}
                    {r.hasTax && r.threeB && <div className="text-[11px] text-muted-foreground">tax <Money value={tax(r.threeB) ?? 0} /></div>}
                  </td>
                  <td className={cn(td, diffTone(r))}>{rowCell(r.diff?.t)}</td>
                  <td className={cn(td, diffTone(r))}>{r.hasTax ? rowCell(tax(r.diff)) : rowCell(null)}</td>
                  <td className="border-b px-2 py-1 align-top text-[11px] text-muted-foreground">{r.cause ?? r.notCompared ?? ''}</td>
                </tr>
              ))}
              <tr className="bg-muted/60">
                <td colSpan={8} className="border-b px-2 py-1.5 text-left font-semibold">
                  Row by row
                  <span className="ml-2 font-normal text-muted-foreground">Only 4G has a 3B figure of its own; every other row is in a 3B total above.</span>
                </td>
              </tr>
              {bridge.rows.map((r) => (
                <tr key={r.key}>
                  <td className="border-b border-r px-2 py-1 align-top">{r.label}</td>
                  <td className={td}>{rowCell(r.calc?.t)}</td>
                  <td className={td}>{r.key === 't4.rchrg' ? rowCell(null) : rowCell(r.g1.t)}</td>
                  <td className={td}>{r.key === 't4.rchrg' ? rowCell(null) : rowCell(r.g1a.t)}</td>
                  <td className={td}>{r.threeB ? rowCell(r.threeB.t) : IN_3B[r.key] ? <span className="text-[11px] text-muted-foreground">in 3B {IN_3B[r.key]} ↑</span> : rowCell(null)}</td>
                  <td className={cn(td, diffTone(r))}>{r.notCompared && r.key !== 't4.rchrg' && !r.diff ? rowCell(null) : rowCell(r.diff?.t)}</td>
                  <td className={cn(td, diffTone(r))}>{r.hasTax ? rowCell(tax(r.diff)) : rowCell(null)}</td>
                  <td className="border-b px-2 py-1 align-top text-[11px] text-muted-foreground">{r.cause ?? r.notCompared ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </SectionCard>

      <SectionCard title="GSTR-1 tax against 3B tax, month by month" description="Table 4 is built from GSTR-1 and Table 9 from 3B, so a month that differs here makes 4N tax and Table 9 differ by the same amount.">
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full min-w-[820px] border-collapse text-xs" aria-label="GSTR-1 tax against 3B tax by month">
            <thead className="bg-muted">
              <tr>
                <th className={cn(th, 'text-left')}>Month</th>
                <th className={th}>GSTR-1 tax</th>
                <th className={th}>GSTR-1A tax</th>
                <th className={th}>3B 3.1(a)+(b) tax</th>
                <th className={th}>3B − GSTR-1</th>
                <th className="border-b px-2 py-1.5 text-left font-semibold text-muted-foreground">Likely cause</th>
              </tr>
            </thead>
            <tbody>
              {bridge.months.map((m) => (
                <tr key={m.period}>
                  <td className="border-b border-r px-2 py-1">{periodWord(m.period)}</td>
                  <td className={td}>{rowCell(tax(m.g1Tax))}</td>
                  <td className={td}>{rowCell(tax(m.g1aTax))}</td>
                  <td className={td}>{rowCell(tax(m.threeBTax))}</td>
                  <td className={cn(td, m.diff && anyGap(m.diff, false) && 'bg-warning/10 font-semibold')}>{rowCell(tax(m.diff))}</td>
                  <td className="border-b px-2 py-1 text-[11px] text-muted-foreground">{m.cause ?? (m.g1Tax ? '' : 'GSTR-1 not pulled')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {(bridge.priorFyAmendments.count > 0 || bridge.nextFyAmendments.count > 0) && (
          <Note tone="info">
            Amendments across the year end: {bridge.priorFyAmendments.count} line(s) of an earlier FY&apos;s documents amended in this FY (in this year&apos;s 4K / 4L);{' '}
            {bridge.nextFyAmendments.count} line(s) of this FY&apos;s documents amended or noted in next FY&apos;s GSTR-1 (not in this year&apos;s calc: Tables 10 / 11).
          </Note>
        )}
      </SectionCard>
    </div>
  );
};
