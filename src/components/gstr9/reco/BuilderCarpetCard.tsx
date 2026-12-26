import React, { useMemo, useState } from 'react';
import { Switch } from '@/components/ui/switch';
import { emptyRule42, emptyRule42Month } from '@/lib/gstr9/defaults';
import type { Rule42Period } from '@/lib/gstr9/rule42';
import type { CarpetPeriod, CarpetRatio } from '@/lib/gstr9/builderCarpet';
import type { MonthKey, Rule42Doc, Rule42Month, Tax, TaxIn } from '@/lib/gstr9/types';
import { useWorkspace } from '../WorkspaceContext';
import { InterestWorking } from './InterestWorking';
import { KpiTile, Note, SectionCard } from '../ui';
import { SheetGrid, type GridColumn, type GridFooterRow } from '../grid/SheetGrid';
import { displayCol, moneyCol } from '../grid/columns';
import { fmtMoney } from '../grid/money';
import { taxToIn, withFormulas } from './helpers';
import { FigLink } from '../figure/FigLink';
import { portal3bMonth } from '../figure/targetsReco';

// ITC reco › Rule 42/43 — a builder on Partial ITC (src/lib/gstr9/builderCarpet.ts, §6 position 45):
// Rules 42 and 43 by carpet area, project by project, period by period against what each GSTR-3B
// reversed in 4(B)(1). No yearly true-up (Rule 42(2) excepts para 5(b)): an excess settles an earlier or later
// short of the same year, a short left is payable with interest, an excess left is held for the
// completion working (Builder › ITC Reversal). Edits go to docs.gstr9.r42.months (the same fields
// as the Rule 42 working: T2, T3, T4, capital goods, reversed, reversed43, not utilised).

type Head = 'i' | 'c' | 'x';
const HEADS: Array<{ h: Head; label: string }> = [
  { h: 'c', label: 'CGST (= SGST)' },
  { h: 'i', label: 'IGST' },
  { h: 'x', label: 'Cess' },
];
type TaxField = 'cg' | 't2' | 't3' | 't4' | 'reversed' | 'reversed43';

interface Row {
  id: string;
  p: Rule42Period;
  c: CarpetPeriod;
  ratio: CarpetRatio;
  m: MonthKey;
  doc: Rule42Month;
}

const tot = (t: Tax) => t.i + t.c + t.s + t.x;
const pct = (r: number) => `${(r * 100).toFixed(4)}%`;
const SOURCE: Record<CarpetRatio['source'], string> = {
  versions: 'dated project areas', master: 'project master', profile: 'client profile (one ratio for the GSTIN)', none: 'no carpet area',
};

