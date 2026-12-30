// Annual return on the phone: self-validation, sign-off and lock (PArSignoff
// board). Who may do what is the same signoffFlow.can() the desktop's
// LockPanel asks, and every action goes through the working's own signoff() /
// setStatus() (annual_return_signoff / set_annual_return_status), which the
// database checks again: the three-person rule, the duties, a stale click,
// changes since the last stamp, the self-validation and the Table 17 tie.
import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Circle, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { ActionBar, KeyValueCard, ListGroup, ListRow, PhonePage, Stepper, type BarAction } from '@/components/phone';
import { ItcRemarksToAnswer, KeptRemarks, useRemarksGate } from '@/components/gstr9/reco/RemarkAnswers';
import { useWorkspace } from '@/components/gstr9/WorkspaceContext';
import { useIdentityConfirm } from '@/components/auth/IdentityConfirm';
import { useSelfCheck } from '@/components/gstr9/selfcheck/useSelfCheck';
import { reviewChecklist, ROLE_LABEL } from '@/lib/gstr9/signoff';
import { signoffBlockers } from '@/lib/gstr9/engine';
import { ANSWER_LABEL, SELF_CHECK_NOTE_MIN, type SelfCheckItem } from '@/lib/gstr9/selfCheck';
import type { SelfCheckAnswer } from '@/lib/gstr9/types';
import {
  can, changesSinceSignoff, currentStep, displayName, MIN_REVIEW_NOTE, nextSentence, STAGE_META, stageSentence,
} from '@/lib/gstr9/signoffFlow';
import { ChangedSinceError, loadUnackedChanges } from '@/lib/gstr9/store';
import { dayText, inr, NoteField, PhoneSheet, SheetButtons, ToneBadge } from '../phase4Ui';
import { FilingExceptionPhone } from './FilingExceptionPhone';
import { STAGE_TONE } from './AnnualRegisterPhone';

type Kind = 'prepare' | 'verify' | 'lock' | 'send_back' | 'withdraw_prepared' | 'withdraw_verified' | 'unlock' | 'start_review';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sumTax = (t: { i: number; c: number; s: number; x: number }) => t.i + t.c + t.s + t.x;

interface Offer { kind: Kind; label: string; destructive?: boolean }

/** What the viewer may do now, in the desktop LockPanel's order. */
function useOffers(): { offers: Offer[]; why: string | null; blockers: number } {
  const { signoffState: s, me, isStaff, workings: w } = useWorkspace();
  return useMemo(() => {
    if (!isStaff) return { offers: [], why: null, blockers: 0 };
    const out: Offer[] = [];
    const cur = currentStep(s);
    const blockers = signoffBlockers(w).length;
    let why: string | null = null;
    const changed = changesSinceSignoff(s);
    if (s.stage === 'locked') {
      const u = can(s, me, 'unlock');
      if (u.ok) out.push({ kind: 'unlock', label: 'Unlock', destructive: true }); else why = u.reason ?? null;
      return { offers: out, why, blockers };
    }
    const start = can(s, me, 'start_review');
    if (cur === 'prepare') {
      const c = can(s, me, 'prepare');
      if (c.ok) out.push({ kind: 'prepare', label: 'Mark prepared' }); else why = c.reason ?? null;
    }
    if (s.prepared && !s.verified) {
      if (changed > 0 && can(s, me, 'prepare').ok) out.push({ kind: 'prepare', label: 'Mark prepared again' });
      if (can(s, me, 'withdraw_prepared').ok) out.push({ kind: 'withdraw_prepared', label: 'Withdraw “prepared”', destructive: true });
    }
    if (cur === 'verify') {
      const v = can(s, me, 'verify');
      const back = can(s, me, 'send_back');
      const lock = can(s, me, 'lock');
      if (start.ok) out.push({ kind: 'start_review', label: s.review ? 'Take over the review' : 'Start review' });
      if (v.ok) out.push({ kind: 'verify', label: 'Verify' }); else why = v.reason ?? null;
      if (back.ok && s.stage !== 'sent_back') out.push({ kind: 'send_back', label: 'Return for changes' });
      if (lock.ok && lock.override) out.push({ kind: 'lock', label: 'Lock without verification' });
    }
    if (s.verified) {
      const wv = can(s, me, 'withdraw_verified');
      if (wv.ok) out.push({ kind: 'withdraw_verified', label: 'Withdraw verification', destructive: true });
    }
    if (cur === 'review') {
      const l = can(s, me, 'lock');
      const back = can(s, me, 'send_back');
      if (start.ok) out.push({ kind: 'start_review', label: s.review ? 'Take over the review' : 'Start review' });
      if (l.ok) out.push({ kind: 'lock', label: l.override ? 'Lock with override' : 'Review & lock' }); else why = l.reason ?? null;
      if (back.ok) out.push({ kind: 'send_back', label: 'Return for changes' });
    }
    return { offers: out, why: out.length ? null : why, blockers };
  }, [s, me, isStaff, w]);
}

