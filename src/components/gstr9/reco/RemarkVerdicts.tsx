import React from 'react';
import { Gavel } from 'lucide-react';
import { Badge } from '@/components/gstr9/badge';
import { VERDICT_LABEL, type CaseVerdict, type Verdict } from '@/lib/gstr9/itcCase';
import { remarksToAnswer, wrongRemarks } from '@/lib/gstr9/itcRemarkAnswers';
import { LAW_READ_ON, type LawRef } from '@/lib/gstr9/itcLaw';
import { useWorkspace } from '../WorkspaceContext';
import { RemarkKeep } from './RemarkAnswers';
import { RemarkLeads, RemarkReplace } from './RemarkReplace';
import { useItcCase } from './useItcCase';

const TONE: Record<Verdict, 'success' | 'destructive'> = { allowed: 'success', not_allowed: 'destructive' };
const readOn = new Date(`${LAW_READ_ON}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

/** The law a row stands on, each opening its source. */
export const LawRefs: React.FC<{ refs: LawRef[] }> = ({ refs }) => (
  refs.length === 0 ? null : (
    <span className="flex flex-col gap-0.5 text-xs">
      {refs.map((l) => (
        <a key={l.id} href={l.url} target="_blank" rel="noopener noreferrer" title={`${l.says} (Read on ${readOn})`} className="text-primary underline-offset-2 hover:underline">{l.cite}</a>
      ))}
    </span>
  )
);

/** Every ITC remark, correct or to be corrected (docs §51, §55), replaced or kept with a reason right here; no law is quoted beside it (§52). */
export const RemarkVerdicts: React.FC<{ verdicts: CaseVerdict[] }> = ({ verdicts }) => {
  if (!verdicts.length) return null;
  return (
    <section aria-label="Is each remark correct" className="space-y-2">
      <h4 className="flex items-center gap-1.5 text-sm font-semibold"><Gavel className="h-3.5 w-3.5" aria-hidden />Is each remark correct?</h4>
      <ul className="divide-y rounded-md border">
        {verdicts.map((v) => (
            <li key={v.remark.id} className="space-y-1.5 px-3 py-2.5 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                {v.verdict ? <Badge variant={TONE[v.verdict]}>{VERDICT_LABEL[v.verdict]}</Badge> : <Badge variant="outline">Not read by AI yet</Badge>}
                <span className="font-medium">{v.remark.label}</span>
              </div>
              <p className="text-xs text-muted-foreground">{v.remark.text ? <>Remark: &ldquo;{v.remark.text}&rdquo;</> : 'No remark is written.'}</p>
              {v.why && <p>{v.why}</p>}
              {v.need && <p><span className="font-medium">What to correct:</span> {v.need}</p>}
              <RemarkLeads leads={v.remark.leads} />
              <RemarkReplace verdict={v} />
              <RemarkKeep verdict={v} />
            </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">A remark to be corrected is corrected, or kept with a reason, before Mark prepared. Verify and Lock are not held by it: the senior reads the reason and decides.</p>
    </section>
  );
};

/** On Review: how many ITC remarks are to be corrected, and how many of those the preparer kept. */
export const ItcVerdictAlert: React.FC = () => {
  const { isStaff, readOnly } = useWorkspace();
  const { view } = useItcCase();
  const left = remarksToAnswer(view.verdicts).length;
  const kept = wrongRemarks(view.verdicts).length - left;
  if (!isStaff || !(left + kept)) return null;
  const say = [left ? `${left} to be corrected` : '', kept ? `${kept} kept with a reason` : ''].filter(Boolean).join(', ');
  return (
    <div role="status" className="flex items-start gap-1.5 rounded-md border border-warning/60 bg-warning/10 px-3 py-2 text-xs">
      <Gavel className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>
        <span className="font-medium">ITC remarks: {say}.</span>{' '}
        See ITC reco &rsaquo; Is each remark correct.{left > 0 && !readOnly ? ' Correct each one, or keep it with a reason, before Mark prepared.' : ''}
      </span>
    </div>
  );
};

export default RemarkVerdicts;
