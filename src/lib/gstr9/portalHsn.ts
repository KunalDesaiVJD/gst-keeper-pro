// GSTR-9 Tables 17 / 18 from the portal (Kunal, 19 Dec 2026): the HSN summary the
// GST portal auto-populates in GSTR-9 (Table 17 outward from GSTR-1 / 1A Table 12,
// Table 18 inward) comes back with the system-computed figures (extension 0.21.11,
// GSTR9_CALC summary.table17 / table18) and is saved into the working, where it
// stays editable like any typed row.
//
//  - readPortalHsn: the portal's rows as HsnRow, each carrying its portal copy
//    (`portal`), so a cell typed over afterwards shows as such.
//  - hsnFillPlan: whether a pull may write the rows by itself. Only when the table
//    is empty or still holds exactly the rows an earlier pull brought in, untouched;
//    a table someone typed, pasted, imported or edited is never replaced silently:
//    the page offers "Replace with portal HSN" instead.
//  - hsnEdited: the cells of a portal row that now differ from the portal.
//
// Every save of the working is logged per figure by the database
// (annual_return_change_log), so the edits are audited like every other cell.
// Pure: runs in Node (scripts/verify-gstr9-portal-hsn.mjs).

import type { HsnPortalMeta, HsnRow } from './types';

export type HsnKey = 't17' | 't18';
type PortalCopy = Omit<HsnRow, 'id' | 'portal'>;

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/,/g, '')) : NaN;
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};
const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v)).trim();

/** The rows of a portal table, wherever the answer keeps them (items[], data[], hsn_sum / procRecord wrappers, a bare list). */
function rowsOf(t: unknown, depth = 0): Record<string, unknown>[] {
  if (!t || depth > 4) return [];
  if (Array.isArray(t)) {
    if (t.every((x) => x && typeof x === 'object' && !Array.isArray(x))) {
      const objs = t as Record<string, unknown>[];
      if (objs.some((o) => 'hsn_sc' in o || 'hsn' in o || 'txval' in o)) return objs;
      return objs.flatMap((o) => rowsOf(o, depth + 1));
    }
    return [];
  }
  if (typeof t !== 'object') return [];
  const o = t as Record<string, unknown>;
  if ('hsn_sc' in o || ('txval' in o && 'uqc' in o)) return [o];
  for (const k of ['items', 'itms', 'data', 'det', 'hsn_sum', 'hsnsum', 'hsn']) {
    if (k in o) { const r = rowsOf(o[k], depth + 1); if (r.length) return r; }
  }
  for (const [k, v] of Object.entries(o)) {
    if (/^procRecord/i.test(k) || (v && typeof v === 'object')) { const r = rowsOf(v, depth + 1); if (r.length) return r; }
  }
  return [];
}

function toCopy(r: Record<string, unknown>): PortalCopy {
  const rate = r.rt ?? r.rate;
  const conc = str(r.isconcstcd ?? r.concessional).toUpperCase();
  const samt = r.samt ?? r.sgst;
  return {
    hsn: str(r.hsn_sc ?? r.hsn).replace(/\s+/g, ''),
    description: str(r.desc ?? r.description),
    uqc: str(r.uqc).toUpperCase(),
    qty: num(r.qty),
    concessional: conc === 'Y' || conc === 'YES' || conc === 'TRUE',
    rate: rate === null || rate === undefined || rate === '' ? null : num(rate),
    taxable: num(r.txval ?? r.taxable),
    igst: num(r.iamt ?? r.igst),
    cgst: num(r.camt ?? r.cgst),
    sgst: samt === null || samt === undefined || samt === '' ? null : num(samt),
    cess: num(r.csamt ?? r.cess),
  };
}

const hasFigure = (c: PortalCopy) => !!c.hsn || [c.qty, c.taxable, c.igst, c.cgst, c.sgst ?? 0, c.cess].some((n) => Math.abs(n) > 0.004);

export interface PortalHsnRead {
  /** Did the pulled summary carry this table at all (nil included)? False = not read: an older extension, or the portal answered with an error. */
  read: boolean;
  /** How the extension says the read went (summary._hsnRead), for the line under the table. */
  how: string | null;
  rows: HsnRow[];
  taxable: number;
}

