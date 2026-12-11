import React from 'react';
import { useSearchParams } from 'react-router-dom';
import { DEFAULT_HEAD, EXPENSE_HEAD_LABEL, resolveHead, rowTax, totalTax } from '@/lib/gstr9/engine';
import type { ExpenseHead, InputSection, PurchaseRow } from '@/lib/gstr9/types';
import { useWorkspace } from '../WorkspaceContext';
import { SheetGrid, type GridColumn } from '../grid/SheetGrid';
import { displayCol } from '../grid/columns';
import { fmtMoney } from '../grid/money';
import { FigLink } from '../figure/FigLink';
import { purchasesLedger } from '../figure/targetsReco';

// Purchases › 9C heads: the ledger grid under the head table of HeadLanding
// (one card). Every P&L ledger with its GSTR-9C Table 14 head, editable; the
// one place a ledger's head is changed besides its own section grid. ITC reco ›
// 9C Table 14 shows the result and links here (?head=).

/** URL param holding the head filter, so a Table 14 row can open its own ledgers (?purchasestab=heads&head=freight). */
export const HEAD_FILTER_PARAM = 'head';

const SECTION_LABEL: Record<InputSection, string> = {
  purchase: 'Purchase',
  expense: 'Expense',
  capital_goods: 'Capital goods',
};

const HEAD_ORDER = Object.keys(EXPENSE_HEAD_LABEL) as ExpenseHead[];
const HEAD_OPTIONS = HEAD_ORDER.map((h) => ({ value: h, label: EXPENSE_HEAD_LABEL[h] }));
const MAX_HEIGHT = 'max(360px, calc(100vh - 360px))';

export type HeadFilter = ExpenseHead | 'all';

/** The head filter kept in the URL (?head=), shared by the head table's rows and the ledger grid. */
export const useHeadFilter = (): [HeadFilter, (f: HeadFilter) => void] => {
  const [params, setParams] = useSearchParams();
  const raw = params.get(HEAD_FILTER_PARAM);
  const filter: HeadFilter = raw && (HEAD_ORDER as string[]).includes(raw) ? (raw as ExpenseHead) : 'all';
  const setFilter = (f: HeadFilter) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (f === 'all') next.delete(HEAD_FILTER_PARAM);
        else next.set(HEAD_FILTER_PARAM, f);
        return next;
      },
      { replace: true },
    );
  return [filter, setFilter];
};

/**
 * The ledgers under the head picked in "Where each ledger lands" (all when
 * none is picked), with the editable 9C head. Rendered inside that card, so
 * the heads and their ledgers are one table to read, not two.
 */
export const LedgersByHead: React.FC<{ filter: HeadFilter }> = ({ filter }) => {
  const { docs, workings, update, readOnly } = useWorkspace();
  const ledgers = docs.purchases.rows;
  // ------------------------------------------------------------ ledgers by head
  const visible = filter === 'all' ? ledgers : ledgers.filter((r) => resolveHead(r) === filter);
  const calc = workings.purchases.rows;
  const itcOf = (r: PurchaseRow) => totalTax(calc[r.id]?.tax ?? rowTax(r));
  const columns: GridColumn<PurchaseRow>[] = [
    { key: 'ledger', header: 'Ledger', type: 'display', align: 'left', width: 260, sticky: true, value: (r) => r.ledger || '(unnamed ledger)' },
    { key: 'section', header: 'Section', type: 'display', align: 'left', width: 110, value: (r) => SECTION_LABEL[r.section] ?? r.section },
    // Figures from the ledger's Purchases section grid (figure/targetsReco.ts); only the head is set here.
    {
      ...displayCol<PurchaseRow>('taxable', 'Taxable value', (r) => r.taxable, { width: 132 }),
      render: (r) => <FigLink to={purchasesLedger(r.section, r.id, 'taxable')}>{fmtMoney(r.taxable)}</FigLink>,
    },
    {
      ...displayCol<PurchaseRow>('itc', 'ITC (total)', (r) => itcOf(r), { width: 120 }),
      render: (r) => <FigLink to={purchasesLedger(r.section, r.id)}>{fmtMoney(itcOf(r))}</FigLink>,
    },
    {
      key: 'head',
      header: '9C head',
      type: 'select',
      width: 260,
      options: HEAD_OPTIONS,
      blankLabel: '— Section default',
      value: (r) => r.head,
      placeholder: (r) => `${EXPENSE_HEAD_LABEL[DEFAULT_HEAD[r.section]]} (section default)`,
      title: () => 'Pick the GSTR-9C Table 14 head. Clear it (—) to follow the section default.',
      onEdit: (r, e) => ({ ...r, head: HEAD_OPTIONS.find((o) => o.value === e.text)?.value ?? null }),
    },
  ];
  const onRowsChange = (next: PurchaseRow[]) => {
    const byId = new Map(next.map((r) => [r.id, r]));
    update('purchases', (d) => ({ ...d, rows: d.rows.map((r) => byId.get(r.id) ?? r) }));
  };
  const visTaxable = visible.reduce((s, r) => s + (Number.isFinite(r.taxable) ? r.taxable : 0), 0);
  const visItc = visible.reduce((s, r) => s + itcOf(r), 0);

  return (
    <SheetGrid<PurchaseRow>
      label="P&L ledgers by GSTR-9C expense head"
      rows={visible}
      columns={columns}
      getRowId={(r) => r.id}
      readOnly={readOnly}
      onRowsChange={onRowsChange}
      maxHeight={MAX_HEIGHT}
      emptyText={ledgers.length === 0 ? 'No P&L ledgers yet. Enter them in sections (A)–(C) of this step.' : 'No ledgers under this head.'}
      footer={visible.length ? [{ key: 'total', label: filter === 'all' ? 'Total' : `Total · ${EXPENSE_HEAD_LABEL[filter]}`, tone: 'total', cells: { taxable: visTaxable, itc: visItc } }] : undefined}
    />
  );
};
