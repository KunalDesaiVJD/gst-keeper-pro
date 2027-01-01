import React from 'react';
import { StepNotice } from '../notices/StepNotices';
import { ArrowRight } from 'lucide-react';
import { PAYABLE_EPS, SIDE_LABEL, type PayableSide } from '@/lib/gstr9/payables';
import { rupees, sumTax, useGoToStep } from '../overview/steps';
import { useWorkspace } from '../WorkspaceContext';

/**
 * What the client still has to pay once every DRC-03 and GSTR-3B effect in the register is set off, said
 * plainly wherever the year is looked at (Overview, Review, Payables). It reads the live workings, so it
 * moves the moment a figure on any step, the capital goods register or the set-off register moves.
 *
 * Also flags what a working computes as payable but Payables does not carry (Rule 42 switched off), and
 * books-vs-portal lines closed as "Paid through DRC-03" whose tax is more than Payables carries.
 */
export const PayableAlert: React.FC<{ where: 'overview' | 'review' | 'payables' }> = ({ where }) => {
  const { workings: w } = useWorkspace();
  const go = useGoToStep();
  const P = w.payables;
  const payable = sumTax(P.totals.payable);
  const balance = sumTax(P.totals.balance);
  const setOff = sumTax(P.totals.setOff);
  const notCarried = P.notCarried ?? [];
  const drc03Lines = P.drc03Lines ?? [];
  // Each difference once: a month line and the year line of the same ITC are one DRC-03, not two (drc03TaxOnce).
  const drc03Tax = P.drc03Tax ? sumTax(P.drc03Tax) : drc03Lines.reduce((a, l) => a + sumTax(l.tax), 0);
  const drc03Raw = drc03Lines.reduce((a, l) => a + sumTax(l.tax), 0);
  const drc03Twins = drc03Raw - drc03Tax > w.tolerance + 1e-9;
  const drc03Short = drc03Tax - payable > w.tolerance + 1e-9;
  const open = (extra?: Record<string, string>) => go('payables', { payablestab: 'disclosure', ...extra });

  const sides = (['output', 'input'] as PayableSide[])
    .map((side) => ({
      side,
      bal: sumTax(P[side].balance),
      parts: P[side].components.filter((c) => sumTax(c.value) > PAYABLE_EPS),
    }))
    .filter((s) => s.bal > PAYABLE_EPS);

  const warnings: Array<{ id: string; short: string; node: React.ReactNode }> = [];
  // Interest that waits for a pull or came after the lock: one message; each line is on Payables (InterestWaiting).
  const waits = notCarried.filter((n) => n.why);
  if (waits.length) {
    const sum = waits.reduce((a, n) => a + sumTax(n.value), 0);
    const pulls = waits.some((n) => n.why === 'pull');
    warnings.push({ id: 'interestwaits', short: pulls ? 'Interest waits for a pull' : `Interest of ${rupees(sum)} found after the lock`, node: (
      <span key="interestwaits">
        {waits.map((n) => `${n.label}${sumTax(n.value) > PAYABLE_EPS ? ` (${rupees(sumTax(n.value))})` : ''}`).join('. ')}. It is not in the payable.
        {where !== 'payables' && <button type="button" className="ml-1 text-primary hover:underline" onClick={() => open()}>Open Payables</button>}
      </span>
    ) });
  }
  notCarried.filter((n) => !n.why).forEach((n) => warnings.push({ id: `nc.${n.key}`, short: `${rupees(sumTax(n.value))} worked out but not in Payables`, node: n.key === 'r86b' ? (
    <span key={n.key}>
      {n.label}: <span className="font-semibold tabular-nums">{rupees(sumTax(n.value))}</span> is not in Payables.
      <button type="button" className="ml-1 text-primary hover:underline" onClick={() => go('gstr9', { gstr9tab: '9' })}>Open Rule 86B</button>
    </span>
  ) : (
    <span key={n.key}>
      {n.label}: <span className="font-semibold tabular-nums">{rupees(sumTax(n.value))}</span> is not in Payables. Switch the working on, or confirm the client owes nothing under it.
      <button type="button" className="ml-1 text-primary hover:underline" onClick={() => go('itc', { itctab: 'rule42' })}>Open Rule 42/43</button>
    </span>
  ) }));
  if (drc03Short) {
    warnings.push({ id: 'drc03short', short: 'Payables carries less than the DRC-03 reasons', node: (
      <span key="drc03">
        {drc03Lines.length === 1 ? '1 books-vs-portal line is' : `${drc03Lines.length} books-vs-portal lines are`} closed as “Paid through DRC-03” for{' '}
        <span className="font-semibold tabular-nums">{rupees(drc03Tax)}</span> of tax{drc03Twins ? ' (a month and its year line counted once)' : ''}, but Payables carries only{' '}
        <span className="font-semibold tabular-nums">{rupees(payable)}</span>. Put the rest on its side in Annexure-3 row 4 (other payments), so the DRC-03 is set off against it.
        <button type="button" className="ml-1 text-primary hover:underline" onClick={() => go('annexures')}>Open Annexure-3</button>
      </span>
    ) });
  }

  const owe = balance > w.tolerance;
  // On Payables the "Client still has to pay" tile, next to Record a set-off, says it (§71).
  const say = where !== 'payables' && balance > PAYABLE_EPS;
  return (
    <>
      {say && (
        <StepNotice
          id="payable"
          level={owe ? 'stop' : 'todo'}
          short={`${rupees(balance)} still to pay`}
          lead={<span className={owe ? 'text-destructive-strong' : undefined}>The client still has to pay <span className="tabular-nums">{rupees(balance)}</span></span>}
          action={
            <button type="button" className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-primary" onClick={() => open()}>
              Open Payables <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </button>
          }
        >
          after <span className="tabular-nums">{rupees(setOff)}</span> of <span className="tabular-nums">{rupees(payable)}</span> was set off by DRC-03 / GSTR-3B effect.
          {!owe && ` Within the ${rupees(w.tolerance)} tolerance, but not paid.`}
          {' '}Pay it by DRC-03 (or give the effect in a GSTR-3B) and record it in Payables.
          {sides.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
              {sides.map((s) => (
                <li key={s.side}>
                  <span className="font-medium text-foreground">{SIDE_LABEL[s.side]}: {rupees(s.bal)} left</span>
                  {s.parts.length > 0 && (
                    <span>, from {s.parts.map((c) => `${c.label.replace(/ \(.*?\)$/, '').replace(/:.*$/, '')} ${rupees(sumTax(c.value))}`).join(' · ')}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </StepNotice>
      )}
      {warnings.map((x) => <StepNotice key={x.id} id={x.id} level="todo" short={x.short}>{x.node}</StepNotice>)}
    </>
  );
};

export default PayableAlert;
