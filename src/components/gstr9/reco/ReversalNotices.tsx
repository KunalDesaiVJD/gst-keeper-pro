import React from 'react';
import { OWN_POSITION } from '@/lib/gstr9/reversalOverride';
import { fmtMoney } from '../grid/money';
import { StepNotice } from '../notices/StepNotices';
import { taxSum, type useReversalOverride } from './useReversalOverride';

/** What a typed Rule 42 / 43 reversal has to say on the step's line of messages, desktop and phone (§71, §72). */
export const ReversalNotices: React.FC<{ o: ReturnType<typeof useReversalOverride> }> = ({ o }) => (
  <>
    {o.rows.filter((r) => r.over).map((r) => (
      <StepNotice key={r.rule} id={`over${r.rule}`} level={r.moved ? 'todo' : 'info'} lead={`Rule ${r.rule} reversal is typed over the computed figure.`}
        short={r.moved ? `Rule ${r.rule}: computed figure changed since yours was typed` : `Rule ${r.rule} reversal typed by the firm`}>
        {r.moved && `Computed was ${fmtMoney(taxSum(r.over!.computed))} when it was typed and is ${fmtMoney(taxSum(r.computed))} now. Check that the typed figure still holds. `}
        {taxSum(r.below) > 0.5 && OWN_POSITION}
      </StepNotice>
    ))}
    {o.untypedReversed && (
      <StepNotice id="over.rev" level="todo" short="Rule 42 reversed in the GSTR-3Bs is not typed by period" lead="Table 7 holds a 7C typed by hand, but the periods show less reversed.">
        Type what each GSTR-3B reversed on the Rule 42/43 tab, or Payables asks for it again.
      </StepNotice>
    )}
  </>
);
