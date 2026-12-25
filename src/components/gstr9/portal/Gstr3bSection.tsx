import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveChanges } from '@/lib/live/useLive';
import { useSearchParams } from 'react-router-dom';
import { ChevronDown, ClipboardCheck, CloudDownload, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/gstr9/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { addT, addV } from '@/lib/gstr9/engine';
import { applyPortalImport, diffPortalImport, parseGstr3bSummary, periodsForFY } from '@/lib/gstr9/portalParser';
import type { ImportChange } from '@/lib/gstr9/portalParser';
import {
  clearFormulas,
  describePath,
  fmtDate,
  fmtWhen,
  gstr3bIncoming,
  Gstr3bImport,
  has3bSummary,
  HEAD_NAME,
  isNotFiled,
  isPullFailed,
  MONTH_FIELDS,
  monthTitle,
  newerThanApplied,
  typedCount,
} from '@/lib/gstr9/portalImport';
import { AsFiledReturn, loadAsFiledGstr3b } from '@/lib/gstr9/store';
import { coveredByQuarter } from '@/lib/gstr9/qrmpQuarters';
import { FY_MONTHS } from '@/lib/gstr9/types';
import type { MonthKey, PortalDoc, PortalMeta, PortalMonth } from '@/lib/gstr9/types';
import type { GridFooterRow } from '../grid/SheetGrid';
import { Note, SectionCard, SourceChip } from '../ui';
import { InfoBanner } from '@/components/page';
import { StepTab, StepTabsList, TabSub } from '../reco/StepTabs';
import { useWorkspace } from '../WorkspaceContext';
import type { PullBridge } from './Gstr9Section';
import { ImportPreviewDialog } from './ImportPreviewDialog';
import { PortalFieldCol, PortalFieldGrid, PortalFieldRow } from './PortalFieldGrid';
import { noPortalLinkToast } from '@/lib/portalLinkToast';

const POLL_MS = 10_000;
const POLL_MAX = 36;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Field = Exclude<keyof PortalMonth, 'turnover'>;
const RECO_FIELDS: Field[] = ['outTax', 'itcExclRcm', 'rcm'];
const OTHER_FIELDS: Field[] = ['itc4aTotal', 'itc4a5', 'itc4b1', 'itc4b2', 'itc4d'];
const fieldInfo = (k: Field) => MONTH_FIELDS.find((f) => f.key === k)!;

/** Portal-side state of one month, as the extension left it in gst_filed_returns. */
const PortalStatus: React.FC<{ row: AsFiledReturn | undefined }> = ({ row }) => {
  if (!row) return <Badge variant="outline" className="text-[10px] font-normal text-muted-foreground">Not pulled</Badge>;
  const s = row.status ?? '';
  if (isPullFailed(s)) return <Badge variant="destructive" className="text-[10px] font-medium" title={s}>Pull failed</Badge>;
  if (isNotFiled(s)) return <Badge variant="warning" className="text-[10px] font-medium" title={s}>Not filed</Badge>;
  if (/^filed$/i.test(s)) return <Badge variant="success" className="text-[10px] font-medium">Filed</Badge>;
  return <Badge variant="info" className="text-[10px] font-medium">{s || 'Pulled'}</Badge>;
};

interface MonthRow {
  m: MonthKey;
  row: AsFiledReturn | undefined;
  meta: PortalMeta | undefined;
  usable: boolean;
  applied: boolean;
  typed: number;
  /** After the client's active period (part-year working). */
  notActive?: boolean;
}

/** Working-side state of one month: applied, waiting to be applied, or its own source (typed …). */
const InWorking: React.FC<{ r: MonthRow }> = ({ r }) => (
  <span className="inline-flex flex-wrap items-center gap-0.5">
    {r.usable && r.applied && <Badge variant="success" className="text-[10px] font-medium">Applied</Badge>}
    {r.usable && !r.applied && (
      <Badge variant="warning" className="text-[10px] font-medium">
        {r.meta?.source === 'as_filed_3b' ? 'Newer pull — not applied' : 'Not applied'}
      </Badge>
    )}
    {!(r.usable && r.applied) && <SourceChip meta={r.meta} />}
    {r.typed > 0 && <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">{r.typed} typed</Badge>}
  </span>
);

/** A month after the client's active period (part-year working). */
const NotActive: React.FC = () => (
  <Badge variant="outline" className="text-[10px] font-normal text-muted-foreground" title="After the client's active period: not pulled or asked for">Not active</Badge>
);

/**
 * What the GSTR-9 section's Pull needs from this one (19 Dec 2026, Kunal: the year's GSTR-3B are pulled with the
 * GSTR-9 system-computed summary): the months to queue behind gstr9_pull, and `watch` to start waiting for them here,
 * as this section's own Pull does, so the preview opens when they land.
 */
export interface Gstr3bPullLink {
  periods: string[];
  watch: () => void;
}

export const Gstr3bSection: React.FC<{ bridge: PullBridge; linkRef?: React.MutableRefObject<Gstr3bPullLink | null> }> = ({ bridge, linkRef }) => {
  const { client, financialYear, docs, workings, update, readOnly, canEditSource, activeSpan } = useWorkspace();
  // Typing over a portal figure needs the duty (sourceLock.ts).
  const typeIt = canEditSource ? 'type the figures below' : 'ask someone with the duty Type over source figures to type them';
  const portal = docs.portal;
  const periods = useMemo(() => periodsForFY(financialYear), [financialYear]);
  // A part-year working (client inactive or cancelled during the year) pulls only its active months; a
  // quarterly (QRMP) client also the quarter-end month of a quarter that has an active month.
  const pullMonths = useMemo(() => {
    const act = activeSpan.months;
    // QRMP quarters by the scheme in force that year (qrmpQuarters.ts), not today's registration type.
    const qrmp = workings.ctx.quarterlyEnds ?? (client.registration_type === 'IFF' ? ['jun', 'sep', 'dec', 'mar'] : []);
    const qEnd = ([['apr', 'may', 'jun'], ['jul', 'aug', 'sep'], ['oct', 'nov', 'dec'], ['jan', 'feb', 'mar']] as MonthKey[][])
      .filter((q) => qrmp.includes(q[2]) && q.some((m) => act.includes(m))).map((q) => q[2]);
    return FY_MONTHS.filter((m) => act.includes(m) || qEnd.includes(m));
  }, [activeSpan.months, client.registration_type, workings.ctx.quarterlyEnds]);
  const pullPeriods = useMemo(() => pullMonths.map((m) => periods[FY_MONTHS.indexOf(m)]), [pullMonths, periods]);
  const nPull = pullPeriods.length;
  const monthsWord = nPull === 12 ? 'all 12 months' : `the ${nPull} active month${nPull === 1 ? '' : 's'}`;

  const [rows, setRows] = useState<AsFiledReturn[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [polling, setPolling] = useState<{ tries: number; fresh: number } | null>(null);
  const [preview, setPreview] = useState<Gstr3bImport | null>(null);
  // Kept in the URL (g3btab) so a figure link on the GSTR-9 step can open the right grid.
  const [params, setParams] = useSearchParams();
  const tab = params.get('g3btab') === 'other' ? 'other' : 'reco';
  const setTab = (v: string) => {
    const next = new URLSearchParams(params);
    next.set('g3btab', v);
    setParams(next, { replace: true });
  };
  const [details, setDetails] = useState(false);
  const anyCess = FY_MONTHS.some((m) => Object.values(portal.months[m]).some((t) => Math.abs(t.x) > 0.004));
  const [showCess, setShowCess] = useState<boolean>(anyCess);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const refresh = useCallback(async (): Promise<AsFiledReturn[] | null> => {
    try {
      const r = await loadAsFiledGstr3b(client.id, financialYear);
      setRows(r);
      setLoadError(null);
      return r;
    } catch (e) {
      setLoadError(errMsg(e));
      return null;
    } finally {
      setLoaded(true);
    }
  }, [client.id, financialYear]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const onFocus = () => { if (!timer.current) void refresh(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  useLiveChanges(['gst_filed_returns'], { clientId: client.id, fy: financialYear, own: true, minGapMs: 5_000 }, async () => { if (!timer.current) await refresh(); });

  const stopPoll = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    setPolling(null);
  }, []);
  useEffect(() => () => { if (timer.current) clearInterval(timer.current); }, []);

  const byPeriod = useMemo(() => new Map(rows.map((r) => [r.period, r])), [rows]);
  const monthRows: Array<MonthRow & { period: string }> = FY_MONTHS.map((m, idx) => {
    const row = byPeriod.get(periods[idx]);
    const meta: PortalMeta | undefined = portal.monthMeta[m];
    const usable = has3bSummary(row) && !isNotFiled(row?.status);
    // Applied = stamped, not re-pulled since, and the pulled figures (read as the parser reads them now) still match.
    const applied =
      usable && meta?.source === 'as_filed_3b' && !newerThanApplied(row?.updatedAt, meta) &&
      !diffPortalImport(portal, { months: { [m]: parseGstr3bSummary(row!.summary, row!.period) } as PortalDoc['months'] }, () => '').some((c) => !c.manual);
    return { m, period: periods[idx], row, meta, usable, applied, typed: typedCount(portal, `months.${m}.`), notActive: !pullMonths.includes(m) };
  });
  const usableCount = monthRows.filter((r) => r.usable).length;
  const pendingCount = monthRows.filter((r) => r.usable && !r.applied).length;

  const openPreview = useCallback(
    (list: AsFiledReturn[]) => {
      const imp = gstr3bIncoming(list, financialYear);
      if (!imp.months.length) {
        toast.info(`No as-filed GSTR-3B has been pulled for this year yet. Pull the 12 months from the portal first — or ${typeIt}.`);
        return;
      }
      setPreview(imp);
    },
    [financialYear, typeIt],
  );

  const pull = () => {
    if (readOnly) return;
    if (!bridge.ready) {
      noPortalLinkToast('pull from the portal', `Or ${typeIt}.`);
      return;
    }
    if (!nPull) { toast.info('The client was not active in any month of this year; there is nothing to pull.'); return; }
    bridge.start({ mode: 'gstr3b_pull', period_month: pullPeriods[0], period_months: pullPeriods }, (ok, err) => {
      if (ok) toast.success(`A GST portal tab is opening — type the CAPTCHA there once; it then reads ${monthsWord} one after another.`);
      else {
        stopPoll();
        toast.error(`Could not start the pull: ${err || 'the extension did not answer'}`);
      }
    });
    watch();
  };

  /** Wait for the months to land (this section's Pull, or the GSTR-9 Pull that queues them), then open the preview. */
  const watch = () => {
    const before = new Map(rows.map((r) => [r.period, `${r.updatedAt ?? ''}|${r.status ?? ''}`]));
    if (!nPull) return;
    if (timer.current) clearInterval(timer.current);
    let tries = 0;
    setPolling({ tries: 0, fresh: 0 });
    const run = setInterval(async () => {
      tries += 1;
      let list: AsFiledReturn[] | null = null;
      try {
        list = await loadAsFiledGstr3b(client.id, financialYear);
      } catch {
        list = null;
      }
      // "Stop waiting" (or a new pull) while this read was in flight: drop it.
      if (timer.current !== run) return;
      const fresh = list ? list.filter((r) => pullPeriods.includes(r.period) && before.get(r.period) !== `${r.updatedAt ?? ''}|${r.status ?? ''}`).length : 0;
      if (list) setRows(list);
      setPolling({ tries, fresh });
      const done = fresh >= pullPeriods.length;
      if (done || tries >= POLL_MAX * 2) {
        stopPoll();
        if (fresh > 0 && list) {
          toast.success(done ? `As-filed GSTR-3B received for ${monthsWord}.` : `As-filed GSTR-3B received for ${fresh} of ${nPull} months — the rest may not be filed, or the pull stopped early.`);
          openPreview(list);
        } else {
          toast.warning(`No GSTR-3B arrived after 12 minutes. Check the portal tab; you can also ${typeIt}.`);
        }
      }
    }, POLL_MS);
    timer.current = run;
  };

  // Kept current every render: the GSTR-9 Pull reads the months and starts the wait through it.
  if (linkRef) linkRef.current = { periods: pullPeriods, watch };

  const changes = useMemo<ImportChange[]>(
    () => (preview ? diffPortalImport(portal, preview.incoming, (p) => describePath(p, financialYear).label) : []),
    [preview, portal, financialYear],
  );

  const apply = (selected: ImportChange[]) => {
    if (!preview) return;
    const touched = new Set(selected.map((c) => c.path.split('.')[1]));
    const changedMonths = new Set(changes.map((c) => c.path.split('.')[1]));
    // Record the source for each month brought in — or already identical. A month whose every change was left unticked keeps its old source.
    const stamped = preview.months.filter((m) => touched.has(m) || !changedMonths.has(m));
    update('portal', (d) => {
      const next = clearFormulas(applyPortalImport(d, selected), selected.map((c) => c.path));
      const monthMeta = { ...next.monthMeta };
      stamped.forEach((m) => { if (preview.metas[m]) monthMeta[m] = { ...preview.metas[m]! }; });
      return { ...next, monthMeta };
    }, { action: 'Imported as-filed GSTR-3B from the portal' });
    toast.success(`As-filed GSTR-3B applied for ${stamped.length} month${stamped.length === 1 ? '' : 's'}${selected.length ? ` (${selected.length} figure${selected.length === 1 ? '' : 's'} changed)` : ''}.`);
    setPreview(null);
  };

  // --- grids -----------------------------------------------------------------
  const heads = useMemo(() => (showCess ? ['i', 'c', 's', 'x'] : ['i', 'c', 's']), [showCess]);
  const colsFor = useCallback(
    (fields: Field[]): PortalFieldCol[] =>
      fields.flatMap((f) => {
        const info = fieldInfo(f);
        const hs = f === 'rcm' ? ['t', ...heads] : heads;
        return hs.map((h) => ({ key: `${f}.${h}`, header: HEAD_NAME[h], group: info.label, width: h === 'x' ? 96 : h === 't' ? 124 : 112 }));
      }),
    [heads],
  );
  const recoCols = useMemo(() => colsFor(RECO_FIELDS), [colsFor]);
  const otherCols = useMemo(() => colsFor(OTHER_FIELDS), [colsFor]);
  const gridRows = useCallback(
    (cols: PortalFieldCol[]): PortalFieldRow[] =>
      FY_MONTHS.map((m) => ({ id: m, label: monthTitle(m, financialYear), paths: Object.fromEntries(cols.map((c) => [c.key, `months.${m}.${c.key}`])) })),
    [financialYear],
  );
  const recoRows = useMemo(() => gridRows(recoCols), [gridRows, recoCols]);
  const otherRows = useMemo(() => gridRows(otherCols), [gridRows, otherCols]);

  const sourceExtra = {
    header: 'Source',
    width: 118,
    render: (row: PortalFieldRow) => {
      const m = row.id as MonthKey;
      const meta = portal.monthMeta[m];
      const n = typedCount(portal, `months.${m}.`);
      return (
        <span className="inline-flex items-center gap-1">
          <SourceChip meta={meta} coveredBy={coveredByQuarter(workings.quarterly.out.length ? workings.quarterly.out : workings.quarterly.itc, m)} />
          {n > 0 && meta?.source !== 'manual' && <Badge variant="secondary" className="px-1 py-0 text-[10px] font-normal">{n} typed</Badge>}
        </span>
      );
    },
  };

  const footerCells = (fields: Field[]): Record<string, number> => {
    const out: Record<string, number> = {};
    fields.forEach((f) => {
      // Engine totals where the engine keeps one; otherwise the plain Σ of the month column.
      const total =
        f === 'outTax' ? workings.dto.totals.asPer3B
          : f === 'itcExclRcm' ? workings.dti.totals.asPer3B
            : f === 'rcm' ? addV(...FY_MONTHS.map((m) => portal.months[m].rcm))
              : addT(...FY_MONTHS.map((m) => portal.months[m][f]));
      Object.entries(total).forEach(([h, v]) => { out[`${f}.${h}`] = v as number; });
    });
    return out;
  };
  const recoFooter: GridFooterRow[] = [{ key: 'total', label: 'Total', tone: 'total', cells: footerCells(RECO_FIELDS) }];
  const otherFooter: GridFooterRow[] = [{ key: 'total', label: 'Total', tone: 'total', cells: footerCells(OTHER_FIELDS) }];

  return (
    <SectionCard
      title="As-filed GSTR-3B (monthly)"
      description={<>The GSTR-3B as filed for each month of FY {financialYear}, read from the portal by the browser extension — never the app&apos;s own GSTR-3B. The Pull on the GSTR-9 system computed tab brings {monthsWord} with the GSTR-9, in one portal login.</>}
      excelRef="D&T-OUTPUT L:N · D&T-INPUT X:Z · RCM Part A D9:G20"
      actions={
        !readOnly && (
          <>
            <Button size="sm" variant="outline" onClick={pull} disabled={!!polling}
              title="The GSTR-9 system computed tab's Pull already brings these months with the GSTR-9. Use this to pull the GSTR-3B again on its own.">
              {polling ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <CloudDownload className="mr-1 h-3.5 w-3.5" />} Pull GSTR-3B only
            </Button>
            <Button size="sm" variant={pendingCount ? 'default' : 'outline'} onClick={() => openPreview(rows)} disabled={!usableCount}
              title={usableCount ? undefined : 'Nothing pulled yet'}>
              <ClipboardCheck className="mr-1 h-3.5 w-3.5" /> Apply as-filed GSTR-3B{pendingCount ? ` (${pendingCount})` : ''}
            </Button>
          </>
        )
      }
    >
      {polling && (
        <InfoBanner
          lead={<span className="inline-flex items-center gap-1.5"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />Waiting for the portal.</span>}
          action={<Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={stopPoll}>Stop waiting</Button>}
        >
          Type the CAPTCHA in the portal tab. {polling.fresh}/{nPull} months received; checking every 10 s ({polling.tries}/{POLL_MAX * 2}).
        </InfoBanner>
      )}
      {loadError && <Note tone="warn">Could not read the pulled GSTR-3B: {loadError}</Note>}
      {activeSpan.endReason && (
        <Note tone="info">
          Part-year working: {activeSpan.label}. Only the active months are pulled and asked for; the months after are marked Not active.
        </Note>
      )}
      {pendingCount > 0 && !polling && !readOnly && (
        <InfoBanner lead={`${pendingCount} month${pendingCount === 1 ? '' : 's'} not in the working yet.`}>
          As-filed GSTR-3B from the portal waits to be applied: use <span className="font-medium">Apply as-filed GSTR-3B</span> to review and bring {pendingCount === 1 ? 'it' : 'them'} in.
        </InfoBanner>
      )}

      {/* 12-month status: one compact strip; ARN and dates one click away (toggle on the row below) */}
      <div>
        {details ? (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full border-collapse text-sm" aria-label="As-filed GSTR-3B by month">
              <thead className="bg-muted">
                <tr>
                  <th className="border-b border-r px-2 py-1.5 text-left font-semibold text-muted-foreground">Month</th>
                  <th className="border-b border-r px-2 py-1.5 text-left font-semibold text-muted-foreground">On the portal</th>
                  <th className="border-b border-r px-2 py-1.5 text-left font-semibold text-muted-foreground">ARN</th>
                  <th className="border-b border-r px-2 py-1.5 text-left font-semibold text-muted-foreground whitespace-nowrap">Filed on</th>
                  <th className="border-b border-r px-2 py-1.5 text-left font-semibold text-muted-foreground whitespace-nowrap">Last pulled</th>
                  <th className="border-b px-2 py-1.5 text-left font-semibold text-muted-foreground whitespace-nowrap">In the working</th>
                </tr>
              </thead>
              <tbody>
                {monthRows.map((r) => (
                  <tr key={r.m}>
                    <td className="border-b border-r px-2 py-1 font-medium whitespace-nowrap">{monthTitle(r.m, financialYear)}</td>
                    <td className="border-b border-r px-2 py-1"><PortalStatus row={r.row} /></td>
                    <td className="border-b border-r px-2 py-1 font-mono text-[11px]">{r.row?.arn || <span className="text-muted-foreground">—</span>}</td>
                    <td className="border-b border-r px-2 py-1 tabular-nums whitespace-nowrap">{fmtDate(r.row?.filedDate) || <span className="text-muted-foreground">—</span>}</td>
                    <td className="border-b border-r px-2 py-1 tabular-nums whitespace-nowrap">{fmtWhen(r.row?.updatedAt) || <span className="text-muted-foreground">—</span>}</td>
                    <td className="border-b px-2 py-1">{r.notActive && !r.usable ? <NotActive /> : <InWorking r={r} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <ul className="grid grid-cols-3 gap-1 sm:grid-cols-4 md:grid-cols-6 xl:grid-cols-12" aria-label="As-filed GSTR-3B by month">
            {monthRows.map((r) => (
              <li
                key={r.m}
                className={cn('min-w-0 space-y-1 rounded-md border px-1.5 py-1', r.notActive && !r.usable ? 'border-dashed bg-muted/40 text-muted-foreground' : 'bg-card')}
                title={[
                  r.row?.arn && `ARN ${r.row.arn}`,
                  r.row?.filedDate && `filed ${fmtDate(r.row.filedDate)}`,
                  r.row?.updatedAt && `pulled ${fmtWhen(r.row.updatedAt)}`,
                ].filter(Boolean).join(' · ') || undefined}
              >
                <div className="truncate text-[11px] font-semibold">{monthTitle(r.m, financialYear)}</div>
                <div className="flex flex-wrap gap-0.5"><PortalStatus row={r.row} /></div>
                {r.row?.filedDate && <div className="truncate text-[10px] tabular-nums text-muted-foreground">Filed {fmtDate(r.row.filedDate)}</div>}
                {r.notActive && !r.usable ? <NotActive /> : <InWorking r={r} />}
              </li>
            ))}
          </ul>
        )}
      </div>
      {!loaded && <p className="text-[11px] text-muted-foreground">Reading what has been pulled…</p>}

      {workings.rcm.partASource === 'gstr9' && (
        <Note tone="info">No month has RCM 3.1(d) yet, so RCM Part A (and GSTR-9 4G) uses the annual 4G figure from the GSTR-9 system-computed data (the GSTR-9 tab).</Note>
      )}

      {/* Month-wise entry */}
      <Tabs value={tab} onValueChange={setTab}>
        <StepTabsList
          level="inner"
          label="As-filed GSTR-3B"
          value={tab}
          actions={
            <>
              <Button type="button" variant="ghost" size="sm" className="h-7 gap-1 px-2 text-xs font-normal text-muted-foreground" onClick={() => setDetails((o) => !o)} aria-expanded={details}>
                <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', !details && '-rotate-90')} aria-hidden="true" />
                {details ? 'Months: hide ARN & dates' : 'Months: show ARN & dates'}
              </Button>
              <div className="flex items-center gap-2">
                <Switch id="gstr3b-cess" checked={showCess} onCheckedChange={setShowCess} />
                <Label htmlFor="gstr3b-cess" className="text-xs font-normal text-muted-foreground">Show cess</Label>
              </div>
            </>
          }
        >
          <StepTab value="reco">Output, ITC &amp; RCM</StepTab>
          <StepTab value="other" title="Used by GSTR-9 Table 7E, the 6A fallback and the Notice format">Other 3B figures <TabSub>4A/4B/4D</TabSub></StepTab>
        </StepTabsList>
        <TabsContent value="reco" className="space-y-2">
          <PortalFieldGrid
            label="As-filed GSTR-3B by month: output tax, ITC excluding RCM, RCM"
            rows={recoRows}
            cols={recoCols}
            labelHeader="Month"
            labelWidth={84}
            extra={sourceExtra}
            footer={recoFooter}
            maxHeight="max(300px, calc(100vh - 470px))"
          />
          <FieldLegend fields={RECO_FIELDS} />
        </TabsContent>

        <TabsContent value="other" className="space-y-2">
          <PortalFieldGrid
            label="As-filed GSTR-3B by month: 4A total, 4A(5), 4B(1), 4B(2), 4D"
            rows={otherRows}
            cols={otherCols}
            labelHeader="Month"
            labelWidth={84}
            extra={sourceExtra}
            footer={otherFooter}
            maxHeight="max(300px, calc(100vh - 470px))"
          />
          <FieldLegend fields={OTHER_FIELDS} />
        </TabsContent>
      </Tabs>
      <p className="text-[11px] text-muted-foreground">
        These fill the &quot;AS PER 3B&quot; columns of Duties &amp; Taxes (output and input), RCM Part A, and the 4A/4B/4D figures used by GSTR-9 6A (fallback), 7E and the Notice format.
        SGST is its own figure in the filed GSTR-3B, so it does not mirror CGST here. The figures are locked: typing over one needs the duty Type over source figures. Typed figures show as &quot;typed&quot; and are
        never replaced by a later pull unless someone with that duty ticks them in the preview.
      </p>

      <ImportPreviewDialog
        open={!!preview}
        onOpenChange={(o) => { if (!o) setPreview(null); }}
        title="Review as-filed GSTR-3B"
        description={preview ? <>{preview.months.length} month{preview.months.length === 1 ? '' : 's'} pulled from the portal ({preview.months.map((m) => monthTitle(m, financialYear)).join(', ')}). Tick the figures to bring into the working.</> : undefined}
        changes={changes}
        describe={(p) => describePath(p, financialYear)}
        readOnly={readOnly}
        lockTyped={!canEditSource}
        onApply={apply}
      />
    </SectionCard>
  );
};

/** One line per column group: what it is and where it goes. */
const FieldLegend: React.FC<{ fields: Field[] }> = ({ fields }) => (
  <dl className="grid gap-x-6 gap-y-0.5 text-[11px] sm:grid-cols-2">
    {fields.map((f) => {
      const info = fieldInfo(f);
      return (
        <div key={f} className="flex gap-1.5">
          <dt className="whitespace-nowrap font-medium">{info.short}</dt>
          <dd className="text-muted-foreground">= {info.explain}</dd>
        </div>
      );
    })}
  </dl>
);

export default Gstr3bSection;
