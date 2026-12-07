// GSTR-9 Table 12: which rule a working's untyped Table 12 follows.
//
// From 7 Dec 2026 Table 12 is typed: it is the ITC of the FY actually reversed in the next
// FY's GSTR-3B (Table 4B, up to the s.16(4) cut-off), a fact read from those returns. Before,
// an untyped Table 12 was computed MAX(7J − books, 0). A working reviewed and locked before
// the change keeps the old rule, so its figures (and its payables at lock) never move; once
// it is unlocked, it follows the new rule like every other working.
// docs/GSTR9_9C_WORKINGS.md §6 position 9.

/** When the typed rule took effect: workings locked before it keep the computed Table 12. */
export const T12_TYPED_FROM = '2026-12-07T13:30:00Z';

export function t12LegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(T12_TYPED_FROM).getTime();
}
