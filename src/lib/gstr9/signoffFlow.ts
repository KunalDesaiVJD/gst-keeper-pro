// Allotment and the three-stage sign-off of an Annual Return working:
// allotted → Prepared → Verified → Reviewed & locked, by three different
// people. Pure; no I/O. The rules mirror the database
// (migration 20261011100000_annual_return_allotment_signoff.sql), which
// enforces them — here they decide what the screens offer and why not.
//
//   Prepare  — the allotted preparer (anyone on staff when none is allotted,
//              who then becomes the preparer); a GST manager / Firm Admin may
//              mark it for them. Never the allotted verifier or reviewer.
//   Verify   — the allotted verifier, or a GST manager / Firm Admin; never
//              the allotted reviewer, nor whoever prepared it (or is allotted
//              to) — except a GST manager / the Firm Admin, who may verify
//              their own preparation with a reason (the firm, 24 Nov 2026,
//              20261124120000); a third person still reviews & locks.
//   Review & lock — a GST manager or the Firm Admin who neither prepared nor
//              verified it. Only the Firm Admin may override that (no
//              verification, or one they signed), and only with a reason.
//   Unlock   — back to Verified; the Firm Admin, a GST manager or the
//              unlock-sheets permission, with a reason.
//
// Under review (Kunal, 14 Dec 2026; 20261219220000): once it is marked
// prepared nobody edits the working — preparer, verifier and managers alike —
// until a reviewer returns it for changes to a named person, who alone edits
// it and submits it again with a note of what changed. "Start review" claims
// the review; from then the signer can no longer withdraw. Duties, never
// roles: review_lock_annual, return_annual_working, allot_annual,
// override_annual_signoff, unlock_sheets.

import type { AllotSkip, AnnualReturnPeriod, PeriodStatus } from './store';

export type Stage = 'not_started' | 'preparing' | 'sent_back' | 'prepared' | 'verified' | 'locked';
export type Slot = 'preparer' | 'verifier' | 'reviewer';
export type Step = 'prepare' | 'verify' | 'review';
export type SignoffAction = 'prepare' | 'withdraw_prepared' | 'start_review' | 'verify' | 'withdraw_verified' | 'send_back';

export interface Person { id: string; name: string }
export interface Stamp { id: string | null; name: string; at: string; note: string | null; role: string | null }
export interface Override { kind: 'legacy' | 'skip_verify' | 'same_person'; by?: string; at?: string; reason: string }
export interface Returned { to: 'preparer' | 'verifier'; by: string; at: string; note: string | null; /** The named person it went to (follows a re-allotment). */ person: Person | null }
export interface Review { by: Person; at: string; step: 'verify' | 'lock' }
export interface SignoffChanges { sincePrepared: number; sinceVerified: number; lastAt: string | null; lastBy: string | null }

/** Everything the screens need about one working's allotment and sign-off. */
export interface SignoffState {
  /** signoff_rev — sent back with every sign-off; a stale one is refused. */
  rev: number;
  status: PeriodStatus;
  stage: Stage;
  /** Sheets saved (annual_return_docs rows). */
  sheets: number;
  lastSavedAt: string | null;
  preparer: Person | null;
  verifier: Person | null;
  reviewer: Person | null;
  preparerAllottedAt: string | null;
  allottedAt: string | null;
  allottedBy: string | null;
  prepared: Stamp | null;
  verified: Stamp | null;
  /** The review & lock. */
  locked: Stamp | null;
  returned: Returned | null;
  /** A review in progress (Start review), or null. */
  review: Review | null;
  overrides: Override[];
  changesAtVerify: number | null;
  changesAtLock: number | null;
  /** Figure changes since the latest sign-off (open, prepared workings only). */
  changes: SignoffChanges | null;
}

/** The user acting, as the sign-off rules see them. */
export interface SignoffActor {
  id: string;
  name: string;
  role: string;
  isStaff: boolean;
  /** Holds review_lock_annual: verifies any working, reviews & locks, withdraws or sends back others' sign-offs. */
  mayReview: boolean;
  /** Holds allot_annual: allots the preparer, verifier and reviewer; withdraws others' sign-offs before a review starts. */
  canAllot: boolean;
  /** Holds return_annual_working: returns a working under review to its preparer or verifier for changes. */
  mayReturn: boolean;
  /** Holds override_annual_signoff: locks past the three-person rule, with a reason. */
  mayOverride: boolean;
  /** Holds withdraw_annual_verification: withdraws or sends back a verification another person gave, with a reason. */
  mayWithdrawOthers: boolean;
  /** Holds edit_annual_prepared: edits a working after Mark prepared, the status left as it is (19 Dec 2026). */
  mayEditPrepared?: boolean;
  /** Holds edit_annual_verified: edits a working after Verify, the status left as it is (19 Dec 2026). */
  mayEditVerified?: boolean;
  canUnlock: boolean;
}

