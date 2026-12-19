// ITC on kasar / vatav, discounts received and balances written off (Kunal, 18 Dec 2026).
//
// Clients often settle a supplier's bill for less than its value (kasar / vatav, rate
// difference), receive a discount after the supply (with a GST credit note, or only a
// financial one), or write back a creditor they will never pay, while the ITC taken on the
// full invoice stays in the books. The working asks the preparer about each such ledger and
// gives the ITC's effect: how much, under which heads, where it goes in GSTR-9, and what
// reaches Payables with interest.
//
// The law the effects follow (checked 18 Dec 2026; §21 of docs/GSTR9_9C_WORKINGS.md):
//  * s.16(2) second proviso and Rule 37: value and tax not paid to the supplier within 180 days
//    of the invoice is ITC to reverse, with interest u/s 50 from the date it was availed; a
//    creditor written back, and kasar / vatav (the unpaid part of the bill), is never paid, so
//    its ITC is reversed for good. GSTR-9 Table 7A when reversed in this FY's GSTR-3B.
//  * s.15(3)(b) as amended by the Finance Act 2025 and the proviso to s.34(2): a discount after
//    the supply reduces the value only through a GST credit note, and then only if the recipient
//    reverses the ITC on it (Circular 253/10/2025 dropped the certificate Circular 212/6/2024
//    asked for). The credit note sits in GSTR-2B and nets in Table 4 of GSTR-3B, so GSTR-9 6B is
//    already net of it: no Table 7 line.
//  * Circular 92/11/2019: a financial (commercial) credit note carries no GST and does not reduce
//    the supplier's tax, so the recipient need not reverse ITC, provided the bill and its tax are
//    otherwise paid. FIRM POSITION: a discount settled by paying the bill short is kasar / vatav.
//  * s.17(5)(h): goods lost, stolen, destroyed or written off: GSTR-9 Table 7E.
//  * The firm's rules: ITC paid back through DRC-03 never goes into GSTR-9 (Payables once);
//    Table 12 only for ITC reversed in the next FY's GSTR-3B (typed on ITC reco › Tables 8, 12
//    & 13); both reach Payables with interest u/s 50 at 18%.
//
// Pure; no I/O. Workings locked before WOFF_FROM keep the earlier register (no lines here).

import type { Tax } from './types';
// Type only: scripts/verify-gstr9-writeoffs.mjs runs this file under node with no module resolution.
import type { InterestLine } from './interest50';

const INTEREST_RATE_50 = 0.18;
const isoDate = (s: string | null | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(`${s}T00:00:00Z`));

export type WriteOffKind =
  | 'kasar_vatav' // short settlement of a supplier's bill (Rule 37, for good)
  | 'creditor_written_back' // creditor or other balance written back / off, never to be paid (Rule 37, for good)
  | 'discount_cn' // post-supply discount by GST credit note (s.15(3)(b), s.34(2) proviso)
  | 'discount_fin' // post-supply discount by a financial credit note without GST (Circular 92/11/2019)
  | 'goods_written_off' // goods lost, stolen, destroyed or written off (s.17(5)(h))
  | 'other_itc' // another write-off of something ITC was taken on
  | 'no_itc'; // the ledger carries no ITC (sales side, unregistered supplier, blocked credit, ...)

export type WriteOffTreatment =
  | 'reversed_3b' // reversed in this FY's GSTR-3B (4B)
  | 'next_3b' // reversed in the next FY's GSTR-3B (4B) → Table 12
  | 'drc03' // paid (or to be paid) through DRC-03 → out of GSTR-9, Payables
  | 'in_books' // the books' ITC ledger already carries the reversal, so ITC reco's 7J − books gap holds it
  | 'no_reversal'; // no reversal is due (reason required)

export type WriteOffSource = 'sales' | 'purchases' | 'duties_input' | 'duties_output' | 'typed';

export interface WriteOffAiReading {
  kind: WriteOffKind;
  treatment: WriteOffTreatment;
  rate: number | null;
  taxIncl: boolean | null;
  summary: string;
  reasoning: string;
  gstr9: string;
  confidence: 'high' | 'medium' | 'low';
  question?: string;
  at: string;
}

