import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { noteLiveUpdate, useLiveChanges } from '@/lib/live/useLive';
import { guardedUpdate, sameValue, useQuietLoad } from '@/lib/liveForm';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useClient } from '@/contexts/ClientContext';
import { BuilderSectionHeader } from '@/components/builder/BuilderSectionHeader';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/gstr9/badge';
import { Note } from '@/components/gstr9/ui';
import { ContextBar, KpiStrip, TableCard } from '@/components/page';
import {
  WS_CONTROL, WS_FILTER_LABEL, WS_PAGE, WS_TABLE, WS_TABLE_WRAP, WS_TD, WS_TD_NUM, WS_TH, WS_TR,
} from '@/components/workspace/theme';
import { cn } from '@/lib/utils';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SearchableSelect } from '@/components/ui/searchable-select';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { toast } from 'sonner';
import { FileSignature, Loader2, Pencil, CheckCircle2, Percent } from 'lucide-react';
import { formatINR, type BuilderRateCode } from '@/utils/builderRates';
import {
  autoPostDastavejDifferential, clearDastavejDate, syncClosedUnitPostings, markLateDiscoveryInterestPaid, previewLateDiscoveryInterest,
  saveLateDiscoveryInterest,
} from '@/lib/builderBuPosting';
import type { LateDiscoveryInterest } from '@/utils/builderBuEvent';
import { prettyPeriodLabel } from '@/utils/builderLedger';

interface RecoRow {
  unit_id: string;
  project_id: string;
  project_name: string;
  unit_no: string;
  unit_type: string;
  unit_status: string;
  dastavej_date: string | null;
  dastavej_value: number | null;
  opening_agreement_value: number;
  value_taxed: number;
  bu_event_id: string | null;
  bu_date: string | null;
  booked_at_cutoff: boolean | null;
  variance: number | null;
  cut_off_source: string | null;
}

/** The unit's posting, from the event that closed it. */
interface PostedLeg {
  eventId: string;
  postingPeriod: string;
  status: string;
  cutOffSource: string;
  valueTaxedOn: number;
  taxedBefore: number;
  taxedNow: number;
  gstNow: number;
  excessAdvance: number;
}

interface PendingUnit {
  id: string;
  unit_no: string;
  project_id: string;
  dastavej_date: string | null;
  dastavej_value: number | null;
}

type Action =
  | { kind: 'NONE'; label: string; tone: 'ok' }
  | { kind: 'AUTO_TAXED'; label: string; tone: 'info' }
  | { kind: 'SCHEDULE_III'; label: string; tone: 'muted' }
  | { kind: 'SUPPLEMENTARY'; label: string; tone: 'warn' }
  | { kind: 'CREDIT_NOTE'; label: string; tone: 'warn' }
  | { kind: 'PENDING'; label: string; tone: 'muted' };

/**
 * What a variance calls for.
 *
 * Registration is not itself a taxable event under the firm's model — by the
 * time the deed is executed the unit is normally already fully taxed through
 * ordinary advances. Where that wasn't true, saving the date posts the
 * shortfall automatically (`autoPostDastavejDifferential`) — AUTO_TAXED is
 * that case made visible, so a receipt on this unit afterward reads as a
 * plain collection, not a fresh advance, and nobody has to wonder why it
 * didn't add tax.
 */
const resolveAction = (r: RecoRow): Action => {
  // Unbooked at its cut-off: Schedule III para 5, sale of a building after
  // completion is not a supply. The deed carries no GST and is omitted entirely.
  if (r.bu_event_id && r.booked_at_cutoff === false) {
    return { kind: 'SCHEDULE_III', label: 'Schedule III — no GST, omitted from returns', tone: 'muted' };
  }
  if (r.dastavej_value === null || r.dastavej_value === undefined) {
    return { kind: 'PENDING', label: 'Deed value not captured', tone: 'muted' };
  }
  const v = Number(r.variance) || 0;
  const autoTaxed = !!r.bu_event_id && r.cut_off_source === 'DASTAVEJ';
  if (Math.abs(v) <= 1) {
    return autoTaxed
      ? { kind: 'AUTO_TAXED', label: 'Taxed in full at registration — posted automatically, not owed again', tone: 'info' }
      : { kind: 'NONE', label: 'Reconciled', tone: 'ok' };
  }
  if (v > 0) {
    return {
      kind: 'SUPPLEMENTARY',
      label: 'Deed exceeds value taxed — supplementary invoice',
      tone: 'warn',
    };
  }
  return { kind: 'CREDIT_NOTE', label: 'Deed below value taxed — credit note, check the window', tone: 'warn' };
};

/** The status in a word or two; the full sentence is the badge's tooltip. */
const SHORT_LABEL: Record<Action['kind'], string> = {
  NONE: 'Reconciled',
  AUTO_TAXED: 'Taxed at the deed',
  SCHEDULE_III: 'Schedule III',
  SUPPLEMENTARY: 'Supplementary due',
  CREDIT_NOTE: 'Excess over deed',
  PENDING: 'Value missing',
};

