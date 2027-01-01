// The ITC table drawn for the case in hand (Kunal, 30 Dec 2026; docs/GSTR9_9C_WORKINGS.md §51).
//
// The app makes the case: every row with its amount, the evidence it holds, and each remark. The GST Assistant
// (itcCaseApi.ts) decides what this client's table shows besides the rows that must be there, writes the logic of each
// row and says of each remark whether it is correct or what to correct (§57: nobody is asked for proof). It never gives
// a figure, cites only the law listed in _shared/itcLaw.ts, and cannot be softer than the checks made here (`floor`).
// Without it the same table stands with the logic written here. Nothing here changes a figure or a reason. A remark to
// be corrected is replaced, or kept with a reason, before Mark prepared (itcRemarkAnswers.ts).

import { lastYearWords } from './lastYearItc';
import { digestOf, lawById, type LawRef } from './itcLaw';
import { hasDisposition, partDiffs, splitWords, BVP_LABEL, dispositionOf, isItcLine, itcAbove, itcSideOf } from './bvpRule';
import type { DiffLine, Workings } from './engine';
import { leadsFor, type LeadDoc } from './itcLeads';
import { hasBlanks } from './remarkBlanks';
import { itcPlain, list, type ItcPlainKey } from './itcPlain';
import { saysWhy } from './itcStop';
import type { SetOff } from './payables';
import { parseGstr3bSummary } from './portalParser';
import { tallyLine } from './remarkTally';
import { FY_MONTHS, type AnnualReturnDocs, type MonthKey, type RemarkAnswer, type Tax, type ValTax } from './types';

const HEADS = ['i', 'c', 's', 'x'] as const;
const r2 = (n: number) => Math.round(n * 100) / 100 || 0;
const map = (f: (h: (typeof HEADS)[number]) => number): Tax => ({ i: r2(f('i')), c: r2(f('c')), s: r2(f('s')), x: r2(f('x')) });
const holds = (t: Tax) => HEADS.some((h) => Math.abs(t[h]) > 0.004);
const add = (a: Tax, b: Tax) => map((h) => a[h] + b[h]);
const nil = (): Tax => ({ i: 0, c: 0, s: 0, x: 0 });
const abs = (t: Tax) => map((h) => Math.abs(t[h]));
/** Every head `need` holds is held by `have`. */
const covers = (have: Tax, need: Tax, tol: number) => HEADS.every((h) => need[h] - have[h] <= tol);

/** Correct, or to be corrected. "Needs proof" is gone (Kunal, 30 Dec 2026): the effect and the remark must be right, nothing is attached. */
export type Verdict = 'allowed' | 'not_allowed';
export const VERDICT_LABEL: Record<Verdict, string> = { allowed: 'Correct', not_allowed: 'To be corrected' };
/** The rules of the verdicts, in the fingerprint: an answer given under earlier ones is asked again. */
const CASE_RULES = 2;

export interface CaseRow {
  id: string;
  /** main = the table itself; the others are blocks shown whole or not at all. */
  block: CaseBlockId;
  section: 'figures' | 'difference' | 'outcome' | 'detail';
  label: string;
  value: Tax;
  kind?: 'total' | 'sub';
  /** The logic as the app says it, shown until the assistant writes this client's. */
  logic: string;
  law: string[];
  where?: string;
}
export type CaseBlockId = 'main' | 'table7' | 'months' | 'payables';
export interface CaseBlock { id: Exclude<CaseBlockId, 'main'>; title: string }
export interface CaseFact { id: string; text: string }
export interface CaseRemark {
  id: string;
  /** The line it is written on. */
  label: string;
  text: string;
  /** The reason picked, with its amounts. */
  reason: string;
  diff: Tax;
  /** Which way the difference runs, in words: the sign of `diff` is not the same on every line. */
  side: string;
  /** What else held here carries the same amount (itcLeads.ts): where to look, never a proof. */
  leads: string[];
  /** What the app's own checks find wrong, and what to correct; null = nothing, left to the assistant. */
  floor: { verdict: 'not_allowed'; why: string; fix: string; law: string[] } | null;
}
export interface ItcCase {
  financialYear: string;
  rows: CaseRow[];
  blocks: CaseBlock[];
  facts: CaseFact[];
  remarks: CaseRemark[];
  /** The next year's GSTR-3Bs still to be pulled to check Table 12 or 13: a pointer, never against a remark; null when none is needed. */
  toPull: string | null;
  /** Nothing differs and nothing is written: no table needs drawing by the assistant. */
  quiet: boolean;
  digest: string;
}

