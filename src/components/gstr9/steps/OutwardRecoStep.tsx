import { BridgeHints } from '../portal/BridgeHints';
import React, { useMemo, useState } from 'react';
import { StepNotice } from '../notices/StepNotices';
import { ArrowRight } from 'lucide-react';
import { Badge } from '@/components/gstr9/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { OUTWARD_CATEGORY_LABEL, totalTax } from '@/lib/gstr9/engine';
import { CATEGORY_OPTIONS } from '../sales/salesEntry';
import type { Formulas, Gstr9ManualDoc, OutwardCategory, SalesRow, ValTax } from '@/lib/gstr9/types';
import { useWorkspace } from '../WorkspaceContext';
import { JustifyControl, Note, OpenDifferences, SectionCard, SourceChip } from '../ui';
import { SheetGrid, type GridColumn } from '../grid/SheetGrid';
import { diffTone, displayCol, moneyCol } from '../grid/columns';
import { FigureTable, type FigColumn, type FigRow } from '../reco/FigureTable';
import { anyValTax, mergePathFormulas, nz, pathFormulas, useGoToStep, useTabParam } from '../reco/helpers';
import { CountBadge, OpenBadge, StepTab, StepTabsList, ViewSwitch } from '../reco/StepTabs';
import { FigLink, type FigTarget } from '../figure/FigLink';
import { fmtMoney } from '../grid/money';
import { outwardBuckets, outwardExtra, portalT4, portalT4Total, salesPartARow, salesPartATotal } from '../figure/targetsReco';
import { G1A_T4_KEYS, G1A_T5_KEYS, PREV_FY_T4_KEYS, PREV_FY_T5_KEYS, type G1AT4Key, type G1AT5Key, type Gstr1AEffect, type AdditionalLiability, type PrevFySupplies, type PrevFyT4Key, type PrevFyT5Key, type T4Key } from '@/lib/gstr9/types';
import { Input } from '@/components/ui/input';
import { dutyMayEdit } from '@/lib/gstr9/sourceLock';
import { useAuth } from '@/contexts/AuthContext';
import { Gstr1aGuide, Gstr1aPointer } from '../reco/Gstr1aGuide';

// Step 6 — GSTR 9-OUTPUT: (A) data as per books vs (B) data auto-populated in
// GSTR-9 (portal system-computed Table 4), and the difference A − B with a
// justification per line. Every figure comes from workings.outward.

type Side = 'books' | 'portal' | 'diff';
type Head = keyof ValTax;

const SIDE_LABEL: Record<Side, string> = {
  books: '(A) As per books',
  portal: '(B) Auto-populated in GSTR-9',
  diff: 'Difference (A − B)',
};

/**
 * "All heads": value and every tax head for books, GSTR-9 and the
 * difference (needs about 1700 px of table — more than a 1920 screen with the
 * sidebar open). "Value + difference": books and GSTR-9 by value, the
 * difference head by head — so the difference and its status stay on screen
 * without scrolling sideways. The default follows the screen width.
 */
type CmpView = 'full' | 'compact';
/** Remembered in this browser only (a per-viewer convenience). */
const VIEW_KEY = 'gstk_ar_outward_view';
const initialView = (): CmpView => {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    if (v === 'full' || v === 'compact') return v;
    return window.matchMedia('(min-width: 2200px)').matches ? 'full' : 'compact';
  } catch {
    return 'compact';
  }
};

const TABS = ['compare', 'ledgers', 'extras', 'gstr1a', 'prevfy', 'addl'] as const;
/** The comparison and ledger grids fill the screen below the step's header area and scroll inside themselves. */
const MAX_HEIGHT = 'max(360px, calc(100vh - 300px))';

// ---------------------------------------------------------------------------
// Books vs GSTR-9 table
// ---------------------------------------------------------------------------

