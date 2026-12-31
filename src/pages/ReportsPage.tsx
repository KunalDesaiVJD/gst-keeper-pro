import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileSpreadsheet, X } from 'lucide-react';
import { InfoBanner } from '@/components/page';
import { PageHeader } from '@/components/layout/PageHeader';
import { WS_PAGE } from '@/components/workspace/theme';
import { useAuth } from '@/contexts/AuthContext';
import { useMonth } from '@/contexts/MonthContext';
import { useClient } from '@/contexts/ClientContext';
import { supabase } from '@/integrations/supabase/client';
import { toast } from 'sonner';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useDevice } from '@/lib/device';
import ReportsPhone from '@/pages/phone/admin/ReportsPhone';
import { renderReportToExcel } from '@/utils/allClientsReports';
import { renderReportToPdf } from '@/utils/closingBalanceReportsPdf';
import type { PullJob, PullPlan, PullRun, ReportDefinition, ReportUpload } from '@/lib/reportRegistry';
import { PullConfirmDialog, type PullConfirmState } from '@/components/reports/PullConfirmDialog';
import { requirePortalDevice } from '@/lib/phone/deskOnly';
import { coverageStamps, loadPullCoverage, modeWords, monthsRange, runsQueue } from '@/lib/pullCoverage';
import { REPORTS_CATALOG } from '@/lib/reportsCatalog';
import { ReportsBrowser } from '@/components/reports/ReportsBrowser';
import { ReportPreviewDialog } from '@/components/reports/ReportPreviewDialog';
import { PullLiveStatus, type PullLiveRun } from '@/components/reports/PullLiveStatus';
import type { ReportTable } from '@/utils/allClientsReports';
import { buildForPeriods, oneMonthPerYear } from '@/lib/reportPeriodMerge';
import { describeJob } from '@/utils/gstr2aVs2bReports';
import { importPortalEinvoiceExcel, type PortalEinvoiceExcel } from '@/lib/einvoiceYear/importExcel';
import { noPortalLinkToast } from '@/lib/portalLinkToast';
import { panSiblings } from '@/lib/reportPullPlans';
import { useLiveChanges } from '@/lib/live/useLive';
import { reportTables, touchesReport, type BuiltFor } from '@/lib/live/reportLive';
import type { DataChanged } from '@/components/reports/DataChangedLine';

// Piloted on Notices/Refund/DRC-03 first (the categories that were actively
// broken); ReportPreviewDialog works off any report's build() call, which
// every report already has, so the pilot's done — every report previews
// on screen now instead of forcing an Excel/PDF download to see the data.
const isPreviewable = (_report: ReportDefinition) => true;

interface ClientLite { id: string; name: string; gstin: string; }

