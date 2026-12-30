// 14 Help, "Check with AI" (docs/GSTR9_9C_WORKINGS.md §58): what one review of every tab is sent, and how its answer is
// laid over the app's own list (help.ts).
//
// The assistant names findings by id, corrections by id and ledgers by their short number. It writes no amount: a
// correction it proposes itself can only move a ledger to another category, nature, section or head. Each part of an
// answer carries what it was said about, so when one thing is corrected the rest of the answer still stands and nobody
// has to ask again. Pure: runs in Node.
import { digestOf } from './itcLaw';
import { EXPENSE_HEAD_LABEL, MONTH_LABEL, NON_TAX_NATURE_LABEL, OUTWARD_CATEGORY_LABEL, rowTax, type StepKey, type Workings } from './engine';
import { reasonsThatHold, rs, type HelpFinding, type HelpFix, type HelpWrite } from './help';
import { FY_MONTHS, type AnnualReturnDocs, type Tax } from './types';

export type HelpList = 'partA' | 'partB' | 'purchases';
export interface HelpLedger { ref: string; id: string; list: HelpList; name: string; text: string; values: Record<string, string> }
export interface HelpOption { id: string; label: string }
export interface HelpAsk {
  financialYear: string;
  findings: Array<{ id: string; sig: string; step: string; level: string; title: string; what: string; options: HelpOption[]; reasons: HelpOption[]; mayWrite: boolean; remark: string }>;
  ledgers: HelpLedger[];
  figures: string[];
  digest: string;
}
export interface HelpChangeSaid { list: HelpList; id: string; ledger: string; field: string; was: string; to: string }
export interface HelpAnswer {
  summary: string;
  /** Finding ids, what to do first. */
  order: string[];
  items: Array<{ id: string; sig: string; why: string; pick: string; ready: string }>;
  /** What the app's checks do not see. */
  extra: Array<{ step: string; title: string; what: string; change: HelpChangeSaid | null }>;
}

export const SECTION_LABEL: Record<string, string> = { purchase: '(A) Purchase', expense: '(B) Expense', capital_goods: '(C) Capital goods' };
/** The only fields a correction of the assistant's own may set, and their values. */
export const HELP_FIELDS: Record<HelpList, Record<string, Record<string, string>>> = {
  partA: { category: OUTWARD_CATEGORY_LABEL },
  partB: { nature: NON_TAX_NATURE_LABEL },
  purchases: { section: SECTION_LABEL, head: EXPENSE_HEAD_LABEL },
};
const FIELD_NAME: Record<string, string> = { category: 'Category', nature: 'Nature', section: 'Section', head: 'GSTR-9C head' };
const taxes = (t: Tax) => `IGST ${rs(t.i)}, CGST ${rs(t.c)}, SGST ${rs(t.s)}${Math.abs(t.x) > 0.004 ? `, Cess ${rs(t.x)}` : ''}`;
const MAX_LEDGERS = 160;

/** What is sent. `withReasons` tries each open line's reasons on the engine, so it is done only when a review is asked for. */
export function helpAsk(docs: AnnualReturnDocs, w: Workings, findings: HelpFinding[], withReasons: boolean): HelpAsk {
  const ledgers: HelpLedger[] = [];
  const add = (list: HelpList, prefix: string, rows: Array<{ id: string; name: string; text: string; values: Record<string, string>; size: number }>) =>
    [...rows].sort((a, b) => b.size - a.size).slice(0, MAX_LEDGERS).forEach((r, k) => ledgers.push({ ref: `${prefix}${k + 1}`, id: r.id, list, name: r.name.slice(0, 120), text: r.text, values: r.values }));
  add('partA', 'S', docs.sales.partA.map((r) => ({ id: r.id, name: r.ledger, size: Math.abs(r.taxable), values: { category: r.category }, text: `value ${rs(r.taxable)}, rate ${r.rate ?? 'not chosen'}, ${taxes(rowTax(r))}` })));
  add('partB', 'N', docs.sales.partB.map((r) => ({ id: r.id, name: r.ledger, size: Math.abs(r.amount), values: { nature: r.nature }, text: `value ${rs(r.amount)}` })));
  add('purchases', 'P', docs.purchases.rows.map((r) => ({
    id: r.id, name: r.ledger, size: Math.abs(r.taxable), text: `value ${rs(r.taxable)}, rate ${r.rate ?? 'not chosen'}, ${taxes(rowTax(r))}`,
    values: { section: r.section, ...(w.ctx.no9c ? {} : { head: r.head ?? (r.section === 'purchase' ? 'purchases' : r.section === 'capital_goods' ? 'capital_goods' : 'other2') }) },
  })));
  const months = (what: string, side: Workings['dto']['months'] | Workings['dti']['months']) => FY_MONTHS.flatMap((m) => {
    const x = side[m];
    return [x.net, x.asPer3B].some((t) => t.i || t.c || t.s || t.x) ? [`${what}, ${MONTH_LABEL[m]}: books ${taxes(x.net)}; GSTR-3B ${taxes(x.asPer3B)}`] : [];
  });
  const g = w.g9;
  const figures = [
    ...months('Output tax', w.dto.months), ...months('Input tax', w.dti.months),
    `RCM for the year: books ${taxes(w.rcm.partB)}; paid in the GSTR-3Bs ${taxes(w.rcm.partA)}`,
    `GSTR-9 Table 4N: value ${rs(g.t4.N.t)}, ${taxes(g.t4.N)}`, `GSTR-9 Table 5N: ${rs(g.t5.N.t)}`,
    `Table 6J: ${taxes(g.t6.J)}`, `Table 7J: ${taxes(g.t7J)}`, `Table 8D: ${taxes(g.t8.D)}`,
    `Table 10: value ${rs(g.t10.t)}, ${taxes(g.t10)}`, `Table 11: value ${rs(g.t11.t)}, ${taxes(g.t11)}`, `Table 12: ${taxes(g.t12)}`, `Table 13: ${taxes(g.t13)}`,
    `Payables: still to pay ${taxes(w.payables.totals.balance)}`,
    ...(docs.sales.auditReportTotal !== null && docs.sales.auditReportTotal !== undefined ? [`Income as per the audit report: ${rs(docs.sales.auditReportTotal)}`] : []),
  ];
  const list = findings.map((f) => ({
    id: f.id, sig: f.sig, step: f.step, level: f.level, title: f.title, what: f.what, options: f.fixes.map((x) => ({ id: x.id, label: [x.label, x.effect].filter(Boolean).join('. ').slice(0, 200) })),
    reasons: withReasons && !f.fixes.length && f.lineKey && f.remark === 'reason' ? reasonsThatHold(docs, w, f.lineKey).map((r) => ({ id: r.key as string, label: r.label })) : [],
    mayWrite: f.remark === 'reason',
    remark: (f.lineKey && w.diffs.find((d) => d.key === f.lineKey)?.justification?.text) || '',
  }));
  const digest = digestOf(JSON.stringify([w.ctx.financialYear, list.map((f) => [f.id, f.sig]), ledgers.map((l) => [l.name, l.text, l.values]), figures]));
  return { financialYear: w.ctx.financialYear, findings: list, ledgers, figures, digest };
}

