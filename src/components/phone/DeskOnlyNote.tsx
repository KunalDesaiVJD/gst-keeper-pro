import React from 'react';
import { Monitor } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DESK_ONLY_BODY, DESK_ONLY_TITLE, type DeskOnlyKind } from '@/lib/phone/deskOnly';

/**
 * The standard note in place of a portal pull or push on the phone (BRIEF3):
 * "Pull from portal: desktop only. Start it in GST Keeper on an office PC with
 * the Helper." `fact` adds one line of what is known, e.g. "Last pulled 16 Dec
 * 2026, 10:42." Never a dead button.
 */
export const DeskOnlyNote: React.FC<{ kind?: DeskOnlyKind; fact?: React.ReactNode; className?: string }> = ({ kind = 'pull', fact, className }) => (
  <div role="note" className={cn('flex items-center gap-2.5 rounded-xl bg-muted px-3.5 py-3 text-[13px] leading-snug text-foreground/80', className)}>
    <Monitor className="h-[18px] w-[18px] flex-none" aria-hidden />
    <span>
      <b className="font-semibold text-foreground">{DESK_ONLY_TITLE[kind]}</b> {DESK_ONLY_BODY[kind]}
      {fact ? <> {fact}</> : null}
    </span>
  </div>
);