const ComparisonCard: React.FC = () => {
  const { docs, workings } = useWorkspace();
  const [view, setViewState] = useState<CmpView>(initialView);
  const setView = (v: CmpView) => {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* storage unavailable — the choice lasts for this visit */
    }
  };
  const goTo = useGoToStep();
  const out = workings.outward;
  const tol = workings.tolerance;
  const hasPortal = workings.g9.t4Source !== 'none';
  const diffKeys = useMemo(() => new Set(workings.diffs.map((d) => d.key)), [workings.diffs]);
  /** A justification control only for lines the engine actually pushed (icon-only in the wide "All heads" layout). */
  const status = (key: string) => (diffKeys.has(key) ? <JustifyControl lineKey={key} compact={view === 'full'} /> : <span className="text-muted-foreground">—</span>);
  const typedT4 = Object.keys(docs.portal.manual ?? {}).filter((k) => k.startsWith('gstr9.table4.')).length;

  const showCess = out.rows.some((r) => nz(r.books.x) || nz(r.portal.x));
  const heads: Array<[Head, string]> = [
    ['t', 'Value'],
    ['i', 'IGST'],
    ['c', 'CGST'],
    ['s', 'SGST'],
  ];
  if (showCess) heads.push(['x', 'Cess']);
  const sides: Side[] = hasPortal ? ['books', 'portal', 'diff'] : ['books'];
  // Compact keeps every head only on the difference side (with only books, there is nothing to compare: all heads show).
  const compact = view === 'compact' && hasPortal;
  const columns: FigColumn[] = sides.flatMap((side) =>
    heads
      .filter(([h]) => !compact || side === 'diff' || h === 't')
      .map(([h, hl]) => ({ key: `${side}.${h}`, header: hl, group: SIDE_LABEL[side], width: h === 't' ? 120 : 100 })),
  );

  const figures = (books: ValTax, portal: ValTax, diff: ValTax) => {
    const values: Record<string, number> = {};
    const tones: FigRow['tones'] = {};
    const bySide: Record<Side, ValTax> = { books, portal, diff };
    sides.forEach((side) =>
      heads.forEach(([h]) => {
        values[`${side}.${h}`] = bySide[side][h];
        if (side === 'diff') tones[`${side}.${h}`] = diffTone(diff[h], tol);
      }),
    );
    return { values, tones };
  };

  // Figure links (figure/targetsReco.ts): books open the ledger buckets (or the books-side extras they come
  // from), the GSTR-9 side its row of Portal data › Table 4; the difference is this step's own.
  const X = docs.gstr9.t4BooksExtra;
  const booksLink = (key: string, h: Head): FigTarget => {
    if (key === 'amd') return outwardExtra(anyValTax(X.amd_pos) || !anyValTax(X.amd_neg) ? 'amd_pos' : 'amd_neg', h);
    if ((key === 'at' || key === 'dr_nt') && anyValTax(X[key])) {
      const r = out.rows.find((x) => x.key === key);
      const ledgerPart = r ? anyValTax({ t: r.books.t - X[key].t, i: r.books.i - X[key].i, c: r.books.c - X[key].c, s: r.books.s - X[key].s, x: r.books.x - X[key].x }) : false;
      if (!ledgerPart) return outwardExtra(key, h);
    }
    return outwardBuckets;
  };
  const portalLink = (key: string, h: Head): FigTarget => portalT4((key === 'amd' ? 'amd_pos' : key) as T4Key, h);
  const linksFor = (rowKey: string | null): FigRow['links'] => {
    const links: NonNullable<FigRow['links']> = {};
    heads.forEach(([h]) => {
      if (rowKey) links[`books.${h}`] = booksLink(rowKey, h);
      if (hasPortal) links[`portal.${h}`] = rowKey ? portalLink(rowKey, h) : portalT4Total(h);
    });
    return links;
  };

  const rows: FigRow[] = out.rows.map((r) => {
    const { values, tones } = figures(r.books, r.portal, r.diff);
    const key = `out.${r.key}`;
    return {
      links: linksFor(r.key),
      key: r.key,
      code: r.table,
      label: r.subtract ? (
        <>
          {r.label} <span className="font-mono text-destructive-strong" title="Deducted in the total">(−)</span>
        </>
      ) : (
        r.label
      ),
      values,
      tones,
      muted: !anyValTax(r.books) && !anyValTax(r.portal),
      status: hasPortal ? status(key) : undefined,
    };
  });
  const totals = figures(out.booksTotal, out.portalTotal, out.diffTotal);
  const footer: FigRow[] = [
    {
      key: 'total',
      label: 'TOTAL (credit notes deducted)',
      values: totals.values,
      links: linksFor(null),
      tones: totals.tones,
      status: hasPortal ? status('out.total') : undefined,
    },
  ];

  return (
    <SectionCard
      title="Books vs GSTR-9 auto-populated (Table 4)"
      description="Each line: books on the left, the portal's system-computed GSTR-9 in the middle, the difference and its reason on the right."
      excelRef="GSTR 9-OUTPUT B5:L32"
      actions={
        <>
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            GSTR-9 Table 4 <SourceChip meta={docs.portal.gstr9Meta} manual={!docs.portal.gstr9Meta?.source && typedT4 > 0} />
            {!!docs.portal.gstr9Meta?.source && typedT4 > 0 && <span title="Cells of Table 4 typed over the portal figures on the Portal data step">· {typedT4} typed</span>}
          </span>
          {hasPortal && (
            <ViewSwitch<CmpView>
              label="Columns of the comparison"
              value={view}
              onChange={setView}
              options={[
                { value: 'compact', label: 'Value + difference', title: 'Books and GSTR-9 by value; the difference in every head' },
                { value: 'full', label: 'All heads', title: 'Value and every tax head for books, GSTR-9 and the difference' },
              ]}
            />
          )}
        </>
      }
    >
      {!hasPortal && (
        <StepNotice
          id="nofetch"
          level="todo"
          short="GSTR-9 system-computed figures not fetched"
          lead="Column (B) is empty: the GSTR-9 auto-populated figures are not in yet."
          action={
            <Button size="sm" onClick={() => goTo('portal')}>
              Go to Portal data <ArrowRight className="ml-1 h-3.5 w-3.5" aria-hidden="true" />
            </Button>
          }
        >
          <span className="text-xs text-muted-foreground">
            They come only from the GST portal: fetch the GSTR-9 system-computed JSON, upload it, or type Table 4 on the Portal data step. The app’s own GSTR-1 is never used here. Until then only the books side is shown.
          </span>
          {diffKeys.has('out.portal') && <JustifyControl lineKey="out.portal" className="ml-2" />}
        </StepNotice>
      )}
      <FigureTable
        label="GSTR 9-OUTPUT: books vs GSTR-9 auto-populated"
        columns={columns}
        rows={rows}
        footer={footer}
        withStatus={hasPortal}
        maxHeight={MAX_HEIGHT}
        labelWidth={compact ? 200 : 220}
        narrowStatus={view === 'full'}
      />
      {hasPortal && workings.stepOpen.outward > 0 && <Gstr1aPointer />}
      <p className="text-[11px] text-muted-foreground">
        {hasPortal && `Difference is always Books − GSTR-9. Red: beyond the ₹${tol} tolerance on some head — give a reason in Status. `}
        Credit notes (4I) are shown as positive figures and deducted in the total.
        {workings.g9.g1a.inUse && ' The GSTR-9 column includes the GSTR-1A effect (tab GSTR-1A effect).'}
        {workings.g9.prevFy.inUse && ' The GSTR-9 column leaves out the previous FY supplies (tab Previous FY supplies).'}
        {workings.g9.addl.inUse && ' The GSTR-9 column includes the additional liability paid by DRC-03 (tab Additional liability).'}
        {!showCess && ' Cess columns are hidden (nil throughout).'}
        {compact && ' Books and GSTR-9 tax heads: switch to All heads.'}
      </p>
    </SectionCard>
  );
};

