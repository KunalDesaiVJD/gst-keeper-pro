// GSTR 2B Supplier Wise Report: the document-wise sheets (4 Dec 2026). Every
// section of the portal-pulled GSTR-2B (B2B, CDNR, B2BA, CDNRA, ISD, ISDA,
// imports, e-commerce) is listed invoice by invoice on its own sheet, one row
// per document with its month, financial year, supplier, number, date, value,
// rate, taxable value and tax heads, next to the supplier-wise summary.
//
// Pure: it reads the documents docsFrom2B (src/lib/itcReco/sources.ts) makes
// of gst_filed_returns.summary, so nothing here touches the database. A credit
// note is shown with a minus sign, and amended documents carry a row taking off
// what was first reported, so a sheet's totals are net, as the 2B's own ITC
// summary takes them.
import type { RecoDoc } from '@/lib/itcReco/types';
import type { ReportSheet, RowKind } from './allClientsReports';

/** In the number column of an amendment offset row (src/lib/itcReco/amendments2b.ts). */
export const OFFSET_LABEL = 'Less: as first reported';

/** The sections in the order their sheets appear. */
export const INVOICE_SHEET_SECTIONS = ['B2B', 'CDNR', 'B2BA', 'CDNRA', 'ISD', 'ISDA', 'IMPG', 'IMPGSEZ', 'IMPGA', 'IMPGASEZ', 'ECO', 'ECOA'] as const;

const SECTION_TITLE: Record<string, string> = {
  B2B: 'B2B invoices',
  CDNR: 'Credit and debit notes (CDNR)',
  B2BA: 'Amended B2B invoices (B2BA)',
  CDNRA: 'Amended credit and debit notes (CDNRA)',
  ISD: 'ISD credits',
  ISDA: 'Amended ISD credits (ISDA)',
  IMPG: 'Import of goods (IMPG)',
  IMPGSEZ: 'Import of goods from SEZ (IMPGSEZ)',
  IMPGA: 'Amended import of goods (IMPGA)',
  IMPGASEZ: 'Amended import of goods from SEZ (IMPGASEZ)',
  ECO: 'E-commerce operator supplies (ECO)',
  ECOA: 'Amended e-commerce operator supplies (ECOA)',
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const noun = (section: string): string =>
  section.startsWith('CDNR') ? 'Note' : section.startsWith('IMPG') ? 'Bill of Entry' : section.startsWith('ISD') ? 'Document' : 'Invoice';

type ColId =
  | 'sr' | 'month' | 'fy' | 'ctin' | 'name' | 'onum' | 'odate' | 'type' | 'num' | 'date' | 'suptyp' | 'pos' | 'rev'
  | 'val' | 'rate' | 'txval' | 'igst' | 'cgst' | 'sgst' | 'cess' | 'tax' | 'itc' | 'rsn' | 'supprd' | 'fildt' | 'irn';

const ORDER: ColId[] = ['sr', 'month', 'fy', 'ctin', 'name', 'onum', 'odate', 'type', 'num', 'date', 'suptyp', 'pos', 'rev', 'val', 'rate', 'txval', 'igst', 'cgst', 'sgst', 'cess', 'tax', 'itc', 'rsn', 'supprd', 'fildt', 'irn'];
const SUMMED = new Set<ColId>(['val', 'txval', 'igst', 'cgst', 'sgst', 'cess', 'tax']);
/** Always shown, even when every cell is empty (the figures and who and what). */
const KEEP = new Set<ColId>(['sr', 'month', 'fy', 'ctin', 'name', 'type', 'num', 'date', 'val', 'rate', 'txval', 'igst', 'cgst', 'sgst', 'cess', 'tax']);
const PDF_COLS = new Set<ColId>(['month', 'ctin', 'name', 'type', 'num', 'date', 'txval', 'igst', 'cgst', 'sgst', 'cess', 'tax']);
const WIDTH: Record<ColId, number> = {
  sr: 6, month: 11, fy: 10, ctin: 18, name: 30, onum: 18, odate: 12, type: 12, num: 18, date: 12, suptyp: 10, pos: 9, rev: 9,
  val: 15, rate: 8, txval: 15, igst: 13, cgst: 13, sgst: 13, cess: 11, tax: 14, itc: 16, rsn: 24, supprd: 11, fildt: 12, irn: 30,
};

const labelOf = (id: ColId, section: string): string => {
  const n = noun(section);
  const party = section.startsWith('ISD') ? 'ISD' : section.startsWith('IMPG') ? 'Port / SEZ' : 'Supplier';
  switch (id) {
    case 'sr': return 'Sr. No.';
    case 'month': return 'Month';
    case 'fy': return 'Financial Year';
    case 'ctin': return `${party} GSTIN`;
    case 'name': return 'Trade / Legal Name';
    case 'onum': return `Original ${n} No.`;
    case 'odate': return `Original ${n} Date`;
    case 'type': return 'Document Type';
    case 'num': return `${n} No.`;
    case 'date': return `${n} Date`;
    case 'suptyp': return 'Supply Type';
    case 'pos': return 'Place of Supply';
    case 'rev': return 'Reverse Charge';
    case 'val': return `${n} Value`;
    case 'rate': return 'Rate (%)';
    case 'txval': return 'Taxable Value';
    case 'igst': return 'IGST';
    case 'cgst': return 'CGST';
    case 'sgst': return 'SGST';
    case 'cess': return 'Cess';
    case 'tax': return 'Total Tax';
    case 'itc': return 'ITC Availability';
    case 'rsn': return 'Reason';
    case 'supprd': return 'Supplier Period';
    case 'fildt': return 'Supplier Filing Date';
    case 'irn': return 'IRN';
  }
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** ISO → DD-MM-YYYY, as the portal shows a date. */
const ddmmyyyy = (iso: string | null): string => {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})/.exec(iso) : null;
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
};

