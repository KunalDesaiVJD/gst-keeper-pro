// GSTR-9C Tables 11 and 16 filled by the working (Kunal, 24 Dec 2026): the additional tax payable but not
// paid, taken from Payables after the set-offs, never typed unless a person with the duty types over a row.
// docs/GSTR9_9C_WORKINGS.md §30.
//
// POSITION: an un-reconciled turnover (5R / 7G) is not itself a tax. Only what Payables carries as due reaches
// these tables: the output side in Table 11, the input side in Table 16. What a DRC-03 or a GSTR-3B already
// set off is paid, so it is out of tables that report what is "payable but not paid".
// Pure: computeWorkings() hands it the payables; it feeds nothing back into them.

import {
  GSTR9C_T11_KEYS,
  GSTR9C_T16_KEYS,
  type Gstr9cDoc,
  type Gstr9cT11Key,
  type Gstr9cT16Key,
  type RateWiseRow,
  type Tax,
  type ValTax,
} from './types';

/** Table 11 tax rows the working fills. 11I to 11K (late fee, penalty, others) are typed; 11H (interest) is filled while nothing is typed there (1 Jan 2027, docs §81). */
export const T11_AUTO_KEYS = GSTR9C_T11_KEYS.filter((k) => !['H', 'I', 'J', 'K'].includes(k)) as Gstr9cT11AutoKey[];
export type Gstr9cT11AutoKey = Exclude<Gstr9cT11Key, 'H' | 'I' | 'J' | 'K'>;
/** Table 16 rows the working fills. 16F (penalty) is typed. */
export const T16_AUTO_KEYS = GSTR9C_T16_KEYS.filter((k) => k !== 'F') as Gstr9cT16AutoKey[];
export type Gstr9cT16AutoKey = Exclude<Gstr9cT16Key, 'F'>;

/** Workings locked before this keep Tables 11 and 16 as they were typed, while locked. */
export const C9_AUTO_FROM = '2026-12-24T16:00:00Z';

export function c9AutoLegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(C9_AUTO_FROM).getTime();
}

const HEADS = ['i', 'c', 's', 'x'] as const;
type Head = (typeof HEADS)[number];
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
const zero = (): Tax => ({ i: 0, c: 0, s: 0, x: 0 });
const zRow = (): RateWiseRow => ({ t: 0, i: 0, c: 0, s: 0, x: 0 });
const each = (f: (h: Head) => number): Tax => ({ i: f('i'), c: f('c'), s: f('s'), x: f('x') });
const any = (t: Tax) => HEADS.some((h) => Math.abs(t[h]) > 0.004);
const sum = (list: Tax[]): Tax => each((h) => list.reduce((s, t) => s + n(t[h]), 0));

// ---------------------------------------------------------------- typed over

type Typed11 = Pick<Gstr9cDoc, 't11' | 't11Over'>;
type Typed16 = Pick<Gstr9cDoc, 't16' | 't16Over'>;

/** A Table 11 row typed by a person: typed over the working, or (before 24 Dec 2026) a figure typed in the table. */
export function typedT11(doc: Typed11, k: Gstr9cT11AutoKey): RateWiseRow | null {
  const over = doc.t11Over?.[k];
  if (over) return { ...zRow(), ...over };
  const old = doc.t11?.[k];
  return old && (['t', ...HEADS] as const).some((h) => Math.abs(n(old[h])) > 0.004) ? { ...zRow(), ...old } : null;
}

export function typedT16(doc: Typed16, k: Gstr9cT16AutoKey): number | null {
  const over = doc.t16Over?.[k];
  if (typeof over === 'number') return over;
  const old = n(doc.t16?.[k]);
  return Math.abs(old) > 0.004 ? old : null;
}

/** Type over a row (null = back to the working's figure). The earlier typed figure goes with it. */
export function writeT11(doc: Gstr9cDoc, k: Gstr9cT11AutoKey, v: RateWiseRow | null): Gstr9cDoc {
  const over = { ...(doc.t11Over ?? {}) };
  if (v) over[k] = v; else delete over[k];
  return { ...doc, t11: { ...doc.t11, [k]: zRow() }, t11Over: Object.keys(over).length ? over : null };
}

export function writeT16(doc: Gstr9cDoc, k: Gstr9cT16AutoKey, v: number | null): Gstr9cDoc {
  const over = { ...(doc.t16Over ?? {}) };
  if (v !== null) over[k] = v; else delete over[k];
  return { ...doc, t16: { ...doc.t16, [k]: 0 }, t16Over: Object.keys(over).length ? over : null };
}

// --------------------------------------------------------------- from Payables

interface Component { key: string; value: Tax; own?: boolean }
interface Side { components: Component[]; setOff: Tax }