// ---------------------------------------------------------------------------
// Categorise sales ledgers (PL-OUTPUT Part A → Table 4 bucket)
// ---------------------------------------------------------------------------

const CategoriseCard: React.FC = () => {
  const { docs, workings, update, readOnly } = useWorkspace();
  const goTo = useGoToStep();
  const rows = docs.sales.partA;
  const calc = workings.sales.rows;
  const isReturn = (r: SalesRow) => !!calc[r.id]?.isReturn;

  const counts = useMemo(() => {
    const c: Partial<Record<OutwardCategory | 'cr_nt', number>> = {};
    rows.forEach((r) => {
      const k = calc[r.id]?.isReturn ? 'cr_nt' : r.category;
      c[k] = (c[k] ?? 0) + 1;
    });
    return c;
  }, [rows, calc]);

  const columns: GridColumn<SalesRow>[] = [
    { key: 'ledger', header: 'Ledger', type: 'display', align: 'left', width: 260, sticky: true, value: (r) => r.ledger || '(unnamed ledger)' },
    { key: 'supply', header: 'Supply', type: 'display', align: 'left', width: 96, value: (r) => (r.supplyType === 'inter' ? 'Inter-state' : 'Intra-state') },
    // Figures from Sales › Part A (figure/targetsReco.ts); only the bucket is set here.
    {
      ...displayCol<SalesRow>('taxable', 'Taxable value', (r) => r.taxable, { width: 132 }),
      render: (r) => <FigLink to={salesPartARow(r.id, 'taxable')}>{fmtMoney(r.taxable)}</FigLink>,
    },
    {
      ...displayCol<SalesRow>('tax', 'Total tax', (r) => (calc[r.id] ? totalTax(calc[r.id].tax) : null), { width: 120 }),
      render: (r) => (calc[r.id] ? <FigLink to={salesPartARow(r.id)}>{fmtMoney(totalTax(calc[r.id].tax))}</FigLink> : <span className="text-muted-foreground">—</span>),
    },
    {
      key: 'category',
      header: 'GSTR-9 bucket',
      type: 'select',
      width: 200,
      options: CATEGORY_OPTIONS,
      value: (r) => r.category,
      title: (r) =>
        isReturn(r)
          ? 'Negative ledger — reported as a credit note (4I) automatically. Pick Advances (4F) if it is an advance adjusted.'
          : 'Type or pick the Table 4 bucket',
      render: (r) =>
        isReturn(r) ? (
          <span className="italic text-muted-foreground">Credit note (4I) · automatic</span>
        ) : (
          <span>{OUTWARD_CATEGORY_LABEL[r.category] ?? r.category}</span>
        ),
      onEdit: (r, e) => ({ ...r, category: CATEGORY_OPTIONS.find((o) => o.value === e.text)?.value ?? 'b2b' }),
    },
  ];

  const taxableTotal = workings.sales.partATaxable;

  return (
    <SectionCard
      title="Categorise sales ledgers"
      description="Put each taxable income ledger in its GSTR-9 Table 4 bucket so the books side splits the way the portal does."
      excelRef="PL-OUTPUT Part A → GSTR 9-OUTPUT column C"
    >
      <Note tone="position">
        The sheet puts all of PL-OUTPUT Part A into B2B, so the B2C and SEZ rows of the comparison show differences that mean nothing. Here each ledger carries a bucket (B2B by default, as the sheet does) and negative ledgers are credit notes (4I), except in Advances (4F), where a negative ledger is an advance adjusted and nets 4F. Tagging moves figures between rows — it never changes the total.
      </Note>
      {rows.length > 0 && (
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {(Object.keys(OUTWARD_CATEGORY_LABEL) as OutwardCategory[]).map((k) =>
            counts[k] ? (
              <Badge key={k} variant="outline" className="font-normal">
                {OUTWARD_CATEGORY_LABEL[k]} · {counts[k]}
              </Badge>
            ) : null,
          )}
          {counts.cr_nt ? (
            <Badge variant="outline" className="font-normal">
              Credit notes (4I) · {counts.cr_nt}
            </Badge>
          ) : null}
        </div>
      )}
      <SheetGrid<SalesRow>
        label="Sales ledgers by GSTR-9 bucket"
        rows={rows}
        columns={columns}
        getRowId={(r) => r.id}
        readOnly={readOnly}
        onRowsChange={(next) => update('sales', (d) => ({ ...d, partA: next }))}
        rowTone={(r) => (isReturn(r) ? 'muted' : undefined)}
        maxHeight={MAX_HEIGHT}
        emptyText={
          <span>
            No taxable income ledgers yet.{' '}
            <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => goTo('sales')}>
              Enter them on the Sales step
            </Button>
          </span>
        }
        footer={rows.length ? [{ key: 'total', label: 'Total Part A', tone: 'total', cells: {
                taxable: <FigLink to={salesPartATotal('taxable')}>{fmtMoney(taxableTotal)}</FigLink>,
                tax: <FigLink to={salesPartATotal()}>{fmtMoney(totalTax(workings.sales.partA))}</FigLink>,
              } }] : undefined}
      />
    </SectionCard>
  );
};

// ---------------------------------------------------------------------------
// Books-side extras (4F, 4J, 4K, 4L) — rarely used
// ---------------------------------------------------------------------------

