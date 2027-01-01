import React, { useState } from 'react';
import { StepNotice } from '../notices/StepNotices';
import { useSearchParams } from 'react-router-dom';
import { CalendarClock, History, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { useConfirm } from '@/components/ui/confirm-dialog';
import { table14 } from '@/lib/gstr9/table14';
import { gstr9PortalPresent, tin, totalTax } from '@/lib/gstr9/engine';
import { loadPreviousYear } from '@/lib/gstr9/store';
import { FY_MONTHS, type NoticeDoc, type Tax, type TaxIn } from '@/lib/gstr9/types';
import { useWorkspace } from '../WorkspaceContext';
import { LastYearChip, useFrozenRow } from '../lastyear/Frozen';
import { Note, OpenDifferences, SectionCard } from '../ui';
import {KpiStrip } from '@/components/page';
import { Badge } from '@/components/gstr9/badge';
import type { CellTone } from '../grid/SheetGrid';
import ExportMenu from '../ExportMenu';
import { FixedTaxGrid, type FixedTaxRow } from '../annexures/FixedTaxGrid';
import { StepLink } from '../annexures/StepLink';
import { ANNEX_TAB_PARAM, hasAmount, previousFY, rupees, type Head } from '../annexures/taxRows';
import { fmtDmy, itcCutoffDate } from '../notice/cutoff';
import { StepTab, StepTabsList, TabSub } from '../reco/StepTabs';
import { ann4Clause, g9Row, g9T14Paid, g9T15G, g9T16, g9T9, gstr9T10or11, gstr9T4N, portal3bOther } from '../figure/targetsFinish';

/** Columns are labelled by the head they hold, in the GST portal's order (IGST, CGST, SGST, Cess). */
const HEADS: Head[] = ['i', 'c', 's', 'x'];
const HEAD_LABELS: Record<Head, string> = { i: 'IGST', c: 'CGST', s: 'SGST / UTGST', x: 'Cess' };

const TABLE_HEADER = (
  <>
    Table No.
    <br />
    in GSTR-9
  </>
);

/** URL parameter that keeps the open part (outward / inward) alongside ?client= and ?step=. */
const TAB_PARAM = 'noticetab';
type NoticeTab = 'outward' | 'inward';

type OverrideKey = 'deemedSupplies' | 'unreturnedGoods' | 'pendingDemands' | 'prevYear8C' | 'ineligible4D' | 'itcUsed4A5' | 'reversed4B2';

/** Step 11 — NOTICE FORMATE: the outward / inward summary officers ask for. */
const NoticeStep: React.FC = () => {
  const { client, financialYear, docs, workings, update, readOnly, canEditSource } = useWorkspace();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [params, setParams] = useSearchParams();
  const N = docs.notice;
  const frozen = useFrozenRow();
  const o = workings.notice.outward;
  const inw = workings.notice.inward;
  const def = workings.notice.defaults;
  const tol = workings.tolerance;
  const pfy = previousFY(financialYear);
  const startYear = Number(financialYear.slice(0, 4));
  const cutoff = fmtDmy(itcCutoffDate(financialYear));
  const gstr9Fetched = gstr9PortalPresent(docs);
  const threeBFetched = FY_MONTHS.some((m) => !!docs.portal.monthMeta[m]?.source);

  const setN = <K extends keyof NoticeDoc>(k: K, v: NoticeDoc[K]) => update('notice', (d) => ({ ...d, [k]: v }));
  const positiveIsBad = (_h: Head | 'total', v: number): CellTone => (v > tol ? 'error' : undefined);

  /**
   * Overridable rows (outward 3–5, inward 2, 4, 7, 8): the doc holds a TaxIn (SGST null while it
   * mirrors CGST, "=a+b" expressions in its own `f`), or null = the engine's default for the row.
   */
  const override = (key: OverrideKey, defaultValue: Tax, chip: string, reset: string) => ({
    kind: 'override' as const,
    stored: N[key],
    defaultChip: chip,
    resetLabel: reset,
    defaultValue,
    onChange: (v: TaxIn | null) => setN(key, v),
    // Each of these is filled in from GSTR-9, the as-filed GSTR-3B or Annexure-4: typing over one needs the duty (sourceLock.ts).
    locked: !canEditSource,
  });

  const outwardRows: FixedTaxRow[] = [
    { id: 'o1', no: '1', table: '4N', kind: 'computed', value: o.r1, link: (h) => gstr9T4N(h), label: 'Tax on taxable supplies as declared in GSTR-9' },
    { id: 'o2', no: '2', table: '10 − 11', kind: 'computed', value: o.r2, link: (h) => gstr9T10or11('t10', h), label: 'Add: net increase due to amendments (increase in amendments − decrease in amendments)' },
    { id: 'o3', no: '3', table: '16B', value: o.r3, link: (h) => g9T16('16B', h), label: 'Add: tax on deemed supplies', ...override('deemedSupplies', def.deemed, 'From Table 16B', 'Use Table 16B') },
    { id: 'o4', no: '4', table: '16C', value: o.r4, link: (h) => g9T16('16C', h), label: 'Add: tax on unreturned goods', ...override('unreturnedGoods', def.unreturned, 'From Table 16C', 'Use Table 16C') },
    {
      id: 'o5', no: '5', table: '15G', value: o.r5, link: (h) => g9T15G(h), label: 'Pending demands',
      ...override('pendingDemands', def.pending, 'From Table 15G', 'Use Table 15G'),
    },
    { id: 'o6', no: '6', kind: 'computed', value: o.r6, emphasis: true, label: 'Total output tax liability as per GSTR-9 (1 + 2 + 3 + 4 + 5)' },
    { id: 'o7', no: '7', table: '9', kind: 'computed', value: o.r7, link: (h) => g9T9(h, 'cash'), label: 'Less: total tax paid in cash' },
    { id: 'o8', no: '8', table: '9', kind: 'computed', value: o.r8, link: (h) => g9T9(h), label: 'Less: tax paid by adjustment of ITC' },
    { id: 'o9', no: '9', table: '14', kind: 'computed', value: o.r9, link: (h) => g9T14Paid(h), label: 'Less: differential tax paid on amendments' },
    {
      id: 'o10', no: '10', table: `14 of FY ${pfy} GSTR-9`, kind: frozen('t14') ? 'computed' : 'typed', value: o.r10, stored: N.prevYearT14,
      label: 'Add: differential tax paid on amendments related to the previous year, paid in the current year',
      hint: <LastYearChip k="t14" />,
      onChange: (v) => { if (v) setN('prevYearT14', v); },
    },
    {
      id: 'o11', no: '11', kind: 'computed', value: o.r11, emphasis: true, tone: positiveIsBad,
      label: 'Net tax payable (6 − 7 − 8 − 9 + 10)', hint: 'Above 0: tax short paid for the year · below 0: paid in excess',
    },
  ];

  const inwardRows: FixedTaxRow[] = [
    { id: 'i1', no: '1', table: '8A', kind: 'computed', value: inw.r1, link: (h) => g9Row('8', '8A', h), label: 'ITC in the year as per Table 8A of GSTR-9' },
    {
      id: 'i2', no: '2', table: `8C of FY ${pfy}`, value: inw.r2, link: (h) => ann4Clause(pfy, 'c8', h),
      label: 'ITC brought forward from the previous FY to the current FY (Table 8C of the previous FY GSTR-9)',
      ...override('prevYear8C', def.prev8C, 'From Annexure-4', 'Use Annexure-4'),
    },
    {
      id: 'i3', no: '3', table: '8C', kind: 'computed', value: inw.r3, link: (h) => g9Row('8', '8C', h), hint: 'GSTR-9 8C: Table 13 (ITC of this year availed next year, set on the ITC reco step) less import of goods, unless typed on GSTR-9 › Table 8',
      label: 'ITC carried forward from the present FY to the subsequent FY (Table 8C of this GSTR-9)',
    },
    { id: 'i4', no: '4', table: '—', value: inw.r4, link: (h) => portal3bOther('itc4d', h), label: 'Ineligible ITC as per 4(D) of GSTR-3B', ...override('ineligible4D', def.ineligible4D, 'From as-filed 3B', 'Use as-filed 3B') },
    {
      id: 'i5', no: '5', table: '—', kind: 'typed', value: inw.r5, stored: N.ineligible164,
      label: `Ineligible ITC u/s 16(4): the supplier filed returns after the cut-off date ${cutoff} (excluding RCM & POS ITC)`,
      hint: startYear >= 2017 && startYear <= 2020
        ? `FY 2017-18 to 2020-21: 30-11-2021 under s.16(5)`
        : `30 November after the end of FY ${financialYear}`,
      onChange: (v) => { if (v) setN('ineligible164', v); },
    },
    { id: 'i6', no: '6', kind: 'computed', value: inw.r6, emphasis: true, label: 'ITC available for use in the same year (1 + 2 − 3 − 4 − 5)' },
    { id: 'i7', no: '7', table: '—', value: inw.r7, link: (h) => portal3bOther('itc4a5', h), label: 'ITC used in the same year as per 4A(5) of GSTR-3B', ...override('itcUsed4A5', def.itcUsed4A5, 'From as-filed 3B', 'Use as-filed 3B') },
    { id: 'i8', no: '8', table: '—', value: inw.r8, link: (h) => portal3bOther('itc4b2', h), label: 'Reversed in 4(B)(2) of GSTR-3B', ...override('reversed4B2', def.reversed4B2, 'From as-filed 3B', 'Use as-filed 3B') },
    {
      id: 'i9', no: '9', kind: 'computed', value: inw.r9, emphasis: true, tone: positiveIsBad,
      label: 'Net excess used (7 − 6 − 8)', hint: 'Above 0: ITC used in excess of what was available',
    },
  ];

  const fillRow10 = async () => {
    setBusy(true);
    try {
      const prev = await loadPreviousYear(client.id, financialYear);
      if (!prev) {
        toast.info(`FY ${pfy} hasn't been worked in the app — type row 10 from last year's filed GSTR-9 (Table 14, paid).`);
        return;
      }
      const g9 = prev.docs.gstr9;
      const t14 = table14(g9.t14, tin(g9.t10), tin(g9.t11)); // a minus Paid is worked out, not stored
      const next: TaxIn = { i: t14.igst.paid, c: t14.cgst.paid, s: t14.sgst.paid, x: t14.cess.paid };
      if (hasAmount(tin(N.prevYearT14))) {
        const ok = await confirm({
          title: `Replace row 10 with FY ${pfy} Table 14?`,
          description: 'The figures typed in row 10 will be overwritten with the tax paid in Table 14 of last year’s working.',
          confirmText: 'Replace',
        });
        if (!ok) return;
      }
      setN('prevYearT14', next);
      toast.success(`Row 10 filled from Table 14 (paid) of the FY ${pfy} working.`);
    } catch (e) {
      toast.error('Could not load last year’s working: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };

  const tabFromUrl = params.get(TAB_PARAM);
  const tab: NoticeTab = tabFromUrl === 'inward' ? 'inward' : 'outward';
  const setTab = (v: string) => {
    const next = new URLSearchParams(params);
    next.set(TAB_PARAM, v);
    setParams(next, { replace: true });
  };

  const netPayable = totalTax(o.r11);
  const netExcess = totalTax(inw.r9);
  const inwardFromThreeB = N.ineligible4D === null || N.itcUsed4A5 === null || N.reversed4B2 === null;

  return (
    <div className="space-y-3">
      <OpenDifferences step="notice" />
      <SectionCard
        title="Notice reply format"
        description="Outward liability against tax paid, and ITC available against ITC used — in the format officers ask for."
        excelRef="NOTICE FORMATE B5:I31"
        actions={<ExportMenu only={['noticepdf']} />}
      >
        {/* The tiles pick the part they read from: outward 6 and 11, inward 6 and 9. */}
        <KpiStrip
          activeKey={tab === 'inward' ? 'inAvail' : 'outLiab'}
          onSelect={(k) => { if (k) setTab(k.startsWith('in') ? 'inward' : 'outward'); }}
          items={[
            { key: 'outLiab', label: 'Output tax liability · outward 6', value: rupees(totalTax(o.r6)) },
            {
              key: 'outNet', label: 'Net tax payable · outward 11', value: rupees(netPayable),
              hint: netPayable > tol ? 'short paid' : netPayable < -tol ? 'paid in excess' : 'matched',
              tone: netPayable > tol ? 'error' : netPayable < -tol ? 'warn' : 'ok',
            },
            { key: 'inAvail', label: 'ITC available · inward 6', value: rupees(totalTax(inw.r6)) },
            {
              key: 'inExcess', label: 'Net excess ITC used · inward 9', value: rupees(netExcess),
              hint: netExcess > tol ? 'used in excess' : 'within availability',
              tone: netExcess > tol ? 'error' : 'ok',
            },
          ]}
        />

        {!gstr9Fetched && (
          <StepNotice id="nofetch" level="todo" short="GSTR-9 system-computed figures not fetched" lead="GSTR-9 system-computed figures not fetched:" action={<StepLink step="portal">Portal data</StepLink>}>
            outward rows 1, 7, 8 and inward row 1 read them.
          </StepNotice>
        )}
        {!threeBFetched && inwardFromThreeB && (
          <StepNotice id="no3b" level="todo" short="As-filed GSTR-3B not fetched" lead="As-filed GSTR-3B not fetched:" action={<StepLink step="portal">Portal data</StepLink>}>
            inward rows 4, 7 and 8 show 0 until it is fetched or the figures are typed.
          </StepNotice>
        )}

        <Tabs value={tab} onValueChange={setTab} className="space-y-2">
          <StepTabsList
            label="Notice format parts"
            value={tab}
            surface="card"
            actions={tab === 'outward' ? (
              readOnly ? undefined : (
                <Button size="sm" variant="outline" onClick={fillRow10} disabled={busy}>
                  {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <History className="mr-1 h-3.5 w-3.5" />}
                  Fill row 10 from FY {pfy}
                </Button>
              )
            ) : (
              <Badge variant="outline" className="gap-1 whitespace-nowrap border-warning/50 bg-warning/10 text-xs font-medium text-foreground">
                <CalendarClock className="h-3.5 w-3.5" />
                s.16(4) cut-off for FY {financialYear}: {cutoff}
              </Badge>
            )}
          >
            <StepTab value="outward">
              Outward <TabSub>tax liability against tax paid</TabSub>
            </StepTab>
            <StepTab value="inward">
              Inward <TabSub>ITC available against ITC used</TabSub>
            </StepTab>
          </StepTabsList>
          <TabsContent value="outward" className="mt-0">
            <FixedTaxGrid
              rows={outwardRows}
              label="Notice format: outward"
              readOnly={readOnly}
              heads={HEADS}
              headLabels={HEAD_LABELS}
              noHeader="S.No"
              labelHeader="Issue"
              labelWidth={320}
              showTable
              tableHeader={TABLE_HEADER}
            />
          </TabsContent>
          <TabsContent value="inward" className="mt-0 space-y-1.5">
            {workings.ctx.noItcBuilder && (
              <Note>This client is a builder on the no-ITC scheme: all ITC is reversed, so nil ITC is expected.</Note>
            )}
            <FixedTaxGrid
              rows={inwardRows}
              label="Notice format: inward"
              readOnly={readOnly}
              heads={HEADS}
              headLabels={HEAD_LABELS}
              noHeader="S.No"
              labelHeader="Description"
              labelWidth={320}
              showTable
              tableHeader={TABLE_HEADER}
            />
            <p className="text-[11px] text-muted-foreground">
              Row 2 follows clause 8 of{' '}
              <StepLink step="annexures" extra={{ [ANNEX_TAB_PARAM]: 'a4' }}>Annexure-4</StepLink>{' '}
              unless typed here. Section 16(4) cut-off for FY {financialYear}: <span className="font-medium text-foreground">{cutoff}</span>.
            </p>
          </TabsContent>
        </Tabs>

        <Note tone="position">
          Columns are labelled by the head they hold (the sheet&apos;s SGST/CGST headers were swapped and row 2 was shifted a
          column); the previous year&apos;s 8C is its own input (the sheet read this year&apos;s Table 12); and the labels match the
          formulas — available = 1 + 2 − 3 − 4 − 5, net excess used = 7 − 6 − 8 (§6 item 14).
        </Note>
      </SectionCard>
    </div>
  );
};

export default NoticeStep;