/** Optional columns the assistant may add; the tax heads, the logic and the law are always there. */
export const CASE_COLUMNS = ['total', 'where'] as const;
export type CaseColumn = (typeof CASE_COLUMNS)[number];

/** The assistant's answer, as gst-assistant validated it (diffTable.ts). */
export interface ItcCaseAnswer {
  summary: string;
  blocks: string[];
  columns: string[];
  /** The order of the rows under "What happens to the difference". */
  order: string[];
  rows: Array<{ id: string; logic: string; law: string[] }>;
  remarks: Array<{ id: string; verdict: Verdict; why: string; need: string; ready: string; law: string[] }>;
}

/** A next-FY GSTR-3B as pulled from the portal: the only place a Table 12 or 13 claim shows. */
export interface Next3b { period: string; filed: boolean; filedDate: string | null; claimed: Tax; reversed: Tax }

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const periodName = (p: string): string => `${MONTH_NAMES[Number(p.slice(0, 2)) - 1] ?? p} ${p.slice(3)}`;
/** The periods of the next FY whose GSTR-3B may carry this FY's ITC: April to October. */
export const nextFyItcPeriods = (fy: string): string[] => {
  const y = Number(fy.slice(0, 4)) + 1;
  return [4, 5, 6, 7, 8, 9, 10].map((m) => `${String(m).padStart(2, '0')}/${y}`);
};

export function next3bFrom(rows: Array<{ period: string; status: string | null; filedDate: string | null; summary: unknown }>): Next3b[] {
  return rows.flatMap((r) => {
    const s = r.summary as Record<string, unknown> | null;
    if (!s || typeof s !== 'object' || !('itc_elg' in s || 'data' in s)) return [];
    const m = parseGstr3bSummary(s, r.period);
    return [{
      period: r.period, filed: !!r.filedDate || /^filed/i.test(r.status ?? ''), filedDate: r.filedDate,
      claimed: m.itc4aTotal, reversed: add(m.itc4b1, m.itc4b2),
    }];
  }).sort((a, b) => a.period.localeCompare(b.period));
}

/** Next-FY months a remark names ("June 2026", "May-26", "05/2026"). */
export function monthsNamed(text: string, fy: string): string[] {
  const y = Number(fy.slice(0, 4)) + 1;
  return nextFyItcPeriods(fy).filter((p) => {
    const m = Number(p.slice(0, 2));
    const name = MONTH_NAMES[m - 1];
    return new RegExp(`\\b(?:${name}|${name.slice(0, 3)}${m === 9 ? '|Sept' : ''})\\b[\\s.,'’-]*(?:of\\s+)?(?:${y}|${String(y).slice(2)})\\b`, 'i').test(text)
      || new RegExp(`\\b0?${m}\\s*[/.-]\\s*(?:${y}|${String(y).slice(2)})\\b`).test(text);
  });
}

const ROW: Record<ItcPlainKey, { logic: string; law: string[]; where?: string }> = {
  bookLedger: { logic: 'All ITC entered in the books for the year.', law: ['s16_2'], where: 'Duties & Taxes' },
  carpet: { logic: 'ITC on flats that carry no ITC is reversed on carpet area, so it is taken off the books before comparing.', law: ['s17_2', 'r42_re'], where: 'Table 7C / 7D' },
  r42Books: { logic: 'ITC on exempt sales reversed in GSTR-9 Table 7. The books still hold it, the return does not.', law: ['r42'], where: 'Table 7C / 7D' },
  buBooks: { logic: 'This year\'s ITC reversed when the BU was received. The books still hold it, the return does not.', law: ['r42_re'], where: 'Table 7C' },
  buEarlier: { logic: 'Earlier years\' ITC reversed on BU sits in 4A as a minus. It is not this year\'s ITC, so it is put back before comparing.', law: ['g9_6a1'], where: 'Table 6A1' },
  prevBooks: { logic: 'Belongs to last year, so it is kept out of this year\'s comparison.', law: ['g9_6a1'], where: 'Table 6A1' },
  cgBooks: { logic: 'Reversal on capital goods sold that the ITC ledger does not carry.', law: [], where: 'Table 7H' },
  books: { logic: 'The ITC this year\'s bills support. This is what the return should have claimed.', law: ['s16_2', 'r36_4'] },
  g3b: { logic: 'Total of Table 4A of the year\'s GSTR-3Bs, as filed.', law: ['r36_4'], where: 'Table 6A' },
  lastYear: { logic: 'Last year\'s ITC taken in this year\'s GSTR-3Bs. A minus is last year\'s excess ITC given back in them. It is shown apart and is not this year\'s claim.', law: ['s16_4', 'g9_6a1'], where: 'Table 6A1' },
  reversed: { logic: 'ITC given back in the year or not allowed, so it is not part of the final claim.', law: ['s17_5', 'r42'], where: 'Table 7I' },
  otherItc: { logic: 'Small other lines of Table 6, such as rounding.', law: [], where: 'Table 6' },
  claimed: { logic: 'What the return finally claims for this year.', law: ['s16_2'], where: 'Table 7J' },
  more: { logic: 'The return claimed ITC that the books do not support. It must be reversed or paid back.', law: ['s16_2', 's50_3'] },
  less: { logic: 'ITC in the books that the return did not claim. It is claimed next year in time, or it lapses.', law: ['s16_4'] },
  next: { logic: 'Allowed only if a GSTR-3B from April to October of the next year, filed by 30 November, claimed it.', law: ['s16_4', 'g9_12_13'], where: 'Table 13' },
  lapsed: { logic: 'The time limit has passed or the client gives it up. No tax is due on it.', law: ['s16_4'] },
  reversedNext: { logic: 'Accepted only if the next year\'s GSTR-3B reversed it in Table 4(B).', law: ['g9_12_13', 's50_3'], where: 'Table 12' },
  drc03: { logic: 'Excess ITC not reversed in a GSTR-3B is paid by DRC-03. It is not shown in GSTR-9. Interest runs only on ITC actually used.', law: ['r142_2', 's50_3', 'r88B', 'g9_noitc'], where: 'Payables' },
  open: { logic: 'No reason that stands is given yet, so the return is not ready.', law: [] },
  rounding: { logic: 'Paise and rupee rounding between the books and the GSTR-3Bs.', law: [] },
};

