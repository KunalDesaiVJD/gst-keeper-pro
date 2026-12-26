// The GSTR-2B family reports on the Reports Hub. Rate Wise, Supplier Wise and
// PY-in-CY read gst_filed_returns (the portal-pulled document-level
// GSTR-2B, every section — see gstr2bLines.ts/handleGstr2bPull) instead of
// twob_import_docs, the Excel-imported table 2B Reconciliation uses — kept
// deliberately separate so this Hub never shows a figure sourced from a
// manual Excel import. Purchase Rate Wise stays on books_register (the
// firm's own purchase register, by design — see its own comment below).
//
// The portal's GSTR-2B payload doesn't carry an explicit tax rate either —
// rate-wise reports below derive it from tax ÷ taxable value and snap to the
// nearest standard GST slab, same approach a manual rate-wise working paper
// would use.

import { supabase } from '@/integrations/supabase/client';
import type { ReportTable } from './allClientsReports';
import { formatMonthLabel } from './allClientsReports';
import { fetchFiledReturn, notPulledMsg } from './filedReturnReports';
import { docsFrom2B } from '@/lib/itcReco/sources';
import { mergeTables } from '@/lib/reportPeriodMerge';
import { portalDate, summaryCheckWords, twoBLines } from './gstr2bLines';
import { stateWords, withNotes } from './pullState';
import { buildInvoiceSheets, OFFSET_LABEL, mergeInvoiceSheets } from './gstr2bInvoiceSheets';

interface ClientLite { id: string; name: string; gstin: string; }

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : 0;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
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

// ── What the three 2B reports read ────────────────────────────────────────
// Every section, signed as the 2B counts it (twoBLines, gstr2bLines.ts): credit
// notes minus, and an amendment only by what it changes. Before 26 Dec 2026
// they read B2B invoices alone, so notes and amendments were left out.
const fetchTwoBLines = async (clientId: string, client: ClientLite, month: string) => {
  const row = await fetchFiledReturn(clientId, month, 'GSTR2B');
  if (!row || !row.summary || Object.keys(row.summary).length === 0) throw new Error(notPulledMsg(client, month, 'GSTR-2B'));
  const statement = docsFrom2B(row.summary, month);
  if (!statement?.docs.length) {
    throw new Error(statement?.meta.summaryOnly
      ? `GSTR-2B for ${client.name} in ${formatMonthLabel(month)} was saved as its summary only (a large 2B the portal gives as files): pull it again to read its documents.`
      : `GSTR-2B was pulled for ${client.name} in ${formatMonthLabel(month)} but had no documents to show.`);
  }
  return { statement, lines: twoBLines(statement), note: stateWords(row, `GSTR-2B of ${formatMonthLabel(month)}`) };
};

// ─────────────────── REPORT 1: GSTR 2B Rate Wise ──────────────────────────

