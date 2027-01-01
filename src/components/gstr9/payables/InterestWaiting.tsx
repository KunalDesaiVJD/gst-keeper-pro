import React from 'react';
import { Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { PullKey } from '@/lib/gstr9/annualPull';
import { isInterestLine } from '@/lib/gstr9/autoInterest';
import { portalAllowed } from '@/lib/device';
import type { Tax } from '@/lib/gstr9/types';
import { fmtMoney } from '../grid/money';
import { rupees, sumTax } from '../overview/steps';
import { useAnnualPull } from '../portal/annualPullContext';
import { useWorkspace } from '../WorkspaceContext';
import { InterestOverrideControls } from './InterestOverrideControls';

const HEADS: Array<[keyof Tax, string]> = [['i', 'IGST'], ['c', 'CGST'], ['s', 'SGST'], ['x', 'Cess']];

/** What of the interest working a pull would settle. */
export function useInterestPull() {
  const { workings: w } = useWorkspace();
  const pull = useAnnualPull();
  const m = w.payables.autoInterest?.missing;
  const all: Array<{ key: PullKey; period_months: string[]; label: string }> = m ? [
    { key: 'gstr3b', period_months: m.returns, label: `GSTR-3B of ${m.returns.length} month(s)` },
    { key: 'cash', period_months: m.cash, label: `Cash ledger of ${m.cash.length} month(s)` },
    { key: 'credit', period_months: m.credit, label: `Credit ledger of ${m.credit.length} month(s)` },
  ] : [];
  const jobs = all.filter((j) => j.period_months.length);
  return { jobs, start: () => pull?.open(jobs.map((j) => j.key)) };
}

/** Interest the working found but does not add: it waits for a pull, or the working was locked before. */
export const InterestWaiting: React.FC = () => {
  const { workings: w } = useWorkspace();
  const { jobs, start } = useInterestPull();
  const list = w.payables.notCarried.filter((n) => n.why);
  const paidMore = w.payables.autoInterest ? sumTax(w.payables.autoInterest.paidMore) : 0;
  if (!list.length && !jobs.length && paidMore < 1) return null;
  return (
    <div className="space-y-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Interest u/s 50 not added to the payable</h3>
        {jobs.length > 0 && portalAllowed() && (
          <Button size="sm" variant="outline" className="h-7" onClick={start} title={jobs.map((j) => `${j.label}: ${j.period_months.join(', ')}`).join('\n')}>
            <Download className="mr-1 h-3.5 w-3.5" aria-hidden /> Pull what the interest needs
          </Button>
        )}
      </div>
      {list.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-sm" aria-label="Interest not added to the payable">
            <thead className="bg-muted text-muted-foreground">
              <tr>
                <th className="border-b px-2 py-1.5 text-left font-semibold">Interest</th>
                {HEADS.map(([h, l]) => <th key={h} className="w-24 border-b px-2 py-1.5 text-right font-semibold">{l}</th>)}
                <th className="w-24 border-b px-2 py-1.5 text-right font-semibold">Total</th>
              </tr>
            </thead>
            <tbody>
              {list.map((n, k) => (
                <tr key={`${n.key}-${k}`} className="align-top">
                  <td className="border-b px-2 py-1.5">
                    {n.label}
                    {isInterestLine(n.key) && <div className="mt-1"><InterestOverrideControls line={n.key} label={n.label} computed={n.value} /></div>}
                  </td>
                  {HEADS.map(([h]) => <td key={h} className="border-b px-2 py-1.5 text-right tabular-nums">{fmtMoney(n.value[h])}</td>)}
                  <td className="border-b px-2 py-1.5 text-right font-medium tabular-nums">{fmtMoney(sumTax(n.value))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {jobs.length > 0 && <p className="text-[11px] text-muted-foreground">Still to be pulled: {jobs.map((j) => `${j.label} (${j.period_months[0]}${j.period_months.length > 1 ? ` to ${j.period_months[j.period_months.length - 1]}` : ''})`).join('; ')}.</p>}
      {paidMore >= 1 && <p className="text-[11px] text-muted-foreground">The GSTR-3Bs paid {rupees(paidMore)} more interest than the working finds. It is only pointed out: it may belong to an earlier year or to a notice.</p>}
    </div>
  );
};

export default InterestWaiting;
