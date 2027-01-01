import React, { useMemo } from 'react';
import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { GSTR9C_T5_KEYS, GSTR9C_T5_SUB, Gstr9cT5Key } from '@/lib/gstr9/types';
import { fmtMoney } from '../grid/money';
import { Note, SectionCard } from '../ui';
import { useWorkspace } from '../WorkspaceContext';
import { frozenTitle } from '@/lib/gstr9/lastYear';
import { useFrozenRow } from '../lastyear/Frozen';
import { ReasonsBox } from './bits';
import { FormGrid } from './FormGrid';
import { amount, C9_GRID_MAX_H, FormLine, g9Line, n0, useGoToStep } from './formLines';
import { builderAdvance, c9Row, g9T4N, g9T5, g9TotalTurnover, salesAudit, salesCapitalGoods } from './sourceTargets';
import type { FigTarget } from '@/lib/gstr9/figureLinks';

const T5_LABEL: Record<'A' | Gstr9cT5Key | 'P' | 'Q' | 'R', string> = {
  A: 'Turnover (including exports) as per audited financial statement',
  B: 'Unbilled revenue at the beginning of the FY',
  C: 'Unadjusted advances at the end of the FY',
  D: 'Deemed supply under Schedule I',
  E: 'Credit notes issued after the end of the FY but reflected in the annual return',
  F: 'Trade discounts accounted for in the financials but not permissible under GST',
  G: 'Turnover from April 2017 to June 2017',
  H: 'Unbilled revenue at the end of the FY',
  I: 'Unadjusted advances at the beginning of the FY',
  J: 'Credit notes accounted for in the financials but not permissible under GST',
  K: 'Adjustments on account of supply of goods by SEZ units to DTA units',
  L: 'Turnover for the period under composition scheme',
  M: 'Adjustments in turnover under section 15 and rules thereunder',
  N: 'Adjustments in turnover due to foreign exchange fluctuation',
  O: 'Adjustment in turnover due to reasons not listed above',
  P: 'Annual turnover after adjustments',
  Q: 'Turnover as declared in annual return (GSTR-9)',
  R: 'Un-reconciled turnover',
};

/** Rows the Builder advance roll-forward fills while it is on (builderAdvances.ts). */
const BUILDER_ROWS: Gstr9cT5Key[] = ['B', 'C', 'H', 'I', 'J', 'O'];

/** Rows the offline utility lets go either way. */
const T5_EITHER: Gstr9cT5Key[] = ['M', 'N', 'O'];
const signOf = (k: Gstr9cT5Key): string => (T5_EITHER.includes(k) ? '(+/−)' : GSTR9C_T5_SUB.includes(k) ? '(−)' : '(+)');

const T7_LABEL = {
  A: 'Annual turnover after adjustments (from 5P)',
  B: 'Value of exempted, nil rated, non-GST supplies, no-supply turnover',
  C: 'Zero rated supplies without payment of tax',
  D: 'Supplies on which tax is to be paid by recipient on reverse charge',
  D1: 'Supplies on which tax is to be paid by e-commerce operators u/s 9(5)',
  E: 'Taxable turnover as per adjustments above',
  F: 'Taxable turnover as per liability declared in annual return (GSTR-9)',
  G: 'Unreconciled taxable turnover',
} as const;

/** Where 7B–7D1 come from: the GSTR-9 Table 5 row (the first of a sum). */
const T7_LINK: Record<'B' | 'C' | 'D' | 'D1', FigTarget> = { B: g9T5('5D'), C: g9T5('5A'), D: g9T5('5C'), D1: g9T5('5C1') };

const T7_SOURCE: Record<'B' | 'C' | 'D' | 'D1', { short: string; title: string }> = {
  B: { short: 'GSTR-9 5D+5E+5F', title: 'GSTR-9 5D exempted + 5E nil rated + 5F non-GST (books, Sales Part B)' },
  C: { short: 'GSTR-9 5A+5B', title: 'GSTR-9 5A exports + 5B SEZ supplies without payment of tax (books, Sales Part B)' },
  D: { short: 'GSTR-9 5C', title: 'GSTR-9 5C supplies on which the recipient pays tax on reverse charge (books, Sales Part B)' },
  D1: { short: 'GSTR-9 5C1', title: 'GSTR-9 5C1 supplies on which the e-commerce operator pays tax u/s 9(5) (books, Sales Part B)' },
};

