import React, { useMemo } from 'react';
import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { coveredByQuarter } from '@/lib/gstr9/qrmpQuarters';
import { FY_MONTHS, type MonthKey } from '@/lib/gstr9/types';
import { useWorkspace } from '../WorkspaceContext';
import { StepNotice } from '../notices/StepNotices';
import { JustifyControl, useDiffLine } from '../ui';
import { useGoStep } from './helpers';

/**
 * Where "AS PER 3B" comes from (§5 data-source rule): the as-filed GSTR-3B
 * pulled from the portal on the Portal data step — never the app's own
 * GSTR-3B — with a month count, a link to Portal › As-filed 3B (the one
 * place those figures are fetched or edited; they are read-only here), and the engine's
 * single "GSTR-3B not fetched for …" line (`missingKey`) when there is one.
 */
const PortalNote: React.FC<{ what: string; missingKey: 'dto.no3b' | 'dti.no3b'; quarterEnds: MonthKey[] }> = ({ what, missingKey, quarterEnds }) => {
  const { docs } = useWorkspace();
  const goStep = useGoStep();
  const missingLine = useDiffLine(missingKey);
  const counts = useMemo(() => {
    let fetched = 0;
    let typed = 0;
    let missing = 0;
    let covered = 0;
    FY_MONTHS.forEach((m) => {
      const src = docs.portal.monthMeta[m]?.source;
      if (!src && coveredByQuarter(quarterEnds, m)) covered += 1;
      else if (!src) missing += 1;
      else if (src === 'manual') typed += 1;
      else fetched += 1;
    });
    return { fetched, typed, missing, covered };
  }, [docs.portal.monthMeta, quarterEnds]);

  const parts = [
    counts.covered ? `${counts.fetched} GSTR-3Bs from the portal, ${counts.covered} more months in a quarterly one` : `${counts.fetched} of 12 months from the portal`,
    counts.typed ? `${counts.typed} typed` : null,
    counts.missing ? `${counts.missing} not fetched` : null,
  ].filter(Boolean);

  const gap = counts.missing || missingLine;
  return (
    <StepNotice
      id="as3b"
      level={gap ? 'todo' : 'note'}
      short={counts.missing ? `GSTR-3B not fetched for ${counts.missing} month${counts.missing === 1 ? '' : 's'}` : missingLine?.label ?? 'Where As per 3B comes from'}
      lead="As per 3B"
      action={
        <Button type="button" variant="link" className="h-auto gap-1 p-0 text-xs [&_svg]:size-3" onClick={() => goStep('portal', { portaltab: 'gstr3b', g3btab: 'reco' })}>
          Edit on Portal › As-filed 3B <ArrowRight aria-hidden="true" />
        </Button>
      }
    >
      is {what} of the <span className="font-medium">as-filed GSTR-3B</span> from the GST portal, never the app’s own GSTR-3B.{' '}
      <span className="tabular-nums">{parts.join(' · ')}.</span> Read-only here.
      {missingLine && (
        <span className="mt-1.5 flex flex-wrap items-center gap-2">
          <span><b className="font-semibold">{missingLine.label}.</b> Months with book figures but no 3B to compare; their differences are shown muted.</span>
          <JustifyControl lineKey={missingKey} />
        </span>
      )}
    </StepNotice>
  );
};

export default PortalNote;
