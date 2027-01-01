// The GSTR-9 / 9C draft worked from a client's Tally books (docs/GSTR9_9C_WORKINGS.md §85).
// Pure: the same books and the same answers always give the same draft. Every figure is a sum of Tally entries; what the
// entries do not settle becomes a question for a person, never a guess. Writing it into the working is apply.ts.
import { FY_MONTHS, type ExpenseHead, type MonthKey, type NonTaxNature, type NonTaxRow, type PurchaseRow, type RcmCategory, type RcmItcTable, type SalesRow, type OutwardCategory, type SupplyType, type TaxIn } from '../types';
import type { BooksLedger } from './books';
import { headHint, ledgerKind, mayBeBlocked, natureHint, rateInName, rcmHint, type LedgerKind } from './classify';
import { r2, rateOf, splitEntry, type Heads, type Share } from './split';

/** A Tally entry as read: d date, b Tally's own voucher type, n number, p party, pg its GSTIN, x narration, e [ledger, debit plus]. */
export interface Voucher { g: string; d: string; t: string; b: string; n: string; p: string; pg?: string; x: string; e: Array<[string, number]> }

export type DtoGroup = 'sales' | 'creditNote';
export type DtiGroup = 'purchase' | 'debitNote' | 'suspRev' | 'suspRev180' | 'suspReclaim' | 'suspReclaim180';
export const DTI_GROUPS: DtiGroup[] = ['purchase', 'debitNote', 'suspRev', 'suspRev180', 'suspReclaim', 'suspReclaim180'];

export type QuestionKind = 'audited' | 'nature' | 'rcm_due' | 'rcm_rate' | 'orphan' | 'blocked' | 'head' | 'person';
export interface Example { d: string; t: string; n: string; p: string; x: string; a: number }
export interface Question {
  /** Also the key an answer is kept under, for this client and the years after. */
  key: string;
  kind: QuestionKind;
  ledger: string | null;
  title: string;
  why: string;
  amount: number;
  /** Empty: nothing to choose, a person looks at it in the step. */
  options: Array<{ v: string; label: string }>;
  hint: string | null;
  /** Set when the assistant, not a rule, suggested it: why, in its words. */
  hintWhy?: string;
  answer: string | null;
  step: 'sales' | 'purchases' | 'duties' | 'rcm' | 'gstr9' | 'portal';
  examples: Example[];
}
export type Answers = Record<string, string>;

export interface Draft {
  partA: SalesRow[];
  partB: NonTaxRow[];
  purchases: PurchaseRow[];
  rcm: RcmCategory[];
  dto: Record<MonthKey, Record<DtoGroup, TaxIn>>;
  dti: Record<MonthKey, Record<DtiGroup, TaxIn>>;
  audited: number | null;
  questions: Question[];
  /** Ledgers whose entries stand behind a figure: their entries are kept when the rest is deleted. */
  ledgers: string[];
  facts: { income: number; entries: number; undecided: number; settled: number };
}

const zero = (): Heads => ({ i: 0, c: 0, s: 0, x: 0 });
const sumT = (t: Heads) => t.i + t.c + t.s;
const any = (t: Heads) => (['i', 'c', 's', 'x'] as const).some((h) => Math.abs(t[h]) >= 0.005);
const plus = (a: Heads, b: Heads, by = 1) => { for (const h of ['i', 'c', 's', 'x'] as const) a[h] = a[h] + by * b[h]; };
const neg = (t: Heads): Heads => ({ i: -t.i, c: -t.c, s: -t.s, x: -t.x });
/** State tax equal to Central is left to mirror it, as everywhere in the working. */
const taxIn = (t: Heads): TaxIn => ({ i: r2(t.i), c: r2(t.c), s: Math.abs(t.s - t.c) < 0.005 ? null : r2(t.s), x: r2(t.x) });
export const draftMonth = (iso: string): MonthKey => FY_MONTHS[(Number(iso.slice(5, 7)) + 8) % 12];
/** The same row on every run, so a second run finds what the first wrote. */
export function rowId(key: string): string {
  let a = 0x811c9dc5; let b = 0x1000193;
  for (let i = 0; i < key.length; i++) { a = Math.imul(a ^ key.charCodeAt(i), 16777619) >>> 0; b = (Math.imul(b, 31) + key.charCodeAt(i)) >>> 0; }
  return `tally-${a.toString(36)}${b.toString(36)}`;
}
export const isDraftId = (id: string): boolean => id.startsWith('tally-');

