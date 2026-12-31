import { NO_ITC_NOTE, noItcRule } from '@/lib/gstr9/noItcBuilder';
import React, { useMemo } from 'react';
import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { GSTR9C_T16_KEYS, Gstr9cT16Key } from '@/lib/gstr9/types';
import { fmtMoney } from '../grid/money';
import { MatrixRow, MatrixTable, Note, SectionCard } from '../ui';
import { useWorkspace } from '../WorkspaceContext';
import { ReasonsBox, RefStrip } from './bits';
import { FormGrid, G9SourceBadge } from './FormGrid';
import { typedT16, writeT16, type Gstr9cT16AutoKey } from '@/lib/gstr9/c9Additional';
import { rule4243Reason } from '@/lib/gstr9/rule4243Reasons';
import type { Gstr9cDoc } from '@/lib/gstr9/types';
import type { Workings } from '@/lib/gstr9/engine';
import { amount, C9_MATRIX_SCROLL, figs, FormHead, FormLine, g9Line, headsText, n0, TAX_HEADS, toTax, useGoToStep } from './formLines';
import { FigLink } from '../figure/FigLink';
import type { FigTarget } from '@/lib/gstr9/figureLinks';
import { c9Row, dutiesLye, expenseHead, g9T7J, itcTable13, itcTable6A1, payablesSide, purchasesNetItc } from './sourceTargets';

const T12_LABEL = {
  A: 'ITC availed as per audited annual financial statement / books of account',
  B: 'ITC booked in earlier financial years claimed in current financial year',
  C: 'ITC booked in current financial year to be claimed in subsequent financial years',
  D: 'ITC availed as per audited financial statement or books of account',
  E: 'ITC claimed in annual return (GSTR-9)',
  F: 'Un-reconciled ITC',
} as const;

/** Where 12A–12C come from, by head. */
const T12_LINK: Record<'A' | 'B' | 'C', (h: FormHead) => FigTarget> = { A: purchasesNetItc, B: itcTable6A1, C: itcTable13 };

const T12_SOURCE: Record<'A' | 'B' | 'C', { short: string; title: string }> = {
  A: { short: 'Books net ITC', title: 'Net ITC as per books — PL-INPUT row 79 (P&L ITC − suspended ITC − other adjustments + RCM)' },
  B: { short: 'GSTR-9 6A1', title: 'GSTR-9 Table 6A1: ITC of the preceding FY claimed in this FY’s GSTR-3B (ITC reco, from the Last Year Effect on Duties & Taxes unless typed)' },
  C: { short: 'GSTR-9 Table 13 − 12', title: 'GSTR-9 Table 13 (ITC of this FY availed in the next FY) less Table 12 (ITC of this FY reversed in the next FY), both on ITC reco' },
};

/** 12B on a working locked before 25 Dec 2026, or an FY whose GSTR-9 has no 6A1. */
const T12B_LEGACY = { short: 'Last Year Effect − 6A1', title: 'Last Year Effect (Duties & Taxes-INPUT row 9) less 6A1: nil when the two agree' };

/** A builder on the no-ITC scheme (docs §63). */
const T12A_NO_ITC = { short: 'Books, after reversal', title: 'ITC availed after reversals, as the form asks: a builder on the no-ITC scheme reverses all of it, RCM included, so it is nil' };

/** GSTR-9C Table 14 rows as the firm's "GSTR 9C" sheet lays them out (A1/A2 are the sheet's own sub-rows). */
const T14_ROWS: Array<{ k: string; label: string; indent?: boolean }> = [
  { k: 'A', label: 'Purchases' },
  { k: 'A1', label: 'Less: suspended ITC (reversed, net of reclaims)', indent: true },
  { k: 'A2', label: 'Net purchases (A − A1) — reported in 14A', indent: true },
  { k: 'B', label: 'Freight / carriage' },
  { k: 'C', label: 'Power and fuel' },
  { k: 'D', label: 'Imported goods (including received from SEZs)' },
  { k: 'E', label: 'Rent and insurance' },
  { k: 'F', label: 'Goods lost, stolen, destroyed, written off or disposed of by way of gift or free samples' },
  { k: 'G', label: 'Royalty' },
  { k: 'H', label: "Employees' cost (salaries, wages, bonus etc.)" },
  { k: 'I', label: 'Conveyance charges' },
  { k: 'J', label: 'Bank charges' },
  { k: 'K', label: 'Entertainment charges' },
  { k: 'L', label: 'Stationery expenses (including postage etc.)' },
  { k: 'M', label: 'Repair and maintenance' },
  { k: 'N', label: 'Other miscellaneous expenses' },
  { k: 'O', label: 'Capital goods' },
  { k: 'P', label: 'Any other expense 1 (RCM)' },
  { k: 'Q', label: 'Any other expense 2' },
];

