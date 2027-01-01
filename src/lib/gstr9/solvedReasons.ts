/**
 * A reason goes with its difference (Kunal, 22 Dec 2026): once whatever the user did (an edit, an import, a pull)
 * brings a GSTR-9 / 9C difference back to nil or within the tolerance, the reason given for it is taken off by
 * itself, with its disposition and, on a GSTR-9C line, its form reasons table (6, 8, 10, 13, 15), so no screen,
 * export or portal JSON carries it. docs/GSTR9_9C_WORKINGS.md §28. This module only decides; WorkspaceContext
 * waits for the figures to settle and writes.
 *
 * What stays:
 *  - a remark written while the line was already within tolerance (it was never a reason for a difference), and a
 *    reason whose line has not moved but the tolerance was raised;
 *  - a line that is not there because its source is not (a GSTR-3B month cleared, the GSTR-9 not fetched): its
 *    difference is unknown, not solved;
 *  - a line whose own figures still differ: a month closed as timing though the year ties, a Table 4 row offset by
 *    another row, a total covered by its rows;
 *  - a reason whose effect was applied to Table 10 to 13: that table holds the money (and next FY reads it), so the
 *    effect is undone by a person first (`held`), and the reason then goes.
 * A split keeps the parts whose heads still differ; the part of a solved head goes, and the line asks for a re-check.
 */
import { dispositionOf, splitOf } from './bvpRule';
import type { DiffLine, Workings } from './engine';
import { GSTR9C_LINKED_REASONS, type Gstr9cReasonField } from './linkedReasons';
import { KIND_META } from './remarkEffects';
import type { AnnualReturnDocs, BvpDisposition, BvpSplitPart, Justification, ValTax } from './types';

const TAX = ['i', 'c', 's', 'x'] as const;
const ALL = ['t', ...TAX] as const;
const EPS = 1e-9;

type Line = Pick<DiffLine, 'diff' | 'hasTax' | 'hasTaxable' | 'explained'>;

const magOf = (v: Partial<ValTax>, line: Pick<Line, 'hasTax' | 'hasTaxable'>): number => Math.max(
  line.hasTax ? Math.max(...TAX.map((h) => Math.abs(Number(v[h]) || 0))) : 0,
  line.hasTaxable ? Math.abs(Number(v.t) || 0) : 0,
);

/** The line's own difference is nil or within the tolerance on every head that counts. On 14T the part a remark may name counts too. */
export const isSolved = (line: Line, tolerance: number): boolean => magOf(line.explained?.mayWrite ?? line.explained?.residual ?? line.diff, line) <= tolerance + EPS;

/** The reason's effect stands in Table 10, 11, 12 or 13: the table, else null. */
export function heldByEffect(j: Pick<Justification, 'effect'> | null | undefined): string | null {
  const e = j?.effect;
  return e?.status === 'applied' && KIND_META[e.kind]?.target ? KIND_META[e.kind].short : null;
}

/**
 * Lines the engine lists only while they differ: gone means solved, provided what they compare is still there.
 * Any other line that is gone has lost a source, and says nothing about its difference.
 */
function goneMeansSolved(key: string, w: Pick<Workings, 'diffs' | 'ctx'>): boolean {
  const has = (test: (k: string) => boolean) => w.diffs.some((d) => test(d.key));
  const month3b = () => has((k) => /^dt[oi]\.(apr|may|jun|jul|aug|sep|oct|nov|dec|jan|feb|mar)$/.test(k));
  const gstr9 = () => has((k) => k === 'out.total');
  if (/^cg\./.test(key) || key === 'g9.8C' || /^period\.outside\./.test(key)) return true;
  if (key === 'dto.no3b' || key === 'dti.no3b') return month3b();
  if (key === 'itc.t13') return !w.ctx.noItcBuilder && !w.ctx.itcStopLegacy;
  if (key === 'itc.7e4b1') return !w.ctx.noItcBuilder && !w.ctx.bvpLegacy && month3b();
  if (/^rcm\./.test(key) && key !== 'rcm.annual') return !has((k) => k === 'rcm.annual') && month3b();
  if (/^gstr9c\.12[BC]$/.test(key)) return !w.ctx.no9c;
  if (/^(typed|out|g9\.t5)\./.test(key)) return gstr9();
  return false;
}

export interface SolvedReason {
  key: string;
  /** The line in words (its key when the line is no longer listed). */
  label: string;
  text: string;
  dispositions: BvpDisposition[];
}

export interface SolvedPlan {
  /** Reasons to take off. */
  clear: SolvedReason[];
  /** Split reasons keeping only the parts whose heads still differ. */
  prune: Array<{ key: string; label: string; next: Justification; dropped: BvpDisposition[] }>;
  /** GSTR-9C reasons tables to empty. */
  tables: Gstr9cReasonField[];
}

export const isNilPlan = (p: SolvedPlan): boolean => !p.clear.length && !p.prune.length && !p.tables.length;