type ExtraKey = keyof Gstr9ManualDoc['t4BooksExtra'];
interface ExtraRow {
  id: ExtraKey;
  table: string;
  label: string;
  v: ValTax;
  f?: Formulas;
}

/** Doc-level formula paths for these rows: docs.gstr9.f["t4BooksExtra.<row>.<col>"]. */
const EXTRA_F_ROOT = 't4BooksExtra.';

const EXTRA_ROWS: Array<Omit<ExtraRow, 'v' | 'f'>> = [
  { id: 'at', table: '4F', label: 'Advances on which tax is paid, invoice not issued' },
  { id: 'dr_nt', table: '4J', label: 'Debit notes' },
  { id: 'amd_pos', table: '4K', label: 'Supplies / tax declared through amendments (+)' },
  { id: 'amd_neg', table: '4L', label: 'Supplies / tax reduced through amendments (−)' },
];

const ExtrasCard: React.FC = () => {
  const { docs, update, readOnly } = useWorkspace();
  const X = docs.gstr9.t4BooksExtra;
  const inUse = EXTRA_ROWS.filter((r) => anyValTax(X[r.id])).length;

  const rows: ExtraRow[] = EXTRA_ROWS.map((r) => ({ ...r, v: X[r.id], f: pathFormulas(docs.gstr9.f, `${EXTRA_F_ROOT}${r.id}.`) }));
  const heads: Array<[Head, string]> = [
    ['t', 'Value'],
    ['i', 'IGST'],
    ['c', 'CGST'],
    ['s', 'SGST'],
    ['x', 'Cess'],
  ];
  const columns: GridColumn<ExtraRow>[] = [
    { key: 'table', header: 'Table', type: 'display', align: 'left', width: 60, value: (r) => r.table },
    { key: 'label', header: 'Particulars', type: 'display', align: 'left', width: 320, value: (r) => r.label },
    ...heads.map(([h, hl]) =>
      moneyCol<ExtraRow>(h, hl, (r) => r.v[h], (r, n) => ({ ...r, v: { ...r.v, [h]: n ?? 0 } }), { width: h === 'x' ? 100 : 124 }),
    ),
  ];

  return (
    <SectionCard
      title={
        <span className="inline-flex items-center gap-1.5">
          Books-side extras — advances, debit notes, amendments
          {inUse > 0 && (
            <Badge variant="info" className="ml-1 text-[10px] font-normal">
              {inUse} in use
            </Badge>
          )}
        </span>
      }
      description="Rarely needed. Only for advances (4F), debit notes (4J) or amendments (4K/4L) not already in a Sales ledger; a Sales ledger tagged 4F or 4J is added to these."
      excelRef="GSTR-9 4F, 4J–4L (books column)"
    >
      <SheetGrid<ExtraRow>
          label="Books-side advances, debit notes and amendments"
          rows={rows}
          columns={columns}
          getRowId={(r) => r.id}
          readOnly={readOnly}
          onRowsChange={(next) =>
            update('gstr9', (d) => {
              const t4BooksExtra = { ...d.t4BooksExtra };
              next.forEach((r) => {
                t4BooksExtra[r.id] = { t: r.v.t, i: r.v.i, c: r.v.c, s: r.v.s, x: r.v.x };
              });
              return { ...d, t4BooksExtra, f: mergePathFormulas(d.f, EXTRA_F_ROOT, next) };
            })
          }
        />
    </SectionCard>
  );
};

// ---------------------------------------------------------------------------
// GSTR-1A effect (§6 position 48) — what the year's GSTR-1A changed in Tables 4 and 5
// ---------------------------------------------------------------------------

interface G1aRow {
  id: string;
  table: string;
  label: string;
  /** Table 5 rows carry a value only. */
  t5: boolean;
  v: ValTax;
}

const G1A_T4_LABEL: Record<G1AT4Key, [string, string]> = {
  b2c: ['4A', 'B2C supplies'],
  b2b: ['4B', 'B2B supplies'],
  exp: ['4C', 'Exports on payment of tax'],
  sez: ['4D', 'SEZ on payment of tax'],
  deemed: ['4E', 'Deemed exports'],
  at: ['4F', 'Advances on which tax is paid'],
  cr_nt: ['4I', 'Credit notes (enter as a positive figure)'],
  dr_nt: ['4J', 'Debit notes'],
};
const G1A_T5_LABEL: Record<G1AT5Key, [string, string]> = {
  zero_rtd: ['5A', 'Exports without payment of tax'],
  sez: ['5B', 'SEZ without payment of tax'],
  exmt: ['5D', 'Exempted'],
  nil: ['5E', 'Nil rated'],
  non_gst: ['5F', 'Non-GST supply'],
  cr_nt: ['5H', 'Credit notes (enter as a positive figure)'],
};

const n0 = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const zv = (): ValTax => ({ t: 0, i: 0, c: 0, s: 0, x: 0 });
const nv = (v: Partial<ValTax> | undefined): ValTax => ({ t: n0(v?.t), i: n0(v?.i), c: n0(v?.c), s: n0(v?.s), x: n0(v?.x) });

