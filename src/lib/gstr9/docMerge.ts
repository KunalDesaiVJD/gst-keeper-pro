// Two people in one working (live updates, 22 Dec 2026): a sheet saved by
// someone else meanwhile is merged figure by figure instead of dropping either
// person's work. `base` is the sheet as this screen last loaded or saved it.
//  - changed by one of them: that change stands;
//  - changed by both to the same value: nothing to ask;
//  - changed by both to different values: the saved one stands in the working
//    and the figure is a clash, shown with both values for a choice.
// Rows are matched by their id, never by their place in the list. A reason, a
// self-validation answer or anything else stamped with who and when is one
// thing and is never mixed from two people. Pure: scripts/verify-gstr9-doc-merge.mjs.

type Obj = Record<string, unknown>;

/** Stands for a row (or key) that is not there. */
export const REMOVED = Symbol('removed');
export type Place = string[];
export interface Clash {
  /** As the revision log writes it: keys, "#<row id>" for rows, list indexes. */
  path: Place;
  /** The row's own name (ledger, description), when the clash is inside a row. */
  rowLabel: string | null;
  mine: unknown;
  /** The typed expressions that go with my figure, by their own path. */
  also: { path: Place; value: unknown }[];
}
export interface MergedDoc<T> { doc: T; clashes: Clash[] }

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const has = (o: Obj, k: string) => Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;

/** Equal by content: key order does not matter, and undefined, null and a missing key are alike. */
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === REMOVED || b === REMOVED) return false;
  if (a == null || b == null) return a == null && b == null;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (isObj(a) && isObj(b)) return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => same(a[k], b[k]));
  return false;
}

/** Who and when: a difference in these alone is never a clash. */
const STAMPS = new Set(['at', 'by', 'updatedAt', 'appliedAt', 'pulledAt', 'fetchedAt', 'syncedAt']);
/** Where the portal figures came from follows the last saved pull. */
const SOURCES = new Set(['gstr9Meta', 'monthMeta', 'hsnPortal', 't15Portal']);
/** Typed expressions follow their figure, and are never asked about. */
const FORMULAS = 'f';

const unstamped = (o: Obj): Obj => Object.fromEntries(Object.entries(o).filter(([k]) => !STAMPS.has(k)));
const isStamped = (v: unknown) => isObj(v) && typeof v.at === 'string';

const rowsOf = (v: unknown): Obj[] | null =>
  Array.isArray(v) && v.every((r) => isObj(r) && typeof r.id === 'string') && new Set(v.map((r) => (r as Obj).id)).size === v.length ? v as Obj[] : null;

const nameOf = (row: unknown): string | null => {
  if (!isObj(row)) return null;
  const n = row.ledger ?? row.description ?? row.name ?? row.reason ?? row.hsn ?? row.project;
  return typeof n === 'string' && n.trim() ? n.trim() : null;
};

export function mergeDocs<T>(base: T, mine: T, theirs: T): MergedDoc<T> {
  const clashes: Clash[] = [];
  const clash = (path: Place, rowLabel: string | null, m: unknown) => { clashes.push({ path, rowLabel, mine: m, also: [] }); };

  const walk = (b: unknown, m: unknown, t: unknown, path: Place, label: string | null): unknown => {
    if (same(m, t) || same(m, b)) return t;
    if (same(t, b)) return m;
    const key = path[path.length - 1];
    if (path.includes(FORMULAS) && key !== FORMULAS) return t;
    if (STAMPS.has(key) || path.some((k) => SOURCES.has(k))) return t;
    if (isStamped(m) || isStamped(t) || isStamped(b)) {
      if (!(isObj(m) && isObj(t) && same(unstamped(m), unstamped(t)))) clash(path, label, m === undefined ? REMOVED : m);
      return t;
    }
    const bl = b === undefined || b === REMOVED ? [] : rowsOf(b), ml = rowsOf(m), tl = rowsOf(t);
    if (ml && tl && bl) return mergeRows(bl, ml, tl, path);
    if (Array.isArray(m) && Array.isArray(t) && Array.isArray(b) && m.length === t.length && b.length === t.length && t.some(isObj)) {
      return t.map((v, i) => walk((b as unknown[])[i], m[i], v, [...path, String(i)], label));
    }
    if (isObj(m) && isObj(t)) {
      const bo = isObj(b) ? b : {};
      const out: Obj = {};
      for (const k of new Set([...Object.keys(t), ...Object.keys(m)])) {
        const v = walk(bo[k], m[k], t[k], [...path, k], label);
        if (v !== undefined && v !== REMOVED) out[k] = v;
      }
      return out;
    }
    clash(path, label, m === undefined ? REMOVED : m);
    return t;
  };

  const mergeRows = (b: Obj[], m: Obj[], t: Obj[], path: Place): Obj[] => {
    const byId = (l: Obj[]) => new Map(l.map((r) => [r.id as string, r]));
    const bm = byId(b), mm = byId(m), tm = byId(t);
    const addedByThem = t.filter((r) => !bm.has(r.id as string) && !mm.has(r.id as string));
    const out: Obj[] = [];
    for (const row of t) {
      const id = row.id as string, was = bm.get(id), mineRow = mm.get(id), at = [...path, `#${id}`];
      if (mineRow) { out.push(walk(was, mineRow, row, at, nameOf(row) ?? nameOf(mineRow)) as Obj); continue; }
      if (!was) { out.push(row); continue; }              // they added it
      if (same(was, row)) continue;                       // I removed it, they left it alone
      out.push(row);                                      // I removed what they were changing
      clash(at, nameOf(row), REMOVED);
    }
    m.forEach((row, i) => {
      const id = row.id as string;
      if (tm.has(id)) return;
      const was = bm.get(id);
      if (was) {                                          // they removed it
        if (!same(was, row)) clash([...path, `#${id}`], nameOf(row), row);
        return;
      }
      // Both brought in the same rows (a portal pull, an import): once is enough.
      if (addedByThem.some((x) => (x.portal && row.portal) || (nameOf(x) && same({ ...x, id: '' }, { ...row, id: '' })))) return;
      // I added it: after the row it stood below, else at the end of the list.
      const above = m.slice(0, i).reverse().find((r) => out.some((o) => o.id === r.id));
      const pos = above ? out.findIndex((o) => o.id === above.id) + 1 : i === 0 && m.length > 1 ? 0 : out.length;
      out.splice(pos, 0, row);
    });
    return out;
  };

  const doc = walk(base, mine, theirs, [], null) as T;
  // The expression typed for a clashing figure goes with the choice.
  for (const c of clashes) {
    for (let i = c.path.length - 1; i >= 0; i--) {
      const at = [...c.path.slice(0, i), FORMULAS, c.path.slice(i).join('.')];
      const m = getAt(mine, at), t = getAt(theirs, at);
      if (m !== REMOVED || t !== REMOVED) c.also.push({ path: at, value: m });
    }
  }
  return { doc, clashes };
}

