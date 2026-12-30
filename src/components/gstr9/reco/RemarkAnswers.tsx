import React, { useEffect, useState } from 'react';
import { Loader2, MessageSquareText } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { fmtWhen } from '../overview/steps';
import { remarkPrint, type CaseVerdict } from '@/lib/gstr9/itcCase';
import { AI_NOT_READ, KEEP_NOTE_MIN, remarksToAnswer, submittedItcRemarks, toAnswerText, wrongRemarks } from '@/lib/gstr9/itcRemarkAnswers';
import { displayName } from '@/lib/gstr9/signoffFlow';
import { useWorkspace } from '../WorkspaceContext';
import { RemarkReplace } from './RemarkReplace';
import { useItcCase } from './useItcCase';

/** A remark to be corrected may be kept, with the reason written (docs §57): the senior reads it here. */
export const RemarkKeep: React.FC<{ verdict: CaseVerdict; phone?: boolean }> = ({ verdict: v, phone }) => {
  const { update, me, readOnly, isStaff, workings } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  if (v.verdict !== 'not_allowed') return null;
  // A difference still open has no reason that stands: it is corrected, never kept.
  const can = isStaff && !readOnly && !workings.diffs.find((d) => d.key === v.remark.id)?.open;
  const small = phone ? 'h-11 rounded-xl text-[15px]' : 'h-7 text-xs';
  const short = draft.trim().length < KEEP_NOTE_MIN;
  const save = () => {
    const at = new Date().toISOString();
    update('selfcheck', (doc) => ({
      ...doc, remarkAnswers: { ...doc.remarkAnswers, [v.remark.id]: { note: draft.trim(), by: me.name || null, at, of: remarkPrint(v.remark) } },
    }), { action: 'ITC remark kept with a reason' });
    setOpen(false);
    toast.success('The remark is kept, with your reason beside it.');
  };
  if (open && can) {
    return (
      <div className={cn('space-y-2 border border-primary/40', phone ? 'rounded-xl p-3' : 'rounded-md p-2.5')}>
        <p className="text-xs font-medium">Why is this remark right as it is? The verifier and the reviewer read this.</p>
        <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={phone ? 4 : 2} autoFocus aria-label={`Why keep the remark: ${v.remark.label}`} className={phone ? 'text-base' : 'text-sm'} />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" className={small} disabled={short} onClick={save}>Keep the remark</Button>
          <Button type="button" size="sm" variant="ghost" className={small} onClick={() => setOpen(false)}>Cancel</Button>
          {short && <span role="status" className="text-xs text-muted-foreground">Write at least {KEEP_NOTE_MIN} characters.</span>}
        </div>
      </div>
    );
  }
  return (
    <>
      {v.kept && (
        <p className={cn('bg-muted/50', phone ? 'rounded-xl px-3 py-2.5' : 'rounded-md px-2.5 py-2 text-xs')}>
          <span className="font-medium">Kept by {displayName(v.kept.by)} on {fmtWhen(v.kept.at)}:</span> {v.kept.note}
        </p>
      )}
      {can && (
        <Button type="button" size="sm" variant="ghost" className={small} onClick={() => { setDraft(v.kept?.note ?? ''); setOpen(true); }}>
          <MessageSquareText className="mr-1 h-3.5 w-3.5" />{v.kept ? 'Change the reason' : 'Keep it and say why'}
        </Button>
      )}
    </>
  );
};

/** In the Mark prepared window: every ITC remark to be corrected, answered right there. `busy`: the check is running. */
export const ItcRemarksToAnswer: React.FC<{ busy: boolean; phone?: boolean; onCount: (left: number) => void }> = ({ busy, phone, onCount }) => {
  const { view } = useItcCase();
  const wrong = wrongRemarks(view.verdicts);
  const left = remarksToAnswer(view.verdicts).length;
  useEffect(() => { onCount(left); }, [left, onCount]);
  const size = phone ? 'text-[13px]' : 'text-xs';
  return (
    <div className="space-y-1.5">
      {wrong.length > 0 && (
        <section aria-label="ITC remarks to correct" className="space-y-1.5">
          <p className={cn('font-medium', size)}>{left ? toAnswerText(left) : 'Every ITC remark is corrected or kept with a reason'}</p>
          <ul className={cn('divide-y border', phone ? 'rounded-xl' : 'rounded-md', size)}>
            {wrong.map((v) => (
              <li key={v.remark.id} className="space-y-1.5 px-3 py-2.5">
                <p className="font-medium">{v.remark.label}</p>
                <p className="text-muted-foreground">{v.remark.text ? <>Remark: &ldquo;{v.remark.text}&rdquo;</> : 'No remark is written.'}</p>
                <p>{v.why}</p>
                {v.need && <p><span className="font-medium">What to correct:</span> {v.need}</p>}
                <RemarkReplace verdict={v} phone={phone} />
                <RemarkKeep verdict={v} phone={phone} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {busy && (
        <p role="status" className={cn('flex items-center gap-1.5 text-muted-foreground', size)}>
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden />Checking the ITC remarks and saving. If they changed since the last check, this can take up to a minute and a half.
        </p>
      )}
    </div>
  );
};

/** For the verifier and the reviewer: the remarks the preparer kept, and why, as submitted. Holds nothing. */
export const KeptRemarks: React.FC<{ phone?: boolean }> = ({ phone }) => {
  const { docs } = useWorkspace();
  const s = submittedItcRemarks(docs);
  if (!s || (!s.wrong.length && s.ai !== 'not_read')) return null;
  return (
    <div className={cn('space-y-1.5 border border-warning/50 bg-warning/10', phone ? 'rounded-xl px-3.5 py-3 text-[13px]' : 'rounded-md p-2.5 text-xs')}>
      {s.wrong.length > 0 && (
        <>
          <p className="font-medium">{s.wrong.length === 1 ? 'One ITC remark was' : `${s.wrong.length} ITC remarks were`} kept although the check says to correct {s.wrong.length === 1 ? 'it' : 'them'}</p>
          <ul className="space-y-1.5">
            {s.wrong.map((x) => (
              <li key={x.key}>
                <span className="font-medium">{x.label}.</span> {x.why}
                <span className="block"><span className="font-medium">Preparer:</span> {x.answer}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {s.ai === 'not_read' && <p>{AI_NOT_READ}</p>}
    </div>
  );
};

/** One number for a dialog: how many are left, asked afresh after each refused submit. */
export function useRemarksGate(open: boolean, busy: boolean) {
  const [left, setLeft] = useState(0);
  const [round, setRound] = useState(0);
  const [was, setWas] = useState(busy);
  if (was !== busy) { setWas(busy); if (!busy && open) setRound((n) => n + 1); }
  return { left, setLeft, round };
}
