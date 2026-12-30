import React, { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { noPortalLinkToast } from '@/lib/portalLinkToast';
import type { HelpItem } from '@/lib/gstr9/helpCase';
import { gstr9Period } from '@/lib/gstr9/portalImport';
import { periodsForFY } from '@/lib/gstr9/portalParser';
import { FY_MONTHS } from '@/lib/gstr9/types';
import { sumTax } from '../overview/steps';
import SetOffDialog from '../payables/SetOffDialog';
import { useExtensionBridge } from '../portal/useExtensionBridge';
import { useWorkspace } from '../WorkspaceContext';
import { useHelp } from './HelpProvider';

/** What only the portal or a paper can give, asked for here: the missing GSTR-3Bs, the HSN summary, the DRC-03. Desktop only. */
export const HelpGet: React.FC<{ item: HelpItem }> = ({ item }) => {
  const { client, financialYear, docs, readOnly, workings: w } = useWorkspace();
  const h = useHelp();
  const bridge = useExtensionBridge(client.id);
  const [open, setOpen] = useState(false);
  const pull = (payload: Parameters<typeof bridge.start>[0]) => {
    if (!bridge.ready) { noPortalLinkToast('pull from the portal'); return; }
    bridge.start(payload, (ok, err) => (ok ? toast.success('A GST portal tab is opening. Type the CAPTCHA there once; the correction then appears here by itself.') : toast.error(`Could not start the pull: ${err || 'the extension did not answer'}`)));
  };
  const button = (label: string, onClick: () => void) => <Button size="sm" className="h-auto min-h-7 whitespace-normal py-1 text-xs" onClick={onClick}>{label}</Button>;
  if (item.lineKey && /^dt[oi]\.no3b$/.test(item.lineKey) && !item.fixes.length && !readOnly) {
    const all = periodsForFY(financialYear);
    const missing = FY_MONTHS.flatMap((m, k) => (docs.portal.monthMeta[m] ? [] : [all[k]]));
    return missing.length ? button(`Pull the GSTR-3B of ${missing.length} month${missing.length === 1 ? '' : 's'}`, () => pull({ mode: 'gstr3b_pull', period_month: missing[0], period_months: missing })) : null;
  }
  if (item.id === 'hsn.t17' && !h?.portalHsnRead && !readOnly) {
    const p = gstr9Period(financialYear);
    return button('Pull the HSN summary from the portal', () => pull({ mode: 'gstr9_pull', period_month: p, period_months: [p], label: `GSTR-9 system computed FY ${financialYear}` }));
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