export interface WriteOffRow {
  id: string;
  ledger: string;
  source: WriteOffSource;
  /** The ledger's amount in the books (positive). */
  amount: number;
  kind: WriteOffKind | null;
  treatment: WriteOffTreatment | null;
  /** GST rate (%) of the purchases the amount relates to; null = ITC typed. */
  rate: number | null;
  /** IGST (inter-State purchases) rather than CGST + SGST. */
  inter: boolean;
  /** The amount includes GST (kasar on the bill value); false = it is the value before tax. */
  taxIncl: boolean;
  /** ITC per head typed over the rate's figure; null = from the rate. */
  itc: Tax | null;
  /** When the ITC was availed (yyyy-mm-dd); null = assumed (the year's middle). */
  availedOn: string | null;
  /** When it was (or will be) reversed or paid (yyyy-mm-dd); null = assumed by treatment. */
  settledOn: string | null;
  /** Interest per head typed over the computed figure; null = computed. */
  interest: Tax | null;
  /** What the client does, and why this treatment. Required. */
  remark: string;
  ai?: WriteOffAiReading | null;
}

export interface WriteOffDoc {
  rows: WriteOffRow[];
}

/** Workings locked before this keep the earlier register (no write-off lines in Payables) while locked. */
export const WOFF_FROM = '2026-12-18T12:00:00Z';

export function woffLegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(WOFF_FROM).getTime();
}

export const KIND_LABEL: Record<WriteOffKind, string> = {
  kasar_vatav: 'Kasar / vatav (bill settled short)',
  creditor_written_back: 'Creditor / balance written back or off',
  discount_cn: 'Discount by GST credit note',
  discount_fin: 'Discount by financial credit note (no GST)',
  goods_written_off: 'Goods lost / destroyed / written off',
  other_itc: 'Other write-off with ITC',
  no_itc: 'No ITC involved',
};

export const TREATMENT_LABEL: Record<WriteOffTreatment, string> = {
  reversed_3b: 'Reversed in this FY’s GSTR-3B',
  next_3b: 'Reversed in the next FY’s GSTR-3B',
  drc03: 'Paid / to pay by DRC-03',
  in_books: 'Already reversed in the books’ ITC ledger',
  no_reversal: 'No reversal due',
};

export const KINDS = Object.keys(KIND_LABEL) as WriteOffKind[];
export const TREATMENTS = Object.keys(TREATMENT_LABEL) as WriteOffTreatment[];

/** Rule 37 kinds: value and tax never paid to the supplier; interest u/s 50 from availment. */
const RULE37: WriteOffKind[] = ['kasar_vatav', 'creditor_written_back'];

/** The treatment the law points to for a kind, before the preparer says what was done. */
export const DEFAULT_TREATMENT: Record<WriteOffKind, WriteOffTreatment> = {
  kasar_vatav: 'drc03',
  creditor_written_back: 'drc03',
  discount_cn: 'reversed_3b',
  discount_fin: 'no_reversal',
  goods_written_off: 'drc03',
  other_itc: 'drc03',
  no_itc: 'no_reversal',
};

/** The law the kind turns on, for the screen and the working paper. */
export const KIND_LAW: Record<WriteOffKind, string> = {
  kasar_vatav: 'S.16(2) second proviso, Rule 37: the part of the bill (value and tax) not paid within 180 days; reversed for good, interest u/s 50 from availment.',
  creditor_written_back: 'S.16(2) second proviso, Rule 37: a balance written back is never paid; ITC on it reversed for good, interest u/s 50 from availment.',
  discount_cn: 'S.15(3)(b) (Finance Act 2025) and s.34(2) proviso: the supplier’s GST credit note counts only if the recipient reverses the ITC on it; nets in 6B, no Table 7 line.',
  discount_fin: 'Circular 92/11/2019: a financial credit note carries no GST and leaves the supplier’s tax as it was; no reversal, provided the bill and its tax are paid.',
  goods_written_off: 'S.17(5)(h): ITC on goods lost, stolen, destroyed or written off is blocked; GSTR-9 Table 7E.',
  other_itc: 'ITC on what was written off is to be reversed to the extent it is no longer used for business or not paid for.',
  no_itc: 'No ITC was taken on what this ledger holds.',
};

// ---------------------------------------------------------------------------
// Candidate ledgers in the books