/** The portal's Table 17 / 18 rows out of a GSTR9_CALC summary. `newId` makes the working's row ids. */
export function readPortalHsn(summary: unknown, key: HsnKey, newId: () => string): PortalHsnRead {
  const s = (summary && typeof summary === 'object' ? summary : {}) as Record<string, unknown>;
  const tableKey = key === 't17' ? 'table17' : 'table18';
  const hsnRead = (s._hsnRead && typeof s._hsnRead === 'object' ? s._hsnRead : {}) as Record<string, unknown>;
  const how = typeof hsnRead[tableKey] === 'string' ? (hsnRead[tableKey] as string) : null;
  const table = s[tableKey];
  const read = table !== undefined || (how !== null && !/^error/i.test(how));
  const rows = rowsOf(table).map(toCopy).filter(hasFigure).map((c) => ({ id: newId(), ...c, portal: { ...c } }));
  const taxable = Math.round(rows.reduce((a, r) => a + r.taxable, 0) * 100) / 100;
  return { read, how, rows, taxable };
}

const FIELDS: Array<keyof PortalCopy> = ['hsn', 'description', 'uqc', 'qty', 'concessional', 'rate', 'taxable', 'igst', 'cgst', 'sgst', 'cess'];
const same = (a: unknown, b: unknown) =>
  typeof a === 'number' || typeof b === 'number' ? Math.abs((Number(a) || 0) - (Number(b) || 0)) < 0.005 : (a ?? '') === (b ?? '');

/** The cells of a row brought in from the portal that now differ from the portal's figure (empty for a typed row). */
export function hsnEdited(r: HsnRow): Array<keyof PortalCopy> {
  if (!r.portal) return [];
  const p = r.portal;
  // SGST blank mirrors CGST on the grid, so a blank against the portal's equal CGST is no change.
  return FIELDS.filter((f) => {
    if (f === 'sgst') return !same(r.sgst ?? r.cgst, p.sgst ?? p.cgst);
    return !same(r[f], p[f]);
  });
}

/** One row's identity for comparing the table with the portal: HSN, rate, UQC, concessional. */
const keyOf = (c: PortalCopy) => [c.hsn, c.rate ?? '', c.uqc, c.concessional ? 'Y' : 'N'].join('|');
const sig = (c: PortalCopy) => FIELDS.map((f) => (f === 'sgst' ? String(c.sgst ?? c.cgst) : String(c[f] ?? ''))).join('|');

/** Do the table's rows hold exactly the portal's figures (order aside)? */
export function sameAsPortal(rows: HsnRow[], portal: HsnRow[]): boolean {
  if (rows.length !== portal.length) return false;
  const a = rows.map((r) => keyOf(r) + '#' + sig(r)).sort();
  const b = portal.map((r) => keyOf(r) + '#' + sig(r)).sort();
  return a.every((x, i) => x === b[i]);
}

export type HsnFill =
  /** Write the portal's rows now, without asking. */
  | { kind: 'fill'; reason: 'empty' | 'untouched' }
  /** Nothing to do: the table already holds the portal's rows. */
  | { kind: 'same' }
  /** The table has rows of its own (typed, imported, or portal rows edited): leave them; offer Replace. */
  | { kind: 'offer'; ownRows: number; editedRows: number }
  /** The pull carried no rows for this table. */
  | { kind: 'none' };

/** Whether a pull may write the portal's rows into the table by itself. */
export function hsnFillPlan(current: HsnRow[], portal: PortalHsnRead): HsnFill {
  if (!portal.read || !portal.rows.length) return { kind: 'none' };
  const live = current.filter((r) => hasFigure(r));
  if (!live.length) return { kind: 'fill', reason: 'empty' };
  if (sameAsPortal(live, portal.rows)) return { kind: 'same' };
  const own = live.filter((r) => !r.portal).length;
  const edited = live.filter((r) => r.portal && hsnEdited(r).length).length;
  if (own === 0 && edited === 0) return { kind: 'fill', reason: 'untouched' };
  return { kind: 'offer', ownRows: own, editedRows: edited };
}

export function hsnPortalMeta(portal: PortalHsnRead, pulledAt: string | null, at = new Date().toISOString()): HsnPortalMeta {
  return { pulledAt, appliedAt: at, rows: portal.rows.length, taxable: portal.taxable };
}

/** Is the pulled summary newer than what the table was last filled from? */
export function hsnPullNewer(pulledAt: string | null, meta: HsnPortalMeta | undefined): boolean {
  if (!pulledAt) return false;
  if (!meta?.pulledAt) return true;
  return new Date(pulledAt).getTime() > new Date(meta.pulledAt).getTime() + 1000;
}
