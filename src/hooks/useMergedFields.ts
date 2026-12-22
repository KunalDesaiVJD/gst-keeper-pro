// A few typed figures of one record, kept while the record is read again
// (src/lib/editMerge.ts, docs/LIVE_UPDATES.md): what the person has not
// touched follows the database, what they typed stays, and a figure both
// changed waits for a choice (EditConflicts) before Save.
import { useCallback, useMemo, useRef, useState } from 'react';
import { mergeCells, sameValue } from '@/lib/editMerge';
import type { EditConflict } from '@/components/live/EditConflicts';

type Fields = Record<string, string | number>;
interface State<T> { values: T; base: T; open: ReadonlySet<string> }

export function useMergedFields<T extends Fields>(empty: T) {
  const keys = useMemo(() => Object.keys(empty) as (keyof T & string)[], [empty]);
  const [state, setState] = useState<State<T>>({ values: empty, base: empty, open: new Set() });
  const ref = useRef(state);
  const put = useCallback((next: Partial<State<T>>) => { ref.current = { ...ref.current, ...next }; setState(ref.current); }, []);

  const set = useCallback((next: Partial<T>) => put({ values: { ...ref.current.values, ...next } }), [put]);
  /** The record as the database holds it now. `fresh`: another record, or typing given up. */
  const receive = useCallback((theirs: T, fresh = false): { changed: boolean; conflicts: boolean } => {
    const { values, base, open } = ref.current;
    if (fresh) { put({ values: theirs, base: theirs, open: new Set() }); return { changed: false, conflicts: false }; }
    const m = mergeCells(base, values, theirs, keys, open);
    put({ values: m.values, base: theirs, open: m.conflicts });
    return { changed: keys.some((k) => !sameValue(theirs[k], base[k])), conflicts: m.conflicts.size > 0 };
  }, [keys, put]);
  const settle = useCallback((mine: boolean) => {
    const { values, base, open } = ref.current;
    const theirs = Object.fromEntries([...open].map((k) => [k, base[k]])) as Partial<T>;
    put({ values: mine ? values : { ...values, ...theirs }, open: new Set() });
  }, [put]);
  const waiting = useCallback(() => ref.current.open.size > 0, []);

  /** For <EditConflicts>: one entry holding every figure waiting for a choice. */
  const conflicts = (title: string, labels: Record<keyof T & string, string>): EditConflict[] => (state.open.size
    ? [{ key: 'fields', title, fields: keys.filter((k) => state.open.has(k)).map((k) => ({ label: labels[k], mine: String(state.values[k]), theirs: String(state.base[k]) })) }]
    : []);
  const dirty = keys.some((k) => !sameValue(state.values[k], state.base[k]));
  return { values: state.values, base: state.base, dirty, set, receive, settle, waiting, conflicts };
}
