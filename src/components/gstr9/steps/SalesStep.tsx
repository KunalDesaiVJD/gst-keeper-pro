import NatureBanner from '../sales/NatureBanner';
import React from 'react';
import { AlertTriangle, ClipboardPaste } from 'lucide-react';
import { Badge } from '@/components/gstr9/badge';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { StepTab, StepTabsList, TabSub } from '../reco/StepTabs';
import { useTabParam } from '../reco/helpers';
import { useWorkspace } from '../WorkspaceContext';
import { zeroRateRows, ZERO_RATE_WHY } from '@/lib/gstr9/zeroRate';
import { OpenDifferences, useDiffLine } from '../ui';
import { KpiStrip } from '@/components/page';
import { fmtMoney } from '../grid/money';
import PartAGrid from '../sales/PartAGrid';
import PartBGrid from '../sales/PartBGrid';
import AuditReconciliation from '../sales/AuditReconciliation';
import { CapitalGoodsSold } from '../sales/CapitalGoodsSold';
import BuilderAdvances from '../sales/BuilderAdvances';
import { FigLink } from '../figure/FigLink';
import { salesAuditLine, salesPartATotal, salesPartBTotal } from '../figure/targetsData';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** URL parameter that remembers the open part (the page keeps ?client= and ?step= alongside). */
const TAB_PARAM = 'salestab';
// No Table 5 tab here (Position C): GSTR-9 › Table 5 is the one home of books vs portal Table 5; an old ?salestab=t5 opens Part A.
const TABS = ['a', 'b', 'audit', 'cgsold', 'advances'] as const;
type TabKey = (typeof TABS)[number];
const TABS_NO_ADV = TABS.filter((t): t is Exclude<TabKey, 'advances'> => t !== 'advances');

/** Small count pill on a tab trigger. */
const Count: React.FC<{ n: number; label: string }> = ({ n, label }) => (
  <Badge variant="secondary" className="h-4 min-w-4 justify-center rounded-full px-1.5 text-[10px] font-normal leading-none" title={label}>
    <span aria-hidden="true">{n}</span>
    <span className="sr-only">{label}</span>
  </Badge>
);

const SalesKpis: React.FC = () => {
  const { docs, workings } = useWorkspace();
  const s = workings.sales;
  const line = useDiffLine('sales.audit');
  const returns = docs.sales.partA.filter((r) => s.rows[r.id]?.isReturn).length;

  let diffTone: 'ok' | 'warn' | 'error' | 'neutral' = 'neutral';
  let diffHint: string = 'Enter the audit report total';
  if (s.auditDiff !== null) {
    if (Math.abs(s.auditDiff) < 0.005) { diffTone = 'ok'; diffHint = 'Matched'; }
    else if (line?.open) { diffTone = 'error'; diffHint = line.stale ? 'Re-check the reason' : 'Reason needed'; }
    else if (line?.justification?.text?.trim() || line?.shared?.closes) diffHint = 'Justified';
    else diffHint = `Within ₹${workings.tolerance}`;
  }

  // Part A's tax is in its totals row (IGST · CGST · SGST · Cess), so it has no tile of its own.
  return (
    <KpiStrip
      items={[
        {
          key: 'a',
          label: 'Part A · taxable value',
          value: <FigLink to={salesPartATotal('taxable')}>{fmtMoney(s.partA.t)}</FigLink>,
          hint: `${plural(docs.sales.partA.length, 'ledger')}${returns ? ` · ${plural(returns, 'return')}` : ''}`,
        },
        { key: 'b', label: 'Part B · non-taxable', value: <FigLink to={salesPartBTotal}>{fmtMoney(s.partBTotal)}</FigLink>, hint: plural(docs.sales.partB.length, 'ledger') },
        { key: 'total', label: 'Books total (A + B)', value: <FigLink to={salesAuditLine('total')}>{fmtMoney(s.total)}</FigLink>, hint: 'PL-OUTPUT D52' },
        {
          key: 'report',
          label: 'As per audit report',
          value: s.auditReportTotal === null ? <span className="text-muted-foreground">Not entered</span> : <FigLink to={salesAuditLine('report')}>{fmtMoney(s.auditReportTotal)}</FigLink>,
          hint: 'PL-OUTPUT D54',
          tone: s.auditReportTotal === null ? 'warn' : 'neutral',
        },
        {
          key: 'diff',
          label: 'Difference (Report − Books)',
          value: s.auditDiff === null ? <span className="text-muted-foreground">—</span> : <FigLink to={salesAuditLine('diff')}>{fmtMoney(s.auditDiff)}</FigLink>,
          hint: diffHint,
          tone: diffTone,
        },
      ]}
    />
  );
};

