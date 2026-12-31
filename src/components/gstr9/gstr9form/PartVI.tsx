import React from 'react';
import { CheckCircle2, Download, Loader2, Plus, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { hsnCheck, hsnRowForLedger, hsnTaxNote } from '@/lib/gstr9/hsnCheck';
import { addT, impliedRate, rateMismatch, rowTax } from '@/lib/gstr9/engine';
import type { HsnRow, Tax, ValTax } from '@/lib/gstr9/types';
import { newId, zVal } from '@/lib/gstr9/defaults';
import { GridColumn, SheetGrid } from '../grid/SheetGrid';
import { diffTone, displayCol, lockSgst, moneyCol, taxFooter, taxInCols } from '../grid/columns';
import { fmtMoney, fmtRate } from '../grid/money';
import { SectionCard } from '../ui';
import { StepNotice } from '../notices/StepNotices';
import { useWorkspace } from '../WorkspaceContext';
import { HsnExcelActions } from './HsnExcel';
import { HsnPortalLine } from './HsnPortalLine';
import { hsnEdited } from '@/lib/gstr9/portalHsn';
import { FORM_GRID_MAX_H, FORM_HEAD_LABELS, particularsCol } from './helpers';
import { FixedRow, FixedRowDef, lockFollowerRows, useFixedRows } from './hooks';
import { T15SourceLine, useT15Portal } from './T15Portal';

// ---------------------------------------------------------------------------
// Table 15 — demands and refunds
// ---------------------------------------------------------------------------

type ExtKey = 'interest' | 'penalty' | 'lateFee' | 'others';
type T15Val = Tax & Partial<Record<ExtKey, number>>;
type T15Key = 'refundClaimed' | 'refundSanctioned' | 'refundRejected' | 'refundPending' | 'demandTotal' | 'demandPaid' | 'demandPending';

const T15_ROWS: Array<{ k: T15Key; code: string; label: string; demand: boolean }> = [
  { k: 'refundClaimed', code: '15A', label: 'Total Refund claimed', demand: false },
  { k: 'refundSanctioned', code: '15B', label: 'Total Refund sanctioned', demand: false },
  { k: 'refundRejected', code: '15C', label: 'Total Refund Rejected', demand: false },
  { k: 'refundPending', code: '15D', label: 'Total Refund Pending', demand: false },
  { k: 'demandTotal', code: '15E', label: 'Total demand of taxes', demand: true },
  { k: 'demandPaid', code: '15F', label: 'Total taxes paid in respect of E above', demand: true },
  { k: 'demandPending', code: '15G', label: 'Total demands pending out of E above', demand: true },
];

const T15_DEFS: FixedRowDef<T15Val>[] = T15_ROWS.map((r) => ({
  id: r.k,
  code: r.code,
  label: r.label,
  read: (g) => g.t15[r.k],
  write: (g, v) => ({ ...g, t15: { ...g.t15, [r.k]: v } }),
  fKey: (c) => `t15.${r.k}.${c}`,
}));
const T15_COLS = ['i', 'c', 's', 'x', 'interest', 'penalty', 'lateFee', 'others'];

type T15Row = FixedRow<T15Val>;

export const Table15: React.FC = () => {
  const { rows, onRowsChange, readOnly } = useFixedRows<T15Val>(T15_DEFS, { cols: T15_COLS });
  const taxHeads: Array<keyof Tax> = ['i', 'c', 's', 'x'];
  const ext: Array<[ExtKey, string]> = [
    ['interest', 'Interest'],
    ['penalty', 'Penalty'],
    ['lateFee', 'Late fee'],
    ['others', 'Others'],
  ];
  const columns: GridColumn<T15Row>[] = [
    particularsCol<T15Row>('Details', 230),
    // SGST is the CGST figure and is locked (lockSgst): a CGST entry carries it.
    ...taxHeads.map((h) => {
      const col = moneyCol<T15Row>(h, FORM_HEAD_LABELS[h], (r) => r.v[h], (r, v) => ({ ...r, v: h === 'c' ? { ...r.v, c: v ?? 0, s: v ?? 0 } : { ...r.v, [h]: v ?? 0 } }), { width: 104 });
      return h === 's' ? lockSgst(col) : col;
    }),
    ...ext.map(([k, header]) =>
      moneyCol<T15Row>(
        k,
        header,
        (r) => r.v[k] ?? 0,
        (r, v) => ({ ...r, v: { ...r.v, [k]: v ?? 0 } }),
        { width: 96 },
      ),
    ),
  ];
  const portal = useT15Portal();
  return (
    <SectionCard
      title="15 · Particulars of demands and refunds"
      description={<>
        From the portal: the refund applications and demand orders (DRC-07) the Notices &amp; Litigation sync keeps for this client; every cell stays editable.
        As on the form, every row (refunds and demands) has interest, penalty, late fee and others.
        <span className="mt-1 block"><T15SourceLine meta={portal.meta} typedOver={portal.typedOver} /></span>
      </>}
      actions={
        <Button size="sm" variant="outline" onClick={() => void portal.run()} disabled={portal.loading}
          title="Reads the refund applications (RFD-01/04/06) and demand orders (DRC-07) of this FY from the Notices & Litigation data, and shows them against Table 15 before anything is written.">
          {portal.loading ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Download className="mr-1 h-3.5 w-3.5" />} Fill from portal
        </Button>
      }
    >
      <SheetGrid<T15Row> rows={rows} columns={columns} getRowId={(r) => r.id} onRowsChange={onRowsChange} readOnly={readOnly} label="GSTR-9 Table 15" />
      {portal.dialog}
    </SectionCard>
  );
};

// ---------------------------------------------------------------------------
// Table 16 — composition suppliers, deemed supply u/s 143, goods on approval
// ---------------------------------------------------------------------------

const T16_DEFS: FixedRowDef<ValTax>[] = [
  {
    id: '16A',
    code: '16A',
    label: 'Supplies received from composition taxpayers',
    title: 'Value only',
    read: (g) => ({ ...zVal(), t: g.t16.compositionSupplies }),
    write: (g, v) => ({ ...g, t16: { ...g.t16, compositionSupplies: v?.t ?? 0 } }),
    fKey: (c) => (c === 't' ? 't16.compositionSupplies' : undefined),
  },
  {
    id: '16B',
    code: '16B',
    label: 'Deemed supply under section 143',
    read: (g) => g.t16.deemedSupply,
    write: (g, v) => ({ ...g, t16: { ...g.t16, deemedSupply: v ?? zVal() } }),
    fKey: (c) => `t16.deemedSupply.${c}`,
  },
  {
    id: '16C',
    code: '16C',
    label: 'Goods sent on approval basis but not returned',
    read: (g) => g.t16.approvalNotReturned,
    write: (g, v) => ({ ...g, t16: { ...g.t16, approvalNotReturned: v ?? zVal() } }),
    fKey: (c) => `t16.approvalNotReturned.${c}`,
  },
];

type T16Row = FixedRow<ValTax>;

export const Table16: React.FC = () => {
  const heads: Array<keyof ValTax & string> = ['t', 'i', 'c', 's', 'x'];
  const { rows, onRowsChange, readOnly } = useFixedRows<ValTax>(T16_DEFS, { cols: heads });
  const valueOnly = (r: T16Row) => r.id === '16A';
  const columns: GridColumn<T16Row>[] = [
    particularsCol<T16Row>('Details', 300),
    ...heads.map((h) => {
      const col = moneyCol<T16Row>(
        h,
        FORM_HEAD_LABELS[h],
        (r) => (h !== 't' && valueOnly(r) ? null : r.v[h]),
        // SGST is the CGST figure and is locked (lockSgst): a CGST entry carries it.
        (r, v) => ({ ...r, v: h === 'c' ? { ...r.v, c: v ?? 0, s: v ?? 0 } : { ...r.v, [h]: v ?? 0 } }),
        { editable: (r) => h === 't' || !valueOnly(r) },
      );
      return h === 's' ? lockSgst(col) : col;
    }),
  ];
  return (
    <SectionCard
      title="16 · Information on supplies received from composition taxpayers, deemed supply under section 143 and goods sent on approval basis"
      description="Typed here — not part of the firm's sheet. 16A is value only."
    >
      <SheetGrid<T16Row> rows={rows} columns={columns} getRowId={(r) => r.id} onRowsChange={onRowsChange} readOnly={readOnly} label="GSTR-9 Table 16" />
    </SectionCard>
  );
};

// ---------------------------------------------------------------------------
// Table 19 — late fee payable and paid
// ---------------------------------------------------------------------------

type T19Key = 'cgst' | 'sgst';
type T19Val = { payable: number; paid: number };
const T19_ROWS: Array<{ k: T19Key; code: string; label: string }> = [
  { k: 'cgst', code: '19A', label: 'Central Tax' },
  { k: 'sgst', code: '19B', label: 'State Tax' },
];
const T19_DEFS: FixedRowDef<T19Val>[] = T19_ROWS.map((r) => ({
  id: r.k,
  code: r.code,
  label: r.label,
  read: (g) => g.t19?.[r.k] ?? { payable: 0, paid: 0 },
  write: (g, v) => ({ ...g, t19: { ...g.t19, [r.k]: v ?? { payable: 0, paid: 0 } } }),
  fKey: (c) => `t19.${r.k}.${c}`,
  // State tax late fee is the Central tax late fee: locked, entered through Central tax.
  ...(r.k === 'sgst' ? { follows: 'cgst' } : {}),
}));

type T19Row = FixedRow<T19Val>;

export const Table19: React.FC = () => {
  const { workings } = useWorkspace();
  const tol = workings.tolerance;
  const { rows, onRowsChange, readOnly } = useFixedRows<T19Val>(T19_DEFS, { cols: ['payable', 'paid'] });
  const diff = (r: T19Row) => r.v.payable - r.v.paid;
  const columns: GridColumn<T19Row>[] = [
    particularsCol<T19Row>('Description', 180),
    lockFollowerRows(moneyCol<T19Row>('payable', 'Payable', (r) => r.v.payable, (r, v) => ({ ...r, v: { ...r.v, payable: v ?? 0 } }))),
    lockFollowerRows(moneyCol<T19Row>('paid', 'Paid', (r) => r.v.paid, (r, v) => ({ ...r, v: { ...r.v, paid: v ?? 0 } }))),
    displayCol<T19Row>('diff', 'Payable − Paid', (r) => diff(r), { tone: (r) => diffTone(diff(r), tol) }),
  ];
  return (
    <SectionCard title="19 · Late fee payable and paid" description="Typed here — not part of the firm's sheet.">
      <SheetGrid<T19Row> rows={rows} columns={columns} getRowId={(r) => r.id} onRowsChange={onRowsChange} readOnly={readOnly} label="GSTR-9 Table 19" />
    </SectionCard>
  );
};

// ---------------------------------------------------------------------------
// Tables 17 / 18 — HSN-wise summary
// ---------------------------------------------------------------------------

const HSN_PATTERN = /^\d{4}(\d{2}){0,2}$/;
/** The offline tool's / sheet's column order, for pasted blocks (Rate is shown after Taxable value on screen). */
const HSN_PASTE_ORDER = ['hsn', 'description', 'uqc', 'qty', 'concessional', 'rate', 'taxable', 'tax.i', 'tax.c', 'tax.s', 'tax.x'];
const CONCESSIONAL = [
  { value: 'N', label: 'No' },
  { value: 'Y', label: 'Yes' },
];

const blankHsn = (): HsnRow => ({
  id: newId(),
  hsn: '',
  description: '',
  uqc: '',
  qty: 0,
  concessional: false,
  rate: null,
  taxable: 0,
  igst: 0,
  cgst: 0,
  sgst: null,
  cess: 0,
});

const HsnGrid: React.FC<{ field: 't17' | 't18'; label: string }> = ({ field, label }) => {
  const { docs, update, canEditHsn } = useWorkspace();
  const rows = docs.gstr9[field];
  const implied = (r: HsnRow) => impliedRate(r.taxable, rowTax(r));

  const columns: GridColumn<HsnRow>[] = [
    {
      key: 'hsn',
      header: 'HSN',
      type: 'text',
      width: 96,
      sticky: true,
      value: (r) => r.hsn,
      onEdit: (r, e) => ({ ...r, hsn: e.text.replace(/\s+/g, '') }),
      tone: (r) => (r.hsn && !HSN_PATTERN.test(r.hsn) ? 'warn' : undefined),
      title: (r) => (r.hsn && !HSN_PATTERN.test(r.hsn) ? 'HSN / SAC should be 4, 6 or 8 digits' : undefined),
    },
    { key: 'description', header: 'Description', type: 'text', width: 160, value: (r) => r.description, onEdit: (r, e) => ({ ...r, description: e.text }) },
    { key: 'uqc', header: 'UQC', type: 'text', width: 72, value: (r) => r.uqc, onEdit: (r, e) => ({ ...r, uqc: e.text.trim().toUpperCase() }) },
    moneyCol<HsnRow>('qty', 'Total quantity', (r) => r.qty, (r, v) => ({ ...r, qty: v ?? 0 }), { width: 100 }),
    moneyCol<HsnRow>('taxable', 'Taxable value', (r) => r.taxable, (r, v) => ({ ...r, taxable: v ?? 0 }), { width: 120 }),
    {
      key: 'rate',
      header: 'Rate %',
      type: 'percent',
      width: 80,
      value: (r) => r.rate,
      onEdit: (r, e) => ({ ...r, rate: e.num }),
      tone: (r) => (rateMismatch(r.rate, implied(r)) ? 'warn' : undefined),
      title: (r) => {
        const ir = implied(r);
        return ir === null ? undefined : `Implied rate ${fmtRate(ir)}${rateMismatch(r.rate, ir) ? ' — does not match the rate' : ''}`;
      },
    },
    {
      key: 'concessional',
      header: 'Concessional',
      type: 'select',
      width: 96,
      options: CONCESSIONAL,
      value: (r) => (r.concessional ? 'Y' : 'N'),
      onEdit: (r, e) => ({ ...r, concessional: e.text === 'Y' }),
    },
    ...taxInCols<HsnRow>(
      (r) => ({ i: r.igst, c: r.cgst, s: r.sgst, x: r.cess }),
      (r, t) => ({ ...r, igst: t.i, cgst: t.c, sgst: t.s, cess: t.x }),
      { prefix: 'tax', cess: true },
    ),
  ];

  // A row from the portal's HSN summary (portalHsn.ts) marks each cell typed over since, with the portal's figure.
  const FIELD_OF: Record<string, keyof Omit<HsnRow, 'id' | 'portal'>> = {
    hsn: 'hsn', description: 'description', uqc: 'uqc', qty: 'qty', taxable: 'taxable', rate: 'rate', concessional: 'concessional',
    'tax.i': 'igst', 'tax.c': 'cgst', 'tax.s': 'sgst', 'tax.x': 'cess',
  };
  const portalShown = (r: HsnRow, f: keyof Omit<HsnRow, 'id' | 'portal'>) => {
    const v = r.portal?.[f];
    if (typeof v === 'number') return fmtMoney(v);
    if (typeof v === 'boolean') return v ? 'Y' : 'N';
    return v === null || v === undefined || v === '' ? 'blank' : String(v);
  };
  const marked = columns.map((c) => {
    const f = FIELD_OF[c.key];
    if (!f) return c;
    return {
      ...c,
      tone: (r: HsnRow) => c.tone?.(r) ?? (hsnEdited(r).includes(f) ? 'variance' : undefined),
      title: (r: HsnRow) => c.title?.(r) ?? (hsnEdited(r).includes(f) ? `Typed over the portal's figure (portal: ${portalShown(r, f)})` : undefined),
    } as GridColumn<HsnRow>;
  });

  const totalTaxable = rows.reduce((s, r) => s + (Number(r.taxable) || 0), 0);
  const totalTax = addT(...rows.map((r) => rowTax(r)));

  return (
    <SheetGrid<HsnRow>
      rows={rows}
      columns={marked}
      getRowId={(r) => r.id}
      onRowsChange={(next) => update('gstr9', (d) => ({ ...d, [field]: next }))}
      readOnly={!canEditHsn}
      newRow={blankHsn}
      canDelete
      addLabel="Add HSN"
      label={label}
      maxHeight={FORM_GRID_MAX_H}
      pasteOrder={HSN_PASTE_ORDER}
      emptyText="No HSN rows yet — paste the summary straight from Excel or the offline tool, or add a row."
      footer={[
        {
          key: 'total',
          label: `Total (${rows.length} row${rows.length === 1 ? '' : 's'})`,
          tone: 'total',
          cells: { taxable: totalTaxable, ...taxFooter('tax', totalTax, true) },
        },
      ]}
    />
  );
};

/**
 * Table 17 is compulsory and its taxable value ties to 5N − 5F + 10 − 11; Mark prepared is refused until it does (hsnCheck.ts).
 * Exempt and nil rated supplies (5D, 5E) count on both sides; a shortfall made of Part B ledgers with no row
 * (exempt interest income, typically) is named, with a button that adds their rows.
 */
const HsnTieLine: React.FC = () => {
  const { workings, docs, update, canEditHsn } = useWorkspace();
  const h = hsnCheck(workings, docs.sales.partB);
  const addRows = () =>
    update('gstr9', (d) => ({ ...d, t17: [...d.t17, ...h.gapLedgers.map((l) => hsnRowForLedger(l, newId()))] }));
  const { noTaxRows, exempt5D, nil5E } = h.split;
  const taxNote = hsnTaxNote(workings);
  return (
    <div className="mt-2 space-y-1.5">
      {taxNote && <StepNotice id="hsn.tax" level="todo" short="HSN tax does not match Table 4">{taxNote}</StepNotice>}
      <p className={`flex items-start gap-1.5 text-xs ${h.ok ? 'text-muted-foreground' : 'font-medium text-destructive-strong'}`} role={h.ok ? undefined : 'alert'}>
        {h.ok
          ? <CheckCircle2 className="mt-px h-3.5 w-3.5 shrink-0 text-success-strong" aria-label="Ties" />
          : <XCircle className="mt-px h-3.5 w-3.5 shrink-0" aria-label="Does not tie" />}
        <span>
          {h.detail}
          {!h.ok && ' It cannot be submitted for verification until this is fixed.'}
        </span>
      </p>
      {(h.rows > 0 || exempt5D || nil5E) ? (
        <p className="text-xs text-muted-foreground">
          Exempt and nil rated supplies are counted on both sides: 5N includes 5D exempt ₹{fmtMoney(exempt5D)} and 5E nil rated ₹{fmtMoney(nil5E)};
          Table 17 rows with no tax hold ₹{fmtMoney(noTaxRows)}.
        </p>
      ) : null}
      {canEditHsn && h.gapLedgers.length > 0 && (
        <Button size="sm" variant="outline" onClick={addRows}>
          <Plus className="mr-1 h-3.5 w-3.5" />
          {h.gapLedgers.length === 1
            ? `Add a row for ${h.gapLedgers[0].ledger}${h.gapLedgers[0].sac ? ` (SAC ${h.gapLedgers[0].sac})` : ' (type its HSN / SAC)'}`
            : `Add rows for ${h.gapLedgers.map((l) => l.ledger).join(', ')}`}
        </Button>
      )}
    </div>
  );
};

export const Table17: React.FC = () => (
  <SectionCard
    title="17 · HSN wise summary of outward supplies"
    description="Compulsory. The GSTR-9 Pull saves the portal's auto-populated HSN summary here; the rows stay editable, and a cell typed over the portal's figure is marked. Its taxable value must equal outward supplies, 5N less non-GST supplies (5F), so exempt and nil rated supplies (5D, 5E, exempt interest included) need rows too, as in GSTR-1 Table 12. Export template gives an Excel in this table's column order with the rows already in it; Import template reads it back and checks every row. Pasting a block still works, in this order: HSN, Description, UQC, Quantity, Concessional (Y/N), Rate %, Taxable value, IGST, CGST, SGST, Cess. SGST left blank mirrors CGST."
    actions={<HsnExcelActions table="t17" />}
  >
    <HsnPortalLine table="t17" />
    <HsnGrid field="t17" label="GSTR-9 Table 17 HSN outward" />
    <HsnTieLine />
  </SectionCard>
);

export const Table18: React.FC = () => (
  <SectionCard title="18 · HSN wise summary of inward supplies" description="Same column order as Table 17." actions={<HsnExcelActions table="t18" />}>
    <HsnPortalLine table="t18" />
    <HsnGrid field="t18" label="GSTR-9 Table 18 HSN inward" />
  </SectionCard>
);
