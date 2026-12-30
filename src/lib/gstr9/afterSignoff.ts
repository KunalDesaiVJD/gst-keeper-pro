// What stays open on a GSTR-9 / 9C working after its sign-off, the lock included (the firm, 30 Dec 2026):
// HSN (Tables 17 / 18), reasons, and DRC-03 set-offs, each by its own duty (docs/GSTR9_9C_WORKINGS.md §53).
// The database holds the same line (annual_return_signed_part_ok, 20261231100000); nothing else opens.
//
// And what was changed that way since: the lines of the strip under the working's bar, and the HSN rows
// that no longer read as they did when the GSTR-9 was filed. Pure; checked by scripts/verify-after-signoff.mjs.
import type { ChangeLogEntry } from './audit';
import { GSTR9C_LINKED_REASONS } from './linkedReasons';
import type { HsnRow } from './types';

export const HSN_SIGNED_DUTY = 'edit_annual_hsn_signed';
export const REASONS_SIGNED_DUTY = 'edit_annual_reasons_signed';
export const SETOFF_REMOVE_DUTY = 'remove_annual_setoff_locked';

export type SignedPart = 'hsn' | 'reasons';

/** The top-level parts of each sheet that stay open, and whose duty opens them (as the database's list). */
export const SIGNED_PARTS: Record<string, { part: SignedPart; keys: string[] }> = {
  gstr9: { part: 'hsn', keys: ['t17', 't18', 'hsnPortal'] },
  gstr9c: { part: 'reasons', keys: Object.values(GSTR9C_LINKED_REASONS).map((x) => x.field) },
  justifications: { part: 'reasons', keys: ['lines'] },
};

const eq = (a: unknown, b: unknown) => a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const appliedEffects = (doc: unknown): Record<string, unknown> => {
  const lines = ((doc as { lines?: Record<string, { effect?: { status?: string } }> } | null)?.lines) ?? {};
  return Object.fromEntries(Object.keys(lines).sort().filter((k) => lines[k]?.effect?.status === 'applied').map((k) => [k, lines[k].effect]));
};

/** This change touches only the parts of the sheet that stay open to what the person may edit. */
export function signedChangeAllowed(docKey: string, before: unknown, after: unknown, may: Record<SignedPart, boolean>): boolean {
  const p = SIGNED_PARTS[docKey];
  if (!p || !may[p.part]) return false;
  const a = (before ?? {}) as Record<string, unknown>;
  const b = (after ?? {}) as Record<string, unknown>;
  if ([...new Set([...Object.keys(a), ...Object.keys(b)])].some((k) => !p.keys.includes(k) && !eq(a[k], b[k]))) return false;
  // A reason whose effect stands in a GSTR-9 table goes only by its Undo, on an open working.
  return docKey !== 'justifications' || eq(appliedEffects(a), appliedEffects(b));
}

// ───────────────────────── What was changed since ─────────────────────────

const HSN_TABLES = ['t17', 't18'] as const;
export type HsnTable = (typeof HSN_TABLES)[number];

export interface SignedEdits {
  /** HSN rows whose code, value or tax reads otherwise than at the sign-off. */
  hsn: HsnChange[];
  /** Differences whose reason was written, changed or cleared. */
  reasons: number;
  setOffsAdded: number;
  setOffsRemoved: number;
  last: { by: string | null; at: string } | null;
}

export interface HsnChange {
  table: HsnTable;
  hsn: string;
  rate: number | null;
  was: { taxable: number; tax: number; qty: number } | null;
  now: { taxable: number; tax: number; qty: number } | null;
}

type HsnRows = Record<HsnTable, HsnRow[]>;

