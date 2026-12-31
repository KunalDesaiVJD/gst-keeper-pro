import React, { useState } from 'react';
import { ArrowUpRight, Link2, PencilLine } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import type { DiffLine } from '@/lib/gstr9/engine';
import type { BvpDisposition } from '@/lib/gstr9/types';
import { isGstr9cLine } from '@/lib/gstr9/linkedReasons';
import { otherSideWords, sameAmountRemarks, type Offer, type SharedSource } from '@/lib/gstr9/sharedRemarks';
import { blanksWhy } from '@/lib/gstr9/remarkBlanks';
import { PERSON_ONLY } from '@/lib/assistant/fill';
import { useGoFigure } from '../figure/FigLink';
import { diffTarget } from '../figure/targetsFinish';
import { useWorkspace } from '../WorkspaceContext';
import { RemarkTallyNote } from './RemarkTallyNote';
import { useRemarkEffects } from './useRemarkEffects';

/**
 * The remark written on another line for the same money (sharedRemarks.ts, docs §55): the words, where they were entered,
 * and Edit, which changes them there, so they change everywhere. Desktop and phone.
 */
export const SharedRemarkCard: React.FC<{ line: DiffLine; phone?: boolean; onLeave?: () => void; className?: string }> = ({ line, phone, onLeave, className }) => {
  const s = line.shared;
  if (!s) return null;
  return (
    <div role="note" className={cn('space-y-2 bg-muted/60', phone ? 'rounded-xl px-3.5 py-3 text-[13px]' : 'rounded-md px-2.5 py-2 text-xs', className)}>
      {s.other && <p className="text-foreground">Filled by itself. {otherSideWords(s)}</p>}
      {s.sources.map((x) => <SourceRemark key={x.key} source={x} line={line} phone={phone} onLeave={onLeave} />)}
      {!s.closes && s.why && <p className="text-muted-foreground">{s.partial ? s.why : `It is not enough on this line yet: ${s.why}`}</p>}
    </div>
  );
};

/** Before a move is saved: the line that will be filled with it (docs §66). */
export const OtherSideHint: React.FC<{ line: DiffLine; disp: BvpDisposition | null; phone?: boolean }> = ({ line, disp, phone }) => {
  const { workings: w } = useWorkspace();
  const other = line.bvp?.otherRow ? w.diffs.find((d) => d.key === line.bvp!.otherRow) : null;
  if (!other || disp !== (/^(out|g9\.t5)\./.test(line.key) ? 'wrong_row' : 'timing')) return null;
  return <p className={cn('text-muted-foreground', phone ? 'text-[13px]' : 'text-[11px]')}>{other.label} is the other side of this amount, so this remark fills it too.</p>;
};

const SourceRemark: React.FC<{ source: SharedSource; line: DiffLine; phone?: boolean; onLeave?: () => void }> = ({ source: x, line, phone, onLeave }) => {
  const { workings: w, justify, canEditReasons } = useWorkspace();
  const { suggest } = useRemarkEffects();
  const goFig = useGoFigure();
  const [draft, setDraft] = useState<string | null>(null);
  const d = w.diffs.find((y) => y.key === x.key);
  // A GSTR-9C reason is changed on the desktop, as its own sheet says.
  const canEdit = canEditReasons && !!d && !(phone && isGstr9cLine(x.key));
  const small = phone ? 'h-11 rounded-xl text-[15px]' : 'h-6 px-2 text-[11px]';
  if (draft !== null && d) {
    const same = draft.trim() === x.text;
    return (
      <div className="space-y-1.5" {...(isGstr9cLine(x.key) || isGstr9cLine(line.key) ? PERSON_ONLY : {})}>
        <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={4} autoFocus aria-label={`Remark: ${x.label}`} className={cn('bg-background', phone ? 'text-base' : 'text-xs')} />
        <RemarkTallyNote line={d} remark={draft} />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" className={small} disabled={!draft.trim() || same || !!blanksWhy(draft)}
            onClick={() => { justify(d.key, draft.trim(), d.diff); suggest(d, draft); setDraft(null); }}>Save everywhere</Button>
          <Button type="button" size="sm" variant="ghost" className={small} onClick={() => setDraft(null)}>Cancel</Button>
          {blanksWhy(draft) && <span role="status" className="text-destructive">{blanksWhy(draft)}</span>}
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <p className="whitespace-pre-line text-foreground">{x.text}</p>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
        <span className="inline-flex items-center gap-1"><Link2 className="h-3 w-3 shrink-0" aria-hidden />Entered on {x.label}</span>
        {!phone && d && (
          <button type="button" className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline" onClick={() => { onLeave?.(); goFig(diffTarget(d)); }}>
            Open<ArrowUpRight className="h-3 w-3" aria-hidden />
          </button>
        )}
        {canEdit && (
          <button type="button" className={cn('inline-flex items-center gap-0.5 font-medium text-primary hover:underline', phone && 'min-h-[44px]')} onClick={() => setDraft(x.text)}>
            <PencilLine className="h-3 w-3" aria-hidden />Edit
          </button>
        )}
      </div>
    </div>
  );
};

/** Remarks on lines with the same amount, one press from being this line's. Never filled by itself. */
export const SameAmountOffers: React.FC<{ line: DiffLine; draft: string; onUse: (o: Offer) => void; phone?: boolean }> = ({ line, draft, onUse, phone }) => {
  const { workings: w } = useWorkspace();
  const offers = sameAmountRemarks(w.diffs, line, w.tolerance).filter((o) => o.text.trim() !== draft.trim());
  if (!offers.length) return null;
  return (
    <div className={cn('space-y-1.5', phone ? 'text-[13px]' : 'text-[11px]')}>
      {offers.map((o) => (
        <div key={o.key} className={cn('border border-dashed', phone ? 'rounded-xl px-3.5 py-3' : 'rounded-md px-2.5 py-1.5')}>
          <p className="text-muted-foreground">{o.same ? 'The same difference' : 'The same amount'} on {o.label}:</p>
          <p className="line-clamp-3 whitespace-pre-line text-foreground" title={o.text}>{o.text}</p>
          <button type="button" className={cn('font-medium text-primary hover:underline', phone && 'min-h-[44px]')} onClick={() => onUse(o)}>Use this remark</button>
        </div>
      ))}
    </div>
  );
};
