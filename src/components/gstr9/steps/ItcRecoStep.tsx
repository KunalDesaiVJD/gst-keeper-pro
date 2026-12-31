import { booksReversalLabel } from '@/lib/gstr9/noItcBuilder';
import { lastYearLabel } from '@/lib/gstr9/lastYearItc';
import { rcmItcSource } from '@/lib/gstr9/rcmPaid';
import { BridgeHints } from '../portal/BridgeHints';
import React from 'react';
import { itcBuilderReversal } from '../gstr9form/sourceTargets';
import Table14Card from '../reco/Table14Card';
import { Table6Entries, Table8Entries } from '../gstr9form/ItcEntries';
import { ChevronUp, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/gstr9/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { maxAbs, subT, totalTax } from '@/lib/gstr9/engine';
import { newId, zIn } from '@/lib/gstr9/defaults';
import type { Gstr9ManualDoc, OtherReversalRow, Tax, TaxIn, ValTax } from '@/lib/gstr9/types';
import { useWorkspace } from '../WorkspaceContext';
import { HEAD_LABEL, JustifyControl, Note, OpenDifferences, SectionCard, SourceChip, type MatrixHead } from '../ui';
import { SheetGrid, type GridColumn } from '../grid/SheetGrid';
import { taxFooter, taxInCols } from '../grid/columns';
import { fmtMoney } from '../grid/money';
import { FigureTable, type FigColumn, type FigRow } from '../reco/FigureTable';
import { OpenBadge, StepTab, StepTabsList } from '../reco/StepTabs';
import Rule42Card from '../reco/Rule42Card';
import Rule43Card from '../reco/Rule43Card';
import BuilderCarpetCard from '../reco/BuilderCarpetCard';
import ReversalOverrideCard from '../reco/ReversalOverrideCard';
import WriteOffCard from '../reco/WriteOffCard';
import ItcAnswerCard from '../reco/ItcAnswerCard';
import ItcPlainCard from '../reco/ItcPlainCard';
import { useFullItcWorking } from '../reco/useFullItcWorking';
import { T13ImportNotice, T13ImportPart } from '../reco/T13ImportPart';
import { isItcStop } from '@/lib/gstr9/itcStop';
import { itcPlain } from '@/lib/gstr9/itcPlain';
import { FigLink, type FigTarget } from '../figure/FigLink';
import { ann3Top, itcNextYear } from '../figure/targetsFinish';
import {
  dutiesLye,
  dutiesNetItc,
  dutiesSuspended,
  gstr9Row,
  itc6A1,
  itcT7,
  itcTable7Tab,
  itcWorkingRow,
  portal3bTotal,
  portalItc,
  purchasesHead,
  purchasesHeadLedgers,
  purchasesHeadsTab,
  rcmEligible,
  rule42Final7C,
  rule43Year7D,
  salesCgSold,
} from '../figure/targetsReco';
import {
  anyTax,
  DESC_MAX,
  FORM_HEAD_NAME,
  FORM_ORDER,
  nz,
  orderTaxCols,
  overrideTaxCols,
  taxToIn,
  useGoToStep,
  useTabParam,
  withFormulas,
  type OverrideRow,
} from '../reco/helpers';

// Step 7 — GSTR 9-INPUT (the ITC working for GSTR-9 Tables 6 and 7), the
// Table 7 / 6A1 / 12 / 13 entries, and 8C. Every figure is engine-computed
// (workings.itc / workings.g9); this step only edits docs.gstr9.

/** Column group over the tax heads of the GSTR-9 editors (form order, so a block copied from the form pastes straight in). */
const FORM_GROUP = 'Tax — in GSTR-9 form order';

/** 7E when not typed: the as-filed 3B 4B(1), which also holds Rules 38/42/43, less 7A2, 7C and 7D as typed. */
const E4B1_TITLE = 'Sum of 4B(1) of the as-filed GSTR-3B, less what is typed in 7A2 (Rule 38), 7C (Rule 42) and 7D (Rule 43)';
const fmtHeads = (t: Tax) => `IGST ${fmtMoney(t.i)} · CGST ${fmtMoney(t.c)} · SGST ${fmtMoney(t.s)}${nz(t.x) ? ` · Cess ${fmtMoney(t.x)}` : ''}`;

/** A target without its cell: a chip opens the source row, not one head. */
const rowOnly = (t: FigTarget): FigTarget => ({ ...t, col: undefined });

const SmallBadge: React.FC<{ variant?: 'secondary' | 'info' | 'warning' | 'outline'; children: React.ReactNode; title?: string }> = ({ variant = 'secondary', children, title }) => (
  <Badge variant={variant} className="whitespace-nowrap text-[10px] font-normal" title={title}>
    {children}
  </Badge>
);

// ---------------------------------------------------------------------------
// Main working (GSTR 9-INPUT)
// ---------------------------------------------------------------------------

const WORKING_HEADS: MatrixHead[] = ['t', 'i', 'c', 's', 'x'];
const WORKING_COLUMNS: FigColumn[] = WORKING_HEADS.map((h) => ({ key: h, header: HEAD_LABEL[h], width: h === 't' ? 128 : h === 'x' ? 96 : 118 }));

/** One line of the working, in the shape MatrixTable used to take (heading / total / indent / signed / diffKey). */
interface WorkingLine {
  key: string;
  code?: React.ReactNode;
  label: React.ReactNode;
  value?: Partial<ValTax> | Tax | null;
  heading?: boolean;
  total?: boolean;
  indent?: boolean;
  note?: React.ReactNode;
  diffKey?: string;
  /** Negative figures shown red (differences). */
  signed?: boolean;
  /** Figure link per head, for a line carried from another step or tab (figure/targetsReco.ts). */
  link?: (h: MatrixHead) => FigTarget | undefined;
  /** A status in words for a line with no difference line of its own (e.g. the difference inside the balancing figure). */
  status?: React.ReactNode;
}

const toFigRow = (r: WorkingLine): FigRow => {
  if (r.heading) return { key: r.key, code: r.code, label: r.label, kind: 'heading' };
  const v = (r.value ?? {}) as Partial<Record<MatrixHead, number>>;
  const values = Object.fromEntries(WORKING_HEADS.map((h) => [h, v[h]]));
  const tones = r.signed ? Object.fromEntries(WORKING_HEADS.map((h) => [h, (v[h] ?? 0) < -0.004 ? ('error' as const) : undefined])) : undefined;
  return {
    key: r.key,
    code: r.code,
    label: r.label,
    note: r.note,
    values,
    tones,
    links: r.link ? Object.fromEntries(WORKING_HEADS.map((h) => [h, r.link!(h)])) : undefined,
    kind: r.total ? 'total' : r.indent ? 'sub' : 'row',
    status: r.diffKey ? <JustifyControl lineKey={r.diffKey} /> : r.status,
  };
};

/** The ITC working (about 25 lines) fills the screen below the tabs and scrolls inside itself, header pinned. */
const WORKING_MAX_HEIGHT = 'max(360px, calc(100vh - 300px))';

const WorkingCard: React.FC<{ onHide: () => void }> = ({ onHide }) => {
  const { docs, workings } = useWorkspace();
  const goTo = useGoToStep();
  const I = workings.itc;
  const g9 = workings.g9;
  const tol = workings.tolerance;

  const plugGap = subT(I.inputServices, I.inputServicesBooks);
  const plugFlag = maxAbs(plugGap) > tol;
  // What that difference is made of, each part ending on the line that asks for its reason.
  const pl = workings.diffs.find((d) => d.key === 'purchases.dt');
  const plDt = pl ? pl.diff : { i: 0, c: 0, s: 0, x: 0 };
  const plugRest = subT({ i: plugGap.i + plDt.i, c: plugGap.c + plDt.c, s: plugGap.s + plDt.s, x: plugGap.x + plDt.x }, I.residual, { i: -I.insideAOut.i, c: -I.insideAOut.c, s: -I.insideAOut.s, x: -I.insideAOut.x }, { i: -I.prevFyInBooks.i, c: -I.prevFyInBooks.c, s: -I.prevFyInBooks.s, x: -I.prevFyInBooks.x }, subT({ i: 0, c: 0, s: 0, x: 0 }, I.carpetInBooks, I.buInBooks, I.r42InBooks));
  const bookAdjusted = totalTax(I.cgNotInBooks) > 0.005 || totalTax(I.prevFyInBooks) > 0.005 || maxAbs(I.carpetInBooks) > 0.005 || maxAbs(I.buInBooks) > 0.005 || maxAbs(I.r42InBooks) > 0.005;
  const stops = workings.diffs.filter(isItcStop);

  // Payables carries the DRC-03 a reason names in full; row 3 alone can be less of it (Payables adds the rest).
  const plain = itcPlain(workings);
  const drc03 = plain.outcome.find((r) => r.key === 'drc03')?.value;
  const drc03Note = drc03 && maxAbs(subT(drc03, I.gapNotReversed)) > tol
    ? <SmallBadge variant="info" title="The reason also counts the books' ITC claimed next year. Payables adds the difference to this row.">DRC-03 in all: {fmtHeads(drc03)}</SmallBadge>
    : undefined;

  const src6A =
    g9.t6ASource === 'gstr9' ? (
      <span className="inline-flex items-center gap-1">
        <SourceChip meta={docs.portal.gstr9Meta} />
        <span className="text-[10px] text-muted-foreground">GSTR-9 system-computed</span>
      </span>
    ) : g9.t6ASource === 'monthly_3b' ? (
      <SmallBadge title="GSTR-9 JSON not fetched — 6A is the sum of Table 4A of the as-filed GSTR-3B">Σ 4A of as-filed GSTR-3B</SmallBadge>
    ) : (
      <button type="button" onClick={() => goTo('portal')} aria-label="6A not fetched — open the Portal data step">
        <SmallBadge variant="warning">Not fetched — Portal data</SmallBadge>
      </button>
    );

  const s175Src =
    docs.gstr9.t7.s17_5 == null ? (
      <SmallBadge title={E4B1_TITLE}>As-filed 3B 4B(1)</SmallBadge>
    ) : (
      <SmallBadge variant="outline" title={`Typed. As-filed GSTR-3B 4B(1) less 7A2, 7C, 7D: ${fmtHeads(g9.t7EPortal)}`}>
        Typed
      </SmallBadge>
    );

  // 6A: the GSTR-9 system-computed 6A, else Σ 4A of the as-filed GSTR-3B (figure/targetsReco.ts).
  const link6A = (h: MatrixHead): FigTarget | undefined =>
    g9.t6ASource === 'gstr9' ? portalItc('t6A', h) : g9.t6ASource === 'monthly_3b' && h !== 't' ? portal3bTotal('itc4aTotal', h) : undefined;

  // Only lines the engine actually pushed get a justification control.
  const hasLine = (key: string) => workings.diffs.some((d) => d.key === key);
  const optional: WorkingLine[] = [];
  if (anyTax(I.isd)) optional.push({ key: 'isd', code: '6G', label: 'ITC received from ISD', value: I.isd, link: (h) => (docs.gstr9.t6G == null ? portalItc('t6G', h) : gstr9Row('6', '6G', h)) });
  if (anyTax(I.t6N)) optional.push({ key: 't6N', code: '6N', label: 'TRAN-1 / TRAN-2 / ITC-01, 02, 02A (6K–6M)', value: I.t6N, link: (h) => gstr9Row('6', '6N', h) });

  // The head links and "9C row" marks belong to GSTR-9C Table 14; without a 9C the figure opens its ledgers (§38).
  const no9c = workings.ctx.no9c;
  const headLink = (head: 'purchases' | 'imported_goods' | 'capital_goods', h: MatrixHead) => (no9c ? purchasesHeadLedgers(head) : purchasesHead(head, h));
  const row9c = (r: string) => (no9c ? undefined : <SmallBadge variant="outline">9C row {r}</SmallBadge>);

  const rows: WorkingLine[] = [
    { key: 'h6', heading: true, code: '6', label: 'ITC claimed (GSTR-9 Table 6)' },
    { key: 'inputs', code: '6B', label: 'Inputs', value: I.inputs, link: (h) => headLink('purchases', h), note: row9c('A') },
    {
      key: 'is',
      code: '6B',
      label: 'Input services — balancing figure',
      value: I.inputServices,
      note: <SmallBadge title="6A2 less every other line, so 6(O) ties to 6A2 — as the sheet's row 10 does">Balancing figure</SmallBadge>,
    },
    { key: 'isBooks', indent: true, label: <span className="text-muted-foreground">Books ITC on these ledgers</span>, value: I.inputServicesBooks, link: () => (no9c ? purchasesHeadLedgers('other2') : purchasesHeadsTab) },
    {
      key: 'isGap',
      indent: true,
      label: 'Difference: 6B less books ITC',
      value: plugGap,
      signed: true,
      status: !plugFlag || (workings.ctx.noItcBuilder && !stops.length) ? undefined
        : stops.length ? <Badge variant="destructive" className="whitespace-nowrap text-[10px] font-medium" title="Mark prepared, Verify and Lock wait for it">Stops sign-off</Badge>
          : <SmallBadge variant="info">Explained</SmallBadge>,
    },
    ...(plugFlag ? [
      { key: 'gapBooks', indent: true, label: <span className="text-muted-foreground">of which: 7J less books (reason on that line below)</span>, value: I.residual, signed: true, link: (h: MatrixHead) => (h === 't' ? undefined : itcWorkingRow('res', h)) },
      ...(maxAbs(plDt) > 0.004 ? [{ key: 'gapPl', indent: true, label: <span className="text-muted-foreground">of which: Duties &amp; Taxes less P&amp;L (Purchases step)</span>, value: subT({ i: 0, c: 0, s: 0, x: 0 }, plDt), signed: true, diffKey: pl ? 'purchases.dt' : undefined }] : []),
      ...(maxAbs(I.insideAOut) > 0.004 ? [{ key: 'gap4A', indent: true, label: <span className="text-muted-foreground">of which: reversals the GSTR-3B left out of Table 4A</span>, value: subT({ i: 0, c: 0, s: 0, x: 0 }, I.insideAOut), signed: true }] : []),
      ...(maxAbs(I.prevFyInBooks) > 0.004 ? [{ key: 'gap6A1', indent: true, label: <span className="text-muted-foreground">of which: previous-FY ITC, left out as 6A1 and also in the books</span>, value: subT({ i: 0, c: 0, s: 0, x: 0 }, I.prevFyInBooks), signed: true }] : []),
      ...(maxAbs(I.carpetInBooks) > 0.004 ? [{ key: 'gapCarpet', indent: true, label: <span className="text-muted-foreground">of which: {booksReversalLabel(workings.ctx)}, on the books&rsquo; ITC (in Table 7)</span>, value: subT({ i: 0, c: 0, s: 0, x: 0 }, I.carpetInBooks), signed: true }] : []),
      ...(maxAbs(I.buInBooks) > 0.004 ? [{ key: 'gapBu', indent: true, label: <span className="text-muted-foreground">of which: this year&rsquo;s ITC reversed at BU</span>, value: subT({ i: 0, c: 0, s: 0, x: 0 }, I.buInBooks), signed: true }] : []),
      ...(maxAbs(I.r42InBooks) > 0.004 ? [{ key: 'gapR42', indent: true, label: <span className="text-muted-foreground">of which: Rule 42 / 43 reversal in Table 7</span>, value: subT({ i: 0, c: 0, s: 0, x: 0 }, I.r42InBooks), signed: true }] : []),
      ...(maxAbs(plugRest) > 0.004 ? [{ key: 'gapT7', indent: true, label: <span className="text-muted-foreground">of which: Table 7 reversals and 6G / 6N credit not in the P&amp;L ledgers</span>, value: plugRest, signed: true, link: () => itcTable7Tab }] : []),
    ] : []),
    { key: 'imp', code: '6E', label: 'Import of goods (incl. supplies from SEZ)', value: I.importGoods, link: (h) => headLink('imported_goods', h), note: row9c('D') },
    { key: 'cg', code: '6B', label: 'Capital goods', value: I.capitalGoods, link: (h) => headLink('capital_goods', h), note: row9c('O') },
    { key: 'rcm', code: '6C–6F', label: `RCM — ${rcmItcSource(workings.rcm)}`, value: I.rcm, link: (h) => rcmEligible(h) },
    { key: 'reclaim', code: '6H', label: 'Suspended ITC reclaimed (Duties & Taxes)', value: I.reclaim, link: (h) => (h === 't' ? undefined : dutiesSuspended('rec', h)) },
    ...optional,
    { key: 'total6O', code: '6O', label: 'Total ITC (GSTR-9 6O)', value: I.total, total: true },
    { key: 'asPer3B', code: '6A2', label: 'ITC of the year as per GSTR-3B (6A less 6A1)', value: I.asPer3B, note: src6A },
    { key: '6A', code: '6A', indent: true, label: <span className="text-muted-foreground">ITC availed through GSTR-3B</span>, value: g9.t6.A, link: link6A },
    { key: '6A1', code: '6A1', indent: true, label: <span className="text-muted-foreground">{lastYearLabel(g9.t6A1Own)}{maxAbs(subT(g9.t6A1Own, g9.t6.A1)) > 0.005 ? ', less earlier years’ ITC reversed at BU inside 4(A)(5)' : ''}</span>, value: g9.t6.A1, link: (h) => (docs.gstr9.t6A1 != null ? itc6A1(h) : dutiesLye(h)) },
    { key: '6J', code: '6J', label: 'Difference (should be nil)', value: g9.t6.J, diffKey: hasLine('itc.6J') ? 'itc.6J' : undefined, signed: true },

    { key: 'h7', heading: true, code: '7', label: 'ITC reversed (GSTR-9 Table 7)' },
    { key: 'rev', code: '7H1', label: 'Suspended ITC reversed (Duties & Taxes)', value: I.reversal7H1, link: (h) => (h === 't' ? undefined : dutiesSuspended('rev', h)) },
    ...(maxAbs(I.rows.rule37) > 0.004 ? [{ key: 'rev180', code: '7A', label: 'Reversed, supplier unpaid for 180 days (Duties & Taxes)', value: I.rows.rule37, link: (h: MatrixHead) => (h === 't' ? undefined : dutiesSuspended('rev180', h)) }] : []),
    { key: 's175', code: '7E', label: 'Blocked ITC, section 17(5)', value: I.s17_5, note: s175Src, link: (h) => itcT7('s17_5', h) },
    { key: 'otherRev', code: '7A–7H', label: 'Other reversals (Table 7 entries)', value: subT(I.otherReversals, I.rows.rule37), link: () => itcTable7Tab },
    ...(totalTax(workings.cg.reversal) > 0.005
      ? [{ key: 'cg186', code: '7H', indent: true, label: <span className="text-muted-foreground">of which: reversal u/s 18(6), capital goods sold (Annexure-5)</span>, value: workings.cg.reversal, link: () => salesCgSold }]
      : []),
    { key: 't7J', code: '7J', label: 'Net ITC of the year (GSTR-9 7J)', value: I.total7J, total: true },

    { key: 'hb', heading: true, label: 'Compared with the books' },
    ...(bookAdjusted
      ? [
        { key: 'bookLedger', label: 'ITC as per books, before the lines below', value: I.asPerBookLedger, link: (h: MatrixHead) => dutiesNetItc(h) },
        ...(totalTax(I.prevFyInBooks) > 0.005 ? [{ key: 'pyBooks', code: '6A1', indent: true, label: <span className="text-muted-foreground">Less: last year’s ITC in the books</span>, value: I.prevFyInBooks, link: (h: MatrixHead) => (docs.gstr9.t6A1 != null ? itc6A1(h) : dutiesLye(h)) }] : []),
        ...(totalTax(I.cgNotInBooks) > 0.005 ? [{ key: 'cgBooks', indent: true, label: <span className="text-muted-foreground">Less: reversal on capital goods sold, not in the books</span>, value: I.cgNotInBooks, link: () => salesCgSold }] : []),
        ...(maxAbs(I.carpetInBooks) > 0.005 ? [{ key: 'carpetBooks', indent: true, label: <span className="text-muted-foreground">Less: {booksReversalLabel(workings.ctx)}</span>, value: I.carpetInBooks, link: (h: MatrixHead) => dutiesNetItc(h) }] : []),
        ...(maxAbs(I.buInBooks) > 0.005 ? [{ key: 'buBooks', indent: true, label: <span className="text-muted-foreground">Less: this year’s ITC reversed at BU</span>, value: I.buInBooks, link: (h: MatrixHead) => dutiesNetItc(h) }] : []),
        ...(maxAbs(I.r42InBooks) > 0.005 ? [{ key: 'r42Books', indent: true, label: <span className="text-muted-foreground">Less: Rule 42 / 43 reversal in Table 7</span>, value: I.r42InBooks, link: () => itcTable7Tab }] : []),
      ]
      : []),
    { key: 'book', label: bookAdjusted ? 'ITC of this year as per books' : 'ITC as per books', value: I.asPerBook, link: bookAdjusted ? undefined : (h) => dutiesNetItc(h) },
    { key: 'res', label: 'Difference (7J less books)', value: I.residual, diffKey: hasLine('itc.books') ? 'itc.books' : undefined, signed: true },
    ...(I.t12Legacy
      ? [{ key: 't12s', code: '12', label: 'ITC to be reversed in the next year → Table 12 (old rule: this working was locked before 7 Dec 2026)', value: I.t12Suggested }]
      : [
        { key: 't12s', label: 'Claimed more than the books', value: I.t12Suggested },
        { key: 't12u', code: '12', indent: true, label: <span className="text-muted-foreground">Reversed next year</span>, value: g9.t12, link: (h: MatrixHead) => (h === 't' ? undefined : itcNextYear('t12', h)) },
        { key: 't12d', indent: true, label: <span className="text-muted-foreground">Not reversed: to pay (Annexure-3 row 3)</span>, note: drc03Note, value: I.gapNotReversed, link: (h: MatrixHead) => (h === 't' ? undefined : ann3Top('r3', h)) },
      ]),
    { key: 't13s', label: 'Claimed less than the books', value: I.t13Suggested },
    { key: 't13u', code: '13', indent: true, label: <span className="text-muted-foreground">Claimed next year</span>, value: g9.t13, link: (h: MatrixHead) => (h === 't' ? undefined : itcNextYear('t13', h)), status: hasLine('itc.t13') ? <JustifyControl lineKey="itc.t13" /> : undefined },
  ];

  return (
    <SectionCard
      title="Full working, row by row"
      description="Every row of GSTR-9 Tables 6 and 7, and the comparison with the books."
      excelRef="GSTR 9-INPUT B7:H28"
      actions={<Button type="button" size="sm" variant="outline" onClick={onHide}><ChevronUp className="mr-1 h-3.5 w-3.5" />Hide full working</Button>}
    >
      <FigureTable
        label="GSTR 9-INPUT: ITC working for GSTR-9"
        firstHeader="Particulars"
        columns={WORKING_COLUMNS}
        rows={rows.map(toFigRow)}
        maxHeight={WORKING_MAX_HEIGHT}
        labelWidth={300}
      />
      <div className="grid gap-2 lg:grid-cols-2">
        <Note tone="position">
          “As per book” is the Duties &amp; Taxes net <strong>after</strong> the last-year effect (D&amp;T-INPUT U26), not U24 as the sheet reads, and 6A1 defaults to the last-year effect. 7J is current-year ITC, so the book figure must be too; the sheet’s two agree only while the last-year effect is nil.
        </Note>
        <Note tone="position">
          The input-services taxable value includes every ledger that is not inputs, imports or capital goods (the sheet’s C10 skips 9C rows B, C and N). RCM is what the year’s GSTR-3Bs paid in 3.1(d) (Part A), less RCM with no ITC, not the books’ Part B as in the sheet: an RCM difference between books and portal, either way, is no ITC difference. It is checked as a liability on RCM › Books vs portal.
        </Note>
      </div>
    </SectionCard>
  );
};

// ---------------------------------------------------------------------------
// 6A1 — preceding-FY ITC availed this year
// ---------------------------------------------------------------------------

interface LabelledRow extends OverrideRow {
  code: string;
  label: string;
}

const codeCol = <R extends { code: string }>(): GridColumn<R> => ({
  key: 'code',
  header: 'No.',
  type: 'display',
  align: 'left',
  width: 56,
  value: (r) => r.code,
});

const T6A1Card: React.FC = () => {
  const { docs, workings, update, readOnly, canEditSource } = useWorkspace();
  const lye = workings.dti.lye;
  const typed = docs.gstr9.t6A1 != null;
  const rows: LabelledRow[] = [
    { id: 't6A1', code: '6A1', label: 'ITC of a preceding FY availed in this FY (other than reclaim)', v: docs.gstr9.t6A1, f: docs.gstr9.t6A1?.f, computed: lye },
  ];
  const columns: GridColumn<LabelledRow>[] = [
    codeCol<LabelledRow>(),
    {
      key: 'label',
      header: 'Particulars',
      type: 'display',
      align: 'left',
      width: 340,
      value: (r) => r.label,
      render: (r) => (
        <span className="inline-flex items-center gap-1.5">
          {r.label}
          {typed ? (
            <SmallBadge variant="outline">Typed</SmallBadge>
          ) : (
            <FigLink to={rowOnly(dutiesLye('c'))}>
              <SmallBadge>Last-year effect</SmallBadge>
            </FigLink>
          )}
        </span>
      ),
    },
    ...overrideTaxCols<LabelledRow>({ locked: () => !canEditSource, computedHint: 'Last-year effect (Duties & Taxes row 9) — type to override', order: FORM_ORDER, names: FORM_HEAD_NAME, group: FORM_GROUP }),
  ];

  const reset = () => {
    const prev = docs.gstr9.t6A1;
    update('gstr9', (d) => ({ ...d, t6A1: null }));
    toast('6A1 follows the last-year effect again', { action: { label: 'Undo', onClick: () => update('gstr9', (d) => ({ ...d, t6A1: prev })) } });
  };

  return (
    <SectionCard
      title="ITC of a preceding FY availed in this FY (6A1)"
      description={`Defaults to the last-year effect entered on the Duties & Taxes step.${canEditSource ? ' Type over it only if the GSTR-9 figure differs.' : ' Locked — typing over it needs the duty Type over source figures.'}`}
      excelRef="GSTR-9 6A1 · DUTIES & TAXES-INPUT row 9"
      actions={
        typed && canEditSource ? (
          <Button size="sm" variant="outline" onClick={reset}>
            <RotateCcw className="mr-1 h-3.5 w-3.5" /> Use last-year effect
          </Button>
        ) : undefined
      }
    >
      <SheetGrid<LabelledRow>
        label="GSTR-9 6A1"
        rows={rows}
        columns={columns}
        getRowId={(r) => r.id}
        readOnly={readOnly}
        onRowsChange={(next) => update('gstr9', (d) => ({ ...d, t6A1: withFormulas(next[0].v, next[0].f) }))}
      />
      {typed && (
        <p className="text-[11px] text-muted-foreground">
          Last-year effect as per books: <FigLink to={rowOnly(dutiesLye('c'))}>{fmtHeads(lye)}</FigLink>
        </p>
      )}
    </SectionCard>
  );
};

// ---------------------------------------------------------------------------
// Table 7 (7A–7H)
// ---------------------------------------------------------------------------

type T7Fixed = 'r37' | 'r37A' | 'r38' | 'r39' | 'r42' | 'r43' | 's17_5' | 'tran1' | 'tran2';

interface T7Row extends LabelledRow {
  /** 'cg186': the s.18(6) reversal from Sales › Capital goods sold, shown so the rows add up to 7I; not typed here. */
  kind: 'fixed' | 'h1' | 'cg186';
  /** The docs.gstr9.t7 field the row edits. */
  field: T7Fixed | 'otherDesc' | 'cg186';
}

const T7_ROWS: Array<{ id: T7Fixed; code: string; label: string }> = [
  { id: 'r37', code: '7A', label: 'As per Rule 37 (180 days payment)' },
  { id: 'r37A', code: '7A1', label: 'As per Rule 37A' },
  { id: 'r38', code: '7A2', label: 'As per Rule 38' },
  { id: 'r39', code: '7B', label: 'As per Rule 39' },
  { id: 'r42', code: '7C', label: 'As per Rule 42' },
  { id: 'r43', code: '7D', label: 'As per Rule 43' },
  { id: 's17_5', code: '7E', label: 'As per section 17(5)' },
  { id: 'tran1', code: '7F', label: 'Reversal of TRAN-I credit' },
  { id: 'tran2', code: '7G', label: 'Reversal of TRAN-II credit' },
];

const limitDesc = (text: string): string => {
  if (text.length <= DESC_MAX) return text;
  toast.warning(`Description shortened to ${DESC_MAX} characters — the GSTR-9 offline tool's limit.`);
  return text.slice(0, DESC_MAX);
};

const Table7Card: React.FC = () => {
  const { docs, workings, update, readOnly, canEditSource } = useWorkspace();
  const G = docs.gstr9;
  const g9 = workings.g9;
  const h1 = g9.t7H[0];
  const cg186 = g9.t7H.find((h) => h.id === 'cg186');

  // 7C / 7D of the working are read here; a final typed over them is typed on the Rule 42/43 tab only (§72).
  const r42On = workings.r42.enabled || workings.r42.typedFinal;
  const r43On = workings.r42.enabled || workings.r43.typedFinal;
  const fromRule = (id: string) => (id === 'r42' && r42On) || (id === 'r43' && r43On);
  const rows: T7Row[] = [
    ...T7_ROWS.map((r): T7Row => {
      if (r.id === 'r42' && r42On) {
        return { ...r, field: r.id, kind: 'fixed', v: null, computed: g9.t7.C };
      }
      if (r.id === 'r43' && r43On) {
        return { ...r, field: r.id, kind: 'fixed', v: null, computed: g9.t7.D };
      }
      const v = G.t7[r.id];
      return { ...r, field: r.id, kind: 'fixed', v, f: v?.f, computed: r.id === 's17_5' && v == null ? g9.t7EPortal : null };
    }),
    { id: 'h1', field: 'otherDesc', code: '7H1', label: G.t7.otherDesc, kind: 'h1', v: null, computed: h1 ? h1.tax : null },
    ...(cg186
      ? [{ id: 'cg186', field: 'cg186' as const, code: '7H', label: cg186.description, kind: 'cg186' as const, v: null, computed: cg186.tax }]
      : []),
  ];

  const columns: GridColumn<T7Row>[] = [
    codeCol<T7Row>(),
    {
      key: 'label',
      header: 'Particulars',
      type: 'text',
      align: 'left',
      width: 340,
      value: (r) => r.label,
      editable: (r) => r.kind === 'h1',
      title: (r) => (r.kind === 'h1' ? `Description as it goes into the offline tool (max ${DESC_MAX} characters). Figures come from Duties & Taxes.` : undefined),
      render: (r) => (
        <span className="inline-flex items-center gap-1.5">
          {r.label || <span className="italic text-muted-foreground">Other reversal</span>}
          {/* Source chips open the figure's source (figure/targetsReco.ts); the cells stay typeable where allowed. */}
          {r.kind === 'h1' && (
            <FigLink to={rowOnly(dutiesSuspended('rev', 'c'))}>
              <SmallBadge>From Duties &amp; Taxes</SmallBadge>
            </FigLink>
          )}
          {r.id === 'r37' && maxAbs(workings.itc.rows.rule37) > 0.004 && (
            <FigLink to={rowOnly(dutiesSuspended('rev180', 'c'))}>
              <SmallBadge title="Reversed, supplier unpaid for 180 days, from Duties & Taxes. It adds to the figure typed here.">+ Duties &amp; Taxes {fmtMoney(totalTax(workings.itc.rows.rule37))}</SmallBadge>
            </FigLink>
          )}
          {r.kind === 'cg186' && (
            <FigLink to={salesCgSold}>
              <SmallBadge title="s.18(6) shortfall on capital goods sold — change it on Sales › Capital goods sold">Capital goods sold</SmallBadge>
            </FigLink>
          )}
          {r.id === 's17_5' &&
            (r.v == null ? (
              <FigLink to={rowOnly(portal3bTotal('itc4b1', 'c'))}>
                <SmallBadge title={E4B1_TITLE}>As-filed 3B 4B(1)</SmallBadge>
              </FigLink>
            ) : (
              <SmallBadge variant="outline">Typed</SmallBadge>
            ))}
          {r.id === 'r42' && r42On &&
            (
              <FigLink to={rule42Final7C}>
                <SmallBadge title="Final for the year from ITC reco › Rule 42/43">{workings.r42.t7CSource === 'override' ? 'Rule 42, typed over' : 'Rule 42 working'}</SmallBadge>
              </FigLink>
            )}
          {(r.id === 'r42' || r.id === 'r43') && !fromRule(r.id) && totalTax(workings.builderRev[r.id]) > 0.005 && (
            <FigLink to={itcBuilderReversal}>
              <SmallBadge title="The approved Builder › ITC Reversal working posted in this FY adds to the figure typed here (position 42); see ITC reco › 7C/7D · Rule 42/43">
                + builder {fmtMoney(totalTax(workings.builderRev[r.id]))}
              </SmallBadge>
            </FigLink>
          )}
          {r.id === 'r43' && r43On &&
            (
              <FigLink to={rule43Year7D}>
                <SmallBadge title="Σ Te of the periods from ITC reco › Rule 42/43">{workings.r43.t7DSource === 'override' ? 'Rule 43, typed over' : 'Rule 43 working'}</SmallBadge>
              </FigLink>
            )}
        </span>
      ),
      onEdit: (r, e) => ({ ...r, label: limitDesc(e.text) }),
    },
    ...overrideTaxCols<T7Row>({ editable: (r) => r.kind === 'fixed' && !fromRule(r.id), locked: (r) => r.id === 's17_5' && !canEditSource, computedHint: (r) =>
        r.kind === 'h1' ? 'Suspended ITC reversed, from Duties & Taxes (I + L) — change it there'
          : r.kind === 'cg186' ? 'Reversal u/s 18(6), from Sales › Capital goods sold — change it there'
          : r.id === 'r42' ? 'Final for the year, from 7C/7D · Rule 42/43 — override it there'
            : r.id === 'r43' ? 'Final for the year, from 7C/7D · Rule 42/43 — override it there'
            : 'As-filed GSTR-3B 4B(1) less 7A2, 7C and 7D — type to override', order: FORM_ORDER, names: FORM_HEAD_NAME, group: FORM_GROUP }),
  ];

  const onRowsChange = (next: T7Row[]) =>
    update('gstr9', (d) => {
      const t7 = { ...d.t7 };
      next.forEach((r) => {
        const field = r.field;
        if (field === 'cg186') return;
        if (field === 'otherDesc') t7.otherDesc = r.label;
        else if (field === 's17_5') t7.s17_5 = withFormulas(r.v, r.f);
        else if (fromRule(field)) return;
        else t7[field] = withFormulas(r.v ?? zIn(), r.f);
      });
      return { ...d, t7 };
    });

  const reset7E = () => {
    const prev = G.t7.s17_5;
    update('gstr9', (d) => ({ ...d, t7: { ...d.t7, s17_5: null } }));
    toast('7E follows the as-filed GSTR-3B 4B(1) again', {
      action: { label: 'Undo', onClick: () => update('gstr9', (d) => ({ ...d, t7: { ...d.t7, s17_5: prev } })) },
    });
  };

  // Further 7H lines typed by hand.
  const extras = G.t7.otherExtra;
  const extraCols: GridColumn<OtherReversalRow>[] = [
    {
      key: 'code',
      header: 'No.',
      type: 'display',
      align: 'left',
      width: 56,
      value: (_r, i) => `7H${i + 2}`,
    },
    {
      key: 'desc',
      header: 'Description',
      type: 'text',
      align: 'left',
      width: 340,
      value: (r) => r.description,
      placeholder: () => 'Nature of the reversal',
      title: () => `Max ${DESC_MAX} characters (offline tool limit)`,
      onEdit: (r, e) => ({ ...r, description: limitDesc(e.text) }),
    },
    ...taxInCols<OtherReversalRow>((r) => ({ i: r.i, c: r.c, s: r.s, x: r.x }), (r, t: TaxIn) => ({ ...r, ...t }), { prefix: 'x7h', cess: true, group: FORM_GROUP }),
  ];
  const extraColsOrdered = orderTaxCols(extraCols, FORM_ORDER, FORM_HEAD_NAME);

  return (
    <SectionCard
      title="Table 7 — ITC reversed and ineligible"
      description={`Type the reversals rule by rule. 7E follows the as-filed GSTR-3B 4B(1), less what you type in 7A2, 7C and 7D (4B(1) holds those rules too),${canEditSource ? ' until you type over it' : ' (locked — typing over it needs the duty Type over source figures)'}; 7H1 comes from the suspended-ITC columns of Duties & Taxes.`}
      excelRef="GSTR-9 rows 66–78 · GSTR 9-INPUT rows 20–23"
      actions={
        G.t7.s17_5 != null && canEditSource ? (
          <Button size="sm" variant="outline" onClick={reset7E} title={`As-filed GSTR-3B 4B(1) less 7A2, 7C, 7D: ${fmtHeads(g9.t7EPortal)}`}>
            <RotateCcw className="mr-1 h-3.5 w-3.5" /> 7E: use as-filed 3B 4B(1) ({fmtMoney(totalTax(g9.t7EPortal))})
          </Button>
        ) : undefined
      }
    >
      <Note tone="position">
        {workings.itc.rows.on
          ? <>The 180-day column of Duties &amp; Taxes goes to 7A by itself, the other suspended ITC to 7H1.</>
          : <>Locked before 31 Dec 2026: the 180-day reversals stay in 7H1 as reviewed.</>} Type a reversal in 7A only if it is not already in the Duties &amp; Taxes suspended columns, or it will be counted twice.
      </Note>
      <SheetGrid<T7Row> label="GSTR-9 Table 7A to 7H1" rows={rows} columns={columns} getRowId={(r) => r.id} readOnly={readOnly} onRowsChange={onRowsChange} />
      <div className="space-y-1.5">
        <div className="text-xs font-semibold text-muted-foreground">Further 7H lines</div>
        <SheetGrid<OtherReversalRow>
          label="GSTR-9 Table 7H — further other reversals"
          rows={extras}
          columns={extraColsOrdered}
          getRowId={(r) => r.id}
          readOnly={readOnly}
          canDelete
          addLabel="Add 7H line"
          newRow={() => ({ id: newId(), description: '', i: 0, c: 0, s: null, x: 0 })}
          onRowsChange={(next) => update('gstr9', (d) => ({ ...d, t7: { ...d.t7, otherExtra: next } }))}
          emptyText="No further 7H lines — add one only for a reversal that is not in the lines above."
          footer={[
            { key: '7I', label: '7I', tone: 'total', cells: { desc: 'Total ITC reversed (7A to 7H)', ...taxFooter('x7h', g9.t7I, true) } },
            { key: '7J', label: '7J', tone: 'total', cells: { desc: 'Net ITC available for utilisation (6O − 7I)', ...taxFooter('x7h', g9.t7J, true) } },
          ]}
        />
      </div>
    </SectionCard>
  );
};

// ---------------------------------------------------------------------------
// Tables 12 and 13, and 8C
// ---------------------------------------------------------------------------

interface NextYearRow extends LabelledRow {
  kind: 't12' | 't13' | 'ref';
}

const NextYearCard: React.FC = () => {
  const { docs, workings, update, readOnly, canEditSource } = useWorkspace();
  const G = docs.gstr9;
  const I = workings.itc;
  const t12Typed = G.t12 != null;
  const sugg = I.t13Suggested;

  const legacy = I.t12Legacy;
  const rows: NextYearRow[] = [
    { id: 't12', kind: 't12', code: '12', label: 'ITC of the FY reversed in the next FY’s GSTR-3B (Table 4B)', v: G.t12, f: G.t12?.f, computed: t12Typed ? null : legacy ? I.t12Suggested : null },
    ...(legacy ? [] : [{ id: 'ref12', kind: 'ref' as const, code: '', label: 'Gap to explain — 7J − books, where positive (not a Table 12 figure by itself)', v: null, computed: I.t12Suggested }]),
    { id: 't13', kind: 't13', code: '13', label: 'ITC of the FY availed in the next FY', v: G.t13, f: G.t13?.f, computed: null },
    { id: 'ref13', kind: 'ref', code: '', label: 'ITC in the books not claimed this year (books − 7J)', v: null, computed: sugg },
  ];

  const columns: GridColumn<NextYearRow>[] = [
    codeCol<NextYearRow>(),
    {
      key: 'label',
      header: 'Particulars',
      type: 'display',
      align: 'left',
      width: 340,
      value: (r) => r.label,
      render: (r) => (
        <span className={r.kind === 'ref' ? 'inline-flex items-center gap-1.5 italic text-muted-foreground' : 'inline-flex items-center gap-1.5'}>
          {r.kind === 'ref' ? <FigLink to={itcWorkingRow(r.id === 'ref12' ? 't12s' : 't13s')} className="text-left">{r.label}</FigLink> : r.label}
          {r.kind === 't12' &&
            (t12Typed || !legacy ? (
              <SmallBadge variant="outline">Typed</SmallBadge>
            ) : (
              <FigLink to={itcWorkingRow('t12s')}>
                <SmallBadge>Computed</SmallBadge>
              </FigLink>
            ))}
          {r.kind === 't13' && <SmallBadge variant="outline">Typed</SmallBadge>}
        </span>
      ),
    },
    ...overrideTaxCols<NextYearRow>({ editable: (r) => r.kind !== 'ref', computedHint: (r) =>
        r.id === 'ref12' ? 'Gap to explain: only what the next FY’s GSTR-3B reversed goes to Table 12; the rest is paid by DRC-03 (Annexure-3 row 3) or is a books error'
          : r.kind === 'ref' ? 'ITC in the books not claimed this year. If Table 13 differs from it, answer No above and give the remark' : 'Computed MAX(7J − books, 0) (old rule, locked working) — type to override', order: FORM_ORDER, names: FORM_HEAD_NAME, group: FORM_GROUP }),
  ];

  const onRowsChange = (next: NextYearRow[]) =>
    update('gstr9', (d) => {
      const out: Gstr9ManualDoc = { ...d };
      next.forEach((r) => {
        if (r.kind === 't12') out.t12 = withFormulas(r.v, r.f);
        if (r.kind === 't13') out.t13 = withFormulas(r.v ?? zIn(), r.f);
      });
      return out;
    });

  const reset12 = () => {
    const prev = G.t12;
    update('gstr9', (d) => ({ ...d, t12: null }));
    toast(legacy ? 'Table 12 is computed again' : 'Table 12 cleared (nil)', { action: { label: 'Undo', onClick: () => update('gstr9', (d) => ({ ...d, t12: prev })) } });
  };

  return (
    <SectionCard
      title="Tables 12 & 13 — ITC of this year reversed / availed next year"
      description={legacy
        ? `Table 12 is computed from the gap between 7J and the books (old rule: this working was locked before 7 Dec 2026)${canEditSource ? ' unless you type over it' : ''}. Table 13 is typed.`
        : 'Both are typed from the next FY’s GSTR-3Bs (April to the 30 November cut-off): Table 12 what Table 4B reversed, Table 13 what Table 4A availed, for this FY’s ITC.'}
      excelRef="GSTR 9-INPUT rows 27–28 · GSTR-9 rows 110–111, 83"
      actions={
        !readOnly ? (
          <>
            {t12Typed && (legacy ? canEditSource : true) && (
              <Button size="sm" variant="outline" onClick={reset12}>
                <RotateCcw className="mr-1 h-3.5 w-3.5" /> {legacy ? 'Table 12: use computed' : 'Table 12: clear'}
              </Button>
            )}
          </>
        ) : undefined
      }
    >
      <Note tone="position">
        Table 12 is only the ITC of this FY that the next FY’s GSTR-3B actually reversed (Table 4B, by the s.16(4) cut-off), so it is typed from those returns. ITC claimed above the books (7J − books) is not a Table 12 figure by itself: what was not reversed in the next FY’s GSTR-3B is paid by DRC-03 with interest (Annexure-3 row 3, then Table 7H once paid), or is a books error to correct. Table 13 is typed too, and answered Yes (it is the ITC not claimed this year) or No, with a remark. Table 13 holds import of goods too, but 8C never does: 8C is Table 13 less the import part below, which goes to 8G and 8H1. The sheet took Table 13 − Table 12.
      </Note>
      <SheetGrid<NextYearRow>
        label="GSTR-9 Tables 12 and 13"
        rows={rows}
        columns={columns}
        getRowId={(r) => r.id}
        readOnly={readOnly}
        onRowsChange={onRowsChange}
        rowTone={(r) => (r.kind === 'ref' ? 'muted' : undefined)}
        footer={[
          {
            key: '8C',
            label: '8C',
            tone: 'total',
            // 8C typed on the GSTR-9 step opens it there; otherwise it is Table 13 just above, less import of goods (8H1).
            cells:
              docs.gstr9.t8C == null
                ? { label: 'ITC availed next year (Table 13 less import of goods)', i: workings.g9.t8.C.i, c: workings.g9.t8.C.c, s: workings.g9.t8.C.s, x: workings.g9.t8.C.x }
                : {
                    label: 'ITC availed next year (typed on GSTR-9)',
                    ...Object.fromEntries((['i', 'c', 's', 'x'] as const).map((h) => [h, <FigLink key={h} to={gstr9Row('8', '8C', h)}>{fmtMoney(workings.g9.t8.C[h])}</FigLink>])),
                  },
          },
        ]}
      />
    </SectionCard>
  );
};

// ---------------------------------------------------------------------------

const TABS = ['working', 'rule42', 'table7', 'writeoff', 'next', 'table14'] as const;
const TABS_NO_9C = TABS.filter((t) => t !== 'table14');

/**
 * Step 7 — ITC reco, in working order: the working (Tables 6 and 7 against
 * 6A2 and the books, with 6A1 under it) first; then the Rule 42/43 working that
 * gives 7C/7D; the Table 7 entries; Tables 12/13 and 8C; and GSTR-9C Table 14
 * (ITC by expense head, once its own step 8). ?itctab= keeps the tab; every
 * difference line of the step sits in the working, so its open count is there.
 */
const ItcRecoStep: React.FC = () => {
  const { workings } = useWorkspace();
  const full = useFullItcWorking();
  const [tab, setTab] = useTabParam<(typeof TABS)[number]>('itctab', workings.ctx.no9c ? TABS_NO_9C : TABS, 'working');
  return (
    <div className="space-y-3">
      <OpenDifferences step="itc" />
      <BridgeHints tab="itc" />
      <T13ImportNotice />
      <Tabs value={tab} onValueChange={setTab} className="space-y-2">
        <StepTabsList label="ITC reco" value={tab}>
          <StepTab value="working" title="Tables 6 and 7 tied to 6A2 and the books; 6A1 and the typed Table 6 rows (6G, 6K, 6L, 6M)">
            ITC working — Tables 6 &amp; 7 <OpenBadge n={workings.stepOpen.itc} />
          </StepTab>
          <StepTab value="rule42" title="7C and 7D: common credit used for exempt supplies (Rule 42) and capital goods in common use (Rule 43)">
            7C/7D · Rule 42/43
          </StepTab>
          <StepTab value="table7" title="7A to 7H, rule by rule">
            Table 7 entries
          </StepTab>
          <StepTab value="writeoff" title="ITC on kasar / vatav, discounts received and creditors or other balances written off: what is reversed, where in GSTR-9, and what goes to Payables with interest">
            Write-offs &amp; discounts <OpenBadge n={workings.writeOff.legacy || workings.ctx.noItcBuilder ? 0 : workings.writeOff.open} />
          </StepTab>
          <StepTab value="next" title="Tables 12 and 13, and the typed Table 8 rows (8C, 8E, 8F, 8G, 8H1)">
            Tables 8, 12 &amp; 13
          </StepTab>
          {!workings.ctx.no9c && (
            <StepTab value="table14" title="GSTR-9C Table 14: ITC by expense head, against 7J">
              9C Table 14 · expense heads
            </StepTab>
          )}
        </StepTabsList>
        <TabsContent value="working" className="mt-0 space-y-3">
          <ItcPlainCard fullOpen={full.open} onToggleFull={full.toggle} full={<WorkingCard onHide={full.toggle} />} />
          <ItcAnswerCard />
          <T6A1Card />
          <Table6Entries />
        </TabsContent>
        <TabsContent value="rule42" className="mt-0">
          <div className="space-y-4">
            <ReversalOverrideCard />
            {workings.ctx.partialItcBuilder && <BuilderCarpetCard />}
            {!workings.carpet && <Rule42Card />}
            <Rule43Card />
          </div>
        </TabsContent>
        <TabsContent value="table7" className="mt-0">
          <Table7Card />
        </TabsContent>
        <TabsContent value="writeoff" className="mt-0">
          <WriteOffCard />
        </TabsContent>
        <TabsContent value="next" className="mt-0 space-y-3">
          <ItcAnswerCard />
          <NextYearCard />
          <T13ImportPart />
          <Table8Entries />
        </TabsContent>
        {!workings.ctx.no9c && (
          <TabsContent value="table14" className="mt-0">
            <Table14Card />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
};

export default ItcRecoStep;