/** The split without what stood for heads that no longer differ; null when nothing changes (or nothing would be left). */
function prunedSplit(j: Justification, line: DiffLine, tolerance: number): { next: Justification; dropped: BvpDisposition[] } | null {
  const split = splitOf(j);
  if (!split) return null;
  const left = line.bvp?.residual ?? line.diff;
  const solved = ALL.filter((h) => (h === 't' ? line.hasTaxable : line.hasTax) && Math.abs(left[h]) <= tolerance + EPS);
  if (!split.some((p) => solved.some((h) => Math.abs(p.amount[h] ?? 0) > tolerance + EPS))) return null;
  const parts: BvpSplitPart[] = split.map((p) => {
    const amount = { ...p.amount };
    solved.forEach((h) => { amount[h] = 0; });
    return { ...p, amount };
  });
  const kept = parts.filter((p) => ALL.some((h) => Math.abs(p.amount[h] ?? 0) > 0.004));
  if (!kept.length) return null;
  const { split: _split, disposition: _disposition, ...rest } = j;
  void _split; void _disposition;
  return {
    // `diffAt` stays as it was, so the line reads "Re-check": the wording may still speak of the solved head.
    next: kept.length > 1 ? { ...rest, split: kept } : { ...rest, disposition: kept[0].disposition },
    dropped: parts.filter((p) => !kept.includes(p)).map((p) => p.disposition),
  };
}

/**
 * What to take off now. `openTables`: the text each reasons table held while its line was seen differing in this
 * session, for a table filled before it was linked to its line (18 Dec 2026), which has no reason on the line.
 */
export function planSolvedReasons(
  docs: Pick<AnnualReturnDocs, 'justifications' | 'gstr9c'>,
  w: Pick<Workings, 'diffs' | 'tolerance' | 'ctx'>,
  openTables: ReadonlyMap<Gstr9cReasonField, string> = new Map(),
): SolvedPlan {
  const plan: SolvedPlan = { clear: [], prune: [], tables: [] };
  const tol = w.tolerance;
  const byKey = new Map(w.diffs.map((d) => [d.key, d]));
  const lines = docs.justifications?.lines ?? {};
  Object.entries(lines).forEach(([key, j]) => {
    if (!j?.text?.trim() || heldByEffect(j)) return;
    const d = byKey.get(key);
    // Asked on another line (docs §36): the difference stands, and a reason written here is left as it is.
    if (d?.bvp?.askedOn) return;
    if (d ? !isSolved(d, tol) : !goneMeansSolved(key, w)) {
      const cut = d ? prunedSplit(j, d, tol) : null;
      if (cut) plan.prune.push({ key, label: d!.label, ...cut });
      return;
    }
    // Written against a difference, not as a note on a line that already tied.
    if (magOf(j.diffAt ?? {}, d ?? { hasTax: true, hasTaxable: true }) <= tol + EPS) return;
    const single = dispositionOf(j);
    plan.clear.push({ key, label: d?.label ?? key, text: j.text.trim(), dispositions: splitOf(j)?.map((p) => p.disposition) ?? (single ? [single] : []) });
    const field = GSTR9C_LINKED_REASONS[key]?.field;
    if (field && (docs.gstr9c?.[field] ?? '').trim()) plan.tables.push(field);
  });
  Object.entries(GSTR9C_LINKED_REASONS).forEach(([key, { field }]) => {
    const text = docs.gstr9c?.[field] ?? '';
    const d = byKey.get(key);
    if (!text.trim() || lines[key]?.text?.trim() || !d || !isSolved(d, tol)) return;
    if (openTables.get(field) === text) plan.tables.push(field);
  });
  return plan;
}

/** The reasons tables' texts on lines that differ now, to remember for `planSolvedReasons`. */
export function noteOpenTables(docs: Pick<AnnualReturnDocs, 'gstr9c'>, w: Pick<Workings, 'diffs' | 'tolerance'>, into: Map<Gstr9cReasonField, string>): void {
  Object.entries(GSTR9C_LINKED_REASONS).forEach(([key, { field }]) => {
    const d = w.diffs.find((x) => x.key === key);
    if (d && !isSolved(d, w.tolerance)) into.set(field, docs.gstr9c?.[field] ?? '');
  });
}

/** What the reasons taken off leave for a person to look at: typed table figures and DRC-03 set-offs are never touched. */
export function leftToCheck(plan: SolvedPlan): string {
  const all = new Set([...plan.clear.flatMap((c) => c.dispositions), ...plan.prune.flatMap((p) => p.dropped)]);
  const tables = (['t10', 't11', 't12', 't13'] as const).filter((t) => all.has(t)).map((t) => t.slice(1));
  return [
    tables.length ? `Table ${tables.join(', ')} keeps its figures: check whether they are still right.` : '',
    all.has('drc03') ? 'Any DRC-03 set-off stays on Payables.' : '',
  ].filter(Boolean).join(' ');
}