const T7_ROWS: Array<[keyof Workings['g9']['t7'], string, string[]]> = [
  ['A', '7A Rule 37: supplier not paid in 180 days', ['r37']], ['A1', '7A1 Rule 37A: supplier did not file GSTR-3B', ['r37A']],
  ['A2', '7A2 Rule 38', []], ['B', '7B Rule 39', []], ['C', '7C Rule 42: inputs in common use', ['r42']], ['D', '7D Rule 43: capital goods in common use', ['r43']],
  ['E', '7E Section 17(5): blocked credit', ['s17_5']], ['F', '7F TRAN-1', []], ['G', '7G TRAN-2', []],
];
const MONTH_LABEL: Record<MonthKey, string> = Object.fromEntries(FY_MONTHS.map((m, k) => [m, MONTH_NAMES[(k + 3) % 12]])) as Record<MonthKey, string>;

/** Words that say last year's ITC was taken again, not claimed late. */
const TAKEN_AGAIN = /\bre-?\s?(?:claim|avail|tak)|taken again|claimed again|180 days|rule 37|paid late|supplier (?:was )?paid|earlier reversed|reversed earlier/i;

/** The lines whose remarks the ITC table judges. */
const ITC_LINE = /^(itc\.|dti\.|purchases\.dt$)/;

/** "The GSTR-3B claims IGST 750.50 less than the books." Empty on a line that does not set the return against the books. */
export function sideWords(key: string, diff: Pick<Tax, 'i' | 'c' | 's' | 'x'>): string {
  if (!isItcLine(key)) return '';
  const part = (side: 1 | -1) => map((h) => (Math.abs(diff[h]) > 1 && itcAbove(key, diff[h]) === side ? Math.abs(diff[h]) : 0));
  const says = ([[1, 'more'], [-1, 'less']] as const).filter(([s]) => holds(part(s))).map(([s, w]) => `The GSTR-3B claims ${list(part(s))} ${w} than the books.`);
  if (HEADS.some((h) => Math.abs(diff[h]) > 0.004 && Math.abs(diff[h]) <= 1)) says.push('A head within ₹1 is rounding.');
  return says.join(' ');
}

