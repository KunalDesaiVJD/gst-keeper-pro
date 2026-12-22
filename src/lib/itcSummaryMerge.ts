// ITC Summary: what is typed here and what another person saved meanwhile
// (docs/LIVE_UPDATES.md). Pure, checked by scripts/verify-edit-merge.mjs.
//
// Only the figures staff type can be "unsaved": a row's auto-linked and
// calculated figures come from 2B, RCM and the client's scheme, so they are
// neither merged nor compared; they stay as the screen's own links set them.
// Every row's reason is typed. Row 4D(1.2) is both: the link proposes the
// Expense out total and staff may type over it, so its base is the proposed
// figure, and someone's save moves it only when that save changed it.
import { mergeCells, sameValue } from '@/lib/editMerge';
import { with4D1Total } from '@/lib/itc4D';

export type ItcSection = 'section4A' | 'section4B' | 'section4D';
export const ITC_SECTIONS: readonly ItcSection[] = ['section4A', 'section4B', 'section4D'];
export const ITC_HEADS = ['igst', 'cgst', 'sgst'] as const;
const FIELDS = [...ITC_HEADS, 'reasons'] as const;

export interface ItcMergeRow {
  srNo: string; particular: string; igst: number; cgst: number; sgst: number;
  isHeader?: boolean; isAutoLinked?: boolean; reasons?: string;
}
export type ItcDoc<R extends ItcMergeRow = ItcMergeRow> = Record<ItcSection, R[]>;
/** computed4B: a No-ITC builder, whose whole 4(B) is worked out. */
export interface ItcMergeOpts { computed4B: boolean }

/** Whether a row's figures are typed by staff on this screen. */
export const isTypedRow = (sec: ItcSection, row: ItcMergeRow, o: ItcMergeOpts): boolean =>
  !row.isHeader && !row.isAutoLinked && !(o.computed4B && sec === 'section4B');
const fieldsOf = (sec: ItcSection, row: ItcMergeRow, o: ItcMergeOpts) => (isTypedRow(sec, row, o) ? FIELDS : (['reasons'] as const));

export interface ItcMerge<R extends ItcMergeRow> {
  data: ItcDoc<R>;
  base: ItcDoc<R>;
  /** "<section>|<row>|<field>" of each value both changed. */
  conflicts: Set<string>;
  /** The database holds other typed figures or reasons than when last read. */
  changed: boolean;
}

/**
 * base: the screen without its unsaved typing; mine: the screen; theirs: the
 * saved summary read now; saved: the saved summary as read before.
 */
export function mergeItc<R extends ItcMergeRow>(
  a: { base: ItcDoc<R>; mine: ItcDoc<R>; theirs: ItcDoc<R>; saved: ItcDoc<R>; open: ReadonlySet<string> }, o: ItcMergeOpts,
): ItcMerge<R> {
  const data = {} as ItcDoc<R>;
  const base = {} as ItcDoc<R>;
  const conflicts = new Set<string>();
  let changed = false;
  for (const sec of ITC_SECTIONS) {
    const rows: R[] = [];
    const bases: R[] = [];
    a.mine[sec].forEach((m, i) => {
      const t = a.theirs[sec][i];
      const p = a.saved[sec][i] ?? t;
      const b = a.base[sec][i] ?? m;
      if (!t) { rows.push(m); bases.push(b); return; }
      const fields = fieldsOf(sec, m, o);
      if (fields.some((f) => !sameValue(t[f], p[f]))) changed = true;
      // Auto figures as this screen has them; typed ones as saved.
      const seen = { ...m } as R;
      for (const f of fields) {
        const proposed = sec === 'section4D' && m.srNo === '1.2' && f !== 'reasons' && sameValue(t[f], p[f]);
        Object.assign(seen, { [f]: proposed ? b[f] : t[f] });
      }
      const open = new Set([...a.open].filter((k) => k.startsWith(`${sec}|${i}|`)).map((k) => k.split('|')[2]));
      const r = mergeCells<ItcMergeRow>(b, m, seen, fields, open);
      rows.push(r.values as R);
      bases.push(seen);
      r.conflicts.forEach((f) => conflicts.add(`${sec}|${i}|${f}`));
    });
    data[sec] = sec === 'section4D' ? with4D1Total(rows) : rows;
    base[sec] = sec === 'section4D' ? with4D1Total(bases) : bases;
  }
  return { data, base, conflicts, changed };
}

/** Whether a row holds typing that is not saved yet. */
export const rowUnsaved = (sec: ItcSection, mine: ItcMergeRow | undefined, base: ItcMergeRow | undefined, o: ItcMergeOpts): boolean =>
  !!mine && !!base && fieldsOf(sec, mine, o).some((f) => !sameValue(mine[f], base[f]));

/** The rows waiting for a choice, with both values. */
export function itcConflictRows<R extends ItcMergeRow>(data: ItcDoc<R>, base: ItcDoc<R>, open: ReadonlySet<string>) {
  const out: { key: string; sec: ItcSection; row: R; fields: { field: (typeof FIELDS)[number]; mine: string | number; theirs: string | number }[] }[] = [];
  for (const sec of ITC_SECTIONS) {
    data[sec].forEach((row, i) => {
      const fields = FIELDS.filter((f) => open.has(`${sec}|${i}|${f}`))
        .map((field) => ({ field, mine: row[field] ?? '', theirs: base[sec][i]?.[field] ?? '' }));
      if (fields.length) out.push({ key: `${sec}|${i}`, sec, row, fields });
    });
  }
  return out;
}

/** The person took the other's values for one row (key "<section>|<row>"). */
export function takeItcRow<R extends ItcMergeRow>(data: ItcDoc<R>, base: ItcDoc<R>, open: ReadonlySet<string>, key: string): ItcDoc<R> {
  const [sec, n] = key.split('|') as [ItcSection, string];
  const i = Number(n);
  const rows = data[sec].map((row, k) => {
    if (k !== i) return row;
    const next = { ...row };
    for (const f of FIELDS) if (open.has(`${key}|${f}`)) Object.assign(next, { [f]: base[sec][i][f] });
    return next;
  });
  return { ...data, [sec]: sec === 'section4D' ? with4D1Total(rows) : rows };
}