/** The period columns the sign-off reads (a period row, or annual_return_signoff_row). */
export type SignoffPeriod = Pick<AnnualReturnPeriod,
  | 'status' | 'signoff_rev' | 'locked_at' | 'locked_by'
  | 'prepared_by' | 'prepared_by_name' | 'prepared_at' | 'prepared_note'
  | 'verified_by' | 'verified_by_name' | 'verified_role' | 'verified_at' | 'verified_note'
  | 'reviewed_by' | 'reviewed_by_name' | 'reviewed_role' | 'reviewed_at' | 'review_note'
  | 'preparer_id' | 'preparer_name' | 'preparer_allotted_at' | 'verifier_id' | 'verifier_name' | 'reviewer_id' | 'reviewer_name'
  | 'allotted_at' | 'allotted_by_name'
  | 'returned_to' | 'returned_by_name' | 'returned_at' | 'returned_note'
  | 'returned_to_user_id' | 'returned_to_name'
  | 'review_started_by' | 'review_started_by_name' | 'review_started_at' | 'review_step'
  | 'signoff_overrides' | 'changes_at_verify' | 'changes_at_lock'>;

export const stageOf = (
  p: Pick<SignoffPeriod, 'status' | 'returned_at' | 'verified_at' | 'prepared_at'> | null | undefined,
  sheets: number,
): Stage => {
  if (p?.status === 'locked') return 'locked';
  if (p?.returned_at) return 'sent_back';
  if (p?.verified_at) return 'verified';
  if (p?.prepared_at) return 'prepared';
  if (p?.status === 'in_progress' || sheets > 0) return 'preparing';
  return 'not_started';
};

const person = (id: string | null | undefined, name: string | null | undefined): Person | null =>
  id ? { id, name: name || '—' } : null;

const stamp = (id: string | null | undefined, name: string | null | undefined, at: string | null | undefined, note?: string | null, role?: string | null): Stamp | null =>
  at && (name || id) ? { id: id ?? null, name: name || '—', at, note: note ?? null, role: role ?? null } : null;

const overridesOf = (v: unknown): Override[] =>
  Array.isArray(v) ? v.filter((o): o is Override => !!o && typeof o === 'object' && typeof (o as Override).reason === 'string') : [];

export function toSignoffState(
  p: Partial<SignoffPeriod> | null | undefined,
  extra: { sheets?: number; lastSavedAt?: string | null; changes?: SignoffChanges | null } = {},
): SignoffState {
  const sheets = extra.sheets ?? 0;
  const status: PeriodStatus = p?.status === 'locked' ? 'locked' : p?.status === 'in_progress' ? 'in_progress' : 'not_started';
  const returnedTo = p?.returned_to === 'verifier' ? 'verifier' : p?.returned_to === 'preparer' ? 'preparer' : null;
  return {
    rev: p?.signoff_rev ?? 0,
    status,
    stage: stageOf(p as SignoffPeriod | null, sheets),
    sheets,
    lastSavedAt: extra.lastSavedAt ?? null,
    preparer: person(p?.preparer_id, p?.preparer_name),
    verifier: person(p?.verifier_id, p?.verifier_name),
    reviewer: person(p?.reviewer_id, p?.reviewer_name),
    preparerAllottedAt: p?.preparer_allotted_at ?? null,
    allottedAt: p?.allotted_at ?? null,
    allottedBy: p?.allotted_by_name ?? null,
    prepared: stamp(p?.prepared_by, p?.prepared_by_name, p?.prepared_at, p?.prepared_note),
    verified: stamp(p?.verified_by, p?.verified_by_name, p?.verified_at, p?.verified_note, p?.verified_role),
    locked: status === 'locked'
      ? stamp(p?.reviewed_by, p?.reviewed_by_name ?? p?.locked_by, p?.reviewed_at ?? p?.locked_at, p?.review_note, p?.reviewed_role)
      : null,
    returned: returnedTo && p?.returned_at
      ? {
          to: returnedTo, by: p.returned_by_name || '—', at: p.returned_at, note: p.returned_note ?? null,
          person: returnedTo === 'verifier'
            ? person(p.verifier_id, p.verifier_name) ?? person(p.returned_to_user_id, p.returned_to_name)
            : person(p.preparer_id, p.preparer_name) ?? person(p.returned_to_user_id, p.returned_to_name),
        }
      : null,
    review: status !== 'locked' && p?.review_started_at && p.review_started_by && (p.review_step === 'verify' || p.review_step === 'lock')
      ? { by: { id: p.review_started_by, name: p.review_started_by_name || '—' }, at: p.review_started_at, step: p.review_step }
      : null,
    overrides: overridesOf(p?.signoff_overrides),
    changesAtVerify: p?.changes_at_verify ?? null,
    changesAtLock: p?.changes_at_lock ?? null,
    changes: status === 'locked' ? null : extra.changes ?? null,
  };
}

