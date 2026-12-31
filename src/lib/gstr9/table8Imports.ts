// GSTR-9 Table 8C never holds import of goods (§76 of docs/GSTR9_9C_WORKINGS.md, Kunal, 31 Dec 2026: "this should have
// been not reported here. pertains to import").
//
// Table 13 is all the ITC of the year availed in the next one, imports included. The form (N/N 13/2025-CT) then splits it
// for Table 8: 8C is "ITC on inward supplies (other than imports and inward supplies liable to reverse charge ...)
// availed in the next financial year", and 8H1 the "IGST credit availed on import of goods in next financial year", which
// is part of 8G. So 8C not typed is Table 13 less 8H1, on IGST and cess. Until 31 Dec 2026 it was the whole of Table 13.
//
// Nothing here guesses the amount. Where Table 13 holds IGST or cess and the working itself shows import of goods, how
// much of it is import must be said (an amount in 8H1, or none), and the sign-off waits for it.
//
// Pure; no I/O.

import type { AnnualReturnDocs, Gstr9ManualDoc, Tax } from './types';

export const T13_IMPORT_KEY = 'itc.t13import';

/** Workings verified or locked before this are not asked; the step points the question out instead. */
export const T8_IMPORT_FROM = '2026-12-31T14:45:00Z';

export function t8ImportLegacyFor(period: { status?: string | null; locked_at?: string | null; verified_at?: string | null } | null | undefined): boolean {
  if (!period) return false;
  const before = (at: string) => new Date(at).getTime() < new Date(T8_IMPORT_FROM).getTime();
  if (period.status === 'locked') return !period.locked_at || before(period.locked_at);
  return !!period.verified_at && before(period.verified_at);
}

/** IGST and cess: the only heads an import of goods carries. */
export interface ImportTax { i: number; x: number }
const HEADS = ['i', 'x'] as const;
const r2 = (n: number) => Math.round(n * 100) / 100 || 0;
const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const importWords = (t: ImportTax): string => [Math.abs(t.i) > 0.004 && `IGST ${money(t.i)}`, Math.abs(t.x) > 0.004 && `Cess ${money(t.x)}`].filter(Boolean).join(', ') || 'nil';

const LEDGER = /\b(customs?|imports?|imported|bills?\s+of\s+entry|boe|icegate)\b/i;
const SERVICE = /\bservices?\b/i;
const REMARK = /\b(imports?\s+(of\s+)?goods|imported\s+goods|goods\s+imported|customs?\s+duty|bills?\s+of\s+entry|boe|icegate)\b/i;

/** Why this working is taken to have import of goods, in words; empty = no sign of any. */
export function importSigns(docs: Pick<AnnualReturnDocs, 'purchases' | 'justifications'>): string[] {
  const out: string[] = [];
  const row = docs.purchases.rows.find((r) => (Number(r.igst) || Number(r.cess)) && (r.head === 'imported_goods' || (LEDGER.test(r.ledger ?? '') && !SERVICE.test(r.ledger ?? ''))));
  if (row) out.push(row.ledger?.trim() ? `the ledger "${row.ledger.trim()}"` : 'a ledger under Imported goods');
  if (Object.values(docs.justifications.lines).some((j) => REMARK.test(j?.text ?? ''))) out.push('a remark that speaks of import of goods');
  return out;
}

export interface T13Import {
  /** IGST and cess of Table 13. */
  t13: ImportTax;
  /** Of it, import of goods: 8H1. */
  h1: ImportTax;
  /** What is left for 8C. */
  rest: ImportTax;
  signs: string[];
  /** A person said none of it is import, for Table 13 as it stands now. */
  none: boolean;
  /** Table 13 holds IGST or cess, the working shows imports, and nobody has said how much of it is import. */
  unanswered: boolean;
  /** 8C and 8H1 together hold more than Table 13 on IGST or cess: the same ITC is in both. */
  over: ImportTax | null;
  /** Checked before the rule: pointed out, not asked. */
  kept: boolean;
}

/** 8C when it is not typed: Table 13 less the import of goods in 8H1, never pushed below nil by it. */
export const t8CFrom = (t13: Tax, h1: Tax): Tax => {
  const less = (h: 'i' | 'x') => (h1[h] > 0 ? r2(Math.max(Math.min(t13[h], 0), t13[h] - h1[h])) : t13[h]);
  return { ...t13, i: less('i'), x: less('x') };
};

export function t13Import(docs: AnnualReturnDocs, t13: Tax, t8: { C: Tax; H1: Tax }, tolerance: number, legacy: boolean): T13Import {
  const tol = Math.max(tolerance, 0) + 1e-9;
  const h1 = { i: t8.H1.i, x: t8.H1.x };
  const signs = importSigns(docs);
  const said = docs.gstr9.t8NoImport;
  const given = HEADS.some((h) => h1[h] > 0.004);
  const none = !given && !!said && HEADS.every((h) => Math.abs((Number(said[h]) || 0) - t13[h]) <= 1);
  // Against Table 13 as it is, or nil where it is a minus.
  const more = { i: r2(t8.C.i + h1.i - Math.max(0, t13.i)), x: r2(t8.C.x + h1.x - Math.max(0, t13.x)) };
  const over = given && HEADS.some((h) => h1[h] > 0.004 && more[h] > tol) ? { i: h1.i > 0.004 ? Math.max(0, more.i) : 0, x: h1.x > 0.004 ? Math.max(0, more.x) : 0 } : null;
  return {
    t13: { i: t13.i, x: t13.x }, h1, rest: { i: r2(t13.i - h1.i), x: r2(t13.x - h1.x) }, signs, none,
    unanswered: !given && !none && signs.length > 0 && HEADS.some((h) => t13[h] > tol),
    over, kept: legacy,
  };
}

/** What is wrong, in one or two sentences; null = nothing. */
export function t13ImportProblem(m: T13Import): string | null {
  if (m.unanswered) return `Table 13 holds ${importWords(m.t13)}, and this client imports goods (${m.signs.join(', ')}). Say how much of it is import of goods: that part goes to 8G and 8H1, never to 8C.`;
  if (m.over) return `8C and 8H1 together are ${importWords(m.over)} more than Table 13, so the same ITC is counted twice, or 8H1 is more than was claimed next year. 8C leaves imports out.`;
  return null;
}

/** The sheet with the answer: the import in Table 13 (8H1), or null for "none of it" as Table 13 stands. */
export function withT13Import(d: Gstr9ManualDoc, amount: ImportTax | null, t13: ImportTax): Gstr9ManualDoc {
  const { t8NoImport: _was, ...rest } = d;
  void _was;
  const h1 = { i: r2(amount?.i ?? 0), c: 0, s: null, x: r2(amount?.x ?? 0) };
  return amount ? { ...rest, t8H1: h1 } : { ...rest, t8H1: h1, t8NoImport: { i: r2(t13.i), x: r2(t13.x) } };
}
