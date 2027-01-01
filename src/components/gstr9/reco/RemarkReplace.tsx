import React, { useState } from 'react';
import { PencilLine } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import type { CaseVerdict } from '@/lib/gstr9/itcCase';
import { BLANK, blanksIn, blanksWhy } from '@/lib/gstr9/remarkBlanks';
import { bvpDispositionsFor, dispositionOf } from '@/lib/gstr9/bvpRule';
import { isGstr9cLine } from '@/lib/gstr9/linkedReasons';
import type { BvpDisposition } from '@/lib/gstr9/types';
import { RemarkVerdictLine } from '../remarks/DifferencePanel';
import { useRemarkEffects } from '../remarks/useRemarkEffects';
import { wordsWhy } from '@/lib/gstr9/remarkView';
import { pickProblem, splitOpened } from '../ui';
import { useWorkspace } from '../WorkspaceContext';

const bare = (t: string) => t.toLowerCase().replace(/₹|\brs\.?(?=\s?\d)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Write or replace a remark where its verdict is read (Kunal, 30 Dec 2026; docs §52), desktop and phone. It is the same
 * save as the line's own box. GSTR-9 lines only: a GSTR-9C remark is a person's and is typed on its own table.
 * `pick`: the reason already chosen when it opens (14 Help).
 */
export const RemarkReplace: React.FC<{ verdict: CaseVerdict; phone?: boolean; pick?: BvpDisposition | null }> = ({ verdict: v, phone, pick }) => {
  const { workings: w, justify, canEditReasons } = useWorkspace();
  const { suggest } = useRemarkEffects();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [disp, setDisp] = useState<BvpDisposition | null>(null);
  /** The remark as it stood when the box was opened. */
  const [was, setWas] = useState('');
  /** The box still holds the assistant's words, edited or not (emptied, what follows is the person's own). */
  const [fromReady, setFromReady] = useState(false);
  const d = w.diffs.find((x) => x.key === v.remark.id);
  const saved = d?.justification?.text?.trim() ?? '';
  // The same words, but for a ₹ or a full stop, are no suggestion: the reason picked is what is wrong (docs §64).
  const sameWords = !!v.ready && !!saved && bare(v.ready) === bare(saved);
  const ready = v.ready && !sameWords && !(v.verdict === 'allowed' && saved) ? v.ready : '';
  const reasonOnly = v.verdict === 'not_allowed' && sameWords;
  const canWrite = !!d && canEditReasons && !d.mustTie && !isGstr9cLine(d.key);
  const small = phone ? 'h-11 rounded-xl text-[15px]' : 'h-7 text-xs';

  if (!open || !d || !canWrite) {
    return (
      <>
        {ready && (
          <div className={cn('bg-muted/50', phone ? 'rounded-xl px-3 py-2.5' : 'rounded-md px-2.5 py-2 text-xs')}>
            <p className="font-medium">Ready remark for GSTR-9</p>
            <p className="mt-0.5 whitespace-pre-line"><WithBlanks text={ready} /></p>
            {blanksIn(ready).length > 0 && <p className="mt-1 text-destructive">{blanksWhy(ready)}</p>}
          </div>
        )}
        {canWrite && (
          <Button type="button" size="sm" variant="outline" className={small}
            onClick={() => { setDraft(ready || saved); setFromReady(!!ready); setWas(saved); setDisp(pick ?? dispositionOf(d.justification) ?? null); setOpen(true); }}>
            <PencilLine className="mr-1 h-3.5 w-3.5" />{pick !== undefined && (pick || ready) ? 'Use the recommendation' : reasonOnly ? 'Change the reason' : saved ? 'Replace remark' : 'Write remark'}
          </Button>
        )}
      </>
    );
  }

  const split = splitOpened(d);
  // As the line's own box: nothing to pick where another line or the months already answer for it.
  const picks = d.bvp && !split && !d.bvp.autoOffset && !(d.bvp.covered && !d.requiresReason && !d.bvp.box) ? bvpDispositionsFor(d.key) : [];
  const pickWhy = split ? pickProblem(d, null, split, w.tolerance) : picks.length ? pickProblem(d, disp, null, w.tolerance) : null;
  const why = split && pickWhy ? `The parts no longer add up. Open the status of this line and set them again. ${pickWhy}`
    : pickWhy ?? (!draft.trim() ? 'Write the remark.' : blanksWhy(draft) ? null : wordsWhy(d, draft, picks.length ? disp : dispositionOf(d.justification) ?? null, split, w));
  const blank = blanksWhy(draft);
  const same = draft.trim() === saved && (!picks.length || disp === (dispositionOf(d.justification) ?? null));
  const save = () => {
    // Without a pick here the reason and its amounts stay as they are.
    if (blank) return;
    const opts = { ready: fromReady };
    if (picks.length) justify(d.key, draft.trim(), d.diff, disp, null, opts);
    else justify(d.key, draft.trim(), d.diff, undefined, undefined, opts);
    if (draft.trim() !== saved) suggest(d, draft);
    setOpen(false);
    toast.success(pick !== undefined ? 'The remark was saved.' : saved ? 'The remark was replaced. Press Prepare again when your changes are complete.' : 'The remark was saved. Press Prepare again when your changes are complete.');
  };
  return (
    <div className={cn('space-y-2 border border-primary/40', phone ? 'rounded-xl p-3' : 'rounded-md p-2.5')}>
      {picks.length > 0 && (
        <div role="radiogroup" aria-label="What happened to this difference" className="flex flex-wrap gap-1.5">
          {picks.map((o) => (
            <button key={o.key} type="button" role="radio" aria-checked={disp === o.key} title={o.hint} onClick={() => setDisp(o.key)}
              className={cn('border text-left leading-tight transition-colors', phone ? 'min-h-[44px] rounded-xl px-3 text-[13px]' : 'rounded-md px-2 py-1 text-[11px]',
                disp === o.key ? 'border-primary bg-primary/10 font-medium text-foreground' : 'border-border text-muted-foreground hover:bg-muted/60')}>
              {o.label}
            </button>
          ))}
        </div>
      )}
      {split && <p className="text-xs text-muted-foreground">This reason is split. Its parts stay as they are; only the words change here.</p>}
      <Textarea value={draft} onChange={(e) => { setDraft(e.target.value); if (!e.target.value.trim()) setFromReady(false); }}
        onFocus={(e) => { const m = e.target.value.match(BLANK)?.[0]; if (m) { const at = e.target.value.indexOf(m); e.target.setSelectionRange(at, at + m.length); } }} rows={phone ? 6 : 4} autoFocus aria-label={`Remark: ${v.remark.label}`} className={phone ? 'text-base' : 'text-sm'} />
      {draft.trim() && !blank && <RemarkVerdictLine line={d} remark={draft} phone={phone} pick={picks.length ? { disposition: disp ?? undefined } : undefined} />}
      {saved !== was && <p role="alert" className="text-xs text-destructive">This remark was changed by someone else while you were writing. It now reads: &ldquo;{saved || 'nothing'}&rdquo;. Saving puts yours in its place.</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" className={small} disabled={!!blank || !!why || same} onClick={save}>Save remark</Button>
        <Button type="button" size="sm" variant="ghost" className={small} onClick={() => setOpen(false)}>Cancel</Button>
        <span role="status" className={cn('text-xs', blank ? 'text-destructive' : 'text-muted-foreground')}>{blank ?? why ?? (fromReady ? 'For GSTR-9 only. It does not go into GSTR-9C.' : 'The same difference elsewhere reads this remark too.')}</span>
      </div>
    </div>
  );
};

/** A ready remark with its blanks marked. */
const WithBlanks: React.FC<{ text: string }> = ({ text }) => (
  <>
    {text.split(new RegExp(`(${BLANK.source})`)).map((x, k) => (k % 2 ? <mark key={k} className="rounded bg-warning/30 px-0.5 font-medium text-foreground">{x}</mark> : x))}
  </>
);

/** Where the same amount was found: a place to look, never a proof. */
export const RemarkLeads: React.FC<{ leads: string[] }> = ({ leads }) => (leads.length === 0 ? null : (
  <div>
    <span className="font-medium">Same amount found:</span>
    <ul className="ml-4 list-disc">{leads.map((l) => <li key={l}>{l}</li>)}</ul>
  </div>
));