const fyOf = (period: string): string => {
  const m = /^(\d{2})\/(\d{4})$/.exec(period);
  if (!m) return '';
  const start = +m[1] >= 4 ? +m[2] : +m[2] - 1;
  return `${start}-${String(start + 1).slice(-2)}`;
};

const monthOf = (period: string): string => {
  const m = /^(\d{2})\/(\d{4})$/.exec(period);
  return m ? MONTHS[+m[1] - 1] ?? period : period;
};

const TYPE_LABEL: Record<string, string> = { INV: 'Invoice', CN: 'Credit Note', DN: 'Debit Note', ISD: 'ISD Invoice', BOE: 'Bill of Entry' };
const SUPPLY_LABEL: Record<string, string> = { R: 'Regular', SEZWP: 'SEZ with payment', SEZWOP: 'SEZ without payment', DE: 'Deemed export', CBW: 'Custom bonded warehouse' };
const REASON_LABEL: Record<string, string> = {
  P: 'Place of supply in the supplier\'s own state, recipient elsewhere',
  C: 'Filed after the time limit of s.16(4)',
};
const ITC_LABEL: Record<string, string> = { available: 'Available', not_available: 'Not available', rejected: 'Rejected in IMS', reversal: 'ITC reversal' };

// Standard slabs, for a document whose lines state no rate: tax ÷ taxable, snapped.
const GST_SLABS = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];
const rateOf = (d: RecoDoc): number | string => {
  const rates = d.rates ?? [];
  if (rates.length === 1) return rates[0];
  if (rates.length > 1) return rates.join(' / ');
  const tax = d.igst + d.cgst + d.sgst;
  if (d.taxable <= 0 || tax <= 0) return '';
  const raw = (tax / d.taxable) * 100;
  return GST_SLABS.reduce((best, s) => (Math.abs(raw - s) < Math.abs(raw - best) ? s : best), GST_SLABS[0]);
};

const cellOf = (id: ColId, d: RecoDoc, sign: number): string | number => {
  switch (id) {
    case 'sr': return 0;
    case 'month': return monthOf(d.statementPeriod);
    case 'fy': return fyOf(d.statementPeriod);
    case 'ctin': return d.ctin;
    case 'name': return d.supplierName ?? '';
    case 'onum': return d.original?.number ?? '';
    case 'odate': return ddmmyyyy(d.original?.date ?? null);
    case 'type': return TYPE_LABEL[d.family] ?? d.family;
    case 'num': return d.offsetOf ? OFFSET_LABEL : d.number;
    case 'date': return d.offsetOf ? '' : ddmmyyyy(d.date);
    case 'suptyp': return d.supplyType ? SUPPLY_LABEL[d.supplyType.toUpperCase()] ?? d.supplyType : '';
    case 'pos': return d.pos ?? '';
    case 'rev': return d.offsetOf || d.section.startsWith('IMPG') || d.section.startsWith('ISD') ? '' : d.reverseCharge ? 'Yes' : 'No';
    case 'val': return round2(sign * d.docValue);
    case 'rate': return rateOf(d);
    case 'txval': return round2(sign * d.taxable);
    case 'igst': return round2(sign * d.igst);
    case 'cgst': return round2(sign * d.cgst);
    case 'sgst': return round2(sign * d.sgst);
    case 'cess': return round2(sign * d.cess);
    case 'tax': return round2(sign * (d.igst + d.cgst + d.sgst + d.cess));
    case 'itc': return d.bucket ? ITC_LABEL[d.bucket] ?? d.bucket : '';
    case 'rsn': return d.itcReason ? REASON_LABEL[d.itcReason.toUpperCase()] ?? d.itcReason : '';
    case 'supprd': return d.supplierPeriod ?? '';
    case 'fildt': return ddmmyyyy(d.supplierFiledOn);
    case 'irn': return d.irn ?? '';
  }
};

const sheetNameOf = (section: string) => section;
const titleOf = (section: string) => `GSTR-2B ${SECTION_TITLE[section] ?? section}: document-wise`;

