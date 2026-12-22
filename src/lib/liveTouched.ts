import type { LiveEvent } from '@/lib/live/useLive';
import type { LiveTable } from '@/lib/live/tables';

/** Whether a live event asks a screen to read these tables again (a reset asks for everything). */
export const touched = (e: LiveEvent, ...tables: LiveTable[]): boolean =>
  e.reset || e.changes.some((c) => (tables as string[]).includes(c.table));

/** The event narrowed to these tables, so a note names only who changed them. */
export const only = (e: LiveEvent, ...tables: LiveTable[]): LiveEvent =>
  ({ ...e, changes: e.changes.filter((c) => (tables as string[]).includes(c.table)) });
