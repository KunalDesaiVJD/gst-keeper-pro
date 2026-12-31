import React from 'react';
import type { Workings } from '@/lib/gstr9/engine';
import type { T14Key } from '@/lib/gstr9/table14';
import type { Tax, ValTax } from '@/lib/gstr9/types';
import { zVal } from '@/lib/gstr9/defaults';
import { GridColumn, SheetGrid } from '../grid/SheetGrid';
import { diffTone, displayCol, lockSgst, moneyCol } from '../grid/columns';
import { MatrixRow, MatrixTable, Note, SectionCard } from '../ui';
import { useWorkspace } from '../WorkspaceContext';
import { FORM_HEAD_LABELS, FORM_HEADS, particularsCol } from './helpers';
import { FixedRow, FixedRowDef, lockFollowerRows, useFixedRows } from './hooks';
import { RowSrc, Src, StepLink } from './shared';
import { FigLink } from '../figure/FigLink';
import { fmtMoney } from '../grid/money';
import { gstr9T10or11, gstr9T5N, itcNextYear } from './sourceTargets2';

const VT_ORDER: Array<keyof ValTax & string> = ['t', 'i', 'c', 's', 'x'];

// ---------------------------------------------------------------------------
// Tables 10 & 11 (typed) · 12 & 13 (ITC reco) · total turnover
// ---------------------------------------------------------------------------

const T10_DEFS: FixedRowDef<ValTax>[] = [
  {
    id: 't10',
    code: '10',
    label: 'Supplies / tax declared through Invoices/Debit Note/Amendments (+)',
    title: 'Form wording: Supplies / tax declared through Amendments (+) (net of debit notes)',
    read: (g) => g.t10,
    write: (g, v) => ({ ...g, t10: v ?? zVal() }),
    fKey: (c) => `t10.${c}`,
  },
  {
    id: 't11',
    code: '11',
    label: 'Supplies / tax declared through Amendments/Credit Note (−)',
    title: 'Form wording: Supplies / tax reduced through Amendments (−) (net of credit notes)',
    read: (g) => g.t11,
    write: (g, v) => ({ ...g, t11: v ?? zVal() }),
    fKey: (c) => `t11.${c}`,
  },
];

type VRow = FixedRow<ValTax>;

export const Tables10to13: React.FC = () => {
  const { workings } = useWorkspace();
  const g = workings.g9;
  const { rows, onRowsChange, readOnly } = useFixedRows<ValTax>(T10_DEFS, { cols: VT_ORDER });

  const columns: GridColumn<VRow>[] = [
    particularsCol<VRow>('Particulars', 360),
    // SGST is the CGST figure and is locked (lockSgst): a CGST entry carries it.
    ...VT_ORDER.map((h) => {
      const col = moneyCol<VRow>(h, FORM_HEAD_LABELS[h], (r) => r.v[h], (r, v) => ({ ...r, v: h === 'c' ? { ...r.v, c: v ?? 0, s: v ?? 0 } : { ...r.v, [h]: v ?? 0 } }));
      return h === 's' ? lockSgst(col) : col;
    }),
  ];

  const t12Src =
    g.t12Source === 'override' ? (
      <RowSrc step="itc" src={<Src kind="typed" title="Typed in ITC reco" />} />
    ) : g.t12Source === 'computed' ? (
      <RowSrc step="itc" src={<Src kind="computed" title="MAX(7J − ITC as per books, 0) per head (old rule: working locked before 7 Dec 2026)" />} />
    ) : (
      <RowSrc step="itc" src={<Src kind="typed" title="Typed in ITC reco from the next FY’s GSTR-3B Table 4B (nil until typed)" />} />
    );
  const matrix: MatrixRow[] = [
    { key: '12', code: '12', label: 'ITC of the financial year reversed in the next financial year', value: g.t12, note: t12Src, link: (h) => (h === 't' ? undefined : itcNextYear('t12', h)) },
    {
      key: '13',
      code: '13',
      label: 'ITC of the financial year availed in the next financial year',
      value: g.t13,
      link: (h) => (h === 't' ? undefined : itcNextYear('t13', h)),
      note: <RowSrc step="itc" src={<Src kind="typed" title="Typed in ITC reco, answered Yes or No there" />} />,
    },
    {
      key: 'tt',
      code: '',
      label: 'Total turnover (5N + 10 − 11)',
      value: g.totalTurnover,
      total: true,
      // 5N + 10 − 11: opens 5N, the base of the figure (10 and 11 are typed just above).
      link: (h) => gstr9T5N(h),
      note: <Src kind="computed" />,
    },
  ];

  return (
    <SectionCard
      title="10–13 · Transactions for the financial year declared in the next financial year"
      description="Declared in returns of April to September (or up to the annual return of the previous year, whichever is earlier). 10 and 11 are typed here; 12 and 13 come from ITC reco."
      excelRef="GSTR-9 rows 106–112"
      actions={<StepLink step="itc">ITC reco</StepLink>}
    >
      <SheetGrid<VRow> rows={rows} columns={columns} getRowId={(r) => r.id} onRowsChange={onRowsChange} readOnly={readOnly} label="GSTR-9 Tables 10 and 11" />
      <MatrixTable rows={matrix} heads={FORM_HEADS} headLabels={FORM_HEAD_LABELS} label="GSTR-9 Tables 12, 13 and total turnover" />
      <Note tone="position">
        Tables 12 and 13 are typed in ITC reco from the next FY’s GSTR-3Bs: 12 what Table 4B reversed, 13 what Table 4A availed, of this FY’s ITC. ITC claimed above
        the books that was not reversed there is paid by DRC-03 (Annexure-3 row 3), not shown in Table 12.
      </Note>
    </SectionCard>
  );
};

