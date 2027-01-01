import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { HelpItem } from '@/lib/gstr9/helpCase';
import { FY_MONTHS } from '@/lib/gstr9/types';
import { sumTax } from '../overview/steps';
import SetOffDialog from '../payables/SetOffDialog';
import { useAnnualPull } from '../portal/annualPullContext';
import { useWorkspace } from '../WorkspaceContext';
import { useHelp } from './HelpProvider';

/** What only the portal or a paper can give, asked for here: the missing GSTR-3Bs, the HSN summary, the DRC-03. Desktop only. */
export const HelpGet: React.FC<{ item: HelpItem }> = ({ item }) => {
  const { docs, readOnly, workings: w } = useWorkspace();
  const h = useHelp();
  const pull = useAnnualPull();
  const [open, setOpen] = useState(false);
  const button = (label: string, onClick: () => void) => <Button size="sm" className="h-auto min-h-7 whitespace-normal py-1 text-xs" onClick={onClick}>{label}</Button>;
  if (item.lineKey && /^dt[oi]\.no3b$/.test(item.lineKey) && !item.fixes.length && !readOnly) {
    const missing = FY_MONTHS.filter((m) => !docs.portal.monthMeta[m]);
    return pull && missing.length ? button(`Pull the GSTR-3B of ${missing.length} month${missing.length === 1 ? '' : 's'}`, () => pull.open(['gstr3b'])) : null;
  }
  if (item.id === 'hsn.t17' && !h?.portalHsnRead && !readOnly && pull) {
    return button('Pull the HSN summary from the portal', () => pull.open(['calc']));
  }
  if (item.target?.step === 'payables' && item.level === 'open') {
    const side = sumTax(w.payables.output.balance) >= sumTax(w.payables.input.balance) ? 'output' : 'input';
    return (
      <>
        {button(item.fixes.length ? 'Record another DRC-03 or GSTR-3B' : 'Record the DRC-03 or GSTR-3B that paid it', () => setOpen(true))}
        <SetOffDialog open={open} initialSide={side} onOpenChange={setOpen} />
      </>
    );
  }
  return null;
};
