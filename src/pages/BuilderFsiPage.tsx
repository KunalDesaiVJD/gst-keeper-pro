import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useBuilderEmbedded, useBuilderProjectId } from '@/contexts/BuilderWorkspaceContext';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { BuilderSectionHeader } from '@/components/builder/BuilderSectionHeader';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/gstr9/badge';
import { Note, SectionCard } from '@/components/gstr9/ui';
import { InfoBanner, KpiStrip, TableCard } from '@/components/page';
import { WS_BTN, WS_PAGE, WS_TABLE, WS_TABLE_WRAP, WS_TD, WS_TH, WS_TR } from '@/components/workspace/theme';
import { cn } from '@/lib/utils';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { toast } from 'sonner';
import {
  ArrowLeft, Loader2, Landmark, Send, Mail, CheckCircle2, ShieldCheck,
  Paperclip, ChevronDown, ChevronUp,
} from 'lucide-react';
import { formatINR, formatSqM } from '@/utils/builderRates';
import {
  FSI_RCM_RATE_PCT, FSI_STATUS_LABEL, consentProgress,
  type FsiStatus, type FsiTreatment,
} from '@/utils/builderFsi';
import { prettyPeriodLabel } from '@/utils/builderLedger';
import {
  approveFsiConsent, postFsiWorking, prepareFsiWorking, recordFsiConfirmation,
  requestFsiConsent, saveFsiWorking, type PreparedFsi,
} from '@/lib/builderFsiData';
import { fetchBuilderSettings } from '@/lib/builderSettings';
import { noteLiveUpdate, useLiveChanges, whoChanged } from '@/lib/live/useLive';
import { changedElsewhereMsg, sameValue, useLiveForm, useQuietLoad } from '@/lib/liveForm';
import { ChangedElsewhere } from '@/components/live/ChangedElsewhere';
import { BRAND } from '@/lib/firmBrand';
import { useDevice } from '@/lib/device';
import { BuilderFsiPhone } from '@/components/phone/views/builder/BuilderPhoneWork';

interface ProjectRow {
  id: string; client_id: string; name: string;
  fsi_treatment: 'PAY' | 'IGNORE' | null;
}
interface EventRow {
  id: string; bu_date: string; bu_ref_no: string | null;
  posting_period: string; status: string;
}
interface WorkingRow {
  id: string; bu_event_id: string; period_month: string;
  tdr_fsi_total_value: number; allocated_value: number;
  event_carpet_sqm: number; project_carpet_sqm: number;
  residential_carpet_sqm: number; commercial_carpet_sqm: number;
  unbooked_residential_carpet_sqm: number; unbooked_residential_value: number;
  residential_portion: number; residential_rcm_uncapped: number;
  cap_amount: number; cap_applied: boolean; residential_rcm: number;
  commercial_portion: number; commercial_rcm: number;
  total_rcm: number; cgst: number; sgst: number;
  treatment: FsiTreatment; status: FsiStatus; notes: string | null;
}
interface ConsentRow {
  fsi_working_id: string; email_sent_at: string | null;
  confirmation_received_at: string | null; approved_at: string | null;
  confirmation_document_url: string | null; notes: string | null;
  fsi_value_at_request: number; rcm_at_request: number;
}

/** The prepare window's own fields, as a saved working gives them. */
interface FsiForm { fsiValue: string; treatment: FsiTreatment; notes: string }
const fsiFormOf = (w: Pick<WorkingRow, 'tdr_fsi_total_value' | 'treatment' | 'notes'> | null | undefined, fallback: FsiTreatment): FsiForm => ({
  fsiValue: w ? String(w.tdr_fsi_total_value) : '', treatment: w?.treatment || fallback, notes: w?.notes || '',
});
const FSI_FIELD: Record<keyof FsiForm, string> = { fsiValue: 'value', treatment: 'treatment', notes: 'notes' };

const fmtWhen = (iso: string | null): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
};