/** The step the working waits on (null once locked). */
export const currentStep = (s: SignoffState): Step | null => {
  switch (s.stage) {
    case 'locked': return null;
    case 'verified': return 'review';
    case 'prepared': return 'verify';
    case 'sent_back': return s.returned?.to === 'verifier' ? 'verify' : 'prepare';
    default: return 'prepare';
  }
};

export const SLOT_OF: Record<Step, Slot> = { prepare: 'preparer', verify: 'verifier', review: 'reviewer' };
export const STEP_OF: Record<Slot, Step> = { preparer: 'prepare', verifier: 'verify', reviewer: 'review' };

export type Owner =
  | { kind: 'person'; slot: Slot; person: Person }
  | { kind: 'managers'; slot: Slot }
  | { kind: 'unallotted' }
  | { kind: 'done' };

/** Who has the working now — every open working has exactly one answer. */
export const ownerOf = (s: SignoffState): Owner => {
  const step = currentStep(s);
  if (!step) return { kind: 'done' };
  const slot = SLOT_OF[step];
  const p = s[slot];
  if (p) return { kind: 'person', slot, person: p };
  return slot === 'preparer' ? { kind: 'unallotted' } : { kind: 'managers', slot };
};

export interface Can {
  ok: boolean;
  reason?: string;
  /** Lock: the Firm Admin may go ahead with a reason; withdraw_verified: another's verification, with a reason. */
  override?: string;
  /** After a return for changes: a note of what changed is required (10+ characters). */
  needsNote?: string;
}

/** The least a reason has to say (return for changes, a resubmission, unlock, override): as the database. */
export const MIN_REVIEW_NOTE = 10;

const yes: Can = { ok: true };
const no = (reason: string): Can => ({ ok: false, reason });