const T16_LABEL: Record<Gstr9cT16Key, string> = {
  A: 'Central tax',
  B: 'State/UT tax',
  C: 'Integrated tax',
  D: 'Cess',
  E: 'Interest',
  F: 'Penalty',
};

const HEADS_9C = ['t', 'c', 's', 'i', 'x'] as const;
const HEAD_LABELS_9C = { t: 'Value', c: 'Central tax', s: 'State/UT tax', i: 'Integrated tax', x: 'Cess' };

/** Shown on every ITC table of a builder on the NO_ITC scheme. */
export const NoItcNote: React.FC = () => {
  const { workings } = useWorkspace();
  if (!workings.ctx.noItcBuilder) return null;
  return (
    <Note>
      {noItcRule(workings.ctx)
        ? <>{NO_ITC_NOTE} The form asks 12A after reversals and only eligible ITC in Table 14. A difference left in 12F or 14T needs its reason in Table 13 or 15.</>
        : 'Builder on the no-ITC scheme, locked under the earlier rule: the figures stay as reviewed. A difference in 12F or 14T needs its reason in Table 13 or 15, or unlock the working to bring the books’ ITC in after reversal.'}
    </Note>
  );
};

/** Part IV — Tables 12 and 13: reconciliation of net ITC. */
export const Table12Card: React.FC = () => {
  const { docs, workings } = useWorkspace();
  const C = docs.gstr9c;
  const W = workings.gstr9c;
  const def = W.defaults;
  const I = W.itc12;
  const noItc = noItcRule(workings.ctx);

  const t12Lines = useMemo<FormLine[]>(() => {
    const over = (k: 'A' | 'B' | 'C'): FormLine => {
      const field = `t12${k}` as const;
      const src = k === 'A' && noItc ? T12A_NO_ITC : k === 'B' && !I.on ? T12B_LEGACY : T12_SOURCE[k];
      const filed = k !== 'A' && I.from[k] === 'filed';
      return {
        id: k,
        code: `12${k}`,
        label: T12_LABEL[k],
        hint: k === 'B' ? '(+)' : k === 'C' ? '(−)' : undefined,
        mode: 'override',
        heads: TAX_HEADS,
        stored: figs(C[field], false),
        def: figs(def.t12[k], false) ?? {},
        fKey: field,
        write: (d, v) => ({ ...d, [field]: v ? toTax(v) : null }),
        link: k === 'B' && !I.on ? dutiesLye : T12_LINK[k],
        source: filed ? `${src.short} as filed` : src.short,
        sourceTitle: filed ? `${src.title}, from the filed GSTR-9 pulled from the portal` : src.title,
      };
    };
    return [
      over('A'),
      over('B'),
      over('C'),
      { id: 'D', code: '12D', label: T12_LABEL.D, hint: '(A + B − C)', mode: 'computed', heads: TAX_HEADS, shown: figs(W.t12.D, false) ?? {}, emphasis: 'total' },
      W.g9Tie.legacy
        ? { id: 'E', code: '12E', label: T12_LABEL.E, mode: 'computed', heads: TAX_HEADS, shown: figs(W.t12.E, false) ?? {}, source: '= GSTR-9 7J', link: g9T7J }
        : g9Line({ id: 'E', code: '12E', label: T12_LABEL.E, heads: TAX_HEADS, shown: figs(W.t12.E, false) ?? {}, filed: !!W.g9Tie.filed.itc, tieKey: 'gstr9c.g9filed.12E', link: g9T7J, formula: '7J' }),
      { id: 'F', code: '12F', label: T12_LABEL.F, hint: '(E − D)', mode: 'computed', heads: TAX_HEADS, shown: figs(W.t12.F, false) ?? {}, emphasis: 'diff', diffKey: 'gstr9c.12F' },
    ];
  }, [C, def.t12, W.t12, W.g9Tie, I, noItc]);

  return (
    <SectionCard
      title="Table 12 · Reconciliation of net input tax credit"
      description="Books ITC for the year against the ITC claimed in GSTR-9. A–C are computed; type over any of them if the audited figures differ."
      excelRef="9C utility PT IV (12) · 12A ← PL-INPUT row 79"
    >
      <FormGrid label="GSTR-9C Table 12" lines={t12Lines} heads={TAX_HEADS} labelWidth={320} />
      <Note tone="position">
        {I.on
          ? '12B is GSTR-9 Table 6A1 and 12C is GSTR-9 Table 13 less Table 12 (claimed next year, net of what was reversed next year), from the filed GSTR-9 once it is pulled. Table 7J leaves 6A1 out, so 12B shows up in 12F: its reason is written in Table 13 by itself, and only the rest of 12F needs yours.'
          : '12B is the Last Year Effect less 6A1 and 12C is GSTR-9 Table 13.'}
      </Note>
      {I.net12C && <Note tone="info">12C here: {I.net12C}.</Note>}
      {I.reclaimIn13 && (
        <Note tone="info">
          Check 12C: {headsText(I.reclaimIn13)} of Table 13 may be ITC suspended this year and reclaimed next year. 12A is already after that reversal, so 12C takes it off again and 12F rises by it.
          If so, give that as the reason in Table 13.
        </Note>
      )}
      <ReasonsBox field="t13Reasons" code="13" title="Reasons for un-reconciled difference in ITC" diffKey="gstr9c.12F" />
      <div className="flex justify-end"><Rule4243ReasonButton field="t13Reasons" /></div>
    </SectionCard>
  );
};