export function buildItcCase(input: {
  docs: AnnualReturnDocs; workings: Workings; setOffs: SetOff[]; next3b: Next3b[]; financialYear: string;
  /** The bills a difference may come from (itcLeadsLoad.ts). */
  leadDocs?: LeadDoc[];
}): ItcCase {
  const { docs, workings: w, next3b, financialYear: fy } = input;
  // GSTR-3B less books of every month: the ITC lines carry it with either sign.
  const gapOf = (key: string, diff: Pick<Tax, 'i' | 'c' | 's' | 'x'>): Tax => map((h) => Math.abs(diff[h]) * itcAbove(key, diff[h]));
  const monthGaps = w.diffs.filter((d) => /^dti\.(?!year)/.test(d.key)).map((d) => ({ month: d.key.slice(4) as MonthKey, gap: gapOf(d.key, d.diff) }));
  const leadsOf = (key: string, diff: Pick<Tax, 'i' | 'c' | 's' | 'x'>): string[] => (isItcLine(key)
    ? leadsFor({ month: /^dti\.(?!year)/.test(key) ? key.slice(4) as MonthKey : null, gap: gapOf(key, diff) }, monthGaps, input.leadDocs ?? [], docs.portal.months, fy) : []);
  const tol = w.tolerance + 1e-9;
  const p = itcPlain(w);
  const rows: CaseRow[] = [];
  const push = (section: CaseRow['section']) => (r: { key: ItcPlainKey; label: string; value: Tax; kind?: 'total' | 'sub' }) =>
    rows.push({ id: r.key, block: 'main', section, label: r.label, value: map((h) => r.value[h]), ...(r.kind ? { kind: r.kind } : {}), ...ROW[r.key] });
  p.figures.forEach(push('figures'));
  p.difference.forEach(push('difference'));
  p.outcome.forEach(push('outcome'));

  const blocks: CaseBlock[] = [];
  const block = (id: CaseBlock['id'], title: string, list: Array<Omit<CaseRow, 'block' | 'section'>>) => {
    if (!list.length) return;
    blocks.push({ id, title });
    list.forEach((r) => rows.push({ ...r, block: id, section: 'detail' }));
  };
  if (holds(w.g9.t7I)) {
    const named = T7_ROWS.filter(([k]) => holds(w.g9.t7[k])).map(([k, label, law]) => ({ id: `t7.${k}`, label, value: map((h) => w.g9.t7[k][h]), logic: 'Reversed or not allowed, as Table 7 of GSTR-9 shows it.', law, where: `Table 7${k}` }));
    const other = w.g9.t7H.filter((r) => holds(r.tax)).map((r, i) => ({ id: `t7.H${i + 1}`, label: `7H ${r.description || 'Other reversal'}`.slice(0, 120), value: map((h) => r.tax[h]), logic: 'Another reversal of the year, as Table 7H shows it.', law: [] as string[], where: 'Table 7H' }));
    const all = [...named, ...other];
    // Shown only when it adds up to 7I; a rest would be a row of its own.
    const rest = map((h) => w.g9.t7I[h] - all.reduce((a, r) => a + r.value[h], 0));
    if (holds(rest)) all.push({ id: 't7.rest', label: 'Other reversals', value: rest, logic: 'The rest of Table 7.', law: [], where: 'Table 7' });
    block('table7', 'Which ITC was reversed', [...all, { id: 't7.I', label: 'ITC reversed in the year', value: map((h) => w.g9.t7I[h]), kind: 'total' as const, logic: 'Total of the rows above.', law: [], where: 'Table 7I' }]);
  }
  {
    // GSTR-3B less books, month by month, where they differ.
    const ms = w.diffs.filter((d) => /^dti\.(?!year)/.test(d.key) && HEADS.some((h) => Math.abs(d.diff[h]) > tol));
    if (ms.length > 1 || (ms.length === 1 && !p.ties)) {
      const list = ms.map((d) => ({ id: `m.${d.key.slice(4)}`, label: MONTH_LABEL[d.key.slice(4) as MonthKey] ?? d.label, value: map((h) => -d.diff[h]), logic: leadsOf(d.key, d.diff)[0]?.slice(0, 300) ?? 'GSTR-3B of the month less the books of the month.', law: [] as string[], where: 'Duties & Taxes' }));
      block('months', 'Months in which the GSTR-3B and the books differ (GSTR-3B less books)', [...list,
        { id: 'm.net', label: 'Net of these months', value: list.reduce((a, r) => add(a, r.value), nil()), kind: 'total' as const, logic: 'Last year\'s ITC is still in these months.', law: [] }]);
    }
  }
  const pay = w.payables.input;
  if (holds(pay.payable) || holds(pay.setOff)) {
    block('payables', 'What the client pays back on ITC', [
      ...pay.components.filter((c) => holds(c.value)).map((c) => ({ id: `p.${c.key}`, label: c.key === 'drc03Bvp' ? 'More to be paid by DRC-03, as the reasons say' : c.label.slice(0, 200), value: map((h) => c.value[h]), logic: /interest/i.test(c.key) ? (c.override ? (c.override.action === 'exclude' ? 'Left out by the firm, with a reason.' : 'Amount typed by the firm, with a reason.') : 'Interest up to the date set on Payables.') : 'Carried to Payables by the working.', law: /interest/i.test(c.key) ? ['s50_3'] : ['r142_2'], where: 'Payables' })),
      { id: 'p.payable', label: 'To be paid', value: map((h) => pay.payable[h]), kind: 'total' as const, logic: 'What is due after the lines above.', law: [], where: 'Payables' },
      { id: 'p.setoff', label: 'Less: paid and recorded on Payables', value: map((h) => pay.setOff[h]), kind: 'sub' as const, logic: 'DRC-03 or GSTR-3B recorded as a set-off.', law: ['r142_2'], where: 'Payables' },
      { id: 'p.balance', label: 'Still to be paid', value: map((h) => pay.balance[h]), kind: 'total' as const, logic: 'Balance not yet covered by a payment.', law: [], where: 'Payables' },
    ]);
  }

  // ---- Evidence the app holds
  const facts: CaseFact[] = [];
  const fact = (id: string, text: string) => facts.push({ id, text });
  const read = FY_MONTHS.filter((m) => !!docs.portal.monthMeta?.[m]?.source).length;
  fact('3b_year', w.ctx.quarterly ? `GSTR-3Bs of the year are quarterly; figures are held for ${read} months.` : `GSTR-3Bs of the year read from the portal: ${read} of 12.`);
  const cutoff = `30 November ${Number(fy.slice(0, 4)) + 1}`;
  fact('cutoff', `The last date to take ITC of FY ${fy} was ${cutoff}, or the filing of the annual return if earlier.`);
  const y0 = Number(fy.slice(0, 4));
  const prevFy = `${y0 - 1}-${String(y0 % 100).padStart(2, '0')}`;
  fact('prev_cutoff', `The last date to take ITC of last year, FY ${prevFy}, was 30 November ${y0}. The GSTR-3Bs of April to October ${y0} are within it; that of November ${y0} and later are not.`);
  const filed = next3b.filter((n) => n.filed);
  const want = nextFyItcPeriods(fy);
  fact('next_3b', filed.length
    ? `GSTR-3Bs of the next year read from the portal, April to October: ${filed.map((n) => `${periodName(n.period)} (ITC taken ${list(n.claimed) || 'nil'}; reversed ${list(n.reversed) || 'nil'})`).join('; ')}. Not read: ${want.filter((x) => !filed.some((n) => n.period === x)).map(periodName).join(', ') || 'none'}.`
    : 'No GSTR-3B of the next year (April to October) has been read from the portal yet. That is not a fault of any remark.');
  const t12 = map((h) => w.g9.t12[h]);
  const t13 = map((h) => w.g9.t13[h]);
  fact('t12', `GSTR-9 Table 12 (reversed next year) holds: ${list(t12) || 'nil'}.`);
  fact('t13', `GSTR-9 Table 13 (claimed next year) holds: ${list(t13) || 'nil'}.`);
  const live = input.setOffs.filter((s) => !s.deletedAt && s.side === 'input');
  const drc = live.filter((s) => s.method === 'drc03');
  const paidDrc = drc.reduce((a, s) => add(a, s.tax), nil());
  fact('drc03', drc.length
    ? `DRC-03 recorded on Payables for ITC: ${drc.map((s) => `${s.reference || 'no ARN'}${s.docDate ? ` dated ${s.docDate}` : ''}: ${list(s.tax) || 'nil'}`).join('; ')}.`
    : 'No DRC-03 is recorded on Payables for ITC.');
  if (holds(w.g9.t6A1Own)) {
    const c13 = map((h) => Number(docs.annexures.a4.c13?.[h] ?? 0));
    fact('6a1', `${lastYearWords(w.g9.t6A1Own)} Last year's filed Table 13 entered in Annexure-4: ${list(c13) || 'not entered'}. Annexure-4 is only for last year's Table 13, never this year's.`);
  }
  if (w.ctx.noItcBuilder) fact('no_itc', 'This builder is on the scheme without ITC: nil ITC is expected.');
  if (w.bu && holds(w.bu.total)) {
    fact('bu', `ITC reversed when building use permission was received: ${w.bu.rows.filter((r) => !r.problem).map((r) => `${list(r.tax)} in the ${MONTH_LABEL[r.row.month!]} GSTR-3B, ${r.row.shownIn === '4B1' ? 'Table 4(B)(1)' : 'netted in Table 4(A)(5)'}`).join('; ')}. Of it, earlier years' ITC ${list(w.bu.earlier) || 'nil'}, which is in no row of GSTR-9 Table 7, and this year's ${list(w.bu.thisYear) || 'nil'}. It is already taken out of the comparison with the books and needs no remark.`);
  }
  if (w.dti.carpetOn) fact('partial', 'This builder takes ITC on part of the project only, and reverses the rest on carpet area.');

  // ---- Every remark on an ITC line, and what the app's own checks say of it
  const remarks: CaseRemark[] = [];
  // A line answered elsewhere has nothing left of its own: its reason is still judged on the whole difference.
  const amountsOf = (d: DiffLine): ValTax => (d.bvp?.residual && holds(d.bvp.residual) ? d.bvp.residual : d.diff);
  w.diffs.filter((d) => ITC_LINE.test(d.key) && !d.informational).forEach((d) => {
    const text = d.justification?.text?.trim() ?? '';
    const month = /^dti\.(?!year)/.test(d.key);
    if (!text && !(d.open && !d.optional)) return;
    // One matter is judged once: a line with nothing left to explain, or answered on another line (the year's line and 7J
    // vs books are the same ITC), keeps its old words but is not asked about.
    if (!d.requiresReason && !d.open) return;
    // A month's "evens out in the year" asks for nothing: the year's line does.
    if (month && !['drc03', 't12', 't13', 'lapsed', 'prev6a1'].some((k) => hasDisposition(d.justification, k as never))) return;
    const disp = dispositionOf(d.justification);
    const residual = amountsOf(d);
    remarks.push({
      id: d.key,
      label: month ? `${d.label} (month)` : d.label,
      text: text.slice(0, 1500),
      reason: splitWords(d.key, d.justification, residual) || (disp ? BVP_LABEL[disp] : 'No reason picked'),
      diff: map((h) => d.diff[h]),
      side: sideWords(d.key, d.diff),
      leads: leadsOf(d.key, residual),
      floor: floorOf(d, text, residual),
    });
  });

  function floorOf(d: DiffLine, text: string, residual: ValTax): CaseRemark['floor'] {
    const wrong = (why: string, fix: string, law: string[] = []) => ({ verdict: 'not_allowed' as const, why, fix, law });
    if (!text && d.key === 'itc.books' && hasBlanks(w.diffs.find((x) => x.key === 'dti.year')?.justification?.text)) {
      return wrong('The remark written on the year’s total (Duties & Taxes, Input) still has a blank in [brackets], so it explains nothing yet.', 'Fill the blank there, or write the remark here.');
    }
    if (!text) return wrong('No reason is given for this difference.', 'Pick the reason and write the remark.');
    if (d.open) return wrong(d.bvp?.problem ?? (d.stale ? 'The difference has changed since this was written.' : 'The working does not accept this reason yet.'), 'Put the reason and its amounts right for the difference as it is now.');
    if (hasBlanks(text)) return wrong('The remark still has a blank in [brackets].', 'Fill the blank, or write the remark without it.');
    // A reason on the wrong side: ITC above the books cannot lapse or wait for next year, ITC below them is not paid back.
    // Parts that no longer add up to the difference say nothing about its side: they were written for another figure.
    const parts = partDiffs(d.justification, residual);
    const fits = HEADS.every((h) => Math.abs(parts.reduce((x, q) => x + q.diff[h], 0) - residual[h]) <= Math.max(1, tol));
    for (const x of fits ? parts : []) {
      const side = x.disposition ? itcSideOf(d.key, x.disposition) : null;
      const h = side ? HEADS.find((k) => Math.abs(x.diff[k]) > Math.max(1, tol) && itcAbove(d.key, x.diff[k]) !== side) : undefined;
      if (h && x.disposition) {
        return side === -1
          ? wrong(`The GSTR-3B claims more ITC than the books here, so "${BVP_LABEL[x.disposition]}" cannot explain it. Excess ITC is reversed or paid back.`, 'Pick reversed next year or DRC-03, whichever was done.', ['s16_4', 's50_3'])
          : wrong(`The GSTR-3B claims less ITC than the books here, so "${BVP_LABEL[x.disposition]}" cannot explain it.`, 'Pick claimed next year or not claimed, whichever is true.', ['s16_4']);
      }
    }
    // Last year's ITC is in time only in a GSTR-3B filed by 30 November: April to October.
    const m = d.key.slice(4) as MonthKey;
    if (/^dti\.(?!year)/.test(d.key) && ['nov', 'dec', 'jan', 'feb', 'mar'].includes(m) && hasDisposition(d.justification, 'prev6a1') && !TAKEN_AGAIN.test(text)) {
      return wrong(`ITC of FY ${prevFy} could be taken only up to 30 November ${y0}, and the GSTR-3B of ${MONTH_LABEL[m]} was filed after that. Only ITC taken again, such as on a supplier paid late, stands.`, 'If it was ITC taken again, say so in the remark. If not, it is excess ITC: change the reason.', ['s16_4', 'r37']);
    }
    // Amounts as claimed or paid, whichever way the line is read.
    const of = (k: string) => parts.filter((x) => x.disposition === k).reduce((a, x) => add(a, abs(x.diff)), nil());
    const drcPart = of('drc03');
    const says = /\bdrc[\s-]?0?3\b/i.test(text);
    if ((holds(drcPart) || says) && (!drc.length || d.untied || !covers(paidDrc, drcPart, tol))) {
      return wrong(drc.length
        ? `The DRC-03s recorded on Payables come to ${list(paidDrc) || 'nil'}, less than this reason needs (${list(drcPart) || 'see the working'}).`
        : `It says the tax is paid by DRC-03${holds(drcPart) ? ` (${list(drcPart)})` : ''}, but no DRC-03 is recorded on Payables.`, 'Record the DRC-03 on Payables, or change the reason to what was done.', ['r142_2']);
    }
    // Only a GSTR-3B that has been read can contradict Table 12 or 13; one not pulled yet is a pointer (toPull), never a fault.
    for (const [k, table, field] of [['t13', 'Table 13', 'claimed'], ['t12', 'Table 12', 'reversed']] as const) {
      const part = of(k);
      if (!holds(part)) continue;
      const named = monthsNamed(text, fy);
      const seen = named.length ? filed.filter((n) => named.includes(n.period)) : filed;
      const total = seen.reduce((a, n) => add(a, n[field]), nil());
      const all = named.length ? seen.length === named.length : seen.length === want.length;
      if (all && !covers(total, part, tol)) {
        return wrong(`The GSTR-3B${seen.length === 1 ? ` of ${periodName(seen[0].period)} shows` : 's of the next year show'} ${field === 'claimed' ? 'ITC taken' : 'ITC reversed'} of ${list(total) || 'nil'}, less than the ${list(part)} this reason puts on ${table}.`, `Correct the month in the remark, or the amount on ${table}.`, k === 't13' ? ['s16_4', 'g9_12_13'] : ['g9_12_13']);
      }
    }
    if (!saysWhy(text)) return wrong('The remark is too short to say what happened.', 'Write in a sentence what happened.');
    const tally = tallyLine(d, w.tolerance);
    if (tally?.status === 'differs') return wrong(`The amounts in the remark do not come to the difference. ${tally.text}`, 'Correct the amounts in the remark.');
    return null;
  }

  // Which GSTR-3Bs to pull next: the months the remarks name, else every month still unread that is over.
  let toPull: string | null = null;
  const due = [t13, t12].filter(holds);
  if (due.length) {
    const said = [...new Set(w.diffs.filter((d) => ITC_LINE.test(d.key)).flatMap((d) => monthsNamed(d.justification?.text ?? '', fy)))];
    const miss = (said.length ? said : want).filter((x) => !filed.some((n) => n.period === x));
    if (miss.length) toPull = `Pull the GSTR-3B of ${miss.length > 2 && miss.length === want.length ? `${periodName(want[0])} to ${periodName(want[want.length - 1])}` : miss.map(periodName).join(', ')}: ${[holds(t13) ? `Table 13 (${list(t13)})` : '', holds(t12) ? `Table 12 (${list(t12)})` : ''].filter(Boolean).join(' and ')} can then be checked against ${miss.length === 1 ? 'it' : 'them'}.`;
  }

  const c = { financialYear: fy, rows, blocks, facts, remarks };
  return { ...c, toPull, quiet: p.ties && !remarks.length, digest: digestOf(JSON.stringify(caseBody(c))) };
}