/** What `me` may do on this working, and in words why not. Mirrors the database's checks. */
export function can(s: SignoffState, me: SignoffActor, action: SignoffAction | 'allot' | 'lock' | 'unlock'): Can {
  if (!me.isStaff) return no('Only staff can do this.');
  const locked = s.stage === 'locked';
  if (action === 'unlock') {
    if (!locked) return no('It is not locked.');
    return me.canUnlock ? yes : no('Only the Firm Admin, a GST manager or a user with the unlock-sheets permission can unlock.');
  }
  if (locked) return no('It is reviewed and locked — unlock it first.');
  const isMe = (x: { id: string | null } | null | undefined) => !!x?.id && x.id === me.id;

  switch (action) {
    case 'allot':
      return me.canAllot ? yes : no('Allotting needs the duty Allot annual workings.');
    case 'prepare':
      if (s.verified) return no('It is verified — it can only come back by a return for changes.');
      if (s.prepared) return no('It is already submitted for verification.');
      if (!s.sheets) return no('Nothing has been saved in the working yet.');
      if (isMe(s.verifier)) return no('You are allotted to verify this — someone else must prepare it.');
      if (isMe(s.reviewer)) return no('You are allotted to review this — someone else must prepare it.');
      if (s.returned?.to === 'preparer') {
        if (s.returned.person && !isMe(s.returned.person)) return no(`It was returned to ${displayName(s.returned.person.name)} for changes; only they can submit it again.`);
        return { ok: true, needsNote: 'It was returned for changes — say what you changed.' };
      }
      // Anyone on the GST team may mark it prepared, also for the allotted preparer (DB: 20261124100000).
      return yes;
    case 'withdraw_prepared':
      if (!s.prepared || s.returned) return no('It is not marked prepared.');
      if (s.verified) return no('It is verified — it can only come back by a return for changes.');
      if (s.review) return no(`${displayName(s.review.by.name)} started reviewing it — ask them to return it for changes.`);
      return isMe(s.prepared) || me.canAllot ? yes : no(`Only ${displayName(s.prepared.name)} (who marked it prepared) or someone with the duty Allot annual workings can withdraw it.`);
    case 'start_review': {
      if (!s.prepared || s.returned) return no('It is not submitted for review.');
      const step = s.verified ? 'lock' : 'verify';
      if (s.review && s.review.step === step && isMe(s.review.by)) return no('You are already reviewing it.');
      if (step === 'lock') {
        if (!me.mayReview) return no('Reviewing and locking needs the duty Review & lock annual workings.');
      } else {
        if (isMe(s.reviewer)) return no('You are allotted to review it — someone else must verify it.');
        if ((isMe(s.prepared) || isMe(s.preparer)) && !me.mayReview) return no('You prepared it — someone else must review it.');
        if (!isMe(s.verifier) && !me.mayReview) {
          return no(s.verifier ? `Allotted to ${displayName(s.verifier.name)} to verify.` : 'No verifier is allotted — someone with the duty Review & lock annual workings reviews it.');
        }
      }
      return yes;
    }
    case 'verify':
      if (!s.prepared) return no('It has to be prepared first.');
      if (s.verified) return no('It is already verified.');
      if (isMe(s.reviewer)) return no('You are allotted to review it — someone else must verify it.');
      if (s.returned) {
        if (s.returned.person && !isMe(s.returned.person)) return no(`It was returned to ${displayName(s.returned.person.name)} for changes; only they can verify it again.`);
        if (isMe(s.prepared) || isMe(s.preparer)) return no('You prepared it — someone else must verify it.');
        return { ok: true, needsNote: 'It was returned for changes — say what you changed or checked.' };
      }
      if (isMe(s.prepared) || isMe(s.preparer)) {
        const self = isMe(s.prepared) ? 'You prepared it' : 'You are allotted to prepare it';
        // A GST manager / the Firm Admin may verify their own preparation, with a reason (DB: 20261124120000).
        return me.mayReview
          ? { ok: true, override: `${self}, so verifying it yourself needs a reason. A third person still reviews & locks.` }
          : no(`${self} — someone else must verify it.`);
      }
      if (isMe(s.verifier) || me.mayReview) return yes;
      return no(s.verifier
        ? `Allotted to ${displayName(s.verifier.name)} to verify.`
        : 'No verifier is allotted — a GST manager or the Firm Admin verifies it, or allots a verifier.');
    // 18 Dec 2026 (Kunal): a verified working changes only after the person who verified
    // withdraws it; anyone else needs the duty Withdraw another's verification and a reason (DB: 20261219200000).
    case 'withdraw_verified':
      if (!s.verified) return no('It is not verified.');
      if (s.review) return no(`${displayName(s.review.by.name)} started reviewing it — ask them to return it for changes.`);
      if (isMe(s.verified)) return yes;
      return me.mayWithdrawOthers
        ? { ok: true, override: `${displayName(s.verified.name)} verified it, so withdrawing their verification needs a reason.` }
        : no(`Only ${displayName(s.verified.name)} (who verified it) can withdraw the verification.`);
    case 'send_back':
      if (!s.prepared) return no('It is not submitted yet, so there is nothing to return.');
      if (!s.verified) return isMe(s.verifier) || me.mayReturn ? yes : no('Only the verifier or someone with the duty Return annual workings for changes can return it.');
      return isMe(s.verified) || me.mayWithdrawOthers || me.mayReturn ? yes
        : no(`Only ${displayName(s.verified.name)} (who verified it) or someone with the duty Return annual workings for changes can return a verified working.`);
    case 'lock': {
      if (!me.mayReview) return no('Reviewing and locking needs the duty Review & lock annual workings.');
      if (!s.prepared) return no('It has to be prepared and verified first.');
      if (s.returned) return no(`It is returned to ${displayName(s.returned.person?.name ?? `the ${s.returned.to}`)} for changes — it can be locked only after it is submitted and verified again.`);
      const problem = !s.verified ? 'It has not been verified.'
        : isMe(s.verified) || isMe(s.verifier) ? 'You verified it — a third person must review it.'
          : isMe(s.prepared) || isMe(s.preparer) ? 'You prepared it — a third person must review it.'
            : null;
      if (!problem) return yes;
      return me.mayOverride ? { ok: true, override: problem } : no(problem);
    }
    default:
      return no('Not available.');
  }
}

