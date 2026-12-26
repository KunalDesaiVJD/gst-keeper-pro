// The GSTR-2A reports on the Reports Hub: the document-level statement, Rate
// Wise, Supplier Wise and PY-in-CY. They read the portal-pulled GSTR-2A
// (gst_filed_returns, handleGstr2aPull) through gstr2aLines.ts: every section
// the pull read, credit notes minus, an amendment only by what it changes; a
// section not read is said in the subtitle, never taken as nil. The
// Excel-imported gstr2a_import_docs is never read here. Rate is derived, the
// portal payload carrying none (see gstr2bReports.ts).

import { supabase } from '@/integrations/supabase/client';
import type { ReportTable } from './allClientsReports';
import { formatMonthLabel } from './allClientsReports';
import { notPulledMsg } from './filedReturnReports';
import { loadTwoA } from './gstr2aLines';
import { portalDate, type TwoBLine } from './gstr2bLines';
import { OFFSET_LABEL } from './gstr2bInvoiceSheets';
import { withNotes } from './pullState';

interface ClientLite { id: string; name: string; gstin: string; }

const fileSafe = (s: string) => s.replace(/\s+/g, '_');

const fetchClient = async (clientId: string): Promise<ClientLite> => {
  const { data } = await supabase.from('clients').select('id, name, gstin').eq('id', clientId).maybeSingle();
  return (data || { id: clientId, name: 'Unknown', gstin: '' }) as ClientLite;
};

const GST_SLABS = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];
const deriveRate = (taxable: number, totalTax: number): number => {
  if (taxable <= 0) return 0;
  const raw = (totalTax / taxable) * 100;
  let closest = GST_SLABS[0], minDiff = Math.abs(raw - GST_SLABS[0]);
  for (const slab of GST_SLABS) {
    const diff = Math.abs(raw - slab);
    if (diff < minDiff) { minDiff = diff; closest = slab; }
  }
  return closest;
};

const r2 = (n: number) => Math.round(n * 100) / 100 || 0;
const sumOf = (lines: TwoBLine[], k: 'txval' | 'igst' | 'cgst' | 'sgst' | 'cess' | 'tax') => r2(lines.reduce((a, l) => a + l[k], 0));

const readTwoA = async (clientId: string, month: string) => {
  const client = await fetchClient(clientId);
  const read = await loadTwoA(clientId, month);
  if (!read) throw new Error(notPulledMsg(client, month, 'GSTR-2A'));
  if (!read.lines.length && !read.uncounted.length) throw new Error(`GSTR-2A was pulled for ${client.name} in ${formatMonthLabel(month)} but had no documents to show.`);
  return { client, read };
};

const HOW = 'Pulled directly from the portal, not the Excel-imported 2A. Every section the pull read: credit notes reduce, and an amendment counts only by what it changes from the earlier month held';

/** Amendments kept out of the totals, on a sheet of their own (none: no sheet). */
const uncountedSheet = (lines: TwoBLine[]) => ({
  name: 'Amendments not counted',
  title: 'Amended documents left out of the totals: the document first reported is in no GSTR-2A held, so what the amendment changes is not known',
  headers: ['Section', 'Supplier GSTIN', 'Supplier Name', 'Document No.', 'Document Date', 'Amends', 'Revised Taxable Value', 'IGST', 'CGST', 'SGST', 'Cess'],
  rows: lines.map((l): (string | number)[] => [
    l.doc.section, l.doc.ctin || '—', l.doc.supplierName ?? '—', l.doc.number || '—', portalDate(l.doc.date),
    [l.doc.original?.number, portalDate(l.doc.original?.date ?? null)].filter(Boolean).join(' of ') || '—',
    l.txval, l.igst, l.cgst, l.sgst, l.cess,
  ]),
  columnWidths: [9, 18, 30, 18, 14, 26, 18, 14, 14, 14, 12],
});

// ─────────────────── GSTR-2A (document-level) ─────────────────────────────

