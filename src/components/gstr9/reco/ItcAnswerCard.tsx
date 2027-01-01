import React, { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/gstr9/badge';
import { InfoBanner } from '@/components/page';
import type { Tax } from '@/lib/gstr9/types';
import { RemarkVerdictLine } from '../remarks/DifferencePanel';
import { useWorkspace } from '../WorkspaceContext';
import { SectionCard } from '../ui';
import { fmtMoney } from '../grid/money';
import type { FigTarget } from '@/lib/gstr9/figureLinks';
import { itcNextYear } from '../figure/targetsFinish';
import { itcWorkingRow } from '../figure/targetsReco';
import { FigureTable, type FigRow } from './FigureTable';
import { useItcAnswer } from './useItcAnswer';

const HEADS = [['i', 'IGST'], ['c', 'CGST'], ['s', 'SGST / UTGST'], ['x', 'Cess']] as const;
const words = (t: Tax) => HEADS.filter(([h]) => Math.abs(t[h]) > 0.004).map(([h, n]) => `${n} ${fmtMoney(t[h])}`).join(', ') || 'nil';

/**
 * "Is this claimed next year?": Yes or No, with a remark (Kunal, 25 Dec 2026). There is no suggested Table 13 beside
 * the typed one: either Table 13 is the ITC left unclaimed, or the remark says why it is not.
 */
export const ItcAnswerCard: React.FC = () => {
  const { readOnly, canEditReasons, financialYear, workings } = useWorkspace();
  const line = workings.diffs.find((d) => d.key === 'itc.t13');
  const a = useItcAnswer();
  const [pick, setPick] = useState<'yes' | 'no' | null>(a.answer);
  const [draft, setDraft] = useState(a.remark);
  useEffect(() => { setPick(a.answer); setDraft(a.remark); }, [a.answer, a.remark]);

  const choose = (p: 'yes' | 'no') => {
    setPick(p);
    if (p === 'yes' && (!draft.trim() || draft === a.remark)) setDraft(a.answer === 'yes' && a.remark ? a.remark : a.yesRemark);
    if (p === 'no' && draft === a.yesRemark) setDraft('');
  };
  const why = a.insideA ? 'Take the reversal out of 7H1 first.' : pick ? a.remarkProblem(pick === 'yes', draft) : 'Answer Yes or No.';
  const same = pick === a.answer && draft.trim() === a.remark.trim();
  const at = (f: (h: 'i' | 'c' | 's' | 'x') => FigTarget) => Object.fromEntries((['i', 'c', 's', 'x'] as const).map((h) => [h, f(h)]));
  const rows: FigRow[] = [
    { key: 'un', label: 'In the books, not claimed this year', values: { ...a.unclaimed }, links: at((h) => ({ ...itcWorkingRow('t13s', h), label: 'ITC reco › Claimed less than the books' })) },
    { key: 't13', code: '13', label: 'Claimed next year (Table 13)', values: { ...a.t13 }, links: at((h) => itcNextYear('t13', h)) },
    { key: 'gap', label: 'Difference', kind: 'total', values: { ...a.gap } },
  ];

  return (
    <>
      {a.insideA && (
        <InfoBanner
          tone="warn"
          className="py-1.5 text-xs"
          lead={`Reversal taken off twice: ${words(a.insideA)}.`}
          action={!readOnly ? <Button size="sm" variant="outline" onClick={() => { a.setInsideA(true); toast.success('Taken out of 7H1', { action: { label: 'Undo', onClick: () => a.setInsideA(false) } }); }}>Take it out of 7H1</Button> : undefined}
        >
          The books reversed this suspended ITC, and the GSTR-3B had already left it out of Table 4A (4B(2) does not show it), so 7H1 reduces 7J by it again.
        </InfoBanner>
      )}
      {a.insideAOut && (
        <InfoBanner
          tone="info"
          className="py-1.5 text-xs"
          lead={`Kept out of 7H1: ${words(a.insideAOut)}.`}
          action={!readOnly ? <Button size="sm" variant="ghost" onClick={() => a.setInsideA(false)}>Put it back</Button> : undefined}
        >
          The GSTR-3B had already left these reversals out of Table 4A.
        </InfoBanner>
      )}
      {a.asked && (
        <SectionCard
          title={`Not claimed in FY ${financialYear}: is all of it claimed next year?`}
          description="Yes, if next year’s GSTR-3B claims it all. No, if some of it will not be claimed: say why. Sign-off waits for the answer."
          excelRef="GSTR 9-INPUT row 28 · GSTR-9 Table 13"
          actions={a.answer
            ? <Badge variant="info">{a.answer === 'yes' ? 'Yes, claimed next year' : 'No, reason given'}</Badge>
            : <Badge variant="destructive">Answer needed</Badge>}
        >
          <FigureTable
            label="ITC not claimed this year against Table 13"
            firstHeader="Particulars"
            columns={HEADS.map(([h, n]) => ({ key: h, header: n }))}
            rows={rows}
          />
          {a.fromDuties && <InfoBanner tone="info" className="py-1.5 text-xs">Answered by the reason on Duties &amp; Taxes › Input for the year. An answer saved here takes its place on this line.</InfoBanner>}
          {a.problem && <InfoBanner tone="warn" className="py-1.5 text-xs">{a.problem}</InfoBanner>}
          <div role="radiogroup" aria-label="Is all of it claimed next year" className="flex flex-wrap gap-2">
            {(['yes', 'no'] as const).map((p) => (
              <Button key={p} type="button" size="sm" role="radio" aria-checked={pick === p} variant={pick === p ? 'default' : 'outline'} disabled={!canEditReasons || (readOnly && p === 'yes') || !!a.insideA}
                title={readOnly && canEditReasons && p === 'yes' ? 'Yes fills Table 13, a figure: unlock the year on Review first' : undefined} onClick={() => choose(p)}>
                {p === 'yes' ? `Yes, Table 13 is ${words(a.unclaimed)}` : 'No, it differs'}
              </Button>
            ))}
          </div>
          {pick && (
            <>
              <Textarea
                rows={3}
                value={draft}
                readOnly={!canEditReasons || (readOnly && pick === 'yes')}
                onChange={(e) => setDraft(e.target.value)}
                aria-label="Remark"
                placeholder={pick === 'no' ? 'Why Table 13 differs, e.g. which invoices will not be claimed and why' : 'Remark'}
              />
              {draft.trim() && a.line?.requiresReason && !line && <RemarkVerdictLine line={a.line} remark={draft} pick={a.pickFor(pick === 'yes')} saved={same} />}
              {pick === 'no' && line && draft.trim() && <RemarkVerdictLine line={line} remark={draft} />}
              {canEditReasons && !(readOnly && pick === 'yes') && (
                <div className="flex items-center justify-end gap-3">
                  {why && <span className="text-xs text-muted-foreground">{why}</span>}
                  <Button size="sm" disabled={!!why || same} onClick={() => { a.save(pick === 'yes', draft.trim()); toast.success('Answer saved'); }}>Save answer</Button>
                </div>
              )}
            </>
          )}
        </SectionCard>
      )}
    </>
  );
};

export default ItcAnswerCard;
