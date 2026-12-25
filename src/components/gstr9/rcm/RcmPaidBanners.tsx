import React from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { InfoBanner } from '@/components/page';
import { newId } from '@/lib/gstr9/defaults';
import { MONTH_LABEL, totalTax } from '@/lib/gstr9/engine';
import { carriedCategory, type RcmCarried } from '@/lib/gstr9/rcmPaid';
import { FY_MONTHS, type MonthKey, type Tax } from '@/lib/gstr9/types';
import { fmtMoney } from '../grid/money';
import { useWorkspace } from '../WorkspaceContext';
import { useRcmCarried } from './useRcmCarried';
import { nextFY, previousFY, TAX_HEAD_LABEL, TAX_HEADS } from './rcmShared';

const headsText = (t: Tax): string =>
  TAX_HEADS.filter((h) => Math.abs(t[h]) > 0.004).map((h) => `${TAX_HEAD_LABEL[h]} ${fmtMoney(t[h])}`).join(', ');

/** RCM ITC goes with the payment: what this year leaves out, and what the previous year left for this one. */
const RcmPaidBanners: React.FC = () => {
  const { docs, workings, update, readOnly, financialYear } = useWorkspace();
  const { list, payment } = useRcmCarried();
  const W = workings.rcm;
  const prevFy = previousFY(financialYear);
  const cats = docs.rcm.categories;

  const broughtTax = (c: RcmCarried) => cats.filter((r) => r.prevId === c.id).reduce((a, r) => a + totalTax(W.categories[r.id]?.total ?? c.unpaid), 0);
  const missing = list.filter((c) => !cats.some((r) => r.prevId === c.id));
  const moved = list.filter((c) => cats.some((r) => r.prevId === c.id) && Math.abs(broughtTax(c) - totalTax(c.unpaid)) > 1);
  const sum = (rows: RcmCarried[]): Tax => rows.reduce((a, r) => ({ i: a.i + r.unpaid.i, c: a.c + r.unpaid.c, s: a.s + r.unpaid.s, x: a.x + r.unpaid.x }), { i: 0, c: 0, s: 0, x: 0 });

  const bringIn = () => {
    // The month it was paid: as Payables of the previous FY records it, else the first month the return pays more than the books hold.
    const shows = FY_MONTHS.find((m) => totalTax(W.diffMonths[m]) < -workings.tolerance);
    const month: MonthKey = payment?.month ?? shows ?? 'apr';
    const how = payment?.paidFor ?? 'prev_3b';
    update('rcm', (d) => ({
      ...d,
      categories: [...d.categories, ...missing.filter((c) => !d.categories.some((r) => r.prevId === c.id)).map((c) => carriedCategory(c, newId(), how, month, prevFy))],
    }), { action: `Brought in FY ${prevFy} RCM paid this year` });
    toast.success(`Added in ${MONTH_LABEL[month]}${payment?.month ? '' : '. Check the month it was paid on Part B'}${how === 'prev_drc03' ? ', as paid by DRC-03 (ITC only)' : ''}.`);
  };

  return (
    <>
      {missing.length > 0 && (
        <InfoBanner
          lead={`FY ${prevFy} left RCM unpaid at the year end.`}
          action={!readOnly && <Button type="button" size="sm" onClick={bringIn}>Bring in</Button>}
        >
          {headsText(sum(missing))}. Once paid in this year, its ITC is this year&apos;s (6C / 6D / 6F). Bring it in only if it has been paid.
        </InfoBanner>
      )}
      {moved.length > 0 && (
        <InfoBanner tone="warn" lead={`FY ${prevFy}'s unpaid RCM has changed.`}>
          {moved.map((c) => `${c.name}: brought in ${fmtMoney(broughtTax(c))}, now ${fmtMoney(totalTax(c.unpaid))}`).join('; ')}. Correct the row here.
        </InfoBanner>
      )}
      {totalTax(W.unpaidItc) > 0.004 && (
        <InfoBanner lead="ITC on unpaid RCM is left out.">
          {headsText(W.unpaidItc)} was not paid in FY {financialYear}&apos;s GSTR-3Bs, so its ITC is nowhere in this GSTR-9{workings.ctx.no9c ? '' : ' / 9C'}. It is available in FY {nextFY(financialYear)}, on payment.
        </InfoBanner>
      )}
      {!workings.ctx.rcmPaidLegacy && W.unpaid.missing.length > 0 && (
        <InfoBanner tone="warn" lead="RCM paid is not known for every month.">
          Fetch the GSTR-3B of {W.unpaid.missing.map((m) => MONTH_LABEL[m]).join(', ')}. Until then the ITC of the whole books RCM is taken.
        </InfoBanner>
      )}
      {totalTax(W.unpaid.offset) > workings.tolerance && (
        <InfoBanner tone="warn" lead="RCM short on one head is covered by tax paid on another.">
          {headsText(W.unpaid.offset)} of the books is not in 3.1(d), and other heads were paid above the books, so its ITC is still taken. If the extra is last year&apos;s RCM, add it on Expenses &amp; flows as a Previous FY row; if not, type the unpaid tax there.
        </InfoBanner>
      )}
      {totalTax(W.unpaid.left) > 1 && (
        <InfoBanner tone="warn" lead="ITC is taken on RCM the returns do not show as paid.">
          {headsText(W.unpaid.left)} more than typed under &quot;Tax not paid this FY&quot; is short in 3.1(d). Correct the typed figures, unless it was paid by DRC-03 within the year.
        </InfoBanner>
      )}
    </>
  );
};

export default RcmPaidBanners;
