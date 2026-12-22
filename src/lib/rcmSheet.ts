// RCM Summary: the year's grid (expense head by month) while several people
// work on it (docs/LIVE_UPDATES.md). Pure, checked by
// scripts/verify-edit-merge.mjs.
//
// The database holds one row per head and month; the screen one row per head.
// Both are compared figure by figure, so a Save writes only the months that
// were typed here and leaves everyone else's (and months not shown) alone.
import { sameValue } from '@/lib/editMerge';

export interface RcmSheetRow {
  id?: string;
  master_id?: string;
  particulars: string;
  rate: string;
  supply_type: string;
  monthlyValues: Record<string, number>;
  isNew?: boolean;
}
export interface RcmDbRow {
  id: string; master_id: string | null; particulars: string; rate: string; supply_type: string;
  month: string; taxable_value: number | null; updated_at: string | null;
}
interface Ref { id: string; updated_at: string | null }
/** The year as last read: the screen's rows, and which database rows each figure is. */
export interface RcmBase { rows: RcmSheetRow[]; refs: Map<string, Ref[]> }

const cell = (head: string, month: string) => `${head}\u0000${month}`;
const split = (key: string) => key.split('\u0000') as [string, string];

/** Two rows of one head and month (an old save) read as their sum, as GSTR-3B and ITC Summary do. */
export function rcmBase(db: readonly RcmDbRow[]): RcmBase {
  const heads = new Map<string, RcmSheetRow>();
  const refs = new Map<string, Ref[]>();
  for (const r of db) {
    const row = heads.get(r.particulars) ?? {
      id: r.id, master_id: r.master_id ?? undefined, particulars: r.particulars, rate: r.rate, supply_type: r.supply_type, monthlyValues: {},
    };
    heads.set(r.particulars, row);
    if (!r.month) continue;
    if (r.taxable_value) row.monthlyValues[r.month] = (row.monthlyValues[r.month] ?? 0) + (Number(r.taxable_value) || 0);
    const k = cell(r.particulars, r.month);
    refs.set(k, [...(refs.get(k) ?? []), { id: r.id, updated_at: r.updated_at }]);
  }
  return { rows: [...heads.values()], refs };
}

function figures(rows: readonly RcmSheetRow[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    if (!r.particulars) continue;
    for (const [m, v] of Object.entries(r.monthlyValues)) if (v) out.set(cell(r.particulars, m), (out.get(cell(r.particulars, m)) ?? 0) + v);
  }
  return out;
}
const headOf = (rows: readonly RcmSheetRow[], name: string) => rows.find((r) => r.particulars === name);
const sameHead = (a: RcmSheetRow | undefined, b: RcmSheetRow | undefined) => !!a && !!b && a.rate === b.rate && a.supply_type === b.supply_type;

/** The head and month's figure set on the rows (the head added when it is not there). */
function put(rows: RcmSheetRow[], head: string, month: string, value: number, from: RcmSheetRow | undefined): RcmSheetRow[] {
  if (!headOf(rows, head)) {
    if (!value || !from) return rows;
    rows = [...rows, { ...from, monthlyValues: {} }];
  }
  let done = false;
  return rows.map((r) => {
    if (r.particulars !== head) return r;
    const v = done ? 0 : value;
    done = true;
    return { ...r, monthlyValues: { ...r.monthlyValues, [month]: v } };
  });
}

export interface RcmMerge { rows: RcmSheetRow[]; conflicts: Set<string>; changed: boolean }

/** What another person saved, joined with what is typed here. `open`: figures already waiting for a choice. */
export function mergeRcm(base: RcmBase, mine: readonly RcmSheetRow[], theirs: RcmBase, open: ReadonlySet<string>): RcmMerge {
  const b = figures(base.rows);
  const m = figures(mine);
  const t = figures(theirs.rows);
  const conflicts = new Set<string>();
  let changed = false;
  let rows = mine.map((r) => {
    const was = headOf(base.rows, r.particulars);
    const now = headOf(theirs.rows, r.particulars);
    if (!was || !now || !sameHead(r, was) || sameHead(was, now)) return r;
    changed = true;
    return { ...r, rate: now.rate, supply_type: now.supply_type, master_id: now.master_id };
  });
  for (const k of new Set([...b.keys(), ...m.keys(), ...t.keys()])) {
    const [bv, mv, tv] = [b.get(k) ?? 0, m.get(k) ?? 0, t.get(k) ?? 0];
    const moved = !sameValue(tv, bv);
    if (moved) changed = true;
    if (sameValue(mv, bv)) {
      if (moved) rows = put(rows, ...split(k), tv, headOf(theirs.rows, split(k)[0]));
    } else if (!sameValue(mv, tv) && (moved || open.has(k))) conflicts.add(k);
  }
  // A head someone else removed goes, unless a figure of it is still typed here.
  const left = figures(rows);
  rows = rows.filter((r) => !headOf(base.rows, r.particulars) || headOf(theirs.rows, r.particulars)
    || [...left.keys()].some((k) => split(k)[0] === r.particulars));
  return { rows, conflicts, changed };
}

export interface RcmPlan {
  inserts: { head: RcmSheetRow; month: string; value: number }[];
  updates: { ref: Ref; head: RcmSheetRow; month: string; value: number }[];
  deletes: (Ref & { month: string })[];
}

/** What a Save has to write: only the figures that differ from what was read, and all of a head whose rate changed. */
export function planRcm(base: RcmBase, rows: readonly RcmSheetRow[]): RcmPlan {
  const b = figures(base.rows);
  const m = figures(rows);
  const plan: RcmPlan = { inserts: [], updates: [], deletes: [] };
  for (const k of new Set([...b.keys(), ...m.keys()])) {
    const [name, month] = split(k);
    const value = m.get(k) ?? 0;
    const head = headOf(rows, name);
    if (sameValue(value, b.get(k) ?? 0) && (!value || sameHead(head, headOf(base.rows, name)))) continue;
    const refs = base.refs.get(k) ?? [];
    // Figures are written only above zero, as this screen always has.
    const keep = head && value > 0 ? refs[0] : undefined;
    if (head && value > 0) {
      if (keep) plan.updates.push({ ref: keep, head, month, value });
      else plan.inserts.push({ head, month, value });
    }
    plan.deletes.push(...refs.filter((r) => r !== keep).map((r) => ({ ...r, month })));
  }
  return plan;
}

export const rcmUnsaved = (base: RcmBase, rows: readonly RcmSheetRow[]): boolean => {
  const p = planRcm(base, rows);
  return p.inserts.length + p.updates.length + p.deletes.length > 0;
};

/** The heads entered on more than one line: they would be saved on top of each other. */
export function doubledHeads(rows: readonly RcmSheetRow[]): string[] {
  const names = rows.map((r) => r.particulars).filter(Boolean);
  return [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
}

export const rcmConflictRows = (rows: readonly RcmSheetRow[], base: RcmBase, open: ReadonlySet<string>) => {
  const m = figures(rows);
  const t = figures(base.rows);
  return [...open].map((key) => { const [head, month] = split(key); return { key, head, month, mine: m.get(key) ?? 0, theirs: t.get(key) ?? 0 }; });
};
export const takeRcm = (rows: RcmSheetRow[], base: RcmBase, key: string): RcmSheetRow[] => {
  const [head, month] = split(key);
  return put(rows, head, month, figures(base.rows).get(key) ?? 0, headOf(base.rows, head));
};