/**
 * Ledger names that usually hold kasar / vatav, discounts received or balances written off / back.
 * Bad debts and round off are left out: they are the sales side or nothing.
 */
const CANDIDATE_RE = /\b(kasar|kasaar|vatav|vatao|vataav|vattav|kasar\s*vatav|rate\s*diff(erence)?|short\s*(?:&|and)\s*excess|discount[s]?\s*(received|recd|rcvd|rec|income|earned|on\s*purchase)|disc\.?\s*(recd|rec|received)|purchase\s*discount|cash\s*discount|settlement\s*discount|trade\s*discount|qps|quantity\s*discount|turnover\s*discount|incentive\s*received|written\s*(off|back)|write[\s-]*(off|back)|w\/\s*(off|back)|sundry\s*(balances?|creditors?)|balances?\s*w(ritten)?|creditors?\s*w(ritten)?|liabilit(y|ies)\s*(no\s*longer|written)|no\s*longer\s*required|goods\s*(lost|destroyed|damaged)|stock\s*(written|loss|shortage|lost|damaged)|loss\s*by\s*fire|theft)/i;
const EXCLUDE_RE = /\b(bad\s*debts?|round(ed|ing)?\s*off|discount\s*allowed|sales\s*discount)\b/i;

export const looksLikeWriteOff = (name: string): boolean => !!name && CANDIDATE_RE.test(name) && !EXCLUDE_RE.test(name);

export interface WriteOffCandidate {
  key: string;
  ledger: string;
  source: Exclude<WriteOffSource, 'typed'>;
  amount: number;
  /** ITC the books already moved for it (a Duties & Taxes adjustment), when known. */
  itc: Tax | null;
  where: string;
}

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
export const candidateKey = (source: string, ledger: string) => `${source}:${norm(ledger)}`;
export const rowKey = (r: Pick<WriteOffRow, 'source' | 'ledger'>) => candidateKey(r.source, r.ledger);

const T0 = (): Tax => ({ i: 0, c: 0, s: 0, x: 0 });
const r2 = (n: number) => Math.round(n * 100) / 100;
const add = (...xs: Tax[]): Tax => xs.reduce((a, b) => ({ i: a.i + b.i, c: a.c + b.c, s: a.s + b.s, x: a.x + b.x }), T0());
const round = (t: Tax): Tax => ({ i: r2(t.i), c: r2(t.c), s: r2(t.s), x: r2(t.x) });
const total = (t: Tax) => t.i + t.c + t.s + t.x;
const nz = (t: Tax) => Math.abs(t.i) + Math.abs(t.c) + Math.abs(t.s) + Math.abs(t.x) > 0.005;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

interface AdjShape { reason: string; i: number; c: number; s: number | null; x: number }

interface BooksShape {
  sales?: { partB?: Array<{ ledger: string; amount: number }> };
  purchases?: { rows?: Array<{ ledger: string; taxable: number; igst: number; cgst: number; sgst: number | null; cess: number }> };
  duties_input?: { adjustments?: AdjShape[] };
  duties_output?: { adjustments?: AdjShape[] };
}

/** Every books ledger whose name looks like kasar / vatav, a discount received or a write-off. */
export function findCandidates(docs: BooksShape): WriteOffCandidate[] {
  const out = new Map<string, WriteOffCandidate>();
  const put = (c: WriteOffCandidate) => {
    const prev = out.get(c.key);
    if (prev) { prev.amount = r2(prev.amount + c.amount); if (c.itc) prev.itc = round(add(prev.itc ?? T0(), c.itc)); return; }
    out.set(c.key, c);
  };
  (docs.sales?.partB ?? []).forEach((r) => {
    if (looksLikeWriteOff(r.ledger)) put({ key: candidateKey('sales', r.ledger), ledger: r.ledger.trim(), source: 'sales', amount: r2(Math.abs(num(r.amount))), itc: null, where: 'Sales › Part B (income)' });
  });
  (docs.purchases?.rows ?? []).forEach((r) => {
    if (!looksLikeWriteOff(r.ledger)) return;
    const itc = { i: num(r.igst), c: num(r.cgst), s: r.sgst === null ? num(r.cgst) : num(r.sgst), x: num(r.cess) };
    put({ key: candidateKey('purchases', r.ledger), ledger: r.ledger.trim(), source: 'purchases', amount: r2(Math.abs(num(r.taxable))), itc: nz(itc) ? round(itc) : null, where: 'Purchases & ITC' });
  });
  const adj = (source: 'duties_input' | 'duties_output', where: string, rows: AdjShape[] | undefined) => {
    (rows ?? []).forEach((a) => {
      if (!looksLikeWriteOff(a.reason ?? '')) return;
      const itc = { i: Math.abs(num(a.i)), c: Math.abs(num(a.c)), s: Math.abs(a.s === null ? num(a.c) : num(a.s)), x: Math.abs(num(a.x)) };
      put({ key: candidateKey(source, a.reason), ledger: a.reason.trim(), source, amount: r2(total(itc)), itc: round(itc), where });
    });
  };
  adj('duties_input', 'Duties & Taxes (input) › other adjustments', docs.duties_input?.adjustments);
  adj('duties_output', 'Duties & Taxes (output) › other adjustments', docs.duties_output?.adjustments);
  return [...out.values()];
}

