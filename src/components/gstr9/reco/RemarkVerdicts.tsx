import React from 'react';
import { Copy, Gavel } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/gstr9/badge';
import { hasBlanks, VERDICT_LABEL, type CaseVerdict, type Verdict } from '@/lib/gstr9/itcCase';
import { LAW_READ_ON, type LawRef } from '@/lib/gstr9/itcLaw';
import { useWorkspace } from '../WorkspaceContext';
import { useItcCase } from './useItcCase';

const TONE: Record<Verdict, 'success' | 'warning' | 'destructive'> = { allowed: 'success', needs_proof: 'warning', not_allowed: 'destructive' };
const readOn = new Date(`${LAW_READ_ON}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

/** The law a row or a verdict stands on, each opening its source; says so when the list holds none. */
export const LawRefs: React.FC<{ refs: LawRef[]; none?: string }> = ({ refs, none = '' }) => (
  refs.length === 0 ? <span className="text-xs text-muted-foreground">{none}</span> : (
    <span className="flex flex-col gap-0.5 text-xs">
      {refs.map((l) => (
        <a key={l.id} href={l.url} target="_blank" rel="noopener noreferrer" title={`${l.says} (Read on ${readOn})`} className="text-primary underline-offset-2 hover:underline">{l.cite}</a>
      ))}
    </span>
  )
);

/** Put a ready remark in place of the saved one: the reason picked and its amounts stay as they are. */
export function useReadyRemark() {
  const { workings: w, justify, canEditReasons } = useWorkspace();
  return (v: CaseVerdict): (() => void) | null => {
    const d = w.diffs.find((x) => x.key === v.remark.id);
    if (!canEditReasons || !d?.justification || !v.ready || hasBlanks(v.ready) || v.ready === d.justification.text) return null;
    return () => { justify(d.key, v.ready, d.diff); toast.success('The remark was replaced. The reason picked and its amounts are unchanged.'); };
  };
}
export const copyReady = (text: string) => {
  void navigator.clipboard.writeText(text).then(() => toast.success('Copied'), () => toast.error('Could not copy. Select the text and copy it.'));
};

/** Every ITC remark with Allowed, Needs proof or Not allowed (docs §51). A warning only: the sign-off gates are unchanged. */
export const RemarkVerdicts: React.FC<{ verdicts: CaseVerdict[] }> = ({ verdicts }) => {
  const use = useReadyRemark();
  if (!verdicts.length) return null;
  return (
    <section aria-label="Can each remark be allowed" className="space-y-2">
      <h4 className="flex items-center gap-1.5 text-sm font-semibold"><Gavel className="h-3.5 w-3.5" aria-hidden />Can each remark be allowed?</h4>
      <ul className="divide-y rounded-md border">
        {verdicts.map((v) => {
          const put = use(v);
          return (
            <li key={v.remark.id} className="space-y-1.5 px-3 py-2.5 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                {v.verdict ? <Badge variant={TONE[v.verdict]}>{VERDICT_LABEL[v.verdict]}</Badge> : <Badge variant="outline">Not read by AI yet</Badge>}
                <span className="font-medium">{v.remark.label}</span>
              </div>
              <p className="text-xs text-muted-foreground">{v.remark.text ? <>Remark: &ldquo;{v.remark.text}&rdquo;</> : 'No remark is written.'}</p>
              {v.why && <p>{v.why}</p>}
              {v.need && <p><span className="font-medium">What is needed:</span> {v.need}</p>}
              {v.verdict && <LawRefs refs={v.law} none="No section, rule or circular in the app's list covers this; it is a check on the facts." />}
              {v.ready && v.ready !== v.remark.text && (
                <div className="rounded-md bg-muted/50 px-2.5 py-2 text-xs">
                  <p className="font-medium">Ready remark</p>
                  <p className="mt-0.5 select-text whitespace-pre-line">{v.ready}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    {put && <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={put}>Use this remark</Button>}
                    <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => copyReady(v.ready)}><Copy className="mr-1 h-3 w-3" />Copy</Button>
                    {hasBlanks(v.ready) && <span className="text-muted-foreground">Fill the details in [brackets] before using it.</span>}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-muted-foreground">These verdicts are a warning. They do not stop the sign-off, and a partner decides.</p>
    </section>
  );
};

/** On Review: how many ITC remarks are not allowed or need proof. */
export const ItcVerdictAlert: React.FC = () => {
  const { isStaff } = useWorkspace();
  const { view } = useItcCase(false);
  const no = view.verdicts.filter((v) => v.verdict === 'not_allowed').length;
  const proof = view.verdicts.filter((v) => v.verdict === 'needs_proof').length;
  if (!isStaff || !(no + proof)) return null;
  const say = [no ? `${no} not allowed` : '', proof ? `${proof} need${proof === 1 ? 's' : ''} proof` : ''].filter(Boolean).join(', ');
  return (
    <div role="status" className="flex items-start gap-1.5 rounded-md border border-warning/60 bg-warning/10 px-3 py-2 text-xs">
      <Gavel className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>
        <span className="font-medium">ITC remarks: {say}.</span>{' '}
        See ITC reco &rsaquo; Can each remark be allowed. This is a warning; it does not stop the sign-off.
      </span>
    </div>
  );
};

export default RemarkVerdicts;
