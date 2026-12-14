import React, { useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, FileUp, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { downloadBlob } from '@/lib/gstr9/export/download';
import type { CapitalGoodsAsset } from '@/lib/gstr9/capitalGoods';
import type { CgImportResult } from '@/lib/gstr9/capitalGoodsExcel';
import { fmtMoney } from '../grid/money';
import { useWorkspace } from '../WorkspaceContext';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/**
 * "Download template" and "Import from Excel" for the Capital goods sold tab
 * (src/lib/gstr9/capitalGoodsExcel.ts). The template carries this year's
 * assets with their Ref; an import is checked and shown row by row before it
 * is written to the register, which then saves as a grid edit does.
 */
export const CapitalGoodsExcelActions: React.FC<{ yearRows: CapitalGoodsAsset[] }> = ({ yearRows }) => {
  const { client, financialYear, capitalGoods, updateCapitalGoods, readOnly, reviewBlock, capitalGoodsLoaded, userName } = useWorkspace();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState<'template' | 'import' | null>(null);
  const [result, setResult] = useState<(CgImportResult & { fileName: string }) | null>(null);

  const download = async () => {
    setBusy('template');
    try {
      const [{ cgTemplateBuffer, cgTemplateFileName }, { REPORT_FIRM }] = await Promise.all([import('@/lib/gstr9/capitalGoodsExcel'), import('@/utils/reportTheme')]);
      const buf = await cgTemplateBuffer({
        firmName: REPORT_FIRM.name, clientName: client.name, gstin: client.gstin, financialYear, preparedBy: userName || 'GST Keeper', assets: yearRows,
      });
      downloadBlob(new Blob([buf], { type: XLSX_MIME }), cgTemplateFileName(client.name, financialYear));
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
      const { parseCgWorkbook } = await import('@/lib/gstr9/capitalGoodsExcel');
      const r = await parseCgWorkbook(await file.arrayBuffer(), { existing: capitalGoods, financialYear });
      setResult({ ...r, fileName: file.name });
    } catch (e) {
      toast.error('The file could not be read: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  };

  const apply = async () => {
    if (!result?.rows.length) return;
    const { mergeCgImport } = await import('@/lib/gstr9/capitalGoodsExcel');
    updateCapitalGoods(mergeCgImport(capitalGoods, result.rows));
    const added = result.rows.filter((r) => !r.update).length;
    const updated = result.rows.length - added;
    toast.success(`Imported ${result.rows.length} asset${result.rows.length === 1 ? '' : 's'}: ${added} added, ${updated} updated${result.refused ? `; ${result.refused} row${result.refused === 1 ? '' : 's'} refused` : ''}.`);
    setResult(null);
  };

  const disabled = readOnly || !capitalGoodsLoaded;
  const added = result ? result.rows.filter((r) => !r.update).length : 0;
  const updated = result ? result.rows.length - added : 0;
  const errors = result ? result.issues.filter((i) => i.level === 'error') : [];
  const warnings = result ? result.issues.filter((i) => i.level === 'warning') : [];

  return (
    <>
      <Button size="sm" variant="outline" onClick={download} disabled={busy !== null || !capitalGoodsLoaded} title="An Excel template in the working-paper style, with this year's assets already in it">
        {busy === 'template' ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1 h-3.5 w-3.5" />} Download template
      </Button>
      <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()} disabled={busy !== null || disabled} title={readOnly ? reviewBlock ?? 'The working is locked' : 'Import the filled-in template'}>
        {busy === 'import' ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <FileUp className="mr-1 h-3.5 w-3.5" />} Import from Excel
      </Button>
      <input ref={fileRef} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" onChange={onFile} aria-label="Capital goods sold Excel file" />

      <Dialog open={!!result} onOpenChange={(o) => { if (!o) setResult(null); }}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Import capital goods sold</DialogTitle>
            <DialogDescription className="text-xs">
              {result?.fileName}. Nothing is saved until you import; a row with an error is left out.
            </DialogDescription>
          </DialogHeader>
          {result?.fatal ? (
            <div className="flex items-start gap-2 rounded border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive-strong">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {result.fatal}
            </div>
          ) : result && (
            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-3 gap-2">
                <Stat label="New assets" value={added} />
                <Stat label="Updated (by Ref)" value={updated} />
                <Stat label="Rows refused" value={result.refused} tone={result.refused ? 'error' : undefined} />
              </div>
              {result.rows.length > 0 && (
                <div className="max-h-48 overflow-auto rounded border">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-muted text-left text-muted-foreground">
                      <tr><th className="px-2 py-1">Row</th><th className="px-2 py-1">Asset</th><th className="px-2 py-1">Date of sale</th><th className="px-2 py-1 text-right">Transaction value</th><th className="px-2 py-1">Action</th></tr>
                    </thead>
                    <tbody>
                      {result.rows.map((r) => (
                        <tr key={r.row} className="border-t">
                          <td className="px-2 py-1 tabular-nums">{r.row}</td>
                          <td className="px-2 py-1">{r.asset.description}</td>
                          <td className="px-2 py-1 tabular-nums">{r.asset.disposalDate ? `${r.asset.disposalDate.slice(8, 10)}-${r.asset.disposalDate.slice(5, 7)}-${r.asset.disposalDate.slice(0, 4)}` : '—'}</td>
                          <td className="px-2 py-1 text-right tabular-nums">{fmtMoney(r.asset.disposalValue)}</td>
                          <td className="px-2 py-1 text-muted-foreground">{r.update ? 'Update' : 'Add'}</td>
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
              {!result.rows.length && !errors.length && <p className="text-muted-foreground">The sheet has no assets to import.</p>}
              {result.rows.length > 0 && !errors.length && (
                <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><CheckCircle2 className="h-3.5 w-3.5 text-success-strong" aria-hidden="true" /> Every row passed the checks{warnings.length ? '; the checks listed are only for you to look at' : ''}.</p>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setResult(null)}>Cancel</Button>
            <Button size="sm" onClick={apply} disabled={!result?.rows.length || !!result?.fatal || disabled}>
              Import {result?.rows.length ?? 0} asset{result?.rows.length === 1 ? '' : 's'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

const Stat: React.FC<{ label: string; value: number; tone?: 'error' }> = ({ label, value, tone }) => (
  <div className="rounded border px-3 py-2">
    <div className="text-[11px] text-muted-foreground">{label}</div>
    <div className={tone === 'error' ? 'text-lg font-semibold tabular-nums text-destructive-strong' : 'text-lg font-semibold tabular-nums'}>{value}</div>
  </div>
);

export default CapitalGoodsExcelActions;