/** A row for a candidate, with what the books already say filled in. */
export function rowFromCandidate(c: WriteOffCandidate, id: string): WriteOffRow {
  return {
    id, ledger: c.ledger, source: c.source, amount: c.amount, kind: null,
    treatment: c.source === 'duties_input' ? 'in_books' : null,
    rate: c.itc ? null : 18, inter: false, taxIncl: c.source === 'sales', itc: c.itc,
    availedOn: null, settledOn: null, interest: null, remark: '', ai: null,
  };
}

// ---------------------------------------------------------------------------
// Effect

/** ITC per head from the rate, the amount and whether it includes GST; or the typed figure. */
export function itcOf(r: WriteOffRow): Tax {
  if (r.itc) return round({ i: num(r.itc.i), c: num(r.itc.c), s: num(r.itc.s), x: num(r.itc.x) });
  const rate = num(r.rate);
  if (rate <= 0 || r.amount <= 0) return T0();
  const tax = r.taxIncl ? (r.amount * rate) / (100 + rate) : (r.amount * rate) / 100;
  return r.inter ? round({ i: tax, c: 0, s: 0, x: 0 }) : round({ i: 0, c: tax / 2, s: tax / 2, x: 0 });
}

const fyStartYear = (fy: string) => Number(/^(\d{4})/.exec(fy)?.[1]) || 2025;
const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const dayMs = (s: string) => { const t = Date.parse(`${s}T00:00:00Z`); return Number.isFinite(t) ? t : NaN; };

/** Assumed dates when none is typed: availed mid-year; reversed / paid by the treatment's usual date. */
export function assumedDates(fy: string, t: WriteOffTreatment | null): { availed: string; settled: string } {
  const y = fyStartYear(fy);
  const availed = iso(y, 10, 20); // September's GSTR-3B: the middle of the year
  const settled = t === 'reversed_3b' ? iso(y + 1, 4, 20) // March's GSTR-3B
    : t === 'next_3b' ? iso(y + 1, 10, 20) // September's GSTR-3B of the next FY
    : iso(y + 1, 12, 31); // the GSTR-9 due date
  return { availed, settled };
}

/** Whether interest u/s 50 is worked for a row. */
export const interestApplies = (r: Pick<WriteOffRow, 'kind' | 'treatment'>): boolean => {
  if (!r.kind || r.kind === 'no_itc' || r.kind === 'discount_fin') return false;
  if (r.treatment === 'next_3b' || r.treatment === 'drc03') return true;
  // Rule 37: interest from availment even where the reversal was made in this year's GSTR-3B, or the books' ITC
  // ledger took it down (the ITC reco's gap carries the tax, not the interest).
  return (r.treatment === 'reversed_3b' || r.treatment === 'in_books') && RULE37.includes(r.kind);
};

export interface WriteOffLine {
  row: WriteOffRow;
  itc: Tax;
  interest: Tax;
  interestDays: number;
  availedOn: string;
  settledOn: string;
  availedAssumed: boolean;
  settledAssumed: boolean;
  /** Where the ITC sits in GSTR-9, in words. */
  gstr9: string;
  /** Tax reaching Payables (next FY 3B and DRC-03 only). */
  payable: Tax;
  /** What the preparer still has to do on this row (empty = decided). */
  problems: string[];
  law: string;
}

