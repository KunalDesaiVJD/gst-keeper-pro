// Notices & Litigation · Refunds (/refunds-all): the one page for refunds (the
// firm's choice of 25 October 2026, after "four views of one refund" and a
// list that "looked very poor"). Four numbers first (claimed, sanctioned,
// rejected, still open) and what needs the firm; then, for one client, the
// quarter grid (a row per financial year, a column per quarter, a lane per
// type of refund: what was claimed for each quarter, what came back, and any
// quarter not filed) or, for all clients, one line per client; then the
// register by financial year with a total per year. Every refund opens its own
// page (/refunds/:clientId/:arn). Statuses come from the portal through one
// status map (components/notices/reports/ledgerStatus); amounts the portal
// leaves blank from the AI's reading of the refund's own orders. The client,
// filters and search live in the URL (?client, ?status, ?portal, ?type, ?q).
import React, { useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CloudDownload, Download, FileSpreadsheet, FolderDown, Loader2, RefreshCw } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { InfoTip } from '@/components/notices/ui/Panel';
import { InfoBanner, MoreMenu, TableCard } from '@/components/page';
import { WS_BTN } from '@/components/workspace/theme';
import { renderReportToExcel, type ReportTable } from '@/utils/allClientsReports';
import { APPEAL_RESULT_LABEL } from '@/lib/refundAppeal';
import { NoticesShell } from '@/components/notices/NoticesShell';
import { FilterPill } from '@/components/notices/FilterPill';
import { useExtensionBridge } from '@/hooks/useExtensionBridge';
import { FilterChips, type Chip } from '@/components/notices/reports/ReportBits';
import { RefundGrid } from '@/components/notices/reports/RefundGrid';
import { RefundRegister } from '@/components/notices/reports/RefundRegister';
import { NeedsAction, RefundClients, RefundNumbers } from '@/components/notices/reports/RefundSummary';
import {
  TONE_CELL, TONE_LABEL, fyLabel, placeOf, refundHref, refundPeriod, toneOf, typeCode, typeLong, typeShort, type Tone,
} from '@/components/notices/reports/refundModel';
import { useRefundLedger, type RefundRow } from '@/components/notices/reports/ledgerData';
import { matchesRefundShow, parseRefundShow, refundShowLabel, REFUND_SHOW } from '@/components/notices/reports/ledgerStatus';
import { downloadZip } from '@/components/notices/reports/zip';
import { istToday } from '@/lib/noticeFacts';
import { fmtDate, plural } from '@/lib/noticeFormat';
import { stageLabel } from '@/lib/noticeStages';
import { cn } from '@/lib/utils';
import { useDevice } from '@/lib/device';
import { RefundsPhone } from '@/pages/phone/notices/RefundsPhone';

const LEGEND: Tone[] = ['full', 'part', 'won', 'appeal', 'rejected', 'action', 'open', 'withdrawn'];