const BuilderFsiPageDesktop: React.FC = () => {
  const projectId = useBuilderProjectId();
  const embedded = useBuilderEmbedded();
  const navigate = useNavigate();
  const { canPostBuEvent, canApproveFsiConsent, user } = useAuth();

  const [project, setProject] = useState<ProjectRow | null>(null);
  const [events, setEvents] = useState<EventRow[]>([]);
  // Events whose every unit was taxed at its own dastavej (one unit each, the
  // deed came first): listed compactly apart from the BU events, with their unit.
  const [deedUnit, setDeedUnit] = useState<Record<string, string>>({});
  const [showDeeds, setShowDeeds] = useState(false);
  const [workings, setWorkings] = useState<Record<string, WorkingRow>>({});
  const [consents, setConsents] = useState<Record<string, ConsentRow>>({});
  const [defaultTreatment, setDefaultTreatment] = useState<FsiTreatment>('PAY');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);

  const [dialog, setDialog] = useState<EventRow | null>(null);
  const [fsiValue, setFsiValue] = useState('');
  const [treatment, setTreatment] = useState<FsiTreatment>('PAY');
  const [notes, setNotes] = useState('');
  const [preview, setPreview] = useState<PreparedFsi | null>(null);
  const [isPreparing, setIsPreparing] = useState(false);

  const [confirmDialog, setConfirmDialog] = useState<WorkingRow | null>(null);
  const [docUrl, setDocUrl] = useState('');
  const [confirmNotes, setConfirmNotes] = useState('');

  const form = useMemo<FsiForm>(() => ({ fsiValue, treatment, notes }), [fsiValue, treatment, notes]);
  const setForm = (f: FsiForm) => { setFsiValue(f.fsiValue); setTreatment(f.treatment); setNotes(f.notes); };
  const fsiForm = useLiveForm<FsiForm>(form, setForm);
  const whoSaved = useRef<string | null>(null);

  const canPost = canPostBuEvent();
  const canApprove = canApproveFsiConsent();

  // `quiet`: another person's change. No spinner; a failed read is thrown so it
  // is tried again. True when it brought anything new for this project.
  const begin = useQuietLoad();
  const load = useCallback(async (quiet = false): Promise<boolean> => {
    if (!projectId) return false;
    const q = begin({
      setConsents, setDeedUnit, setDefaultTreatment, setEvents,
      setProject, setWorkings,
    }, quiet);
    const { S } = q;
    if (!quiet) setIsLoading(true);
    const read = async () => {
      const { data: proj, error } = await supabase
        .from('builder_projects').select('*').eq('id', projectId).maybeSingle();
      if (error) throw error;
      if (!proj) { toast.error(quiet ? 'This project was deleted by someone else' : 'Project not found'); navigate('/builder-projects'); return; }
      const p = proj as unknown as ProjectRow;
      S.setProject(p);

      const s = await fetchBuilderSettings(p.client_id, true);
      S.setDefaultTreatment((p.fsi_treatment || s.default_fsi_treatment) as FsiTreatment);

      // Only POSTED BU events have a settled booked-vs-unbooked split, which is
      // what the exemption turns on.
      const { data: evt, error: evtErr } = await supabase
        .from('builder_bu_events').select('*')
        .eq('project_id', projectId).eq('status', 'POSTED')
        .order('bu_date', { ascending: false });
      if (evtErr) throw evtErr;
      const eventRows = (evt || []) as unknown as EventRow[];
      S.setEvents(eventRows);
      if (eventRows.length) {
        const { data: eus, error: eusErr } = await supabase.from('builder_bu_event_units')
          .select('bu_event_id, cut_off_source, unit:builder_units(unit_no)').in('bu_event_id', eventRows.map((e) => e.id));
        if (eusErr) throw eusErr;
        const byEv = new Map<string, { src: string; unitNo: string }[]>();
        ((eus || []) as unknown as { bu_event_id: string; cut_off_source: string; unit: { unit_no: string } | null }[])
          .forEach((r) => {
            const l = byEv.get(r.bu_event_id) || [];
            l.push({ src: r.cut_off_source, unitNo: r.unit?.unit_no || '' });
            byEv.set(r.bu_event_id, l);
          });
        const dmap: Record<string, string> = {};
        byEv.forEach((l, id) => {
          if (l.length && l.every((x) => x.src === 'DASTAVEJ')) dmap[id] = l.map((x) => x.unitNo).join(', ');
        });
        S.setDeedUnit(dmap);
      } else S.setDeedUnit({});

      if (eventRows.length) {
        const { data: wk, error: wkErr } = await supabase
          .from('builder_fsi_workings').select('*')
          .in('bu_event_id', eventRows.map((e) => e.id));
        if (wkErr) throw wkErr;
        const wmap: Record<string, WorkingRow> = {};
        ((wk || []) as unknown as WorkingRow[]).forEach((w) => { wmap[w.bu_event_id] = w; });
        S.setWorkings(wmap);

        const ids = Object.values(wmap).map((w) => w.id);
        if (ids.length) {
          const { data: cs, error: csErr } = await supabase
            .from('builder_fsi_consents').select('*').in('fsi_working_id', ids);
          if (csErr) throw csErr;
          const cmap: Record<string, ConsentRow> = {};
          ((cs || []) as unknown as ConsentRow[]).forEach((c) => { cmap[c.fsi_working_id] = c; });
          S.setConsents(cmap);
        } else S.setConsents({});
      } else { S.setWorkings({}); S.setConsents({}); }
    };
    try {
      await read();
      return q.done();
    } catch (e) {
      if (quiet) throw e;
      toast.error(`Could not load: ${(e as Error).message}`);
      return false;
    } finally {
      if (q.isCurrent()) setIsLoading(false);
    }
  }, [projectId, navigate, begin]);

  useEffect(() => { void load(); }, [load]);

  const openDialog = (ev: EventRow) => {
    const f = fsiFormOf(workings[ev.id], defaultTreatment);
    setDialog(ev);
    setForm(f);
    fsiForm.loaded(f);
    setPreview(null);
  };

  const runPreview = useCallback(async () => {
    if (!dialog || !projectId) return;
    const val = parseFloat(fsiValue) || 0;
    setIsPreparing(true);
    try {
      setPreview(await prepareFsiWorking({
        buEventId: dialog.id, projectId, tdrFsiTotalValue: val,
      }));
    } catch (e) {
      toast.error(`Could not prepare: ${(e as Error).message}`);
    } finally {
      setIsPreparing(false);
    }
  }, [dialog, projectId, fsiValue]);

  useEffect(() => { if (dialog) void runPreview(); }, [dialog, runPreview]);

  // Someone else saved this event's working while the window is open: what is
  // typed here stays, the rest follows, and a real clash asks.
  useEffect(() => {
    if (dialog) fsiForm.arrived(fsiFormOf(workings[dialog.id], defaultTreatment), whoSaved.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workings]);
  useLiveChanges([
    'builder_projects', 'builder_client_settings', 'builder_units', 'builder_bu_events', 'builder_bu_event_units', 'builder_fsi_workings', 'builder_fsi_consents',
  ], { clientId: project?.client_id, enabled: !!projectId, minGapMs: 3000 }, async (e) => {
    whoSaved.current = whoChanged(e.changes);
    if (!(await load(true))) return;
    if (dialog) void runPreview();
    noteLiveUpdate(e, 'TDR / FSI working');
  });

  const handleSave = async () => {
    if (!dialog || !preview || !projectId) return;
    if (fsiForm.clash) { toast.error('Someone else saved this working meanwhile. Choose which figures to keep first.'); return; }
    setIsSaving(true);
    try {
      // The save writes the whole working: it goes on top of what is stored
      // now, and only with the figures this window shows.
      const { data: now, error } = await supabase.from('builder_fsi_workings')
        .select('tdr_fsi_total_value, treatment, notes, status').eq('bu_event_id', dialog.id).maybeSingle();
      if (error) throw error;
      const stored = now as unknown as Pick<WorkingRow, 'tdr_fsi_total_value' | 'treatment' | 'notes' | 'status'> | null;
      const send = fsiForm.mergeNow(fsiFormOf(stored, defaultTreatment));
      if (!send) { toast.error('Nothing was saved: someone else saved this working meanwhile. Choose which figures to keep.'); return; }
      if ((stored?.status ?? null) !== (workings[dialog.id]?.status ?? null)) {
        await load(true);
        toast.error('Nothing was saved: this working was committed or changed by someone else meanwhile. Check it and save again.');
        return;
      }
      const value = parseFloat(send.fsiValue) || 0;
      const prepared = await prepareFsiWorking({ buEventId: dialog.id, projectId, tdrFsiTotalValue: value });
      if (!prepared || !sameValue(prepared, preview)) {
        setPreview(prepared);
        toast.error('Nothing was saved: the figures changed since this window worked them out. The latest are shown now; check them and save again.');
        return;
      }
      await saveFsiWorking({
        projectId,
        buEventId: dialog.id,
        prepared,
        tdrFsiTotalValue: value,
        treatment: send.treatment,
        notes: send.notes.trim() || null,
        userId: user?.id ?? null,
      });
      toast.success('FSI working saved — commit it when you are satisfied');
      setDialog(null);
      await load();
    } catch (e) {
      toast.error(`Could not save: ${(e as Error).message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleCommit = async (w: WorkingRow) => {
    const msg = w.treatment === 'PAY'
      ? `Post ${formatINR(w.total_rcm)} to 3B Table 3.1(d) for ${prettyPeriodLabel(w.period_month)}? `
        + 'It is payable in cash and the credit is not available under the 1%/5% scheme.'
      : `Hold back ${formatINR(w.total_rcm)} for ${prettyPeriodLabel(w.period_month)}? `
        + "The period will not file until the client's written instruction is on record and a "
        + 'GST Manager has approved it.';
    if (!window.confirm(msg)) return;
    setIsSaving(true);
    try {
      if (!(await postFsiWorking({ workingId: w.id, treatment: w.treatment, userId: user?.id ?? null, shown: w }))) {
        await load(true);
        toast.error(changedElsewhereMsg('this working'));
        return;
      }
      toast.success(w.treatment === 'PAY' ? 'Posted to Table 3.1(d)' : 'Held back — consent now required');
      await load();
    } catch (e) {
      toast.error(`Could not commit: ${(e as Error).message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleRequestConsent = async (w: WorkingRow, ev: EventRow) => {
    if (!project) return;
    setIsSaving(true);
    try {
      // The letter carries the figures shown, and a request takes back any
      // earlier answer: refused when either changed since.
      if (await load(true)) {
        toast.error('Nothing was sent: this project was changed by someone else a moment ago. The latest is shown now; check it and send again.');
        return;
      }
      const res = await requestFsiConsent({
        workingId: w.id,
        clientId: project.client_id,
        projectId: project.id,
        projectName: project.name,
        periodMonth: w.period_month,
        buDate: ev.bu_date,
        fsiValue: w.allocated_value,
        rcmAmount: w.total_rcm,
        staffName: user?.firstName ?? null,
        userId: user?.id ?? null,
      });
      if (!res.ok) { toast.error(res.reason || 'Could not send.'); return; }
      toast.success(`Instruction request queued to the client from ${BRAND.email}`);
      await load();
    } catch (e) {
      toast.error(`Could not send: ${(e as Error).message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleRecordConfirmation = async () => {
    if (!confirmDialog) return;
    setIsSaving(true);
    try {
      const shown = consents[confirmDialog.id];
      // Someone else recorded it while this window was open: theirs is not replaced.
      const ok = !!shown && !shown.confirmation_received_at && await recordFsiConfirmation({
        workingId: confirmDialog.id,
        documentUrl: docUrl.trim() || null,
        notes: confirmNotes.trim() || null,
        userId: user?.id ?? null,
        shown,
      });
      if (!ok) {
        await load(true);
        toast.error('Nothing was saved: this confirmation was recorded or the request was sent again by someone else meanwhile. Close this window to see it.');
        return;
      }
      toast.success('Confirmation recorded — awaiting GST Manager approval');
      setConfirmDialog(null);
      setDocUrl(''); setConfirmNotes('');
      await load();
    } catch (e) {
      toast.error(`Could not record: ${(e as Error).message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleApprove = async (w: WorkingRow) => {
    if (!window.confirm(
      "Approve the client's instruction not to discharge this liability? "
      + 'This releases the period for filing.',
    )) return;
    setIsSaving(true);
    try {
      const shown = consents[w.id];
      if (!shown || !(await approveFsiConsent({ workingId: w.id, userId: user?.id ?? null, shown }))) {
        await load(true);
        toast.error("Nothing was approved: the client's confirmation was changed by someone else meanwhile. The latest is shown now.");
        return;
      }
      toast.success('Approved — the period is released for filing');
      await load();
    } catch (e) {
      toast.error(`Could not approve: ${(e as Error).message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const blockedCount = useMemo(
    () => Object.values(workings).filter(
      (w) => w.treatment === 'IGNORE' && w.status === 'IGNORED' && w.total_rcm > 0
        && !consentProgress(consents[w.id]
          ? {
            emailSentAt: consents[w.id].email_sent_at,
            confirmationReceivedAt: consents[w.id].confirmation_received_at,
            approvedAt: consents[w.id].approved_at,
          } : null).complete,
    ).length,
    [workings, consents],
  );

  if (isLoading) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 px-4 py-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading FSI workings…
        </CardContent>
      </Card>
    );
  }
  if (!project) return null;

  return (
    <div className={WS_PAGE}>
      <BuilderSectionHeader
        compact
        embedded={embedded}
        title={embedded ? 'TDR / FSI' : `${project.name} — TDR / FSI`}
        subtitle="Reverse charge on development rights, crystallising at each BU date"
        icon={<Landmark />}
        actions={embedded ? undefined : (
          <Button variant="outline" size="sm" className={WS_BTN} onClick={() => navigate(`/builder-projects/${projectId}`)}>
            <ArrowLeft className="h-3.5 w-3.5" /> Project
          </Button>
        )}
      />

      <InfoBanner lead="Two legs.">
        <strong>Residential</strong> share of units <em>unbooked</em> at the cut-off: {FSI_RCM_RATE_PCT}%,
        capped at 1%/5% of those units&apos; value; units booked before the permission are exempt.{' '}
        <strong>Commercial</strong> share: {FSI_RCM_RATE_PCT}% in full, no exemption, no cap.{' '}
        <span className="text-muted-foreground">Both paid in cash through 3B Table 3.1(d); the credit is blocked under the 1%/5% scheme.</span>
      </InfoBanner>

      {blockedCount > 0 && (
        <InfoBanner
          tone="error"
          lead={`${blockedCount} FSI liability${blockedCount > 1 ? ' items are' : ' is'} being held back without a complete consent.`}
        >
          Those periods will not file until the client&apos;s written instruction is attached and a GST Manager has approved it.
        </InfoBanner>
      )}

      {events.length === 0 ? (
        <Card>
          <CardContent className="px-4 py-8 text-center text-sm text-muted-foreground">
            <Landmark className="mx-auto mb-2 h-6 w-6 opacity-40" />
            No posted BU events yet. The FSI liability crystallises on the BU date, so the event has to
            be posted before its working can be prepared.
          </CardContent>
        </Card>
      ) : (
        <>
        {(() => {
          const deedRows = events.filter((ev) => deedUnit[ev.id] !== undefined && !workings[ev.id]);
          if (!deedRows.length) return null;
          return (
            <TableCard
              title="Dastavej postings"
              count={deedRows.length}
              description="Units taxed at their own dastavej before the BU. Each is booked, so its unbooked share is nil; prepare a working only where the commercial leg applies."
              actions={(
                <Button variant="outline" size="sm" className={WS_BTN} onClick={() => setShowDeeds((v) => !v)} aria-expanded={showDeeds}>
                  {showDeeds ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  {showDeeds ? 'Hide' : 'Show'}
                </Button>
              )}
              bodyClassName={showDeeds ? undefined : 'hidden'}
            >
              {showDeeds && (
                <div className={cn(WS_TABLE_WRAP, 'max-h-[50vh]')}>
                  <table className={WS_TABLE}>
                    <thead>
                      <tr>
                        <th className={WS_TH}>Unit</th>
                        <th className={WS_TH}>Dastavej date</th>
                        <th className={WS_TH}>Posts to</th>
                        <th className={cn(WS_TH, 'w-36')} />
                      </tr>
                    </thead>
                    <tbody>
                      {deedRows.map((ev) => (
                        <tr className={WS_TR} key={ev.id}>
                          <td className={cn(WS_TD, 'font-medium')}>{deedUnit[ev.id]}</td>
                          <td className={WS_TD}>{ev.bu_date}</td>
                          <td className={WS_TD}>{prettyPeriodLabel(ev.posting_period)}</td>
                          <td className={cn(WS_TD, 'text-right')}>
                            {canPost && (
                              <Button variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => openDialog(ev)}>
                                Prepare working
                              </Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </TableCard>
          );
        })()}
        {events.filter((ev) => deedUnit[ev.id] === undefined || !!workings[ev.id]).map((ev) => {
          const w = workings[ev.id];
          const c = w ? consents[w.id] : undefined;
          const progress = consentProgress(c ? {
            emailSentAt: c.email_sent_at,
            confirmationReceivedAt: c.confirmation_received_at,
            approvedAt: c.approved_at,
          } : null);

          return (
            <SectionCard
              key={ev.id}
              title={(
                <span className="flex flex-wrap items-center gap-1.5">
                  BU dated {ev.bu_date}
                  {ev.bu_ref_no && <span className="font-normal text-muted-foreground">· {ev.bu_ref_no}</span>}
                  {w && (
                    <Badge
                      variant={w.status === 'POSTED' ? 'success' : w.status === 'IGNORED' ? 'warning' : 'secondary'}
                      className="text-[10px] font-medium"
                    >
                      {FSI_STATUS_LABEL[w.status]}
                    </Badge>
                  )}
                </span>
              )}
              description={(
                <>
                  Posts to {prettyPeriodLabel(ev.posting_period)}
                  {w && ` · FSI value ${formatINR(w.tdr_fsi_total_value)}`}
                </>
              )}
              actions={canPost ? (
                <>
                  <Button variant="outline" size="sm" className={WS_BTN} onClick={() => openDialog(ev)}>
                    {w ? 'Re-prepare' : 'Prepare working'}
                  </Button>
                  {w && w.status === 'DRAFT' && (
                    <Button size="sm" className={WS_BTN} onClick={() => handleCommit(w)} disabled={isSaving}>
                      <Send className="h-3.5 w-3.5" /> Commit
                    </Button>
                  )}
                </>
              ) : undefined}
            >
              {w && (
                <>
                  <KpiStrip
                    items={[
                      {
                        key: 'allocated', label: 'Allocated to this BU', value: formatINR(w.allocated_value),
                        hint: `${formatSqM(w.event_carpet_sqm)} of ${formatSqM(w.project_carpet_sqm)}`,
                      },
                      {
                        key: 'unbooked', label: 'Unbooked residential', value: formatSqM(w.unbooked_residential_carpet_sqm),
                        hint: formatINR(w.unbooked_residential_value),
                      },
                      {
                        key: 'residential', label: 'Residential RCM', value: formatINR(w.residential_rcm),
                        hint: w.cap_applied ? `capped from ${formatINR(w.residential_rcm_uncapped)}` : undefined,
                        tone: w.cap_applied ? 'warn' : 'neutral',
                      },
                      { key: 'commercial', label: 'Commercial RCM', value: formatINR(w.commercial_rcm), hint: 'no cap' },
                      {
                        key: 'total', label: 'Total → 3.1(d)', value: formatINR(w.total_rcm),
                        hint: `${formatINR(w.cgst)} + ${formatINR(w.sgst)}`,
                      },
                    ]}
                  />

                  {w.cap_applied && (
                    <InfoBanner tone="warn" lead="The statutory cap bites:">
                      {FSI_RCM_RATE_PCT}% on the attributable portion would be{' '}
                      {formatINR(w.residential_rcm_uncapped)}, but the liability is limited to{' '}
                      {formatINR(w.cap_amount)} — 1%/5% of the value of the unbooked residential units,
                      summed per unit at each one&apos;s own rate.
                    </InfoBanner>
                  )}

                  {/* ── Consent trail ─────────────────────────────────── */}
                  {w.treatment === 'IGNORE' && w.total_rcm > 0 && (
                    <div className="space-y-2 rounded-md border px-3 py-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs font-semibold">Client instruction</p>
                        <Badge variant={progress.complete ? 'success' : 'destructive'} className="text-[10px] font-medium">
                          {progress.complete ? 'Filing released' : `Blocked — ${progress.nextStep}`}
                        </Badge>
                      </div>

                      <div className="grid gap-2 text-xs sm:grid-cols-3">
                        <div className="flex items-start gap-1.5">
                          <Mail className={cn('mt-0.5 h-3.5 w-3.5', progress.emailSent ? 'text-success-strong' : 'text-muted-foreground')} />
                          <div>
                            <p className="text-[11px] text-muted-foreground">Request sent</p>
                            <p className="font-medium">{fmtWhen(c?.email_sent_at ?? null)}</p>
                          </div>
                        </div>
                        <div className="flex items-start gap-1.5">
                          <CheckCircle2 className={cn('mt-0.5 h-3.5 w-3.5', progress.confirmationReceived ? 'text-success-strong' : 'text-muted-foreground')} />
                          <div>
                            <p className="text-[11px] text-muted-foreground">Confirmation received</p>
                            <p className="font-medium">{fmtWhen(c?.confirmation_received_at ?? null)}</p>
                          </div>
                        </div>
                        <div className="flex items-start gap-1.5">
                          <ShieldCheck className={cn('mt-0.5 h-3.5 w-3.5', progress.approved ? 'text-success-strong' : 'text-muted-foreground')} />
                          <div>
                            <p className="text-[11px] text-muted-foreground">GST Manager approval</p>
                            <p className="font-medium">{fmtWhen(c?.approved_at ?? null)}</p>
                          </div>
                        </div>
                      </div>

                      {c?.confirmation_document_url && (
                        <p className="break-all text-[11px] text-muted-foreground">
                          <Paperclip className="mr-1 inline h-3 w-3" />
                          {c.confirmation_document_url}
                        </p>
                      )}

                      <div className="flex flex-wrap gap-2">
                        {canPost && !progress.emailSent && (
                          <Button size="sm" variant="outline" className={WS_BTN} onClick={() => handleRequestConsent(w, ev)} disabled={isSaving}>
                            <Mail className="h-3.5 w-3.5" /> Request instruction
                          </Button>
                        )}
                        {canPost && progress.emailSent && !progress.confirmationReceived && (
                          <>
                            <Button size="sm" variant="outline" className={WS_BTN} onClick={() => setConfirmDialog(w)}>
                              <CheckCircle2 className="h-3.5 w-3.5" /> Record confirmation
                            </Button>
                            <Button size="sm" variant="ghost" className={WS_BTN} onClick={() => handleRequestConsent(w, ev)} disabled={isSaving}>
                              Resend
                            </Button>
                          </>
                        )}
                        {progress.confirmationReceived && !progress.approved && (
                          canApprove ? (
                            <Button size="sm" className={WS_BTN} onClick={() => handleApprove(w)} disabled={isSaving}>
                              <ShieldCheck className="h-3.5 w-3.5" /> Approve
                            </Button>
                          ) : (
                            <p className="self-center text-xs text-muted-foreground">
                              Only a GST Manager or Firm Admin can approve this.
                            </p>
                          )
                        )}
                      </div>
                    </div>
                  )}
                </>
              )}
            </SectionCard>
          );
        })}
        </>
      )}

      {/* ── Prepare dialog ───────────────────────────────────────────────── */}
      <Dialog open={!!dialog} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>FSI working — BU dated {dialog?.bu_date}</DialogTitle>
            <DialogDescription>
              Enter the whole project's development-rights cost; this BU event takes its share by carpet
              area. Booked-versus-unbooked is read from the event's own working, frozen at the cut-off.
            </DialogDescription>
          </DialogHeader>

          <ChangedElsewhere clash={fsiForm.clash} what="This working" fieldName={(k) => FSI_FIELD[k]} onLatest={fsiForm.takeLatest} onKeep={fsiForm.keepMine} />

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="f-val">TDR / FSI value for the project</Label>
              <Input
                id="f-val" type="number" step="0.01" value={fsiValue}
                onChange={(e) => setFsiValue(e.target.value)}
                onBlur={() => void runPreview()}
              />
            </div>
            <div>
              <Label>Treatment</Label>
              <Select value={treatment} onValueChange={(v) => setTreatment(v as FsiTreatment)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="PAY">Pay the reverse charge</SelectItem>
                  <SelectItem value="IGNORE">Hold back — client instruction</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="f-notes">Notes</Label>
              <Input id="f-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          </div>

          {treatment === 'IGNORE' && (
            <Note tone="warn">
              Holding this back blocks the period from filing until the client's written instruction is
              on record and a GST Manager has approved it. The position is the client's, and the file
              has to show that.
            </Note>
          )}

          <div className="rounded-lg border p-3 bg-muted/30">
            {isPreparing ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Computing…
              </div>
            ) : !preview ? (
              <p className="text-sm text-muted-foreground">Enter a value to see the working.</p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableBody>
                    <TableRow>
                      <TableCell className="text-sm">Allocated to this BU (by carpet area)</TableCell>
                      <TableCell className="text-right text-sm font-medium">
                        {formatINR(preview.working.allocatedValue)}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="text-sm">Portion — unbooked residential</TableCell>
                      <TableCell className="text-right text-sm">
                        {formatINR(preview.working.residentialPortion)}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="text-sm pl-6 text-muted-foreground">
                        at {FSI_RCM_RATE_PCT}%
                      </TableCell>
                      <TableCell className="text-right text-sm">
                        {formatINR(preview.working.residentialRcmUncapped)}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="text-sm pl-6 text-muted-foreground">
                        cap — 1%/5% of unbooked residential value
                      </TableCell>
                      <TableCell className="text-right text-sm">
                        {formatINR(preview.working.capAmount)}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="text-sm font-medium">Residential RCM</TableCell>
                      <TableCell className="text-right text-sm font-medium">
                        {formatINR(preview.working.residentialRcm)}
                        {preview.working.capApplied && (
                          <span className="block text-xs text-amber-700">cap applied</span>
                        )}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="text-sm">
                        Portion — commercial, at {FSI_RCM_RATE_PCT}% uncapped
                      </TableCell>
                      <TableCell className="text-right text-sm">
                        {formatINR(preview.working.commercialRcm)}
                      </TableCell>
                    </TableRow>
                    <TableRow className="bg-muted/50">
                      <TableCell className="font-semibold">Total → 3B Table 3.1(d)</TableCell>
                      <TableCell className="text-right font-semibold">
                        {formatINR(preview.working.totalRcm)}
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
            <Button onClick={handleSave} disabled={isSaving || isPreparing || !preview}>
              {isSaving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Save working
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Confirmation dialog ──────────────────────────────────────────── */}
      <Dialog open={!!confirmDialog} onOpenChange={(o) => !o && setConfirmDialog(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Record the client's confirmation</DialogTitle>
            <DialogDescription>
              Attach their written instruction. A GST Manager still has to approve it before the period
              will file.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div>
              <Label htmlFor="c-doc">Link to the confirmation</Label>
              <Input
                id="c-doc" value={docUrl} placeholder="Link to the email or scanned letter"
                onChange={(e) => setDocUrl(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="c-notes">Notes</Label>
              <Input id="c-notes" value={confirmNotes} onChange={(e) => setConfirmNotes(e.target.value)} />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmDialog(null)}>Cancel</Button>
            <Button onClick={handleRecordConfirmation} disabled={isSaving}>
              {isSaving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Record
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

/** Below 768 px the phone view (phone app, phase 4); the desktop page otherwise. */
const BuilderFsiPage: React.FC = () => {
  const { isPhoneLayout } = useDevice();
  const { projectId } = useParams<{ projectId: string }>();
  if (isPhoneLayout && projectId) return <BuilderFsiPhone projectId={projectId} />;
  return <BuilderFsiPageDesktop />;
};

export default BuilderFsiPage;
