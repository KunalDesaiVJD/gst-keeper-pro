// The GSTR-1 manual entry grid while several people type in it
// (docs/LIVE_UPDATES.md): its rows of every section as one flat list, joined
// and planned by src/lib/editMerge.ts. Pure, checked by
// scripts/verify-edit-merge.mjs.
import { mergeRows, planRows, type RowsPlan } from '@/lib/editMerge';
import { sameJson } from '@/lib/gstr1/sameJson';

export interface GridRow { id: string; [key: string]: unknown }
export type Grid = Record<string, GridRow[]>;
/** `id` only for a row the database holds; `lid`: the row's id on the grid. */
export interface FlatEntry { id?: string; lid: string; section: string; updated_at?: string | null; [key: string]: unknown }

const META = new Set(['id', 'lid', 'section', 'updated_at']);
/** The grid as read: `saved`: its rows are database rows, else they were filled in from the return's JSON. */
export interface ManualBase { rows: FlatEntry[]; saved: boolean }

export function flatten(grid: Grid, base: ManualBase): FlatEntry[] {
  const known = new Map(base.saved ? base.rows.map((r) => [r.id, r.updated_at]) : []);
  return Object.entries(grid).flatMap(([section, rows]) => rows.map((r) => ({
    ...r, id: known.has(r.id) ? r.id : undefined, lid: r.id, section, updated_at: known.get(r.id),
  })));
}
/** Back to the grid's sections; `sections` names them all, so an emptied one is emptied. */
export function toGrid(rows: readonly FlatEntry[], sections: readonly string[]): Grid {
  const grid: Grid = Object.fromEntries(sections.map((s) => [s, []]));
  for (const { id: _id, lid, section, updated_at: _u, ...data } of rows) grid[section]?.push({ ...data, id: lid });
  return grid;
}
const keysOf = (...lists: (readonly FlatEntry[])[]): string[] =>
  [...new Set(lists.flatMap((l) => l.flatMap((r) => Object.keys(r))))].filter((k) => !META.has(k));
export const entryData = (r: FlatEntry): Record<string, unknown> => Object.fromEntries(Object.entries(r).filter(([k]) => !META.has(k)));
const content = (rows: readonly FlatEntry[]) => rows.map((r) => ({ section: r.section, ...entryData(r) }));
export const sameEntries = (a: readonly FlatEntry[], b: readonly FlatEntry[]) => sameJson(content(a), content(b));

export const manualUnsaved = (base: ManualBase, mine: readonly FlatEntry[]) => !sameEntries(base.rows, mine);

export interface ManualMerge { rows: FlatEntry[]; open: Set<string>; gone: string[]; back: string[]; replaced: boolean; changed: boolean }
/** `replaced`: rows cannot be paired (someone imported or first saved the month), so the whole grid is one choice. */
export function mergeManual(base: ManualBase, mine: readonly FlatEntry[], theirs: ManualBase, open: ReadonlySet<string>): ManualMerge {
  const none = { open: new Set<string>(), gone: [], back: [], replaced: false };
  const changed = !sameEntries(base.rows, theirs.rows);
  if (!manualUnsaved(base, mine)) return { ...none, rows: theirs.rows, changed };
  if (!base.saved || !theirs.saved) return { ...none, rows: [...mine], replaced: changed, changed };
  const m = mergeRows<FlatEntry>(base.rows, mine, theirs.rows, keysOf(base.rows, mine, theirs.rows) as never, open);
  const here = new Set(mine.map((r) => r.id).filter(Boolean));
  // Their new rows go after the ones on the grid, where a new row is added.
  const rows = [...m.rows.filter((r) => !r.id || here.has(r.id)), ...m.rows.filter((r) => r.id && !here.has(r.id))];
  return { rows, open: m.conflicts, gone: m.gone, back: m.back, replaced: false, changed };
}

/** What a Save writes: over rows filled in from the JSON, everything is new. */
export const planManual = (base: ManualBase, mine: readonly FlatEntry[]): RowsPlan<FlatEntry> =>
  (base.saved ? planRows<FlatEntry>(base.rows, mine, keysOf(base.rows, mine) as never)
    : { inserts: [...mine], updates: [], deletes: [] });

export interface ManualConflict { row: FlatEntry; gone: boolean; fields: { key: string; mine: string; theirs: string }[] }
export function manualConflicts(base: ManualBase, mine: readonly FlatEntry[], open: ReadonlySet<string>, gone: readonly string[]): ManualConflict[] {
  const was = new Map(base.rows.map((r) => [r.id, r]));
  return mine.filter((r) => r.id).flatMap((row): ManualConflict[] => {
    if (gone.includes(row.id as string)) return [{ row, gone: true, fields: [] }];
    const fields = [...open].filter((k) => k.startsWith(`${row.id}:`)).map((k) => k.slice((row.id as string).length + 1))
      .map((key) => ({ key, mine: String(row[key] ?? ''), theirs: String(was.get(row.id)?.[key] ?? '') }));
    return fields.length ? [{ row, gone: false, fields }] : [];
  });
}
/** One row's choice. Keep: as typed (a deleted row becomes a new one). Take: theirs (a deleted row goes). */
export function settleManual(base: ManualBase, mine: readonly FlatEntry[], open: ReadonlySet<string>, gone: readonly string[], id: string, keep: boolean): FlatEntry[] {
  if (gone.includes(id)) return mine.flatMap((r) => (r.id !== id ? [r] : keep ? [{ ...r, id: undefined, lid: `kept_${id}`, updated_at: undefined }] : []));
  if (keep) return [...mine];
  const was = base.rows.find((r) => r.id === id);
  return mine.map((r) => (r.id !== id || !was ? r : {
    ...r, ...Object.fromEntries([...open].filter((k) => k.startsWith(`${id}:`)).map((k) => k.slice(id.length + 1)).map((k) => [k, was[k]])),
  }));
}