const NATURE_OPTIONS: Array<{ v: NonTaxNature; label: string }> = [
  { v: 'export_wo', label: 'Export without tax (5A)' }, { v: 'sez_wo', label: 'SEZ without tax (5B)' }, { v: 'rcm_outward', label: 'Recipient pays on reverse charge (5C)' },
  { v: 'ecom_95', label: 'E-commerce operator pays (5C1)' }, { v: 'exempt', label: 'Exempted (5D)' }, { v: 'nil', label: 'Nil rated (5E)' },
  { v: 'non_gst', label: 'Non-GST / no supply (5F)' }, { v: 'not_in_gstr9', label: 'Not reportable in GSTR-9' },
];
const HEAD_OPTIONS: Array<{ v: ExpenseHead; label: string }> = [
  { v: 'purchases', label: 'Purchases' }, { v: 'freight', label: 'Freight / carriage' }, { v: 'power_fuel', label: 'Power and fuel' }, { v: 'imported_goods', label: 'Imported goods' },
  { v: 'rent_insurance', label: 'Rent and insurance' }, { v: 'goods_lost', label: 'Goods lost or gifted' }, { v: 'royalty', label: 'Royalty' }, { v: 'employees_cost', label: 'Employees’ cost' },
  { v: 'conveyance', label: 'Conveyance' }, { v: 'bank_charges', label: 'Bank charges' }, { v: 'entertainment', label: 'Entertainment' }, { v: 'stationery', label: 'Stationery' },
  { v: 'repair_maintenance', label: 'Repair and maintenance' }, { v: 'other_misc', label: 'Other miscellaneous' }, { v: 'other2', label: 'Any other expense' },
];
const RATE_OPTIONS = [5, 12, 18, 28, 40].map((r) => ({ v: String(r), label: `${r}%` }));
export const AUDITED_KEY = (fy: string) => `audited|${fy}`;

interface Group { amount: number; n: number; examples: Example[] }
class Groups {
  private m = new Map<string, Group>();
  add(key: string, amount: number, v: Voucher) {
    const g = this.m.get(key) ?? { amount: 0, n: 0, examples: [] };
    g.amount += amount; g.n += 1;
    if (g.examples.length < 5) g.examples.push({ d: v.d, t: v.t, n: v.n, p: v.p, x: v.x.slice(0, 300), a: r2(amount) });
    this.m.set(key, g);
  }
  get = (k: string) => this.m.get(k);
  rows = () => [...this.m].sort((a, b) => Math.abs(b[1].amount) - Math.abs(a[1].amount));
}

const PENAL = /interest|late ?fee|penalt/i;

