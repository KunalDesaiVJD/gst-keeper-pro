// GSTR-9 / 9C is filed only once its working is Reviewed & locked (the firm,
// 30 Dec 2026; docs/GSTR9_9C_WORKINGS.md §61). Pure: the reads and writes are
// filingLockApi.ts, checked by scripts/verify-annual-filing-lock.mjs.

/** The first year the rule covers (as annual_lock_rule_applies in the database). */
export const LOCK_RULE_FROM = '2025-26';
export const lockRuleApplies = (financialYear: string): boolean => /^\d{4}-\d{2}$/.test(financialYear) && financialYear >= LOCK_RULE_FROM;

/** without_lock = filed on a day the working was never locked; open_after_filing = it was locked, and is open now. */
export type LockMarkKind = 'without_lock' | 'open_after_filing';
export interface LockMark {
  mark: LockMarkKind;
  /** An exception was given for that day: who by, and why. */
  exception: { by: string | null; reason: string } | null;
}

export const lockMarkLabel = (m: LockMark): string =>
  m.mark === 'open_after_filing' ? 'Open after filing' : m.exception ? 'Filed by exception' : 'Filed without lock';
export const lockMarkTone = (m: LockMark): 'bad' | 'warn' => (m.mark === 'without_lock' && !m.exception ? 'bad' : 'warn');
export const lockMarkDetail = (m: LockMark): string =>
  m.mark === 'open_after_filing'
    ? 'The working was locked when this was filed and is open now: lock it again, so it stays the one that was filed'
    : m.exception
      ? `Filed before the lock by an exception${m.exception.by ? ` ${m.exception.by} gave` : ''}: ${m.exception.reason}`
      : 'Filed on a day the working was not reviewed and locked';

/** An exception as stored: live until valid_until unless taken back. */
export interface FilingException {
  id: number;
  source: 'duty' | 'warning';
  reason: string;
  given_by_name: string | null;
  given_at: string;
  valid_until: string;
  revoked_at: string | null;
}
export const liveException = (list: FilingException[], now: number = Date.now()): FilingException | null =>
  list.filter((x) => !x.revoked_at && Date.parse(x.valid_until) > now).sort((a, b) => Date.parse(b.given_at) - Date.parse(a.given_at))[0] ?? null;

/** Why a file meant for the portal is held; null = it may be made. */
export const filingHold = (financialYear: string, locked: boolean, exception: FilingException | null): string | null =>
  !lockRuleApplies(financialYear) || locked || exception
    ? null
    : 'The working is not reviewed and locked yet. The GSTR-9C JSON for the portal opens once it is locked, or once an exception is given in Sign-off & lock.';

/** Printed after the stage on a paper of an unlocked working, so a draft is never taken for the return. */
export const DRAFT_NOT_FOR_FILING = 'NOT LOCKED, not for filing';
export const paperStatus = (status: string, financialYear: string, locked: boolean): string =>
  locked || !lockRuleApplies(financialYear) ? status : `${status} (${DRAFT_NOT_FOR_FILING})`;
