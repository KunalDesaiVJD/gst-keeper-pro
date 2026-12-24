import React, { useState } from 'react';
import { ArrowRight, BookOpenCheck, CheckCircle2, ChevronDown, ChevronUp, CircleDashed } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { hsnCheck } from '@/lib/gstr9/hsnCheck';
import { dutyMayEdit } from '@/lib/gstr9/sourceLock';
import { useAuth } from '@/contexts/AuthContext';
import { useWorkspace } from '../WorkspaceContext';
import { useGoStep } from '../gstr9form/hooks';

// The in-app guide to the GSTR-1A effect (Kunal, 11 Dec 2026; docs/GSTR9_9C_WORKINGS.md §6 position 48).
// The full panel heads Outward reco › GSTR-1A effect; the pointer sits on the books-vs-portal lines
// (Tables 4 and 5, Annexure-1, 4N vs Table 9) and their disposition picker, and opens that tab.

/** Opens Outward reco on a tab (`gstr1a` = the GSTR-1A effect, `compare` = Books vs GSTR-9). */
export const useGoOutwardTab = () => {
  const goStep = useGoStep();
  return (tab: 'gstr1a' | 'compare' | 'prevfy') => goStep('outward', { outwardtab: tab });
};

/** The lines whose difference a GSTR-1A can explain. */
export const isGstr1aLine = (key: string): boolean =>
  (key.startsWith('out.') && key !== 'out.portal') || key.startsWith('g9.t5.') || key === 'ann1.income' || key === 'g9.4n9';

/** One line and a button to the guide, for a books-vs-portal difference. */
export const Gstr1aPointer: React.FC<{ onGo?: () => void; className?: string }> = ({ onGo, className }) => {
  const go = useGoOutwardTab();
  return (
    <div className={cn('rounded-md border border-primary/30 bg-primary/5 px-2 py-1.5 text-[11px] leading-snug', className)}>
      <span className="font-semibold">Caused by a GSTR-1A?</span> Books and GSTR-3B carry the supply, but the portal's Table 4 / 5 row
      differs because a GSTR-1A added, moved or took it off. Do not pick a disposition: give the effect on Outward reco › GSTR-1A
      effect and the line ties by figure.{' '}
      <button
        type="button"
        className="inline-flex items-center font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => { onGo?.(); go('gstr1a'); }}
      >
        Open the step-by-step guide <ArrowRight className="ml-0.5 h-3 w-3" aria-hidden />
      </button>
    </div>
  );
};

/** Opens Previous FY supplies from a line that entry changed (24 Dec 2026). */
export const PrevFyPointer: React.FC<{ onGo?: () => void }> = ({ onGo }) => {
  const go = useGoOutwardTab();
  return (
    <button
      type="button"
      className="inline-flex items-center text-[11px] font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={() => { onGo?.(); go('prevfy'); }}
    >
      Open Previous FY supplies <ArrowRight className="ml-0.5 h-3 w-3" aria-hidden />
    </button>
  );
};

const Step: React.FC<{ n: number; title: string; done?: boolean | null; children: React.ReactNode }> = ({ n, title, done, children }) => (
  <li className="flex gap-2.5">
    <span
      className={cn(
        'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums',
        done ? 'bg-success/15 text-success-strong' : 'bg-primary/10 text-primary',
      )}
      aria-hidden
    >
      {done ? <CheckCircle2 className="h-3.5 w-3.5" /> : n}
    </span>
    <div className="min-w-0 flex-1 space-y-0.5">
      <div className="text-xs font-semibold text-foreground">
        {title}
        {done === false && <CircleDashed className="ml-1 inline h-3 w-3 text-muted-foreground" aria-label="not yet" />}
      </div>
      <div className="text-xs leading-snug text-muted-foreground">{children}</div>
    </div>
  </li>
);

const EXAMPLE: Array<[string, string, string, string, string]> = [
  ['4A', 'B2B taxable supplies', '+8,000', '+720', '+720'],
];