export const buildFiledGstr2aReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const { client, read } = await readTwoA(clientId, month);
  const { lines, uncounted, row } = read;
  const rows: (string | number)[][] = lines.map((l) => [
    l.doc.section, l.doc.ctin || '—', l.doc.supplierName ?? '—',
    l.doc.offsetOf ? OFFSET_LABEL : l.doc.number || '—', l.doc.offsetOf ? '' : portalDate(l.doc.date) || '—',
    l.txval, l.igst, l.cgst, l.sgst, l.cess, l.doc.reverseCharge ? 'Yes' : 'No', portalDate(l.doc.supplierFiledOn) || '—',
  ]);
  rows.push(['', '', '', '', 'TOTAL', ...(['txval', 'igst', 'cgst', 'sgst', 'cess'] as const).map((k) => sumOf(lines, k)), '', '']);
  return {
    title: 'GSTR-2A (Portal, Document-Level)',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   ${formatMonthLabel(month)}   |   Status: ${row.status || '—'}   |   ${HOW} ("${OFFSET_LABEL}" takes off what was first reported). ISD, TDS and TCS are not in the GSTR-2A pull.`, read.notes),
    headers: ['Section', 'Supplier GSTIN', 'Supplier Name', 'Document No.', 'Document Date', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Cess', 'Reverse Charge', 'Supplier Filed On'],
    rows,
    extraSheets: uncounted.length ? [uncountedSheet(uncounted)] : undefined,
    fileNameBase: `GSTR2A_Portal_${fileSafe(client.name)}_${month.replace('/', '-')}`,
    columnWidths: [9, 18, 30, 22, 14, 16, 14, 14, 14, 12, 12, 16],
  };
};

// ─────────────────── REPORT 1: GSTR 2A Rate Wise ──────────────────────────

export const buildGstr2aRateWiseReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const { client, read } = await readTwoA(clientId, month);

  interface Bucket { txval: number; igst: number; cgst: number; sgst: number; }
  const byRate = new Map<number, Bucket>();
  read.lines.forEach((l) => {
    const rate = deriveRate(Math.abs(l.txval), Math.abs(l.igst + l.cgst + l.sgst));
    const cur = byRate.get(rate) || { txval: 0, igst: 0, cgst: 0, sgst: 0 };
    cur.txval += l.txval; cur.igst += l.igst; cur.cgst += l.cgst; cur.sgst += l.sgst;
    byRate.set(rate, cur);
  });

  const sorted = Array.from(byRate.entries()).map(([rate, v]) => ({ rate, ...v })).sort((a, b) => a.rate - b.rate);
  let totTx = 0, totI = 0, totC = 0, totS = 0;
  const rows: (string | number)[][] = sorted.map((r) => {
    totTx += r.txval; totI += r.igst; totC += r.cgst; totS += r.sgst;
    return [`${r.rate}%`, r2(r.txval), r2(r.igst), r2(r.cgst), r2(r.sgst), r2(r.igst + r.cgst + r.sgst)];
  });
  rows.push(['TOTAL', r2(totTx), r2(totI), r2(totC), r2(totS), r2(totI + totC + totS)]);

  return {
    title: 'GSTR 2A Rate Wise Report',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Period: ${formatMonthLabel(month)}   |   ${HOW}. Rate is derived from tax ÷ taxable value and snapped to the nearest standard GST slab, the portal payload carrying none.`, read.notes),
    headers: ['Rate', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Total Tax'],
    rows,
    fileNameBase: `GSTR2A_Rate_Wise_${fileSafe(client.name)}_${month.replace('/', '-')}`,
    columnWidths: [10, 18, 14, 14, 14, 14],
  };
};

// ─────────────────── REPORT 2: GSTR 2A Supplier Wise ──────────────────────