/** Named to me, and my step now (prepare, verify or review). */
export const isWaitingOnMe = (s: SignoffState, me: SignoffActor | null): boolean => {
  if (!me?.isStaff) return false;
  const o = ownerOf(s);
  return o.kind === 'person' && o.person.id === me.id;
};

/** A verify or review step nobody is allotted to, which I (a GST manager / the Firm Admin) may sign as it stands. */
export const isManagerPool = (s: SignoffState, me: SignoffActor | null): boolean => {
  if (!me?.isStaff || !me.mayReview) return false;
  const o = ownerOf(s);
  if (o.kind !== 'managers') return false;
  // Only work they may sign as it stands — a Firm Admin's override on their own work is not theirs to pick up.
  const c = can(s, me, o.slot === 'verifier' ? 'verify' : 'lock');
  return c.ok && !c.override;
};

/** I may act on it now: named to me, or an unallotted step any manager signs. Unallotted preparation waits on an allotment, not on work. */
export const isMyTurn = (s: SignoffState, me: SignoffActor | null): boolean => isWaitingOnMe(s, me) || isManagerPool(s, me);

/** Allotted to me in any slot, and not locked. */
export const isMine = (s: SignoffState, me: SignoffActor | null): boolean =>
  !!me && s.stage !== 'locked' && [s.preparer, s.verifier, s.reviewer].some((p) => p?.id === me.id);

/**
 * Whether `me` may edit the working's sheets now, and why not (mirrors the
 * database's annual_return_edit_refusal, 20261219220000): preparing — the
 * team; submitted or verified — nobody; returned for changes — only the person
 * it was returned to; locked — nobody.
 */
export const editAccess = (
  s: SignoffState,
  me: Pick<SignoffActor, 'id' | 'isStaff' | 'mayEditPrepared' | 'mayEditVerified'> | null,
): { ok: boolean; reason?: string; /** Editing a signed-off working by duty: what the banner says. */ signed?: string } => {
  if (!me?.isStaff) return { ok: false, reason: 'Read only.' };
  if (s.stage === 'locked') return { ok: false, reason: 'Reviewed & locked: unlock it, then return it for changes to edit.' };
  if (s.returned) {
    const p = s.returned.person;
    if (!p || p.id === me.id || me.mayEditPrepared) return { ok: true };
    return { ok: false, reason: `Returned to ${displayName(p.name)} for changes: only they can edit it until they submit it again.` };
  }
  // 19 Dec 2026 (Kunal; DB 20261220110000): a duty holder edits a signed-off working, the status left as it is.
  if (s.verified && me.mayEditVerified) {
    return { ok: true, signed: `Verified by ${displayName(s.verified.name)}: you can still edit it (duty Edit a verified working). The status stays Verified; every change is logged and shown to the reviewer as changed since verified.` };
  }
  if (s.prepared && !s.verified && me.mayEditPrepared) {
    return { ok: true, signed: `Marked prepared by ${displayName(s.prepared.name)}: you can still edit it (duty Edit a prepared working). The status stays Prepared; every change is logged and shown to the verifier as changed since prepared.` };
  }
  if (s.prepared) {
    const who = s.review ? ` ${displayName(s.review.by.name)} is reviewing it.` : '';
    return {
      ok: false,
      reason: `${s.verified ? 'Verified and waiting for review & lock' : 'Submitted for verification'}: only someone with the duty Edit a ${s.verified ? 'verified' : 'prepared'} working can edit it, or the reviewer returns it for changes.${who}`,
    };
  }
  return { ok: true };
};

/** When the current stage began (for "days in stage"). */
export const stageStartedAt = (s: SignoffState): string | null => {
  switch (s.stage) {
    case 'sent_back': return s.returned?.at ?? null;
    case 'prepared': return s.prepared?.at ?? null;
    case 'verified': return s.verified?.at ?? null;
    case 'locked': return s.locked?.at ?? null;
    default: return s.preparer ? s.preparerAllottedAt : null;
  }
};

