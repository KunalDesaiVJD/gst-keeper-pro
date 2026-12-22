// Forms on a live screen (docs/LIVE_UPDATES.md): the record a person is
// editing can be saved by someone else meanwhile. What they have typed is
// never replaced, and a save never writes over the newer change:
//  - mergeForm: what this person has not touched follows the other's save;
//    what both changed is kept as typed and named as a clash;
//  - useLiveForm: that merge around a form's state, with the choice shown by
//    <ChangedElsewhere /> (src/components/live/ChangedElsewhere.tsx);
//  - guardedUpdate: writes the changed columns only, and only while the row
//    still holds in those columns what the screen loaded.
import { useCallback, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';

const plain = (v: unknown): unknown => (v instanceof Set ? [...v].map(String).sort() : v ?? null);
/** Equal by content (undefined and null alike; sets whatever their order). */
export const sameValue = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(plain(a)) === JSON.stringify(plain(b));

/** Theirs, plus what this person ticked and less what they unticked: ticks never clash. */
export function mergeSet<V>(base: ReadonlySet<V>, mine: ReadonlySet<V>, theirs: ReadonlySet<V>): Set<V> {
  const out = new Set(theirs);
  mine.forEach((v) => { if (!base.has(v)) out.add(v); });
  base.forEach((v) => { if (!mine.has(v)) out.delete(v); });
  return out;
}

export interface MergedForm<T> { form: T; clashes: (keyof T)[] }

/** The three-way merge of a form: base as loaded, mine as typed, theirs as saved now. */
export function mergeForm<T extends object>(base: T, mine: T, theirs: T): MergedForm<T> {
  const form = { ...mine };
  const clashes: (keyof T)[] = [];
  for (const k of Object.keys(theirs) as (keyof T)[]) {
    const b = base[k], m = mine[k], t = theirs[k];
    if (b instanceof Set && m instanceof Set && t instanceof Set) { form[k] = mergeSet(b, m, t) as T[keyof T]; continue; }
    if (sameValue(m, t)) continue;
    if (sameValue(m, b)) form[k] = t;
    else if (!sameValue(t, b)) clashes.push(k);
  }
  return { form, clashes };
}

export interface FormClash<T> { who: string | null; latest: T; fields: (keyof T)[] }

export interface LiveForm<T> {
  /** The form as loaded (or last saved): call it whenever the form is filled from the database or emptied (null). */
  loaded: (t: T | null) => void;
  /** The same record as saved now: merged into the form. True when the form changed or clashes. */
  arrived: (t: T, who: string | null) => boolean;
  /** As arrived, for a save that sends the whole record: the merged form to send, or null when a choice is needed first. */
  mergeNow: (t: T, who?: string | null) => T | null;
  /** Set while the other person and this one changed the same thing: a save must wait for the choice. */
  clash: FormClash<T> | null;
  takeLatest: () => void;
  keepMine: () => void;
  isDirty: () => boolean;
}

export function useLiveForm<T extends object>(form: T | null, setForm: (f: T) => void): LiveForm<T> {
  const formRef = useRef(form);
  formRef.current = form;
  const setRef = useRef(setForm);
  setRef.current = setForm;
  const base = useRef<T | null>(null);
  const [clash, setClashState] = useState<FormClash<T> | null>(null);
  const clashRef = useRef<FormClash<T> | null>(null);
  const setClash = useCallback((c: FormClash<T> | null) => { clashRef.current = c; setClashState(c); }, []);

  const loaded = useCallback((t: T | null) => { base.current = t; setClash(null); }, [setClash]);
  const arrived = useCallback((t: T, who: string | null): boolean => {
    const b = base.current, mine = formRef.current;
    if (!b || !mine) return false;
    const m = mergeForm(b, mine, t);
    const moved = !sameForm(m.form, mine);
    if (moved) { formRef.current = m.form; setRef.current(m.form); }
    if (m.clashes.length) {
      // What clashes stays "as loaded" until the person chooses.
      const nb = { ...t };
      m.clashes.forEach((k) => { nb[k] = b[k]; });
      base.current = nb;
      setClash({ who, latest: t, fields: m.clashes });
      return true;
    }
    base.current = t;
    setClash(null);
    return moved;
  }, [setClash]);
  const mergeNow = useCallback((t: T, who: string | null = null): T | null => {
    arrived(t, who);
    return clashRef.current ? null : formRef.current;
  }, [arrived]);
  const takeLatest = useCallback(() => {
    const c = clashRef.current, mine = formRef.current;
    if (!c || !mine) return;
    // Only what clashes is given up; the rest of what was typed stays.
    const next = { ...mine };
    c.fields.forEach((k) => { next[k] = c.latest[k]; });
    base.current = c.latest;
    formRef.current = next;
    setRef.current(next);
    setClash(null);
  }, [setClash]);
  const keepMine = useCallback(() => {
    if (clashRef.current) base.current = clashRef.current.latest;
    setClash(null);
  }, [setClash]);
  const isDirty = useCallback(() => !!base.current && !!formRef.current && !sameForm(base.current, formRef.current), []);
  return { loaded, arrived, mergeNow, clash, takeLatest, keepMine, isDirty };
}

const sameForm = <T extends object>(a: T, b: T): boolean =>
  (Object.keys({ ...a, ...b }) as (keyof T)[]).every((k) => sameValue(a[k], b[k]));

/** The columns of `next` that differ from the row as loaded. */
export function changedColumns<T extends object>(loaded: object, next: T): Partial<T> {
  const row = loaded as Record<string, unknown>;
  const out: Partial<T> = {};
  (Object.keys(next) as (keyof T & string)[]).forEach((k) => { if (!sameValue(row[k], next[k])) out[k] = next[k]; });
  return out;
}

type Filterable = { eq: (c: string, v: unknown) => Filterable; is: (c: string, v: null) => Filterable };

/** Adds "and the row still holds these values" to a query (null by IS NULL, a list as an array literal). */
export function whileHolding<Q>(q: Q, held: Record<string, unknown>): Q {
  let out = q as unknown as Filterable;
  for (const [k, v] of Object.entries(held)) {
    if (v === null || v === undefined) out = out.is(k, null);
    else if (Array.isArray(v)) out = out.eq(k, `{${v.map((x) => `"${String(x).replace(/(["\\])/g, '\\$1')}"`).join(',')}}`);
    else if (typeof v === 'object') out = out.eq(k, JSON.stringify(v));
    else out = out.eq(k, v);
  }
  return out as unknown as Q;
}

