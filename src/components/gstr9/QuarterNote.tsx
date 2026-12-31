import React from 'react';
import { MONTH_LABEL } from '@/lib/gstr9/engine';
import { FY_MONTHS, type MonthKey } from '@/lib/gstr9/types';
import { StepNotice } from './notices/StepNotices';
import { useWorkspace } from './WorkspaceContext';

/** "Jun, Sep" → "Apr–Jun, Jul–Sep": the quarters a quarterly GSTR-3B covers. */
const quarterText = (ends: MonthKey[]): string =>
  ends.map((e) => `${MONTH_LABEL[FY_MONTHS[FY_MONTHS.indexOf(e) - 2]]}–${MONTH_LABEL[e]}`).join(', ');

/** Says which quarters are compared as quarters, and when only the portal's filing record shows it. */
export const QuarterNote: React.FC<{ ends: MonthKey[] }> = ({ ends }) => {
  const { workings } = useWorkspace();
  if (!ends.length) return null;
  const fromPortal = ends.filter((e) => workings.ctx.quarterlyFromPortal?.includes(e));
  return (
    <StepNotice id="quarter" level={fromPortal.length ? 'todo' : 'note'} short={fromPortal.length ? 'Quarterly GSTR-3B, but the client master says monthly' : 'Quarterly GSTR-3B'}>
      Quarterly GSTR-3B (QRMP) for {quarterText(ends)}: the three months of books are compared with the quarter’s 3B, and the
      quarter’s last month carries the whole difference.
      {fromPortal.length > 0 && (
        <>
          {' '}The portal shows no GSTR-3B filed for the first two months of {quarterText(fromPortal)}, so {fromPortal.length === 1 ? 'it is' : 'they are'} read
          as quarterly although the client master has a monthly scheme for that time. Correct the scheme in Edit Client.
        </>
      )}
    </StepNotice>
  );
};
