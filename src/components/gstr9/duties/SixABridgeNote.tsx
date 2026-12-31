import React, { useMemo } from 'react';
import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { FY_MONTHS, type MonthKey, type Tax } from '@/lib/gstr9/types';
import { inr } from '@/lib/gstr9/varianceStyle';
import { useWorkspace } from '../WorkspaceContext';
import { StepNotice } from '../notices/StepNotices';
import { useGoStep } from './helpers';

const LABEL: Record<MonthKey, string> = {
  apr: 'Apr', may: 'May', jun: 'Jun', jul: 'Jul', aug: 'Aug', sep: 'Sep',
  oct: 'Oct', nov: 'Nov', dec: 'Dec', jan: 'Jan', feb: 'Feb', mar: 'Mar',
};
const Z: Tax = { i: 0, c: 0, s: 0, x: 0 };
const add = (a: Tax, b?: Tax | null): Tax => (b ? { i: a.i + (b.i || 0), c: a.c + (b.c || 0), s: a.s + (b.s || 0), x: a.x + (b.x || 0) } : a);
const sub = (a: Tax, b: Tax): Tax => ({ i: a.i - b.i, c: a.c - b.c, s: a.s - b.s, x: a.x - b.x });
const big = (t: Tax) => Math.max(Math.abs(t.i), Math.abs(t.c), Math.abs(t.s), Math.abs(t.x)) > 0.5;
const heads = (t: Tax) => [['IGST', t.i], ['CGST', t.c], ['SGST', t.s], ['Cess', t.x]]
  .filter(([, v]) => Math.abs(v as number) > 0.005).map(([h, v]) => `${h} ${inr(v as number)}`).join(', ') || 'nil';

/**
 * Why "As per 3B" here differs from GSTR-9 6A on Portal data (17 Dec 2026, Vijayan Pandya FY 2025-26).
 * The portal's 6A sums the GSTR-3B 4A as claimed (all five rows, before any reversal); "As per 3B" here is
 * 4A(1) + 4A(4) + 4A(5) less 4B(1) and 4B(2). So 6A = As per 3B + 4B(1) + 4B(2) + 4A(2) / 4A(3) (RCM).
 * The reversals go to GSTR-9 Table 7 and a reclaim (3B 4D(1), already inside 4A(5)) is why a credit
 * reversed and reclaimed in the same year counts twice in 6A. Shown only when the two differ.
 */
const SixABridgeNote: React.FC = () => {
  const { docs } = useWorkspace();
  const goStep = useGoStep();
  const b = useMemo(() => {
    let net = Z, gross = Z, rev = Z, reclaim = Z;
    const revMonths: string[] = [];
    const reclaimMonths: string[] = [];
    FY_MONTHS.forEach((m) => {
      const p = docs.portal.months[m];
      if (!p) return;
      net = add(net, p.itcExclRcm);
      gross = add(gross, p.itc4aTotal);
      const r = add(add(Z, p.itc4b1), p.itc4b2);
      if (big(r)) revMonths.push(`${LABEL[m]} ${heads(r)}`);
      rev = add(rev, r);
      if (p.itc4dReclaim && big(p.itc4dReclaim)) reclaimMonths.push(`${LABEL[m]} ${heads(p.itc4dReclaim)}`);
      reclaim = add(reclaim, p.itc4dReclaim);
    });
    const rcm = sub(sub(gross, net), rev);
    const t6A = docs.portal.gstr9?.t6A ?? null;
    return { net, gross, rev, reclaim, rcm, t6A, revMonths, reclaimMonths };
  }, [docs.portal.months, docs.portal.gstr9]);

  if (!big(sub(b.gross, b.net))) return null;
  const sixA = b.t6A && big(b.t6A) ? b.t6A : b.gross;
  const ties = !big(sub(sixA, b.gross));

  return (
    <StepNotice
      id="6a"
      level="note"
      short="Why 6A is higher than As per 3B"
      lead="Why GSTR-9 6A is higher than As per 3B."
      action={
        <Button type="button" variant="link" className="h-auto gap-1 p-0 text-xs [&_svg]:size-3" onClick={() => goStep('portal', { portaltab: 'gstr3b', g3btab: 'reco' })}>
          See each month <ArrowRight aria-hidden="true" />
        </Button>
      }
    >
      <span className="tabular-nums">
        6A {heads(b.gross)} = As per 3B {heads(b.net)} + reversed in 3B 4B(1) / 4B(2) {heads(b.rev)}
        {big(b.rcm) ? ` + RCM 4A(2) / 4A(3) ${heads(b.rcm)}` : ''}.
      </span>{' '}
      <details className="inline [&[open]]:block">
        <summary className="inline cursor-pointer text-[11px] font-medium text-primary hover:underline">more</summary>
        <span className="mt-1 block space-y-1">
          <span className="block">
            The portal’s 6A is the year’s GSTR-3B <span className="font-medium">4A as claimed</span>, before any reversal ({heads(b.gross)}
            {ties ? '' : `; the pulled 6A reads ${heads(sixA)}`}). “As per 3B” here is the credit kept after 4B(1) and 4B(2), RCM left out.
          </span>
          {b.revMonths.length > 0 && <span className="block text-muted-foreground">Reversed: {b.revMonths.join(' · ')}. These go to GSTR-9 Table 7, not off 6A.</span>}
          {b.reclaimMonths.length > 0 && (
            <span className="block text-muted-foreground">
              Reclaimed in 4D(1), already inside that month’s 4A(5): {b.reclaimMonths.join(' · ')}. A credit reversed and reclaimed in the same year is in 6A twice; Table 7 takes the reversal back out.
            </span>
          )}
        </span>
      </details>
    </StepNotice>
  );
};

export default SixABridgeNote;
