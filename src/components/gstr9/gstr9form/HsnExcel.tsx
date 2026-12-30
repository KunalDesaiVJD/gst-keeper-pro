import React, { useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileUp, Loader2, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { downloadBlob } from '@/lib/gstr9/export/download';
import { HSN_MIN_TOLERANCE, hsnExpectedTaxable, hsnGapLedgers } from '@/lib/gstr9/hsnCheck';
import type { HsnImportResult, HsnTable } from '@/lib/gstr9/hsnExcel';
import { fmtMoney, fmtRate } from '../grid/money';
import { useWorkspace } from '../WorkspaceContext';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * "Export template" and "Import template" for GSTR-9 Tables 17 / 18
 * (src/lib/gstr9/hsnExcel.ts). The template carries the table's rows in the
 * on-screen column order; an import is checked and shown row by row, with
 * Table 17's tie to 5N − 5F + 10 − 11, before it replaces the table's rows, which
 * then save as a grid edit does.
 */
export const HsnExcelActions: React.FC<{ table: HsnTable }> = ({ table }) => {
  const { client, financialYear, docs, update, canEditHsn, reviewBlock, workings, userName } = useWorkspace();
  const readOnly = !canEditHsn;
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState<'template' | 'import' | null>(null);
  const [result, setResult] = useState<(HsnImportResult & { fileName: string }) | null>(null);
  const tableNo = table === 't17' ? '17' : '18';
  const current = docs.gstr9[table];
  const expected = table === 't17' ? hsnExpectedTaxable(workings) : null;

  const download = async () => {
    setBusy('template');
    try {
      const [{ hsnTemplateBuffer, hsnTemplateFileName }, { REPORT_FIRM }] = await Promise.all([import('@/lib/gstr9/hsnExcel'), import('@/utils/reportTheme')]);
      const buf = await hsnTemplateBuffer({
        table, firmName: REPORT_FIRM.name, clientName: client.name, gstin: client.gstin, financialYear, preparedBy: userName || 'GST Keeper', rows: current, expectedTaxable: expected,
      });
      downloadBlob(new Blob([buf], { type: XLSX_MIME }), hsnTemplateFileName(table, client.name, financialYear));
    } catch (e) {
      toast.error('The template could not be made: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  };

  const onFile = async (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    setBusy('import');
    try {
      const { parseHsnWorkbook } = await import('@/lib/gstr9/hsnExcel');
      const r = await parseHsnWorkbook(await file.arrayBuffer());
      setResult({ ...r, fileName: file.name });
    } catch (e) {
      toast.error('The file could not be read: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  };

  const apply = () => {
    if (!result?.rows.length) return;
    // Imported rows are the person's own: the table no longer says it came from the portal (portalHsn.ts).
    update('gstr9', (d) => {
      const hsnPortal = { ...(d.hsnPortal ?? {}) };
      delete hsnPortal[table];
      return { ...d, [table]: result.rows.map((r) => r.value), hsnPortal };
    });
    toast.success(`Table ${tableNo}: ${result.rows.length} HSN row${result.rows.length === 1 ? '' : 's'} imported${result.refused ? `; ${result.refused} row${result.refused === 1 ? '' : 's'} refused` : ''}.`);
    setResult(null);
  };

  const errors = result ? result.issues.filter((i) => i.level === 'error') : [];
  const warnings = result ? result.issues.filter((i) => i.level === 'warning') : [];
  const importTaxable = result ? Math.round(result.rows.reduce((s, r) => s + (Number(r.value.taxable) || 0), 0) * 100) / 100 : 0;
  const tolerance = Math.max(HSN_MIN_TOLERANCE, Number(workings.tolerance) || 0);
  const diff = expected === null ? 0 : importTaxable - expected;
  const ties = expected === null || Math.abs(diff) <= tolerance;
  const gap = result && !ties ? hsnGapLedgers(-diff, tolerance, docs.sales.partB, result.rows.map((r) => r.value)) : [];

  return (
    <>
      <Button size="sm" variant="outline" onClick={download} disabled={busy !== null} title={`An Excel template in the working-paper style, with Table ${tableNo}'s rows already in it`}>
        {busy === 'template' ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1 h-3.5 w-3.5" />} Export template
      </Button>
      <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} disabled={busy !== null || readOnly} title={readOnly ? reviewBlock ?? 'The working is locked' : 'Import the filled-in template'}>
        {busy === 'import' ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <FileUp className="mr-1 h-3.5 w-3.5" />} Import template
      </Button>
      <input ref={fileRef} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" onChange={onFile} aria-label={`Table ${tableNo} HSN Excel file`} />

      <Dialog open={!!result} onOpenChange={(o) => { if (!o) setResult(null); }}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>Import Table {tableNo} HSN summary</DialogTitle>
            <DialogDescription className="text-xs">
              {result?.fileName}. The rows imported replace the {current.length} row{current.length === 1 ? '' : 's'} Table {tableNo} holds now. Nothing is saved until you import; a row with an error is left out.
            </DialogDescription>
          </DialogHeader>
          {result?.fatal ? (
            <div className="flex items-start gap-2 rounded border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive-strong">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {result.fatal}
            </div>
          ) : result && (
            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-3 gap-2">
                <Stat label="Rows to import" value={String(result.rows.length)} />
                <Stat label="Rows refused" value={String(result.refused)} tone={result.refused ? 'error' : undefined} />
                <Stat label="Taxable value" value={fmtMoney(importTaxable)} />
              </div>
              {expected !== null && result.rows.length > 0 && (
                <p className={`flex items-start gap-1.5 text-xs ${ties ? 'text-muted-foreground' : 'font-medium text-destructive-strong'}`}>
                  {ties
                    ? <CheckCircle2 className="mt-px h-3.5 w-3.5 shrink-0 text-success-strong" aria-hidden="true" />
                    : <XCircle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                  <span>
                    {ties
                      ? `Taxable value ₹${fmtMoney(importTaxable)} matches outward supplies (5N − 5F + 10 − 11) ₹${fmtMoney(expected)}.`
                      : `Taxable value ₹${fmtMoney(importTaxable)} differs from outward supplies (5N − 5F + 10 − 11) ₹${fmtMoney(expected)} by ₹${fmtMoney(diff)}.${gap.length ? ` The shortfall is ${gap.map((l) => `${l.ledger} ₹${fmtMoney(l.amount)} (${l.nature === 'nil' ? 'nil rated 5E' : 'exempt 5D'})`).join(', ')}: add a row for it (Table 17 offers one after the import).` : ''} You may import it, but the working cannot be submitted for verification until it ties.`}
                  </span>
                </p>
              )}
              {result.rows.length > 0 && (
                <div className="max-h-48 overflow-auto rounded border">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-muted text-left text-muted-foreground">
                      <tr>
                        <th className="px-2 py-1">Row</th><th className="px-2 py-1">HSN</th><th className="px-2 py-1">Description</th><th className="px-2 py-1">UQC</th>
                        <th className="px-2 py-1 text-right">Taxable value</th><th className="px-2 py-1 text-right">Rate %</th><th className="px-2 py-1 text-right">IGST</th><th className="px-2 py-1 text-right">CGST</th><th className="px-2 py-1 text-right">SGST</th><th className="px-2 py-1 text-right">Cess</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.rows.map(({ row, value: v }) => (
                        <tr key={row} className="border-t">
                          <td className="px-2 py-1 tabular-nums">{row}</td>
                          <td className="px-2 py-1 tabular-nums">{v.hsn}</td>
                          <td className="max-w-[200px] truncate px-2 py-1" title={v.description}>{v.description}</td>
                          <td className="px-2 py-1">{v.uqc}</td>
                          <td className="px-2 py-1 text-right tabular-nums">{fmtMoney(v.taxable)}</td>
                          <td className="px-2 py-1 text-right tabular-nums">{v.rate === null ? '' : fmtRate(v.rate)}</td>
                          <td className="px-2 py-1 text-right tabular-nums">{fmtMoney(v.igst)}</td>
                          <td className="px-2 py-1 text-right tabular-nums">{fmtMoney(v.cgst)}</td>
                          <td className="px-2 py-1 text-right tabular-nums">{fmtMoney(v.sgst ?? v.cgst)}</td>
                          <td className="px-2 py-1 text-right tabular-nums">{fmtMoney(v.cess)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {(errors.length > 0 || warnings.length > 0) && (
                <div className="max-h-56 overflow-auto rounded border">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-muted text-left text-muted-foreground">
                      <tr><th className="px-2 py-1">Row</th><th className="px-2 py-1">Column</th><th className="px-2 py-1">Problem</th></tr>
                    </thead>
                    <tbody>
                      {[...errors, ...warnings].map((i, k) => (
                        <tr key={k} className="border-t align-top">
                          <td className="px-2 py-1 tabular-nums">{i.row}</td>
                          <td className="whitespace-nowrap px-2 py-1">{i.column}</td>
                          <td className={i.level === 'error' ? 'px-2 py-1 text-destructive-strong' : 'px-2 py-1 text-warning'}>
                            <span className="font-medium">{i.level === 'error' ? 'Error' : 'Check'}:</span> {i.message}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {!result.rows.length && !errors.length && <p className="text-muted-foreground">The sheet has no HSN rows to import.</p>}
              {result.rows.length > 0 && !errors.length && (
                <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><CheckCircle2 className="h-3.5 w-3.5 text-success-strong" aria-hidden="true" /> Every row passed the checks{warnings.length ? '; the checks listed are only for you to look at' : ''}.</p>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setResult(null)}>Cancel</Button>
            <Button size="sm" onClick={apply} disabled={!result?.rows.length || !!result?.fatal || readOnly}>
              Import {result?.rows.length ?? 0} row{result?.rows.length === 1 ? '' : 's'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

const Stat: React.FC<{ label: string; value: string; tone?: 'error' }> = ({ label, value, tone }) => (
  <div className="rounded border px-3 py-2">
    <div className="text-[11px] text-muted-foreground">{label}</div>
    <div className={tone === 'error' ? 'text-lg font-semibold tabular-nums text-destructive-strong' : 'text-lg font-semibold tabular-nums'}>{value}</div>
  </div>
);

export default HsnExcelActions;
