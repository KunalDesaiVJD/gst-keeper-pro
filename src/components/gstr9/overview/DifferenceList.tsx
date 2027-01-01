import React, { useMemo, useState } from 'react';
import { ArrowUpRight, CheckCircle2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/gstr9/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList } from '@/components/ui/tabs';
import type { DiffLine } from '@/lib/gstr9/engine';
import { fmtMoney } from '../grid/money';
import { JustifyControl, SectionCard } from '../ui';
import { EffectChip } from '../remarks/RemarkEffectPanel';
import { useRemarksToCheck } from '../remarks/RemarkTallyNote';
import { RemarkVerdictLine } from '../remarks/DifferencePanel';
import { sharedFrom, sharedText, waitsWords } from '@/lib/gstr9/sharedRemarks';
import { useWorkspace } from '../WorkspaceContext';
import { StepTab, TAB_LIST_CLASS } from '../reco/StepTabs';
import { fmtWhen, rupeesShort, STEP_META, stepMeta, useGoToStep } from './steps';
import { useGoFigure } from '../figure/FigLink';
import { diffTarget } from '../figure/targetsFinish';

type Filter = 'open' | 'all' | 'justified' | 'remark';

const HEADS = [
  ['i', 'IGST'],
  ['c', 'CGST'],
  ['s', 'SGST'],
  ['x', 'Cess'],
] as const;

const hasText = (d: DiffLine) => !!d.justification?.text?.trim() || !!d.shared?.closes;

/** A difference figure: red only when it is what keeps the line open. */
const Amount: React.FC<{ v: number; tol: number; loud: boolean }> = ({ v, tol, loud }) => {
  const a = Math.abs(v);
  return (
    <span className={cn('tabular-nums', a < 0.005 ? 'text-muted-foreground' : loud && a > tol ? 'font-medium text-destructive-strong' : 'text-foreground')}>
      {fmtMoney(v)}
    </span>
  );
};