export const buildGstr2bRateWiseReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const { lines, note } = await fetchTwoBLines(clientId, client, month);

  interface Bucket { txval: number; igst: number; cgst: number; sgst: number; na: number }
  const byRate = new Map<number, Bucket>();
  // ISD credits and imports carry no rate of supply and are left to the Supplier Wise report.
  lines.filter((l) => /^(B2B|CDNR|ECO)A?$/.test(l.doc.section)).forEach((l) => {
    const rate = deriveRate(Math.abs(l.txval), Math.abs(l.igst + l.cgst + l.sgst));
    const cur = byRate.get(rate) || { txval: 0, igst: 0, cgst: 0, sgst: 0, na: 0 };
    cur.txval += l.txval; cur.igst += l.igst; cur.cgst += l.cgst; cur.sgst += l.sgst;
    if (l.doc.bucket !== 'available') cur.na += l.igst + l.cgst + l.sgst;
    byRate.set(rate, cur);
  });
  if (byRate.size === 0) throw new Error(`GSTR-2B for ${client.name} in ${formatMonthLabel(month)} has no invoices or notes to split by rate.`);

  const sorted = Array.from(byRate.entries()).map(([rate, v]) => ({ rate, ...v })).sort((a, b) => a.rate - b.rate);
  let totTx = 0, totI = 0, totC = 0, totS = 0, totNa = 0;
  const rows: (string | number)[][] = sorted.map((r) => {
    totTx += r.txval; totI += r.igst; totC += r.cgst; totS += r.sgst; totNa += r.na;
    const tax = r.igst + r.cgst + r.sgst;
    return [`${r.rate}%`, r2(r.txval), r2(r.igst), r2(r.cgst), r2(r.sgst), r2(tax), r2(tax - r.na), r2(r.na)];
  });
  rows.push(['TOTAL', r2(totTx), r2(totI), r2(totC), r2(totS), r2(totI + totC + totS), r2(totI + totC + totS - totNa), r2(totNa)]);

  return {
    title: 'GSTR 2B Rate Wise Report',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Period: ${formatMonthLabel(month)}   |   Pulled directly from the portal: invoices, credit and debit notes and amendments, net. Tax whose credit the GSTR-2B marks not available is in its own column. Credit notes reduce, and an amendment counts only by what it changes, as the GSTR-2B counts it. Not the Excel-imported 2B used by 2B Reconciliation. Rate is derived from tax ÷ taxable value and snapped to the nearest standard GST slab.`, [note]),
    headers: ['Rate', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Total Tax', 'Tax: ITC Available', 'Tax: ITC Not Available'],
    rows,
    fileNameBase: `GSTR2B_Rate_Wise_${fileSafe(client.name)}_${month.replace('/', '-')}`,
    columnWidths: [10, 18, 14, 14, 14, 14, 16, 16],
  };
};

// ─────────────────── REPORT 2: GSTR 2B Supplier Wise ──────────────────────

// The supplier-wise summary, net of every section, on the first sheet, and
// each section of the 2B document by document on a sheet of its own (B2B, CDNR,
// B2BA, CDNRA, ISD, ISDA, imports, e-commerce: gstr2bInvoiceSheets.ts).
export const buildGstr2bSupplierWiseReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const { statement, lines, note } = await fetchTwoBLines(clientId, client, month);

  interface Agg { name: string; count: number; txval: number; igst: number; cgst: number; sgst: number; cess: number; b2b: number; notes: number; amended: number; other: number; na: number }
  const zero = (name: string): Agg => ({ name, count: 0, txval: 0, igst: 0, cgst: 0, sgst: 0, cess: 0, b2b: 0, notes: 0, amended: 0, other: 0, na: 0 });
  const byGstin = new Map<string, Agg>();
  const total = zero('TOTAL');
  lines.forEach((l) => {
    const d = l.doc;
    const gstin = d.ctin || (d.section.startsWith('IMPG') ? 'Imports' : 'Unknown');
    const cur = byGstin.get(gstin) || zero(d.supplierName || (gstin === 'Imports' ? 'Import of goods (customs)' : '—'));
    const kind = d.isAmendment ? 'amended' : d.section === 'B2B' ? 'b2b' : d.section === 'CDNR' ? 'notes' : 'other';
    for (const a of [cur, total]) {
      if (!d.offsetOf) a.count += 1;
      a.txval += l.txval; a.igst += l.igst; a.cgst += l.cgst; a.sgst += l.sgst; a.cess += l.cess;
      a[kind] += l.tax;
      if (d.bucket !== 'available') a.na += l.tax;
    }
    byGstin.set(gstin, cur);
  });

  const cells = (a: Agg) => [a.count, r2(a.txval), r2(a.igst), r2(a.cgst), r2(a.sgst), r2(a.cess), r2(a.igst + a.cgst + a.sgst + a.cess), r2(a.b2b), r2(a.notes), r2(a.amended), r2(a.other), r2(a.igst + a.cgst + a.sgst + a.cess - a.na), r2(a.na)];
  const rows: (string | number)[][] = [...byGstin.entries()]
    .sort(([, a], [, b]) => b.txval - a.txval)
    .map(([gstin, a], i) => [i + 1, a.name, gstin, ...cells(a)]);
  rows.push(['', 'TOTAL', '', ...cells(total)]);

  return {
    title: 'GSTR 2B Supplier Wise Report',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Period: ${formatMonthLabel(month)}   |   Check with the 2B's own ITC summary: ${summaryCheckWords(statement, lines)}   |   Pulled directly from the portal, not the Excel-imported 2B. Each supplier net of every section, highest taxable value first: credit notes reduce, and an amendment counts only by what it changes, as the GSTR-2B counts it. Tax whose credit the GSTR-2B marks not available is in its own column. Every section is document-wise on its own sheet.`, [note]),
    headers: ['Sr No.', 'Supplier Name', 'Supplier GSTIN', 'Document Count', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Cess', 'Total Tax', 'Tax: B2B Invoices', 'Tax: Credit / Debit Notes', 'Tax: Amendments', 'Tax: ISD, Imports, Others', 'Tax: ITC Available', 'Tax: ITC Not Available'],
    rows,
    sheetName: 'Supplier Wise',
    extraSheets: buildInvoiceSheets([...statement.docs, ...(statement.offsets ?? [])]),
    fileNameBase: `GSTR2B_Supplier_Wise_${fileSafe(client.name)}_${month.replace('/', '-')}`,
    columnWidths: [6, 30, 20, 12, 16, 14, 14, 14, 12, 14, 14, 14, 14, 14, 14, 14],
    // Several months: the summary keeps its month bands; each invoice sheet is
    // one continuous list across the months (Month and FY columns), one TOTAL.
    merge: (tables, periods) => ({
      ...mergeTables(tables.map((t) => ({ ...t, merge: undefined, extraSheets: undefined })), periods),
      extraSheets: mergeInvoiceSheets(tables.map((t) => t.extraSheets ?? [])),
    }),
  };
};

// ─────────────────── REPORT 3: Purchase Rate Wise ─────────────────────────