/** The full guide, at the head of Outward reco › GSTR-1A effect. Open until an effect is entered. */
export const Gstr1aGuide: React.FC = () => {
  const { workings, docs, role } = useWorkspace();
  const go = useGoOutwardTab();
  const inUse = workings.g9.g1a.inUse;
  const [open, setOpen] = useState(!inUse);
  const { can } = useAuth();
  const canType = dutyMayEdit('gstr9', 'g1a', can);
  const named = !!docs.gstr9.g1a?.note?.trim();
  const outwardOpen = workings.stepOpen.outward;
  const hsn = hsnCheck(workings);

  return (
    <section className="rounded-md border border-primary/30 bg-primary/5" aria-label="How to give the GSTR-1A effect">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <BookOpenCheck className="h-4 w-4 shrink-0 text-primary" aria-hidden />
        <span className="flex-1 text-xs font-semibold text-foreground">How to give the GSTR-1A effect: step by step</span>
        <span className="text-[11px] font-medium text-primary">{open ? 'Hide' : 'Show'}</span>
        {open ? <ChevronUp className="h-3.5 w-3.5 text-primary" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5 text-primary" aria-hidden />}
      </button>
      {open && (
        <div className="space-y-3 border-t border-primary/20 px-3 pb-3 pt-2.5">
          <ol className="space-y-2.5">
            <Step n={1} title="Use it only for a GSTR-1A">
              The books and the GSTR-3B include the supply, but the portal's auto-populated GSTR-9 Table 4 or 5 row differs because a
              GSTR-1A added, moved or took off the supply and the system-computed GSTR-9 does not carry it. A supply whose tax was paid
              through DRC-03 is not a GSTR-1A: leave this tab and pick "Paid through DRC-03" on the difference line instead.
            </Step>
            <Step n={2} title="Saving it needs the duty GSTR-1A effect" done={null}>
              The effect changes the portal's figures, so the cells are locked for every other user.{' '}
              {canType ? (
                <span className="font-medium text-foreground">You can type it.</span>
              ) : (
                <span className="font-medium text-foreground">Ask someone with the duty GSTR-1A effect to enter it; the steps below show them what to type.</span>
              )}
            </Step>
            <Step n={3} title="Enter the signed value and tax on the affected row" done={inUse}>
              Type on the row the GSTR-1A changed: <span className="font-medium text-foreground">+</span> when the portal is short of
              it, <span className="font-medium text-foreground">−</span> when the portal is over. Give the value and each tax head.
              Example, V J Desai: a GSTR-1A added a B2B invoice of ₹8,000 at 18% within the State.
              <div className="mt-1.5 overflow-x-auto">
                <table className="w-full min-w-[420px] border-collapse text-[11px] tabular-nums">
                  <thead>
                    <tr className="bg-primary/10 text-left text-foreground">
                      <th className="border border-primary/20 px-2 py-1 font-semibold">Row</th>
                      <th className="border border-primary/20 px-2 py-1 font-semibold">Particulars</th>
                      <th className="border border-primary/20 px-2 py-1 text-right font-semibold">Value</th>
                      <th className="border border-primary/20 px-2 py-1 text-right font-semibold">IGST</th>
                      <th className="border border-primary/20 px-2 py-1 text-right font-semibold">CGST</th>
                      <th className="border border-primary/20 px-2 py-1 text-right font-semibold">SGST</th>
                    </tr>
                  </thead>
                  <tbody className="bg-background text-foreground">
                    {EXAMPLE.map(([row, label, v, c, s]) => (
                      <tr key={row}>
                        <td className="border border-primary/20 px-2 py-1 font-medium">{row}</td>
                        <td className="border border-primary/20 px-2 py-1">{label}</td>
                        <td className="border border-primary/20 px-2 py-1 text-right">{v}</td>
                        <td className="border border-primary/20 px-2 py-1 text-right text-muted-foreground">—</td>
                        <td className="border border-primary/20 px-2 py-1 text-right">{c}</td>
                        <td className="border border-primary/20 px-2 py-1 text-right">{s}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-1">
                A supply the GSTR-1A moved between rows is two entries that net to nil: exports with tax turned into exports under LUT
                are 4C −value and −IGST, and 5A +value.
              </div>
            </Step>
            <Step n={4} title="Name the GSTR-1A: month and ARN" done={named}>
              In the box under the grid, write which GSTR-1A it is (return month and ARN) and what it changed, and keep the GSTR-1A
              copy on file. This is the remark the reviewer and the officer read.
            </Step>
            <Step n={5} title="Check that the figures now tie" done={inUse ? outwardOpen === 0 && hsn.ok : false}>
              On{' '}
              <button type="button" className="font-medium text-primary hover:underline" onClick={() => go('compare')}>
                Books vs GSTR-9 (Table 4)
              </button>
              , column (B) now reads portal + effect and the row's difference is nil, so its books-vs-portal line closes by figure
              {outwardOpen > 0 ? ` (${outwardOpen} line${outwardOpen === 1 ? '' : 's'} on Outward reco still open)` : ' (no line open on Outward reco)'}.
              Then check that Table 17 (HSN) still equals 5N − 5F + 10 − 11: {hsn.ok ? 'it ties.' : hsn.detail}
            </Step>
            <Step n={6} title="Before filing: edit the same row on the portal GSTR-9" done={null}>
              The portal's system-computed GSTR-9 does not carry the GSTR-1A, so on the GST portal edit the same Table 4 / 5 row by
              the same amounts before you file. The filed GSTR-9 then differs from the system-computed one by exactly this effect,
              explained by the GSTR-1A named in step 4.
            </Step>
          </ol>
        </div>
      )}
    </section>
  );
};