const AllClientsRefundsDesktop: React.FC = () => {
  const { isStaffRole, canExportData, canEditNoticeStatus } = useAuth();
  const navigate = useNavigate();
  const [sp, setSp] = useSearchParams();
  const today = istToday();
  const clientId = sp.get('client') || undefined;
  const show = parseRefundShow(sp.get('status'));
  const portal = sp.get('portal') || '';
  const type = (sp.get('type') || '').toUpperCase();
  const qParam = sp.get('q') ?? '';
  const [q, setQ] = useState(qParam);
  const [zipping, setZipping] = useState(false);
  const bridge = useExtensionBridge();

  const set = (patch: Record<string, string | undefined>) => {
    const next = new URLSearchParams(sp);
    Object.entries(patch).forEach(([k, v]) => { if (v) next.set(k, v); else next.delete(k); });
    setSp(next, { replace: false });
  };
  useEffect(() => { setQ(qParam); }, [qParam]);
  useEffect(() => {
    if (q === qParam) return;
    const t = setTimeout(() => set({ q: q.trim() || undefined }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const ledger = useRefundLedger(clientId);
  const client = useQuery({
    queryKey: ['client-name', clientId],
    enabled: !!clientId,
    queryFn: async () => (await supabase.from('clients').select('name, gstin').eq('id', clientId as string).maybeSingle()).data,
  });

  // Everything but the status filter: the numbers, the grid and the client lines.
  const base = useMemo(() => {
    const term = qParam.trim().toLowerCase();
    return (ledger.data ?? []).filter((r) => {
      if (portal && (r.fact.status ?? '') !== portal) return false;
      if (type && typeCode(r) !== type) return false;
      if (!term) return true;
      return [r.fact.arn, r.fact.client_name, r.fact.client_gstin, r.fact.refund_type, typeShort(typeCode(r)), r.fact.status, r.state.label, refundPeriod(r)]
        .some((v) => (v ?? '').toLowerCase().includes(term));
    });
  }, [ledger.data, qParam, portal, type]);
  const rows = useMemo(() => base.filter((r) => matchesRefundShow(r.state, show)), [base, show]);
  const statuses = useMemo(() => [...new Set((ledger.data ?? []).map((r) => r.fact.status).filter((s): s is string => !!s && !!s.trim()))].sort(), [ledger.data]);
  const types = useMemo(() => [...new Set((ledger.data ?? []).map(typeCode).filter(Boolean))].sort(), [ledger.data]);

  if (!isStaffRole()) return <Navigate to="/dashboard" replace />;

  const clientName = clientId ? client.data?.name ?? ledger.data?.[0]?.fact.client_name ?? null : null;
  const open = (r: RefundRow) => { if (r.fact.client_id && r.fact.arn) navigate(refundHref(r.fact.client_id, r.fact.arn)); };
  const chips: Chip[] = [];
  if (clientId) chips.push({ key: 'client', label: `Client: ${clientName ?? 'one client'}`, onRemove: () => set({ client: undefined }) });
  if (show !== 'all') chips.push({ key: 'status', label: `Show: ${refundShowLabel(show)}`, onRemove: () => set({ status: undefined }) });
  if (portal) chips.push({ key: 'portal', label: `Portal status: ${portal}`, onRemove: () => set({ portal: undefined }) });
  if (type) chips.push({ key: 'type', label: `Type: ${typeShort(type)}`, onRemove: () => set({ type: undefined }) });
  if (qParam) chips.push({ key: 'q', label: `Search: ${qParam}`, onRemove: () => { setQ(''); set({ q: undefined }); } });
  const docs = rows.flatMap((r) => r.docs.map((d) => ({ url: d.url, name: `${r.fact.client_name ?? 'Client'} ${r.fact.arn ?? ''} ${d.label}` })));
  const canFetch = bridge.ready && canEditNoticeStatus();
  // Clients whose refunds have no case folder, or whose case has no application record, yet.
  const clientsOf = (list: RefundRow[]) => [...new Set(list.map((r) => r.fact.client_id).filter((v): v is string => !!v))];
  const noFolder = clientsOf(rows.filter((r) => r.fact.arn && !r.hasFolder && r.fact.origin !== 'case'));
  const noApplication = clientsOf(rows.filter((r) => r.state.noDetails && r.fact.origin === 'case'));
  const lacking = rows.filter((r) => (r.fact.arn && !r.hasFolder) || r.state.noDetails).length;

  const fetchFor = async (mode: 'refund_docs' | 'refunds', clientIds: string[]) => {
    const res = await bridge.startPull(mode, clientIds);
    if (res.ok) toast.success(`Fetching ${mode === 'refunds' ? 'refund applications' : 'refund folders and documents'} for ${plural(res.count ?? clientIds.length, 'client')}. Type each CAPTCHA in the portal tab; this page updates after the run.`);
    else toast.error(res.error || 'The fetch did not start.');
  };
  const zip = async () => {
    setZipping(true);
    const t = toast.loading(`Fetching ${plural(docs.length, 'PDF')}…`);
    try {
      const res = await downloadZip(docs, `Refund documents ${today}.zip`);
      if (res.ok === 0) toast.error(`None of the ${plural(docs.length, 'PDF')} could be fetched.`);
      else toast.success(`Saved ${plural(res.ok, 'PDF')} in one .zip${res.failed ? `; ${res.failed} could not be fetched` : ''}.`);
    } finally { setZipping(false); toast.dismiss(t); }
  };
  // A Big4 working paper like every other download (renderReportToExcel), with the appeal against each order and what came of it (10 Dec 2026).
  const exportXlsx = async () => {
    const headers = ['Client', 'GSTIN', 'Financial year', 'Quarter', 'Period', 'Refund type', 'Reason', 'ARN', 'Filed', 'Claimed (₹)', 'Sanctioned (₹)',
      'Rejected by the order (₹)', 'Allowed on appeal (₹)', 'Stays rejected (₹)', 'Paid (₹)', 'Standing', 'Portal status', 'Appeal', 'Appeal order',
      'Refund on the appeal order', 'Filed on appeal order of', 'Next step', 'By', 'Basis', 'Our stage', 'Amounts from', 'Linked', 'Documents'];
    const data = rows.map((r) => {
      const p = placeOf(r);
      const ap = r.appeal;
      const d = ap?.list[0].decision ?? null;
      return [
        r.fact.client_name ?? '', r.fact.client_gstin ?? '', p ? fyLabel(p.fy) : '', p ? `Q${p.q}` : '', refundPeriod(r) ?? '', r.fact.refund_type ?? '',
        typeLong(typeCode(r)), r.fact.arn ?? '', fmtDate(r.fact.filed_date), r.claimed ?? '', r.sanctioned ?? '', r.rejected ?? '',
        ap?.standing.recovered ?? '', ap?.standing.stillRejected ?? '', r.read?.paid?.value ?? '', TONE_LABEL[toneOf(r)], r.fact.status ?? '',
        ap ? `${ap.list[0].arn}${ap.list[0].filed ? `, filed ${fmtDate(ap.list[0].filed)}` : ''}` : '',
        d ? `${d.ref ?? 'APL-04'}${d.date ? ` of ${fmtDate(d.date)}` : ''}: ${APPEAL_RESULT_LABEL[d.result]}` : ap ? 'awaited' : '',
        ap?.followOn ? `${ap.followOn.arn}${ap.standing.stage === 'refunded' ? ' (sanctioned)' : ' (with the officer)'}` : '',
        r.onAppeal ? `${r.onAppeal.originalArn ?? ''} (appeal ${r.onAppeal.appealArn}, order ${r.onAppeal.orderNo})` : '',
        r.state.next ?? (ap && !r.state.open ? ap.standing.text : ''), fmtDate(r.state.due), r.state.basis ?? '', r.caseLink ? stageLabel(r.caseLink.stage) : '',
        r.fact.sanctioned_amount !== null ? 'portal' : r.read?.sanctioned ? `AI, ${r.read.sanctioned.from}` : '',
        r.links.map((l) => `${l.kind} ${l.key}`).join('; '), r.docs.length,
      ];
    });
    const table: ReportTable = {
      title: 'Refund register',
      subtitle: `Client: ${clientName ?? 'All clients'} | Refunds: ${rows.length} | As on: ${fmtDate(today)}`,
      headers, rows: data,
      fileNameBase: `Refunds${clientName ? `_${clientName.replace(/[^A-Za-z0-9]+/g, '_')}` : ''}_${today}`,
      columnWidths: [28, 17, 11, 8, 16, 10, 30, 17, 12, 14, 14, 14, 14, 14, 13, 16, 24, 26, 30, 28, 34, 40, 12, 28, 14, 24, 30, 10],
    };
    try {
      await renderReportToExcel(table);
      toast.success(`Exported ${plural(rows.length, 'refund')}`);
    } catch (e) {
      toast.error('Excel not written: ' + (e instanceof Error ? e.message : String(e)));
    }
  };

  const filterReset = () => { setQ(''); set({ client: undefined, status: undefined, portal: undefined, type: undefined, q: undefined }); };
  const fetchApps = canFetch && noApplication.length > 0;
  const fetchFolders = canFetch && noFolder.length > 0;

  return (
    <NoticesShell section={`Refunds · ${ledger.data ? plural(base.length, 'application') : '…'}${clientName ? `, ${clientName}` : ', all clients'}`}
      actions={(
        <>
          {canExportData() && (
            <Button size="sm" variant="outline" className={WS_BTN} onClick={exportXlsx} disabled={!rows.length}>
              <Download className="h-3.5 w-3.5" aria-hidden /> Export
            </Button>
          )}
          {fetchFolders ? (
            <Button size="sm" className={WS_BTN} disabled={bridge.busy} onClick={() => fetchFor('refund_docs', noFolder)}>
              <CloudDownload className="h-3.5 w-3.5" aria-hidden /> Fetch case folders · {noFolder.length}
            </Button>
          ) : fetchApps ? (
            <Button size="sm" className={WS_BTN} disabled={bridge.busy} onClick={() => fetchFor('refunds', noApplication)}>
              <CloudDownload className="h-3.5 w-3.5" aria-hidden /> Fetch applications · {noApplication.length}
            </Button>
          ) : null}
          <MoreMenu items={[
            { key: 'xlsx', label: 'Export register to Excel', icon: <FileSpreadsheet />, onSelect: exportXlsx, disabled: !rows.length, hidden: !canExportData() },
            { key: 'zip', label: zipping ? 'Downloading PDFs…' : `Download ${plural(docs.length, 'PDF')} (.zip)`, icon: zipping ? <Loader2 className="animate-spin" /> : <FolderDown />,
              onSelect: zip, disabled: !docs.length || zipping, hidden: !canExportData() },
            { key: 'apps', label: `Fetch applications · ${plural(noApplication.length, 'client')}`, icon: <RefreshCw />,
              onSelect: () => fetchFor('refunds', noApplication), disabled: bridge.busy, hidden: !fetchApps || !fetchFolders },
          ]} />
        </>
      )}>
      {clientId && (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          <span className="font-medium text-foreground">{clientName ?? 'One client'}</span>
          {' · '}<Link to={`/notices-company/${clientId}`} className="text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary">Client profile</Link>
          {' · '}<Link to={`/notices-all?client=${clientId}`} className="text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary">Notices</Link>
          {' · '}<Link to={`/drc03-all?client=${clientId}`} className="text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary">DRC-03</Link>
        </p>
      )}

      {ledger.isLoadingError ? (
        <InfoBanner tone="warn" lead="Couldn't load the refunds."
          action={<Button variant="link" className="h-auto p-0 text-xs" onClick={() => ledger.refetch()}>Retry</Button>}>
          {ledger.error instanceof Error ? ledger.error.message : String(ledger.error)}
        </InfoBanner>
      ) : !ledger.data ? (
        <div className="space-y-2"><Skeleton className="h-24 w-full" />{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-14 w-full" />)}</div>
      ) : ledger.data.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          No refund application on record{clientName ? ` for ${clientName}` : ''} yet. They arrive with the portal sync.
        </div>
      ) : (
        <>
          {base.length > 0 && (
            <RefundNumbers rows={base} activeKey={show === 'all' ? 'all' : show}
              onSelect={(k) => set({ status: !k || k === 'all' ? undefined : k })} />
          )}

          {base.length > 0 && (
            <div className={cn('grid gap-4', base.some((r) => r.state.group === 'action') && 'xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]')}>
              <NeedsAction rows={base} today={today} showClient={!clientId} onOpen={open} className="self-start" />
              {clientId ? (
                <TableCard title="Quarter by quarter"
                  description={<span className="inline-flex items-center gap-1">Each financial year, each quarter, each type of refund; click a refund to open it
                    <InfoTip>A refund sits in the quarter its period starts in: the period on the application, else the one the AI read in its papers, else (marked) the month it was filed. A quarter missing between a type's first and latest refund reads 'not filed'.</InfoTip></span>}>
                  <RefundGrid rows={base} onOpen={open} />
                  <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground" aria-label="Colours">
                    {LEGEND.map((t) => <span key={t} className="inline-flex items-center gap-1.5"><span className={cn('h-3 w-3 rounded-sm border', TONE_CELL[t])} aria-hidden />{TONE_LABEL[t]}</span>)}
                    <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm border border-dashed border-warning/60" aria-hidden />Not filed</span>
                  </div>
                </TableCard>
              ) : (
                <TableCard title="By client" count={new Set(base.map((r) => r.fact.client_id).filter(Boolean)).size}
                  description="The same numbers per client; click a client for its quarter grid">
                  <RefundClients rows={base} onClient={(id) => set({ client: id })} />
                </TableCard>
              )}
            </div>
          )}

          <TableCard title="Register" count={rows.length}
            description={<span className="inline-flex items-center gap-1">
              {show === 'all' ? 'By financial year, latest first' : refundShowLabel(show)}
              <InfoTip>Sanctioned, paid (RFD-05) and re-credited (PMT-03) refunds are closed. A rejection, in full or in part, needs action until the appeal window (3 months from the order, s.107) has run or the refund's case is closed. Statuses come from the portal; dates from the refund's case folder; amounts the portal leaves blank from the AI's reading of the refund's own orders.</InfoTip>
            </span>}
            search={{ value: q, onChange: setQ, placeholder: 'ARN, client, GSTIN, type, period…', width: 260 }}
            filters={(
              <>
                <FilterPill label="Type" allLabel="All" value={type || 'all'} onChange={(v) => set({ type: v === 'all' ? undefined : v })} options={[]}
                  extraOptions={types.map((t) => ({ value: t, label: typeShort(t) }))} />
                <FilterPill label="Show" allLabel="All" value={show} onChange={(v) => set({ status: v === 'all' ? undefined : v })} options={[]}
                  extraOptions={REFUND_SHOW.map((o) => ({ value: o.key, label: o.label }))} />
                <FilterPill label="Portal status" allLabel="Any" value={portal || 'all'} onChange={(v) => set({ portal: v === 'all' ? undefined : v })} options={statuses} />
              </>
            )}
            banner={(chips.length > 0 || (lacking > 0 && !canFetch)) ? (
              <div className="space-y-2">
                <FilterChips chips={chips} onClear={filterReset} />
                {lacking > 0 && !canFetch && (
                  <InfoBanner lead={`${plural(lacking, 'refund')} not captured yet.`}>
                    No case folder or application yet; they fill in at the client's next refund fetch, and with the browser extension connected this page offers to fetch them.
                  </InfoBanner>
                )}
              </div>
            ) : undefined}>
            {base.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">No refund matches these filters.</p>
            ) : rows.length ? <RefundRegister rows={rows} today={today} showClient={!clientId} onOpen={open} />
              : <p className="py-4 text-center text-sm text-muted-foreground">No refund is {refundShowLabel(show).toLowerCase()}.</p>}
          </TableCard>
        </>
      )}
    </NoticesShell>
  );
};

const AllClientsRefundsPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  const { isStaffRole } = useAuth();
  if (isPhoneLayout && !isStaffRole()) return <Navigate to="/dashboard" replace />;
  return isPhoneLayout ? <RefundsPhone /> : <AllClientsRefundsDesktop />;
};

export default AllClientsRefundsPage;
