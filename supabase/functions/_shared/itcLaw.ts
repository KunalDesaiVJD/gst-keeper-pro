// The law the ITC case table may cite (30 Dec 2026, docs/GSTR9_9C_WORKINGS.md §51), and the checks on what the AI writes.
//
// One list for the app and the Edge Function gst-assistant (mode itc_case). The AI answers with these ids only, so no
// section, rule, notification or circular on the screen comes from its memory. Each entry was read at its `url` on
// LAW_READ_ON; `says` is a plain summary, not the text. A change in the law is made here.
//
// Nothing here reads the network or a database, so scripts and both runtimes can load it.

export const LAW_READ_ON = '2026-12-30';

export interface LawRef { id: string; cite: string; says: string; url: string }

const NACIN = 'https://www.nacin.gov.in/Documents/e-Books/ITC-V1-26-03-2025-F3.pdf';
const CBIC = 'https://taxinformation.cbic.gov.in/content/html/tax_repository/gst';
const ICAI = 'https://d348t3gez84jj8.cloudfront.net/download/pdf26/Technical%20Guide%20on%20GST%20Annual%20Return%20(Form%20GSTR-9).pdf';

export const ITC_LAW: readonly LawRef[] = [
  { id: 's16_2', cite: 'Section 16(2), CGST Act', url: NACIN,
    says: 'ITC needs a tax invoice, receipt of the goods or services, the invoice reported by the supplier and communicated to the recipient, the tax paid to the Government, and the return filed.' },
  { id: 'r36_4', cite: 'Rule 36(4), CGST Rules', url: NACIN,
    says: 'ITC can be taken only on invoices and debit notes the supplier has reported and that are in the GSTR-2B.' },
  { id: 's16_4', cite: 'Section 16(4), CGST Act', url: 'https://cbic-gst.gov.in/pdf/circular-237-31-2024-GST.pdf',
    says: 'ITC on an invoice or debit note of a financial year can be taken only up to 30 November after that year, or the filing of its annual return, whichever is earlier. After that it lapses.' },
  { id: 'r37', cite: 'Rule 37, CGST Rules', url: `${CBIC}/rules/cgst_rules/active/chapter5/rule37_v1.00.html`,
    says: 'ITC on a supply not paid for within 180 days of the invoice is reversed with interest. It is taken again on payment, and the time limit of section 16(4) does not apply to taking it again.' },
  { id: 'r37A', cite: 'Rule 37A, CGST Rules (Notification 26/2022-Central Tax)', url: 'https://gstcouncil.gov.in/sites/default/files/2024-05/ct26-2022.pdf',
    says: 'ITC is reversed by 30 November if the supplier has not filed the GSTR-3B for that invoice by 30 September after the year. It is taken again once the supplier files.' },
  { id: 's17_2', cite: 'Section 17(2), CGST Act', url: NACIN,
    says: 'Where inputs are used partly for taxable and partly for exempt supplies, only the ITC of the taxable supplies is allowed.' },
  { id: 's17_5', cite: 'Section 17(5), CGST Act', url: NACIN,
    says: 'Blocked credits: ITC is not allowed on the listed items, among them specified motor vehicles, food and catering, works contract and construction of immovable property on own account, CSR, personal use, and goods lost, destroyed, written off or given free.' },
  { id: 'r42', cite: 'Rule 42, CGST Rules', url: `${CBIC}/rules/cgst_rules/active/chapter5/rule42_v1.00.html`,
    says: 'ITC on inputs and input services used in common is split, and the part of exempt supplies is reversed, worked finally for the year.' },
  { id: 'r42_re', cite: 'Rules 42 and 43 for real estate (Notification 16/2019-Central Tax)', url: 'https://www.gstcouncil.gov.in/sites/default/files/2024-05/notfctn-16-central-tax-english-2019.pdf',
    says: 'For a real estate project the ITC to reverse is worked project by project on carpet area: the area of exempt apartments, and of those taxed at the reduced rates without ITC, over the total carpet area.' },
  { id: 'r43', cite: 'Rule 43, CGST Rules', url: NACIN,
    says: 'ITC on capital goods used in common is spread over five years, and each month the part of exempt supplies is reversed.' },
  { id: 's50_3', cite: 'Section 50(3), CGST Act', url: `${CBIC}/acts/2017_CGST_act/active/chapter10/section50_v1.00.html`,
    says: 'Interest is payable on ITC wrongly taken and used. It is not payable on ITC wrongly taken but never used.' },
  { id: 'r88B', cite: 'Rule 88B(3), CGST Rules', url: `${CBIC}/rules/cgst_rules/active/chapter9/rule88b_v1.00.html`,
    says: 'That interest runs from the date the wrongly taken ITC is used, that is when the credit ledger balance falls below it, to the date it is reversed or paid.' },
  { id: 'r142_2', cite: 'Rule 142(2), CGST Rules', url: `${CBIC}/rules/cgst_rules/active/chapter18/rule142_v1.00.html`,
    says: 'Tax and interest paid on one\'s own before any notice is intimated in FORM GST DRC-03, and the portal gives the acknowledgement.' },
  { id: 'g9_6a1', cite: 'GSTR-9 Table 6A1 (ICAI Technical Guide, November 2026)', url: ICAI,
    says: 'ITC of the preceding financial year taken in this year\'s GSTR-3Bs is shown in Table 6A1, apart from this year\'s own ITC.' },
  { id: 'g9_12_13', cite: 'GSTR-9 Tables 12 and 13 (ICAI Technical Guide, November 2026)', url: ICAI,
    says: 'Table 12 holds ITC of the year reversed, and Table 13 ITC of the year taken, in the next financial year\'s GSTR-3Bs from April to October filed up to 30 November.' },
  { id: 'g9_noitc', cite: 'GSTR-9 instructions on ITC (ICAI Technical Guide, November 2026)', url: ICAI,
    says: 'No ITC can be taken or reversed through the annual return itself. A liability found while preparing it is paid separately by FORM GST DRC-03, interest in cash.' },
];