const ReportsPage: React.FC = () => {
  const { isStaffRole, user, can } = useAuth();
  // Reports Hub downloads: the duty Download Reports Hub exports (every staff level on day one).
  const exportRefused = () => {
    if (!isStaffRole() || can('export_reports')) return false;
    toast.error('Downloading a report needs the duty Download Reports Hub exports.');
    return true;
  };
  const { selectedMonth } = useMonth();
  const { isPhoneLayout } = useDevice();
  const [params, setParams] = useSearchParams();
  const { selectedClientId, setSelectedClientId } = useClient();
  const [clients, setClients] = useState<ClientLite[]>([]);
  const [busy, setBusy] = useState<{ key: string; format: 'xlsx' | 'pdf' } | null>(null);
  const [extReady, setExtReady] = useState(false);
  // The extension's version (from its ready message): a report's Pull plan picks
  // a mode the installed copy understands (an unknown mode would fall through to
  // the extension's ledger chain).
  const [extVersion, setExtVersion] = useState<string | null>(null);
  const [pullingKey, setPullingKey] = useState<string | null>(null);
  // The Pull running now, month by month (PullLiveStatus).
  const [liveRun, setLiveRun] = useState<PullLiveRun | null>(null);
  // Multi-select periods, local to Reports — the global Month context stays
  // a single value for every other page, so this seeds from it once but
  // doesn't write back. View/Excel/PDF combine every selected period into
  // one table (see reportPeriodMerge.ts); Pull sends every selected period
  // to the extension as one job, which walks them in turn (see
  // handlePullSection below).
  const [selectedPeriods, setSelectedPeriods] = useState<string[]>(selectedMonth ? [selectedMonth] : []);
  const [previewReport, setPreviewReport] = useState<ReportDefinition | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewTable, setPreviewTable] = useState<ReportTable | null>(null);
  const [previewExportBusy, setPreviewExportBusy] = useState<'xlsx' | 'pdf' | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  // A part of a report's last Pull that could not start (e.g. the vendor lookups
  // on an extension too old for them): shown on the page and the preview until
  // the next Pull of that report, never only as a toast.
  const [pullNotice, setPullNotice] = useState<{ key: string; title: string; text: string } | null>(null);
  // The run the app recorded for the job just sent (vendor_lookup_runs): if the
  // extension answers that it could not start, the run says why.
  const pendingRunRef = useRef<PullRun | null>(null);
  // An e-invoice year pull (extension 0.19.5) started from this page: this page imports the month files it downloads.
  const einvYearPullRef = useRef(false);
  const userIdRef = useRef<string | null>(null);
  userIdRef.current = user?.id ?? null;
  // Silent background refresh after Pull — see handlePullSection. Keyed to
  // the report it was started for, so switching to a different report's
  // preview (or closing the dialog) doesn't keep overwriting it with stale
  // polls from the one you pulled.
  const pollRef = useRef<{ key: string; timer: ReturnType<typeof setInterval> } | null>(null);
  const stopPreviewPoll = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current.timer); pollRef.current = null; }
  }, []);
  // The Pull confirmation (PullConfirmDialog): what is held, what will be fetched.
  const [confirmState, setConfirmState] = useState<PullConfirmState | null>(null);
  const [confirmLoading, setConfirmLoading] = useState(false);
  const confirmActionRef = useRef<string | undefined>(undefined);
  // A queued Pull (extension 0.20.0): how many of its jobs have ended.
  const queueRef = useRef<{ total: number; done: number } | null>(null);
  // Every built table carries when each source and month it reads was last
  // pulled (ReportTable.pulls), for the preview header and every export.
  const withPulls = useCallback(async (report: ReportDefinition, table: ReportTable, clientId = selectedClientId, periods = selectedPeriods): Promise<ReportTable> => {
    if (!report.pull) return table;
    try {
      const cov = await loadPullCoverage(report, { clientId, periods });
      return { ...table, pulls: coverageStamps(cov) };
    } catch (err) {
      console.warn('Could not read the last pulls', err);
      return table;
    }
  }, [selectedClientId, selectedPeriods]);

  const loadClients = useCallback(async () => {
    const { data } = await supabase.from('clients').select('id, name, gstin').order('name');
    if (data) setClients(data as ClientLite[]);
  }, []);
  useEffect(() => { void loadClients(); }, [loadClients]);
  useLiveChanges(['clients'], { own: true, minGapMs: 10_000 }, loadClients);

  // The report on screen never changes under the reader: when someone changes
  // what it was built from, one line says so and offers Refresh, and only the
  // "last pulled" stamps move (docs/LIVE_UPDATES.md). An export is the report as shown.
  const [builtFor, setBuiltFor] = useState<(BuiltFor & { clientId: string | null }) | null>(null);
  const [dataChanged, setDataChanged] = useState<DataChanged | null>(null);
  const [freshPulls, setFreshPulls] = useState<ReportTable['pulls'] | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const buildRef = useRef(0);
  const markBuilding = useCallback((report: ReportDefinition, clientId: string | null, periods: string[]): number => {
    const forClient = report.needs === 'client' || report.needs === 'client+month';
    const n = ++buildRef.current;
    setDataChanged(null);
    setFreshPulls(null);
    // A PAN report reads every GSTIN of the PAN; until they are known, any client's change counts.
    const pan = report.pull?.scope === 'pan';
    setBuiltFor({ report, clientId, periods, clientIds: forClient && clientId && !pan ? [clientId] : null });
    if (pan && clientId) {
      void panSiblings(clientId).then((ids) => {
        if (buildRef.current === n) setBuiltFor((b) => (b ? { ...b, clientIds: [...new Set([clientId, ...ids])] } : b));
      }).catch(() => undefined);
    }
    return n;
  }, []);
  const readTables = useMemo(() => (builtFor ? reportTables(builtFor.report) : []), [builtFor]);
  useLiveChanges(readTables, {
    enabled: readTables.length > 0 && (isPhoneLayout || previewOpen),
    clientId: builtFor?.clientIds?.length === 1 ? builtFor.clientIds[0] : null, minGapMs: 15_000,
  }, async (e) => {
    const b = builtFor;
    // This person's own Pull is already filling the open preview by itself.
    if (!b || pollRef.current?.key === b.report.key) return;
    const n = buildRef.current;
    const hits = e.changes.filter((c) => touchesReport(c, b));
    if (hits.length) setDataChanged((was) => ({ names: [...new Set([...(was?.names ?? []), ...hits.map((c) => c.by).filter((x): x is string => !!x)])] }));
    if ((!hits.length && !e.reset) || !b.report.pull) return;
    const now = coverageStamps(await loadPullCoverage(b.report, { clientId: b.clientId, periods: b.periods }));
    if (buildRef.current !== n) return;
    setFreshPulls(now);
    // After a lost connection nobody says what changed: a pull that moved on does.
    if (e.reset && previewTable?.pulls && JSON.stringify(previewTable.pulls) !== JSON.stringify(now)) setDataChanged((was) => was ?? { names: [] });
  });
  // An answer recorded on a vendor: the same report with it, the pull stamps kept.
  const handleTable = (t: ReportTable) => setPreviewTable((was) => (was?.vendorAnswers && t.vendorAnswers && (was.vendorAnswers.clientId !== t.vendorAnswers.clientId || was.vendorAnswers.fy !== t.vendorAnswers.fy) ? was : { ...t, pulls: was?.pulls }));
  const handleRefresh = async () => {
    const b = builtFor;
    if (!b || refreshing) return;
    setRefreshing(true);
    const n = markBuilding(b.report, b.clientId, b.periods);
    try {
      const table = await withPulls(b.report, await buildForPeriods(b.report, b.periods, b.clientId), b.clientId, b.periods);
      if (buildRef.current !== n) return;
      setPreviewTable(table);
      setPreviewError(null);
    } catch (err) {
      if (buildRef.current !== n) return;
      setDataChanged((was) => was ?? { names: [] });
      toast.error(`The report could not be built again: ${err instanceof Error ? err.message : 'unknown error'}. The earlier one is still shown.`);
    } finally {
      setRefreshing(false);
    }
  };

  // Stop polling once the dialog is closed, or once it's showing a different
  // report than the one the poll was started for.
  useEffect(() => {
    if (!previewOpen || previewReport?.key !== pollRef.current?.key) stopPreviewPoll();
  }, [previewOpen, previewReport, stopPreviewPoll]);
  useEffect(() => () => stopPreviewPoll(), [stopPreviewPoll]);

  // Detect the browser extension the same way GST Receivable Reco does — ping
  // on mount (twice, since the extension's content script and this page can
  // each load first) and listen for its announcement + the Pull result.
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const d: any = e.data;
      if (!d || typeof d !== 'object') return;
      if (d.__gstkExtensionReady) {
        setExtReady(true);
        if (typeof d.version === 'string') setExtVersion(d.version);
      }
      // 0.19.5: each month's e-invoice details downloaded by the full-year pull. The
      // GSTR-1 page imports them for its own pull; this page for the report's.
      if (d.__gstkEinvoiceExcel && e.source === window && e.origin === window.location.origin && einvYearPullRef.current) {
        const v = d.__gstkEinvoiceExcel as PortalEinvoiceExcel;
        void importPortalEinvoiceExcel(v, userIdRef.current)
          .then((said) => toast.success(`E-invoice details imported: ${said}.`))
          .catch((err) => toast.error(`Could not import the e-invoice details downloaded for ${v.period_month ?? 'a month'}: ${err instanceof Error ? err.message : String(err)}`, { duration: 20000 }));
      }
      if (d.__gstkEinvoiceYearDone && e.source === window && e.origin === window.location.origin) {
        einvYearPullRef.current = false;
        const v = d.__gstkEinvoiceYearDone as { ok?: boolean; periods?: { period: string; status: string; note?: string }[] };
        const left = (v.periods ?? []).filter((p) => p.status !== 'imported');
        if (!left.length) toast.success('E-invoice details of every month asked for are downloaded and imported.');
        else toast.warning(`E-invoice details not imported for ${left.map((p) => `${p.period} (${p.note || p.status})`).join('; ')}. Pull again, or upload the portal's file on the report.`, { duration: 30000 });
      }
      // 0.20.0: a queued Pull's jobs start and end one after another.
      if (d.__gstkPullQueueProgress && e.source === window) {
        const q = d.__gstkPullQueueProgress as { index?: number; total?: number; label?: string; state?: string; note?: string };
        const n = `${(q.index ?? 0) + 1} of ${q.total ?? '?'}`;
        if (q.state === 'started' && (q.index ?? 0) > 0) toast.info(`Pull ${n} started: ${q.label ?? ''}`);
        if (q.state === 'failed') toast.error(`Pull ${n} failed: ${q.label ?? ''}${q.note ? ` (${q.note})` : ''}`, { duration: 20000 });
        if (q.state === 'not_run') toast.warning(`Pull ${n} not run: ${q.label ?? ''}${q.note ? ` (${q.note})` : ''}`, { duration: 20000 });
      }
      if (d.__gstkPullQueueDone && e.source === window) {
        const res = ((d.__gstkPullQueueDone as { results?: { state?: string }[] }).results) || [];
        const ok = res.filter((r) => r.state === 'done').length;
        queueRef.current = null;
        if (ok === res.length) toast.success(`All ${res.length} pull jobs finished.`);
        else toast.warning(`${ok} of ${res.length} pull jobs finished; the others are listed above. Open the report to see which months are held.`, { duration: 20000 });
      }
      // An all-clients report's Pull (several clients in one run) answers with its own result message.
      const result = d.__gstkPullSectionResult || d.__gstkPullSectionAllClientsResult;
      if (result) {
        setPullingKey(null);
        const run = pendingRunRef.current;
        pendingRunRef.current = null;
        if (run && !result.ok) void run.failed(String(result.error || 'no reason given'));
        if (result.ok) toast.success('Portal opening in a new tab — type the CAPTCHA there. Once it finishes, come back and reopen this report\'s Preview (it checks for new data automatically for a few minutes if the preview is already open).');
        else { toast.error('Could not start the pull: ' + result.error); setLiveRun(null); }
      }
    };
    window.addEventListener('message', onMsg);
    const ping = () => window.postMessage({ __gstkAppReady: true }, window.location.origin);
    ping();
    const t1 = setTimeout(ping, 400);
    const t2 = setTimeout(ping, 1200);
    return () => { window.removeEventListener('message', onMsg); clearTimeout(t1); clearTimeout(t2); };
  }, []);

  // Pull queues every selected period for the one client in a single
  // extension job (chrome.storage holds one active job, but that job now
  // carries a `periods` queue — see startSectionPull/advance() in the
  // extension) — the tab logs in once, then walks each period in turn
  // without logging out in between. __gstkPullSectionResult only means "the
  // portal tab opened", not "the pull completed" — CAPTCHA/login/scrape for
  // every queued period still happens asynchronously in that tab afterward.
  // Every Pull asks first (PullConfirmDialog, 30 Nov 2026): the period range,
  // month by month what is held and when it was pulled, what this Pull will
  // fetch, and the choice of only what is missing, every month again, or
  // picked months. Nothing is sent to the extension until Start pull.
  const handlePullSection = useCallback(async (report: ReportDefinition, action?: string) => {
    if (!report.pull) return;
    // Phone app: a Pull never starts on a phone (the owner, 19 Dec 2026).
    if (!requirePortalDevice('pull')) return;
    if (!selectedClientId && !report.pull.allClients) { toast.error('Select a client first'); return; }
    if (report.pull.needsMonth && selectedPeriods.length === 0) { toast.error('Select a period first'); return; }
    const actorId = user?.id ?? null;
    if (!extReady) {
      noPortalLinkToast('pull from the portal');
      // A report that records its runs records this refusal too, so the report shows it.
      if (report.pull.plan && report.pull.recordsRuns && selectedClientId) {
        try {
          const p = await report.pull.plan({ clientId: selectedClientId, periods: selectedPeriods, extVersion: null, action });
          const why = p.blocked || 'No GST Keeper browser extension answered this page: install or enable it, reload this page and click Pull again.';
          setPullNotice({ key: report.key, title: report.title, text: why });
          await p.recordRun?.({ job: null, actorId, extVersion: null, refused: why });
        } catch { /* the toast above already says it */ }
      }
      return;
    }
    setConfirmLoading(true);
    setConfirmState(null);
    try {
      const coverage = await loadPullCoverage(report, { clientId: selectedClientId, periods: selectedPeriods });
      let plan: PullPlan;
      if (report.pull.plan) {
        plan = await report.pull.plan({ clientId: selectedClientId ?? '', periods: selectedPeriods, extVersion, action });
      } else if (coverage.scope === 'none') {
        plan = { jobs: [{ mode: report.pull.mode, periods: [], label: modeWords(report.pull.mode) }] };
      } else {
        // A plain monthly report: the months not held in full, else the months picked again.
        const missing = coverage.months.filter((m) => coverage.incomplete.includes(m));
        const months = missing.length ? missing : coverage.months;
        plan = { jobs: months.length ? [{ mode: report.pull.mode, periods: months, label: `${modeWords(report.pull.mode)} of ${monthsRange(months)}` }] : [] };
        if (!missing.length && months.length) plan.note = 'Every month picked is already pulled; pulling them again.';
        if (!months.length) plan.note = 'None of the months picked can be pulled yet.';
      }
      const client = clients.find((c) => c.id === selectedClientId);
      setConfirmState({
        report, coverage, plan,
        clientName: report.pull.allClients ? `All clients (${coverage.clients.length})` : client ? `${client.name}${client.gstin ? ` (${client.gstin})` : ''}` : null,
        actionLabel: action ? report.pull.actions?.find((a) => a.key === action)?.label ?? null : null,
      });
      confirmActionRef.current = action;
    } catch (err) {
      toast.error('Could not work out what to pull: ' + (err instanceof Error ? err.message : 'unknown error'));
    } finally {
      setConfirmLoading(false);
    }
  }, [selectedClientId, selectedPeriods, extReady, extVersion, user, clients]);

  // Start pull: sends the plan the person confirmed. An extension that runs
  // queues (0.20.0) gets every job in one message; an older one the first, and
  // the dialog said the next click fetches the rest.
  const startConfirmedPull = useCallback(async (report: ReportDefinition, plan: PullPlan) => {
    setConfirmState(null);
    if (!requirePortalDevice('pull')) return;
    const actorId = user?.id ?? null;
    setPullingKey(report.key);
    setPullNotice((cur) => (plan.blocked ? { key: report.key, title: report.title, text: plan.blocked } : cur?.key === report.key ? null : cur));
    const [job, ...rest] = plan.jobs;
    // The run of the job about to start (or the refusal of the part that cannot), recorded before anything is sent.
    let run: PullRun | null = null;
    try { run = plan.recordRun ? await plan.recordRun({ job: job ?? null, actorId, extVersion }) : null; }
    catch (err) { console.warn('Could not record the pull run', err); }
    if (!job) { setPullingKey(null); toast.info(plan.note || 'Nothing to pull.'); return; }
    pendingRunRef.current = run;
    const queue = runsQueue(extVersion) && !job.clientIds ? rest.filter((j) => !j.clientIds) : [];
    queueRef.current = queue.length ? { total: queue.length + 1, done: 0 } : null;
    toast.info(job.mode === 'einvoice_status'
      ? `Checking ${describeJob(job)} in one IRP tab: no portal login; leave the tab open while each CAPTCHA is filled.`
      : queue.length
        ? `Pulling ${queue.length + 1} jobs one after another, starting with ${describeJob(job)}. Type the CAPTCHA at login.`
        : `Pulling ${describeJob(job)} in one portal tab: type the CAPTCHA once at login.`);
    const left = rest.filter((j) => !queue.includes(j));
    if (left.length) toast.info(`After this finishes, click Pull again to fetch ${left.map(describeJob).join('; ')}.`, { duration: 15000 });
    // How long the open preview is re-checked: ~6 minutes, longer for the slow pulls, summed over a queue.
    const attemptsFor = (j: PullJob): number => {
      if (j.mode === 'gstr9_8a_pull') return 420;
      // A full GSTR-1 pull reads every section of up to twelve months: about 2 minutes a month.
      if (j.mode === 'gstr1_full_pull') return Math.max(36, j.periods.length * 15 + 30);
      // 0.21.3: the filed GSTR-1 file of every month is asked for at once and collected as the portal prepares it (up to ~25 minutes).
      if (j.mode === 'gstr1_json_pull') return Math.max(36, 180 + j.periods.length * 6);
      // A year of e-invoice details: about a minute a month on the GSTR-1 dashboard (0.19.5).
      if (j.mode === 'einvoice_year_pull') return Math.max(36, j.periods.length * 8 + 30);
      // A vendor GSTIN lookup: about 15 seconds a GSTIN; an IRP e-invoice check about 30 (each CAPTCHA filled first).
      if (j.mode === 'einvoice_status') return Math.max(36, Math.ceil(((j.gstins?.length ?? 0) * 30 + 180) / 10));
      if (j.mode === 'gstin_search') return Math.max(36, Math.ceil(((j.gstins?.length ?? 0) * 15 + 180) / 10));
      return Math.max(36, j.periods.length * 4 + 18);
    };
    const pollAttempts = [job, ...queue].reduce((n, j) => n + attemptsFor(j), 0);
    // Month by month while it runs: the selected client's months of every job sent.
    if (!job.clientIds && report.pull?.needsMonth) {
      const months = [...new Set([job, ...queue].filter((j) => !j.clientId).flatMap((j) => j.periods))].filter((m) => /^\d{2}\/\d{4}$/.test(m));
      const client = clients.find((c) => c.id === (job.clientId ?? selectedClientId));
      if (months.length) setLiveRun({ report, clientId: job.clientId ?? selectedClientId ?? null, clientName: client?.name ?? null, months, startedAt: Date.now() });
    }
    if ([job, ...queue].some((j) => j.mode === 'einvoice_year_pull')) einvYearPullRef.current = true;
    if (job.clientIds) {
      // Several clients, one period: the extension's all-clients pull logs each in turn.
      window.postMessage({
        __gstkPullSectionAllClients: {
          mode: job.mode,
          period_month: job.periods[0],
          clientIds: job.clientIds,
          actorId,
        },
      }, window.location.origin);
    } else {
      window.postMessage({
        __gstkPullSection: {
          clientId: job.clientId ?? selectedClientId,
          mode: job.mode,
          period_month: job.periods[0],
          period_months: job.periods.length ? job.periods : undefined,
          ...(job.want ? { want: job.want } : {}),
          ...(job.gstins ? { gstins: job.gstins } : {}),
          ...(run ? { run_id: run.id } : {}),
          label: describeJob(job),
          ...(queue.length ? {
            queue: queue.map((j) => ({
              ...(j.clientId ? { clientId: j.clientId } : {}),
              mode: j.mode, period_months: j.periods,
              ...(j.want ? { want: j.want } : {}),
              label: describeJob(j),
            })),
          } : {}),
          actorId,
        },
      }, window.location.origin);
    }

    // If this report's preview is already open, silently re-check for new
    // data every 10s while the pull runs — covers login+CAPTCHA+scrape time
    // in the portal tab without the user needing to manually reopen Preview
    // afterward. Errors (still empty, not-there-yet) are swallowed — this is
    // a background retry, not a user-facing fetch.
    if (previewOpen && previewReport?.key === report.key) {
      stopPreviewPoll();
      let attempts = 0;
      const timer = setInterval(async () => {
        attempts += 1;
        if (attempts > pollAttempts) { stopPreviewPoll(); return; }
        try {
          const table = await withPulls(report, await buildForPeriods(report, selectedPeriods, selectedClientId));
          setPreviewTable(table);
          setPreviewError(null);
          setDataChanged(null);
          setFreshPulls(null);
        } catch {
          // Not saved yet (or still genuinely empty) — try again next tick.
        }
      }, 10000);
      pollRef.current = { key: report.key, timer };
    }
  }, [selectedClientId, selectedPeriods, extVersion, previewOpen, previewReport, stopPreviewPoll, user, withPulls, clients]);

  const monthOptions = useMemo(() => {
    const months: { value: string; label: string }[] = [];
    const now = new Date();
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const start = new Date(2024, 3, 1);
    const end = new Date(now.getFullYear(), now.getMonth() + 2, 1);
    const cur = new Date(start);
    while (cur <= end) {
      const mm = String(cur.getMonth() + 1).padStart(2, '0');
      months.push({ value: `${mm}/${cur.getFullYear()}`, label: `${monthNames[cur.getMonth()]} ${cur.getFullYear()}` });
      cur.setMonth(cur.getMonth() + 1);
    }
    return months.sort((a, b) => {
      const [aM, aY] = a.value.split('/').map(Number);
      const [bM, bY] = b.value.split('/').map(Number);
      return bY * 12 + bM - (aY * 12 + aM);
    });
  }, []);

  // Shown next to the picker: a whole-year report (Suspended/Credit Ledger
  // one client, the portal ledgers, the GSTR-3B annual summary) is built once
  // per financial year among the months picked, so this names each of those
  // years, not only the first month's.
  const fyLabel = useMemo(() => {
    const years = oneMonthPerYear(selectedPeriods).map((y) => y.year);
    return years.length > 1 ? `${years.slice(0, -1).join(', ')} and ${years[years.length - 1]}` : years[0] ?? '';
  }, [selectedPeriods]);

  const handleDownload = async (report: ReportDefinition, format: 'xlsx' | 'pdf') => {
    if (exportRefused()) return;
    if ((report.needs === 'month' || report.needs === 'client+month') && selectedPeriods.length === 0) {
      toast.error('Pick at least one period first.');
      return;
    }
    if ((report.needs === 'client+month' || report.needs === 'client') && !selectedClientId) {
      toast.error('Pick a client first.');
      return;
    }
    setBusy({ key: report.key, format });
    try {
      const table = await withPulls(report, await buildForPeriods(report, selectedPeriods, selectedClientId));
      if (format === 'xlsx') await renderReportToExcel(table);
      else await renderReportToPdf(table);
      toast.success(`${report.title} downloaded.`);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      toast.error(`Failed: ${message}`);
    } finally {
      setBusy(null);
    }
  };

  const handlePreview = useCallback(async (report: ReportDefinition) => {
    if ((report.needs === 'month' || report.needs === 'client+month') && selectedPeriods.length === 0) {
      toast.error('Pick at least one period first.');
      return;
    }
    if ((report.needs === 'client+month' || report.needs === 'client') && !selectedClientId) {
      toast.error('Pick a client first.');
      return;
    }
    setPreviewReport(report);
    setPreviewOpen(true);
    setPreviewLoading(true);
    setPreviewError(null);
    setPreviewTable(null);
    const n = markBuilding(report, selectedClientId, selectedPeriods);
    try {
      const table = await withPulls(report, await buildForPeriods(report, selectedPeriods, selectedClientId));
      if (buildRef.current === n) setPreviewTable(table);
    } catch (err) {
      if (buildRef.current === n) setPreviewError(err instanceof Error ? err.message : 'Unknown error');
    } finally {
      if (buildRef.current === n) setPreviewLoading(false);
    }
  }, [selectedPeriods, selectedClientId, withPulls, markBuilding]);

  const handleExportFromPreview = async (format: 'xlsx' | 'pdf') => {
    if (!previewTable || exportRefused()) return;
    setPreviewExportBusy(format);
    try {
      if (format === 'xlsx') await renderReportToExcel(previewTable);
      else await renderReportToPdf(previewTable);
      toast.success(`${previewTable.title} downloaded.`);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      toast.error(`Failed: ${message}`);
    } finally {
      setPreviewExportBusy(null);
    }
  };

  // A report that reads an uploaded file (the GSTR-8A family's Table 8A
  // document details): save it for the client and the periods picked, then
  // build the preview again from what is now stored.
  const handleUpload = async (file: File, upload: ReportUpload) => {
    const report = previewReport;
    if (!report) return;
    if (!selectedClientId) { toast.error('Pick a client first.'); return; }
    setUploadBusy(true);
    try {
      const said = await upload.run({ clientId: selectedClientId, periods: selectedPeriods, file, uploadedBy: user?.firstName || user?.email || null });
      toast.success(said);
      setPreviewLoading(true);
      setPreviewError(null);
      markBuilding(report, selectedClientId, selectedPeriods);
      try {
        setPreviewTable(await withPulls(report, await buildForPeriods(report, selectedPeriods, selectedClientId)));
      } catch (err) {
        setPreviewTable(null);
        setPreviewError(err instanceof Error ? err.message : 'Unknown error');
      } finally {
        setPreviewLoading(false);
      }
    } catch (err) {
      toast.error(`Upload failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    } finally {
      setUploadBusy(false);
    }
  };

  if (!isStaffRole()) return <Navigate to="/dashboard" replace />;

  if (isPhoneLayout) {
    return (
      <ReportsPhone
        reports={REPORTS_CATALOG}
        openKey={params.get('report')}
        onOpen={(key) => setParams(key ? { report: key } : {})}
        clients={clients} clientId={selectedClientId} onClient={(id) => setSelectedClientId(id || null)}
        months={monthOptions} periods={selectedPeriods} onPeriods={setSelectedPeriods}
        onView={(r) => void handlePreview(r)}
        table={previewTable} tableKey={previewReport?.key ?? null}
        loading={previewLoading} error={previewError}
        exportBusy={previewExportBusy} onExport={(f) => void handleExportFromPreview(f)}
        onTable={handleTable} changed={dataChanged} onRefresh={() => void handleRefresh()} refreshing={refreshing}
      />
    );
  }

  return (
    <div className={WS_PAGE}>
      <PageHeader
        compact
        title="Reports"
        subtitle={`${REPORTS_CATALOG.length} reports, pull and export`}
        icon={<FileSpreadsheet className="h-4 w-4" />}
      />
      {pullNotice && (
        <InfoBanner
          tone="error"
          lead={`${pullNotice.title}:`}
          action={
            <button type="button" aria-label="Dismiss" className="rounded p-0.5 hover:bg-destructive/20" onClick={() => setPullNotice(null)}>
              <X className="h-3.5 w-3.5" />
            </button>
          }
        >
          {pullNotice.text}
        </InfoBanner>
      )}
      {liveRun && <PullLiveStatus run={liveRun} onClose={() => setLiveRun(null)} />}
      <ReportsBrowser
        reports={REPORTS_CATALOG}
        monthOptions={monthOptions}
        selectedPeriods={selectedPeriods}
        onPeriodsChange={setSelectedPeriods}
        clients={clients}
        selectedClientId={selectedClientId}
        onClientChange={setSelectedClientId}
        fyLabel={fyLabel}
        busy={busy}
        onDownload={handleDownload}
        onPullSection={handlePullSection}
        pullingKey={pullingKey}
        extReady={extReady}
        isPreviewable={isPreviewable}
        onPreview={handlePreview}
      />
      <ReportPreviewDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        report={previewReport}
        loading={previewLoading}
        error={previewError}
        table={previewTable}
        pulls={freshPulls}
        onTable={handleTable}
        changed={dataChanged}
        onRefresh={() => void handleRefresh()}
        refreshing={refreshing}
        onExport={handleExportFromPreview}
        exportBusy={previewExportBusy}
        onUpload={handleUpload}
        uploadBusy={uploadBusy}
        onPull={(a) => { if (previewReport) void handlePullSection(previewReport, a); }}
        pullBusy={!!previewReport && pullingKey === previewReport.key}
        notice={previewReport && pullNotice?.key === previewReport.key ? pullNotice.text : null}
      />
      <PullConfirmDialog
        state={confirmState}
        loading={confirmLoading}
        extVersion={extVersion}
        onCancel={() => { setConfirmState(null); setConfirmLoading(false); }}
        onConfirm={(plan) => { if (confirmState) void startConfirmedPull(confirmState.report, plan); }}
      />
    </div>
  );
};

export default ReportsPage;
