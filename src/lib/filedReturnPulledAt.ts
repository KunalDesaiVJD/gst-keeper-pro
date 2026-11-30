// When a gst_filed_returns row was last pulled: `pulled_at` (the last pull that
// brought figures, 30 Nov 2026), else `updated_at` on a row from before the
// column (or any write since, a failed re-pull's status included). A report
// that prints or judges a pull time reads it through here.
//
// Selected defensively: on a database where `pulled_at` is not there yet the
// read is made again without it (once; later reads leave it out), so a report
// never fails over the stamp.
import type { PostgrestError } from '@supabase/supabase-js';

let pulledAtMissing = false;

const isMissingColumn = (e: PostgrestError | null): boolean =>
  !!e && /pulled_at/.test(`${e.message ?? ''} ${e.details ?? ''} ${e.hint ?? ''}`) && (e.code === '42703' || e.code === 'PGRST204' || /does not exist|could not find/i.test(e.message ?? ''));

/**
 * Run a gst_filed_returns read with `pulled_at` added to `cols` (which must
 * name `updated_at`), and again without it where the column is missing.
 */
export async function selectWithPulledAt<R>(
  cols: string,
  run: (cols: string) => PromiseLike<{ data: unknown; error: PostgrestError | null }>,
): Promise<{ data: R[] | null; error: PostgrestError | null }> {
  if (!pulledAtMissing) {
    const res = await run(`${cols}, pulled_at`);
    if (!isMissingColumn(res.error)) return res as { data: R[] | null; error: PostgrestError | null };
    pulledAtMissing = true;
  }
  return (await run(cols)) as { data: R[] | null; error: PostgrestError | null };
}

/** The row's last pull: pulled_at, else updated_at. */
export const pulledAtOf = (r: { pulled_at?: string | null; updated_at?: string | null } | null | undefined): string | null =>
  r?.pulled_at ?? r?.updated_at ?? null;
