// Vendor GSTIN Risk Report: a person's answer on a point, and what it does to
// the report (docs/VENDOR_GSTIN_RISK.md §8). Pure data and rules; the rows are
// vendor_risk_decisions / vendor_exemptions, written only by the database
// function vendor_risk_decide (20261231160000).
//
// An answer never hides a risk: a settled point is shown as settled, with who
// said so, when and on what; it is asked again when more ITC has come under it
// than was there when it was answered; and it holds for its own year only,
// except an exempt class, which is a fact about the vendor.
import { FINDINGS, MATERIAL_FLOOR, MATERIAL_TAX, type FindingCode } from './rules';

export type Answer = 'irn_seen' | 'exempt' | 'stands' | 'itc_out' | 'given_up' | 'corrected' | 'waiting' | 'withdrawn';

/** What an answer is given on. The e-invoice findings are one question, worded by the evidence. */
export type DecisionPoint = FindingCode | 'EINVOICE';
export const pointOf = (code: FindingCode): DecisionPoint => (FINDINGS[code].check === 'E-invoice' ? 'EINVOICE' : code);
export const pointLabel = (p: string): string => (p === 'EINVOICE' ? 'E-invoice: invoices without an IRN' : FINDINGS[p as FindingCode]?.label ?? p);

/** One row of vendor_risk_decisions. */
export interface DecisionLite {
  id: number;
  fy: string;
  gstin: string;
  point: string;
  answer: Answer;
  note: string | null;
  exemption: string | null;
  /** The ITC in question when it was answered. */
  amount: number;
  /** ISO date (waiting). */
  lookAgainOn: string | null;
  by: string | null;
  /** ISO timestamp. */
  at: string;
}
/** One row of vendor_exemptions. */
export interface VendorExemptionLite { gstin: string; exemption: string; note: string | null; by: string | null; at: string }

export interface AnswerDef {
  answer: Exclude<Answer, 'withdrawn'>;
  label: string;
  /** What choosing it does, in one line. */
  effect: string;
  noteLabel: string;
  noteRequired: boolean;
  /** The point is asked again once the ITC under it has grown by this much; null: never on the amount. */
  grows: number | null;
}

export const ANSWERS: Record<Exclude<Answer, 'withdrawn'>, AnswerDef> = {
  irn_seen: { answer: 'irn_seen', label: 'IRN seen on the invoice copies', effect: 'The vendor issues e-invoices, so the ITC stands. Settled for the year.', noteLabel: 'Which invoices were seen', noteRequired: false, grows: MATERIAL_TAX },
  exempt: { answer: 'exempt', label: 'Vendor is exempt from e-invoicing', effect: 'Kept for this vendor in every client and every year.', noteLabel: 'What shows it (bill, certificate)', noteRequired: false, grows: null },
  corrected: { answer: 'corrected', label: 'Corrected in the books', effect: 'Settled for the year.', noteLabel: 'What was corrected', noteRequired: false, grows: MATERIAL_FLOOR },
  stands: { answer: 'stands', label: 'Checked: the ITC stands', effect: 'Settled for the year, with your note as the reason.', noteLabel: 'What was seen, and why it stands', noteRequired: true, grows: MATERIAL_FLOOR },
  itc_out: { answer: 'itc_out', label: 'ITC not claimed, or reversed', effect: 'Settled for the year. The report shows the ITC as out.', noteLabel: 'Never claimed, or the month of the reversal', noteRequired: true, grows: MATERIAL_FLOOR },
  given_up: { answer: 'given_up', label: 'Recovered from the vendor, or charged off', effect: 'Settled for the year. The report shows the ITC as out.', noteLabel: 'Debit note or entry', noteRequired: false, grows: MATERIAL_FLOOR },
  waiting: { answer: 'waiting', label: 'Asked the vendor, waiting', effect: 'Moves to Monitor, and comes back on the day you give.', noteLabel: 'What was asked', noteRequired: false, grows: MATERIAL_FLOOR },
};

const BOOKS: DecisionPoint[] = ['INVALID_GSTIN', 'NOT_FOUND_ON_PORTAL', 'NAME_MISMATCH', 'TDS_TCS_REGISTRATION', 'BILLS_FOUND', 'BILLS_OTHER_GSTIN', 'DUPLICATE_BOOKING', 'BOOKS_NOT_IN_2B', 'NOT_IN_BOOKS'];
const LOST: DecisionPoint[] = ['BILLS_NOT_REPORTED', 'BOOKS_NOT_IN_2B', 'NOT_IN_BOOKS', 'INVALID_GSTIN', 'NOT_FOUND_ON_PORTAL'];

/** The answers a point can be given, the usual one first. */
export function answersFor(p: DecisionPoint): AnswerDef[] {
  const a: AnswerDef['answer'][] = p === 'EINVOICE' ? ['irn_seen', 'exempt', 'waiting', 'itc_out', 'stands']
    : [...(BOOKS.includes(p) ? ['corrected' as const] : []), 'itc_out', ...(LOST.includes(p) ? ['given_up' as const] : []), 'stands', 'waiting'];
  return a.map((x) => ANSWERS[x]);
}

export const ITC_OUT: Answer[] = ['itc_out', 'given_up'];

const key = (gstin: string, point: string) => `${gstin}|${point}`;
/** The answer that counts for each vendor and point of the year: the latest, unless it was taken back. */
export function latestDecisions(rows: DecisionLite[], fy: string): Map<string, DecisionLite> {
  const m = new Map<string, DecisionLite>();
  for (const r of rows) { if (r.fy !== fy) continue; const k = key(r.gstin, r.point); const cur = m.get(k); if (!cur || r.id > cur.id) m.set(k, r); }
  return m;
}
export const decisionOf = (m: Map<string, DecisionLite>, gstin: string, point: string): DecisionLite | null => m.get(key(gstin, point)) ?? null;

export type Standing =
  | { state: 'settled' }
  | { state: 'waiting' }
  /** Asked again, and why. */
  | { state: 'asked_again'; why: string };

/** Whether an answer still holds for what the point turns on today. */
export function standingOf(d: DecisionLite, amount: number, today: string, say: { rupees: (n: number) => string; dmy: (d: string) => string }): Standing | null {
  if (d.answer === 'withdrawn') return null;
  const def = ANSWERS[d.answer];
  if (!def) return null;
  if (d.answer === 'waiting' && d.lookAgainOn && d.lookAgainOn <= today) return { state: 'asked_again', why: `the day to look again (${say.dmy(d.lookAgainOn)}) has come` };
  if (def.grows !== null && amount - d.amount >= def.grows) return { state: 'asked_again', why: `the ITC in question was ${say.rupees(d.amount)} then and is ${say.rupees(amount)} now` };
  return { state: d.answer === 'waiting' ? 'waiting' : 'settled' };
}