const Z0 = { i: 0, c: 0, s: 0, x: 0 };
const reasonOf = (w: Workings) => w.carpet ? rule4243Reason({
  financialYear: w.ctx.financialYear,
  on: true,
  carpet: true,
  typed: w.carpet.typed42 || w.carpet.typed43,
  t7C: w.g9.t7.C,
  t7D: w.g9.t7.D,
  payable42: w.carpet.payable42,
  payable43: w.carpet.payable43,
  interest42: w.carpet.interest,
  interest43: Z0,
  postingPeriod: w.carpet.postingPeriod,
  builderR42: w.builderRev.r42,
  builderR43: w.builderRev.r43,
}) : rule4243Reason({
  financialYear: w.ctx.financialYear,
  on: w.r42.enabled || w.r42.typedFinal || w.r43.typedFinal,
  typed: w.r42.typedFinal || w.r43.typedFinal,
  t7C: w.g9.t7.C,
  t7D: w.g9.t7.D,
  payable42: w.r42Turnover || w.r42.typedFinal ? w.r42.payable : { i: 0, c: 0, s: 0, x: 0 },
  payable43: w.r42Turnover || w.r43.typedFinal ? w.r43.payable : { i: 0, c: 0, s: 0, x: 0 },
  interest42: w.r42Turnover || w.r42.typedFinal ? w.r42.interest : { i: 0, c: 0, s: 0, x: 0 },
  interest43: w.r42Turnover || w.r43.typedFinal ? w.r43.interest : { i: 0, c: 0, s: 0, x: 0 },
  postingPeriod: w.r42.postingPeriod,
  builderR42: w.builderRev.r42,
  builderR43: w.builderRev.r43,
});

/** "Add the Rule 42/43 reason" for a reasons table: appends the working's lines not already there. */
const Rule4243ReasonButton: React.FC<{ field: 't13Reasons' | 't15Reasons' }> = ({ field }) => {
  const { workings, docs, update, canEditReasons } = useWorkspace();
  const r = useMemo(() => reasonOf(workings), [workings]);
  const cur = docs.gstr9c[field] ?? '';
  const missing = r.lines.filter((l) => !cur.includes(l));
  if (!canEditReasons || !missing.length) return null;
  return (
    <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs"
      title={missing.join('\n')}
      onClick={() => update('gstr9c', (d: Gstr9cDoc) => ({ ...d, [field]: [d[field]?.trim(), ...missing].filter(Boolean).join('\n') }))}>
      Add the Rule 42/43 reason
    </Button>
  );
};

