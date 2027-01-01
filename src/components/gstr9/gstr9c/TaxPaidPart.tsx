import React, { useMemo } from 'react';
import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  GSTR9C_T11_KEYS,
  GSTR9C_T9_OTHER_KEYS,
  GSTR9C_T9_RATE_KEYS,
  Gstr9cT11Key,
  Gstr9cT9OtherKey,
  Gstr9cT9RateKey,
} from '@/lib/gstr9/types';
import type { Workings } from '@/lib/gstr9/engine';
import { fmtMoney } from '../grid/money';
import { Note, SectionCard } from '../ui';
import { useWorkspace } from '../WorkspaceContext';
import { ReasonsBox, RefStrip } from './bits';
import { FormGrid } from './FormGrid';
import { FigLink } from '../figure/FigLink';
import { c9Row, g9T9Payable, payablesSide, rcmPartB, salesPartA } from './sourceTargets';
import { typedT11, writeT11, type Gstr9cT11AutoKey } from '@/lib/gstr9/c9Additional';
import { C9_GRID_MAX_H, columnTotals, figs, FORM_HEADS, FormLine, g9Line, headsText, n0, TAX_HEADS, toRateRow, toTax, useGoToStep } from './formLines';

const T9_LABEL: Record<Gstr9cT9RateKey | Gstr9cT9OtherKey | 'P' | 'Q' | 'R', string> = {
  A: '5%',
  B: '5% (RC)',
  B1: '6%',
  C: '12%',
  D: '12% (RC)',
  E: '18%',
  F: '18% (RC)',
  G: '28%',
  H: '28% (RC)',
  H1: '40%',
  H2: '40% (RC)',
  I: '3%',
  J: '0.25%',
  K: '0.10%',
  K1: 'Others %',
  K2: 'Supplies on which e-commerce operator is required to pay tax u/s 9(5)',
  L: 'Interest',
  M: 'Late fee',
  N: 'Penalty',
  O: 'Others',
  P: 'Total amount to be paid as per tables above',
  Q: 'Total amount paid as declared in annual return (GSTR-9)',
  R: 'Un-reconciled payment of amount',
};

type T9Source = Workings['gstr9c']['t9']['source'][string];

/** Chip for a Table 9 rate row, from the engine's `t9.source` (where the books figure comes from). */
const t9Chip = (k: Gstr9cT9RateKey, src: T9Source | undefined): { short: string; title: string } => {
  const rate = k === 'K1' ? 'any other rate, or with no rate set' : k === 'K2' ? '' : `${T9_LABEL[k].replace(' (RC)', '')}`;
  switch (src) {
    case 'sales':
      return k === 'K2'
        ? { short: 'Books', title: 'Sales Part A ledgers tagged E-commerce operator u/s 9(5) (4G1), net of credit notes' }
        : { short: 'Books', title: `Sales Part A ledgers at ${rate} (PL-OUTPUT, net of credit notes)` };
    case 'rcm':
      return { short: 'Books · RCM', title: `RCM Part B categories at ${rate} (tax on inward supplies under reverse charge)` };
    case 'sales+rcm':
      return { short: 'Books · Sales + RCM', title: `Sales Part A ledgers and RCM Part B categories at ${rate}` };
    case 'typed':
      return { short: 'Typed', title: 'the figure derived from the books' };
    default:
      return { short: 'Not in books', title: 'Nothing in the books maps to this row — type the figure if any' };
  }
};

const T11_LABEL: Record<Gstr9cT11Key, string> = {
  A: '5%',
  A1: '6%',
  B: '12%',
  C: '18%',
  D: '28%',
  D1: '40%',
  E: '3%',
  F: '0.25%',
  G: '0.10%',
  G1: 'Others %',
  G2: 'Supplies on which e-commerce operator is required to pay tax u/s 9(5)',
  H: 'Interest',
  I: 'Late fee',
  J: 'Penalty',
  K: 'Others',
};
const T11_TAX_ONLY: Gstr9cT11Key[] = ['H', 'I', 'J', 'K'];
const TAX_KEYS = ['i', 'c', 's', 'x'] as const;


