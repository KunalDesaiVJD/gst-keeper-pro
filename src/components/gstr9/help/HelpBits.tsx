import React, { useMemo } from 'react';
import { cn } from '@/lib/utils';
import type { BvpDisposition } from '@/lib/gstr9/types';
import type { HelpItem } from '@/lib/gstr9/helpCase';
import { bvpDispositionsFor } from '@/lib/gstr9/bvpRule';
import { reasonsThatHold } from '@/lib/gstr9/help';
import { useWorkspace } from '../WorkspaceContext';
import { RemarkReplace } from '../reco/RemarkReplace';
import type { HelpOpened } from './HelpProvider';

/** What the correction does, before it is saved: old and new value, what it closes or opens, and the figures that move. */
export const FixPreview: React.FC<{ opened: HelpOpened; phone?: boolean }> = ({ opened: o, phone }) => {
  const { fix, preview: p } = o;
  const table = (rows: typeof fix.shows, label: string) => (
    <table aria-label={label} className={cn('w-full border-collapse', phone ? 'text-[13px]' : 'text-xs')}>
      <thead><tr className="text-left text-muted-foreground"><th scope="col" className="py-1 pr-2 font-medium">{label}</th><th scope="col" className="py-1 pr-2 text-right font-medium">Now</th><th scope="col" className="py-1 text-right font-medium">After</th></tr></thead>
      <tbody>{rows.map((r, i) => (
        <tr key={`${r.label}-${i}`} className="border-t align-top">
          <td className="py-1.5 pr-2">{r.label}</td><td className="py-1.5 pr-2 text-right tabular-nums text-muted-foreground">{r.from}</td><td className="py-1.5 text-right font-medium tabular-nums">{r.to}</td>
        </tr>
      ))}</tbody>
    </table>
  );
  const names = (l: string[]) => `${l.slice(0, 6).join('; ')}${l.length > 6 ? ` and ${l.length - 6} more` : ''}`;
  return (
    <div className={cn('space-y-3 text-foreground', phone ? 'text-[14px]' : 'text-sm')}>
      {table(fix.shows, 'What changes')}
      {p.figures.length > 0 && table(p.figures, 'Main figures that move with it')}
      {p.closes.length > 0 && <p><b>Settles:</b> {names(p.closes)}.</p>}
      {p.opens.length > 0 && <p role="alert" className="rounded-md bg-warning/20 px-2.5 py-2"><b>Opens a new difference:</b> {names(p.opens)}. Check before you make this change.</p>}
      {!p.closes.length && !p.opens.length && !p.figures.length && <p className="text-muted-foreground">No difference opens or closes, and no main figure moves.</p>}
      {fix.sure && <p className="text-muted-foreground">Make this change only if this is so: {fix.sure}</p>}
    </div>
  );
};

/** Write or replace the remark of the line, with the reason and words the assistant recommends, where it has any. */
export const HelpRemark: React.FC<{ item: HelpItem; phone?: boolean }> = ({ item, phone }) => {
  const { docs, workings } = useWorkspace();
  const on = item.remark === 'reason' && !!item.lineKey;
  // The reasons the working itself would accept for today's figures: worked out by the app, no AI.
  const fit = useMemo(() => (on && item.level === 'open' ? reasonsThatHold(docs, workings, item.lineKey!) : []), [on, item.level, item.lineKey, docs, workings]);
  if (!on || !item.lineKey) return null;
  const pick = bvpDispositionsFor(item.lineKey).find((o) => o.key === item.pick);
  return (
    <>
      {pick && <p className={phone ? 'text-[13px]' : 'text-xs'}><b>Recommended by AI:</b> {pick.label}</p>}
      {!pick && fit.length > 0 && <p className={cn('text-muted-foreground', phone ? 'text-[13px]' : 'text-xs')}>Reasons that fit these figures: {fit.map((f) => f.label).join('; ')}.</p>}
      <RemarkReplace phone={phone} pick={(pick?.key ?? null) as BvpDisposition | null}
        verdict={{ remark: { id: item.lineKey, label: item.title }, ready: item.ready } as never} />
    </>
  );
};
