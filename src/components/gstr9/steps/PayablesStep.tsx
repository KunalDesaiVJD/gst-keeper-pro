import { BridgeHints } from '../portal/BridgeHints';
import React, { useEffect, useMemo, useState } from 'react';
import { StepNotice } from '../notices/StepNotices';
import { useSearchParams } from 'react-router-dom';
import { ExternalLink, HandCoins, RefreshCw } from 'lucide-react';
import { Badge } from '@/components/gstr9/badge';
import { Button } from '@/components/ui/button';
import { drc03Available, drc03InterestLeft, drc03MatchesFY, PAYABLE_EPS, SIDE_LABEL, type PayableSide } from '@/lib/gstr9/payables';
import type { Tax } from '@/lib/gstr9/types';
import { fmtMoney } from '../grid/money';
import { SectionCard } from '../ui';
import { KpiStrip } from '@/components/page';
import { useWorkspace } from '../WorkspaceContext';
import { fmtWhen, rupees, sumTax, useGoToStep } from '../overview/steps';
import PayableAlert from '../payables/PayableAlert';
import PayableDisclosure from '../payables/PayableDisclosure';
import InterestWaiting from '../payables/InterestWaiting';
import { LedgerBalances } from '../payables/LedgerBalances';
import { InterestDateField } from '../reco/InterestWorking';
import SetOffDialog from '../payables/SetOffDialog';
import SetOffRegister from '../payables/SetOffRegister';
import { safeHref } from '@/lib/safeHref';

const HEADS: Array<[keyof Tax, string]> = [['i', 'IGST'], ['c', 'CGST'], ['s', 'SGST'], ['x', 'Cess']];

/** The step's sections. A link may still name one as ?payablestab= (once tabs); the page scrolls to it. */
const TAB_PARAM = 'payablestab';
type PayablesTab = 'disclosure' | 'register' | 'drc03';
const TABS: PayablesTab[] = ['disclosure', 'register', 'drc03'];

/** A section's title with its number in a small navy disc (v3 numbered sections). */
const Numbered: React.FC<{ n: number; children: React.ReactNode }> = ({ n, children }) => (
  <span className="flex items-center gap-2">
    <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-xs font-bold text-primary" aria-hidden>{n}</span>
    <span className="min-w-0">{children}</span>
  </span>
);

/**
 * Step 13 — what the annual reconciliation leaves payable, disclosed
 * output-wise and input-wise, and how each part is set off. A set-off needs
 * its evidence in the system: a DRC-03 imported (synced from the portal or
 * its copy uploaded), or a GSTR-3B effect with the filing date and the copy.
 * Recording set-offs stays open after the lock.
 */