/** The one sign-off the viewer would do next, for the working's bottom bar. */
export function useSignoffPrimary(): Offer | null {
  const { offers } = useOffers();
  return offers.find((o) => !o.destructive && o.kind !== 'start_review') ?? offers.find((o) => !o.destructive) ?? null;
}

export const AnnualSignoffView: React.FC = () => {
  const { signoffState: s, me, isStaff, client, financialYear, period, readOnly, workings: w } = useWorkspace();
  const { status, setAnswer, asking } = useSelfCheck();
  const { offers, why, blockers } = useOffers();
  const [open, setOpen] = useState<Kind | null>(null);
  const [question, setQuestion] = useState<SelfCheckItem | null>(null);
  const step = s.stage === 'locked' ? 3 : s.verified ? 2 : s.prepared ? 1 : 0;
  const primary = offers.find((o) => !o.destructive && o.kind !== 'start_review') ?? offers.find((o) => !o.destructive) ?? null;
  const second = offers.find((o) => o !== primary && !o.destructive) ?? null;
  const rest = offers.filter((o) => o !== primary && o !== second);
  const answerable = isStaff && !readOnly && asking;
  const bar = (o: Offer | null): BarAction | undefined => (o ? { label: o.label, onClick: () => setOpen(o.kind) } : undefined);
  const stamp = (label: string, st: { name: string; at: string } | null, extra?: string) => (
    <ListRow key={label} leading={st ? <CheckCircle2 className="h-5 w-5 text-success" aria-hidden /> : <Circle className="h-5 w-5 text-muted-foreground" aria-hidden />}
      title={st ? `${label} · ${displayName(st.name)}` : label} sub={st ? dayText(st.at) : extra} />
  );

  return (
    <PhonePage title="Sign-off & lock" back actionBar={primary ? <ActionBar primary={bar(primary)} secondary={bar(second)} /> : undefined}>
      <p className="-mt-1 text-[13px] text-muted-foreground">{client.name} · FY {financialYear}</p>
      <section className="rounded-2xl border border-border/60 bg-card px-4 py-3.5 shadow-sm">
        <ToneBadge tone={STAGE_TONE[s.stage]}>{STAGE_META[s.stage].label}</ToneBadge>
        <p className="mt-2 text-[15px] font-medium">{stageSentence(s, { notes: isStaff })}</p>
        {isStaff && nextSentence(s) ? <p className="text-[13px] text-muted-foreground">Next: {nextSentence(s)}</p> : null}
        <Stepper className="mt-3" steps={['Prepare', 'Verify', 'Review & lock']} current={step} />
      </section>

      {isStaff ? <FilingExceptionPhone /> : null}

      <ListGroup label="Who signs">
        {stamp('Prepared', s.prepared, s.preparer ? `Allotted to ${displayName(s.preparer.name)}` : 'No preparer allotted')}
        {stamp('Verified', s.verified, s.verifier ? `Allotted to ${displayName(s.verifier.name)}` : 'Any GST manager, a second person')}
        {stamp('Reviewed & locked', s.locked, s.reviewer ? `Allotted to ${displayName(s.reviewer.name)}` : 'A third person with the duty')}
      </ListGroup>
      {s.review ? <p className="px-1 text-[13px]">Under review by {displayName(s.review.by.name)} since {dayText(s.review.at)}: nobody edits it until it is returned or signed.</p> : null}
      {s.returned && isStaff ? (
        <KeyValueCard title="Returned for changes" rows={[
          { label: 'To', value: displayName(s.returned.person?.name ?? `the ${s.returned.to}`) },
          { label: 'By', value: `${displayName(s.returned.by)} · ${dayText(s.returned.at)}` },
          ...(s.returned.note ? [{ label: 'Note', value: s.returned.note }] : []),
        ]} />
      ) : null}

      {isStaff ? (
        <ListGroup label={`Self-validation · ${status.items.length - status.pending} of ${status.items.length} answered`}>
          {status.items.map((i) => (
            <ListRow key={i.q.key} onClick={() => setQuestion(i)} title={i.q.question}
              sub={i.problem ?? (i.entry?.note ? i.entry.note : i.entry?.by ? `Answered by ${displayName(i.entry.by)}` : undefined)}
              trailing={<ToneBadge tone={i.problem ? 'bad' : i.entry?.answer === 'no' ? 'warn' : 'ok'}>{i.entry?.answer ? ANSWER_LABEL[i.entry.answer] : 'Open'}</ToneBadge>} />
          ))}
          {status.auto.map((a) => (
            <ListRow key={a.key} leading={a.ok ? <CheckCircle2 className="h-5 w-5 text-success" aria-label="Passes" /> : <XCircle className="h-5 w-5 text-destructive" aria-label="Fails" />}
              title={a.label} sub={a.detail} />
          ))}
        </ListGroup>
      ) : null}

      {isStaff && blockers > 0 && (currentStep(s) === 'verify' || currentStep(s) === 'review') ? (
        <p role="status" className="rounded-xl bg-destructive/10 px-3.5 py-3 text-[13px]">
          {blockers} line{blockers === 1 ? ' is' : 's are'} {w.ctx.no9c ? 'not tied yet; this client files GSTR-9 alone, so' : 'of ITC not explained, so'} Verify and Lock wait (Differences).
        </p>
      ) : null}
      {why ? <p className="px-1 text-[13px] text-muted-foreground">{why}</p> : null}
      {rest.length ? (
        <div className="flex flex-col gap-2">
          {rest.map((o) => (
            <button key={o.kind} type="button" onClick={() => setOpen(o.kind)}
              className={`h-12 rounded-xl border bg-card text-base font-semibold ${o.destructive ? 'border-destructive/50 text-destructive' : 'border-input'}`}>{o.label}</button>
          ))}
        </div>
      ) : null}
      {s.stage === 'locked' && period?.review_checklist ? <p className="px-1 text-xs text-muted-foreground">Locked with the review checklist; payables can still be set off on the desktop.</p> : null}
      {!isStaff ? <p className="text-xs text-muted-foreground">Read only.</p> : null}
      {sumTax(w.payables.totals.balance) > 0.5 ? <p className="px-1 text-xs text-muted-foreground">{inr(sumTax(w.payables.totals.balance))} is still payable (Payables).</p> : null}

      <QuestionSheet item={question} editable={answerable} onClose={() => setQuestion(null)}
        onSave={(answer, note) => { if (question) setAnswer(question.q.key, answer, note); setQuestion(null); }} />
      <ActSheet kind={open} onClose={() => setOpen(null)} meName={me.name} />
    </PhonePage>
  );
};