/** Part III — Tables 9 and 10: rate-wise liability and amount payable. */
export const Table9Card: React.FC = () => {
  const { docs, workings } = useWorkspace();
  const go = useGoToStep();
  const C = docs.gstr9c;
  const W = workings.gstr9c;
  const def = W.defaults;

  const qSourceTitle = 'Type 9Q from the filed GSTR-9: Table 9 tax payable + Table 14 paid, per head';

  const t9Lines = useMemo<FormLine[]>(() => {
    const lines: FormLine[] = GSTR9C_T9_RATE_KEYS.map((k) => {
      const src = t9Chip(k, W.t9.source[k]);
      return {
        id: k,
        code: `9${k}`,
        label: T9_LABEL[k],
        mode: 'override',
        heads: FORM_HEADS,
        stored: figs(C.t9?.[k]),
        def: figs(def.t9[k]) ?? {},
        fKey: `t9.${k}`,
        write: (d, v) => ({ ...d, t9: { ...d.t9, [k]: v ? toRateRow(v) : null } }),
        source: src.short,
        sourceTitle: src.title,
        link: W.t9.source[k] === 'rcm' ? rcmPartB : W.t9.source[k] === 'sales' || W.t9.source[k] === 'sales+rcm' ? salesPartA : undefined,
      };
    });
    GSTR9C_T9_OTHER_KEYS.forEach((k) => {
      lines.push({
        id: k,
        code: `9${k}`,
        label: T9_LABEL[k],
        mode: 'typed',
        heads: TAX_HEADS,
        stored: figs(C.t9Other?.[k], false) ?? {},
        fKey: `t9Other.${k}`,
        write: (d, v) => ({ ...d, t9Other: { ...d.t9Other, [k]: toTax(v ?? {}) } }),
      });
    });
    lines.push(
      { id: 'P', code: '9P', label: T9_LABEL.P, mode: 'computed', heads: FORM_HEADS, shown: figs(W.t9.P) ?? {}, emphasis: 'total' },
      W.g9Tie.legacy
        ? {
        id: 'Q',
        code: '9Q',
        label: T9_LABEL.Q,
        mode: 'override',
        heads: TAX_HEADS,
        // Typed from the filed GSTR-9: the portal checks 9Q against it per head (filedG9, 28 Nov 2026).
        stored: figs(C.filedG9?.paid ?? null, false),
        def: figs(W.g9Tie.working.paid, false) ?? {},
        fKey: 'filedG9.paid',
        // t9Q (an old typed-over 9Q) is cleared with it: the cell now holds the filed figure.
        write: (d, v) => ({ ...d, t9Q: null, filedG9: { ...(d.filedG9 ?? {}), paid: v ? toTax(v) : null } }),
        link: g9T9Payable,
        source: 'GSTR-9 working',
        sourceTitle: qSourceTitle,
        tieKey: 'gstr9c.g9filed.9Q',
      }
        : g9Line({ id: 'Q', code: '9Q', label: T9_LABEL.Q, heads: TAX_HEADS, shown: figs(W.t9.Q, false) ?? {}, filed: !!W.g9Tie.filed.paid, tieKey: 'gstr9c.g9filed.9Q', link: g9T9Payable, formula: 'Table 9 tax payable + Table 14 paid, per head' }),
      { id: 'R', code: '9R', label: T9_LABEL.R, hint: '(Q − P)', mode: 'computed', heads: TAX_HEADS, shown: figs(W.t9.R, false) ?? {}, emphasis: 'diff', diffKey: 'gstr9c.9R' },
    );
    return lines;
  }, [C.t9, C.t9Other, C.filedG9, def.t9, W.t9, W.g9Tie, qSourceTitle]);

  const k1Src = W.t9.source.K1;
  const k1Derived = (k1Src === 'sales' || k1Src === 'rcm' || k1Src === 'sales+rcm') && Math.abs(n0(W.t9.rows.K1?.t)) >= 0.005;

  return (
    <SectionCard
      title="Table 9 · Reconciliation of rate-wise liability and amount payable"
      description="Rate rows are derived from the books — Sales Part A by rate, and the RC rows from RCM Part B by rate. Type over a row to override it; interest, late fee, penalty and others are typed."
      excelRef="9C utility PT III (9)"
    >
      {k1Derived && (
        <Note tone="warn">
          {fmtMoney(W.t9.rows.K1.t)} of value falls in 9K1 “Others %” — ledgers or RCM categories at a rate that is not one of the form’s rates, or with no
          rate set.
          <Button type="button" variant="link" size="sm" className="ml-1 h-auto p-0 text-xs" onClick={() => go('sales')}>
            Check the rates on Sales <ArrowRight className="ml-0.5 h-3 w-3" />
          </Button>
        </Note>
      )}
      <FormGrid label="GSTR-9C Table 9" lines={t9Lines} heads={FORM_HEADS} labelWidth={260} maxHeight={C9_GRID_MAX_H} pinLast />
      <Note tone="position">
        RC rows add every RCM Part B expense block, taxable value included — the sheet’s Part B taxable total adds only two of the four blocks. 9Q is the filed
        GSTR-9's Table 9 tax payable plus Table 14 paid, as the form's instruction says, read from the portal and never typed.
      </Note>
      <ReasonsBox field="t10Reasons" code="10" title="Reasons for un-reconciled payment of amount" diffKey="gstr9c.9R" />
    </SectionCard>
  );
};