export interface WriteOffSummary {
  lines: WriteOffLine[];
  candidates: WriteOffCandidate[];
  /** Candidates no row decides yet. */
  undecided: WriteOffCandidate[];
  /** Rule 37 reversals made in this FY's GSTR-3B (must be within GSTR-9 7A). */
  t7A: Tax;
  /** s.17(5)(h) reversals made in this FY's GSTR-3B (within 7E, which defaults to 4B(1)). */
  t7E: Tax;
  /** Other reversals made in this FY's GSTR-3B (7H). */
  t7H: Tax;
  /** Reversed in the next FY's GSTR-3B (within Table 12). */
  t12: Tax;
  /** Paid by DRC-03 (out of GSTR-9). */
  drc03: Tax;
  /** Tax to Payables (t12 + drc03) and interest u/s 50. */
  payable: Tax;
  interest: Tax;
  /** The working behind `interest`, line by line. */
  interestLines: InterestLine[];
  /** Checks against the GSTR-9 figures (7A, Table 12). */
  checks: string[];
  /** Undecided candidates + rows with problems + failed checks. */
  open: number;
  legacy: boolean;
}

export interface WriteOffInput {
  financialYear: string;
  doc: WriteOffDoc | null | undefined;
  candidates: WriteOffCandidate[];
  /** GSTR-9 7A (Rule 37) and Table 12 as they stand, to check the reversals sit there. */
  t7A: Tax;
  t12: Tax;
  legacy?: boolean;
  /**
   * Interest u/s 50 up to this ISO date (interest50.ts): replaces the assumed payment date (the GSTR-9 due
   * date) of a row paid by DRC-03 whose date is not typed. A typed date, and a reversal in a GSTR-3B, stay.
   */
  interestTo?: string | null;
}

const tableFor = (r: WriteOffRow): string => {
  if (!r.kind || !r.treatment) return 'Not decided';
  if (r.kind === 'no_itc') return 'No effect: no ITC';
  switch (r.treatment) {
    case 'no_reversal': return 'No effect';
    case 'in_books': return RULE37.includes(r.kind)
      ? 'Tax in the ITC reco’s 7J − books gap (Annexure-3 row 3 / Table 12); interest u/s 50 to Payables'
      : 'In the ITC reco’s 7J − books gap (Annexure-3 row 3 / Table 12); no line of its own';
    case 'drc03': return 'Out of GSTR-9 (DRC-03); Payables, input side, with interest';
    case 'next_3b': return 'Table 12 (reversed in the next FY’s GSTR-3B); Payables, set off by that GSTR-3B, with interest';
    case 'reversed_3b':
      if (RULE37.includes(r.kind)) return 'Table 7A (Rule 37), reversed in this FY’s GSTR-3B 4B(2)';
      if (r.kind === 'goods_written_off') return 'Table 7E (s.17(5)(h)), reversed in this FY’s GSTR-3B 4B(1)';
      if (r.kind === 'discount_cn') return 'Table 6B, net of the supplier’s credit note (2B CDNR); no Table 7 line';
      return 'Table 7H (other reversal), reversed in this FY’s GSTR-3B';
  }
};