export const daysInStage = (s: SignoffState, now: Date = new Date()): number | null => {
  const at = stageStartedAt(s);
  if (!at || s.stage === 'locked') return null;
  const t = Date.parse(at);
  return Number.isNaN(t) ? null : Math.max(0, Math.floor((now.getTime() - t) / 86_400_000));
};

/** Figure changes since the latest sign-off of an open working (0 when none). */
export const changesSinceSignoff = (s: SignoffState): number => {
  if (!s.changes) return 0;
  if (s.verified) return s.changes.sinceVerified;
  if (s.prepared) return s.changes.sincePrepared;
  return 0;
};

/** "superadmin" (an account's first name) reads as "Superadmin". */
export const displayName = (name: string | null | undefined): string => {
  const n = (name ?? '').trim();
  if (!n) return '—';
  return n === n.toLowerCase() ? n.charAt(0).toUpperCase() + n.slice(1) : n;
};

/** Two letters for an avatar: "RI" for Riya, "RS" for Riya Shah. */
export const monogram = (name: string | null | undefined): string => {
  const w = (name ?? '').trim().split(/\s+/).filter(Boolean);
  if (!w.length) return '?';
  if (w.length === 1) return w[0].slice(0, 2).toUpperCase();
  return (w[0][0] + w[w.length - 1][0]).toUpperCase();
};

export type StageTone = 'outline' | 'warning' | 'destructive' | 'info' | 'default' | 'success';

export const STAGE_META: Record<Stage, { label: string; tone: StageTone }> = {
  not_started: { label: 'Not started', tone: 'outline' },
  preparing: { label: 'Preparing', tone: 'warning' },
  sent_back: { label: 'Returned for changes', tone: 'destructive' },
  prepared: { label: 'Prepared', tone: 'info' },
  verified: { label: 'Verified', tone: 'default' },
  locked: { label: 'Locked', tone: 'success' },
};

/** What a client login is shown: a send-back reads as the stage it went back to. */
export const clientStage = (s: SignoffState): Stage =>
  s.stage === 'sent_back' ? (s.returned?.to === 'verifier' ? 'prepared' : 'preparing') : s.stage;

/** The whole state as a client login sees it: no send-back (stage, ring colour and note alike). */
export const clientView = (s: SignoffState): SignoffState => ({ ...s, stage: clientStage(s), returned: null });

/** Verified by the person who prepared it (a GST manager / Firm Admin, with a reason). */
export const selfVerified = (s: SignoffState): boolean =>
  !!s.verified?.id && (s.verified.id === s.prepared?.id || s.verified.id === s.preparer?.id);

/** The verb in the cell when it is my turn. */
export const turnVerb = (s: SignoffState): string => {
  const step = currentStep(s);
  if (s.stage === 'sent_back' && step === 'prepare') return 'Fix';
  return step === 'prepare' ? 'Prepare' : step === 'verify' ? 'Verify' : step === 'review' ? 'Review' : '';
};

const fmtDay = (iso: string | null | undefined): string => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

const ROLE_WORD: Record<string, string> = { firm_admin: 'firm_admin', gst_manager: 'GST manager', employee: 'staff' };

/** "Prepared by Riya · 12 Oct 2026", "Sent back to the preparer by Mehul · 13 Oct 2026: “…”". */
export const stageSentence = (s: SignoffState, opts: { notes?: boolean } = {}): string => {
  const notes = opts.notes ?? true;
  const q = (n: string | null | undefined) => (notes && n ? `: “${n}”` : '');
  switch (s.stage) {
    case 'locked': {
      const l = s.locked;
      const role = l?.role ? ` (${ROLE_WORD[l.role] ?? l.role})` : '';
      return l ? `Reviewed & locked by ${displayName(l.name)}${role} · ${fmtDay(l.at)}` : 'Reviewed & locked';
    }
    case 'verified': return `Verified by ${displayName(s.verified?.name)}${selfVerified(s) ? ' (who also prepared it)' : ''} · ${fmtDay(s.verified?.at)}${s.review ? ` · under review by ${displayName(s.review.by.name)}` : ''}`;
    case 'prepared': return `Prepared by ${displayName(s.prepared?.name)} · ${fmtDay(s.prepared?.at)}${s.review ? ` · under review by ${displayName(s.review.by.name)}` : ''}`;
    case 'sent_back': {
      const to = s.returned?.person ? displayName(s.returned.person.name) : `the ${s.returned?.to === 'verifier' ? 'verifier' : 'preparer'}`;
      return `Returned for changes to ${to} by ${displayName(s.returned?.by)} · ${fmtDay(s.returned?.at)}${q(s.returned?.note)}`;
    }
    case 'preparing': return s.preparer ? `Being prepared by ${displayName(s.preparer.name)}` : 'Being prepared';
    default: return 'Not started';
  }
};