const PayablesStep: React.FC = () => {
  const { workings: w, period, locked, isStaff, drc03s, setOffs, financialYear, refreshLive, liveReadAt } = useWorkspace();
  // The figures are the live workings: every step's edit recomputes them at once. What other users or screens
  // change outside the working's sheets (set-offs, DRC-03s synced from the portal, the capital goods register)
  // is read again on opening the step and whenever the browser tab comes back into view.
  const [refreshing, setRefreshing] = useState(false);
  const refresh = React.useCallback(async () => {
    setRefreshing(true);
    try { await refreshLive(); } finally { setRefreshing(false); }
  }, [refreshLive]);
  useEffect(() => {
    void refresh();
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh]);
  const go = useGoToStep();
  const [dialog, setDialog] = useState<{ open: boolean; side?: PayableSide }>({ open: false });
  const P = w.payables;
  const payable = sumTax(P.totals.payable);
  const balance = sumTax(P.totals.balance);
  const fyDrc03s = useMemo(() => drc03s.filter((d) => drc03MatchesFY(d.financialYear, financialYear)), [drc03s, financialYear]);
  const frozen = period?.payables_at_lock as { totals?: { payable?: Tax } } | null | undefined;
  const frozenTotal = frozen?.totals?.payable ? sumTax(frozen.totals.payable) : null;

  const [params] = useSearchParams();
  const fromUrl = params.get(TAB_PARAM) as PayablesTab | null;
  // A link to the register or the DRC-03s (once tabs, now sections on one page) scrolls there.
  useEffect(() => {
    if (!fromUrl || fromUrl === 'disclosure' || !TABS.includes(fromUrl)) return;
    document.getElementById(`payables-${fromUrl}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, [fromUrl]);
  const activeSetOffs = setOffs.filter((o) => !o.deletedAt).length;
  const count = (n: number) => <span className="ml-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-muted px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground">{n}</span>;
  const hasDrc03Lines = w.payables.drc03Lines.length > 0;
  const nRegister = hasDrc03Lines ? 4 : 3;

  return (
    <div className="space-y-3">
      {locked ? (
        <StepNotice id="final" level="note" short="Final" lead="Final.">
          As verified and locked by {period?.reviewed_by_name ?? period?.locked_by ?? '—'}
          {period?.reviewed_at || period?.locked_at ? ` on ${fmtWhen(period?.reviewed_at ?? period?.locked_at)}` : ''}. Set-offs can still be recorded: DRC-03s are usually paid after the return is filed.
        </StepNotice>
      ) : (
        <StepNotice id="final" level="note" short="Provisional" lead="Provisional.">
          These figures become final when the year is verified and locked (Review &amp; lock); a set-off paid before filing can be recorded now.
        </StepNotice>
      )}
      {locked && frozenTotal !== null && Math.abs(frozenTotal - payable) > 0.5 && (
        <StepNotice id="sincelock" level="stop" short="Payable changed since the lock" lead="Changed since the lock.">The payable at the lock was {rupees(frozenTotal)}; the working now shows {rupees(payable)}. Check with the reviewer.</StepNotice>
      )}
      <PayableAlert where="payables" />
      <BridgeHints tab="payables" />

      {/* The figures to act on and the one way to act on them stay in sight. */}
      <div className="flex flex-wrap items-center gap-3">
        <KpiStrip
          className="min-w-0 flex-1"
          items={[
            { key: 'output', label: 'Output tax payable', value: rupees(sumTax(P.output.payable)) },
            { key: 'input', label: 'Input tax credit payable', value: rupees(sumTax(P.input.payable)) },
            {
              key: 'setoff', label: 'Set off', value: rupees(sumTax(P.totals.setOff)),
              tone: payable > PAYABLE_EPS && sumTax(P.totals.setOff) > 0 ? 'ok' : 'neutral',
              hint: `${activeSetOffs} in the register`,
            },
            {
              key: 'balance', label: balance > PAYABLE_EPS ? 'Client still has to pay' : 'Balance outstanding', value: rupees(balance),
              tone: balance > w.tolerance ? 'error' : payable > PAYABLE_EPS ? 'ok' : 'neutral',
              hint: payable <= PAYABLE_EPS ? undefined
                : balance <= PAYABLE_EPS ? 'Fully set off'
                  : balance <= w.tolerance ? `Within the ${rupees(w.tolerance)} tolerance, but not paid` : 'By DRC-03 or a GSTR-3B effect',
            },
          ]}
        />
        {isStaff && balance > PAYABLE_EPS && (
          <Button onClick={() => setDialog({ open: true })}><HandCoins className="mr-1 h-4 w-4" /> Record a set-off</Button>
        )}
      </div>

      <InterestDateField className="rounded-md border border-border bg-muted/30 px-3 py-1.5" defaultNote="Not entered: Rules 42 / 43 run to the due date of the true-up return, everything else to 31 December after the year." />
      {/* 1 and 2: the disclosure, side by side on a wide screen; each table keeps its own horizontal scroll. */}
      <div id="payables-disclosure" className="grid scroll-mt-24 grid-cols-1 gap-3 2xl:grid-cols-2">
        {(['output', 'input'] as PayableSide[]).map((side, i) => (
          <SectionCard
            key={side}
            title={<Numbered n={i + 1}>{`${SIDE_LABEL[side]}, payable`}</Numbered>}
            description={side === 'output'
              ? 'Tax payable as per books not paid in the return, RCM to be paid and other output payments, from Annexure-3.'
              : 'Excess ITC claimed as per the reconciliation and other input-side payments, from Annexure-3.'}
            excelRef="ANNEXURE B39:G46"
            actions={isStaff && sumTax(P[side].balance) > PAYABLE_EPS ? (
              <Button size="sm" variant="outline" className="h-7" onClick={() => setDialog({ open: true, side })} aria-label={`Record a set-off — ${SIDE_LABEL[side]}`}>
                <HandCoins className="mr-1 h-3.5 w-3.5" /> Record a set-off
              </Button>
            ) : undefined}
          >
            <div className="space-y-2">
              <PayableDisclosure side={side} data={P[side]} tolerance={w.tolerance} />
            </div>
          </SectionCard>
        ))}
      </div>
      <InterestWaiting />
      <LedgerBalances />
      <p className="flex flex-wrap items-center gap-x-1 text-[11px] text-muted-foreground">
        <span>
          Recomputed live from the current workings: <button type="button" className="text-primary hover:underline" onClick={() => go('annexures')}>Annexure-3</button> (clause 9, RCM, excess ITC, other payments),
          ITC reco › Rule 42/43 (reversal still due and its interest u/s 50), Sales › Capital goods sold (s.18(6)), the filed GSTR-3Bs and both ledgers as pulled (interest u/s 50) and the set-off register; an “other payment” is disclosed on the side chosen for it in Annexure-3.
        </span>
        <span>
          Set-offs, DRC-03s and the capital goods register read {liveReadAt ? `at ${liveReadAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}` : 'at load'}.
        </span>
        <button type="button" className="inline-flex items-center gap-0.5 text-primary hover:underline disabled:opacity-50" onClick={() => void refresh()} disabled={refreshing}>
          <RefreshCw className={`h-3 w-3 ${refreshing ? 'animate-spin' : ''}`} aria-hidden /> Read again
        </button>
      </p>
      {hasDrc03Lines && (
        <SectionCard
          title={<Numbered n={3}>Books-vs-portal lines closed as “Paid through DRC-03”</Numbered>}
          description="Their tax is paid outside this year's GSTR-3Bs, by DRC-03 or, for RCM, in the next FY's GSTR-3B (3.1(d)): each difference once, only the tax owed, less what Table 12 shows reversed next FY. What the clause 9 difference and Annexure-3 rows 1, 3 and 4 do not already carry for it is added to the payable as its own line."
        >
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full min-w-[720px] border-collapse text-sm" aria-label="Books-vs-portal lines paid through DRC-03">
              <thead className="bg-muted text-muted-foreground">
                <tr>
                  <th className="border-b px-2 py-1.5 text-left font-semibold">Line</th>
                  {HEADS.map(([h, l]) => <th key={h} className="w-24 border-b px-2 py-1.5 text-right font-semibold">{l}</th>)}
                  <th className="w-24 border-b px-2 py-1.5 text-right font-semibold">Total</th>
                </tr>
              </thead>
              <tbody>
                {w.payables.drc03Lines.map((l) => (
                  <tr key={l.key}>
                    <td className="border-b px-2 py-1"><button type="button" className="text-left text-primary hover:underline" onClick={() => go(l.step)}>{l.label}</button></td>
                    {HEADS.map(([h]) => <td key={h} className="border-b px-2 py-1 text-right tabular-nums">{fmtMoney(l.tax[h])}</td>)}
                    <td className="border-b px-2 py-1 text-right font-medium tabular-nums">{fmtMoney(sumTax(l.tax))}</td>
                  </tr>
                ))}
              </tbody>
              {w.payables.drc03Tax && (
                <tfoot>
                  <tr className="bg-muted/50 font-semibold">
                    <td className="px-2 py-1.5">Tax to pay by DRC-03 (RCM: or next FY GSTR-3B), each difference once (a month and its year line are the same difference)</td>
                    {HEADS.map(([h]) => <td key={h} className="px-2 py-1.5 text-right tabular-nums">{fmtMoney(w.payables.drc03Tax[h])}</td>)}
                    <td className="px-2 py-1.5 text-right tabular-nums">{fmtMoney(sumTax(w.payables.drc03Tax))}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </SectionCard>
      )}
      <div id="payables-register" className="scroll-mt-24">
          <SectionCard
            title={<Numbered n={nRegister}>Set-off register {count(activeSetOffs)}</Numbered>}
            description="Every set-off with its evidence. Only a DRC-03 in the system, or a GSTR-3B effect with its filing date and copy, is accepted."
          >
            <SetOffRegister />
          </SectionCard>
      </div>
      <div id="payables-drc03" className="scroll-mt-24">
          <SectionCard
            title={<Numbered n={nRegister + 1}>{`DRC-03s for FY ${financialYear}`} {count(fyDrc03s.length)}</Numbered>}
            description="As synced from the GST portal by the browser extension (cause of payment for this financial year), and how much of each is used in the register."
          >
            {fyDrc03s.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                None in the system for this FY{drc03s.length ? ` (${drc03s.length} for other years)` : ''}. Sync them from the portal in “Record a set-off”, or import one by uploading its copy there.
              </p>
            ) : (
              <div className="overflow-x-auto rounded-md border">
                <table className="w-full min-w-[900px] border-collapse text-sm" aria-label="DRC-03s for this financial year">
                  <thead className="bg-muted text-muted-foreground">
                    <tr>
                      <th className="border-b px-2 py-1.5 text-left font-semibold">ARN · date</th>
                      <th className="border-b px-2 py-1.5 text-left font-semibold">Cause · section</th>
                      {HEADS.map(([h, l]) => <th key={h} className="w-24 border-b px-2 py-1.5 text-right font-semibold">{l}</th>)}
                        <th className="w-24 border-b px-2 py-1.5 text-right font-semibold">Total</th>
                      <th className="w-28 border-b px-2 py-1.5 text-right font-semibold">Left to use</th>
                      <th className="border-b px-2 py-1.5 text-left font-semibold">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fyDrc03s.map((d) => {
                      const left = sumTax(drc03Available(d, setOffs)) + drc03InterestLeft(d, setOffs);
                      return (
                        <tr key={d.id} className="align-top">
                          <td className="border-b px-2 py-1.5">
                            <div className="font-mono">{d.arn ?? '—'}</div>
                            <div className="text-[11px] text-muted-foreground">{d.filedDate ?? ''}</div>
                            {d.pdfUrl && <a href={safeHref(d.pdfUrl)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-[11px] text-primary hover:underline">copy <ExternalLink className="h-3 w-3" /></a>}
                          </td>
                          <td className="border-b px-2 py-1.5">{d.cause ?? '—'}<div className="text-[11px] text-muted-foreground">{d.section ?? ''}</div></td>
                          {HEADS.map(([h]) => <td key={h} className="border-b px-2 py-1.5 text-right tabular-nums">{fmtMoney(d.tax[h])}</td>)}
                          <td className="border-b px-2 py-1.5 text-right tabular-nums">{fmtMoney(sumTax(d.tax))}{d.interest > 0 && <div className="text-[11px] text-muted-foreground">+ interest {fmtMoney(d.interest)}</div>}</td>
                          <td className="border-b px-2 py-1.5 text-right font-medium tabular-nums">{fmtMoney(left)}</td>
                          <td className="border-b px-2 py-1.5">
                            {left <= PAYABLE_EPS ? <Badge variant="success" className="text-[10px] font-medium">Fully used</Badge> : <span className="text-muted-foreground">{d.status ?? '—'}</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>
      </div>

      <SetOffDialog open={dialog.open} initialSide={dialog.side} onOpenChange={(open) => setDialog((d) => ({ ...d, open }))} />
    </div>
  );
};

export default PayablesStep;
