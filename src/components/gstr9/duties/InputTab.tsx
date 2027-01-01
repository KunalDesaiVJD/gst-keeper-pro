import React, { useCallback, useMemo, useState } from 'react';
import { hasRateLines, meaningfulLines, rollUpRateLines } from '@/lib/gstr9/rateWise';
import { FY_MONTHS, type DtiMonth, type DtRateLine, type Formulas, type MonthKey, type Tax, type TaxIn } from '@/lib/gstr9/types';
import { carpetPct } from '@/lib/gstr9/builderCarpet';
import { fmtMoney } from '../grid/money';
import { LastYearChip, useFrozenRow } from '../lastyear/Frozen';
import { useWorkspace } from '../WorkspaceContext';
import { JustifyControl, lastYearItcNote, MatrixTable, Money, Note, SectionCard, useDiffLine, type MatrixHead } from '../ui';
import { GridColumn, GridFooterRow, SheetGrid } from '../grid/SheetGrid';
import { taxDisplayCols, taxFooter } from '../grid/columns';
import AdjustmentsGrid from './AdjustmentsGrid';
import PortalNote from './PortalNote';
import SixABridgeNote from './SixABridgeNote';
import CarpetSplitBox from './CarpetSplitBox';
import BuReversalCard from './BuReversalCard';
import RateWiseDialog, { rateWiseCol } from './RateWiseDialog';
import { FooterInfo, FooterLabel } from './parts';
import { FigLink } from '../figure/FigLink';
import { dutiesLyeRow, itcReco6A1, portal3b, portalG9T4, purchasesSummaryRow, rcmDiffTotal, rcmItcAt, rcmPartA } from '../figure/targetsData';
import {
  computedCols,
  diffCells,
  diffCols,
  footerStatusLabel,
  headsFor,
  linkCells,
  mirroredTaxCols,
  monthCol,
  monthRowF,
  portal3bCols,
  prefixF,
  sameF,
  unprefixF,
  useGoStep,
  withoutPrefix,
  type DutiesView,
} from './helpers';

type DtiField = 'purchase' | 'debitNote' | 'suspRev' | 'suspRev180' | 'suspReclaim' | 'suspReclaim180';

/** The typed column groups of DUTIES & TAXES-INPUT, in the sheet's order (C:T). */
const GROUPS: Array<{ field: DtiField; label: string; suspended: boolean }> = [
  { field: 'purchase', label: 'Purchase', suspended: false },
  { field: 'debitNote', label: 'Debit note', suspended: false },
  { field: 'suspRev', label: 'Suspended ITC (reversed)', suspended: true },
  { field: 'suspRev180', label: 'Suspended ITC (reversed) – 180 days', suspended: true },
  { field: 'suspReclaim', label: 'Suspended ITC (reclaim)', suspended: true },
  { field: 'suspReclaim180', label: 'Suspended ITC (reclaim) – 180 days', suspended: true },
];

/** One month of DUTIES & TAXES-INPUT: books (typed) + the as-filed 3B (portal doc). */
type DtiRow = Record<DtiField, TaxIn> & {
  id: MonthKey;
  /** The month's optional rate-wise breakup (Purchase / Debit note are then its totals, locked in the grid). */
  rateWise: DtiMonth['rateWise'];
  /** PortalDoc.months[m].itcExclRcm — 4A(1)+4A(4)+4A(5) − 4B(1) − 4B(2) of the as-filed GSTR-3B. */
  itcExclRcm: Tax;
  /** DtiMonth.f (books) plus PortalDoc.f for this month's "As per 3B" heads, under the grid's column keys. */
  f?: Formulas;
};

/**
 * Row 9 "LAST YEAR EFFECT" as a one-row grid. The stored TaxIn keeps its
 * expressions keyed by head ({ c: "=…" }); in the grid they sit under "lye.c".
 */
type LyeRow = TaxIn & { id: 'lye' };

const WHAT_3B = '4A(1) + 4A(4) + 4A(5) − 4B(1) − 4B(2)';