// Same rate-derivation as GSTR 2B Rate Wise, sourced from the firm's own
// books_register instead of the imported GSTR-2B — so this reflects what
// the client's books say was purchased, not what the portal shows.
export const buildPurchaseRateWiseReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const { data } = await supabase
    .from('books_register')
    .select('taxable_value, input_igst, input_cgst, input_sgst, doc_type')
    .eq('client_id', clientId).eq('period_month', month);
  const docs = data || [];
  if (docs.length === 0) {
    throw new Error(`No books register data for ${client.name} in ${formatMonthLabel(month)}. Import it first from Import 2B.`);
  }

  interface Bucket { txval: number; igst: number; cgst: number; sgst: number; }
  const byRate = new Map<number, Bucket>();
  docs.forEach((d) => {
    // A books debit note is a purchase return: it reduces its rate's purchases.
    const sign = d.doc_type === 'DEBIT_NOTE' ? -1 : 1;
    const txval = sign * num(d.taxable_value), igst = sign * num(d.input_igst), cgst = sign * num(d.input_cgst), sgst = sign * num(d.input_sgst);
    const rate = deriveRate(Math.abs(txval), Math.abs(igst + cgst + sgst));
    const cur = byRate.get(rate) || { txval: 0, igst: 0, cgst: 0, sgst: 0 };
    cur.txval += txval; cur.igst += igst; cur.cgst += cgst; cur.sgst += sgst;
    byRate.set(rate, cur);
  });

  const sorted = Array.from(byRate.entries()).map(([rate, v]) => ({ rate, ...v })).sort((a, b) => a.rate - b.rate);
  let totTx = 0, totI = 0, totC = 0, totS = 0;
  const rows: (string | number)[][] = sorted.map((r) => {
    totTx += r.txval; totI += r.igst; totC += r.cgst; totS += r.sgst;
    return [`${r.rate}%`, r.txval, r.igst, r.cgst, r.sgst, r.igst + r.cgst + r.sgst];
  });
  rows.push(['TOTAL', totTx, totI, totC, totS, totI + totC + totS]);

  return {
    title: 'Purchase Rate Wise Report',
    subtitle: `Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Period: ${formatMonthLabel(month)}   |   From the firm's books register (not GSTR-2B) — rate is derived from tax ÷ taxable value and snapped to the nearest standard GST slab.`,
    headers: ['Rate', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Total Tax'],
    rows,
    fileNameBase: `Purchase_Rate_Wise_${fileSafe(client.name)}_${month.replace('/', '-')}`,
    columnWidths: [10, 18, 14, 14, 14, 14],
  };
};

// ────────────── REPORT 4: GSTR 2B (P.Y Invoices showing in C.Y) ──────────

export const buildGstr2bPyInCyReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const { lines, note } = await fetchTwoBLines(clientId, client, month);

  const [mm, yyyy] = month.split('/').map(Number);
  const periodFy = mm >= 4 ? yyyy : yyyy - 1;

  // A document of an earlier year: its own date, or for an amendment the date of what it amends.
  const flagged = lines
    .map((l) => ({ l, date: l.doc.original?.date ?? l.doc.date }))
    .filter((x) => x.date != null && x.date < `${periodFy}-04-01`)
    .sort((a, b) => a.l.doc.ctin.localeCompare(b.l.doc.ctin) || a.l.doc.section.localeCompare(b.l.doc.section)
      || (a.l.doc.offsetOf ? 1 : 0) - (b.l.doc.offsetOf ? 1 : 0) || a.date!.localeCompare(b.date!));

  const rows: (string | number)[][] = flagged.map(({ l }, idx) =>
    [idx + 1, l.doc.supplierName ?? '—', l.doc.ctin || '—', l.doc.section, l.doc.offsetOf ? OFFSET_LABEL : l.doc.number || '—', l.doc.offsetOf ? '' : portalDate(l.doc.date), l.txval, l.tax]);
  if (rows.length === 0) {
    rows.push(['—', 'No previous-year-dated documents found in this period\'s GSTR-2B.', '', '', '', '', '', '']);
  } else {
    rows.push(['', 'TOTAL', '', '', '', '', r2(flagged.reduce((a, x) => a + x.l.txval, 0)), r2(flagged.reduce((a, x) => a + x.l.tax, 0))]);
  }

  return {
    title: 'GSTR 2B (P.Y Invoices showing in C.Y)',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Return Period: ${formatMonthLabel(month)} (FY ${periodFy}-${String(periodFy + 1).slice(-2)})   |   Pulled directly from the portal, every section, not the Excel-imported 2B. Credit notes carry a minus sign. An amended document is shown at its revised value, with "${OFFSET_LABEL}" taking off what was first reported, so the total is the change this GSTR-2B makes to earlier years' credit.`, [note]),
    headers: ['Sr No.', 'Supplier Name', 'Supplier GSTIN', 'Section', 'Document No.', 'Document Date', 'Taxable Value', 'Total Tax'],
    rows,
    fileNameBase: `GSTR2B_PY_in_CY_${fileSafe(client.name)}_${month.replace('/', '-')}`,
    columnWidths: [6, 30, 20, 9, 22, 12, 16, 14],
  };
};
