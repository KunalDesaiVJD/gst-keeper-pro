import { supabase } from '@/integrations/supabase/client';
import { sameValue } from '@/lib/liveForm';

/** Someone else changed the same fields after the form read them; nothing was written. */
export class ChangedMeanwhile extends Error {
  constructor(readonly fields: string[], readonly now: Record<string, unknown>, readonly by: string | null) {
    super(`${by ?? 'Someone'} changed this while you were editing it. Nothing was saved: keep yours or load theirs.`);
    this.name = 'ChangedMeanwhile';
  }
}

export interface GuardOptions {
  /** Written with the change, never compared (who saved it). */
  also?: Record<string, unknown>;
  /** The person chose to keep theirs over the other change. */
  force?: boolean;
  /** The column naming who saved the row last. */
  byColumn?: string;
  /** Has updated_at, set at every write. */
  stamped?: boolean;
  /** The row as the form holds it (times as HH:MM, numbers as numbers). */
  norm?: (row: Record<string, unknown>) => Record<string, unknown>;
}

const isTime = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:/.test(v);
const agree = (a: unknown, b: unknown) => sameValue(a, b)
  || (isTime(a) && isTime(b) && Date.parse(a) === Date.parse(b))
  || (typeof a === 'number' !== (typeof b === 'number') && a !== null && b !== null && a !== undefined && b !== undefined && a !== '' && b !== '' && Number(a) === Number(b));

/**
 * Writes only the fields the form changed, and only while the row still holds
 * what the form loaded in them (docs/LIVE_UPDATES.md). Returns the fields
 * written; throws ChangedMeanwhile when someone else changed one of them.
 */
export async function saveIfUnchanged(
  table: string, column: string, value: string | boolean,
  loaded: Record<string, unknown>, next: Record<string, unknown>, opts: GuardOptions = {},
): Promise<string[]> {
  const changed = Object.keys(next).filter((k) => next[k] !== undefined && !agree(next[k], loaded[k]));
  if (!changed.length) return [];
  const cols = [...changed, ...(opts.stamped ? ['updated_at'] : []), ...(opts.byColumn ? [opts.byColumn] : [])];
  for (let i = 0; i < 4; i++) {
    const read = await supabase.from(table as never).select([...new Set(cols)].join(', ')).eq(column, value as never).maybeSingle() as unknown as { data: unknown; error: { message: string } | null };
    if (read.error) throw new Error(read.error.message);
    if (!read.data) throw new Error('This is no longer on record: someone removed it meanwhile.');
    const raw = read.data as Record<string, unknown>;
    const now = opts.norm ? opts.norm(raw) : raw;
    const lost = changed.filter((k) => !agree(now[k], loaded[k]) && !agree(now[k], next[k]));
    if (lost.length && !opts.force) {
      throw new ChangedMeanwhile(lost, Object.fromEntries(lost.map((k) => [k, now[k]])), opts.byColumn && typeof raw[opts.byColumn] === 'string' ? raw[opts.byColumn] as string : null);
    }
    let q = supabase.from(table as never)
      .update({ ...Object.fromEntries(changed.map((k) => [k, next[k]])), ...opts.also } as never).eq(column, value as never);
    if (opts.stamped) q = q.eq('updated_at', raw.updated_at as never);
    else {
      // No stamp to hold on to: the short fields themselves, as just read.
      for (const k of changed) {
        const v = raw[k];
        if (v === null || v === undefined) q = q.is(k, null);
        else if (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 300)) q = q.eq(k, v as never);
      }
    }
    const { data, error } = await q.select(column);
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    if ((data as unknown[] | null)?.length) return changed;
    // The row changed between the read and the write: look at it again.
  }
  throw new Error('This is being changed by someone else just now. Try again in a moment.');
}