export const lawById = (id: string): LawRef | undefined => ITC_LAW.find((l) => l.id === id);

// ---------------------------------------------------------------------------
// What the AI writes is checked: no figure and no citation of its own
// ---------------------------------------------------------------------------

/** Words that take the number after them out of the amounts (Table 13, Rule 42, FY 2025-26, GSTR-9, DRC-03). */
const NAMES = /\b(?:tables?|rules?|sections?|sec\.?|clauses?|annexures?|circulars?|notifications?|rows?|FY|GSTR|DRC|FORM(?:\s+GST)?)[\s-]*(?:no\.?\s*)?\d[\dA-Za-z()/-]*(?:\s*(?:,|and|to|or)\s*\d{1,3}[A-Za-z]?\d?\b(?![,.]?\d))*/gi;
const DATES = /\b\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\b(?:\s+\d{4})?/gi;

/** The amounts a text names, in rupees. */
export function amountsIn(text: string): number[] {
  const t = text.replace(DATES, ' ').replace(NAMES, ' ');
  const out: number[] = [];
  for (const m of t.matchAll(/(₹|\bRs\.?|\bINR)?\s*(?<![\w/.-])(\d[\d,]*(?:\.\d+)?)(?![\w/])/gi)) {
    const raw = m[2].replace(/,+$/, '');
    const n = Number(raw.replace(/,/g, ''));
    if (!Number.isFinite(n)) continue;
    const money = !!m[1] || raw.includes(',') || raw.includes('.');
    // Counts, days, years and percentages are not amounts.
    if (!money && (n < 200 || (raw.length === 4 && /^(?:19|20)/.test(raw)))) continue;
    if (/^\s*(?:%|per cent)/i.test(t.slice((m.index ?? 0) + m[0].length))) continue;
    out.push(n);
  }
  return out;
}

/** Amounts of a thousand and more in Indian grouping: 1523016.78 and 1,523,016.78 read as 15,23,016.78. Words around them stay. */
export function groupAmounts(text: string): string {
  // Names, dates and references are set aside first, so "Table 10", "05/06/2026" or an ARN is never touched.
  return text.replace(/(₹\s?|\bRs\.?\s?|\bINR\s?)?(?<![\w/.,-])(\d{1,3}(?:,\d{2,3})+|\d{4,})(\.\d+)?(?![\w/]|[.,]\d)/g, (all, cur: string | undefined, whole: string, dec: string | undefined) => {
    // A bare whole number may be a year, a bill or a code: only money is regrouped.
    if (!cur && !dec && !whole.includes(',')) return all;
    const d = whole.replace(/,/g, '');
    const g = d.length <= 3 ? d : `${d.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${d.slice(-3)}`;
    return `${cur ?? ''}${g}${dec ? (dec.length === 2 ? `${dec}0` : dec) : ''}`;
  });
}

/** Why a text may not be shown, or null: an amount that is not the working's, or law outside the list (`given`: the case's own words, which may be repeated). */
export function textProblem(text: string, amounts: readonly number[], given = ''): string | null {
  if (/\b(?:lakhs?|lacs?|crores?)\b/i.test(text)) return 'write amounts in full rupees, as given';
  for (const n of amountsIn(text)) {
    // To the paisa, or the same amount in whole rupees.
    if (!amounts.some((a) => Math.abs(Math.abs(a) - n) < 0.006 || (Number.isInteger(n) && Math.abs(Math.abs(a) - n) < 1))) {
      return `the amount ${n} is not one of the figures given`;
    }
  }
  const cites = `${ITC_LAW.map((l) => l.cite).join(' ')} ${given}`;
  for (const m of text.matchAll(/\b(sections?|sec\.|s\.|u\/s|rules?|circulars?|notifications?)\s*(?:no\.?\s*)?(\d+[A-Z]{0,2}(?:\/\d+)*)/gi)) {
    if (!new RegExp(`(?<![\\w/])${m[2].replace(/\//g, '\\/')}(?![\\w])`).test(cites)) return `"${m[0]}" is not in the list of law given`;
  }
  return null;
}

/** A short fingerprint of a case (cyrb53): the same figures, facts and remarks give the same one on both sides. */
export function digestOf(s: string): string {
  let h1 = 0xdeadbeef; let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