/** Not tax: the interest lines Payables carries. */
const isInterest = (key: string) => /Interest$/.test(key);
/** Rule 86B asks for cash in place of credit on tax already declared: not a Table 6 / 8 / 10 difference. */
const isR86b = (key: string) => key === 'r86b' || key === 'r86bInterest';
/** What the 9C's own typed rows add to Payables: never read back into the tables. */
const isFrom9c = (key: string) => key === 'c11' || key === 'c16';

/**
 * One side's payable split into tax and interest, less the set-offs. As in Payables, lines of the same money net
 * against each other and an `own` line stands alone. A set-off pays the tax first, then the interest.
 */
function unpaid(side: Side, leave: (key: string) => boolean): { gross: Tax; tax: Tax; interest: Tax; setOff: Tax } {
  const use = side.components.filter((c) => !leave(c.key));
  const netted = sum(use.filter((c) => !c.own).map((c) => c.value));
  const own = sum(use.filter((c) => c.own).map((c) => c.value));
  const interestAll = sum(use.filter((c) => isInterest(c.key)).map((c) => c.value));
  const gross = each((h) => r2(Math.max(netted[h], 0) + own[h]));
  const interestDue = each((h) => Math.min(Math.max(interestAll[h], 0), Math.max(gross[h], 0)));
  const taxDue = each((h) => Math.max(gross[h] - interestDue[h], 0));
  const paid = each((h) => Math.max(n(side.setOff[h]), 0));
  return {
    gross,
    tax: each((h) => r2(Math.max(taxDue[h] - paid[h], 0))),
    interest: each((h) => r2(Math.max(interestDue[h] - Math.max(paid[h] - taxDue[h], 0), 0))),
    setOff: each((h) => r2(Math.min(paid[h], gross[h]))),
  };
}

// ------------------------------------------------------------------ the rates

const RATE: Partial<Record<Gstr9cT11AutoKey, number>> = { A: 5, A1: 6, B: 12, C: 18, D: 28, D1: 40, E: 3, F: 0.25, G: 0.1 };
/** Table 9's rate rows (reverse charge ones too) → the Table 11 row of the same rate. */
const FROM_T9: Record<string, Gstr9cT11AutoKey> = {
  A: 'A', B: 'A', B1: 'A1', C: 'B', D: 'B', E: 'C', F: 'C', G: 'D', H: 'D', H1: 'D1', H2: 'D1', I: 'E', J: 'F', K: 'G', K1: 'G1',
};
const gst = (t: Tax) => n(t.i) + n(t.c) + n(t.s);

/**
 * The unpaid output tax on Table 11's rate rows. Books at one rate: all of it. Books at several: each
 * books-over-portal line (RCM, then the Table 4 rows) whose tax is exactly one of those rates takes its own tax;
 * what no line explains goes to "Others %" and is reported (`untraced`), never guessed.
 */
function byRate(tax: Tax, t9Rows: Record<string, RateWiseRow>, lines: ValTax[]): { rows: Partial<Record<Gstr9cT11AutoKey, RateWiseRow>>; untraced: Tax } {
  const rows: Partial<Record<Gstr9cT11AutoKey, RateWiseRow>> = {};
  if (!any(tax)) return { rows, untraced: zero() };
  const books: Partial<Record<Gstr9cT11AutoKey, { t: number; tax: number }>> = {};
  Object.entries(FROM_T9).forEach(([k9, k]) => {
    const r = t9Rows[k9];
    if (!r || Math.abs(gst(r)) < 0.005) return;
    const b = books[k] ?? { t: 0, tax: 0 };
    books[k] = { t: b.t + n(r.t), tax: b.tax + gst(r) };
  });
  const keys = Object.keys(books) as Gstr9cT11AutoKey[];
  const rateOf = (k: Gstr9cT11AutoKey): number => RATE[k] ?? (books[k] && books[k]!.t > 0 ? (books[k]!.tax / books[k]!.t) * 100 : 0);
  const put = (k: Gstr9cT11AutoKey, v: Tax, valued = true) => {
    const cur = rows[k] ?? zRow();
    const rate = valued ? rateOf(k) : 0;
    rows[k] = {
      t: r2(cur.t + (rate > 0 ? (gst(v) * 100) / rate : 0)),
      i: r2(cur.i + v.i), c: r2(cur.c + v.c), s: r2(cur.s + v.s), x: r2(cur.x + v.x),
    };
  };
  if (keys.length === 1) {
    put(keys[0], tax);
    return { rows, untraced: zero() };
  }
  let left = tax;
  lines.forEach((l) => {
    if (l.t <= 0.004 || gst(l) <= 0.004) return;
    const rate = (gst(l) / l.t) * 100;
    // Within a rupee of the line's tax: the paise a ledger rounds, never the gap between two rates.
    const k = keys.find((x) => RATE[x] !== undefined && Math.abs(rate - RATE[x]!) < 0.05 && Math.abs(gst(l) - (l.t * RATE[x]!) / 100) <= 1);
    if (!k) return;
    const take = each((h) => Math.min(left[h], Math.max(n(l[h]), 0)));
    if (!any(take)) return;
    put(k, take);
    left = each((h) => left[h] - take[h]);
  });
  const untraced = each((h) => r2(left[h]));
  if (any(untraced)) put('G1', untraced, false);
  return { rows, untraced: any(untraced) ? untraced : zero() };
}

