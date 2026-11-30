// E-invoice details (Excel) for the full-year e-invoice vs GSTR-1 report
// (src/utils/einvoiceVsGstr1Year.ts). Two ways in, both saved exactly as the
// GSTR-1 page saves them (einvoice_excel_replace: one transaction per month,
// source 'einvoice_excel', the import recorded in einvoice_pulls):
//  - the file extension 0.19.5's einvoice_year_pull downloads from each month's
//    GSTR-1 ("Download details from e-invoices (Excel)"), handed to this page by
//    appbridge as __gstkEinvoiceExcel;
//  - a file picked by hand on the report: one .xlsx, or the ZIP the portal
//    prepares under "E-invoice download history" (more than 500 e-invoices),
//    each workbook saved to the month its own "Read me" sheet names.
// A workbook not for this client, or for a month outside the year, is refused
// and named; one with nothing read from it is never saved (it would replace
// the month's earlier import with none).
//
// Read docs/EINVOICE_VS_GSTR1_YEAR.md and docs/GSTR1_EINVOICE_POSITIONS.md first.
import { supabase } from '@/integrations/supabase/client';
import { formatMonthLabel } from '@/utils/allClientsReports';
import {
  einvoiceExcelMismatch, parseEinvoiceExcelFiles, readEinvoiceExcelFile, saveEinvoiceExcelImport, type EinvoiceExcelFile,
} from '@/lib/einvoice/einvoiceData';
import type { EinvExcelDoc } from '@/lib/einvoice/excel';

const n = (x: number) => x.toLocaleString('en-IN');

/** What extension 0.19.5 (and 0.9.0 on) hands the page: the month's file as a data: URL. */
export interface PortalEinvoiceExcel {
  clientId: string | null;
  gstin?: string | null;
  period_month: string | null;
  fileB64: string;
  fileName?: string | null;
  at?: number | null;
}

const clientGstin = async (clientId: string): Promise<string> => {
  const { data, error } = await supabase.from('clients').select('gstin').eq('id', clientId).maybeSingle();
  if (error) throw new Error(`Could not read the client's GSTIN: ${error.message}`);
  return String((data as { gstin: string | null } | null)?.gstin ?? '').trim().toUpperCase();
};

interface MonthBatch { docs: EinvExcelDoc[]; cancelledDocs: EinvExcelDoc[]; cancelled: number; pending: number; failed: number; files: string[]; skipped: number }

const saveBatches = async (clientId: string, batches: Map<string, MonthBatch>, actorId: string | null, how: string): Promise<string[]> => {
  const said: string[] = [];
  for (const [period, b] of [...batches.entries()].sort()) {
    const label = formatMonthLabel(period);
    if (b.docs.length === 0 && b.cancelled === 0) { said.push(`${label}: no e-invoice could be read, nothing saved (an earlier import stays)`); continue; }
    const message = `${n(b.docs.length)} e-invoice(s) from the portal's e-invoice details for ${label}, ${how} (${b.files.join(', ')}): `
      + `${n(b.cancelled)} cancelled (kept, not used), ${n(b.pending)} pending, ${n(b.failed)} failed, ${n(b.skipped)} row(s) or sheet(s) skipped.`;
    const { inserted } = await saveEinvoiceExcelImport({ clientId, periodMonth: period, actorId, docs: b.docs, cancelledDocs: b.cancelledDocs, message });
    said.push(`${label}: ${n(inserted)} e-invoice${inserted === 1 ? '' : 's'} saved`);
  }
  return said;
};

/** Splits the workbooks by the month their own Read me sheet names; refuses any not for this GSTIN or year. */
const batchWorkbooks = (files: EinvoiceExcelFile[], gstin: string, allowed: Set<string> | null): { batches: Map<string, MonthBatch>; refused: string[] } => {
  const batches = new Map<string, MonthBatch>();
  const refused: string[] = [];
  for (const f of files) {
    const parsed = parseEinvoiceExcelFiles([f], gstin);
    const meta = parsed.metas[0]?.meta;
    const period = meta?.period_month ?? null;
    if (!period) { refused.push(`${f.name}: it does not say which tax period it is for (its "Read me" sheet is missing or changed)`); continue; }
    const wrong = einvoiceExcelMismatch(parsed.metas, { gstin, periodMonth: period, label: formatMonthLabel(period) });
    if (wrong) { refused.push(`${f.name}: ${wrong}`); continue; }
    if (allowed && !allowed.has(period)) { refused.push(`${f.name}: it is for ${formatMonthLabel(period)}, outside the year picked`); continue; }
    const b = batches.get(period) ?? { docs: [], cancelledDocs: [], cancelled: 0, pending: 0, failed: 0, files: [], skipped: 0 };
    const key = (d: EinvExcelDoc) => `${d.section}|${d.ctin}|${d.doc_type}|${d.doc_key}`;
    const seen = new Set(b.docs.map(key));
    for (const d of parsed.docs) {
      const k = key(d);
      if (!seen.has(k)) { seen.add(k); b.docs.push(d); }
    }
    // A cancelled IRN is kept only while no valid IRN of the same document is held.
    b.cancelledDocs = b.cancelledDocs.filter((d) => !seen.has(key(d)));
    const seenC = new Set(b.cancelledDocs.map(key));
    for (const d of parsed.cancelledDocs) {
      const k = key(d);
      if (!seen.has(k) && !seenC.has(k)) { seenC.add(k); b.cancelledDocs.push(d); }
    }
    b.cancelled += parsed.cancelled; b.pending += parsed.pending; b.failed += parsed.failed;
    b.skipped += parsed.sheetsSkipped.length + parsed.rowsSkipped.length;
    b.files.push(f.name);
    batches.set(period, b);
  }
  return { batches, refused };
};

/** Saves the file the extension's pull downloaded for one month. Returns what it did, in words. */
export async function importPortalEinvoiceExcel(v: PortalEinvoiceExcel, actorId: string | null): Promise<string> {
  if (!v.clientId || !v.period_month || !v.fileB64) throw new Error('the file came without its client or month');
  const gstin = await clientGstin(v.clientId);
  const blob = await (await fetch(v.fileB64)).blob();
  const name = v.fileName || `EINV_${gstin || v.clientId}.xlsx`;
  const files = await readEinvoiceExcelFile(new File([blob], name, { type: blob.type }));
  const { batches, refused } = batchWorkbooks(files, gstin, new Set([v.period_month]));
  if (refused.length) throw new Error(refused.join('; '));
  return (await saveBatches(v.clientId, batches, actorId, 'downloaded from GSTR-1 by the full-year pull')).join('; ');
}

/** The report's upload: one .xlsx or the portal's ZIP, each workbook to its own month of the FY of `periods`. */
export async function uploadEinvoiceExcelForYear(args: { clientId: string; fyMonths: string[]; file: File; uploadedBy: string | null }): Promise<string> {
  const { clientId, fyMonths, file, uploadedBy } = args;
  const gstin = await clientGstin(clientId);
  if (!gstin) throw new Error('This client has no GSTIN saved, so the file cannot be checked against it.');
  const files = await readEinvoiceExcelFile(file);
  const { batches, refused } = batchWorkbooks(files, gstin, new Set(fyMonths));
  if (!batches.size) throw new Error(refused.length ? `Nothing was saved. ${refused.join('; ')}.` : 'No workbook in the file could be read.');
  const said = await saveBatches(clientId, batches, uploadedBy, 'uploaded by hand on the e-invoice vs GSTR-1 report');
  return `${said.join('; ')}.${refused.length ? ` Not saved: ${refused.join('; ')}.` : ''}`;
}
