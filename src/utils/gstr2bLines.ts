// A pulled GSTR-2B as the figures the Reports Hub adds up: every document of
// every section, signed as the 2B counts it (credit notes minus), with the
// amendment offsets (src/lib/itcReco/amendments2b.ts) that take off what an
// amended document was first reported at. Documents rejected in IMS and Rule 37A
// reversal entries are not credit of the month and are left out. Pure.
import { isCounted } from '@/lib/itcReco/amendments2b';
import { docSign } from '@/lib/itcReco/sources';
import type { RecoDoc, Statement } from '@/lib/itcReco/types';
import { INVOICE_SHEET_SECTIONS } from './gstr2bInvoiceSheets';

export interface TwoBLine { doc: RecoDoc; txval: number; igst: number; cgst: number; sgst: number; cess: number; tax: number }

const r2 = (n: number) => Math.round(n * 100) / 100;

/** The documents and offsets as signed figures, by section then supplier, a supplier's offset after its documents. */
export function twoBLines(st: Statement): TwoBLine[] {
  const rank = (s: string) => { const i = (INVOICE_SHEET_SECTIONS as readonly string[]).indexOf(s); return i < 0 ? 99 : i; };
  return [...st.docs, ...(st.offsets ?? [])]
    .filter(isCounted)
    .sort((a, b) => rank(a.section) - rank(b.section) || a.ctin.localeCompare(b.ctin) || (a.offsetOf ? 1 : 0) - (b.offsetOf ? 1 : 0))
    .map((doc) => {
      const s = docSign(doc);
      // `|| 0`: never a negative zero
      const v = (n: number) => r2(s * n) || 0;
      return { doc, txval: v(doc.taxable), igst: v(doc.igst), cgst: v(doc.cgst), sgst: v(doc.sgst), cess: v(doc.cess), tax: v(doc.igst + doc.cgst + doc.sgst + doc.cess) };
    });
}

/** ISO → DD-MM-YYYY, as the portal shows a date; '' when none. */
export const portalDate = (iso: string | null): string => {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})/.exec(iso) : null;
  return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
};

/** Whether the lines with ITC available add up to the 2B's own ITC summary, in words. */
export function summaryCheckWords(st: Statement, lines: TwoBLine[]): string {
  const p = st.meta.portalItc;
  if (!p) return 'the pull holds no summary to check with';
  const portal = r2(p.igst + p.cgst + p.sgst + p.cess);
  const read = r2(lines.filter((l) => l.doc.bucket === 'available').reduce((a, l) => a + l.tax, 0));
  const inr = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return Math.abs(read - portal) <= 1
    ? `agrees, ITC available ${inr(portal)}`
    : `differs, documents ${inr(read)} against the summary's ${inr(portal)}`;
}