const notesOf = (section: string): string[] => [
  'One row per document, as the GSTR-2B pulled from the portal lists it. Month is the GSTR-2B the document appears in.',
  ...(section.startsWith('CDNR') || section.startsWith('ISD') ? ['Credit notes are shown with a minus sign, so the totals are net of them.'] : []),
  ...(section === 'B2BA' || section === 'CDNRA' ? [`The GSTR-2B lists an amended document at its revised value and counts only the change. "${OFFSET_LABEL}" takes off what the supplier's amended documents were first reported at, so the total is the change the portal shows.`] : []),
  'Rate is the rate the document\'s lines carry; where the portal states none it is tax ÷ taxable value, snapped to the nearest GST slab.',
];

/** Sheet rows with a TOTAL row at the end, the Sr. No. numbered 1, 2, 3 … */
const finish = (section: string, ids: ColId[], body: (string | number)[][]): ReportSheet => {
  const numCol = ids.indexOf('num');
  let count = 0;
  const rows = body.map((r) => {
    const sr = r[numCol] === OFFSET_LABEL ? '' : (count += 1);
    return r.map((c, k) => (ids[k] === 'sr' ? sr : c));
  });
  const total = ids.map((id, k) => {
    if (SUMMED.has(id)) return round2(rows.reduce((a, r) => a + (typeof r[k] === 'number' ? (r[k] as number) : 0), 0));
    if (id === 'month') return 'TOTAL';
    if (id === 'num') return `${count} document${count === 1 ? '' : 's'}`;
    return '';
  });
  const rowKinds: (RowKind | null)[] = [...rows.map(() => null), 'total'];
  return {
    name: sheetNameOf(section),
    title: titleOf(section),
    headers: ids.map((id) => labelOf(id, section)),
    rows: [...rows, total],
    rowKinds,
    columnWidths: ids.map((id) => WIDTH[id]),
    notes: notesOf(section),
    pdfColumns: ids.map((id, k) => (PDF_COLS.has(id) ? k : -1)).filter((k) => k >= 0),
    freezeColumns: ids.indexOf('name') + 1,
  };
};

const docOrder = (a: RecoDoc, b: RecoDoc) =>
  a.statementPeriod.slice(3).localeCompare(b.statementPeriod.slice(3)) || a.statementPeriod.localeCompare(b.statementPeriod)
  || (a.supplierName ?? a.ctin).localeCompare(b.supplierName ?? b.ctin) || a.ctin.localeCompare(b.ctin)
  || (a.offsetOf ? 1 : 0) - (b.offsetOf ? 1 : 0) || (a.date ?? '').localeCompare(b.date ?? '') || a.number.localeCompare(b.number, undefined, { numeric: true });

/** One sheet per section that holds documents (pass a 2B's offsets with its documents), in INVOICE_SHEET_SECTIONS order (then any other section). */
export function buildInvoiceSheets(docs: RecoDoc[]): ReportSheet[] {
  const bySection = new Map<string, RecoDoc[]>();
  for (const d of docs) bySection.set(d.section, [...(bySection.get(d.section) ?? []), d]);
  const order = [...INVOICE_SHEET_SECTIONS.filter((s) => bySection.has(s)), ...[...bySection.keys()].filter((s) => !(INVOICE_SHEET_SECTIONS as readonly string[]).includes(s))];
  return order.map((section) => {
    const list = [...bySection.get(section)!].sort(docOrder);
    const all = ORDER.filter((id) => (id !== 'onum' && id !== 'odate') || list.some((d) => d.isAmendment));
    const full = list.map((d) => all.map((id) => cellOf(id, d, d.family === 'CN' ? -1 : 1)));
    // A column no document fills (IRN on an ISD sheet, Reason in a month with none) is left out.
    const keep = all.map((id, k) => KEEP.has(id) || full.some((r) => r[k] !== ''));
    const ids = all.filter((_, k) => keep[k]);
    return finish(section, ids, full.map((r) => r.filter((_, k) => keep[k])));
  });
}

/**
 * Several months' sheets as one continuous list per section (Reports' multi-period
 * picker): rows of the same sheet joined in month order, numbered again, one
 * TOTAL; a column any month shows is shown for all.
 */
export function mergeInvoiceSheets(perPeriod: ReportSheet[][]): ReportSheet[] {
  const byName = new Map<string, ReportSheet[]>();
  for (const sheets of perPeriod) for (const s of sheets) byName.set(s.name, [...(byName.get(s.name) ?? []), s]);
  const order = [...INVOICE_SHEET_SECTIONS.filter((s) => byName.has(s)), ...[...byName.keys()].filter((s) => !(INVOICE_SHEET_SECTIONS as readonly string[]).includes(s))];
  return order.map((section) => {
    const sheets = byName.get(section)!;
    const present = new Set(sheets.flatMap((s) => s.headers));
    const ids = ORDER.filter((id) => present.has(labelOf(id, section)));
    const body = sheets.flatMap((s) => {
      const idx = ids.map((id) => s.headers.indexOf(labelOf(id, section)));
      return s.rows.filter((_, i) => s.rowKinds?.[i] !== 'total').map((r) => idx.map((k) => (k >= 0 ? r[k] : '')));
    });
    return finish(section, ids, body);
  });
}
