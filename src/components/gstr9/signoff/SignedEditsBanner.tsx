import React from 'react';
import { StepNotice } from '../notices/StepNotices';
import { Button } from '@/components/ui/button';
import { signedEditsWords, type HsnChange } from '@/lib/gstr9/afterSignoff';
import { dmy } from '@/lib/gstr9/filedStatus';
import { PAYABLE_EPS } from '@/lib/gstr9/payables';
import { displayName } from '@/lib/gstr9/signoffFlow';
import { fmtMoney } from '../grid/money';
import { fmtWhen, rupees, useGoToStep } from '../overview/steps';
import { useWorkspace } from '../WorkspaceContext';
import { useSignedEdits, type SignedEditsView } from './useSignedEdits';

const STAGE_WORD = { prepared: 'marked prepared', verified: 'verified', locked: 'locked' } as const;

/** What the changes leave open now, in words; empty when nothing is. */
export function stillOpenWords(v: SignedEditsView, tolerance: number): string[] {
  return [
    v.hsnGap ? 'Table 17 does not tie to the turnover' : '',
    v.openLines ? `${v.openLines} difference${v.openLines === 1 ? ' needs' : 's need'} a reason` : '',
    v.balance > Math.max(tolerance, PAYABLE_EPS) ? `${rupees(v.balance)} is payable and not set off` : '',
  ].filter(Boolean);
}

export const hsnFigure = (f: HsnChange['now']): string => (f ? `₹${fmtMoney(f.taxable)}, tax ₹${fmtMoney(f.tax)}` : 'no row');

/** HSN lines then and now. */
const HsnThenNow: React.FC<{ list: HsnChange[]; then: string }> = ({ list, then }) => (
  <div className="mt-2 overflow-x-auto rounded-md border bg-card text-foreground">
    <table className="w-full min-w-[520px] border-collapse text-xs" aria-label="HSN lines then and now">
      <thead className="bg-muted text-muted-foreground">
        <tr>
          <th className="border-b px-2 py-1 text-left font-semibold">HSN</th>
          <th className="border-b px-2 py-1 text-right font-semibold">{then}: taxable</th>
          <th className="border-b px-2 py-1 text-right font-semibold">Tax</th>
          <th className="border-b px-2 py-1 text-right font-semibold">Now: taxable</th>
          <th className="border-b px-2 py-1 text-right font-semibold">Tax</th>
        </tr>
      </thead>
      <tbody>
        {list.map((h) => (
          <tr key={`${h.table}|${h.hsn}|${h.rate ?? ''}`}>
            <td className="border-b px-2 py-1">{h.hsn || 'No code'}{h.rate !== null ? ` at ${h.rate}%` : ''} <span className="text-muted-foreground">Table {h.table === 't17' ? '17' : '18'}</span></td>
            {[h.was?.taxable, h.was?.tax, h.now?.taxable, h.now?.tax].map((v, i) => (
              <td key={i} className="border-b px-2 py-1 text-right tabular-nums">{v === undefined ? '—' : fmtMoney(v)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

/** Steps that already show what is still payable, and how many differences are open. */
const SAYS_PAYABLE = ['overview', 'review', 'payables'];
const SAYS_OPEN = ['overview', 'review'];

/**
 * On the step's line once HSN, a reason or a set-off was changed after the sign-off (30 Dec 2026): what changed, by
 * whom, what it leaves open, and the HSN lines that no longer read as the filed GSTR-9 did. What the step says itself
 * (tax still to pay, open differences) is not said again. `editing` is why this person may still edit the working.
 */
export const SignedEditsBanner: React.FC<{ step: string; editing?: string | null }> = ({ step, editing }) => {
  const v = useSignedEdits();
  const { workings: w } = useWorkspace();
  const go = useGoToStep();
  const words = v ? signedEditsWords(v.edits) : '';
  const anyOpen = !!v && stillOpenWords(v, w.tolerance).length > 0;
  const open = v ? stillOpenWords({ ...v, balance: SAYS_PAYABLE.includes(step) ? 0 : v.balance, openLines: SAYS_OPEN.includes(step) ? 0 : v.openLines }, w.tolerance) : [];
  const owed = !!v && !SAYS_PAYABLE.includes(step) && v.balance > Math.max(w.tolerance, PAYABLE_EPS);
  return (
    <>
      {v && v.filedHsn.length > 0 && v.filed && (
        <StepNotice id="filedhsn" level="stop" short="HSN differs from the filed GSTR-9" lead={`HSN here differs from the GSTR-9 filed on ${dmy(v.filed.filedOn)}.`}>
          It was changed on or after that day. A filed GSTR-9 cannot be revised, so the return on the portal keeps the HSN it was filed with.
          <HsnThenNow list={v.filedHsn} then="When filed" />
        </StepNotice>
      )}
      {v && words && (
        <StepNotice
          id="signed"
          level={anyOpen ? 'todo' : 'info'}
          short={`Changed since ${STAGE_WORD[v.stage]}: ${words}`}
          lead={`Changed since it was ${STAGE_WORD[v.stage]}: ${words}.`}
          action={owed ? <Button size="sm" variant="outline" onClick={() => go('payables')}>Open Payables</Button>
            : v.openLines && step !== 'review' ? <Button size="sm" variant="outline" onClick={() => go('review')}>Open Review</Button> : undefined}
        >
          {v.edits.last ? `Last by ${displayName(v.edits.last.by ?? '') || 'someone'}, ${fmtWhen(v.edits.last.at)}. ` : ''}
          {open.length ? `Now ${open.join('; ')}, although the working is ${STAGE_WORD[v.stage]}. ` : anyOpen ? '' : 'Nothing is left open by it. '}
          {editing}
        </StepNotice>
      )}
      {!words && editing && (
        <StepNotice id="signed" level="info" short="Signed off: your changes are recorded">{editing}</StepNotice>
      )}
    </>
  );
};

export default SignedEditsBanner;
