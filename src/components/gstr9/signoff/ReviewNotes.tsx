import React from 'react';
import { CornerUpLeft, ShieldCheck } from 'lucide-react';
import { displayName, type SignoffActor, type SignoffState } from '@/lib/gstr9/signoffFlow';
import { fmtWhen } from '../overview/steps';

/** "Under review by Mehul since 14 Dec 2026, 10:05" (20261219220000), or nothing. */
export const UnderReview: React.FC<{ state: SignoffState; meId?: string }> = ({ state: s, meId }) => {
  if (!s.review || s.stage === 'locked') return null;
  const who = s.review.by.id === meId ? 'you' : displayName(s.review.by.name);
  return (
    <p className="flex items-start gap-1.5 text-[11px] leading-snug text-foreground">
      <ShieldCheck className="mt-px h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
      <span>
        Under review ({s.review.step === 'lock' ? 'review & lock' : 'verification'}) by <span className="font-medium">{who}</span> since {fmtWhen(s.review.at)}. Nobody can edit it until it is returned for changes.
      </span>
    </p>
  );
};

/**
 * The reviewer's return note, shown prominently: to the person it was returned
 * to as "what to change", to everyone else as where it stands.
 */
export const ReturnedNote: React.FC<{ state: SignoffState; me: Pick<SignoffActor, 'id' | 'isStaff'> }> = ({ state: s, me }) => {
  if (!me.isStaff || s.stage !== 'sent_back' || !s.returned) return null;
  const r = s.returned;
  const mine = !r.person || r.person.id === me.id;
  const to = r.person ? (r.person.id === me.id ? 'you' : displayName(r.person.name)) : `the ${r.to}`;
  return (
    <div role={mine ? 'alert' : undefined} className="rounded-md border border-destructive/50 bg-destructive/5 px-3 py-2 text-xs">
      <p className="flex items-start gap-1.5 font-medium text-destructive-strong">
        <CornerUpLeft className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
        <span>Returned for changes to {to} by {displayName(r.by)} · {fmtWhen(r.at)}</span>
      </p>
      {r.note && <p className="mt-1 whitespace-pre-wrap pl-5 text-foreground">“{r.note}”</p>}
      <p className="mt-1 pl-5 text-[11px] text-muted-foreground">
        {mine
          ? `Only you can edit it now. Make the changes, then ${r.to === 'verifier' ? 'verify it again' : 'mark it prepared again'} with a note of what you changed.`
          : `Only ${to} can edit it until they submit it again.`}
      </p>
    </div>
  );
};