const Gstr1aCard: React.FC = () => {
  const { docs, workings, update, readOnly, role } = useWorkspace();
  const G = docs.gstr9.g1a;
  const { can } = useAuth();
  const locked = readOnly || !dutyMayEdit('gstr9', 'g1a', can);
  const [note, setNote] = useState(G?.note ?? '');

  const rows: G1aRow[] = [
    ...G1A_T4_KEYS.map((k) => ({ id: `t4.${k}`, table: G1A_T4_LABEL[k][0], label: G1A_T4_LABEL[k][1], t5: false, v: nv(G?.t4?.[k]) })),
    ...G1A_T5_KEYS.map((k) => ({ id: `t5.${k}`, table: G1A_T5_LABEL[k][0], label: G1A_T5_LABEL[k][1], t5: true, v: { ...zv(), t: n0(G?.t5?.[k]) } })),
  ];
  const heads: Array<[keyof ValTax, string]> = [
    ['t', 'Value'],
    ['i', 'IGST'],
    ['c', 'CGST'],
    ['s', 'SGST'],
    ['x', 'Cess'],
  ];
  const lockTitle = locked ? () => (readOnly ? 'Read only' : 'Needs the duty GSTR-1A effect (Settings › User Control › Roles & Responsibilities): it changes the portal figures.') : undefined;
  const columns: GridColumn<G1aRow>[] = [
    { key: 'table', header: 'Table', type: 'display', align: 'left', width: 60, value: (r) => r.table },
    { key: 'label', header: 'Particulars', type: 'display', align: 'left', width: 300, value: (r) => r.label },
    ...heads.map(([h, hl]) =>
      moneyCol<G1aRow>(h, hl, (r) => (r.t5 && h !== 't' ? null : r.v[h]), (r, n) => ({ ...r, v: { ...r.v, [h]: n ?? 0 } }), {
        width: h === 'x' ? 100 : 124,
        editable: (r) => !locked && !(r.t5 && h !== 't'),
        title: lockTitle,
      }),
    ),
  ];

  const save = (next: G1aRow[], nextNote: string) =>
    update('gstr9', (d) => {
      const t4: Gstr1AEffect['t4'] = {};
      const t5: Gstr1AEffect['t5'] = {};
      next.forEach((r) => {
        const [side, k] = r.id.split('.') as ['t4' | 't5', string];
        if (side === 't4') t4[k as G1AT4Key] = { t: r.v.t, i: r.v.i, c: r.v.c, s: r.v.s, x: r.v.x };
        else t5[k as G1AT5Key] = r.v.t;
      });
      return { ...d, g1a: { t4, t5, note: nextNote.trim() } };
    });

  // The 4 total less the 5 total: a supply moved between the tables (e.g. 4C → 5A) nets to nil.
  const g = workings.g9.g1a;
  const net4 = G1A_T4_KEYS.reduce((a, k) => a + (k === 'cr_nt' ? -1 : 1) * n0(g.t4[k].t), 0);
  const net5 = G1A_T5_KEYS.reduce((a, k) => a + (k === 'cr_nt' ? -1 : 1) * n0(g.t5[k]), 0);
  const tax4 = G1A_T4_KEYS.reduce((a, k) => a + (k === 'cr_nt' ? -1 : 1) * (n0(g.t4[k].i) + n0(g.t4[k].c) + n0(g.t4[k].s) + n0(g.t4[k].x)), 0);

  return (
    <SectionCard
      title={
        <span className="inline-flex items-center gap-1.5">
          GSTR-1A effect on the system-computed GSTR-9
          {g.inUse && (
            <Badge variant="info" className="ml-1 text-[10px] font-normal">
              in use
            </Badge>
          )}
        </span>
      }
      description="From FY 2024-25 GSTR-9 Tables 4 and 5 are auto-populated from GSTR-1, IFF and GSTR-1A. Where the portal's figure still leaves a GSTR-1A out, type here what it added (+) or took off (−) each row. Table 4 becomes the portal figure plus this; Table 5 stays the books', and its portal cross-check takes the same effect."
      excelRef="GSTR-9 Tables 4 and 5 (portal column)"
    >
      <Gstr1aGuide />
      <Note tone="position">
        Signed: a GSTR-1A that turned exports on payment of tax into exports under LUT is entered as 4C −value and −IGST, and 5A +value. The effect changes 4N, 5N and so the Table 17 (HSN) tie. Typing it needs the duty GSTR-1A effect; keep the GSTR-1A returns (months, ARN) on file and name them below.
      </Note>
      <SheetGrid<G1aRow>
        label="GSTR-1A effect on Tables 4 and 5"
        rows={rows}
        columns={columns}
        getRowId={(r) => r.id}
        readOnly={locked}
        onRowsChange={(next) => save(next, note)}
      />
      <div className="flex flex-col gap-1">
        <label htmlFor="g1a-note" className="text-xs font-medium">
          Which GSTR-1A (months, ARN) and what it changed
        </label>
        <Input
          id="g1a-note"
          value={note}
          disabled={locked}
          placeholder="e.g. GSTR-1A Nov and Dec 2025: exports moved from with payment of tax to LUT"
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => { if (note.trim() !== (G?.note ?? '')) save(rows, note); }}
          className="h-8 text-xs"
        />
      </div>
      {g.inUse && (
        <p className="text-[11px] text-muted-foreground">
          Net effect: Table 4 value {fmtMoney(net4)} (tax {fmtMoney(tax4)}), Table 5 value {fmtMoney(net5)}; 5N moves by {fmtMoney(net4 + net5)}.
          {Math.abs(net4 + net5) > 0.5 && ' Not nil: the GSTR-1A changed the year\'s turnover, not only where a supply sits.'}
        </p>
      )}
    </SectionCard>
  );
};


// ---------------------------------------------------------------------------
// Previous FY supplies (§6 position 49) — an earlier FY's supplies declared in this FY's returns
// ---------------------------------------------------------------------------

const PY_T4_LABEL: Record<PrevFyT4Key, [string, string]> = {
  ...G1A_T4_LABEL,
  amd_pos: ['4K', 'Amendments (+) of an earlier FY\'s documents'],
  amd_neg: ['4L', 'Amendments (−) of an earlier FY\'s documents'],
};
const PY_T5_LABEL: Record<PrevFyT5Key, [string, string]> = {
  ...G1A_T5_LABEL,
  amd_pos: ['5J', 'Amendments (+)'],
  amd_neg: ['5K', 'Amendments (−)'],
};