/** Part IV — Tables 14 and 15: ITC by expense head. */
export const Table14Card: React.FC = () => {
  const { workings } = useWorkspace();
  const go = useGoToStep();
  const W = workings.gstr9c;

  const t14Rows = useMemo<MatrixRow[]>(() => {
    const rows: MatrixRow[] = T14_ROWS.map((r) => ({
      key: r.k,
      code: `14${r.k}`,
      label: r.label,
      indent: r.indent,
      value: W.t14.rows[r.k],
      link: (h) => expenseHead(r.k, h),
    }));
    rows.push(
      { key: 'R', code: '14R', label: 'Total amount of eligible ITC availed', value: W.t14.R, total: true, link: (h) => expenseHead('R', h) },
      {
        key: 'S', code: '14S', label: 'ITC claimed in annual return (GSTR-9)', value: W.t14.S,
        note: W.g9Tie.legacy
          ? <span className="text-[10px] text-muted-foreground">= GSTR-9 7J</span>
          : <G9SourceBadge filed={!!W.g9Tie.filed.itc} tieKey="gstr9c.g9filed.12E" formula="7J" />,
        link: W.g9Tie.legacy || !W.g9Tie.filed.itc ? g9T7J : undefined,
      },
      { key: 'T', code: '14T', label: 'Un-reconciled ITC (S − R)', value: W.t14.T, total: true, signed: true, diffKey: 'gstr9c.14T' },
    );
    return rows;
  }, [W.t14, W.g9Tie]);

  const qBal = workings.c14.qBalancing;
  const qBalNonZero = [qBal.t, qBal.i, qBal.c, qBal.s, qBal.x].some((v) => Math.abs(v) >= 0.005);

  return (
    <SectionCard
      title="Table 14 · Reconciliation of ITC declared in GSTR-9 with ITC availed on expenses"
      description="ITC by expense head, computed from the Purchases & ITC ledgers and their 9C expense heads (tagged in the 9C expense head column of Purchases (A)–(C)). The working is on ITC reco › 9C Table 14."
      excelRef="GSTR 9C rows 8–30"
      actions={
        <Button type="button" size="sm" variant="outline" onClick={() => go('itc', { itctab: 'table14' })}>
          ITC reco › 9C Table 14 <ArrowRight className="ml-1 h-3.5 w-3.5" />
        </Button>
      }
    >
      <MatrixTable label="GSTR-9C Table 14" rows={t14Rows} heads={[...HEADS_9C]} headLabels={HEAD_LABELS_9C} className={C9_MATRIX_SCROLL} />
      {qBalNonZero && (
        <Note>
          14Q includes a balancing figure (value {fmtMoney(qBal.t)}; {headsText(qBal)}) so that R equals books net ITC, as the sheet’s D26 does. A large
          balancing figure usually means ledgers are missing their expense head.
        </Note>
      )}
      <Note tone="position">
        14P is the RCM paid through the year’s GSTR-3Bs (RCM Part A), less RCM with no ITC; the sheet reads the books’ Part B.
      </Note>
      <ReasonsBox field="t15Reasons" code="15" title="Reasons for un-reconciled difference in ITC" diffKey="gstr9c.14T" />
      <div className="flex justify-end"><Rule4243ReasonButton field="t15Reasons" /></div>
    </SectionCard>
  );
};

/** Part IV — Table 16: tax payable on the un-reconciled ITC. */
export const Table16Card: React.FC = () => {
  const { docs, workings } = useWorkspace();
  const C = docs.gstr9c;
  const W = workings.gstr9c;

  const t16Lines = useMemo<FormLine[]>(
    () =>
      GSTR9C_T16_KEYS.map((k): FormLine => {
        const base = {
          id: k, code: `16${k}`, label: T16_LABEL[k], heads: ['t' as const], fKey: `t16.${k}`,
          // B (State/UT tax) is the Central tax figure: locked, entered through A.
          ...(k === 'B' ? { follows: 'A' } : {}),
        };
        if (!W.addAuto || k === 'F') {
          return {
            ...base,
            mode: 'typed',
            stored: { t: n0(C.t16?.[k]) },
            write: (d, v) => ({ ...d, t16: { ...d.t16, [k]: n0(v?.t) } }),
            ...(W.addAuto ? { source: 'Typed', sourceTitle: 'Payables works no penalty; type it if any is due' } : {}),
          };
        }
        const key = k as Gstr9cT16AutoKey;
        return {
          ...base,
          mode: 'override',
          stored: amount(typedT16(C, key)),
          def: { t: W.t16.auto[key] },
          write: (d, v) => writeT16(d, key, v ? n0(v.t) : null),
          link: payablesSide('input'),
          source: 'Payables',
          sourceTitle: k === 'E'
            ? 'Interest u/s 50 that Payables carries on the ITC to pay back (all heads), less set-offs above the tax'
            : 'ITC Payables shows to be paid back, less what a DRC-03 or a GSTR-3B already set off',
        };
      }),
    [C, W.addAuto, W.t16],
  );

  return (
    <SectionCard
      title="Table 16 · Tax payable on un-reconciled difference in ITC"
      description={W.addAuto
        ? 'Due to the reasons in Tables 13 and 15. Filled from Payables: ITC to be paid back and not yet set off, with the interest worked there.'
        : 'Due to the reasons in Tables 13 and 15. Typed.'}
      excelRef="9C utility PT IV (16)"
    >
      <RefStrip
        items={[
          { label: '12F un-reconciled ITC', value: <FigLink to={c9Row('12', 'F')}>{headsText(W.t12.F)}</FigLink> },
          { label: '14T un-reconciled ITC', value: <FigLink to={c9Row('14', 'T')}>{headsText(W.t14.T)}</FigLink> },
          ...(W.addAuto ? [
            { label: 'ITC and interest payable', value: <FigLink to={payablesSide('input')}>{headsText(W.t16.payable)}</FigLink> },
            { label: 'Set off', value: <FigLink to={payablesSide('input')}>{headsText(W.t16.setOff)}</FigLink> },
          ] : []),
        ]}
      />
      <FormGrid label="GSTR-9C Table 16" lines={t16Lines} heads={['t']} headLabels={{ t: 'Amount payable (₹)' }} labelWidth={220} />
    </SectionCard>
  );
};