/** "With Amit to verify", "With any manager to review & lock", "No preparer allotted". */
export const nextSentence = (s: SignoffState): string | null => {
  const o = ownerOf(s);
  const step = currentStep(s);
  const what = step === 'prepare' ? (s.stage === 'sent_back' ? 'fix and prepare again' : 'prepare') : step === 'verify' ? 'verify' : 'review & lock';
  if (o.kind === 'done') return null;
  if (o.kind === 'unallotted') return 'No preparer allotted';
  if (o.kind === 'managers') return `With any GST manager to ${what}`;
  return `With ${displayName(o.person.name)} to ${what}`;
};

/** A locked working that skipped (or bent) the three-person sign-off, in words. */
export const overrideText = (o: Override): string =>
  o.kind === 'legacy' ? o.reason
    : `${o.kind === 'skip_verify' ? 'Locked without a verification' : 'Locked by someone who also signed it'} — Firm Admin override${o.by ? ` by ${displayName(o.by)}` : ''}: “${o.reason}”`;

// ---------------------------------------------------------------------------
// Allotment
// ---------------------------------------------------------------------------

export interface Load { prepare: number; verify: number; review: number }

/** Open work each person holds, by step: allotted, and that step not yet signed. */
export const loadsOf = (states: Iterable<SignoffState>): Map<string, Load> => {
  const m = new Map<string, Load>();
  const add = (id: string | undefined, k: keyof Load) => {
    if (!id) return;
    const l = m.get(id) ?? { prepare: 0, verify: 0, review: 0 };
    l[k] += 1;
    m.set(id, l);
  };
  for (const s of states) {
    if (s.stage === 'locked') continue;
    if (!s.prepared) add(s.preparer?.id, 'prepare');
    if (!s.verified) add(s.verifier?.id, 'verify');
    add(s.reviewer?.id, 'review');
  }
  return m;
};

export const SLOT_WORD: Record<Slot, string> = { preparer: 'preparer', verifier: 'verifier', reviewer: 'reviewer' };

/** Why the database skipped an allotment, in words. */
export const SKIP_TEXT: Record<AllotSkip, string> = {
  locked: 'it is reviewed and locked',
  changed: 'someone changed the allotment meanwhile',
  signed: 'that step is already signed',
  not_staff: 'that person is not on staff',
  not_manager: 'the reviewer must be a GST manager or the Firm Admin',
  same_person: 'three different people must prepare, verify and review',
  unchanged: 'nothing changed',
};

/**
 * Why a person cannot take this slot (null = they can). Mirrors the database's
 * per-working skip reasons: a signed step keeps its slot, the reviewer is a
 * GST manager / Firm Admin, and three different people sign.
 */
export const allotBlock = (s: SignoffState, slot: Slot, who: { id: string; role: string }): string | null => {
  if (s.stage === 'locked') return 'locked';
  if (slot === 'preparer' && s.prepared) return 'already prepared';
  if (slot === 'verifier' && s.verified) return 'already verified';
  // duties-ok: the candidate's level, as annual_return_allot still checks it (by level until it moves to gst_duty_holders).
  if (slot === 'reviewer' && who.role !== 'firm_admin' && who.role !== 'gst_manager') return 'not a GST manager';
  const is = (p: { id: string | null } | null) => !!p?.id && p.id === who.id;
  if (slot !== 'preparer' && (is(s.preparer) || is(s.prepared))) return 'prepares this';
  if (slot !== 'verifier' && (is(s.verifier) || is(s.verified))) return 'verifies this';
  if (slot !== 'reviewer' && is(s.reviewer)) return 'reviews this';
  return null;
};