/** What is sent to the assistant, and what the fingerprint is taken of. */
export const caseBody = (c: Pick<ItcCase, 'financialYear' | 'rows' | 'blocks' | 'facts' | 'remarks'>) => ({
  rules: CASE_RULES,
  financialYear: c.financialYear,
  rows: c.rows.map((r) => ({ id: r.id, block: r.block, section: r.section, label: r.label, value: r.value, logic: r.logic, law: r.law })),
  blocks: c.blocks, facts: c.facts, remarks: c.remarks,
});

export interface CaseVerdict {
  remark: CaseRemark;
  /** null = the assistant has not read it and the app's checks find nothing against it. */
  verdict: Verdict | null;
  why: string;
  need: string;
  ready: string;
  law: LawRef[];
  /** To be corrected, but kept as it is by the preparer, who said why (only for this very remark and difference). */
  kept: RemarkAnswer | null;
}

export interface ItcCaseView {
  summary: string;
  columns: CaseColumn[];
  /** CGST and SGST read the same on every row shown: one column. */
  csSame: boolean;
  heads: Array<{ key: 'i' | 'c' | 's' | 'x'; label: string }>;
  rows: Array<CaseRow & { refs: LawRef[] }>;
  blocks: CaseBlock[];
  verdicts: CaseVerdict[];
  byAi: boolean;
}

