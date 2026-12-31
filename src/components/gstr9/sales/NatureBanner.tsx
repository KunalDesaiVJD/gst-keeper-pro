import React from 'react';
import { Button } from '@/components/ui/button';
import { NON_TAX_NATURE_LABEL } from '@/lib/gstr9/engine';
import { misnamedNonGst, MISNAMED_WHY } from '@/lib/gstr9/rightRows';
import { StepNotice } from '../notices/StepNotices';
import { useWorkspace } from '../WorkspaceContext';
import { fmtMoney } from '../grid/money';

/** Export or SEZ ledgers left under Non-GST, 5F (§77). A person changes them; it stops nothing. */
const NatureBanner: React.FC = () => {
  const { docs, update, readOnly } = useWorkspace();
  const rows = misnamedNonGst(docs.sales);
  if (!rows.length) return null;
  const lead = `${rows.length} export or SEZ ledger${rows.length === 1 ? '' : 's'} under Non-GST`;
  return (
    <StepNotice id="nature" level="todo" short={lead} lead={`${lead}:`}>
      {MISNAMED_WHY}
      <ul className="mt-1.5 space-y-1">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium">{r.ledger}</span>
            <span className="tabular-nums">{fmtMoney(r.amount)}</span>
            {!readOnly && (
              <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-[11px]"
                onClick={() => update('sales', (d) => ({ ...d, partB: d.partB.map((x) => (x.id === r.id ? { ...x, nature: r.to } : x)) }))}>
                Set to {NON_TAX_NATURE_LABEL[r.to]}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </StepNotice>
  );
};

export default NatureBanner;