const PrevFyCard: React.FC = () => {
  const { docs, workings, update, readOnly, financialYear } = useWorkspace();
  const G = docs.gstr9.prevFy;
  const { can } = useAuth();
  const locked = readOnly || !dutyMayEdit('gstr9', 'prevFy', can);
  const [note, setNote] = useState(G?.note ?? '');

  const rows: G1aRow[] = [
    ...PREV_FY_T4_KEYS.map((k) => ({ id: `t4.${k}`, table: PY_T4_LABEL[k][0], label: PY_T4_LABEL[k][1], t5: false, v: nv(G?.t4?.[k]) })),
    ...PREV_FY_T5_KEYS.map((k) => ({ id: `t5.${k}`, table: PY_T5_LABEL[k][0], label: PY_T5_LABEL[k][1], t5: true, v: { ...zv(), t: n0(G?.t5?.[k]) } })),
  ];
  const heads: Array<[keyof ValTax, string]> = [['t', 'Value'], ['i', 'IGST'], ['c', 'CGST'], ['s', 'SGST'], ['x', 'Cess']];
  const lockTitle = locked ? () => (readOnly ? 'Read only' : 'Needs the duty Previous FY supplies in GSTR-9 (Settings › User Control › Roles & Responsibilities): it changes the portal figures.') : undefined;
  const columns: GridColumn<G1aRow>[] = [
    { key: 'table', header: 'Table', type: 'display', align: 'left', width: 60, value: (r) => r.table },
    { key: 'label', header: 'Particulars', type: 'display', align: 'left', width: 300, value: (r) => r.label },
    ...heads.map(([h, hl]) =>
      moneyCol<G1aRow>(h, hl, (r) => (r.t5 && h !== 't' ? null : r.v[h]), (r, n) => ({ ...r, v: { ...r.v, [h]: n ?? 0 } }), {
        width: h === 'x' ? 100 : 124,
        editable: (r) => !locked && !(r.t5 && h !== 't'),
        title: lockTitle,
      }),
    ),
  ];

  const save = (next: G1aRow[], nextNote: string) =>
    update('gstr9', (d) => {
      const t4: PrevFySupplies['t4'] = {};
      const t5: PrevFySupplies['t5'] = {};
      next.forEach((r) => {
        const [side, k] = r.id.split('.') as ['t4' | 't5', string];
        if (side === 't4') t4[k as PrevFyT4Key] = { t: r.v.t, i: r.v.i, c: r.v.c, s: r.v.s, x: r.v.x };
        else t5[k as PrevFyT5Key] = r.v.t;
      });
      return { ...d, prevFy: { t4, t5, note: nextNote.trim() } };
    });

  const g = workings.g9.prevFy;
  const out4 = PREV_FY_T4_KEYS.reduce((a, k) => a + (k === 'cr_nt' || k === 'amd_neg' ? -1 : 1) * n0(g.t4[k].t), 0);
  const out5 = PREV_FY_T5_KEYS.reduce((a, k) => a + (k === 'cr_nt' || k === 'amd_neg' ? -1 : 1) * n0(g.t5[k]), 0);
  const taxOut = n0(g.tax.i) + n0(g.tax.c) + n0(g.tax.s) + n0(g.tax.x);
  const fyStart = Number(String(financialYear).slice(0, 4));
  const prevFyLabel = Number.isFinite(fyStart) ? `${fyStart - 1}-${String(fyStart % 100).padStart(2, '0')}` : 'the previous FY';
  // The April return is where the previous FY's March supplies usually land: show what it reported.
  const apr = docs.portal.months?.apr?.turnover;
  const aprTax = docs.portal.months?.apr?.outTax;
  const aprTaxTotal = aprTax ? n0(aprTax.i) + n0(aprTax.c) + n0(aprTax.s) + n0(aprTax.x) : 0;
  const named = !!G?.note?.trim();

  return (
    <SectionCard
      title={
        <span className="inline-flex items-center gap-1.5">
          Previous FY supplies declared in this year&apos;s returns
          {g.inUse && (
            <Badge variant="info" className="ml-1 text-[10px] font-normal">
              in use
            </Badge>
          )}
        </span>
      }
      description="GSTR-9 Tables 4 to 7 report the year's own supplies only (instructions to the form). The system-computed Table 4 adds up every GSTR-1 filed for this FY, so a supply of an earlier FY declared in them (March's receipts in the April return, an amendment of last year's invoice) sits in it too. Type here what the portal's Table 4 / 5 holds for such supplies: it is taken off Table 4 (and Table 5's portal cross-check), so 4N, 5N and the Table 17 (HSN) tie follow."
      excelRef="GSTR-9 Tables 4 and 5 (portal column), less"
    >
      <Note tone="position">
        {`Enter positive figures as the portal row holds them (a credit note too); they are taken off. Their tax stays in Table 9, which reports the tax paid in the returns filed during the FY, and the Table 4N vs Table 9 line adds it back. They belong to FY ${prevFyLabel}'s GSTR-9: Table 10 (or 11) if declared by 30 November, with the tax in its Table 14. If that GSTR-9 left them out (or they were declared after the cut-off), leave them in this year's Table 4 instead and say so in the remark, so they are reported once. Needs the duty Previous FY supplies in GSTR-9.`}
      </Note>
      {g.inUse && g.leftOut && (
        <Note tone="warn">
          The portal had already left these supplies out: its own Table 4 tax is short of Table 9 (the GSTR-3Bs) by the tax typed here. Taking them off again removes this year&apos;s own supplies. Clear these figures; the 4N vs Table 9 line then carries the tax paid this year for FY {prevFyLabel} (&ldquo;Portal tax higher, nothing due&rdquo;).
        </Note>
      )}
      {apr && (Math.abs(n0(apr.taxable)) > 0.5 || Math.abs(n0(apr.nonGst)) > 0.5) && (
        <p className="text-[11px] text-muted-foreground">
          April GSTR-3B (where the previous FY&apos;s March supplies usually land): taxable {fmtMoney(n0(apr.taxable))}, tax {fmtMoney(aprTaxTotal)}, non-GST {fmtMoney(n0(apr.nonGst))}. Check it against the books of FY {prevFyLabel} before typing.
        </p>
      )}
      <SheetGrid<G1aRow>
        label="Previous FY supplies taken off Tables 4 and 5"
        rows={rows}
        columns={columns}
        getRowId={(r) => r.id}
        readOnly={locked}
        onRowsChange={(next) => save(next, note)}
      />
      <div className="flex flex-col gap-1">
        <label htmlFor="prevfy-note" className="text-xs font-medium">
          Which supplies, which returns, and where FY {prevFyLabel}&apos;s GSTR-9 reported them
        </label>
        <Input
          id="prevfy-note"
          value={note}
          disabled={locked}
          placeholder={`e.g. March receipts of FY ${prevFyLabel} declared in the April 3B / GSTR-1; reported in FY ${prevFyLabel} GSTR-9 Table 10, tax in Table 14`}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => { if (note.trim() !== (G?.note ?? '')) save(rows, note); }}
          className="h-8 text-xs"
        />
      </div>
      {g.inUse && (
        <p className="text-[11px] text-muted-foreground">
          Taken off: Table 4 value {fmtMoney(out4)} (tax {fmtMoney(taxOut)}), Table 5 value {fmtMoney(out5)}; 5N falls by {fmtMoney(out4 + out5)}.
          {!named && <span className="text-destructive"> Name the supplies and the earlier GSTR-9 above: the reviewer needs it.</span>}
        </p>
      )}
    </SectionCard>
  );
};