/** The assistant's own correction, while the ledger still holds what it was said about; else null (corrected, or changed since). */
function changeFix(docs: AnnualReturnDocs, c: HelpChangeSaid): HelpFix | null {
  const names = HELP_FIELDS[c.list]?.[c.field];
  if (!names || !(c.to in names) || c.to === c.was) return null;
  const rows: Array<{ id: string; ledger: string }> = c.list === 'purchases' ? docs.purchases.rows : docs.sales[c.list];
  const row = rows.find((r) => r.id === c.id) as (Record<string, unknown> & { id: string; ledger: string; section?: string }) | undefined;
  if (!row || row.ledger !== c.ledger) return null;
  const now = row[c.field] ?? (c.field === 'head' ? (row.section === 'purchase' ? 'purchases' : row.section === 'capital_goods' ? 'capital_goods' : 'other2') : null);
  if (now !== c.was) return null;
  const base = c.list === 'purchases' ? ['rows'] : [c.list];
  const doc = c.list === 'purchases' ? 'purchases' : 'sales';
  const writes: HelpWrite[] = [{ doc, path: [...base, `#${c.id}`, c.field], value: c.to }];
  return { id: 'ai-change', label: `Change to ${names[c.to]}`, writes, shows: [{ label: `${c.ledger}: ${FIELD_NAME[c.field]}`, from: names[c.was] ?? c.was, to: names[c.to] }], sure: 'The ledger is what its name says.' };
}

export interface HelpItem extends HelpFinding {
  /** Said by the assistant, not the app's checks. */
  ai?: boolean;
  why: string;
  /** The correction, or the reason for a remark, the assistant recommends. */
  pick: string;
  ready: string;
}

/** The app's list with the assistant's words on what has not changed since, then what only it saw. */
export function helpItems(docs: AnnualReturnDocs, findings: HelpFinding[], answer: HelpAnswer | null, no9c: boolean): HelpItem[] {
  const said = new Map((answer?.items ?? []).map((i) => [i.id, i]));
  const at = (id: string) => { const k = answer?.order.indexOf(id) ?? -1; return k < 0 ? 999 : k; };
  const own = findings.map((f, k): HelpItem & { k: number } => {
    const s = said.get(f.id);
    const ok = s && s.sig === f.sig;
    return { ...f, k, why: ok ? s.why : '', pick: ok ? s.pick : '', ready: ok && f.remark === 'reason' ? s.ready : '' };
  });
  const rank = { open: 0, wrong: 1, check: 2 };
  own.sort((a, b) => rank[a.level] - rank[b.level] || at(a.id) - at(b.id) || a.k - b.k);
  const extra = (answer?.extra ?? []).flatMap((e): HelpItem[] => {
    if (no9c && e.step === 'gstr9c') return [];
    const fix = e.change ? changeFix(docs, e.change) : null;
    if (e.change && !fix) return [];
    const id = `ai.${digestOf(JSON.stringify(e.change ? [e.change.id, e.change.field] : [e.step, e.title]))}`;
    return [{ id, step: e.step as StepKey, level: 'check', title: e.title, what: e.what, amount: 0, fixes: fix ? [fix] : [], sig: digestOf(e.title + e.what), ai: true, why: '', pick: fix ? fix.id : '', ready: '' }];
  });
  return [...own.map(({ k: _k, ...x }) => x), ...extra];
}