/** Part II — Tables 5 and 6: reconciliation of gross turnover. */
export const Table5Card: React.FC = () => {
  const { docs, workings, client } = useWorkspace();
  const go = useGoToStep();
  const C = docs.gstr9c;
  const frozen = useFrozenRow();
  const W = workings.gstr9c;
  const BA = W.builderAdv;
  const isBuilder = client.regular_sub_type === 'Builder';
  const def = W.defaults;
  const auditMissing = workings.sales.auditReportTotal === null;
  const notInG9 = workings.sales.partBByNature.not_in_gstr9;
  const notInG9Total = n0(notInG9?.pos) + n0(notInG9?.neg);

  const t5Lines = useMemo<FormLine[]>(() => {
    const lines: FormLine[] = [
      {
        id: 'A',
        code: '5A',
        label: T5_LABEL.A,
        mode: 'override',
        heads: ['t'],
        stored: amount(C.t5A),
        def: { t: def.t5A },
        fKey: 't5A',
        write: (d, v) => ({ ...d, t5A: v ? n0(v.t) : null }),
        link: salesAudit(auditMissing ? 'total' : 'report'),
        source: auditMissing ? 'Books A+B' : 'Audit report',
        sourceTitle: auditMissing
          ? 'Books: Sales Part A + Part B (PL-OUTPUT D52) — no audit-report total entered on the Sales step'
          : 'Total income as per the audit report (Sales step, PL-OUTPUT D54)',
      },
    ];
    GSTR9C_T5_KEYS.forEach((k) => {
      const sub = GSTR9C_T5_SUB.includes(k);
      if (BA && BUILDER_ROWS.includes(k)) {
        lines.push({
          id: k,
          code: `5${k}`,
          label: T5_LABEL[k],
          hint: signOf(k),
          mode: 'computed',
          heads: ['t'],
          shown: { t: n0(BA.t5[k as keyof typeof BA.t5]) },
          link: builderAdvance(k),
          source: 'Advances',
          sourceTitle: 'From the Builder advance roll-forward (Sales › Advances)',
        });
      } else if ((k === 'B' || k === 'I') && frozen(`5${k}`)) {
        lines.push({
          id: k,
          code: `5${k}`,
          label: T5_LABEL[k],
          hint: signOf(k),
          mode: 'computed',
          heads: ['t'],
          shown: { t: n0(C.t5[k]) },
          source: 'Last year, frozen',
          sourceTitle: frozenTitle(frozen(`5${k}`)!),
        });
      } else lines.push({
        id: k,
        code: `5${k}`,
        label: T5_LABEL[k],
        hint: signOf(k),
        mode: 'typed',
        heads: ['t'],
        stored: { t: n0(C.t5[k]) },
        fKey: `t5.${k}`,
        write: (d, v) => ({ ...d, t5: { ...d.t5, [k]: n0(v?.t) } }),
        warn: sub ? (_h, v) => (v < 0 ? 'Enter this as a positive amount — the form subtracts it.' : null) : undefined,
      });
      // 5O also carries capital goods sold outside the P&L revenue (Annexure-5), added to what is typed above.
      if (k === 'O' && (def.t5OCg || (C.t5OCg !== null && C.t5OCg !== undefined))) {
        lines.push({
          id: 'Ocg',
          code: '5O+',
          label: 'of which: capital goods sold outside the P&L revenue (added to 5O)',
          mode: 'override',
          heads: ['t'],
          stored: amount(C.t5OCg ?? null),
          def: { t: def.t5OCg },
          fKey: 't5OCg',
          write: (d, v) => ({ ...d, t5OCg: v ? n0(v.t) : null }),
          link: salesCapitalGoods,
          source: 'Annexure-5',
          sourceTitle: 'Sale value of capital goods sold this year that are not in a Sales ledger (Sales · Capital goods sold)',
        });
      }
    });
    lines.push(
      {
        id: 'P',
        code: '5P',
        label: T5_LABEL.P,
        hint: '(A + B + C + D − E + F − G − H − I + J − K − L + M + N + O)',
        mode: 'computed',
        heads: ['t'],
        shown: { t: W.t5.P },
        emphasis: 'total',
      },
      W.g9Tie.legacy
        ? {
          id: 'Q',
          code: '5Q',
          label: T5_LABEL.Q,
          mode: 'override',
          heads: ['t'],
          // A working locked before 10 Dec 2026: typed from the filed GSTR-9 (filedG9, 28 Nov 2026).
          stored: amount(C.filedG9?.turnover ?? null),
          def: { t: W.g9Tie.working.turnover },
          fKey: 'filedG9.turnover',
          write: (d, v) => ({ ...d, t5Q: null, filedG9: { ...(d.filedG9 ?? {}), turnover: v ? n0(v.t) : null } }),
          link: g9TotalTurnover,
          source: 'GSTR-9 working',
          sourceTitle: 'Type 5Q from the filed GSTR-9 (5N + 10 − 11), paise included',
          tieKey: 'gstr9c.g9filed.5Q',
        }
        : g9Line({ id: 'Q', code: '5Q', label: T5_LABEL.Q, heads: ['t'], shown: { t: W.t5.Q }, filed: W.g9Tie.filed.turnover !== null, tieKey: 'gstr9c.g9filed.5Q', link: g9TotalTurnover, formula: '5N + 10 − 11' }),
      {
        id: 'R',
        code: '5R',
        label: T5_LABEL.R,
        hint: '(Q − P)',
        mode: 'computed',
        heads: ['t'],
        shown: { t: W.t5.R },
        emphasis: 'diff',
        diffKey: 'gstr9c.5R',
      },
    );
    return lines;
  }, [C.t5A, C.t5, C.filedG9, C.t5OCg, def.t5A, def.t5OCg, W.t5.P, W.t5.R, W.g9Tie, BA, auditMissing, frozen]);

  return (
    <SectionCard
      title="Table 5 · Reconciliation of gross turnover"
      description="Audited turnover adjusted to what the annual return declares. Type the adjustments as positive amounts; the sign shown is applied."
      excelRef="9C utility PT II (5) · 5A ← PL-OUTPUT D54"
    >
      {isBuilder && (
        <Note tone={BA ? 'info' : 'warn'}>
          {BA
            ? '5B, 5C, 5H, 5I, 5J and 5O come from the Builder advance roll-forward.'
            : 'Builder client: fill the advance roll-forward first, and it fills 5B, 5C, 5H, 5I, 5J and 5O.'}
          <Button type="button" variant="link" size="sm" className="ml-1 h-auto p-0 text-xs" onClick={() => go('sales', { salestab: 'advances' })}>
            Open Sales › Advances <ArrowRight className="ml-0.5 h-3 w-3" />
          </Button>
        </Note>
      )}
      {C.t5A === null && auditMissing && (
        <Note tone="warn">
          No audit-report total has been entered on the Sales step, so 5A uses books Part A + Part B ({fmtMoney(workings.sales.total)}).
          <Button type="button" variant="link" size="sm" className="ml-1 h-auto p-0 text-xs" onClick={() => go('sales')}>
            Open Sales <ArrowRight className="ml-0.5 h-3 w-3" />
          </Button>
        </Note>
      )}
      {Math.abs(notInG9Total) >= 0.005 && (
        <Note>
          {fmtMoney(notInG9Total)} of Part B income is tagged “Not reportable in GSTR-9”. It sits inside 5A but not in 5Q — if it is not turnover, remove it through
          5O so it does not show up as an un-reconciled difference.
        </Note>
      )}
      <FormGrid label="GSTR-9C Table 5" lines={t5Lines} heads={['t']} headLabels={{ t: 'Amount (₹)' }} maxHeight={C9_GRID_MAX_H} pinLast />
      <Note tone="position">
        {W.g9Tie.legacy
          ? <>5Q is typed from the filed GSTR-9 (5N + 10 − 11); until then it shows the working's GSTR-9, where 5N is 4N + 5M − 4G − 4G1.</>
          : <>5Q is the filed GSTR-9's 5N + 10 − 11, read from the portal and never typed; until it is pulled it shows the working's GSTR-9, where 5N is 4N + 5M − 4G − 4G1.</>}
      </Note>
      <ReasonsBox field="t6Reasons" code="6" title="Reasons for un-reconciled difference in annual gross turnover" diffKey="gstr9c.5R" />
    </SectionCard>
  );
};

