// Rule 42: which credit base a working's T follows.
//
// From 11 Dec 2026 T is the credit actually credited to the ledger for the period (rule 42(1)(a) and (d)):
// the GSTR-3B 4A total (imports, RCM 4A(2)/4A(3), ISD and all other ITC, reclaims included in 4A(5))
// less the period's 4B(2) reversals (Rules 37 / 37A, s.16(2)(b)/(c): credit that is not on the ledger
// until reclaimed), less the capital goods credit (Rule 43's). Untyped T3 defaults to the 4B(1) left
// after the Rule 42 / 43 and builder reversals (s.17(5) credit is reported in 4A and reversed in 4B(1),
// Circular 170/02/2022). Before, T was the 4A total with no 4B(2) taken off and T3 came only from the
// Purchases tags. A working reviewed and locked before the change keeps the old base, so its 7C and
// payables never move; once unlocked it follows the new base. docs/GSTR9_9C_WORKINGS.md §6 position 39.

/** When the net-credit base took effect: workings locked before it keep the 4A total base. */
export const R42_NET_BASE_FROM = '2026-12-11T13:30:00Z';

export function r42BaseLegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(R42_NET_BASE_FROM).getTime();
}
