// What a screen does with typing not yet saved when another person changes
// the same data (docs/LIVE_UPDATES.md). Pure: no React, no Supabase.
//
// Three copies meet: `base` (as the screen last read it), `mine` (as the
// screen shows it, typing included) and `theirs` (as the database holds it
// now). A value the person did not touch follows theirs; one they typed is
// kept; one that both changed is a conflict, shown for a choice and never
// saved until it is made. After a merge `theirs` becomes the new base, so
// what is still unsaved is always "mine differs from base".
//
//   node scripts/verify-edit-merge.mjs

const isNum = (v: unknown): v is number => typeof v === 'number';

/** Whether two values of one field hold the same: numbers to the paisa, nothing and empty text alike. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (isNum(a) || isNum(b)) return Math.round((Number(a) || 0) * 100) === Math.round((Number(b) || 0) * 100);
  return String(a ?? '') === String(b ?? '');
}

export interface CellsMerge<T> { values: T; conflicts: Set<string> }

/**
 * One record. `open`: the fields already waiting for a choice (kept while
 * the typed value still differs from theirs). Fields not in `keys` follow theirs.
 */
export function mergeCells<T extends object>(
  base: T, mine: T, theirs: T, keys: readonly (keyof T & string)[], open: ReadonlySet<string> = new Set(),
): CellsMerge<T> {
  const values = { ...theirs };
  const conflicts = new Set<string>();
  for (const k of keys) {
    if (sameValue(mine[k], base[k])) continue;
    values[k] = mine[k];
    if (!sameValue(mine[k], theirs[k]) && (open.has(k) || !sameValue(theirs[k], base[k]))) conflicts.add(k);
  }
  return { values, conflicts };
}

export interface RowsMerge<T> {
  rows: T[];
  /** "<id>:<field>" of each value both changed. */
  conflicts: Set<string>;
  /** Rows edited here that are no longer in the database (kept on screen). */
  gone: string[];
  /** Rows removed here (not saved yet) that someone changed meanwhile: back on screen. */
  back: string[];
}

/** A sheet of rows. A row without an id is new and not saved yet: it stays as typed. */
export function mergeRows<T extends { id?: string }>(
  base: readonly T[], mine: readonly T[], theirs: readonly T[], keys: readonly (keyof T & string)[], open: ReadonlySet<string> = new Set(),
): RowsMerge<T> {
  const baseById = new Map(base.map((r) => [r.id, r]));
  const theirsById = new Map(theirs.map((r) => [r.id, r]));
  const conflicts = new Set<string>();
  const gone: string[] = [];
  const back: string[] = [];
  const onScreen = new Set<string>();
  const out: T[] = [];
  for (const m of mine) {
    if (!m.id) { out.push(m); continue; }
    onScreen.add(m.id);
    const b = baseById.get(m.id);
    const t = theirsById.get(m.id);
    if (!t) {
      // Deleted by someone: gone from here too, unless the person edited it.
      if (!b || keys.some((k) => !sameValue(m[k], b[k]))) { out.push(m); gone.push(m.id); }
      continue;
    }
    const mineOpen = new Set([...open].filter((o) => o.startsWith(`${m.id}:`)).map((o) => o.slice(m.id!.length + 1)));
    const r = mergeCells(b ?? t, m, t, keys, mineOpen);
    out.push(r.values);
    r.conflicts.forEach((k) => conflicts.add(`${m.id}:${k}`));
  }
  const added: T[] = [];
  for (const t of theirs) {
    if (!t.id || onScreen.has(t.id)) continue;
    const b = baseById.get(t.id);
    if (!b) added.push(t);
    else if (keys.some((k) => !sameValue(b[k], t[k]))) { added.push(t); back.push(t.id); }
    // else: removed here, unchanged there: stays removed until Save.
  }
  let at = 0;
  while (at < out.length && !out[at].id) at += 1;
  return { rows: [...out.slice(0, at), ...added, ...out.slice(at)], conflicts, gone, back };
}

export interface RowsPlan<T> {
  inserts: T[];
  updates: { row: T; was: T; fields: (keyof T & string)[] }[];
  deletes: T[];
}

/** What a Save has to write: only what differs from the base, nothing for an untouched row. */
export function planRows<T extends { id?: string }>(base: readonly T[], rows: readonly T[], keys: readonly (keyof T & string)[]): RowsPlan<T> {
  const baseById = new Map(base.map((r) => [r.id, r]));
  const kept = new Set(rows.map((r) => r.id).filter(Boolean));
  const plan: RowsPlan<T> = { inserts: [], updates: [], deletes: base.filter((b) => b.id && !kept.has(b.id)) };
  for (const r of rows) {
    if (!r.id) { plan.inserts.push(r); continue; }
    const was = baseById.get(r.id);
    if (!was) continue; // deleted by someone: never written back without a choice
    const fields = keys.filter((k) => !sameValue(r[k], was[k]));
    if (fields.length) plan.updates.push({ row: r, was, fields });
  }
  return plan;
}

/** Whether anything on screen is not saved yet. */
export const hasUnsaved = <T extends { id?: string }>(base: readonly T[], rows: readonly T[], keys: readonly (keyof T & string)[]): boolean => {
  const p = planRows(base, rows, keys);
  const ids = new Set(base.map((b) => b.id));
  return p.inserts.length + p.updates.length + p.deletes.length > 0 || rows.some((r) => r.id && !ids.has(r.id));
};
