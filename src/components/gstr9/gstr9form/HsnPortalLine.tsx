import React, { useEffect, useState } from 'react';
import { useLiveChanges } from '@/lib/live/useLive';
import { CloudDownload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { newId } from '@/lib/gstr9/defaults';
import { hsnEdited, hsnFillPlan, readPortalHsn } from '@/lib/gstr9/portalHsn';
import type { HsnKey } from '@/lib/gstr9/portalHsn';
import { fmtWhen } from '@/lib/gstr9/portalImport';
import { AsFiledReturn, loadGstr9Calc } from '@/lib/gstr9/store';
import { fmtMoney } from '../grid/money';
import { useWorkspace } from '../WorkspaceContext';
import { usePortalHsn } from '../portal/usePortalHsn';

/**
 * The line above Table 17 / 18: where its rows came from (the portal's auto-populated HSN summary, saved by
 * the GSTR-9 Pull, 19 Dec 2026), how many cells were typed over since, and Replace with portal HSN when the
 * table holds rows of its own. The rows stay editable; every save is in the working's change log.
 */
export const HsnPortalLine: React.FC<{ table: HsnKey }> = ({ table }) => {
  const { client, financialYear, docs, canEditHsn } = useWorkspace();
  const { replace } = usePortalHsn();
  const [row, setRow] = useState<AsFiledReturn | null>(null);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    let live = true;
    loadGstr9Calc(client.id, financialYear).then((r) => { if (live) setRow(r); }).catch(() => { /* line only */ });
    return () => { live = false; };
  }, [client.id, financialYear, docs.gstr9.hsnPortal?.[table]?.appliedAt]);

  useLiveChanges(['gst_filed_returns'], { clientId: client.id, fy: financialYear, own: true, minGapMs: 15_000 }, async () => setRow(await loadGstr9Calc(client.id, financialYear)));

  const no = table === 't17' ? '17' : '18';
  const rows = docs.gstr9[table] ?? [];
  const meta = docs.gstr9.hsnPortal?.[table];
  const fromPortal = rows.filter((r) => r.portal);
  const editedCells = fromPortal.reduce((n, r) => n + hsnEdited(r).length, 0);
  const own = rows.filter((r) => !r.portal).length;
  const read = row ? readPortalHsn(row.summary, table, newId) : null;
  const plan = read ? hsnFillPlan(rows, read) : null;

  const text = (() => {
    if (meta && fromPortal.length) {
      return <>From the portal&apos;s HSN summary, saved {fmtWhen(meta.appliedAt)}: {meta.rows} row{meta.rows === 1 ? '' : 's'}, taxable ₹{fmtMoney(meta.taxable)}.
        {editedCells > 0 && <> {editedCells} cell{editedCells === 1 ? '' : 's'} typed over since (marked).</>}
        {own > 0 && <> {own} row{own === 1 ? '' : 's'} added here.</>}</>;
    }
    if (read?.read && read.rows.length) return <>The portal&apos;s HSN summary ({read.rows.length} row{read.rows.length === 1 ? '' : 's'}, taxable ₹{fmtMoney(read.taxable)}) is pulled; the rows here are your own.</>;
    if (read?.read) return <>The portal&apos;s HSN summary for Table {no} came back with no rows.</>;
    return <>The portal&apos;s HSN summary comes with the GSTR-9 Pull (Portal data › GSTR-9 system computed); rows can also be typed, pasted or imported.</>;
  })();
  const canReplace = canEditHsn && !!row && !!read?.read && read.rows.length > 0 && plan?.kind !== 'same';

  return (
    <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <CloudDownload className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>{text}</span>
      {canReplace && (
        <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => setAsking(true)}>
          {rows.length ? 'Replace with portal HSN' : 'Fill from portal HSN'}
        </Button>
      )}
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace Table {no} with the portal&apos;s HSN summary?</AlertDialogTitle>
            <AlertDialogDescription>
              The {rows.length} row{rows.length === 1 ? '' : 's'} Table {no} holds now are replaced by the {read?.rows.length ?? 0} row{read?.rows.length === 1 ? '' : 's'} the portal auto-populated
              (taxable ₹{fmtMoney(read?.taxable ?? 0)}){row?.updatedAt ? `, pulled ${fmtWhen(row.updatedAt)}` : ''}. The rows stay editable, and the earlier figures stay in the working&apos;s history.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (row) replace(row, table); setAsking(false); }}>Replace</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};