/** The HSN rows as they stood before these log entries (every one after a moment), worked back from the rows now. */
export function hsnBefore(now: HsnRows, entries: ChangeLogEntry[]): HsnRows {
  const out: HsnRows = { t17: [...(now.t17 ?? [])], t18: [...(now.t18 ?? [])] };
  [...entries].sort((a, b) => b.id - a.id).forEach((e) => {
    const table = e.path[0] as HsnTable;
    if (e.docKey !== 'gstr9' || !HSN_TABLES.includes(table)) return;
    if (e.path.length === 1) { out[table] = Array.isArray(e.oldValue) ? (e.oldValue as HsnRow[]) : []; return; }
    const id = e.path[1].replace(/^#/, '');
    if (e.path.length === 2) {
      out[table] = out[table].filter((r) => r.id !== id);
      if (e.oldValue && typeof e.oldValue === 'object') out[table].push(e.oldValue as HsnRow);
      return;
    }
    if (e.path[2] === 'portal') return;
    out[table] = out[table].map((r) => (r.id === id ? { ...r, [e.path[2]]: e.oldValue } : r));
  });
  return out;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** Table 17 / 18 compared by HSN and rate, so rows imported again with the same figures are no change. */
export function hsnChanges(before: HsnRows, after: HsnRows): HsnChange[] {
  return HSN_TABLES.flatMap((table) => {
    const sum = (rows: HsnRow[]) => {
      const m = new Map<string, { hsn: string; rate: number | null; taxable: number; tax: number; qty: number }>();
      (rows ?? []).forEach((r) => {
        const hsn = String(r.hsn ?? '').trim();
        const taxable = Number(r.taxable) || 0;
        const tax = (Number(r.igst) || 0) + (Number(r.cgst) || 0) + (Number(r.sgst) || 0) + (Number(r.cess) || 0);
        const qty = Number(r.qty) || 0;
        if (!hsn && !taxable && !tax && !qty) return; // a blank row says nothing
        const key = `${hsn}|${r.rate ?? ''}`;
        const s = m.get(key) ?? { hsn, rate: r.rate ?? null, taxable: 0, tax: 0, qty: 0 };
        s.taxable += taxable; s.tax += tax; s.qty += qty;
        m.set(key, s);
      });
      return m;
    };
    const a = sum(before[table]);
    const b = sum(after[table]);
    return [...new Set([...a.keys(), ...b.keys()])].sort().flatMap((k): HsnChange[] => {
      const x = a.get(k);
      const y = b.get(k);
      const fig = (s: typeof x) => (s ? { taxable: r2(s.taxable), tax: r2(s.tax), qty: r2(s.qty) } : null);
      const [was, now] = [fig(x), fig(y)];
      return eq(was, now) ? [] : [{ table, hsn: (y ?? x)!.hsn, rate: (y ?? x)!.rate, was, now }];
    });
  });
}

const LINE_OF_FIELD = Object.fromEntries(Object.entries(GSTR9C_LINKED_REASONS).map(([k, x]) => [x.field as string, k]));

/** HSN, reasons and set-offs changed by these entries (all of them after the sign-off). */
export function signedEditsOf(entries: ChangeLogEntry[], now: HsnRows): SignedEdits {
  const reasons = new Set<string>();
  let setOffsAdded = 0;
  let setOffsRemoved = 0;
  let last: ChangeLogEntry | null = null;
  entries.forEach((e) => {
    if (e.docKey === 'justifications' && e.path[0] === 'lines') {
      // The effect read from a remark is not a changed reason.
      if (e.path[2] === 'effect') return;
      reasons.add(e.path[1] ?? '');
    } else if (e.docKey === 'gstr9c' && LINE_OF_FIELD[e.path[0]]) reasons.add(LINE_OF_FIELD[e.path[0]]);
    else if (e.docKey === 'payables' && e.kind === 'setoff') {
      if (e.action === 'Removed set-off') setOffsRemoved += 1; else setOffsAdded += 1;
    } else if (!(e.docKey === 'gstr9' && (HSN_TABLES as readonly string[]).includes(e.path[0]))) return;
    if (!last || e.id > last.id) last = e;
  });
  const l = last as ChangeLogEntry | null;
  return { hsn: hsnChanges(hsnBefore(now, entries), now), reasons: reasons.size, setOffsAdded, setOffsRemoved, last: l ? { by: l.changedBy, at: l.changedAt } : null };
}

export const anySignedEdit = (e: SignedEdits): boolean => !!(e.hsn.length || e.reasons || e.setOffsAdded || e.setOffsRemoved);

/** "HSN: 2 rows · 3 reasons · 1 set-off removed". */
export function signedEditsWords(e: SignedEdits): string {
  const n = (c: number, one: string, many: string) => (c ? `${c} ${c === 1 ? one : many}` : '');
  return [
    n(e.hsn.length, 'HSN line', 'HSN lines'), n(e.reasons, 'reason', 'reasons'),
    n(e.setOffsRemoved, 'set-off removed', 'set-offs removed'), n(e.setOffsAdded, 'set-off recorded', 'set-offs recorded'),
  ].filter(Boolean).join(' · ');
}

/**
 * From when an HSN edit may be missing from the filed GSTR-9: the start (IST) of the day it was filed, as the portal
 * gives only the date; if it was locked that same day, the lock. A working locked again later says nothing about it.
 */
export function filedHsnSince(filedOn: string, lockedAt: string | null): string {
  const start = Date.parse(`${filedOn}T00:00:00+05:30`);
  const lock = lockedAt ? Date.parse(lockedAt) : NaN;
  return new Date(lock >= start && lock < start + 86_400_000 ? lock : start).toISOString();
}