const today = () => new Date().toISOString().slice(0, 10);

const TONE_VARIANT: Record<Action['tone'], 'success' | 'info' | 'warning' | 'outline'> = {
  ok: 'success',
  info: 'info',
  warn: 'warning',
  muted: 'outline',
};

interface Props {
  /** Jump straight into recording the deed for one unit, instead of the full register. */
  focusUnit?: { id: string; unit_no: string; dastavej_date: string | null; dastavej_value: number | null };
  focusProjectId?: string;
  /**
   * BU Working's Dastavej section (the firm, 18 Nov 2026): no header or
   * client / project filter (the workspace sets them), amount cards, one
   * table of every unit with a deed and its posting; a row opens its event.
   */
  section?: boolean;
  onOpenEvent?: (eventId: string) => void;
}

const BuilderDastavejPage: React.FC<Props> = ({ focusUnit, focusProjectId, section = false, onOpenEvent }) => {
  const { canManageBuilderUnits, user } = useAuth();
  const { selectedClientId, setSelectedClientId } = useClient();

  const [clients, setClients] = useState<{ id: string; name: string; gstin: string | null }[]>([]);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [projectFilter, setProjectFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<RecoRow[]>([]);
  const [legs, setLegs] = useState<Record<string, PostedLeg>>({});
  // Units waiting in a prepared BU event (the BU came before the deed): the BU's date.
  const [inPreparedBu, setInPreparedBu] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<PendingUnit[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isClearing, setIsClearing] = useState(false);

  const [dialog, setDialog] = useState(false);
  const [editUnit, setEditUnit] = useState<{ id: string; unit_no: string; loaded: { dastavej_date: string | null; dastavej_value: number | null } } | null>(null);
  const [form, setForm] = useState({ dastavej_date: '', dastavej_value: '' });

  const [interestUnit, setInterestUnit] = useState<{ id: string; unit_no: string; dastavej_date: string; project_id: string } | null>(null);
  const [interestPreview, setInterestPreview] = useState<(LateDiscoveryInterest & { rateCode: BuilderRateCode; cutOffPeriod: string; bookedAtCutOff: boolean }) | null>(null);
  const [interestLoading, setInterestLoading] = useState(false);
  const [interestSavedId, setInterestSavedId] = useState<string | null>(null);
  const [interestArn, setInterestArn] = useState('');
  const [interestPaidDate, setInterestPaidDate] = useState('');

  const canEdit = canManageBuilderUnits();

  useEffect(() => {
    (async () => {
      const { data } = await supabase
        .from('clients').select('id, name, gstin')
        .eq('regular_sub_type', 'Builder').order('name');
      setClients((data || []) as { id: string; name: string; gstin: string | null }[]);
    })();
  }, []);

  const readProjects = useCallback(async (clientId: string) => {
    const { data, error } = await supabase
      .from('builder_projects').select('id, name').eq('client_id', clientId).order('name');
    if (error) throw error;
    return (data || []) as { id: string; name: string }[];
  }, []);
  const clientRef = useRef(selectedClientId);
  clientRef.current = selectedClientId;
  // A project added or renamed by someone else: the picker follows, the choice stays.
  useLiveChanges(['builder_projects'], { clientId: selectedClientId || undefined, enabled: !!selectedClientId }, async () => {
    const rows = await readProjects(selectedClientId);
    if (clientRef.current === selectedClientId) setProjects((was) => (sameValue(was, rows) ? was : rows));
  });
  useEffect(() => {
    if (!selectedClientId) { setProjects([]); return; }
    let live = true;
    (async () => {
      const { data } = await supabase
        .from('builder_projects').select('id, name').eq('client_id', selectedClientId).order('name');
      if (!live) return;
      setProjects((data || []) as { id: string; name: string }[]);
      setProjectFilter('ALL');
    })();
    return () => { live = false; };
  }, [selectedClientId]);

  // `quiet`: another person's change. No spinner; a failed read is thrown so it
  // is tried again. True when it brought anything new.
  const begin = useQuietLoad();
  const load = useCallback(async (quiet = false): Promise<boolean> => {
    const run = begin({
      setInPreparedBu, setLegs, setPending, setRows,
    }, quiet);
    const { S } = run;
    if (!selectedClientId) { S.setRows([]); S.setPending([]); return run.done(); }
    if (!quiet) setIsLoading(true);
    try {
      let q = supabase.from('builder_dastavej_reco').select('*').eq('client_id', selectedClientId);
      if (projectFilter !== 'ALL') q = q.eq('project_id', projectFilter);
      const { data, error } = await q;
      if (error) throw error;
      const recoRows = (data || []) as unknown as RecoRow[];
      S.setRows(recoRows);

      // Each unit's posting in the event that closed it.
      const posted = recoRows.filter((r) => r.bu_event_id);
      const lmap: Record<string, PostedLeg> = {};
      if (posted.length) {
        const { data: eus, error: euErr } = await supabase.from('builder_bu_event_units')
          .select('unit_id, bu_event_id, cut_off_source, agreement_value, value_taxed_upto_opening, differential_value, differential_cgst, differential_sgst, open_advance_before, invoiced_before, event:builder_bu_events(posting_period, status)')
          .in('unit_id', posted.map((r) => r.unit_id));
        if (euErr) throw euErr;
        ((eus || []) as unknown as {
          unit_id: string; bu_event_id: string; cut_off_source: string; agreement_value: number;
          value_taxed_upto_opening: number; differential_value: number; differential_cgst: number; differential_sgst: number;
          open_advance_before: number; invoiced_before: number; event: { posting_period: string; status: string } | null;
        }[]).forEach((e) => {
          const r = posted.find((x) => x.unit_id === e.unit_id);
          if (!r || r.bu_event_id !== e.bu_event_id) return;
          const n = (v: unknown) => Number(v) || 0;
          lmap[e.unit_id] = {
            eventId: e.bu_event_id,
            postingPeriod: e.event?.posting_period || '',
            status: e.event?.status || '',
            cutOffSource: e.cut_off_source,
            valueTaxedOn: n(e.agreement_value),
            taxedBefore: n(e.value_taxed_upto_opening),
            taxedNow: n(e.differential_value),
            gstNow: n(e.differential_cgst) + n(e.differential_sgst),
            excessAdvance: Math.max(0, Math.round((n(e.open_advance_before) - (n(e.agreement_value) - n(e.invoiced_before))) * 100) / 100),
          };
        });
      }
      S.setLegs(lmap);
      const open = recoRows.filter((r) => !r.bu_event_id).map((r) => r.unit_id);
      const pmap: Record<string, string> = {};
      if (open.length) {
        const { data: pe, error: peErr } = await supabase.from('builder_bu_event_units')
          .select('unit_id, event:builder_bu_events!inner(bu_date, status)').in('unit_id', open).eq('event.status', 'PREPARED');
        if (peErr) throw peErr;
        ((pe || []) as unknown as { unit_id: string; event: { bu_date: string } | null }[])
          .forEach((x) => { if (x.event) pmap[x.unit_id] = x.event.bu_date; });
      }
      S.setInPreparedBu(pmap);

      // Units with no deed recorded at all, so one can be captured from here.
      const projectIds = projectFilter === 'ALL' ? projects.map((p) => p.id) : [projectFilter];
      if (projectIds.length) {
        const { data: units, error: uErr } = await supabase
          .from('builder_units')
          .select('id, unit_no, project_id, dastavej_date, dastavej_value')
          .in('project_id', projectIds)
          .is('dastavej_date', null)
          .order('unit_no');
        if (uErr) throw uErr;
        S.setPending((units || []) as unknown as PendingUnit[]);
      } else S.setPending([]);
      return run.done();
    } catch (e) {
      if (quiet) throw e;
      toast.error(`Could not load: ${(e as Error).message}`);
      return false;
    } finally {
      if (run.isCurrent()) setIsLoading(false);
    }
  }, [selectedClientId, projectFilter, projects, begin]);

  useEffect(() => { void load(); }, [load]);
  useLiveChanges([
    'builder_units', 'builder_unit_charges', 'builder_bu_events', 'builder_bu_event_units', 'builder_bookings', 'builder_receipts', 'builder_invoices',
    'builder_opening_balances', 'builder_credit_notes', 'builder_cancellations',
  ], { clientId: selectedClientId || undefined, enabled: !!selectedClientId, minGapMs: 4000 }, async (e) => {
    if (await load(true)) noteLiveUpdate(e, 'Dastavej register');
  });

  // A closed unit whose receipts changed after its posting is redone by
  // itself (no Redo button), then the register reloads.
  useEffect(() => {
    if (!section || !focusProjectId || !canEdit) return;
    void syncClosedUnitPostings({ projectId: focusProjectId, userId: user?.id ?? null })
      .then((done) => {
        if (done.length) {
          toast.info(`Posting brought up to date for ${done.join(', ')} (a receipt changed after it was posted).`);
          void load();
        }
      })
      .catch((e) => toast.error(`Could not bring a posting up to date: ${(e as Error).message}`));
  // Once per project opened, not on every reload.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, focusProjectId]);

  // Scope the project select once its options are in, rather than racing the
  // client-change effect above that resets it to "All projects".
  useEffect(() => {
    if (focusProjectId && projects.some((p) => p.id === focusProjectId)) {
      setProjectFilter(focusProjectId);
    }
  }, [projects, focusProjectId]);

  const handledFocusRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focusUnit || handledFocusRef.current === focusUnit.id) return;
    handledFocusRef.current = focusUnit.id;
    openEdit(focusUnit.id, focusUnit.unit_no, focusUnit.dastavej_date, focusUnit.dastavej_value);
  }, [focusUnit]);

  const openEdit = (unitId: string, unitNo: string, date: string | null, value: number | null) => {
    setEditUnit({ id: unitId, unit_no: unitNo, loaded: { dastavej_date: date, dastavej_value: value } });
    setForm({ dastavej_date: date || '', dastavej_value: value === null ? '' : String(value) });
    setDialog(true);
  };

  const openLateInterest = async (unitId: string, unitNo: string, dastavejDate: string, projectId: string) => {
    setInterestUnit({ id: unitId, unit_no: unitNo, dastavej_date: dastavejDate, project_id: projectId });
    setInterestPreview(null);
    setInterestSavedId(null);
    setInterestArn('');
    setInterestPaidDate(today());
    setInterestLoading(true);
    try {
      const result = await previewLateDiscoveryInterest({ unitId, dastavejDate });
      setInterestPreview(result);
    } catch (e) {
      toast.error(`Could not compute: ${(e as Error).message}`);
      setInterestUnit(null);
    } finally {
      setInterestLoading(false);
    }
  };

  const handleSaveInterest = async () => {
    if (!interestUnit || !interestPreview) return;
    setInterestLoading(true);
    try {
      const { id } = await saveLateDiscoveryInterest({
        unitId: interestUnit.id, projectId: interestUnit.project_id, dastavejDate: interestUnit.dastavej_date,
        preview: interestPreview, userId: user?.id ?? null,
      });
      setInterestSavedId(id);
      toast.success('Working paper saved');
    } catch (e) {
      toast.error(`Could not save: ${(e as Error).message}`);
    } finally {
      setInterestLoading(false);
    }
  };

  const handleMarkInterestPaid = async () => {
    if (!interestSavedId || !interestArn.trim() || !interestPaidDate) {
      toast.error('ARN and paid date are required');
      return;
    }
    setInterestLoading(true);
    try {
      await markLateDiscoveryInterestPaid({ id: interestSavedId, arn: interestArn.trim(), paidDate: interestPaidDate });
      toast.success('Marked as paid');
      setInterestUnit(null);
    } catch (e) {
      toast.error(`Could not mark paid: ${(e as Error).message}`);
    } finally {
      setInterestLoading(false);
    }
  };

  const handleSave = async () => {
    if (!editUnit) return;
    if (!form.dastavej_date) { toast.error('Dastavej date is required.'); return; }
    setIsSaving(true);
    try {
      // Written only while the unit still holds the deed this window opened with.
      const ok = await guardedUpdate('builder_units', { id: editUnit.id }, {
        dastavej_date: form.dastavej_date || null,
        dastavej_value: form.dastavej_value === '' ? null : parseFloat(form.dastavej_value),
      }, editUnit.loaded);
      if (!ok) {
        await load(true);
        toast.error(`Nothing was saved: the dastavej of unit ${editUnit.unit_no} was changed by someone else meanwhile. Close this window and open it again to see the latest.`);
        return;
      }

      // A date was actually set (not cleared) — the deed is a completed
      // transfer either way, so check whether it's still owed anything.
      if (form.dastavej_date) {
        try {
          const result = await autoPostDastavejDifferential({
            unitId: editUnit.id, dastavejDate: form.dastavej_date, userId: user?.id ?? null,
          });
          if (result.action === 'POSTED') {
            toast.success(
              `Dastavej saved — ${formatINR(result.differentialValue)} taxed at registration `
              + `(CGST ${formatINR(result.cgst)}, SGST ${formatINR(result.sgst)}), since it wasn't `
              + 'fully covered by advances yet.'
              + (result.deedPeriodFiled
                ? ` GSTR-1 for ${result.deedPeriodFiled} is already filed, so it is reported in the `
                  + `${result.postingPeriod} GSTR-1 as an amendment of ${result.deedPeriodFiled} `
                  + '(Table 10 and Table 11B(2)), dated the deed.'
                : ''),
            );
          } else if (result.action === 'SCHEDULE_III') {
            toast.info('Dastavej saved — this unit was unbooked at that date, recorded under Schedule III.');
          } else if (result.action === 'EXCLUDED') {
            toast.info(
              'Dastavej saved for the register — this unit is flagged closed before onboarding, so no '
              + 'automatic differential is computed for it.',
            );
          } else if (result.action === 'IN_BU') {
            toast.success(
              `Dastavej saved — the BU of ${result.buDate} came first, so this unit is taxed in that BU event `
              + '(its line there is now worked on the deed value); it is reported when the BU is posted.',
            );
          } else if (result.action === 'REWORKED') {
            toast.success(
              `Dastavej saved — the unit's posting in ${result.postingPeriod} is now worked on the deed value `
              + `(${formatINR(result.after)}, was ${formatINR(result.before)}).`,
            );
          } else if (result.action === 'FILED_KEPT') {
            toast.warning(
              `Dastavej saved — GSTR-1 for ${result.postingPeriod} is filed, so the posting is kept and the `
              + 'register flags the difference.',
            );
          } else if (result.action === 'ALREADY_TAXED') {
            toast.success('Dastavej saved — already fully taxed by advances, nothing further to post.');
          } else {
            toast.success('Dastavej details saved');
          }
        } catch (autoErr) {
          // The date is saved regardless; only the automatic differential
          // failed, and that's worth surfacing rather than swallowing.
          toast.error(`Dastavej saved, but the automatic differential failed: ${(autoErr as Error).message}`);
        }
      } else {
        toast.success('Dastavej details saved');
      }
      setDialog(false);
      await load();
    } catch (e) {
      toast.error(`Could not save: ${(e as Error).message}`);
    } finally {
      setIsSaving(false);
    }
  };

  /**
   * A wrong date/value entirely — not a date that should move, which is just
   * an overwrite via Save. See clearDastavejDate() for the guards: blocked
   * outright if the posted differential's period is already filed, or if the
   * event covers other units too; otherwise unposted and cleared in one step.
   */
  const handleClear = async () => {
    if (!editUnit) return;
    setIsClearing(true);
    try {
      await clearDastavejDate(editUnit.id);
      toast.success('Dastavej date cleared');
      setDialog(false);
      await load();
    } catch (e) {
      toast.error(`Could not clear: ${(e as Error).message}`);
    } finally {
      setIsClearing(false);
    }
  };

  const summary = useMemo(() => {
    const acc = { reconciled: 0, autoTaxed: 0, supplementary: 0, creditNote: 0, scheduleIII: 0, pending: 0 };
    rows.forEach((r) => {
      const a = resolveAction(r);
      if (a.kind === 'NONE') acc.reconciled += 1;
      else if (a.kind === 'AUTO_TAXED') acc.autoTaxed += 1;
      else if (a.kind === 'SUPPLEMENTARY') acc.supplementary += 1;
      else if (a.kind === 'CREDIT_NOTE') acc.creditNote += 1;
      else if (a.kind === 'SCHEDULE_III') acc.scheduleIII += 1;
      else acc.pending += 1;
    });
    return acc;
  }, [rows]);
  const amounts = useMemo(() => rows.reduce((a, r) => {
    const l = legs[r.unit_id];
    return {
      deed: a.deed + (Number(r.dastavej_value) || 0),
      taxed: a.taxed + (Number(r.value_taxed) || 0),
      gst: a.gst + (l && l.cutOffSource === 'DASTAVEJ' ? l.gstNow : 0),
      excess: a.excess + (l ? l.excessAdvance : 0),
    };
  }, { deed: 0, taxed: 0, gst: 0, excess: 0 }), [rows, legs]);

  const rowQuery = search.trim().toLowerCase();
  const shownRows = rowQuery
    ? rows.filter((r) => r.unit_no.toLowerCase().includes(rowQuery) || (!section && (r.project_name || '').toLowerCase().includes(rowQuery)))
    : rows;

  return (
    <div className={WS_PAGE}>
      {!section && <BuilderSectionHeader
        compact
        embedded
        title="Dastavej Reconciliation"
        subtitle="Registered deed value against the value actually offered to tax"
        icon={<FileSignature />}
      />}

      {!section && (
        <ContextBar
          pickers={(
            <>
              <label className="w-full min-w-0 space-y-0.5 sm:w-64">
                <span className={WS_FILTER_LABEL}>Builder client</span>
                <SearchableSelect
                  options={clients.map((c) => ({ value: c.id, label: c.name, sublabel: c.gstin || undefined }))}
                  value={selectedClientId || ''}
                  onValueChange={setSelectedClientId}
                  placeholder="Search builder client..."
                  searchPlaceholder="Type to search..."
                  emptyText="No builder clients found."
                  className={WS_CONTROL}
                />
              </label>
              <label className="w-full min-w-0 space-y-0.5 sm:w-56">
                <span className={WS_FILTER_LABEL}>Project</span>
                <Select value={projectFilter} onValueChange={setProjectFilter}>
                  <SelectTrigger className={WS_CONTROL} aria-label="Project"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All projects</SelectItem>
                    {projects.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </label>
            </>
          )}
        />
      )}

      {section && (
        <Note>
          The deed value prevails over the agreement value. A deed saved before the BU is taxed the moment it is
          saved; a deed on a unit already posted redoes that unit while its month is open. Units still without a
          deed are recorded from the Ledger (its Dastavej column and row menu).
        </Note>
      )}
      {!section && <Note>
        Registration usually creates no fresh GST — by the time the deed is executed the unit is normally
        already fully taxed through ordinary advances, and this page exists to catch variances. Where it
        isn't — the unit registered before advances caught up — saving the date taxes the shortfall
        automatically, right here, so nothing is left open until some future BU event. Where the deed is
        registered at a jantri value above the agreement value, GST still follows the actual transaction
        value u/s 15; the reconciliation just needs to be documented, because it is a standard audit query.
      </Note>}

      {isLoading && (
        <section className="flex items-center justify-center gap-2 rounded-xl border bg-card py-10 text-sm text-muted-foreground shadow-sm">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </section>
      )}

      {!isLoading && selectedClientId && (
        <>
          <KpiStrip
            items={[
              { key: 'units', label: 'Units with a deed', value: rows.length, hint: `${summary.autoTaxed} taxed at the deed · ${summary.reconciled} reconciled` },
              { key: 'deed', label: 'Deed value', value: formatINR(amounts.deed) },
              { key: 'taxed', label: 'Value taxed', value: formatINR(amounts.taxed), hint: 'Ledger, to date' },
              { key: 'gst', label: 'GST at the deed', value: formatINR(amounts.gst), hint: 'Deeds before the BU' },
              {
                key: 'excess', label: 'Excess advance', value: formatINR(amounts.excess),
                hint: 'Taxed beyond the deed: refund or credit', tone: amounts.excess > 0 ? 'warn' : 'neutral',
              },
              {
                key: 'attention',
                label: 'Needs attention',
                value: summary.supplementary + summary.creditNote + summary.pending,
                hint: `${summary.supplementary} supplementary · ${summary.creditNote} credit · ${summary.pending} value missing · ${summary.scheduleIII} Sch. III`,
                tone: summary.supplementary + summary.creditNote + summary.pending ? 'warn' : 'neutral',
              },
            ]}
          />

          <TableCard
            title="Units with a dastavej"
            count={rows.length}
            description="A unit unbooked at its BU cut-off falls under Schedule III: its later sale is not a supply, so the deed carries no GST and appears in no return."
            search={rows.length > 0 ? { value: search, onChange: setSearch, placeholder: section ? 'Unit number' : 'Unit or project', width: 220 } : undefined}
            bodyClassName="px-0 pb-0"
          >
            {rows.length === 0 ? (
              <p className="border-t px-4 py-4 text-sm text-muted-foreground">
                No units with dastavej details recorded yet.
              </p>
            ) : shownRows.length === 0 ? (
              <p className="border-t px-4 py-4 text-sm text-muted-foreground">No unit matches the search.</p>
            ) : (
              <div className={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
                <table className={WS_TABLE}>
                  <thead>
                    <tr>
                      {!section && <th className={WS_TH}>Project</th>}
                      <th className={cn(WS_TH, section && 'sticky left-0 z-20 bg-muted')}>Unit</th>
                      <th className={WS_TH}>Dastavej date</th>
                      <th className={cn(WS_TH, 'text-right')}>Deed value</th>
                      <th className={cn(WS_TH, 'text-right')}>Value taxed</th>
                      <th className={cn(WS_TH, 'text-right')}>Taxed before</th>
                      <th className={cn(WS_TH, 'text-right')}>Taxed now</th>
                      <th className={cn(WS_TH, 'text-right')}>GST now</th>
                      <th className={cn(WS_TH, 'text-right')}>Excess advance</th>
                      <th className={cn(WS_TH, 'text-right')}>Variance</th>
                      <th className={WS_TH}>Return</th>
                      <th className={WS_TH}>Status</th>
                      <th className={cn(WS_TH, 'w-16')}><span className="sr-only">Edit</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownRows.map((r) => {
                      const action = resolveAction(r);
                      const l = legs[r.unit_id];
                      return (
                        <tr
                          key={r.unit_id}
                          className={cn(WS_TR, l && onOpenEvent && 'cursor-pointer')}
                          onClick={l && onOpenEvent ? () => onOpenEvent(l.eventId) : undefined}
                          title={l && onOpenEvent ? 'Open the posting below (unpost, invoice and 11B legs)' : undefined}
                        >
                          {!section && <td className={cn(WS_TD, 'text-muted-foreground')}>{r.project_name}</td>}
                          <td className={cn(WS_TD, 'font-medium', section && 'sticky left-0 z-10 bg-card')}>
                            {r.unit_no}
                            <span className="block text-[11px] font-normal text-muted-foreground">{r.unit_type}</span>
                          </td>
                          <td className={cn(WS_TD, 'whitespace-nowrap')}>
                            {r.dastavej_date || '—'}
                            {r.bu_date && r.cut_off_source !== 'DASTAVEJ' && (
                              <span className="block text-[11px] text-muted-foreground">taxed at the BU of {r.bu_date}</span>
                            )}
                          </td>
                          <td className={WS_TD_NUM}>
                            {r.dastavej_value === null ? '—' : formatINR(r.dastavej_value)}
                          </td>
                          <td className={WS_TD_NUM}>{formatINR(r.value_taxed)}</td>
                          <td className={WS_TD_NUM}>{l ? formatINR(l.taxedBefore) : '—'}</td>
                          <td className={WS_TD_NUM}>{l ? formatINR(l.taxedNow) : '—'}</td>
                          <td className={WS_TD_NUM}>{l ? formatINR(l.gstNow) : '—'}</td>
                          <td className={cn(WS_TD_NUM, l && l.excessAdvance > 0 && 'font-medium text-warning-strong')}>
                            {l && l.excessAdvance > 0 ? formatINR(l.excessAdvance) : '—'}
                          </td>
                          <td className={cn(WS_TD_NUM, 'font-medium')}>
                            {r.variance === null ? '—' : formatINR(r.variance)}
                          </td>
                          <td className={cn(WS_TD, 'whitespace-nowrap')}>{l?.postingPeriod ? prettyPeriodLabel(l.postingPeriod) : '—'}</td>
                          <td className={WS_TD}>
                            {inPreparedBu[r.unit_id] ? (
                              <Badge variant="outline" className="whitespace-nowrap text-[10px] font-medium"
                                title={`The BU of ${inPreparedBu[r.unit_id]} came before the deed: taxed in that BU event, reported when it is posted`}>
                                In BU (prepared)
                              </Badge>
                            ) : (
                              <Badge variant={TONE_VARIANT[action.tone]} className="whitespace-nowrap text-[10px] font-medium" title={action.label}>
                                {SHORT_LABEL[action.kind]}
                              </Badge>
                            )}
                          </td>
                          <td className={cn(WS_TD, 'py-0.5')} onClick={(e) => e.stopPropagation()}>
                            <div className="flex items-center justify-end">
                              {canEdit && (
                                <Button
                                  variant="ghost" size="icon" className="h-7 w-7" title="Edit dastavej" aria-label={`Edit dastavej of ${r.unit_no}`}
                                  onClick={() => openEdit(r.unit_id, r.unit_no, r.dastavej_date, r.dastavej_value)}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </Button>
                              )}
                              {canEdit && r.dastavej_date && (
                                <Button
                                  variant="ghost" size="icon" className="h-7 w-7" title="Late-discovery interest" aria-label={`Late-discovery interest for ${r.unit_no}`}
                                  onClick={() => openLateInterest(r.unit_id, r.unit_no, r.dastavej_date!, r.project_id)}
                                >
                                  <Percent className="h-3.5 w-3.5" />
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </TableCard>

          {!section && pending.length > 0 && (
            <TableCard
              title="Awaiting registration"
              count={pending.length}
              description="Units with no deed recorded. A dastavej dated before the BU permission pulls that unit's cut-off earlier, so capture it before a BU event is prepared."
              bodyClassName="px-0 pb-0"
              footer={pending.length > 50 ? `Showing the first 50 of ${pending.length}.` : undefined}
            >
              <div className={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
                <table className={WS_TABLE}>
                  <thead>
                    <tr>
                      <th className={WS_TH}>Unit</th>
                      <th className={cn(WS_TH, 'w-12')}><span className="sr-only">Edit</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {pending.slice(0, 50).map((u) => (
                      <tr key={u.id} className={WS_TR}>
                        <td className={cn(WS_TD, 'font-medium')}>{u.unit_no}</td>
                        <td className={cn(WS_TD, 'py-0.5 text-right')}>
                          {canEdit && (
                            <Button
                              variant="ghost" size="icon" className="h-7 w-7" title="Record dastavej" aria-label={`Record dastavej for ${u.unit_no}`}
                              onClick={() => openEdit(u.id, u.unit_no, u.dastavej_date, u.dastavej_value)}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </TableCard>
          )}
        </>
      )}

      {!selectedClientId && !isLoading && (
        <section className="flex items-center justify-center gap-2 rounded-xl border bg-card py-10 text-sm text-muted-foreground shadow-sm">
          <FileSignature className="h-4 w-4 opacity-60" /> Select a builder client.
        </section>
      )}

      <Dialog open={dialog} onOpenChange={setDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Dastavej — unit {editUnit?.unit_no}</DialogTitle>
            <DialogDescription>
              The deed date is one half of the unit's BU cut-off: whichever of the BU date and this date
              is earlier.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div>
              <Label htmlFor="d-date">Dastavej date <span className="text-destructive">*</span></Label>
              <Input
                id="d-date" type="date" required value={form.dastavej_date}
                onChange={(e) => setForm({ ...form, dastavej_date: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="d-value">Deed value (excl. GST)</Label>
              <Input
                id="d-value" type="number" step="0.01" value={form.dastavej_value}
                onChange={(e) => setForm({ ...form, dastavej_value: e.target.value })}
              />
              <p className="text-xs text-muted-foreground mt-1">
                The consideration in the deed, not the jantri value.
              </p>
            </div>
          </div>

          <Note tone="warn">
            Saving a date on a unit not yet closed against any event checks it immediately: fully taxed
            already → nothing happens; a shortfall → it's posted right now, dated to this deed. Changing
            the date on a unit <strong>already</strong> covered by a posted event does not re-run that
            working — unpost it and prepare it again if the cut-off should move.
          </Note>

          <DialogFooter>
            {form.dastavej_date && (
              <Button
                variant="destructive" className="mr-auto"
                onClick={handleClear} disabled={isSaving || isClearing}
              >
                {isClearing && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Clear date
              </Button>
            )}
            <Button variant="outline" onClick={() => setDialog(false)}>Cancel</Button>
            <Button onClick={handleSave} disabled={isSaving || isClearing}>
              {isSaving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Late-discovery interest ─────────────────────────────────────── */}
      <Dialog open={!!interestUnit} onOpenChange={(o) => !o && setInterestUnit(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Late-discovery interest — unit {interestUnit?.unit_no}</DialogTitle>
            <DialogDescription>
              For a shortfall that sat unposted while the buyer kept paying normally — prices s.50
              interest on what was already collected and taxed as ordinary advances, instead of taxing
              it a second time as a fresh differential.
            </DialogDescription>
          </DialogHeader>

          {interestLoading && !interestPreview && (
            <div className="flex justify-center py-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
          )}

          {interestPreview && (
            <div className="space-y-4">
              {!interestPreview.bookedAtCutOff ? (
                <Note open>Unbooked at this cut-off — Schedule III, no GST involved.</Note>
              ) : interestPreview.shortfallValue <= 0 ? (
                <div className="flex items-start gap-2 rounded-md border border-success/40 bg-success/10 px-2.5 py-1.5 text-foreground">
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success-strong" />
                  <p className="text-xs">
                    No shortfall as of {interestPreview.cutOffPeriod} — advances before the cut-off already
                    covered the agreement value. Nothing to price here.
                  </p>
                </div>
              ) : (
                <>
                  <div className="rounded-lg border bg-muted/30 p-3 text-sm space-y-1">
                    <div className="flex justify-between">
                      <span>Shortfall as of {interestPreview.cutOffPeriod} (cut-off)</span>
                      <span className="font-medium">{formatINR(interestPreview.shortfallValue)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Recovered via later ordinary advances</span>
                      <span className="font-medium">{formatINR(interestPreview.totalAllocated)}</span>
                    </div>
                  </div>

                  {interestPreview.tranches.length > 0 && (
                    <div className={WS_TABLE_WRAP}>
                      <table className={WS_TABLE}>
                        <thead>
                          <tr>
                            <th className={WS_TH}>Period</th>
                            <th className={cn(WS_TH, 'text-right')}>Allocated</th>
                            <th className={cn(WS_TH, 'text-right')}>Tax</th>
                            <th className={cn(WS_TH, 'text-right')}>Days late</th>
                            <th className={cn(WS_TH, 'text-right')}>Interest</th>
                          </tr>
                        </thead>
                        <tbody>
                          {interestPreview.tranches.map((t) => (
                            <tr key={t.periodMonth} className={WS_TR}>
                              <td className={WS_TD}>{t.periodMonth}</td>
                              <td className={WS_TD_NUM}>{formatINR(t.allocated)}</td>
                              <td className={WS_TD_NUM}>{formatINR(t.tax)}</td>
                              <td className={WS_TD_NUM}>{t.interestDays}</td>
                              <td className={cn(WS_TD_NUM, 'font-medium')}>{formatINR(t.interestAmount)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <div className="rounded-md border border-info/40 bg-info/10 px-3 py-2 text-foreground">
                    <p className="text-sm font-medium">Total interest owed: {formatINR(interestPreview.totalInterest)}</p>
                    <p className="text-xs mt-1">Settled by voluntary payment on the portal — never through GSTR-1/3B.</p>
                  </div>

                  {interestPreview.residualUnrecovered > 0.005 && (
                    <Note tone="warn">
                      {formatINR(interestPreview.residualUnrecovered)} of the shortfall was never
                      recovered by any later advance — still genuinely untaxed. This portion needs an
                      ordinary differential post (BU Events page, single unit, Discovery-with-interest
                      basis) for fresh tax plus interest to today, on top of the amount above.
                    </Note>
                  )}

                  {!interestSavedId ? (
                    <Button onClick={handleSaveInterest} disabled={interestLoading}>
                      {interestLoading && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Save working paper
                    </Button>
                  ) : (
                    <div className="rounded-lg border p-3 space-y-2">
                      <p className="text-sm font-medium">Working paper saved. Record the portal payment once made:</p>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <Label htmlFor="li-arn">DRC-03 ARN</Label>
                          <Input id="li-arn" value={interestArn} onChange={(e) => setInterestArn(e.target.value)} />
                        </div>
                        <div>
                          <Label htmlFor="li-date">Paid date</Label>
                          <Input
                            id="li-date" type="date" value={interestPaidDate}
                            onChange={(e) => setInterestPaidDate(e.target.value)}
                          />
                        </div>
                      </div>
                      <Button onClick={handleMarkInterestPaid} disabled={interestLoading} size="sm">
                        {interestLoading && <Loader2 className="h-4 w-4 mr-2 animate-spin" />} Mark as paid
                      </Button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setInterestUnit(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default BuilderDastavejPage;
