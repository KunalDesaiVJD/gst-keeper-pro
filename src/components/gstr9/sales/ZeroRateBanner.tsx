import React from 'react';
import { StepNotice } from '../notices/StepNotices';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { NON_TAX_NATURE_LABEL } from '@/lib/gstr9/engine';
import { moveToPartB, NATURE_SURE, naturesFor, ZERO_RATE_WHY, zeroRateRows } from '@/lib/gstr9/zeroRate';
import { useWorkspace } from '../WorkspaceContext';
import { fmtMoney } from '../grid/money';

/** Sales at 0% sitting in Part A (§68): each is moved to Part B under the nature the person chooses. A warning; it stops nothing. */
const ZeroRateBanner: React.FC = () => {
  const { docs, update, readOnly } = useWorkspace();
  const rows = zeroRateRows(docs.sales);
  if (!rows.length) return null;
  return (
    <StepNotice id="zero" level="todo" short={`${rows.length} ledger${rows.length === 1 ? '' : 's'} at 0% in taxable sales`} lead={`${rows.length} ledger${rows.length === 1 ? '' : 's'} at 0% in taxable sales:`}>
      {ZERO_RATE_WHY}
      <ul className="mt-1.5 space-y-1">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium">{r.ledger || 'A ledger with no name'}</span>
            <span className="tabular-nums">{fmtMoney(r.taxable)}</span>
            {!readOnly && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-[11px]">Move to Part B</Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="max-w-sm">
                  <DropdownMenuLabel className="text-xs">What is this sale?</DropdownMenuLabel>
                  {naturesFor(r).map((n) => (
                    <DropdownMenuItem key={n} className="flex-col items-start gap-0" onSelect={() => update('sales', (d) => moveToPartB(d, r.id, n))}>
                      <span className="text-sm">{NON_TAX_NATURE_LABEL[n]}</span>
                      {NATURE_SURE[n] && <span className="text-xs text-muted-foreground">{NATURE_SURE[n]}</span>}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </li>
        ))}
      </ul>
    </StepNotice>
  );
};

export default ZeroRateBanner;