// ---------------------------------------------------------------------------
// Additional liability (§6 position 50) — this FY's supplies left out of GSTR-1 / 3B, declared in GSTR-9, paid by DRC-03
// ---------------------------------------------------------------------------

const AD_ROW_KEYS: G1AT4Key[] = ['b2c', 'b2b', 'exp', 'sez', 'deemed', 'at'];

const AddlCard: React.FC = () => {
  const { docs, workings, update, readOnly } = useWorkspace();
  const G = docs.gstr9.addl;
  const { can } = useAuth();
  const locked = readOnly || !dutyMayEdit('gstr9', 'addl', can);
  const [note, setNote] = useState(G?.note ?? '');

  const rows: G1aRow[] = G1A_T4_KEYS.map((k) => ({ id: `t4.${k}`, table: G1A_T4_LABEL[k][0], label: G1A_T4_LABEL[k][1], t5: false, v: nv(G?.t4?.[k]) }));
  const heads: Array<[keyof ValTax, string]> = [['t', 'Value'], ['i', 'IGST'], ['c', 'CGST'], ['s', 'SGST'], ['x', 'Cess']];
  const lockTitle = locked ? () => (readOnly ? 'Read only' : 'Needs the duty Additional liability in GSTR-9 (Settings › User Control › Roles & Responsibilities): it changes the portal figures.') : undefined;
  const columns: GridColumn<G1aRow>[] = [
    { key: 'table', header: 'Table', type: 'display', align: 'left', width: 60, value: (r) => r.table },
    { key: 'label', header: 'Particulars', type: 'display', align: 'left', width: 300, value: (r) => r.label },
    ...heads.map(([h, hl]) =>
      moneyCol<G1aRow>(h, hl, (r) => r.v[h], (r, n) => ({ ...r, v: { ...r.v, [h]: n ?? 0 } }), {
        width: h === 'x' ? 100 : 124,
        editable: () => !locked,
        title: lockTitle,
      }),
    ),
  ];

  const save = (next: G1aRow[], nextNote: string) =>
    update('gstr9', (d) => {
      const t4: AdditionalLiability['t4'] = {};
      next.forEach((r) => { t4[r.id.split('.')[1] as G1AT4Key] = { t: r.v.t, i: r.v.i, c: r.v.c, s: r.v.s, x: r.v.x }; });
      return { ...d, addl: { t4, note: nextNote.trim() } };
    });

  // Books above GSTR-9 on a Table 4 row (4A to 4F): what the returns left out, to declare here.
  const gaps = AD_ROW_KEYS.map((k) => {
    const r = workings.outward.rows.find((x) => x.key === k);
    if (!r) return null;
    const d = { t: r.books.t - r.portal.t, i: r.books.i - r.portal.i, c: r.books.c - r.portal.c, s: r.books.s - r.portal.s, x: r.books.x - r.portal.x };
    return d.t > 0.5 || d.i + d.c + d.s + d.x > 0.5 ? { k, d } : null;
  }).filter((x): x is { k: G1AT4Key; d: ValTax } => !!x);
  const fillFromBooks = () => {
    const next = rows.map((r) => {
      const g = gaps.find((x) => `t4.${x.k}` === r.id);
      return g ? { ...r, v: { t: r.v.t + g.d.t, i: r.v.i + g.d.i, c: r.v.c + g.d.c, s: r.v.s + g.d.s, x: r.v.x + g.d.x } } : r;
    });
    save(next, note);
  };

  const g = workings.g9.addl;
  const value = G1A_T4_KEYS.reduce((a, k) => a + (k === 'cr_nt' ? -1 : 1) * n0(g.t4[k].t), 0);
  const taxTotal = n0(g.tax.i) + n0(g.tax.c) + n0(g.tax.s) + n0(g.tax.x);
  const named = !!G?.note?.trim();

  return (
    <SectionCard
      title={
        <span className="inline-flex items-center gap-1.5">
          Additional liability declared in GSTR-9 (paid by DRC-03)
          {g.inUse && (
            <Badge variant="info" className="ml-1 text-[10px] font-normal">
              in use
            </Badge>
          )}
        </span>
      }
      description="A supply of this FY that the GSTR-1 and GSTR-3B never declared may be declared in GSTR-9 Table 4 (the form's note on Part II), its tax paid through DRC-03. Type it here: it is added to Table 4 and to Table 9's tax payable, so 4N, 5N, the Outward reco comparison and the Table 17 (HSN) tie include it. Table 9 paid stays what the 3Bs paid; Payables (clause 9) asks the DRC-03 and its set-off."
      excelRef="GSTR-9 Table 4 (portal column), plus"
    >
      <Note tone="position">
        Use this only for this FY&apos;s own supplies left out of the returns. Without it a supply paid by DRC-03 stays out of GSTR-9 (§16) and its HSN row must stay out of Table 17. Pay the DRC-03 (Form GST DRC-03, cause &quot;Annual return&quot;) before filing and record its set-off on Payables. Needs the duty Additional liability in GSTR-9.
      </Note>
      {gaps.length > 0 && !locked && (
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          <span>Books above GSTR-9: {gaps.map((x) => `${G1A_T4_LABEL[x.k][0]} ${fmtMoney(x.d.t)}`).join(', ')}.</span>
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={fillFromBooks}>
            Add the books difference here
          </Button>
        </div>
      )}
      <SheetGrid<G1aRow>
        label="Additional liability added to Table 4"
        rows={rows}
        columns={columns}
        getRowId={(r) => r.id}
        readOnly={locked}
        onRowsChange={(next) => save(next, note)}
      />
      <div className="flex flex-col gap-1">
        <label htmlFor="addl-note" className="text-xs font-medium">
          What the returns left out, and the DRC-03 (ARN, date) that pays it
        </label>
        <Input
          id="addl-note"
          value={note}
          disabled={locked}
          placeholder="e.g. B2C sales of Aug 2025 not in GSTR-1 / 3B; tax paid by DRC-03 ARN AD240..., 15 Jan 2027"
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => { if (note.trim() !== (G?.note ?? '')) save(rows, note); }}
          className="h-8 text-xs"
        />
      </div>
      {g.inUse && (
        <p className="text-[11px] text-muted-foreground">
          Added: Table 4 value {fmtMoney(value)}, tax {fmtMoney(taxTotal)} (also in Table 9 payable, to be paid by DRC-03).
          {!named && <span className="text-destructive"> Name the supplies and the DRC-03 above: the reviewer needs it.</span>}
        </p>
      )}
    </SectionCard>
  );
};