/** DUTIES & TAXES-INPUT (excluding RCM) — the Dr side of the ITC ledgers, month by month. */
const InputTab: React.FC<{ cess: boolean; view: DutiesView; gridMaxHeight: string }> = ({ cess, view, gridMaxHeight }) => {
  // Compact: the four suspended-ITC groups fold into their net. Books vs 3B: every typed books group is hidden.
  const compact = view === 'compact';
  const recon = view === 'recon';
  const { docs, workings, update, readOnly } = useWorkspace();
  const goStep = useGoStep();
  const frozen = useFrozenRow();
  const dti = workings.dti;
  const tol = workings.tolerance;
  const qEnds = workings.quarterly.itc;

  // ------------------------------------------------------------------ Last year effect
  const lyeRows = useMemo<LyeRow[]>(() => {
    const l = docs.duties_input.lastYearEffect;
    return [{ id: 'lye', i: l.i, c: l.c, s: l.s, x: l.x, f: prefixF(l.f, 'lye') }];
  }, [docs.duties_input.lastYearEffect]);
  const onLyeChange = useCallback(
    (next: LyeRow[]) => {
      const r = next[0];
      if (!r) return;
      const stored: TaxIn = { i: r.i, c: r.c, s: r.s, x: r.x };
      const f = unprefixF(r.f, 'lye');
      if (f) stored.f = f;
      update('duties_input', (d) => ({ ...d, lastYearEffect: stored }));
    },
    [update],
  );
  const lyeColumns = useMemo<GridColumn<LyeRow>[]>(
    () => [
      { key: 'label', header: 'Row', type: 'display', value: () => 'Last year effect', sticky: true, align: 'left', width: 140 },
      ...mirroredTaxCols<LyeRow>((r) => r, (r, t) => ({ ...r, i: t.i, c: t.c, s: t.s, x: t.x }), { prefix: 'lye', cess }),
      {
        key: 'status',
        header: 'Status',
        type: 'display',
        value: () => null,
        width: 64,
        align: 'center',
        render: () => <JustifyControl lineKey="dti.lye" compact />,
      },
    ],
    [cess],
  );
  const t6A1Typed = docs.gstr9.t6A1 !== null && docs.gstr9.t6A1 !== undefined;

  // ------------------------------------------------------------------ Monthly grid
  const rows = useMemo<DtiRow[]>(
    () =>
      FY_MONTHS.map((m) => {
        const mm = docs.duties_input.months[m];
        return {
          id: m,
          purchase: mm.purchase,
          debitNote: mm.debitNote,
          suspRev: mm.suspRev,
          suspRev180: mm.suspRev180,
          suspReclaim: mm.suspReclaim,
          suspReclaim180: mm.suspReclaim180,
          rateWise: mm.rateWise,
          itcExclRcm: docs.portal.months[m].itcExclRcm,
          f: monthRowF(mm.f, docs.portal, m, 'itcExclRcm'),
        };
      }),
    [docs.duties_input.months, docs.portal],
  );

  // Books edits go to duties_input. "As per 3B" is read-only here (Portal › As-filed 3B is its one editor).
  const onRowsChange = useCallback(
    (next: DtiRow[]) => {
      const prev = new Map(rows.map((r) => [r.id, r]));
      const books: DtiRow[] = [];
      next.forEach((r) => {
        const p = prev.get(r.id);
        if (!p || r === p) return;
        if (GROUPS.some((g) => r[g.field] !== p[g.field]) || !sameF(withoutPrefix(r.f, 'itcExclRcm'), withoutPrefix(p.f, 'itcExclRcm'))) books.push(r);
      });
      if (books.length) {
        update('duties_input', (d) => {
          const months = { ...d.months };
          books.forEach((r) => {
            months[r.id] = {
              ...months[r.id],
              purchase: r.purchase,
              debitNote: r.debitNote,
              suspRev: r.suspRev,
              suspRev180: r.suspRev180,
              suspReclaim: r.suspReclaim,
              suspReclaim180: r.suspReclaim180,
              f: withoutPrefix(r.f, 'itcExclRcm'),
            };
          });
          return { ...d, months };
        });
      }
    },
    [rows, update],
  );

  const yearLine = useDiffLine('dti.year');
  const buOn = (['i', 'c', 's', 'x'] as const).some((h) => Math.abs(dti.totals.bu[h]) > 0.004);
  const grossWords = ([['i', 'IGST'], ['c', 'CGST'], ['s', 'SGST'], ['x', 'Cess']] as const)
    .filter(([h]) => Math.abs(dti.carpetGross[h]) > tol)
    .map(([h, n]) => `${n} ${fmtMoney(Math.abs(dti.carpetGross[h]))} ${dti.carpetGross[h] > 0 ? 'more' : 'less'}`)
    .join(', ');
  const lineKeys = useMemo(() => new Set(workings.diffs.map((d) => d.key)), [workings.diffs]);
  const carpetByMonth = useMemo(() => {
    const c = workings.carpet;
    if (!c) return null;
    const m = new Map<string, (typeof c.periods)[number]>();
    c.periods.forEach((p) => { const last = p.months[p.months.length - 1]; if (last) m.set(last, p); });
    return m;
  }, [workings.carpet]);
  const rcmNoItc = [...Object.values(workings.rcm.byItcTable.none), ...Object.values(workings.rcm.unpaidItc)].some((v) => Math.abs(Number(v) || 0) > 0.004);
  const rcmOnPortal = workings.rcm.itcBasis === 'portal';
  const rcmAnnual = workings.rcm.partASource === 'gstr9';

  // ------------------------------------------------------------------ Rate-wise breakup (Purchase / Debit note)
  const [rateMonth, setRateMonth] = useState<MonthKey | null>(null);
  const rateMm = rateMonth ? docs.duties_input.months[rateMonth] : null;
  const onApplyRates = useCallback(
    (lines: Record<string, DtRateLine[]>) => {
      const m = rateMonth;
      if (!m) return;
      update('duties_input', (d) => {
        const cur = d.months[m];
        let next: DtiMonth = { ...cur };
        const rw: NonNullable<DtiMonth['rateWise']> = { ...(cur.rateWise ?? {}) };
        (['purchase', 'debitNote'] as const).forEach((k) => {
          const ls = meaningfulLines(lines[k]);
          if (ls.length) {
            rw[k] = ls;
            // The group is the lines' total now; any expression typed into its cells no longer applies.
            next = { ...next, [k]: rollUpRateLines(ls), f: withoutPrefix(next.f, k) };
          } else {
            // No lines: the figure stays as it is and is typed directly again.
            delete rw[k];
          }
        });
        if (Object.keys(rw).length) next.rateWise = rw;
        else delete next.rateWise;
        return { ...d, months: { ...d.months, [m]: next } };
      });
    },
    [rateMonth, update],
  );

  const columns = useMemo<GridColumn<DtiRow>[]>(() => {
    const cols: GridColumn<DtiRow>[] = [
      monthCol<DtiRow>('dti', 168),
      rateWiseCol<DtiRow>((r) => meaningfulLines(r.rateWise?.purchase).length + meaningfulLines(r.rateWise?.debitNote).length, setRateMonth),
    ];
    GROUPS.forEach((g) => {
      if (recon || (compact && g.suspended)) return;
      const rateField = g.field === 'purchase' || g.field === 'debitNote' ? g.field : null;
      cols.push(
        ...mirroredTaxCols<DtiRow>((r) => r[g.field], (r, t) => ({ ...r, [g.field]: t }), {
          group: g.label,
          prefix: g.field,
          cess,
          editable: rateField ? (r) => !hasRateLines(r.rateWise?.[rateField]) : undefined,
        }),
      );
      // Compact view: the four suspended groups collapse into their net effect (I + L − O − R).
      if (compact && g.field === 'debitNote') {
        cols.push(...taxDisplayCols<DtiRow>((r) => dti.months[r.id].suspNet, { group: 'Suspended ITC net (I + L − O − R)', prefix: 'susp', cess }));
      }
    });
    cols.push(
      ...computedCols<DtiRow>((r) => dti.months[r.id].net, { group: 'Net purchase', prefix: 'net', cess }),
      // Builder, Partial ITC: the residential-area reversal of the books' own ITC, and what is left to compare (docs §48).
      ...(dti.carpetOn
        ? [
            ...taxDisplayCols<DtiRow>((r) => dti.months[r.id].carpet, { group: 'Less: residential-area reversal', prefix: 'resRev', cess }),
            ...taxDisplayCols<DtiRow>((r) => dti.months[r.id].after, { group: 'ITC after reversal', prefix: 'after', cess }),
          ]
        : []),
      ...portal3bCols<DtiRow>({
        field: 'itcExclRcm',
        get: (r) => r.itcExclRcm,
        portal: docs.portal,
        cess,
        group: 'As per 3B',
        what: WHAT_3B,
        quarterEnds: qEnds,
      }),
      // The reversal at a BU put back, so that the month is compared with its own ITC (docs §69).
      ...(buOn ? taxDisplayCols<DtiRow>((r) => dti.months[r.id].bu, { group: 'Add: reversed on BU', prefix: 'bu', cess }) : []),
      ...diffCols<DtiRow>((r) => dti.months[r.id].diff, { cess, tolerance: tol, group: buOn ? 'Diff (after reversal − 3B − BU)' : dti.carpetOn ? 'Diff (after reversal − 3B)' : 'Diff (Books − 3B)', hasLine: (m) => lineKeys.has(`dti.${m}`) }),
    );
    // Builder, Partial ITC: the carpet-area Rule 42/43 reversal of the 3B period, shown on its last month (read-only).
    if (carpetByMonth) {
      const Z = { i: 0, c: 0, s: 0, x: 0 };
      const sum = (a: { i: number; c: number; s: number; x: number }, b: { i: number; c: number; s: number; x: number }) => ({ i: a.i + b.i, c: a.c + b.c, s: a.s + b.s, x: a.x + b.x });
      cols.push(
        ...taxDisplayCols<DtiRow>((r) => { const p = carpetByMonth.get(r.id); return p ? sum(p.due42, p.due43) : Z; }, {
          group: dti.carpetOn ? 'On the 3B as filed: reversal due' : 'Carpet area: due (Rule 42 + 43)', prefix: 'carpetDue', cess,
          title: (r, h) => {
            const p = carpetByMonth.get(r.id);
            if (!p || !(p.due42[h] || p.due43[h])) return undefined;
            // 4A(2) + 4A(3) of the period: in the common credit, though this grid's books columns leave RCM out.
            const rcm = p.months.reduce((a, m) => {
              const pm = docs.portal.months[m];
              return a + pm.itc4aTotal[h] - pm.itc4b1[h] - pm.itc4b2[h] - pm.itcExclRcm[h];
            }, 0);
            return [
              `Common credit ${fmtMoney(p.c2[h])}${rcm > 0.004 ? ` (4A includes RCM ITC ${fmtMoney(rcm)})` : ''} × ${carpetPct(p.ratio)}`,
              p.t2[h] ? ` + residential only ${fmtMoney(p.t2[h])}` : '',
              p.due43[h] ? ` + Rule 43 ${fmtMoney(p.due43[h])}` : '',
              ` = ${fmtMoney(p.due42[h] + p.due43[h])}`,
            ].join('');
          },
        }),
        ...taxDisplayCols<DtiRow>((r) => { const p = carpetByMonth.get(r.id); return p ? sum(p.reversed42, p.reversed43) : Z; }, { group: dti.carpetOn ? 'On the 3B as filed: reversed in 4(B)(1)' : 'Carpet area: reversed in 3B 4(B)(1)', prefix: 'carpetRev', cess }),
        ...taxDisplayCols<DtiRow>((r) => { const p = carpetByMonth.get(r.id); return p ? sum(p.payable42, p.payable43) : Z; }, { group: dti.carpetOn ? 'On the 3B as filed: short → Payables' : 'Carpet area: short → Payables', prefix: 'carpetShort', cess }),
      );
    }
    return cols;
  }, [compact, recon, cess, dti, buOn, docs.portal, tol, lineKeys, qEnds, carpetByMonth]);

  const footer = useMemo<GridFooterRow[]>(() => {
    const t = dti.totals;
    const onTotal = !!yearLine && dti.yearOnTotal;
    const note = yearLine ? lastYearItcNote(dti) : null;
    const yearNote = note && <FooterInfo label="Last year's ITC in this row">{note}</FooterInfo>;
    const carpetY = workings.carpet;
    const minus = (a: Tax, b: Tax): Tax => ({ i: a.i - b.i, c: a.c - b.c, s: a.s - b.s, x: a.x - b.x });
    const plus = (a: Tax, b: Tax): Tax => ({ i: a.i + b.i, c: a.c + b.c, s: a.s + b.s, x: a.x + b.x });
    const afterCells = (rev: Tax, after: Tax) => (dti.carpetOn ? { ...taxFooter('resRev', rev, cess), ...taxFooter('after', after, cess) } : {});
    const buCells = (t3: Tax) => (buOn ? taxFooter('bu', t3, cess) : {});
    const booksCells = compact
      ? { ...taxFooter('purchase', t.purchase, cess), ...taxFooter('debitNote', t.dn, cess), ...taxFooter('susp', t.suspNet, cess) }
      : {
          ...taxFooter('purchase', t.purchase, cess),
          ...taxFooter('debitNote', t.dn, cess),
          ...taxFooter('suspRev', t.sr, cess),
          ...taxFooter('suspRev180', t.sr180, cess),
          ...taxFooter('suspReclaim', t.rc, cess),
          ...taxFooter('suspReclaim180', t.rc180, cess),
        };
    return [
      {
        key: 'total',
        label: onTotal
          ? footerStatusLabel(<><FooterLabel title="Months and last year effect against the as-filed GSTR-3Bs. Last year's ITC is on both sides, so the difference is this year's own. This total needs the reason; a month's own reason is optional.">Total (incl. LYE)</FooterLabel>{yearNote}</>, 'dti.year')
          : <FooterLabel title="Months + last year effect (the sheet's U22 = SUM(U9:U21)). The last year effect has no 3B month, so it also shows in the difference (AA22).">Total (incl. LYE)</FooterLabel>,
        tone: 'total',
        pinned: true,
        cells: {
          ...booksCells,
          ...taxFooter('net', t.net, cess),
          ...afterCells(t.carpet, t.after),
          ...linkCells(taxFooter('itcExclRcm', minus(t.asPer3B, t.bu), cess), (h) => portal3b('itcExclRcm', 'total', h)),
          ...buCells(t.bu),
          ...diffCells('diff', t.diff, cess, tol),
          ...(carpetY
            ? {
                ...taxFooter('carpetDue', { i: carpetY.due42.i + carpetY.due43.i, c: carpetY.due42.c + carpetY.due43.c, s: carpetY.due42.s + carpetY.due43.s, x: carpetY.due42.x + carpetY.due43.x }, cess),
                ...taxFooter('carpetRev', { i: carpetY.reversed42.i + carpetY.reversed43.i, c: carpetY.reversed42.c + carpetY.reversed43.c, s: carpetY.reversed42.s + carpetY.reversed43.s, x: carpetY.reversed42.x + carpetY.reversed43.x }, cess),
                ...taxFooter('carpetShort', { i: carpetY.payable42.i + carpetY.payable43.i, c: carpetY.payable42.c + carpetY.payable43.c, s: carpetY.payable42.s + carpetY.payable43.s, x: carpetY.payable42.x + carpetY.payable43.x }, cess),
              }
            : {}),
        },
      },
      // Only where the total above is not this year's own difference (docs §47): last year's ITC is in the months' books too.
      ...(yearLine && !onTotal
        ? [{
            key: 'year',
            label: footerStatusLabel(<><FooterLabel title="The months' books against the as-filed GSTR-3Bs, this year's ITC on both sides. This row needs the reason; a month's own reason is optional.">Current year: books vs 3B</FooterLabel>{yearNote}</>, 'dti.year'),
            tone: 'total' as const,
            pinned: true,
            cells: {
              ...taxFooter(dti.carpetOn ? 'after' : 'net', yearLine.a, cess),
              ...taxFooter('itcExclRcm', minus(yearLine.b, t.bu), cess),
              ...buCells(t.bu),
              ...diffCells('diff', yearLine.diff, cess, tol),
            },
          }]
        : []),
      {
        // Read-only: the RCM figures this year's total needs (the sheet's row 23). Books vs portal for RCM is
        // compared, and its difference justified, on RCM › Books vs portal only.
        key: 'rcm',
        label: (
          <span title={rcmOnPortal
            ? "RCM ITC only: the RCM paid in 3.1(d) of the year's GSTR-3Bs (RCM Part A) on both sides, less RCM with no ITC. Books against portal is compared on RCM › Books vs portal, as tax payable, not as ITC."
            : "RCM tax only: RCM Part B (books) and 3.1(d) of the as-filed 3B (RCM Part A) — the sheet's row 23. Compared and justified on RCM › Books vs portal."}>
            <FigLink to={rcmDiffTotal} className="text-left font-normal">
              {rcmOnPortal ? 'RCM paid in GSTR-3B (as per portal) → RCM' : 'RCM tax figures only → RCM › Books vs portal'}
            </FigLink>
          </span>
        ),
        tone: 'total',
        cells: {
          // Part A on both sides (Part B against Part A in a working still on the books); both leave out the expenses with no ITC (taken in neither 4A nor the books' ITC).
          ...linkCells(taxFooter('net', dti.rcmBooks, cess), (h) => rcmItcAt(workings.rcm, h), true),
          ...afterCells(dti.carpetRcm, minus(dti.rcmBooks, dti.carpetRcm)),
          ...linkCells(
            taxFooter('itcExclRcm', dti.rcmPortal, cess),
            (h) => (rcmAnnual ? portalG9T4('rchrg', h) : rcmPartA('total', h, rcmNoItc)),
            true,
          ),
          ...linkCells(taxFooter('diff', dti.rcmDiff, cess), () => rcmDiffTotal, true),
        },
      },
      {
        key: 'itc',
        label: <FooterLabel title="To be matched with the annual GSTR-3B (the sheet's row 24 = Total + RCM)">Total ITC for the year</FooterLabel>,
        tone: 'total',
        cells: {
          ...taxFooter('net', dti.totalItcBooks, cess),
          ...afterCells(plus(t.carpet, dti.carpetRcm), minus(dti.totalItcBooks, plus(t.carpet, dti.carpetRcm))),
          ...taxFooter('itcExclRcm', minus(dti.totalItcPortal, t.bu), cess),
          ...buCells(t.bu),
          ...diffCells('diff', dti.totalItcDiff, cess, tol),
        },
      },
      {
        key: 'lye',
        label: (
          <FooterLabel soft title="Row 25 = row 9 — ITC of the previous year booked this year">
            Less: last year effect
          </FooterLabel>
        ),
        tone: 'total',
        cells: linkCells(taxFooter('net', dti.lye, cess), (h) => dutiesLyeRow(h), true),
      },
      {
        key: 'netItc',
        label: <FooterLabel title="Row 26 = row 24 − row 25 → PL-INPUT row 80 and GSTR 9-INPUT 'as per book'">Net ITC (books){dti.carpetOn ? ', before reversal' : ''}</FooterLabel>,
        tone: 'total',
        cells: taxFooter('net', dti.net, cess),
      },
      {
        key: 'pl',
        label: (
          <FooterLabel soft title="Net ITC of PL-INPUT row 79 (Purchases step) — the sheet's row 28">
            As per P&amp;L
          </FooterLabel>
        ),
        tone: 'total',
        cells: linkCells(taxFooter('net', dti.asPerPl, cess), (h) => purchasesSummaryRow('79', h), true),
      },
      {
        // P&L vs Duties & Taxes net is compared, and its difference justified, on Purchases › PL-INPUT row 81 only.
        key: 'plDiff',
        label: (
          <span title="As per P&L − Net ITC (the sheet's row 29) — compared, and justified, on Purchases › PL-INPUT row 81 (Difference P&L − D&T)">
            <FigLink to={purchasesSummaryRow('81')} className="text-left font-normal">
              P&amp;L − D&amp;T → Purchases › row 81
            </FigLink>
          </span>
        ),
        tone: 'total',
        cells: {},
      },
    ];
  }, [dti, compact, cess, tol, rcmNoItc, rcmAnnual, rcmOnPortal, workings.rcm, workings.carpet, yearLine, buOn]);

  // ------------------------------------------------------------------ Suspended ITC strip
  const heads: MatrixHead[] = headsFor(cess).map(([h]) => h);

  const lyeCard = (
    <SectionCard
      title="Last year effect"
      description="ITC of the previous financial year booked or claimed in this year (net)."
      excelRef="DUTIES & TAXES-INPUT row 9 · U25"
    >
      <div className="max-w-2xl">
        <SheetGrid<LyeRow>
          label="Last year effect"
          rows={lyeRows}
          columns={lyeColumns}
          getRowId={(r) => r.id}
          onRowsChange={onLyeChange}
          readOnly={readOnly || !!frozen('lye')}
        />
      </div>
      <LastYearChip k="lye" words />
      <ul className="space-y-1 text-xs text-muted-foreground">
        <li>
          Counted in the year’s total above (it has no 3B month), then deducted to reach <span className="text-foreground">Net ITC (books)</span> —
          PL-INPUT row 80, Annexure-2 H, GSTR-9C 12B.
        </li>
        <li>
          GSTR-9 6A1:{' '}
          {t6A1Typed ? (
            <>
              typed on the ITC reco step (IGST <FigLink to={itcReco6A1('i')}><Money value={workings.g9.t6A1Own.i} /></FigLink>, CGST{' '}
              <FigLink to={itcReco6A1('c')}><Money value={workings.g9.t6A1Own.c} /></FigLink>), so it does not
              follow this figure.{' '}
            </>
          ) : (
            <>follows this figure unless typed on the ITC reco step. </>
          )}
          <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => goStep('itc', { itctab: 'working' })}>
            Open ITC reco
          </button>
        </li>
      </ul>
      <Note tone="position">
        The book ITC for the year is the Duties &amp; Taxes net <em>after</em> Last Year Effect (row 26, not row 24), and GSTR-9 6A1 defaults to
        it. The workbook compares 7J with row 24, which still holds prior-year ITC — the two agree only while this is 0.
      </Note>
    </SectionCard>
  );

  const rows77 = workings.itc.rows;
  const suspendedCard = (
    <SectionCard
      title="Suspended ITC — where it goes"
      description="Year totals of the suspended-ITC columns, as the other sheets read them."
      excelRef="PL-INPUT row 73 · GSTR 9-INPUT rows 14, 20"
    >
      <MatrixTable
        label="Suspended ITC totals"
        heads={heads}
        rows={[
          { key: 'net', code: 'I+L−O−R', label: 'Suspended ITC net (reversed − reclaimed)', note: <span className="text-[11px] text-muted-foreground">→ PL-INPUT row 73 · Annexure-2 B · 9C A1</span>, value: dti.suspendedNet, total: true },
          ...(rows77.on
            ? [
              { key: 'rev', code: 'I', label: 'Reversed (other than 180 days)', note: <span className="text-[11px] text-muted-foreground">→ GSTR-9 7H1</span>, value: dti.totals.sr, indent: true },
              { key: 'rev180', code: 'L', label: 'Reversed, supplier unpaid for 180 days (Rule 37)', note: <span className="text-[11px] text-muted-foreground">→ GSTR-9 7A</span>, value: dti.totals.sr180, indent: true },
            ]
            : [{ key: 'rev', code: 'I+L', label: 'Reversed (incl. 180 days)', note: <span className="text-[11px] text-muted-foreground">→ GSTR-9 7H1, as reviewed</span>, value: dti.reversals, indent: true }]),
          { key: 'rec', code: 'O+R', label: 'Reclaimed (incl. 180 days)', note: <span className="text-[11px] text-muted-foreground">→ GSTR-9 6H</span>, value: dti.reclaims, indent: true },
        ]}
      />
      <Note tone="position">
        {rows77.on
          ? <>180-day reversals (Rule 37) go to GSTR-9 7A and the other reversals to 7H1 (GSTN FAQ 7).</>
          : <>Locked before 31 Dec 2026: every reversal, 180 days included, stays in 7H1 as reviewed.</>} Reclaims go to 6H. A reclaim of an earlier
        FY&apos;s reversal for a reason other than Rule 37 / 37A belongs in 6A1: put it in Last Year Effect, not here (GSTN FAQs 8 and 9).
      </Note>
    </SectionCard>
  );

  return (
    <>
      <SectionCard
        title="Input tax credit by month (excluding RCM)"
        description="Purchases, debit notes and suspended ITC from the ITC ledgers, against the as-filed GSTR-3B."
        excelRef="DUTIES & TAXES-INPUT B7:AC29"
      >
        <PortalNote what={WHAT_3B} missingKey="dti.no3b" quarterEnds={workings.quarterly.itc} />
        <SixABridgeNote />
        {workings.carpet && (
          <p className="text-xs text-muted-foreground">
            {dti.carpetOn
              ? <>
                  Builder, Partial ITC: enter only purchases, debit notes and suspended ITC. The residential-area reversal is worked on them
                  (and on the RCM ITC taken in the 3B) and taken off, and only the ITC left is compared with the GSTR-3B, so the reversal
                  itself never needs a reason.{grossWords ? ` Before the reversal, the GSTR-3Bs took ${grossWords} than the books in Table 4A; it shows in GSTR-9 Table 6 and 8.` : ''} The &quot;On the 3B as filed&quot;
                  columns check the reversal on the credit each GSTR-3B took: they feed GSTR-9 7C / 7D and Payables, so their total can differ a
                  little from the books&rsquo; reversal.
                </>
              : <>Builder, Partial ITC: the carpet-area reversal columns come from ITC reco › Rule 42/43. This working was locked before 30 Dec 2026, so books are compared before the reversal, as reviewed.</>}
          </p>
        )}
        <CarpetSplitBox />
        <BuReversalCard cess={cess} />
        <SheetGrid<DtiRow>
          label="Input tax credit by month"
          rows={rows}
          columns={columns}
          getRowId={(r) => r.id}
          onRowsChange={onRowsChange}
          readOnly={readOnly}
          footer={footer}
          maxHeight={gridMaxHeight}
        />
        <RateWiseDialog
          month={rateMonth}
          ledger="Input tax"
          sides={[
            { key: 'purchase', label: 'Purchase', lines: rateMm?.rateWise?.purchase, current: rateMm?.purchase ?? { i: 0, c: 0, s: null, x: 0 } },
            { key: 'debitNote', label: 'Debit note', lines: rateMm?.rateWise?.debitNote, current: rateMm?.debitNote ?? { i: 0, c: 0, s: null, x: 0 } },
          ]}
          cess={cess}
          readOnly={readOnly}
          onClose={() => setRateMonth(null)}
          onApply={onApplyRates}
        />
        {!readOnly && (compact || recon || cess) && (
          <p className="text-[11px] text-muted-foreground">
            {recon
              ? 'Books vs 3B view: the purchase, debit note and suspended-ITC columns are hidden — switch to All columns to enter them or to paste whole sheet rows (C:Z).'
              : compact
                ? 'Compact view: the suspended-ITC groups are hidden — switch to All columns to enter them or to paste whole sheet rows (C:Z).'
                : 'Cess columns are shown — the firm’s sheet has none, so hide cess before pasting whole sheet rows (C:Z).'}
          </p>
        )}
        <Note tone="position">
          A month’s books figures can be typed directly, or entered rate by rate with its Rate-wise button: Purchase and Debit note are then the
          totals of its rate lines and are changed there.
          Difference = {dti.carpetOn ? 'ITC after the residential-area reversal' : 'Books'} − 3B, per head. {yearLine
            ? <>The year’s total ({dti.yearOnTotal ? 'Total, incl. LYE' : 'Current year: books vs 3B'}) needs a reason when any head is off by more than ₹{tol}; heads never net against each other. A month’s reason is optional, and takes that month off what the total asks.</>
            : <>A month needs a reason when any head is off by more than ₹{tol}.</>} The RCM and P&amp;L lines are for information: RCM books vs portal is compared on RCM › Books vs portal, and P&amp;L vs
          Duties &amp; Taxes on Purchases › PL-INPUT row 81.
        </Note>
      </SectionCard>

      <div className="grid items-start gap-3 lg:grid-cols-2">
        {lyeCard}
        {suspendedCard}
      </div>

      <SectionCard
        title="Other adjustments in Dr side"
        description="Debits to the ITC ledgers that are not a month's purchase or debit note."
        excelRef="DUTIES & TAXES-INPUT B26:F36"
      >
        <AdjustmentsGrid
          docKey="duties_input"
          label="Other adjustments in Dr side"
          cess={cess}
          emptyText="No other Dr-side adjustments."
          totals={[
            { key: 'total', label: 'Total', value: dti.adjustments },
            {
              key: 'dr',
              label: <FooterLabel title="Purchase total + other adjustments (the sheet's C36 = C22 + C34)">Total Dr</FooterLabel>,
              value: dti.totalDr,
              note: 'Purchase total + adjustments',
            },
          ]}
        />
      </SectionCard>
    </>
  );
};

export default InputTab;
