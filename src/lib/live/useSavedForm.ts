import { useCallback, useEffect, useRef, useState } from 'react';
import { sameValue, useLiveForm, type FormClash } from '@/lib/liveForm';

export interface SavedForm<T> {
  /** The form; null until the row is first read. */
  draft: T | null;
  set: <K extends keyof T>(k: K, v: T[K]) => void;
  changed: boolean;
  /** Both changed the same field: a save waits for the choice (<ChangedElsewhere />). */
  clash: FormClash<T> | null;
  takeLatest: () => void;
  keepMine: () => void;
  /** Back to what is saved. */
  undo: () => void;
  /** After a save from here: what was sent is what is saved (the database may tidy its words), so its reading back is no clash. */
  markSaved: () => void;
}

/**
 * A form over one saved row that a query keeps current: untouched fields
 * follow the row, typed ones stay (src/lib/liveForm.ts). `saved` is the row as
 * last read; compare a save with it (saveIfUnchanged).
 */
export function useSavedForm<T extends object>(saved: T | null, who: string | null = null): SavedForm<T> {
  const [draft, setDraft] = useState<T | null>(saved);
  const live = useLiveForm<T>(draft, setDraft as (f: T) => void);
  const started = useRef(false);
  const stamp = saved ? JSON.stringify(saved) : '';
  useEffect(() => {
    if (!saved) return;
    if (!started.current) { started.current = true; setDraft(saved); live.loaded(saved); } else live.arrived(saved, who);
  }, [stamp]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = useCallback(<K extends keyof T>(k: K, v: T[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d)), []);
  const undo = () => { setDraft(saved); live.loaded(saved); };
  const markSaved = () => { if (draft) live.loaded(draft); };
  return {
    draft, set, undo, markSaved,
    changed: !!draft && !!saved && !sameValue(draft, saved),
    clash: live.clash, takeLatest: live.takeLatest, keepMine: live.keepMine,
  };
}