/** The sentences of `b` that say something `a` has not said: the reader is not told the same thing twice. */
function newIn(b: string, a: string): string {
  const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9][\w.,/-]{2,}/g)?.map((x) => x.replace(/[.,]+$/, '')) ?? []);
  const said = words(a);
  return (b.match(/[^.!?]+(?:[.!?](?=\S)[^.!?]*)*[.!?]?/g) ?? []).map((s) => s.trim()).filter((s) => {
    const w = [...words(s)];
    return w.length > 0 && w.filter((x) => said.has(x)).length / w.length < 0.6;
  }).join(' ');
}

const refs = (ids: readonly string[]): LawRef[] => [...new Set(ids)].map(lawById).filter((l): l is LawRef => !!l);

/**
 * The table to draw: the app's rows and amounts, laid out and explained as the assistant said where its answer is for
 * this very case, and the stricter of the two verdicts on each remark, with what the preparer answered.
 */
export function itcCaseView(c: ItcCase, answer: ItcCaseAnswer | null, answers?: Record<string, RemarkAnswer> | null): ItcCaseView {
  const said = new Map((answer?.rows ?? []).map((r) => [r.id, r]));
  const open = answer ? c.blocks.filter((b) => answer.blocks.includes(b.id)) : [];
  const shown = c.rows.filter((r) => r.block === 'main' || open.some((b) => b.id === r.block));
  const at = (id: string) => { const k = (answer?.order ?? []).indexOf(id); return k < 0 ? 999 : k; };
  const outcome = shown.filter((r) => r.section === 'outcome').map((r, k) => ({ r, k })).sort((a, b) => at(a.r.id) - at(b.r.id) || a.k - b.k).map((x) => x.r);
  const ordered = [...shown.filter((r) => r.section === 'figures' || r.section === 'difference'), ...outcome, ...shown.filter((r) => r.section === 'detail')];
  const rows = ordered.map((r) => {
    const s = said.get(r.id);
    return { ...r, logic: s?.logic || r.logic, refs: refs(s?.law.length ? s.law : r.law) };
  });
  const main = rows.length ? rows : [];
  const csSame = main.every((r) => Math.abs(r.value.c - r.value.s) < 0.005);
  const used = (h: 'i' | 'c' | 's' | 'x') => main.some((r) => Math.abs(r.value[h]) > 0.004);
  const heads: ItcCaseView['heads'] = [];
  if (used('i')) heads.push({ key: 'i', label: 'IGST' });
  if (used('c') || (!csSame && used('s'))) heads.push({ key: 'c', label: csSame ? 'CGST and SGST, each' : 'CGST' });
  if (!csSame && (used('s') || used('c'))) heads.push({ key: 's', label: 'SGST / UTGST' });
  if (used('x')) heads.push({ key: 'x', label: 'Cess' });
  if (!heads.length) heads.push({ key: 'i', label: 'IGST' }, { key: 'c', label: 'CGST and SGST, each' });

  const verdicts = c.remarks.map((r): CaseVerdict => {
    const a = answer?.remarks.find((x) => x.id === r.id);
    const f = r.floor;
    const said = answers?.[r.id];
    const keptIf = (wrong: boolean) => (wrong && said && said.of === remarkPrint(r) ? said : null);
    if (!a) return { remark: r, verdict: f?.verdict ?? null, why: f?.why ?? '', need: f?.fix ?? '', ready: '', law: refs(f?.law ?? []), kept: keptIf(!!f) };
    // The assistant may be stricter than the app's checks, never softer.
    const aiWrong = a.verdict === 'not_allowed';
    return {
      remark: r, verdict: f || aiWrong ? 'not_allowed' : 'allowed',
      why: f ? (aiWrong ? [f.why, newIn(a.why, f.why)].filter(Boolean).join(' ') : f.why) : a.why,
      need: a.need || (f?.fix ?? ''), ready: a.ready, law: refs([...(f?.law ?? []), ...a.law]), kept: keptIf(!!f || aiWrong),
    };
  });
  return {
    summary: answer?.summary ?? '', columns: CASE_COLUMNS.filter((k) => (answer ? answer.columns.includes(k) : k === 'where')),
    csSame, heads, rows, blocks: open, verdicts, byAi: !!answer,
  };
}

/** The remark as answered: another remark, reason or difference is another matter, and is asked again. */
export const remarkPrint = (r: Pick<CaseRemark, 'text' | 'reason' | 'diff'>): string => digestOf(JSON.stringify([r.text, r.reason, r.diff]));

/** A ready remark with a gap to fill ("[ARN]") is not saved as it stands (remarkBlanks.ts). */
export { hasBlanks };