// ------------------------------------------------------------------- the tables

export interface C9Additional {
  /** The working fills the tables (false: GSTR-9 only, or locked before C9_AUTO_FROM). */
  on: boolean;
  t11: {
    /** The rows as the form carries them: typed over, else filled. */
    rows: Record<Gstr9cT11Key, RateWiseRow>;
    auto: Record<Gstr9cT11AutoKey, RateWiseRow>;
    typed: Gstr9cT11AutoKey[];
    /** Output tax found payable, what is set off, and what is left (= the filled rows). */
    payable: Tax;
    setOff: Tax;
    unpaid: Tax;
    /** Interest of the output side still unpaid: row H, unless typed. */
    interest: Tax;
    /** Part of `unpaid` whose rate the books do not show: in "Others %" until typed at its rate. */
    untraced: Tax;
  };
  t16: {
    rows: Record<Gstr9cT16Key, number>;
    auto: Record<Gstr9cT16AutoKey, number>;
    typed: Gstr9cT16AutoKey[];
    payable: Tax;
    setOff: Tax;
    unpaid: Tax;
    interest: Tax;
  };
}

export function c9Additional(x: {
  doc: Gstr9cDoc;
  on: boolean;
  output: Side;
  input: Side;
  /** GSTR-9C Table 9 rows: the books' tax by rate. */
  t9Rows: Record<string, RateWiseRow>;
  /** Books less portal, signed so that a positive tax is owed: RCM first, then the Table 4 rows. */
  lines: ValTax[];
}): C9Additional {
  const none = { gross: zero(), tax: zero(), interest: zero(), setOff: zero() };
  const out = x.on ? unpaid(x.output, (k) => isR86b(k) || isFrom9c(k)) : none;
  const inp = x.on ? unpaid(x.input, isFrom9c) : none;
  const rated = byRate(out.tax, x.t9Rows, x.lines);

  const auto11 = {} as C9Additional['t11']['auto'];
  const rows11 = {} as C9Additional['t11']['rows'];
  const typed11: Gstr9cT11AutoKey[] = [];
  T11_AUTO_KEYS.forEach((k) => {
    auto11[k] = rated.rows[k] ?? zRow();
    const t = typedT11(x.doc, k);
    if (t) typed11.push(k);
    rows11[k] = t ?? auto11[k];
  });
  (['H', 'I', 'J', 'K'] as const).forEach((k) => { rows11[k] = { ...zRow(), ...(x.doc.t11?.[k] ?? {}) }; });
  if (!any(rows11.H)) rows11.H = { ...zRow(), ...out.interest };

  const auto16: C9Additional['t16']['auto'] = {
    A: inp.tax.c, B: inp.tax.s, C: inp.tax.i, D: inp.tax.x,
    E: r2(inp.interest.i + inp.interest.c + inp.interest.s + inp.interest.x),
  };
  const rows16 = { F: n(x.doc.t16?.F) } as C9Additional['t16']['rows'];
  const typed16: Gstr9cT16AutoKey[] = [];
  T16_AUTO_KEYS.forEach((k) => {
    const t = typedT16(x.doc, k);
    if (t !== null) typed16.push(k);
    rows16[k] = t ?? auto16[k];
  });

  return {
    on: x.on,
    t11: { rows: rows11, auto: auto11, typed: typed11, payable: out.gross, setOff: out.setOff, unpaid: out.tax, interest: out.interest, untraced: rated.untraced },
    t16: { rows: rows16, auto: auto16, typed: typed16, payable: inp.gross, setOff: inp.setOff, unpaid: inp.tax, interest: inp.interest },
  };
}

/** Part V against Tables 11 and 16, tax per head: what Part V leaves out (positive) or adds (negative). */
export function partVGap(w: Pick<C9Additional, 't11' | 't16'>, partV: Gstr9cDoc['partV'] | undefined): Tax {
  const t11 = sum(T11_AUTO_KEYS.map((k) => w.t11.rows[k]));
  const t16: Tax = { c: w.t16.rows.A, s: w.t16.rows.B, i: w.t16.rows.C, x: w.t16.rows.D };
  const pv = sum(([...T11_AUTO_KEYS, 'H'] as const).map((k) => partV?.[k] ?? zRow()));
  return each((h) => r2(t11[h] + t16[h] - pv[h]));
}