const BuilderCarpetCard: React.FC = () => {
  const { docs, workings, update, readOnly } = useWorkspace();
  const R: Rule42Doc = docs.gstr9.r42 ?? emptyRule42();
  const W = workings.carpet;
  const P = workings.r42;
  const B = workings.builderRev;
  const [head, setHead] = useState<Head>('c');
  const setR = (fn: (r: Rule42Doc) => Rule42Doc) => update('gstr9', (d) => ({ ...d, r42: fn(d.r42 ?? emptyRule42()) }));
  const on = R.carpet !== false;

  const rows: Row[] = useMemo(() => (W ? W.periods.map((c, k) => {
    const p = P.periods[k];
    const m = c.months[c.months.length - 1];
    return { id: c.key, p, c, ratio: workings.carpetRatios[k], m, doc: { ...emptyRule42Month(), ...(R.months?.[m] ?? {}) } };
  }) : []), [W, P.periods, R.months, workings.carpetRatios]);

  const taxCell = (field: TaxField, header: string, group: string, computed: (r: Row) => Tax, title: string): GridColumn<Row> =>
    moneyCol<Row>(
      `${field}.${head}`,
      header,
      (r) => (r.doc[field] ? (r.doc[field] as TaxIn)[head] : null),
      (r, n) => {
        const cur = r.doc[field] as TaxIn | null;
        if (n === null) return { ...r, doc: { ...r.doc, [field]: null } };
        const base: TaxIn = cur ? { ...cur } : taxToIn(computed(r));
        base[head] = n;
        if (head === 'c') base.s = null;
        return { ...r, doc: { ...r.doc, [field]: base } };
      },
      { nullable: true, width: 112, group, placeholder: (r) => computed(r)[head], title: () => title },
    );

  const columns: GridColumn<Row>[] = [
    { key: 'period', header: 'Period', type: 'display', align: 'left', width: 110, sticky: true, value: (r) => r.c.label },
    {
      ...displayCol<Row>('itc', '4A total', (r) => r.p.itc[head], { group: 'Credit', width: 108, title: () => 'GSTR-3B 4A total as filed' }),
      render: (r) => <FigLink to={portal3bMonth(r.m, 'itc4aTotal', head)}>{fmtMoney(r.p.itc[head])}</FigLink>,
    },
    displayCol<Row>('rev4b2', 'Less 4B(2)', (r) => r.p.rev4B2[head], { group: 'Credit', width: 100 }),
    taxCell('cg', 'Capital goods', 'Credit', (r) => r.p.cg, 'Capital goods credit inside 4A: Rule 43\u2019s, out of C2 (assets on the capital goods register, in their invoice month; type to override). Credit not on the register stays in C2'),
    taxCell('t2', 'T2 residential only', 'Credit', (r) => r.p.t2, 'Credit used only for the residential (exempt) units: reversed in full'),
    taxCell('t3', 'T3 s.17(5) / other in 4B(1)', 'Credit', (r) => r.p.t3, 'Blocked credit u/s 17(5) and any other reversal inside this 4(B)(1) that is not the carpet reversal (7E); the rest of 4(B)(1) is read as the carpet reversal'),
    taxCell('t4', 'T4 commercial only', 'Credit', (r) => r.p.t4, 'Credit used only for the commercial (taxable) units, the FSI commercial leg or a unit let out: kept in full'),
    displayCol<Row>('c2', 'C2 common', (r) => r.p.c2[head], { group: 'Credit', width: 108 }),
    displayCol<Row>('e', 'E carpet', (r) => r.ratio.e, { group: 'Carpet (sq m)', width: 104, title: (r) => `Residential + commercial kept to sell after completion; from ${SOURCE[r.ratio.source]}` }),
    displayCol<Row>('f', 'F carpet', (r) => r.ratio.f, { group: 'Carpet (sq m)', width: 104 }),
    {
      key: 'ratio', header: 'E ÷ F', type: 'display', group: 'Carpet (sq m)', width: 96,
      value: (r) => pct(r.c.ratio),
      title: (r) => `From ${SOURCE[r.ratio.source]}${r.ratio.projects.length > 1 ? `: ${r.ratio.projects.map((x) => `${x.name} ${fmtMoney(x.e)} / ${fmtMoney(x.f)}`).join('; ')}` : ''}`,
      tone: (r) => (r.ratio.source === 'profile' || r.ratio.source === 'none' ? 'warn' : undefined),
    },
    displayCol<Row>('due42', 'Due R42', (r) => r.c.due42[head], { group: 'Due', width: 104, title: () => 'E ÷ F × C2 + T2' }),
    displayCol<Row>('due43', 'Due R43 (Te)', (r) => r.c.due43[head], { group: 'Due', width: 104, title: () => 'Rule 43 Te of the capital goods register at the carpet ratio' }),
    {
      ...displayCol<Row>('b1', '4B(1) as filed', (r) => r.c.reversed[head] + r.p.t3[head], { group: 'In the GSTR-3B', width: 108, title: () => 'GSTR-3B 4(B)(1) as filed, less any completion working posted in this period' }),
      render: (r) => <FigLink to={portal3bMonth(r.m, 'itc4b1', head)}>{fmtMoney(r.c.reversed[head] + r.p.t3[head])}</FigLink>,
    },
    displayCol<Row>('rev', 'Carpet reversed', (r) => r.c.reversed[head], { group: 'In the GSTR-3B', width: 108, title: () => '4(B)(1) less T3 and the completion working posted in this period' }),
    taxCell('reversed', 'of it R42', 'In the GSTR-3B', (r) => r.c.reversed42, 'The Rule 42 part reversed: carpet reversed less the Rule 43 part (type to override)'),
    taxCell('reversed43', 'of it R43', 'In the GSTR-3B', (r) => r.c.reversed43, 'The Rule 43 part reversed: E ÷ F × capital goods credit, as ITC Summary reverses it upfront, never more than the carpet reversal of the period (type to override)'),
    displayCol<Row>('cov', 'Covered by earlier excess', (r) => r.c.covered42[head] + r.c.covered43[head], { group: 'Settle', width: 112 }),
    displayCol<Row>('set', 'Settled by a later 3B', (r) => r.c.settled42[head] + r.c.settled43[head], { group: 'Settle', width: 112, title: () => 'Short reversed in a later GSTR-3B of the year: no tax left, interest to the day that return was filed' }),
    displayCol<Row>('pay', 'Short → Payables', (r) => r.c.payable42[head] + r.c.payable43[head], {
      group: 'Settle', width: 112, tone: (r) => (r.c.payable42[head] + r.c.payable43[head] > 0.5 ? 'warn' : undefined),
    }),
    {
      key: 'noint', header: 'Interest', type: 'select', width: 124, group: 'Interest u/s 50',
      options: [{ value: 'due', label: 'Due' }, { value: 'none', label: 'Not utilised' }],
      value: (r) => (r.doc.notUtilised ? 'none' : 'due'),
      title: () => 'Rule 88B(3): \u201cNot utilised\u201d only where the credit ledger never fell below the short reversal; give the reason',
      onEdit: (r, e) => ({ ...r, doc: { ...r.doc, notUtilised: e.text === 'none' } }),
    },
    {
      key: 'reason', header: 'Reason', type: 'text', width: 180, align: 'left', group: 'Interest u/s 50',
      value: (r) => r.doc.notUtilisedReason,
      editable: (r) => r.doc.notUtilised,
      placeholder: (r) => (r.doc.notUtilised ? 'Why no interest' : ''),
      onEdit: (r, e) => ({ ...r, doc: { ...r.doc, notUtilisedReason: e.text } }),
    },
    displayCol<Row>('int', 'Amount', (r) => r.c.interest[head], { group: 'Interest u/s 50', width: 96 }),
  ];

  const onRowsChange = (next: Row[]) =>
    setR((r) => {
      const months = { ...r.months };
      next.forEach((row) => {
        const d = row.doc;
        const clean = (v: TaxIn | null | undefined) => (v ? withFormulas(v, v.f) : null);
        months[row.m] = { ...d, t2: clean(d.t2), t3: clean(d.t3), t4: clean(d.t4), cg: clean(d.cg), reversed: clean(d.reversed), reversed43: clean(d.reversed43) };
      });
      return { ...r, months };
    });

  const s = (f: (r: Row) => number) => rows.reduce((a, r) => a + f(r), 0);
  const footer: GridFooterRow[] = [{
    key: 'total', label: 'Year', tone: 'total',
    cells: {
      itc: s((r) => r.p.itc[head]), rev4b2: s((r) => r.p.rev4B2[head]), [`cg.${head}`]: s((r) => r.p.cg[head]), [`t2.${head}`]: s((r) => r.p.t2[head]),
      [`t3.${head}`]: s((r) => r.p.t3[head]), [`t4.${head}`]: s((r) => r.p.t4[head]), c2: s((r) => r.p.c2[head]),
      due42: s((r) => r.c.due42[head]), due43: s((r) => r.c.due43[head]), rev: s((r) => r.c.reversed[head]),
      [`reversed.${head}`]: s((r) => r.c.reversed42[head]), [`reversed43.${head}`]: s((r) => r.c.reversed43[head]),
      cov: s((r) => r.c.covered42[head] + r.c.covered43[head]), set: s((r) => r.c.settled42[head] + r.c.settled43[head]), pay: s((r) => r.c.payable42[head] + r.c.payable43[head]), int: s((r) => r.c.interest[head]),
    },
  }];

  return (
    <SectionCard
      title="Rules 42 and 43 by carpet area — builder on Partial ITC"
      description="Construction of a complex (Schedule II para 5(b)): E ÷ F is carpet area, per project, every period (Rule 42(1) and 43(1) provisos). There is no yearly true-up (Rule 42(2) excepts para 5(b)); the final figure comes once, at completion, from Builder › ITC Reversal."
      excelRef="Rules 42(1), 42(3), 43(1), 43(2) · GSTR-9 7C / 7D"
      actions={(
        <label className="flex items-center gap-2 text-xs">
          <Switch checked={on} disabled={readOnly} onCheckedChange={(v) => setR((r) => ({ ...r, carpet: v }))} />
          Carpet area method
        </label>
      )}
    >
      {!on && (
        <Note tone="warn">Switched off: this Partial-ITC builder is worked on the turnover method below like any other client. Construction credit is apportioned by carpet area in law; switch it back on unless there is a reason.</Note>
      )}
      {on && workings.ctx.carpetLegacy && (
        <Note tone="info">Locked before the carpet working (18 Dec 2026): 7C, 7D and 7E stay as reviewed. Unlock to bring the carpet working in.</Note>
      )}
      {on && W && (
        <>
          <Note tone="position">
            E = residential carpet (1% / 5% without credit counts as exempt, Explanation 2) + commercial units kept to sell after completion; F = all units of the project; several projects add up (credit common to them shared by carpet, Rule 42(6)). The carpet reversal is the period’s 4(B)(1) as filed less T3 (s.17(5) and other) and the completion working posted then; it goes to 7C / 7D, never 7E. An excess first settles the year’s earlier shorts (interest only, to the day that GSTR-3B was filed), then covers later ones; a short left goes to Payables with interest at 18% from the period’s due date; an excess left is held for completion, never taken back before it. Every credit of the GSTIN is project credit here: tag credit used only for commercial units T4 and only for residential units T2.
          </Note>
          {W.warnings.map((w) => <Note key={w} tone="warn">{w}</Note>)}
          {B.workings.length > 0 && (
            <Note tone="info">
              Completion working{B.workings.length > 1 ? 's' : ''} posted in this year ({B.workings.map((b) => `${b.project}, ${b.postingPeriod}`).join('; ')}): Rule 42 {fmtMoney(tot(B.r42))} into 7C and Rule 43 {fmtMoney(tot(B.r43))} into 7D, taken out of that period’s carpet reversal.
            </Note>
          )}
          <div className="grid gap-2 sm:grid-cols-5">
            <KpiTile label="7C (all heads)" value={fmtMoney(tot(workings.g9.t7.C))} hint={`carpet ${fmtMoney(tot(W.t7C))}`} />
            <KpiTile label="7D (all heads)" value={fmtMoney(tot(workings.g9.t7.D))} hint={`carpet ${fmtMoney(tot(W.t7D))}`} />
            <KpiTile label="Short → Payables" value={fmtMoney(tot(W.payable42) + tot(W.payable43))} tone={tot(W.payable42) + tot(W.payable43) > 0.5 ? 'warn' : 'ok'} />
            <KpiTile label="Interest u/s 50" value={fmtMoney(tot(W.interest))} />
            <KpiTile label="Excess held for completion" value={fmtMoney(tot(W.held42) + tot(W.held43))} hint="Settled by Builder › ITC Reversal" />
          </div>
          <div className="flex justify-end gap-1 text-xs">
            {HEADS.map((x) => (
              <button key={x.h} type="button" onClick={() => setHead(x.h)}
                className={`rounded border px-2 py-1 ${head === x.h ? 'border-primary bg-primary/10 font-semibold' : 'border-border text-muted-foreground'}`}>
                {x.label}
              </button>
            ))}
          </div>
          <SheetGrid<Row> label="Carpet area by tax period" rows={rows} columns={columns} getRowId={(r) => r.id} readOnly={readOnly} onRowsChange={onRowsChange} footer={footer} maxHeight="calc(100vh - 320px)" />
          <InterestWorking lines={W.interestLines} head={head} label="Carpet area: how the interest u/s 50 is worked" />
        </>
      )}
    </SectionCard>
  );
};

export default BuilderCarpetCard;
