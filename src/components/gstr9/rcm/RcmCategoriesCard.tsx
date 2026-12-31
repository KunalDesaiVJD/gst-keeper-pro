import { noItcRule } from '@/lib/gstr9/noItcBuilder';
import React, { useState } from 'react';
import { Copy, Loader2, Rows3 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { num, STANDARD_RATES, totalTax } from '@/lib/gstr9/engine';
import { isPrevFy } from '@/lib/gstr9/rcmPaid';
import { loadPreviousYear } from '@/lib/gstr9/store';
import type { RcmCategory, RcmItcType, SupplyType } from '@/lib/gstr9/types';
import { SheetGrid, type CellTone, type GridColumn } from '../grid/SheetGrid';
import { displayCol, moneyCol } from '../grid/columns';
import { fmtRate } from '../grid/money';
import { Note, SectionCard } from '../ui';
import { useWorkspace } from '../WorkspaceContext';
import { linkedMoney, rcmPartB } from '../figure/targetsData';
import { CREDIT_USE_LABEL } from '@/lib/gstr9/rule42';
import type { CreditUse } from '@/lib/gstr9/types';
import { ITC_TABLE_OPTIONS, ITC_TYPE_OPTIONS, itcTableOf, newRcmCategory, PAID_FOR_OPTIONS, previousFY, SHEET_BLOCKS, SUPPLY_OPTIONS } from './rcmShared';

const rateTone = (rate: number): CellTone => (num(rate) <= 0 || !STANDARD_RATES.includes(num(rate)) ? 'warn' : undefined);
const rateTitle = (rate: number): string => {
  const r = num(rate);
  if (r <= 0) return 'No rate — no tax will be computed for this expense.';
  if (!STANDARD_RATES.includes(r)) return `${fmtRate(r)} is not a GST rate in force — check it (it will fall in 9C Table 9 "other rates").`;
  return `Total rate — intra-state it is split ${fmtRate(r / 2)} CGST + ${fmtRate(r / 2)} SGST.`;
};

/**
 * The RCM expense categories — one per expense block of the sheet
 * (TRANSPORTATION EXP, DELIVERY EXP, OFFICE RENT EXPENSE, ADVOCATE FEES …).
 */
const CREDIT_USE_OPTIONS = (Object.keys(CREDIT_USE_LABEL) as CreditUse[]).map((k) => ({ value: k, label: CREDIT_USE_LABEL[k] }));

const RcmCategoriesCard: React.FC = () => {
  const { docs, workings, update, readOnly, client, financialYear } = useWorkspace();
  const cats = docs.rcm.categories;
  const [copying, setCopying] = useState(false);
  const prevFy = previousFY(financialYear);

  const noItc = noItcRule(workings.ctx);
  const tableOf = (r: RcmCategory) => (noItc ? 'none' : itcTableOf(r.itcTable));
  const setCats = (rows: RcmCategory[]) => update('rcm', (d) => ({ ...d, categories: rows }));

  const seed = (list: Array<Pick<RcmCategory, 'name' | 'rate' | 'supplyType' | 'itcTable' | 'itcType'>>) =>
    update('rcm', (d) => (d.categories.length ? d : { ...d, categories: list.map((c) => newRcmCategory(c)) }));

  const copyPrevious = async () => {
    setCopying(true);
    try {
      const prev = await loadPreviousYear(client.id, financialYear);
      const list = (prev?.docs.rcm.categories ?? []).filter((c) => !isPrevFy(c));
      if (!list.length) {
        toast.info(`No RCM expenses were saved for FY ${prevFy}.`);
        return;
      }
      seed(
        list.map((c) => ({
          name: c.name ?? '',
          rate: num(c.rate),
          supplyType: c.supplyType === 'inter' ? 'inter' : 'intra',
          itcTable: itcTableOf(c.itcTable),
          itcType: c.itcType,
        })),
      );
      toast.success(`Copied ${list.length} RCM expense${list.length === 1 ? '' : 's'} from FY ${prevFy}. Months are empty.`);
    } catch (e) {
      toast.error('Could not load the previous year: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setCopying(false);
    }
  };

  const columns: GridColumn<RcmCategory>[] = [
    {
      key: 'name',
      header: 'RCM expense (ledger)',
      type: 'text',
      width: 240,
      sticky: true,
      value: (r) => r.name,
      onEdit: (r, e) => ({ ...r, name: e.text }),
    },
    {
      key: 'supply',
      header: 'Supply',
      type: 'select',
      width: 190,
      options: SUPPLY_OPTIONS,
      value: (r) => r.supplyType || 'intra',
      onEdit: (r, e) => ({ ...r, supplyType: (e.text || 'intra') as SupplyType }),
    },
    {
      key: 'table',
      header: 'GSTR-9 table',
      type: 'select',
      width: 210,
      options: ITC_TABLE_OPTIONS,
      value: (r) => tableOf(r),
      editable: () => !noItc,
      tone: () => (noItc ? 'muted' : undefined),
      title: () => noItc ? 'Builder on the no-ITC scheme: no credit is taken on RCM, whatever the expense.' : 'Where the ITC on this expense is reported in GSTR-9 Table 6. No ITC: the RCM is paid but no credit is taken (s.17(5), exempt use).',
      onEdit: (r, e) => ({ ...r, itcTable: itcTableOf(e.text) }),
    },
    {
      key: 'itcType',
      header: 'ITC is',
      type: 'select',
      width: 140,
      options: ITC_TYPE_OPTIONS,
      value: (r) => r.itcType ?? 'is',
      editable: (r) => tableOf(r) === '6C' || tableOf(r) === '6D',
      tone: (r) => (tableOf(r) === '6C' || tableOf(r) === '6D' ? undefined : 'muted'),
      title: (r) =>
        tableOf(r) === '6C' || tableOf(r) === '6D'
          ? 'The 6C / 6D column: inputs, capital goods or input services'
          : 'Only 6C and 6D are split by inputs, capital goods and input services',
      onEdit: (r, e) => {
        const t = (e.text || 'is') as RcmItcType;
        const { itcType: _drop, ...rest } = r;
        return t === 'is' ? rest : { ...rest, itcType: t };
      },
    },
    {
      key: 'use',
      header: 'Rule 42 use',
      type: 'select',
      width: 150,
      options: CREDIT_USE_OPTIONS,
      value: (r) => r.use ?? 'common',
      editable: (r) => tableOf(r) !== 'none' && r.itcType !== 'cg',
      tone: (r) => (tableOf(r) !== 'none' && r.itcType !== 'cg' ? undefined : 'muted'),
      title: (r) =>
        tableOf(r) === 'none' ? 'No ITC taken, so nothing for Rule 42'
          : r.itcType === 'cg' ? 'Capital goods are Rule 43’s'
            : 'Rule 42: Common (default), T1 non-business, T2 exempt only, T3 blocked u/s 17(5), T4 taxable only',
      onEdit: (r, e) => {
        const { use: _drop, ...rest } = r;
        return e.text && e.text !== 'common' && e.text in CREDIT_USE_LABEL ? { ...rest, use: e.text as CreditUse } : rest;
      },
    },
    {
      ...displayCol<RcmCategory>('taxable', 'Taxable (year)', (r) => workings.rcm.categories[r.id]?.total.t ?? 0, { width: 130 }),
      // The expense's column total on Part B.
      render: (r) => linkedMoney(workings.rcm.categories[r.id]?.total.t ?? 0, rcmPartB('total', `cat:${r.id}`)),
    },
    {
      key: 'rate',
      header: 'Rate %',
      type: 'percent',
      width: 80,
      value: (r) => num(r.rate),
      onEdit: (r, e) => ({ ...r, rate: e.num ?? 0 }),
      tone: (r) => rateTone(r.rate),
      title: (r) => rateTitle(r.rate),
    },
    displayCol<RcmCategory>('tax', 'Tax (year)', (r) => {
      const t = workings.rcm.categories[r.id]?.total;
      return t ? totalTax(t) : 0;
    }, { width: 120 }),
    moneyCol<RcmCategory>('unpaidTax', 'Tax not paid this FY', (r) => r.unpaidTax, (r, v) => {
        const { unpaidTax: _drop, ...rest } = r;
        return v === null ? rest : { ...rest, unpaidTax: v };
      }, {
        width: 140,
        nullable: true,
        editable: (r) => !isPrevFy(r) && !workings.ctx.rcmPaidLegacy,
        placeholder: (r) => { const u = workings.rcm.unpaid.byCategory[r.id]; return u ? totalTax(u) : null; },
        title: (r) => (isPrevFy(r) ? 'Previous FY’s RCM, paid in this year'
          : workings.ctx.rcmPaidLegacy ? 'This working was checked before ITC followed the payment: the whole books RCM carries ITC'
            : 'Total tax of this expense not paid in this FY’s GSTR-3Bs. Its ITC is the next FY’s only if a GSTR-3B of that year pays it. Worked out from books against 3.1(d); type to correct which expense it is, clear to go back.'),
      }),
    {
      key: 'paidFor',
      header: 'RCM of',
      type: 'select',
      width: 190,
      options: PAID_FOR_OPTIONS,
      value: (r) => r.paidFor ?? '',
      title: () => 'Previous FY: RCM of last year paid in this one, entered in the month it was paid; its ITC is this year’s. By DRC-03: no ITC, and the tax is not in this year’s 3.1(d).',
      onEdit: (r, e) => {
        const { paidFor: _drop, ...rest } = r;
        if (e.text !== 'prev_3b' && e.text !== 'prev_drc03') return rest;
        const { unpaidTax: _u, ...prevRow } = rest;
        return { ...prevRow, paidFor: e.text };
      },
    },
  ];

  const empty = readOnly ? (
    'No RCM expenses were entered for this year.'
  ) : (
    <div className="space-y-3">
      <div>No RCM expenses yet. Add one per reverse-charge expense ledger, or start from:</div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={copyPrevious} disabled={copying}>
          {copying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Copy className="h-3.5 w-3.5" />}
          Copy expenses from FY {prevFy}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => seed(SHEET_BLOCKS)}>
          <Rows3 className="h-3.5 w-3.5" /> The sheet’s four blocks
        </Button>
      </div>
    </div>
  );

  return (
    <SectionCard
      title="RCM expenses"
      description="One row per reverse-charge expense. The rate drives the tax (the sheet’s =D52*2.5%); the table decides where the ITC is reported in GSTR-9."
      excelRef="RCM rows 48 / 67 / 86 / 105 (expense blocks)"
    >
      <SheetGrid<RcmCategory>
        label="RCM expense categories"
        rows={cats}
        columns={columns}
        getRowId={(r) => r.id}
        onRowsChange={setCats}
        readOnly={readOnly}
        newRow={() => newRcmCategory()}
        canDelete
        addLabel="Add RCM expense"
        // Rate is shown after the taxable value; a block copied from the firm's list still pastes as name, rate, supply, table.
        pasteOrder={['name', 'rate', 'supply', 'table']}
        emptyText={empty}
        footer={
          cats.length
            ? [{ key: 'total', label: 'Total (Part B)', tone: 'total', cells: { taxable: workings.rcm.partB.t, tax: totalTax(workings.rcm.partB), unpaidTax: totalTax(workings.rcm.unpaid.total) } }]
            : undefined
        }
      />
      <Note tone="position">
        All RCM ITC is reported in <strong>6C</strong> (unregistered supplier, input services), as the sheet does, unless an expense is
        set to 6D (registered supplier) or 6F (import of services). The ITC is the RCM paid as per portal (Part A, 3.1(d) of this FY’s
        GSTR-3Bs, March’s filed in April included), whether the books are above or below it; these expenses only say which table it goes to
        and whether there is ITC. RCM not paid in them has no ITC in this GSTR-9 / 9C, nor in Table 8C or 13: it is the next FY’s only if
        that year’s GSTR-3B pays it (GSTN FAQ 26 on GSTR-9 / 9C), and never when it is paid by DRC-03. The unpaid tax itself stays payable.
      </Note>
    </SectionCard>
  );
};

export default RcmCategoriesCard;