/** Every difference line of the working, grouped by step, with its status and reason. */
export const DifferenceList: React.FC = () => {
  const { workings: w } = useWorkspace();
  const go = useGoToStep();
  const goFig = useGoFigure();
  const [filter, setFilter] = useState<Filter>('open');

  const toCheck = useRemarksToCheck();

  const counts = useMemo(
    () => ({
      open: w.diffs.filter((d) => d.open || d.untied).length,
      justified: w.diffs.filter(hasText).length,
      quiet: w.diffs.filter((d) => !d.open && !hasText(d)).length,
      all: w.diffs.length,
    }),
    [w.diffs],
  );
  const groups = useMemo(() => {
    const pick = (d: DiffLine) => (filter === 'open' ? d.open || !!d.untied : filter === 'justified' ? hasText(d) : filter === 'remark' ? toCheck.includes(d) : true);
    return STEP_META.map((s) => ({ step: s, lines: w.diffs.filter((d) => d.step === s.key && pick(d)) })).filter((g) => g.lines.length > 0);
  }, [w.diffs, filter, toCheck]);

  const empty =
    filter === 'open'
      ? `No open differences. Every line is matched, within ${rupeesShort(w.tolerance)} on each head, or has a reason — the year can be locked.`
      : filter === 'justified'
        ? 'No line has a reason yet.'
        : filter === 'remark'
          ? 'Every remark that names figures tallies with its difference.'
        : 'No difference lines yet — they appear as figures are entered.';

  return (
    <SectionCard
      title="Differences"
      description={`${counts.open} open · ${counts.justified} justified · ${counts.quiet} matched, within ${rupeesShort(w.tolerance)} or for information. Each line reads in the direction shown (e.g. Books − 3B).`}
      actions={
        <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}>
          <TabsList className={TAB_LIST_CLASS} aria-label="Show">
            <StepTab value="open">
              Open
              <Badge variant={counts.open ? 'destructive' : 'secondary'} className="h-4 px-1.5 text-[10px] leading-none">{counts.open}</Badge>
            </StepTab>
            <StepTab value="all">
              All <span className="tabular-nums text-muted-foreground">{counts.all}</span>
            </StepTab>
            <StepTab value="justified">
              Justified <span className="tabular-nums text-muted-foreground">{counts.justified}</span>
            </StepTab>
            {(toCheck.length > 0 || filter === 'remark') && (
              <StepTab value="remark">
                Remark to check
                <Badge variant={toCheck.length ? 'warning' : 'secondary'} className="h-4 px-1.5 text-[10px] leading-none">{toCheck.length}</Badge>
              </StepTab>
            )}
          </TabsList>
        </Tabs>
      }
    >
      {groups.length === 0 ? (
        <div className="flex items-center gap-2 rounded-md border border-dashed px-4 py-6 text-sm text-muted-foreground">
          {filter === 'open' && <CheckCircle2 className="h-4 w-4 shrink-0 text-success-strong" />}
          {empty}
        </div>
      ) : (
        // Scrolls inside itself (header pinned), so the list fills the screen below the tabs instead of making the page tall.
        <div className="relative overflow-auto rounded-md border" style={{ maxHeight: 'max(320px, calc(100vh - 330px))' }}>
          <table className="w-full min-w-[980px] border-collapse text-sm" aria-label="Difference lines">
            <thead className="sticky top-0 z-10 bg-muted shadow-[0_1px_0_hsl(var(--border))]">
              <tr className="text-muted-foreground">
                <th scope="col" className="border-b px-2 py-1.5 text-left font-semibold">Line</th>
                <th scope="col" className="w-32 border-b px-2 py-1.5 text-left font-semibold">Direction</th>
                <th scope="col" className="w-28 border-b px-2 py-1.5 text-right font-semibold">Value</th>
                {HEADS.map(([h, label]) => (
                  <th key={h} scope="col" className="w-24 border-b px-2 py-1.5 text-right font-semibold">{label}</th>
                ))}
                <th scope="col" className="w-32 border-b px-2 py-1.5 text-right font-semibold">Status</th>
                <th scope="col" className="w-10 border-b px-1 py-1.5"><span className="sr-only">Go to step</span></th>
              </tr>
            </thead>
            <tbody>
              {groups.map(({ step, lines }) => (
                <React.Fragment key={step.key}>
                  <tr className="bg-muted/50">
                    <td colSpan={9} className="border-b px-2 py-1">
                      <button
                        type="button"
                        onClick={() => go(step.key)}
                        className="inline-flex items-center gap-1.5 rounded text-xs font-semibold hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span className="flex h-4 w-4 items-center justify-center rounded-full bg-background text-[9px] text-muted-foreground">{step.n}</span>
                        {step.label}
                        <span className="font-normal text-muted-foreground">· {lines.length} line{lines.length === 1 ? '' : 's'}</span>
                      </button>
                    </td>
                  </tr>
                  {lines.map((d) => {
                    const j = d.justification;
                    const text = j?.text?.trim();
                    return (
                      <tr key={d.key} className={cn('align-top', d.open && 'bg-destructive/5')}>
                        <td className="border-b px-2 py-1.5">
                          <div className="font-medium text-foreground">{d.label}</div>
                          <div className="text-[11px] text-muted-foreground">
                            {d.aLabel} vs {d.bLabel}
                            {d.informational && <Badge variant="outline" className="ml-1.5 h-4 px-1 text-[9px] font-normal">For information</Badge>}
                          </div>
                          {text && (
                            <details className="group mt-0.5 text-[11px]">
                              <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden" title="Show the whole remark">
                                <p className="line-clamp-1 whitespace-pre-wrap text-foreground group-open:line-clamp-none">{text}</p>
                              </summary>
                              <EffectChip line={d} effect={j?.effect} text={text} />
                              <p className="text-muted-foreground">{j?.by ? `${j.by} · ` : ''}{fmtWhen(j?.at)}</p>
                            </details>
                          )}
                          {text && <RemarkVerdictLine line={d} remark={text} saved />}
                          {(!text || d.shared?.closes) && d.shared && (d.shared.waits
                            ? <p className="mt-0.5 text-[11px] text-muted-foreground">{waitsWords(d.shared)}</p>
                            : <p className="mt-0.5 line-clamp-2 text-[11px]" title={sharedText(d.shared)}>{sharedText(d.shared)} <span className="text-muted-foreground">· from {sharedFrom(d.shared)}</span></p>)}
                        </td>
                        <td className="border-b px-2 py-1.5 text-muted-foreground">{d.direction}</td>
                        <td className="border-b px-2 py-1.5 text-right">
                          {d.hasTaxable ? <Amount v={d.diff.t} tol={w.tolerance} loud={d.open} /> : <span className="text-muted-foreground">—</span>}
                        </td>
                        {HEADS.map(([h]) => (
                          <td key={h} className="border-b px-2 py-1.5 text-right">
                            {d.hasTax ? <Amount v={d.diff[h]} tol={w.tolerance} loud={d.open} /> : <span className="text-muted-foreground">—</span>}
                          </td>
                        ))}
                        <td className="border-b px-2 py-1 text-right">
                          <JustifyControl lineKey={d.key} />
                        </td>
                        <td className="border-b px-1 py-0.5 text-center">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            aria-label={`Go to ${stepMeta(d.step).label}`}
                            title={`Go to ${stepMeta(d.step).label}`}
                            // Opens the row the line sits on (its status control), not only its step.
                            onClick={() => goFig(diffTarget(d))}
                          >
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SectionCard>
  );
};

export default DifferenceList;
