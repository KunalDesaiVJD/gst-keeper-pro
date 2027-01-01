import React, { useMemo } from 'react';
import { interestPeriods, latestBalance, ledgerBook, ledgerMonthName, ledgerStateWords, notPulled, type LedgerBook, type LedgerMonth } from '@/lib/gstr9/ledgerMonths';
import { portalAllowed } from '@/lib/device';
import { cn } from '@/lib/utils';
import { formatPulledAt } from '@/lib/pullStamp';
import { fmtMoney } from '../grid/money';
import { rupees } from '../overview/steps';
import { AnnualPullButton } from '../portal/AnnualPullDialog';
import { useWorkspace } from '../WorkspaceContext';

const dmy = (iso: string) => iso.split('-').reverse().join('-');

/** Both electronic ledgers month by month, as the interest reads them; null until they are read. */
export function useLedgerBook(): LedgerBook | null {
  const { workings: w, financialYear } = useWorkspace();
  const src = w.ctx.interestSrc;
  return useMemo(() => (src ? ledgerBook(src, interestPeriods(financialYear, new Date(src.readAt))) : null), [src, financialYear]);
}
/** "₹4,210 at the end of Dec 2026; 3 months not pulled" */
export function ledgerLine(list: LedgerMonth[]): string {
  const b = latestBalance(list);
  const gone = notPulled(list).length;
  if (!b) return gone === list.length ? 'Not pulled' : 'No balance the entries prove';
  return `${rupees(b.balance)} at the end of ${ledgerMonthName(b.period)}${gone ? `; ${gone} month${gone === 1 ? '' : 's'} not pulled` : ''}`;
}

const th = 'border-b px-2 py-1.5 font-semibold';
const num = 'border-b px-2 py-1 text-right tabular-nums';
const Cells: React.FC<{ m: LedgerMonth }> = ({ m }) => {
  const words = ledgerStateWords(m);
  if (m.state === 'not_pulled' || m.state === 'failed') return <td colSpan={4} className="border-b border-l px-2 py-1 text-muted-foreground">{words}</td>;
  return (
    <>
      <td className={cn(num, 'border-l')}>{m.opening === null ? '' : fmtMoney(m.opening)}</td>
      <td className={num}>{m.credits ? fmtMoney(m.credits) : ''}</td>
      <td className={num}>{m.debits ? fmtMoney(m.debits) : ''}</td>
      <td className={cn(num, 'font-medium', m.state === 'gap' && 'text-destructive-strong')} title={[words, m.pulledAt ? `Pulled ${formatPulledAt(m.pulledAt)}` : ''].filter(Boolean).join('. ') || undefined}>
        {m.closing === null ? 'Not proved' : fmtMoney(m.closing)}
        {words && <span className="block text-[10px] font-normal text-muted-foreground">{words}</span>}
      </td>
    </>
  );
};

/** The balances the interest u/s 50 was worked on: what lay in each ledger, and the running months behind it. */
export const LedgerBalances: React.FC = () => {
  const { workings: w } = useWorkspace();
  const book = useLedgerBook();
  if (!book) return null;
  const A = w.payables.autoInterest;
  const gone = notPulled(book.cash).length + notPulled(book.credit).length;
  return (
    <div className="space-y-2 rounded-md border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Electronic ledgers behind the interest</h3>
        {gone > 0 && portalAllowed() && <AnnualPullButton keys={['cash', 'credit']} variant="outline" className="h-7">Pull both ledgers</AnnualPullButton>}
      </div>
      <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        <div><dt className="inline text-muted-foreground">Cash ledger: </dt><dd className="inline font-medium">{ledgerLine(book.cash)}</dd></div>
        <div><dt className="inline text-muted-foreground">Credit ledger: </dt><dd className="inline font-medium">{ledgerLine(book.credit)}</dd></div>
      </dl>
      {!!A?.cashUsed.length && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-sm" aria-label="Cash ledger balance used for each late GSTR-3B">
            <thead className="bg-muted text-muted-foreground">
              <tr>
                <th className={cn(th, 'text-left')}>GSTR-3B filed late</th><th className={cn(th, 'text-left')}>Due, filed</th>
                <th className={cn(th, 'text-right')}>Tax paid in cash</th><th className={cn(th, 'text-right')}>Lay in the cash ledger</th><th className={cn(th, 'text-right')}>Carries no interest</th>
              </tr>
            </thead>
            <tbody>
              {A.cashUsed.map((c) => (
                <tr key={c.period}>
                  <td className="border-b px-2 py-1">{ledgerMonthName(c.period)}</td>
                  <td className="border-b px-2 py-1 tabular-nums">{dmy(c.due)}, {dmy(c.filed)}</td>
                  <td className={num}>{fmtMoney(c.cash)}</td>
                  <td className={num}>{c.balance === null ? <span className="text-muted-foreground">{c.why ? c.why.charAt(0).toUpperCase() + c.why.slice(1) : 'Not known'}</span> : <>{fmtMoney(c.balance)}<span className="block text-[10px] text-muted-foreground">lowest, on {dmy(c.on!)}</span></>}</td>
                  <td className={cn(num, 'font-medium')}>{c.balance === null ? '' : fmtMoney(c.used)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {A?.creditUsed && (
        <p className="text-sm">Wrong credit was tested against the credit ledger from {dmy(A.creditUsed.from)} to {dmy(A.creditUsed.to)}: its lowest IGST, CGST and SGST balance was <span className="font-medium tabular-nums">{rupees(A.creditUsed.balance)}</span> on {dmy(A.creditUsed.on)}.</p>
      )}
      <details>
        <summary className="cursor-pointer text-xs font-medium text-primary">Running balance, month by month</summary>
        <div className="mt-1.5 max-h-96 overflow-auto rounded-md border">
          <table className="w-full min-w-[860px] border-collapse text-xs" aria-label="Running balance of both ledgers">
            <thead className="sticky top-0 bg-muted text-muted-foreground">
              <tr><th rowSpan={2} className={cn(th, 'text-left')}>Month</th><th colSpan={4} className={cn(th, 'border-l')}>Cash ledger</th><th colSpan={4} className={cn(th, 'border-l')}>Credit ledger</th></tr>
              <tr>{[0, 1].flatMap((k) => ['Opening', 'In', 'Out', 'Closing'].map((h, n) => <th key={`${k}${h}`} className={cn(th, 'text-right', n === 0 && 'border-l')}>{h}</th>))}</tr>
            </thead>
            <tbody>
              {book.cash.map((m, k) => <tr key={m.period} className="align-top"><td className="whitespace-nowrap border-b px-2 py-1">{ledgerMonthName(m.period)}</td><Cells m={m} /><Cells m={book.credit[k]} /></tr>)}
            </tbody>
          </table>
        </div>
        <p className="mt-1 text-[11px] text-muted-foreground">All heads together, as the portal shows them. Tax left out of a return, and reverse charge, get no relief from either balance (rule 88B(2)).</p>
      </details>
    </div>
  );
};