// ---------------------------------------------------------------------------

/**
 * Step 6 — the comparison first, the ledger buckets and the rarely used
 * books-side extras one click away (?outwardtab=). No KPI strip: the
 * comparison's TOTAL row carries the same three totals.
 */
const OutwardRecoStep: React.FC = () => {
  const { docs, workings } = useWorkspace();
  const [tab, setTab] = useTabParam('outwardtab', TABS, 'compare');
  const ledgers = docs.sales.partA.length;
  const extrasInUse = EXTRA_ROWS.filter((r) => anyValTax(docs.gstr9.t4BooksExtra[r.id])).length;

  return (
    <div className="space-y-3">
      <OpenDifferences step="outward" />
      <BridgeHints tab="outward" />
      <Tabs value={tab} onValueChange={setTab} className="space-y-2">
        <StepTabsList label="Outward reco" value={tab}>
          <StepTab value="compare">
            Books vs GSTR-9 (Table 4) <OpenBadge n={workings.stepOpen.outward} />
          </StepTab>
          <StepTab value="ledgers">
            Sales ledger buckets <CountBadge n={ledgers} label={ledgers === 1 ? 'ledger' : 'ledgers'} />
          </StepTab>
          <StepTab value="extras">
            Books-side extras (4F, 4J–4L)
            {extrasInUse > 0 && (
              <Badge variant="info" className="h-4 px-1.5 text-[10px] font-normal leading-none">
                {extrasInUse} in use
              </Badge>
            )}
          </StepTab>
          <StepTab value="gstr1a">
            GSTR-1A effect
            {workings.g9.g1a.inUse && (
              <Badge variant="info" className="h-4 px-1.5 text-[10px] font-normal leading-none">
                in use
              </Badge>
            )}
          </StepTab>
          <StepTab value="prevfy">
            Previous FY supplies
            {workings.g9.prevFy.inUse && (
              <Badge variant="info" className="h-4 px-1.5 text-[10px] font-normal leading-none">
                in use
              </Badge>
            )}
          </StepTab>
          <StepTab value="addl">
            Additional liability (DRC-03)
            {workings.g9.addl.inUse && (
              <Badge variant="info" className="h-4 px-1.5 text-[10px] font-normal leading-none">
                in use
              </Badge>
            )}
          </StepTab>
        </StepTabsList>
        <TabsContent value="compare" className="mt-0">
          <ComparisonCard />
        </TabsContent>
        <TabsContent value="ledgers" className="mt-0">
          <CategoriseCard />
        </TabsContent>
        <TabsContent value="extras" className="mt-0">
          <ExtrasCard />
        </TabsContent>
        <TabsContent value="gstr1a" className="mt-0">
          <Gstr1aCard />
        </TabsContent>
        <TabsContent value="prevfy" className="mt-0">
          <PrevFyCard />
        </TabsContent>
        <TabsContent value="addl" className="mt-0">
          <AddlCard />
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default OutwardRecoStep;
