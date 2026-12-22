import { useCallback, useReducer, useRef } from 'react';

/**
 * What a dialog was opened on, kept while it stays open: the live value goes on
 * changing underneath (docs/LIVE_UPDATES.md), and a form started from it must
 * neither be refilled over the person's typing nor forget what it started from.
 * `key` says the form is open, and on what (an id); empty = closed, the live
 * value. The second value replaces what is held ("Load theirs").
 */
export function useHeld<T>(key: string | boolean | null | undefined, live: T): [T, (v: T) => void] {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const held = useRef<{ key: string | boolean | null; v: T }>({ key: null, v: live });
  if (!key) held.current = { key: null, v: live };
  else if (held.current.key !== key || held.current.v === null || held.current.v === undefined) held.current = { key, v: live };
  const replace = useCallback((v: T) => { held.current = { ...held.current, v }; redraw(); }, []);
  return [held.current.v, replace];
}