// ---------------------------------------------------------------------------
// Table 14 — differential tax paid on account of 10 & 11
// ---------------------------------------------------------------------------

type T14Val = { payable: number; paid: number };
const T14_ROWS: Array<{ k: T14Key; label: string; tax?: keyof Tax }> = [
  { k: 'igst', label: 'Integrated Tax', tax: 'i' },
  { k: 'cgst', label: 'Central Tax', tax: 'c' },
  { k: 'sgst', label: 'State/UT Tax', tax: 's' },
  { k: 'cess', label: 'Cess', tax: 'x' },
  { k: 'interest', label: 'Interest' },
];
/** Payable of a tax row comes from the engine (Table 10 less 11, greyed on the portal too); only its Paid is written, and not against a minus. */
const t14Defs = (t14: Workings['g9']['t14']): FixedRowDef<T14Val>[] => T14_ROWS.map((r) => ({
  id: r.k,
  code: '',
  label: r.label,
  read: (g) => (r.tax ? { payable: t14[r.k].payable, paid: t14[r.k].payable < 0 ? t14[r.k].paid : g.t14[r.k].paid } : g.t14[r.k]),
  write: (g, v) => ({ ...g, t14: { ...g.t14, [r.k]: r.tax ? (t14[r.k].payable < 0 ? g.t14[r.k] : { ...g.t14[r.k], paid: v?.paid ?? 0 }) : v ?? { payable: 0, paid: 0 } } }),
  fKey: (c) => (r.tax && c === 'payable' ? undefined : `t14.${r.k}.${c}`),
  // State/UT tax is the Central tax figure: locked, entered through Central tax.
  ...(r.k === 'sgst' ? { follows: 'cgst' } : {}),
}));

type T14Row = FixedRow<T14Val>;
const isTaxRow = (r: T14Row) => r.id !== 'interest';
const isMinus = (r: T14Row) => isTaxRow(r) && r.v.payable < 0;

export const Table14: React.FC = () => {
  const { workings } = useWorkspace();
  const tol = workings.tolerance;
  const defs = React.useMemo(() => t14Defs(workings.g9.t14), [workings.g9.t14]);
  const { rows, onRowsChange, readOnly } = useFixedRows<T14Val>(defs, { cols: ['payable', 'paid'] });
  const diff = (r: T14Row) => r.v.payable - r.v.paid;

  const columns: GridColumn<T14Row>[] = [
    particularsCol<T14Row>('Description', 180),
    {
      ...moneyCol<T14Row>('payable', 'Payable', (r) => r.v.payable, (r, v) => (isTaxRow(r) ? r : { ...r, v: { ...r.v, payable: v ?? 0 } }), {
        editable: (r) => !isTaxRow(r),
        title: (r) => (isTaxRow(r) ? 'Table 10 less Table 11, worked out as the portal does. Not typed.' : undefined),
      }),
      // Opens Tables 10 and 11 (the Next FY tab), at the head's column of the bigger of the two.
      render: (r) => {
        const h = T14_ROWS.find((x) => x.k === r.id)?.tax;
        return h ? <FigLink to={gstr9T10or11(r.v.payable < 0 ? 't11' : 't10', h)}>{fmtMoney(r.v.payable)}</FigLink> : fmtMoney(r.v.payable);
      },
    },
    lockFollowerRows(moneyCol<T14Row>('paid', 'Paid', (r) => r.v.paid, (r, v) => (isMinus(r) ? r : { ...r, v: { ...r.v, paid: v ?? 0 } }), {
      editable: (r) => !isMinus(r),
      title: (r) => (isMinus(r) ? 'The same minus as Payable, as the filed GSTR-9 holds it. Not typed.' : undefined),
    })),
    displayCol<T14Row>('diff', 'Difference', (r) => diff(r), { tone: (r) => diffTone(diff(r), tol) }),
  ];

  return (
    <SectionCard title="14 · Differential tax paid on account of declaration in 10 & 11 above" description="Payable is Table 10 less Table 11, as the portal works it out; Paid and interest are typed, but against a minus Paid is the same minus.">
      <SheetGrid<T14Row> rows={rows} columns={columns} getRowId={(r) => r.id} onRowsChange={onRowsChange} readOnly={readOnly} label="GSTR-9 Table 14" />
      {rows.some(isMinus) && (
        <Note>A minus is tax reduced in the next FY&apos;s return (Table 11). Paid carries the same minus, and GSTR-9C 9Q with it. Enter that minus in Paid on the portal too.</Note>
      )}
    </SectionCard>
  );
};