export function buildDraft(fy: string, ledgers: BooksLedger[], vouchers: Iterable<Voucher>, answers: Answers): Draft {
  const kinds = new Map<string, LedgerKind>(ledgers.map((l) => [l.name, ledgerKind(l)]));
  const gstinOf = new Map(ledgers.filter((l) => l.gstin).map((l) => [l.name, l.gstin!]));
  const kind = (l: string): LedgerKind => kinds.get(l) ?? { k: 'unknown' };
  const dto = Object.fromEntries(FY_MONTHS.map((m) => [m, { sales: zero(), creditNote: zero() }])) as Record<MonthKey, Record<DtoGroup, Heads>>;
  const dti = Object.fromEntries(FY_MONTHS.map((m) => [m, Object.fromEntries(DTI_GROUPS.map((g) => [g, zero()]))])) as Record<MonthKey, Record<DtiGroup, Heads>>;
  const sales = new Map<string, Share & { cat: OutwardCategory; st: SupplyType }>();
  const buys = new Map<string, Share & { section: PurchaseRow['section']; st: SupplyType }>();
  const rcm = new Map<string, { name: string; rate: number; st: SupplyType; table: RcmItcTable; months: Map<MonthKey, Heads & { t: number }> }>();
  const split = new Groups(); const orphan = new Groups(); const sold = new Groups(); const noRate = new Groups(); const strange = new Groups();
  /** Expense of a ledger with no tax at all in the entry, by month, for reverse charge. */
  const untaxed = new Map<string, { months: Map<MonthKey, number>; hint: { name: string; rate: number } } & { g: Groups }>();
  const taxedOf = new Map<string, number>();
  const rcmKinds = new Set<string>();
  const used = new Set<string>();
  let entries = 0; let settled = 0; let undecided = 0;

  interface Taxed { v: Voucher; m: MonthKey; out: boolean; base: Map<string, number>; tax: Heads; named: Map<number, number> }
  const taxed: Taxed[] = [];

  for (const v of vouchers) {
    entries++;
    const m = draftMonth(v.d);
    const base = new Map<string, number>();
    const tax = zero(); const susp = zero(); const rcmPay = zero();
    const named = new Map<number, number>();
    const rcmNamed = new Set<number>();
    const sides = new Set<string>();
    let others = 0; let electronic = false; let gst = false; let taxLedger = ''; let susp180 = false; let income = 0; let asset = false;
    for (const [name, a] of v.e) {
      const k = kind(name);
      if (k.k === 'income' || k.k === 'expense') {
        base.set(name, (base.get(name) ?? 0) + a);
        if (k.k === 'income') income += Math.abs(a); else { income -= Math.abs(a); if (k.section === 'capital_goods') asset = true; }
      } else if (k.k === 'tax') {
        used.add(name);
        gst = true;
        if (k.rcm) { if (k.side !== 'in') { rcmPay[k.head] -= a; if (k.rate) rcmNamed.add(k.rate); } }
        else if (k.suspense) { susp[k.head] += a; susp180 = susp180 || k.suspense === '180'; }
        else {
          tax[k.head] += a;
          sides.add(k.side ?? '?');
          taxLedger = taxLedger || name;
          if (k.rate && k.head !== 'x') named.set(k.rate, (named.get(k.rate) ?? 0) + a);
        }
      } else if (k.k === 'gst') { gst = true; electronic = true; }
      else if (k.k === 'other') others++;
      else if (k.k === 'unknown' && a) { others++; strange.add(name, a, v); }
    }

    if (!gst) {
      // No GST in the entry: an expense reverse charge may fall on.
      for (const [name, a] of base) {
        const k = kind(name);
        if (k.k !== 'expense' || k.section === 'capital_goods' || v.b === 'Payroll') continue;
        const hint = rcmHint(name) ?? rcmHint(v.x);
        if (!hint) continue;
        const u = untaxed.get(name) ?? { months: new Map(), hint, g: new Groups() };
        u.months.set(m, (u.months.get(m) ?? 0) + a);
        u.g.add(name, a, v);
        untaxed.set(name, u);
      }
      continue;
    }

    // Reverse charge booked: the payable credited. The credit side of the same entry is its ITC, outside Duties & Taxes input.
    const rcmT = sumT(rcmPay);
    if (rcmT > 0.005 || rcmPay.x > 0.005) {
      for (const h of ['i', 'c', 's', 'x'] as const) if (tax[h] > 0) tax[h] = Math.max(0, r2(tax[h] - Math.max(0, rcmPay[h])));
      const exp = [...base].filter(([n]) => kind(n).k === 'expense');
      const value = exp.reduce((a, [, b]) => a + b, 0);
      const hint = rcmHint(v.x) ?? (exp.length ? rcmHint(exp[0][0]) : null);
      const name = exp.length ? exp.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0][0] : hint?.name ?? 'RCM, expense not named in Tally';
      const said = rateInName(v.x);
      const proven = rateOf(value, rcmT) ?? (rcmNamed.size === 1 ? [...rcmNamed][0] : null) ?? (said && [5, 12, 18, 28, 40].includes(said) ? said : null);
      const rate = proven ?? (Number(answers[`rcm_rate|${name}`]) || null);
      if (hint) rcmKinds.add(hint.name);
      if (!proven) noRate.add(name, rcmT, v);
      if (rate) {
        const st: SupplyType = rcmPay.i > sumT(rcmPay) / 2 ? 'inter' : 'intra';
        const imported = st === 'inter' && /import|foreign|overseas/i.test(`${name} ${v.x}`);
        const table: RcmItcTable = imported ? '6F' : (v.pg || gstinOf.get(v.p)) ? '6D' : '6C';
        const key = `${name}|${rate}|${st}|${table}`;
        const c = rcm.get(key) ?? { name, rate, st, table, months: new Map() };
        const cell = c.months.get(m) ?? { ...zero(), t: 0 };
        plus(cell, rcmPay);
        cell.t += rateOf(value, rcmT) === rate ? value : (rcmT * 100) / rate;
        c.months.set(m, cell);
        rcm.set(key, c);
      }
      if (!any(tax)) continue;
    } else if (any(rcmPay)) { settled++; if (!any(tax) && !any(susp)) continue; }

    // ITC moved to or from a suspense ledger; booked there straight from the bill it is both a purchase and a reversal.
    if (any(susp)) {
      const direct = base.size > 0 && !any(tax);
      const put = sumT(susp) + susp.x > 0;
      plus(dti[m][put ? (susp180 ? 'suspRev180' : 'suspRev') : susp180 ? 'suspReclaim180' : 'suspReclaim'], susp, put ? 1 : -1);
      if (!direct) { plus(tax, susp); if (!any(tax)) continue; }
      else { plus(tax, susp); sides.add('in'); }
    }
    if (!any(tax)) { settled++; continue; }

    for (const [n] of [...base]) if (kind(n).k === 'round') base.delete(n);
    const bill = ['Sales', 'Credit Note', 'Purchase', 'Debit Note'].includes(v.b);
    const penal = base.size > 0 && !bill && [...base.keys()].every((n) => PENAL.test(n)) && rateOf([...base.values()].reduce((a, b) => a + b, 0), sumT(tax)) === null;
    if (!base.size || penal) {
      // Tax with no sale or purchase beside it: a payment or set-off, unless a party is on the other side or ITC itself was paid (customs).
      const paidItc = v.b === 'Payment' && sides.size === 1 && sides.has('in') && sumT(tax) > 0;
      if (penal || electronic || v.b === 'Contra' || (!others && !paidItc) || (v.b === 'Payment' && !paidItc)) { settled++; continue; }
      const key = v.e.filter(([n]) => kind(n).k === 'other' || kind(n).k === 'unknown').sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0]?.[0] ?? `${taxLedger}, by ${v.t}`;
      orphan.add(key, sumT(tax) + tax.x, v);
      const a = answers[`orphan|${key}`];
      if (a === 'in') plus(dti[m][sumT(tax) >= 0 ? 'purchase' : 'debitNote'], sumT(tax) >= 0 ? tax : neg(tax));
      else if (a === 'out') plus(dto[m][sumT(tax) <= 0 ? 'sales' : 'creditNote'], sumT(tax) <= 0 ? neg(tax) : tax);
      else if (!a) undecided++;
      continue;
    }
    const one = sides.size === 1 ? [...sides][0] : '?';
    const out = v.b === 'Sales' || v.b === 'Credit Note' ? true : v.b === 'Purchase' || v.b === 'Debit Note' ? false : one === 'out' ? true : one === 'in' ? false : income > 0 || (asset && sumT(tax) < 0);
    const t = out ? neg(tax) : tax;
    const sgn = out ? -1 : 1;
    const back = sumT(t) + t.x < 0;
    if (out) plus(dto[m][back ? 'creditNote' : 'sales'], t, back ? -1 : 1); else plus(dti[m][back ? 'debitNote' : 'purchase'], t, back ? -1 : 1);
    if (out && asset && income <= 0) { sold.add([...base.keys()][0], sumT(t), v); continue; }
    taxed.push({ v, m, out, base: new Map([...base].map(([n, a]) => [n, sgn * a])), tax: t, named: new Map([...named].map(([r, a]) => [r, sgn * a])) });
  }

  // What each ledger's rate is, from the entries that leave no doubt.
  const seen = new Map<string, Map<number, number>>();
  for (const x of taxed) {
    const B = [...x.base.values()].reduce((a, b) => a + b, 0);
    const r = rateOf(B, sumT(x.tax));
    if (r !== null && x.base.size === 1) { const [n] = [...x.base.keys()]; const m = seen.get(n) ?? new Map(); m.set(r, (m.get(r) ?? 0) + Math.abs(B)); seen.set(n, m); }
  }
  const known = new Map<string, number>();
  for (const [n, m] of seen) { const all = [...m.values()].reduce((a, b) => a + b, 0); const top = [...m].sort((a, b) => b[1] - a[1])[0]; if (top[1] >= all * 0.98) known.set(n, top[0]); }
  for (const [n, k] of kinds) if (!known.has(n) && (k.k === 'income' || k.k === 'expense')) { const r = rateInName(n); if (r) known.set(n, r); }

  for (const x of taxed) {
    const shares = splitEntry(x.base, x.tax, x.named, known);
    if (!shares) { undecided++; split.add(`${x.out ? 'Sales' : 'Purchases'}: ${[...x.base.keys()].slice(0, 4).join(', ')}`, sumT(x.tax), x.v); continue; }
    const st: SupplyType = Math.abs(x.tax.i) > Math.abs(x.tax.c + x.tax.s) ? 'inter' : 'intra';
    for (const s of shares) {
      used.add(s.ledger);
      if (s.rate === 0 && !any(s)) continue; // untaxed part: stays in the ledger's untaxed balance
      // Income beside ITC (a supplier's discount): a debit-plus value there is the income with its sign turned.
      taxedOf.set(s.ledger, (taxedOf.get(s.ledger) ?? 0) + (x.out ? 1 : -1) * s.base);
      const back = s.base < 0 ? '-' : '+';
      const rate = s.rate ?? 'mixed';
      if (x.out) {
        const gstin = x.v.pg || gstinOf.get(x.v.p);
        const text = `${s.ledger} ${x.v.t}`;
        const cat: OutwardCategory = /\bsez\b/i.test(text) ? 'sez_wp' : st === 'inter' && !gstin && /export/i.test(`${text} ${x.v.x}`) ? 'exp_wp' : gstin ? 'b2b' : 'b2c';
        const key = `A|${s.ledger}|${rate}|${st}|${cat}|${back}`;
        const row = sales.get(key) ?? { ...zero(), ledger: s.ledger, base: 0, rate: s.rate, cat, st };
        row.base += s.base; plus(row, s); sales.set(key, row);
      } else {
        const k = kind(s.ledger);
        const section = k.k === 'expense' ? k.section : 'expense';
        const key = `P|${s.ledger}|${rate}|${st}|${back}`;
        const row = buys.get(key) ?? { ...zero(), ledger: s.ledger, base: 0, rate: s.rate, section, st };
        row.base += s.base; plus(row, s); buys.set(key, row);
      }
    }
  }

  const questions: Question[] = [];
  const ask = (q: Omit<Question, 'answer' | 'examples' | 'amount'> & { amount: number; examples?: Example[] }) =>
    questions.push({ ...q, amount: r2(q.amount), examples: q.examples ?? [], answer: q.options.length || q.kind === 'audited' ? answers[q.key] ?? null : null });

  // Income: taxed by entry above, the rest by its nature.
  const move = (l: BooksLedger) => l.debits.reduce((a, b) => a + b, 0) - l.credits.reduce((a, b) => a + b, 0);
  const partB: NonTaxRow[] = [];
  let income = 0;
  for (const l of ledgers) {
    const k = kind(l.name);
    const path = l.path.map((p) => p.toLowerCase());
    if (k.k !== 'income' && !(k.k === 'round' && path.some((p) => /income|sales/.test(p)))) continue;
    const total = -move(l);
    income += total;
    const rest = r2(total - (taxedOf.get(l.name) ?? 0));
    if (Math.abs(rest) < 1) continue;
    used.add(l.name);
    const key = `nature|${l.name}`;
    const nature = k.k === 'round' ? 'not_in_gstr9' : (answers[key] as NonTaxNature | undefined);
    if (k.k !== 'round') {
      const some = taxedOf.has(l.name);
      ask({ key, kind: 'nature', ledger: l.name, title: l.name, step: 'sales', amount: rest, hint: natureHint(l.name), options: NATURE_OPTIONS,
        why: some ? 'Part of this ledger bears no GST in Tally. What is that part?' : 'No GST is booked on this income. What is it?' });
    }
    if (nature && NATURE_OPTIONS.some((o) => o.v === nature)) partB.push({ id: rowId(`B|${l.name}`), ledger: l.name, nature, amount: rest });
  }

  const head = (ledger: string, section: PurchaseRow['section']): ExpenseHead | null => (section === 'expense' ? (answers[`head|${ledger}`] as ExpenseHead | undefined) ?? null : null);
  const itcOf = new Map<string, number>();
  const purchases = [...buys].map(([key, b]): PurchaseRow => {
    itcOf.set(b.ledger, (itcOf.get(b.ledger) ?? 0) + sumT(b));
    const t = taxIn(b);
    const row: PurchaseRow = { id: rowId(key), section: b.section, ledger: b.ledger, supplyType: b.st, rate: b.rate, taxable: r2(b.base), igst: t.i, cgst: t.c, sgst: t.s, cess: t.x, head: head(b.ledger, b.section) };
    if (answers[`blocked|${b.ledger}`] === 'blocked') row.use = 't3';
    return row;
  });
  for (const [ledger, itc] of [...itcOf].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))) {
    const k = kind(ledger);
    if (mayBeBlocked(ledger)) {
      ask({ key: `blocked|${ledger}`, kind: 'blocked', ledger, title: ledger, step: 'purchases', amount: itc, hint: null, why: 'ITC is taken on this ledger. Section 17(5) may block it.',
        options: [{ v: 'ok', label: 'Credit is allowed' }, { v: 'blocked', label: 'Blocked u/s 17(5): check its reversal in Table 7E' }] });
    }
    if (k.k === 'expense' && k.section === 'expense') {
      ask({ key: `head|${ledger}`, kind: 'head', ledger, title: ledger, step: 'purchases', amount: itc, hint: headHint(ledger) ?? 'other2', options: HEAD_OPTIONS, why: 'Which expense head of GSTR-9C Table 14 is this?' });
    }
  }

  const rcmRows = [...rcm].map(([key, c]): RcmCategory => ({
    id: rowId(`R|${key}`), name: c.name, rate: c.rate, supplyType: c.st, itcTable: c.table,
    months: Object.fromEntries(FY_MONTHS.map((m) => {
      const x = c.months.get(m);
      if (!x) return [m, { taxable: 0 }];
      const t = taxIn(x);
      return [m, { taxable: r2(x.t), i: t.i, c: t.c, s: t.s, x: t.x }];
    })) as RcmCategory['months'],
  }));
  for (const [name, u] of [...untaxed].sort((a, b) => a[0].localeCompare(b[0]))) {
    const g = u.g.get(name)!;
    if (Math.abs(g.amount) < 1) continue;
    const key = `rcm_due|${name}`;
    ask({ key, kind: 'rcm_due', ledger: name, title: name, step: 'rcm', amount: g.amount, hint: null, examples: g.examples,
      why: `No GST is booked on this expense. ${u.hint.name} often falls under reverse charge.${rcmKinds.has(u.hint.name) ? ' Reverse charge is booked elsewhere for the same kind of expense: check it is not this one.' : ''}`,
      options: [{ v: 'no', label: 'No reverse charge' }, ...[5, 18].flatMap((r) => [{ v: `intra|${r}`, label: `Yes, ${r}% (CGST and SGST)` }, { v: `inter|${r}`, label: `Yes, ${r}% (IGST)` }])] });
    const [st, rate] = (answers[key] ?? '').split('|');
    if ((st === 'intra' || st === 'inter') && Number(rate) > 0) {
      used.add(name);
      rcmRows.push({ id: rowId(`D|${name}`), name, rate: Number(rate), supplyType: st, itcTable: 'none',
        months: Object.fromEntries(FY_MONTHS.map((m) => [m, { taxable: r2(u.months.get(m) ?? 0) }])) as RcmCategory['months'] });
    }
  }
  noRate.rows().forEach(([name, g]) => ask({ key: `rcm_rate|${name}`, kind: 'rcm_rate', ledger: name, title: name, step: 'rcm', amount: g.amount, hint: null, options: RATE_OPTIONS, examples: g.examples, why: 'Reverse charge tax is booked without its value or rate. At what rate?' }));
  orphan.rows().forEach(([name, g]) => ask({ key: `orphan|${name}`, kind: 'orphan', ledger: name, title: name, step: 'duties', amount: g.amount, hint: null, examples: g.examples,
    why: `GST is booked against this account in ${g.n} entr${g.n === 1 ? 'y' : 'ies'} with no sale or purchase beside it.`,
    options: [{ v: 'in', label: 'ITC (such as a bill of entry)' }, { v: 'out', label: 'Output tax' }, { v: 'none', label: 'Payment, refund or set-off: leave out' }] }));
  split.rows().forEach(([name, g]) => ask({ key: `split|${name}`, kind: 'person', ledger: null, title: name, step: name.startsWith('Sales') ? 'sales' : 'purchases', amount: g.amount, hint: null, options: [], examples: g.examples,
    why: `${g.n} entr${g.n === 1 ? 'y has' : 'ies have'} several ledgers and the tax does not show which bore what. The tax is in Duties & Taxes; enter the ledgers by hand.` }));
  sold.rows().forEach(([name, g]) => ask({ key: `sold|${name}`, kind: 'person', ledger: name, title: `Sold: ${name}`, step: 'sales', amount: g.amount, hint: null, options: [], examples: g.examples, why: 'A capital good was sold with GST. Enter it on Sales › Capital goods sold, which works section 18(6).' }));
  strange.rows().filter(([, g]) => Math.abs(g.amount) >= 1).slice(0, 10).forEach(([name, g]) => ask({ key: `strange|${name}`, kind: 'person', ledger: name, title: name, step: 'portal', amount: g.amount, hint: null, options: [], examples: g.examples,
    why: 'This ledger is in a group of its own, outside Tally’s standard groups, so it is not read as income or expense. Put its group right in Tally and read again, or enter it by hand.' }));
  const late = reclaimedOver(dti);
  if (late > 1) ask({ key: 'lastyear', kind: 'person', ledger: null, title: 'ITC reclaimed that was not reversed this year', step: 'duties', amount: late, hint: null, options: [], why: 'More ITC came back from the suspense ledgers than went in this year, so some is last year’s. Enter that part as Last year effect on Duties & Taxes › Input.' });

  const key = AUDITED_KEY(fy);
  const typed = answers[key] !== undefined && answers[key] !== '' && Number.isFinite(Number(answers[key])) ? Number(answers[key]) : null;
  questions.unshift({ key, kind: 'audited', ledger: null, title: 'Total income as per the audit report', step: 'sales', amount: r2(income), hint: null, options: [], answer: typed === null ? null : String(typed), examples: [],
    why: 'The Tally total is shown beside it. Type the figure of the audited accounts, not Tally’s.' });

  const partA = [...sales].map(([k, s]): SalesRow => { const t = taxIn(s); return { id: rowId(k), ledger: s.ledger, category: s.cat, supplyType: s.st, rate: s.rate, taxable: r2(s.base), igst: t.i, cgst: t.c, sgst: t.s, cess: t.x }; });
  const byName = (a: { ledger: string }, b: { ledger: string }) => a.ledger.localeCompare(b.ledger);
  const monthly = <G extends string>(src: Record<MonthKey, Record<G, Heads>>) =>
    Object.fromEntries(FY_MONTHS.map((m) => [m, Object.fromEntries(Object.entries<Heads>(src[m]).map(([g, t]) => [g, taxIn(t)]))])) as Record<MonthKey, Record<G, TaxIn>>;
  return {
    partA: partA.sort(byName), partB: partB.sort(byName), purchases: purchases.sort(byName), rcm: rcmRows, dto: monthly(dto), dti: monthly(dti), audited: typed, questions,
    ledgers: [...used].sort(), facts: { income: r2(income), entries, undecided, settled },
  };
}

/** ITC reclaimed from suspense beyond what this year put there. */
function reclaimedOver(dti: Record<MonthKey, Record<DtiGroup, Heads>>): number {
  const all = zero();
  for (const m of FY_MONTHS) { plus(all, dti[m].suspReclaim); plus(all, dti[m].suspReclaim180); plus(all, dti[m].suspRev, -1); plus(all, dti[m].suspRev180, -1); }
  return r2(sumT(all));
}
export const openQuestions = (d: Draft): Question[] => d.questions.filter((q) => q.kind !== 'person' && q.answer === null);