/** The value at a place, or REMOVED. */
export function getAt(doc: unknown, path: Place): unknown {
  let v: unknown = doc;
  for (const k of path) {
    if (Array.isArray(v)) v = k.startsWith('#') ? v.find((r) => isObj(r) && r.id === k.slice(1)) : v[Number(k)];
    else if (isObj(v) && has(v, k)) v = v[k];
    else return REMOVED;
    if (v === undefined) return REMOVED;
  }
  return v;
}

/** A copy of the doc with the value at a place replaced, added or (REMOVED) taken away. */
export function setAt<T>(doc: T, path: Place, value: unknown): T {
  if (!path.length) return value as T;
  const [k, ...rest] = path;
  if (Array.isArray(doc)) {
    const i = k.startsWith('#') ? doc.findIndex((r) => isObj(r) && r.id === k.slice(1)) : Number(k);
    if (i < 0 || i >= doc.length) return (rest.length || value === REMOVED ? doc : [...doc, value]) as T;
    if (!rest.length && value === REMOVED) return doc.filter((_, j) => j !== i) as T;
    return doc.map((v, j) => (j === i ? setAt(v, rest, value) : v)) as T;
  }
  const o: Obj = isObj(doc) ? doc : {};
  if (!rest.length && value === REMOVED) { return Object.fromEntries(Object.entries(o).filter(([x]) => x !== k)) as T; }
  if (rest.length && value === REMOVED && !has(o, k)) return doc;
  return { ...o, [k]: setAt(o[k], rest, value) } as T;
}

/** The doc with my figure (and its expression) put in place of the saved one. */
export const keepMine = <T>(doc: T, c: Clash): T =>
  c.also.reduce((d, a) => setAt(d, a.path, a.value), setAt(doc, c.path, c.mine));

export interface Leaf { path: Place; rowLabel: string | null; value: unknown }
/** What `mine` holds that `base` does not: the changes not saved, for the person to copy. */
export function unsavedLeaves(base: unknown, mine: unknown): Leaf[] {
  const out: Leaf[] = [];
  const walk = (b: unknown, m: unknown, path: Place, label: string | null) => {
    const key = path[path.length - 1];
    if (same(b, m) || STAMPS.has(key) || key === FORMULAS) return;
    const bl = rowsOf(b), ml = rowsOf(m);
    if (bl && ml) {
      ml.forEach((r) => walk(bl.find((x) => x.id === r.id), r, [...path, `#${r.id}`], nameOf(r)));
      bl.filter((r) => !ml.some((x) => x.id === r.id)).forEach((r) => out.push({ path: [...path, `#${r.id}`], rowLabel: nameOf(r), value: REMOVED }));
      return;
    }
    if (isObj(b) && isObj(m) && !isStamped(m)) {
      new Set([...Object.keys(b), ...Object.keys(m)]).forEach((k) => walk(b[k], m[k], [...path, k], label));
      return;
    }
    out.push({ path, rowLabel: label, value: m === undefined ? REMOVED : m });
  };
  walk(base, mine, [], null);
  return out;
}