/**
 * Writes `patch` on the one row `key` names, only while the row holds in the
 * patched columns what `loaded` holds. False: someone changed one of them (or
 * the row is gone), and nothing was written. Throws the database's error.
 * `extra` is written along (stamps) and not compared; `alsoHold` names more
 * columns that must still hold what was loaded (figures derived together).
 */
export async function guardedUpdate(
  table: string, key: Record<string, string>, patch: object, loaded: object, extra: Record<string, unknown> = {},
  alsoHold: readonly string[] = [],
): Promise<boolean> {
  const cols = Object.keys(patch);
  if (!cols.length && !Object.keys(extra).length) return true;
  const row = loaded as Record<string, unknown>;
  const held = Object.fromEntries([...cols, ...alsoHold].map((c) => [c, row[c] ?? null]));
  const q = supabase.from(table as never).update({ ...patch, ...extra } as never);
  const { data, error } = await whileHolding(q as never as ReturnType<typeof q.eq>, { ...key, ...held }).select(Object.keys(key)[0]);
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** What a refused save says. */
export const changedElsewhereMsg = (what: string) =>
  `Nothing was saved: ${what} was changed by someone else since this screen loaded it. The latest is shown now; check it and save again.`;

/**
 * Whether a read brought anything new: `const isNew = useReadChange()`, then
 * `isNew(rows)` after each read. Changes to tables without a client reach every
 * screen of that kind, so a quiet refresh that found nothing new for this
 * client or project changes nothing on screen and says nothing.
 */
export function useReadChange(): (read: unknown) => boolean {
  const last = useRef<string | null>(null);
  return useCallback((read: unknown) => {
    const now = JSON.stringify(read) ?? '';
    const moved = now !== last.current;
    last.current = now;
    return moved;
  }, []);
}

/**
 * `const [{ data: a }, { data: b }] = allOk(await Promise.all([...]))`: throws
 * the first read that failed, so a screen never shows half a set of figures
 * and a live refresh is tried again.
 */
export function allOk<T extends readonly unknown[]>(results: T): T {
  for (const r of results) {
    const error = r && typeof r === 'object' ? (r as { error?: unknown }).error : null;
    if (error) throw error;
  }
  return results;
}

const flat = (_k: string, v: unknown) => (v instanceof Set ? [...v] : v instanceof Map ? [...v] : v);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Setters = Record<string, (v: any) => void>;
export interface QuietLoad<S> {
  /** The screen's own setters, held back until done(). */
  S: S;
  /** Whether this is still the latest load. */
  isCurrent: () => boolean;
  /** Puts everything read on screen in one step. False when overtaken, or (quiet) when nothing is new. */
  done: () => boolean;
}

/**
 * For a screen whose load sets many states over several reads:
 * `const q = begin({ setUnits, setGroups }, quiet)`, then `q.S.setUnits(rows)`
 * as before, and `q.done()` at the end. Nothing is shown half read, a load
 * overtaken by a later one (another project) shows nothing, and a quiet one
 * that found nothing new leaves the screen alone.
 */
export function useQuietLoad(): <S extends Setters>(setters: S, quiet: boolean) => QuietLoad<S> {
  const seq = useRef(0);
  const last = useRef<string | null>(null);
  return useCallback(<S extends Setters>(setters: S, quiet: boolean): QuietLoad<S> => {
    const mine = ++seq.current;
    const held: [string, unknown][] = [];
    const S = Object.fromEntries(Object.keys(setters).map((k) => [k, (v: unknown) => { held.push([k, v]); }])) as unknown as S;
    const isCurrent = () => mine === seq.current;
    return {
      S,
      isCurrent,
      done: () => {
        if (!isCurrent()) return false;
        const now = JSON.stringify(held, flat);
        const moved = now !== last.current;
        last.current = now;
        if (quiet && !moved) return false;
        held.forEach(([k, v]) => setters[k](v));
        return moved;
      },
    };
  }, []);
}

/** The list as read now, each unchanged row keeping the object it had, so nothing hanging on a row starts again. */
export function keepRows<R extends { id: string }>(was: R[] | null, now: R[]): R[] {
  if (!was) return now;
  const byId = new Map(was.map((r) => [r.id, r]));
  const next = now.map((r) => { const old = byId.get(r.id); return old && sameValue(old, r) ? old : r; });
  return next.length === was.length && next.every((r, i) => r === was[i]) ? was : next;
}