export const buildGstr2aSupplierWiseReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const { client, read } = await readTwoA(clientId, month);
  const { lines } = read;

  const byGstin = new Map<string, TwoBLine[]>();
  lines.forEach((l) => { const k = l.doc.ctin || 'Unknown'; byGstin.set(k, [...(byGstin.get(k) ?? []), l]); });
  const tax = (ls: TwoBLine[]) => sumOf(ls, 'tax');
  const cells = (ls: TwoBLine[]) => [
    ls.filter((l) => !l.doc.offsetOf).length, ...(['txval', 'igst', 'cgst', 'sgst', 'cess', 'tax'] as const).map((k) => sumOf(ls, k)),
    tax(ls.filter((l) => l.doc.section === 'B2B')), tax(ls.filter((l) => l.doc.section === 'CDNR')), tax(ls.filter((l) => l.doc.isAmendment)),
  ];
  const rows: (string | number)[][] = [...byGstin.entries()]
    .sort(([, a], [, b]) => sumOf(b, 'txval') - sumOf(a, 'txval'))
    .map(([gstin, ls], i) => [i + 1, ls.find((l) => l.doc.supplierName)?.doc.supplierName ?? '—', gstin, ...cells(ls)]);
  rows.push(['', 'TOTAL', '', ...cells(lines)]);

  return {
    title: 'GSTR 2A Supplier Wise Report',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Period: ${formatMonthLabel(month)}   |   ${HOW}. Sorted by net taxable value, highest first.`, read.notes),
    headers: ['Sr No.', 'Supplier Name', 'Supplier GSTIN', 'Document Count', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Cess', 'Total Tax', 'Tax: B2B Invoices', 'Tax: Credit / Debit Notes', 'Tax: Amendments'],
    rows,
    extraSheets: read.uncounted.length ? [uncountedSheet(read.uncounted)] : undefined,
    fileNameBase: `GSTR2A_Supplier_Wise_${fileSafe(client.name)}_${month.replace('/', '-')}`,
    columnWidths: [6, 30, 20, 12, 16, 14, 14, 14, 12, 14, 14, 14, 14],
  };
};

// ────────────── REPORT 3: GSTR 2A (P.Y Invoices showing in C.Y) ──────────

export const buildGstr2aPyInCyReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const { client, read } = await readTwoA(clientId, month);

  const [mm, yyyy] = month.split('/').map(Number);
  const periodFy = mm >= 4 ? yyyy : yyyy - 1;

  // A document of an earlier year: its own date, or for an amendment the date of what it amends.
  const flagged = read.lines
    .map((l) => ({ l, date: l.doc.original?.date ?? l.doc.date }))
    .filter((x) => x.date != null && x.date < `${periodFy}-04-01`)
    .sort((a, b) => a.l.doc.ctin.localeCompare(b.l.doc.ctin) || a.l.doc.section.localeCompare(b.l.doc.section)
      || (a.l.doc.offsetOf ? 1 : 0) - (b.l.doc.offsetOf ? 1 : 0) || a.date!.localeCompare(b.date!));

  const rows: (string | number)[][] = flagged.map(({ l }, idx) =>
    [idx + 1, l.doc.supplierName ?? '—', l.doc.ctin || '—', l.doc.section, l.doc.offsetOf ? OFFSET_LABEL : l.doc.number || '—', l.doc.offsetOf ? '' : portalDate(l.doc.date), l.txval, l.tax]);
  if (rows.length === 0) {
    rows.push(['—', 'No previous-year-dated documents found in this period\'s GSTR-2A.', '', '', '', '', '', '']);
  } else {
    rows.push(['', 'TOTAL', '', '', '', '', sumOf(flagged.map((x) => x.l), 'txval'), sumOf(flagged.map((x) => x.l), 'tax')]);
  }

  return {
    title: 'GSTR 2A (P.Y Invoices showing in C.Y)',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Return Period: ${formatMonthLabel(month)} (FY ${periodFy}-${String(periodFy + 1).slice(-2)})   |   ${HOW}.`, read.notes),
    headers: ['Sr No.', 'Supplier Name', 'Supplier GSTIN', 'Section', 'Document No.', 'Document Date', 'Taxable Value', 'Total Tax'],
    rows,
    fileNameBase: `GSTR2A_PY_in_CY_${fileSafe(client.name)}_${month.replace('/', '-')}`,
    columnWidths: [6, 30, 20, 9, 22, 12, 16, 14],
  };
};