export function summariseWriteOffs(input: WriteOffInput): WriteOffSummary {
  const rows = input.doc?.rows ?? [];
  const keys = new Set(rows.map(rowKey));
  const undecided = input.candidates.filter((c) => !keys.has(c.key));
  const lines: WriteOffLine[] = rows.map((r) => {
    const itc = r.kind === 'no_itc' ? T0() : itcOf(r);
    const ass = assumedDates(input.financialYear, r.treatment);
    const availedOn = r.availedOn && Number.isFinite(dayMs(r.availedOn)) ? r.availedOn : ass.availed;
    const settledOn = r.settledOn && Number.isFinite(dayMs(r.settledOn)) ? r.settledOn
      : r.treatment === 'drc03' && isoDate(input.interestTo) ? input.interestTo : ass.settled;
    const days = Math.max(0, Math.round((dayMs(settledOn) - dayMs(availedOn)) / 86_400_000));
    const withInterest = interestApplies(r) && nz(itc);
    const interest = !withInterest ? T0() : r.interest ? round(r.interest) : round({ i: itc.i * 0.18 * days / 365, c: itc.c * 0.18 * days / 365, s: itc.s * 0.18 * days / 365, x: itc.x * 0.18 * days / 365 });
    const payable = r.kind && r.kind !== 'no_itc' && (r.treatment === 'drc03' || r.treatment === 'next_3b') ? itc : T0();
    const problems: string[] = [];
    if (!r.kind) problems.push('Say what the ledger is');
    if (r.kind && r.kind !== 'no_itc' && !r.treatment) problems.push('Say how the ITC was dealt with');
    if (r.kind && r.kind !== 'no_itc' && r.treatment && r.treatment !== 'no_reversal' && !nz(itc)) problems.push('Give the ITC: a rate or the tax per head');
    if (r.remark.trim().length < 5) problems.push('Write what the client does (remark)');
    if (r.kind && RULE37.includes(r.kind) && r.treatment === 'no_reversal') problems.push('Rule 37 leaves no room for “no reversal” on an unpaid bill: choose how it is reversed');
    return {
      row: r, itc, interest, interestDays: withInterest ? days : 0, availedOn, settledOn,
      availedAssumed: availedOn !== r.availedOn, settledAssumed: settledOn !== r.settledOn && settledOn !== input.interestTo,
      gstr9: tableFor(r), payable, problems, law: r.kind ? KIND_LAW[r.kind] : '',
    };
  });
  const pick = (f: (l: WriteOffLine) => boolean) => round(add(...lines.filter(f).map((l) => l.itc)));
  const decided = (l: WriteOffLine) => !!l.row.kind && l.row.kind !== 'no_itc';
  const t7A = pick((l) => decided(l) && l.row.treatment === 'reversed_3b' && RULE37.includes(l.row.kind!));
  const t7E = pick((l) => decided(l) && l.row.treatment === 'reversed_3b' && l.row.kind === 'goods_written_off');
  const t7H = pick((l) => decided(l) && l.row.treatment === 'reversed_3b' && l.row.kind === 'other_itc');
  const t12 = pick((l) => decided(l) && l.row.treatment === 'next_3b');
  const drc03 = pick((l) => decided(l) && l.row.treatment === 'drc03');
  const payable = round(add(t12, drc03));
  const interest = round(add(...lines.map((l) => l.interest)));
  const interestLines: InterestLine[] = lines.filter((l) => nz(l.interest) || l.interestDays > 0).map((l) => ({
    key: `woff-${l.row.id}`,
    label: `${l.row.ledger || 'Write-off'}: ITC ${l.row.treatment === 'drc03' ? 'paid by DRC-03' : 'reversed'}`,
    base: l.itc,
    from: l.availedOn,
    fromNote: l.availedAssumed ? 'availed (assumed: September return)' : 'availed',
    to: l.settledOn,
    days: l.interestDays,
    rate: INTEREST_RATE_50,
    interest: l.interest,
    typed: !!l.row.interest,
  }));
  const checks: string[] = [];
  const short = (have: Tax, need: Tax) => (['i', 'c', 's', 'x'] as const).some((h) => need[h] - have[h] > 0.5);
  const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
  if (nz(t7A) && short(input.t7A, t7A)) checks.push(`GSTR-9 Table 7A (${inr(total(input.t7A))}) is below the Rule 37 reversals this working says were made in this FY’s GSTR-3B (${inr(total(t7A))}): type them in 7A (Table 7 entries).`);
  if (nz(t12) && short(input.t12, t12)) checks.push(`GSTR-9 Table 12 (${inr(total(input.t12))}) is below what this working says was reversed in the next FY’s GSTR-3B (${inr(total(t12))}): type it in Table 12 (Tables 8, 12 & 13).`);
  const open = undecided.length + lines.filter((l) => l.problems.length).length + checks.length;
  return { lines, candidates: input.candidates, undecided, t7A, t7E, t7H, t12, drc03, payable, interest, interestLines, checks, open, legacy: !!input.legacy };
}

/** A blank row typed by hand. */
export const blankRow = (id: string): WriteOffRow => ({
  id, ledger: '', source: 'typed', amount: 0, kind: null, treatment: null, rate: 18, inter: false, taxIncl: true,
  itc: null, availedOn: null, settledOn: null, interest: null, remark: '', ai: null,
});

export const isNonZero = nz;
export const taxTotal = total;