/** Part II — Tables 7 and 8: reconciliation of taxable turnover. */
export const Table7Card: React.FC = () => {
  const { docs, workings } = useWorkspace();
  const C = docs.gstr9c;
  const W = workings.gstr9c;
  const def = W.defaults;

  const t7Lines = useMemo<FormLine[]>(() => {
    const over = (k: 'B' | 'C' | 'D' | 'D1'): FormLine => ({
      id: k,
      code: `7${k}`,
      label: T7_LABEL[k],
      mode: 'override',
      heads: ['t'],
      stored: amount(C.t7?.[k]),
      def: { t: def.t7[k] },
      fKey: `t7.${k}`,
      write: (d, v) => ({ ...d, t7: { ...d.t7, [k]: v ? n0(v.t) : null } }),
      link: T7_LINK[k],
      source: T7_SOURCE[k].short,
      sourceTitle: T7_SOURCE[k].title,
    });
    return [
      { id: 'A', code: '7A', label: T7_LABEL.A, mode: 'computed', heads: ['t'], shown: { t: W.t7.A }, source: '= 5P', link: c9Row('5', 'P', 't') },
      over('B'),
      over('C'),
      over('D'),
      over('D1'),
      { id: 'E', code: '7E', label: T7_LABEL.E, hint: '(A − B − C − D − D1)', mode: 'computed', heads: ['t'], shown: { t: W.t7.E }, emphasis: 'total' },
      W.g9Tie.legacy
        ? {
          id: 'F',
          code: '7F',
          label: T7_LABEL.F,
          mode: 'override',
          heads: ['t'],
          stored: amount(C.t7F),
          def: { t: def.t7.F },
          fKey: 't7F',
          write: (d, v) => ({ ...d, t7F: v ? n0(v.t) : null }),
          link: g9T4N,
          source: 'GSTR-9 4N−4G−4G1+10−11',
          sourceTitle: 'GSTR-9 taxable turnover: 4N − 4G − 4G1 + Table 10 − Table 11',
        }
        : g9Line({ id: 'F', code: '7F', label: T7_LABEL.F, heads: ['t'], shown: { t: W.t7.F }, filed: W.g9Tie.filed.taxable !== null, tieKey: 'gstr9c.g9filed.7F', link: g9T4N, formula: '4N − 4G − 4G1 + 10 − 11' }),
      { id: 'G', code: '7G', label: T7_LABEL.G, hint: '(F − E)', mode: 'computed', heads: ['t'], shown: { t: W.t7.G }, emphasis: 'diff', diffKey: 'gstr9c.7G' },
    ];
  }, [C.t7, C.t7F, def.t7, W.t7, W.g9Tie]);

  return (
    <SectionCard
      title="Table 7 · Reconciliation of taxable turnover"
      description={W.g9Tie.legacy
        ? 'From adjusted turnover to taxable turnover. B–D1 and F are computed from the GSTR-9 working; type over any of them if the return says otherwise.'
        : 'From adjusted turnover to taxable turnover. B–D1 are computed from the GSTR-9 working (type over one if the return says otherwise); F is the filed GSTR-9, read from the portal.'}
      excelRef="9C utility PT II (7)"
    >
      <FormGrid label="GSTR-9C Table 7" lines={t7Lines} heads={['t']} headLabels={{ t: 'Amount (₹)' }} />
      <Note tone="position">
        7B–7D1 come from GSTR-9 Table 5, which is built from the nature tagged on each Sales Part B ledger (every 5A–5F bucket), not from row positions as in
        the sheet.
      </Note>
      <ReasonsBox field="t8Reasons" code="8" title="Reasons for un-reconciled difference in taxable turnover" diffKey="gstr9c.7G" />
    </SectionCard>
  );
};