const QuestionSheet: React.FC<{ item: SelfCheckItem | null; editable: boolean; onClose: () => void; onSave: (a: SelfCheckAnswer, note: string) => void }> = ({ item, editable, onClose, onSave }) => {
  const [answer, setAns] = useState<SelfCheckAnswer | null>(null);
  const [note, setNote] = useState('');
  useEffect(() => { setAns(item?.entry?.answer ?? null); setNote(item?.entry?.note ?? '');
    // Filled when the question opens, never again under what is being written.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.q.key]);
  if (!item) return null;
  const needNote = answer === 'no' || !!item.q.noteRequired;
  const ok = !!answer && (!needNote || note.trim().length >= SELF_CHECK_NOTE_MIN);
  return (
    <PhoneSheet open onOpenChange={(o) => { if (!o) onClose(); }} title="Self-validation" description={item.q.question}
      footer={editable ? <SheetButtons onCancel={onClose} confirmLabel="Save answer" disabled={!ok} onConfirm={() => answer && onSave(answer, note)} /> : undefined}>
      {item.hint ? <p className="text-xs text-muted-foreground">{item.hint}</p> : null}
      <div role="radiogroup" aria-label="Answer" className="flex gap-2">
        {(['yes', 'no', 'na'] as SelfCheckAnswer[]).filter((a) => a !== 'na' || item.q.allowNa).map((a) => (
          <button key={a} type="button" role="radio" aria-checked={answer === a} disabled={!editable} onClick={() => setAns(a)}
            className={`h-11 flex-1 rounded-xl border text-[15px] font-medium ${answer === a ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card'}`}>{ANSWER_LABEL[a]}</button>
        ))}
      </div>
      {editable ? (
        <NoteField label={needNote ? 'Remark: why, and what is being done' : 'Remark (optional)'} value={note} onChange={setNote} min={needNote ? SELF_CHECK_NOTE_MIN : undefined} />
      ) : (
        <p className="text-[13px] text-muted-foreground">{item.entry?.note || 'Answered only while the working is with its preparer.'}</p>
      )}
    </PhoneSheet>
  );
};

/** One sign-off action on a sheet: what it does, the checks the desktop dialog asks, and its confirm. */
const ActSheet: React.FC<{ kind: Kind | null; onClose: () => void; meName: string }> = ({ kind, onClose, meName }) => {
  const { confirmIdentity, identitySheet } = useIdentityConfirm();
  const { signoffState: s, me, signoff, setStatus, client, financialYear, workings: w } = useWorkspace();
  const { status } = useSelfCheck();
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [seen, setSeen] = useState(false);
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [ackChanges, setAckChanges] = useState(false);
  const [unacked, setUnacked] = useState<number | null>(0);
  const [to, setTo] = useState<'preparer' | 'verifier'>('preparer');
  const [busy, setBusy] = useState(false);
  const itc = useRemarksGate(kind === 'prepare', busy);

  useEffect(() => {
    if (!kind) return;
    setNote(''); setReason(''); setSeen(false); setTicks({}); setAckChanges(false);
    setTo(s.verified ? 'verifier' : 'preparer');
    if (kind === 'verify' || kind === 'lock') {
      setUnacked(null);
      loadUnackedChanges(client.id, financialYear, kind, me.id).then(setUnacked).catch(() => setUnacked(0));
    } else setUnacked(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  if (!kind) return null;
  const c = kind === 'verify' ? can(s, me, 'verify') : kind === 'lock' ? can(s, me, 'lock') : kind === 'prepare' ? can(s, me, 'prepare')
    : kind === 'withdraw_verified' ? can(s, me, 'withdraw_verified') : kind === 'unlock' ? can(s, me, 'unlock') : { ok: true } as ReturnType<typeof can>;
  const override = c.override;
  const needsNote = kind === 'prepare' || kind === 'verify' ? c.needsNote ?? null : null;
  const manual = reviewChecklist(w.ctx.no9c).filter((x) => !x.auto);
  const who = (t: 'preparer' | 'verifier') => displayName((t === 'preparer' ? s.preparer?.name ?? s.prepared?.name : s.verifier?.name ?? s.verified?.name) ?? `the ${t}`);
  const blockers = signoffBlockers(w).length;

  let title = ''; let confirm = ''; let ready = !busy; let destructive = false; let body: React.ReactNode = null;
  const changesBox = unacked === null ? <p className="text-xs text-muted-foreground">Checking for changes since the last stamp…</p>
    : unacked > 0 ? (
      <label className="flex items-start gap-2 rounded-xl bg-warning/15 px-3 py-2.5 text-[13px]">
        <input type="checkbox" className="mt-1 h-5 w-5" checked={ackChanges} onChange={(e) => setAckChanges(e.target.checked)} />
        <span>{unacked} figure change{unacked === 1 ? ' was' : 's were'} made by others since the last stamp. I have checked {unacked === 1 ? 'it' : 'them'} (the revision history lists them).</span>
      </label>
    ) : null;
  const changesOk = unacked !== null && (unacked === 0 || ackChanges);

  switch (kind) {
    case 'prepare':
      title = s.prepared ? 'Mark prepared again' : 'Mark prepared'; confirm = 'Mark prepared';
      ready = ready && status.ok && !itc.left && (!needsNote || note.trim().length >= MIN_REVIEW_NOTE);
      body = (
        <>
          <p className="text-[13px]">{status.ok ? `Self-validation complete: ${status.items.length} questions answered, every check passed.` : `${status.pending} question${status.pending === 1 ? '' : 's'} open${status.auto.some((a) => !a.ok) ? ', and a check fails' : ''}. Answer them first.`}</p>
          <p className="text-xs text-muted-foreground">Once prepared, nobody edits it until a reviewer returns it for changes. {s.verifier ? displayName(s.verifier.name) : 'A GST manager'} verifies it.</p>
          <ItcRemarksToAnswer key={itc.round} busy={busy} phone onCount={itc.setLeft} />
          <NoteField label={needsNote ?? 'Note for the verifier (optional)'} value={note} onChange={setNote} min={needsNote ? MIN_REVIEW_NOTE : undefined} />
        </>
      );
      break;
    case 'verify':
      title = `Verify FY ${financialYear}`; confirm = override ? 'Verify with reason' : 'Verify';
      ready = ready && seen && changesOk && blockers === 0 && (!override || reason.trim().length >= 5) && (!needsNote || note.trim().length >= MIN_REVIEW_NOTE);
      body = (
        <>
          <p className="text-[13px]">Signed as <b>{displayName(meName)}</b> ({ROLE_LABEL[me.role] ?? me.role}). After you verify, nothing in the working changes until you withdraw it.</p>
          <label className="flex items-start gap-2 text-[14px]">
            <input type="checkbox" className="mt-1 h-5 w-5" checked={seen} onChange={(e) => setSeen(e.target.checked)} />
            <span>I have gone through the working as prepared by {displayName(s.prepared?.name)}{s.prepared?.at ? ` on ${dayText(s.prepared.at)}` : ''}.</span>
          </label>
          <KeptRemarks phone />
          {changesBox}
          {override ? <NoteField label={`${override} Reason`} value={reason} onChange={setReason} min={5} /> : null}
          <NoteField label={needsNote ?? 'Verification note (optional, printed on the sign-off page)'} value={note} onChange={setNote} min={needsNote ? MIN_REVIEW_NOTE : undefined} rows={2} />
        </>
      );
      break;
    case 'lock':
      title = `Review & lock FY ${financialYear}`; confirm = override ? 'Lock with override' : 'Review & lock';
      ready = ready && manual.every((m) => ticks[m.key]) && changesOk && blockers === 0 && (!override || reason.trim().length >= MIN_REVIEW_NOTE);
      body = (
        <>
          <p className="text-[13px]">The database snapshots every sheet and refuses any edit until the year is unlocked.</p>
          <ul className="flex flex-col gap-2">
            {reviewChecklist(w.ctx.no9c).map((x) => (
              <li key={x.key}>
                <label className="flex items-start gap-2 text-[14px]">
                  {x.auto ? <CheckCircle2 className="mt-0.5 h-5 w-5 flex-none text-success" aria-label="Checked by the app" />
                    : <input type="checkbox" className="mt-1 h-5 w-5 flex-none" checked={!!ticks[x.key]} onChange={(e) => setTicks((t) => ({ ...t, [x.key]: e.target.checked }))} />}
                  <span className={x.auto ? 'text-muted-foreground' : undefined}>{x.label}{x.auto ? ' (checked by the app)' : ''}</span>
                </label>
              </li>
            ))}
          </ul>
          <KeptRemarks phone />
          {changesBox}
          {override ? <NoteField label={`${override} Override reason`} value={reason} onChange={setReason} min={MIN_REVIEW_NOTE} /> : null}
          <NoteField label="Review note (optional, printed on the sign-off page)" value={note} onChange={setNote} rows={2} />
        </>
      );
      break;
    case 'send_back':
      title = 'Return for changes'; confirm = `Return to ${who(s.verified ? to : 'preparer')}`;
      ready = ready && note.trim().length >= MIN_REVIEW_NOTE;
      body = (
        <>
          {s.verified ? (
            <div role="radiogroup" aria-label="Return to" className="flex flex-col gap-2">
              {(['verifier', 'preparer'] as const).map((t) => (
                <button key={t} type="button" role="radio" aria-checked={to === t} onClick={() => setTo(t)}
                  className={`flex min-h-[48px] items-center rounded-xl border px-3 text-left text-[15px] ${to === t ? 'border-primary bg-primary/10 font-medium' : 'border-border bg-card'}`}>
                  To the {t}: {who(t)}
                </button>
              ))}
            </div>
          ) : null}
          <p className="text-[13px]">{s.verified ? 'To the verifier undoes the verification; to the preparer, both stamps.' : 'It undoes “Prepared”.'} Only {who(s.verified ? to : 'preparer')} can edit it until they submit it again, with a note of what changed.</p>
          <NoteField label="What needs changing?" value={note} onChange={setNote} min={MIN_REVIEW_NOTE} />
        </>
      );
      break;
    case 'withdraw_prepared':
      title = 'Withdraw “prepared”?'; confirm = 'Withdraw'; destructive = true;
      body = <p className="text-[14px]">It goes back to Preparing and can be edited again.</p>;
      break;
    case 'withdraw_verified':
      title = override ? `Withdraw ${displayName(s.verified?.name)}'s verification?` : 'Withdraw your verification?'; confirm = 'Withdraw verification'; destructive = true;
      ready = ready && (!override || note.trim().length >= MIN_REVIEW_NOTE);
      body = (
        <>
          <p className="text-[14px]">The working goes back to Prepared and becomes editable; it has to be verified again.</p>
          {override ? <NoteField label="Why are you withdrawing it?" value={note} onChange={setNote} min={MIN_REVIEW_NOTE} /> : null}
        </>
      );
      break;
    case 'unlock':
      title = `Unlock FY ${financialYear}?`; confirm = 'Unlock'; destructive = true;
      ready = ready && note.trim().length >= MIN_REVIEW_NOTE;
      body = (
        <>
          <p className="text-[14px]">It returns to {s.verified ? 'Verified' : 'Prepared'} and stays frozen until it is returned for changes or the verification is withdrawn. The revision history keeps this sign-off.</p>
          <NoteField label="Why is it being unlocked?" value={note} onChange={setNote} min={MIN_REVIEW_NOTE} />
        </>
      );
      break;
    case 'start_review':
      title = s.review ? 'Take over the review' : 'Start review'; confirm = title;
      body = <p className="text-[14px]">Nobody can edit the working until you return it for changes or sign it.</p>;
      break;
  }

  const run = async () => {
    if (kind === 'verify' || kind === 'lock') {
      // Face ID / fingerprint confirms a sign-off (the owner, 19 Dec 2026); no passkey here: goes ahead as before.
      const t = await confirmIdentity({ purpose: kind === 'verify' ? `Verify GSTR-9 FY ${financialYear}` : `Review & lock FY ${financialYear}`, optional: true });
      if (t === null) return;
    }
    setBusy(true);
    try {
      switch (kind) {
        case 'prepare': await signoff('prepare', { note: note.trim() }); toast.success('Marked prepared.'); break;
        case 'verify': await signoff('verify', { note: override ? [reason.trim(), note.trim()].filter(Boolean).join(' — ') : note.trim(), changesAck: unacked ?? 0 }); toast.success('Verified.'); break;
        case 'lock':
          await setStatus('locked', { note: note.trim(), checklist: Object.fromEntries(reviewChecklist(w.ctx.no9c).map((x) => [x.key, x.auto ? true : !!ticks[x.key]])), changesAck: unacked ?? 0, overrideReason: override ? reason.trim() : undefined });
          toast.success(`FY ${financialYear} is reviewed and locked.`); break;
        case 'send_back': {
          const t = s.verified ? to : 'preparer';
          await signoff('send_back', { note: note.trim(), returnTo: t });
          toast.success(`Returned for changes to ${who(t)}.`); break;
        }
        case 'withdraw_prepared': await signoff('withdraw_prepared'); toast.success('Withdrawn: no longer marked prepared.'); break;
        case 'withdraw_verified': await signoff('withdraw_verified', override ? { note: note.trim() } : undefined); toast.success('Verification withdrawn: back to Prepared.'); break;
        case 'unlock': await setStatus('in_progress', { note: note.trim() }); toast.success(`FY ${financialYear} is unlocked.`); break;
        case 'start_review': await signoff('start_review'); toast.success('Review started.'); break;
      }
      onClose();
    } catch (e) {
      if (e instanceof ChangedSinceError) { setAckChanges(false); setUnacked(null); loadUnackedChanges(client.id, financialYear, kind === 'lock' ? 'lock' : 'verify', me.id).then(setUnacked).catch(() => setUnacked(0)); }
      toast.error(`Could not do it: ${errText(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
    {identitySheet}
    <PhoneSheet open onOpenChange={(o) => { if (!o) onClose(); }} title={title} busy={busy}
      footer={<SheetButtons onCancel={onClose} confirmLabel={confirm} onConfirm={() => void run()} disabled={!ready || !c.ok} busy={busy} destructive={destructive} />}>
      {body}
      {!c.ok && c.reason ? <p className="text-[13px] text-destructive">{c.reason}</p> : null}
      {(kind === 'verify' || kind === 'lock') && blockers > 0 ? <p className="text-[13px] text-destructive">{blockers} line{blockers === 1 ? '' : 's'} not tied yet: see Differences.</p> : null}
    </PhoneSheet>
    </>
  );
};