const EmptyExplainer: React.FC = () => (
  <div className="flex items-start gap-3 rounded-lg border border-dashed bg-muted/30 px-4 py-2.5 text-sm">
    <ClipboardPaste className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
    <div className="space-y-1">
      <div className="font-medium">Start from the P&amp;L income ledgers, the way the PL-OUTPUT sheet does.</div>
      <ol className="list-decimal space-y-0.5 pl-4 text-xs text-muted-foreground">
        <li>
          Paste your PL-OUTPUT Part A rows (<span className="font-medium text-foreground">Particulars → Rate</span>) into the Part A
          grid. Returns stay as separate negative rows.
        </li>
        <li>Paste Part B (Particulars → Bifurcation) and check each ledger’s nature.</li>
        <li>Type the total income as per the audit report on the Audit report tab; any difference needs a reason.</li>
      </ol>
    </div>
  </div>
);

/** Step 2 — Sales (PL-OUTPUT): Part A taxable income, Part B non-taxable income, audit-report match. */
const SalesStep: React.FC = () => {
  const { docs, workings, client } = useWorkspace();
  // The advances tab drives GSTR-9C Table 5: shown for a Builder, and whenever a roll-forward is already saved, so that data is
  // never hidden; but not while GSTR-9C is not enabled (§38), which keeps the roll-forward saved for when it is.
  const showAdvances = !workings.ctx.no9c && (client.regular_sub_type === 'Builder' || !!docs.gstr9c.builderAdv);
  const [tab, setTab] = useTabParam<TabKey>(TAB_PARAM, showAdvances ? TABS : TABS_NO_ADV, 'a');

  const s = workings.sales;
  const cg = workings.cg;
  const auditLine = useDiffLine('sales.audit');
  const empty = docs.sales.partA.length === 0 && docs.sales.partB.length === 0 && docs.sales.auditReportTotal === null;
  const mismatches = docs.sales.partA.filter((r) => s.rows[r.id]?.rateMismatch).length;
  const zero = zeroRateRows(docs.sales).length;


  return (
    <div className="space-y-3">
      <OpenDifferences step="sales" />
      <NatureBanner />

      {empty ? <EmptyExplainer /> : <SalesKpis />}

      <Tabs value={tab} onValueChange={setTab}>
        <StepTabsList label="Sales" value={tab}>
            <StepTab value="a">
              Part A · Taxable
              <Count n={docs.sales.partA.length} label={plural(docs.sales.partA.length, 'ledger')} />
              {mismatches > 0 && (
                <span className="inline-flex items-center gap-0.5 text-[10px] font-normal text-foreground" title={`${plural(mismatches, 'rate check')}: tax does not match the rate`}>
                  <AlertTriangle className="h-3 w-3 text-warning" aria-hidden />
                  {plural(mismatches, 'rate check')}
                </span>
              )}
              {zero > 0 && (
                <span className="inline-flex items-center gap-0.5 text-[10px] font-normal text-foreground" title={ZERO_RATE_WHY}>
                  <AlertTriangle className="h-3 w-3 text-warning" aria-hidden />
                  {zero} at 0%
                </span>
              )}
            </StepTab>
            <StepTab value="b">
              Part B · Non-taxable
              <Count n={docs.sales.partB.length} label={plural(docs.sales.partB.length, 'ledger')} />
            </StepTab>
            <StepTab value="audit">
              Audit report
              {auditLine?.open ? (
                <Badge variant="destructive" className="h-4 rounded-full px-1.5 text-[10px] font-medium leading-none">
                  {auditLine.stale ? 'Re-check' : 'Reason needed'}
                </Badge>
              ) : s.auditReportTotal === null ? (
                <span className="text-[10px] font-normal text-muted-foreground">not entered</span>
              ) : null}
            </StepTab>
            <StepTab value="cgsold" title="Capital goods sold in the year: s.18(6), Rule 40(2), Rule 44(6)">
              Capital goods sold
              <TabSub>s.18(6)</TabSub>
              {cg.assets.length > 0 && <Count n={cg.assets.length} label={plural(cg.assets.length, 'asset')} />}
              {cg.incomplete > 0 && (
                <span className="inline-flex items-center gap-0.5 text-[10px] font-normal text-foreground" title={`${plural(cg.incomplete, 'asset')} to complete`}>
                  <AlertTriangle className="h-3 w-3 text-warning" aria-hidden />
                  {cg.incomplete} to complete
                </span>
              )}
            </StepTab>
            {showAdvances && (
              <StepTab value="advances" title="Builder advance roll-forward (fills GSTR-9C Table 5)">
                9C Table 5 · Advances
                {workings.gstr9c.builderAdv && Math.abs(workings.gstr9c.t5.R) > 1 && (
                  <span className="text-[10px] font-normal text-muted-foreground">9C 5R open</span>
                )}
              </StepTab>
            )}
        </StepTabsList>

        <TabsContent value="a">
          <PartAGrid />
        </TabsContent>
        <TabsContent value="b">
          <PartBGrid />
        </TabsContent>
        <TabsContent value="audit">
          <AuditReconciliation />
        </TabsContent>
        <TabsContent value="cgsold">
          <CapitalGoodsSold />
        </TabsContent>
        {showAdvances && (
          <TabsContent value="advances">
            <BuilderAdvances />
          </TabsContent>
        )}
      </Tabs>
    </div>
  );
};

export default SalesStep;
