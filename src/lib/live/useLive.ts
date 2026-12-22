import { useEffect, useRef } from 'react';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { toast } from 'sonner';
import { liveStore } from './liveClient';
import type { LiveChange, LiveEvent, LiveInterest } from './liveStore';
import type { LiveTable } from './tables';

export type { LiveChange, LiveEvent } from './liveStore';

export interface UseLiveOptions extends Omit<LiveInterest, 'tables'> { enabled?: boolean }

/**
 * Calls onChange when another person (or another tab) changes one of the
 * tables, for the client and period given. The handler reads the screen's
 * data again, quietly (no spinner), and must never replace unsaved typing.
 * It may throw: it is tried again. The latest handler is always the one used.
 */
export function useLiveChanges(tables: readonly LiveTable[], opts: UseLiveOptions, onChange: (e: LiveEvent) => unknown): void {
  const ref = useRef({ tables, opts, onChange });
  ref.current = { tables, opts, onChange };
  const enabled = opts.enabled !== false;
  useEffect(() => {
    if (!enabled) return;
    return liveStore.subscribe(
      () => ({ ...ref.current.opts, tables: ref.current.tables }),
      (e) => ref.current.onChange(e),
    );
  }, [enabled]);
}

/** For screens on React Query: reads the given queries again (those on screen now, the others when next opened). */
export function useLiveQueries(tables: readonly LiveTable[], keys: readonly QueryKey[], opts: UseLiveOptions = {}): void {
  const qc = useQueryClient();
  useLiveChanges(tables, opts, async () => {
    await Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey })));
  });
}

/** "Harsh", "Harsh and Akshat", "Harsh and 2 others"; null when nobody is named. */
export function whoChanged(changes: readonly LiveChange[]): string | null {
  const names = [...new Set(changes.map((c) => c.by).filter((b): b is string => !!b))];
  if (!names.length) return null;
  if (names.length <= 2) return names.join(' and ');
  return `${names[0]} and ${names.length - 1} others`;
}

/** The one note a working screen shows after it refreshed by itself (replaced, never stacked). */
export function noteLiveUpdate(e: LiveEvent, what: string): void {
  if (e.reset) return;
  const who = whoChanged(e.changes);
  toast.info(who ? `${what} updated by ${who}` : `${what} updated`, { id: 'gst-live-note', duration: 4_000 });
}