/** Part III — Table 11: additional amount payable but not paid. */
export const Table11Card: React.FC = () => {
  const { docs, workings } = useWorkspace();
  const C = docs.gstr9c;
  const W = workings.gstr9c;

  const t11Lines = useMemo<FormLine[]>(
    () =>
      GSTR9C_T11_KEYS.map((k): FormLine => {
        const base = { id: k, code: `11${k}`, label: T11_LABEL[k], heads: T11_TAX_ONLY.includes(k) ? TAX_HEADS : FORM_HEADS, fKey: `t11.${k}` };
        if (!W.addAuto || T11_TAX_ONLY.includes(k)) {
          // 11H: unpaid interest on output tax, from Payables, until a figure is typed.
          const paid = k === 'H' && !figs(C.t11?.H) ? W.t11.rows.H : null;
          return {
            ...base,
            mode: 'typed',
            stored: figs(C.t11?.[k]) ?? {},
            write: (d, v) => ({ ...d, t11: { ...d.t11, [k]: toRateRow(v ?? {}) } }),
            ...(!W.addAuto ? {} : paid && TAX_KEYS.some((h) => (paid[h] ?? 0) > 0.004)
              ? { stored: figs(paid) ?? {}, source: 'Payables', sourceTitle: 'Interest u/s 50 on output tax Payables shows still to be paid; typing here replaces it', link: payablesSide('output') }
              : { source: 'Typed', sourceTitle: k === 'H' ? 'Payables shows no interest still to be paid on output tax; type it if any is due' : 'Payables works no late fee or penalty on this tax; type it if any is due' }),
          };
        }
        const key = k as Gstr9cT11AutoKey;
        const untraced = k === 'G1' && TAX_KEYS.some((h) => W.t11.untraced[h] > 0.004);
        return {
          ...base,
          mode: 'override',
          stored: figs(typedT11(C, key)),
          def: figs(W.t11.auto[key]) ?? {},
          write: (d, v) => writeT11(d, key, v ? toRateRow(v) : null),
          link: payablesSide('output'),
          source: untraced ? 'Rate not traced' : 'Payables',
          sourceTitle: untraced
            ? 'Unpaid output tax whose rate the books do not show; type it at its own rate, with its value'
            : 'Output tax Payables shows payable, less what a DRC-03 or a GSTR-3B already set off',
        };
      }),
    [C, W.addAuto, W.t11],
  );
  const nil = W.addAuto && !TAX_KEYS.some((h) => W.t11.unpaid[h] > 0.004);

  return (
    <SectionCard
      title="Table 11 · Additional amount payable but not paid"
      description={W.addAuto
        ? 'Due to the reasons in Tables 6, 8 and 10, to be paid through cash. Filled from Payables: output tax found payable and not yet set off.'
        : 'Due to the reasons in Tables 6, 8 and 10, to be paid through cash. Typed.'}
      excelRef="9C utility PT III (11)"
    >
      <RefStrip
        items={[
          { label: '5R un-reconciled turnover', value: <FigLink to={c9Row('5', 'R', 't')}>{fmtMoney(W.t5.R)}</FigLink> },
          { label: '7G un-reconciled taxable turnover', value: <FigLink to={c9Row('7', 'G', 't')}>{fmtMoney(W.t7.G)}</FigLink> },
          { label: '9R un-reconciled payment', value: <FigLink to={c9Row('9', 'R')}>{headsText(W.t9.R)}</FigLink> },
          ...(W.addAuto ? [
            { label: 'Output tax payable', value: <FigLink to={payablesSide('output')}>{headsText(W.t11.payable)}</FigLink> },
            { label: 'Set off', value: <FigLink to={payablesSide('output')}>{headsText(W.t11.setOff)}</FigLink> },
          ] : []),
        ]}
      />
      {nil && (Math.abs(W.t5.R) >= 0.005 || Math.abs(W.t7.G) >= 0.005) && (
        <Note>
          Nil: Payables shows no unpaid output tax. A turnover difference in 5R or 7G is not taxed by itself. If it is a taxable supply, enter it as a
          supply left out (Outward reco › Additional liability) or in Annexure-3 row 4, and its tax comes here.
        </Note>
      )}
      <FormGrid
        label="GSTR-9C Table 11"
        lines={t11Lines}
        heads={FORM_HEADS}
        labelWidth={260}
        maxHeight={C9_GRID_MAX_H}
        footer={[{ key: 'total', label: 'Total', tone: 'total', cells: columnTotals(t11Lines, FORM_HEADS) }]}
      />
    </SectionCard>
  );
};
