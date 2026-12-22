import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useBuilderEmbedded, useBuilderProjectId } from '@/contexts/BuilderWorkspaceContext';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { BuilderSectionHeader } from '@/components/builder/BuilderSectionHeader';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/gstr9/badge';
import { Note } from '@/components/gstr9/ui';
import { InfoBanner, KpiStrip, MoreMenu, RowMenu, TableCard, type KpiItem } from '@/components/page';
import { WS_BTN, WS_PAGE, WS_TABLE_WRAP } from '@/components/workspace/theme';
import { B_TABLE, B_TD, B_TD_NUM, B_TH, B_TH_NUM, B_TR, B_TR_HEAD } from '@/components/builder/theme';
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
  ArrowLeft, Plus, Loader2, Pencil, Trash2, Layers, Home, AlertTriangle, Wallet, Receipt,
  CalendarCheck, Wrench, Landmark, History, Upload,
} from 'lucide-react';
import {
  DEFAULT_CHARGE_INCLUSIONS, RATE_CODE_LABEL, classifyUnit, formatINR, formatPct,
  formatSqM, suggestedUnitTypeMismatch, testRrep,
  type BuilderRateCode, type ChargeHead, type ChargeInclusionSettings,
  type UnitCharge, type UnitType,
} from '@/utils/builderRates';
import { CHARGE_HEADS, fetchBuilderSettings } from '@/lib/builderSettings';
import { recheckStaleScheduleIII } from '@/lib/builderBuPosting';
import { CHARGE_HEAD_LABEL, formatCarpet } from '@/utils/builderRates';
import BulkAddUnitsDialog from '@/components/builder/BulkAddUnitsDialog';
import BulkOpeningBalancesDialog, { type BulkOpeningUnit } from '@/components/builder/BulkOpeningBalancesDialog';
import { useDevice } from '@/lib/device';
import { noteLiveUpdate, useLiveChanges, whoChanged } from '@/lib/live/useLive';
import { allOk, changedColumns, changedElsewhereMsg, guardedUpdate, sameValue, useLiveForm, useReadChange } from '@/lib/liveForm';
import { ChangedElsewhere } from '@/components/live/ChangedElsewhere';
import { BuilderProjectPhone } from '@/components/phone/views/builder/BuilderPhoneProjects';

interface ProjectRow {
  id: string;
  client_id: string;
  name: string;
  rera_number: string | null;
  city: string | null;
  is_metro: boolean;
  grouping_label: string;
  carpet_area_source: 'DERIVED' | 'MANUAL';
  manual_residential_carpet_sqm: number;
  manual_commercial_carpet_sqm: number;
  opening_cutoff_date: string | null;
  status: string;
}

interface GroupRow { id: string; project_id: string; name: string; sort_order: number }

type OnboardingStatus = 'LIVE' | 'CLOSED_PRE_ONBOARDING';

interface UnitRow {
  id: string;
  project_id: string;
  group_id: string | null;
  unit_no: string;
  unit_type: UnitType;
  carpet_area_sqm: number;
  base_consideration: number;
  status: string;
  sort_order: number;
  onboarding_status: OnboardingStatus;
  /** Rule 42(1): a commercial unit the promoter keeps to sell after completion counts in exempt carpet (E). */
  sell_after_completion?: boolean;
}

interface UnitHistoryRow {
  id: string;
  effective_from: string;
  created_at: string;
  rate_code: BuilderRateCode;
  is_affordable: boolean;
  carpet_area_sqm: number;
  gross_consideration: number;
  reason: string;
  note: string | null;
  created_by: string | null;
}

interface ChargeRow {
  id: string;
  unit_id: string;
  charge_head: ChargeHead;
  label: string | null;
  amount: number;
  include_override: boolean | null;
}

interface OpeningRow {
  unit_id: string;
  as_at_date: string;
  agreement_value: number;
  cumulative_receipts: number;
  cumulative_value_taxed: number;
  cumulative_cgst: number;
  cumulative_sgst: number;
  cumulative_tds_194ia: number;
}

const UNIT_STATUSES = ['Available', 'Booked', 'Cancelled', 'Converted', 'Closed'];

const emptyUnitForm = {
  unit_no: '',
  group_id: '',
  unit_type: 'Residential' as UnitType,
  carpet_area_sqm: '',
  base_consideration: '',
  status: 'Available',
  onboarding_status: 'LIVE' as OnboardingStatus,
  sell_after_completion: false,
};

/** A unit as its form holds it. */
const unitFormOf = (u: UnitRow) => ({
  unit_no: u.unit_no,
  group_id: u.group_id || '',
  unit_type: u.unit_type,
  // Strip float noise (38.730000000000004 → 38.73) without rounding real decimals.
  carpet_area_sqm: u.carpet_area_sqm == null ? '' : String(parseFloat(Number(u.carpet_area_sqm).toFixed(6))),
  base_consideration: String(u.base_consideration ?? ''),
  status: u.status,
  onboarding_status: u.onboarding_status || ('LIVE' as OnboardingStatus),
  sell_after_completion: !!u.sell_after_completion,
});
const sortCharges = (list: UnitCharge[]) => [...list].sort((a, b) => a.charge_head.localeCompare(b.charge_head));
const chargesOf = (rows: ChargeRow[] | undefined): UnitCharge[] => sortCharges((rows || []).map((c) => ({
  charge_head: c.charge_head, amount: Number(c.amount) || 0, include_override: c.include_override,
})));
const openingFormOf = (o: OpeningRow) => ({
  as_at_date: o.as_at_date,
  agreement_value: String(o.agreement_value ?? ''),
  cumulative_receipts: String(o.cumulative_receipts ?? ''),
  cumulative_value_taxed: String(o.cumulative_value_taxed ?? ''),
  cumulative_cgst: String(o.cumulative_cgst ?? ''),
  cumulative_sgst: String(o.cumulative_sgst ?? ''),
  cumulative_tds_194ia: String(o.cumulative_tds_194ia ?? ''),
});

const emptyOpeningForm = {
  as_at_date: '',
  agreement_value: '',
  cumulative_receipts: '',
  cumulative_value_taxed: '',
  cumulative_cgst: '',
  cumulative_sgst: '',
  cumulative_tds_194ia: '',
};

interface Props {
  /** Jump straight into a unit's edit or opening-balance dialog, instead of the full unit master. */
  focusUnitId?: string;
  focusAction?: 'editUnit' | 'openingBalance';
}

const BuilderProjectDetailPageDesktop: React.FC<Props> = ({ focusUnitId, focusAction }) => {
  const projectId = useBuilderProjectId();
  const embedded = useBuilderEmbedded();
  const navigate = useNavigate();
  const { canManageBuilderProjects, canManageBuilderUnits, user, can } = useAuth();

  const [project, setProject] = useState<ProjectRow | null>(null);
  const [groups, setGroups] = useState<GroupRow[]>([]);
  const [units, setUnits] = useState<UnitRow[]>([]);
  const [charges, setCharges] = useState<Record<string, ChargeRow[]>>({});
  const [openings, setOpenings] = useState<Record<string, OpeningRow>>({});
  const [settings, setSettings] = useState<ChargeInclusionSettings>(DEFAULT_CHARGE_INCLUSIONS);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [masterView, setMasterView] = useState<'units' | 'groups'>('units');
  const [unitSearch, setUnitSearch] = useState('');

  const [unitDialog, setUnitDialog] = useState(false);
  const [bulkDialog, setBulkDialog] = useState(false);
  const [bulkOpeningDialog, setBulkOpeningDialog] = useState(false);
  const [editingUnit, setEditingUnit] = useState<UnitRow | null>(null);
  const [unitForm, setUnitForm] = useState(emptyUnitForm);
  const [unitCharges, setUnitCharges] = useState<UnitCharge[]>([]);
  /** Null while checking; true once the unit has a booking, receipt or
   *  invoice against it — the point past which its type is Firm Admin-only. */
  const [unitHasActivity, setUnitHasActivity] = useState<boolean | null>(null);

  const [historyDialog, setHistoryDialog] = useState(false);
  const [historyUnit, setHistoryUnit] = useState<UnitRow | null>(null);
  const [historyRows, setHistoryRows] = useState<UnitHistoryRow[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const [groupDialog, setGroupDialog] = useState(false);
  const [groupName, setGroupName] = useState('');

  const [openingDialog, setOpeningDialog] = useState(false);
  const [openingUnit, setOpeningUnit] = useState<UnitRow | null>(null);
  const [openingForm, setOpeningForm] = useState(emptyOpeningForm);

  const canEditUnits = canManageBuilderUnits();
  const canEditProject = canManageBuilderProjects();

  // ── Another person's change while this page or one of its forms is open ────
  // The rows as last read are what a save is guarded on; what is typed in an
  // open form is merged with theirs, never replaced (src/lib/liveForm.ts).
  const loadSeq = useRef(0);
  const isNew = useReadChange();
  const openUnit = useRef<{ unit: UnitRow; charges: UnitCharge[] } | null>(null);
  const openOpeningRow = useRef<{ unitId: string; row: OpeningRow | null } | null>(null);
  const unitWhole = useMemo(() => ({ ...unitForm, charges: sortCharges(unitCharges) }), [unitForm, unitCharges]);
  const unitLive = useLiveForm(unitWhole, ({ charges: c, ...f }) => { setUnitForm(f); setUnitCharges(c); });
  const openingLive = useLiveForm(openingForm, setOpeningForm);
  const { arrived: unitArrived, loaded: unitLoaded } = unitLive;
  const { arrived: openingArrived, loaded: openingLoaded } = openingLive;

  // `quiet`: another person's change. No spinner; a failed read is thrown so it
  // is tried again. True when it brought anything new for this project.
  const load = useCallback(async (quiet = false, who: string | null = null): Promise<boolean> => {
    if (!projectId) return false;
    const seq = ++loadSeq.current;
    if (!quiet) setIsLoading(true);
    try {
      const { data: proj, error } = await supabase
        .from('builder_projects').select('*').eq('id', projectId).maybeSingle();
      if (error) throw error;
      if (seq !== loadSeq.current) return false;
      if (!proj) { toast.error(quiet ? 'This project was deleted by someone else' : 'Project not found'); navigate('/builder-projects'); return false; }
      const p = proj as unknown as ProjectRow;

      const [{ data: grp }, { data: unt }, { data: st }] = allOk(await Promise.all([
        supabase.from('builder_project_groups').select('*').eq('project_id', projectId).order('sort_order').order('name'),
        supabase.from('builder_units').select('*').eq('project_id', projectId).order('sort_order').order('unit_no'),
        fetchBuilderSettings(p.client_id, true).then((s) => ({ data: s })),
      ]));
      const unitRows = (unt || []) as unknown as UnitRow[];
      const cmap: Record<string, ChargeRow[]> = {};
      const omap: Record<string, OpeningRow> = {};

      const ids = unitRows.map((u) => u.id);
      if (ids.length) {
        const [{ data: chg }, { data: opn }] = allOk(await Promise.all([
          supabase.from('builder_unit_charges').select('*').in('unit_id', ids),
          supabase.from('builder_opening_balances').select('*').in('unit_id', ids),
        ]));
        ((chg || []) as unknown as ChargeRow[]).forEach((c) => {
          (cmap[c.unit_id] ||= []).push(c);
        });
        ((opn || []) as unknown as OpeningRow[]).forEach((o) => { omap[o.unit_id] = o; });
      }
      if (seq !== loadSeq.current) return false;
      const moved = isNew([p, grp, unt, st, cmap, omap]);
      if (quiet && !moved) return false;
      setProject(p);
      setGroups((grp || []) as unknown as GroupRow[]);
      setUnits(unitRows);
      setSettings(st as ChargeInclusionSettings);
      setCharges(cmap);
      setOpenings(omap);
      const u = openUnit.current && unitRows.find((x) => x.id === openUnit.current?.unit.id);
      if (u) {
        const c = chargesOf(cmap[u.id]);
        openUnit.current = { unit: u, charges: c };
        unitArrived({ ...unitFormOf(u), charges: c }, who);
      }
      const o = openOpeningRow.current;
      if (o && omap[o.unitId]) {
        openOpeningRow.current = { unitId: o.unitId, row: omap[o.unitId] };
        openingArrived(openingFormOf(omap[o.unitId]), who);
      }
      return moved;
    } catch (e) {
      if (quiet) throw e;
      toast.error(`Could not load project: ${(e as Error).message}`);
      return false;
    } finally {
      if (seq === loadSeq.current) setIsLoading(false);
    }
  }, [projectId, navigate, isNew, unitArrived, openingArrived]);

  useLiveChanges(['builder_projects', 'builder_project_groups', 'builder_units', 'builder_unit_charges', 'builder_opening_balances', 'builder_client_settings'],
    { clientId: project?.client_id, enabled: !!projectId, minGapMs: 3000 }, async (e) => {
      if (await load(true, whoChanged(e.changes))) noteLiveUpdate(e, 'Units');
    });

  useEffect(() => { void load(); }, [load]);

  const handledFocusRef = useRef<string | null>(null);
  useEffect(() => {
    if (!focusUnitId || !focusAction || isLoading) return;
    const key = `${focusUnitId}:${focusAction}`;
    if (handledFocusRef.current === key) return;
    const u = units.find((x) => x.id === focusUnitId);
    if (!u) return;
    handledFocusRef.current = key;
    if (focusAction === 'editUnit') openEditUnit(u);
    else openOpening(u);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusUnitId, focusAction, isLoading, units]);

  // ── The 15% test, from whichever source the project elected ──────────────
  const rrep = useMemo(() => {
    if (!project) return testRrep(0, 0);
    if (project.carpet_area_source === 'MANUAL') {
      return testRrep(project.manual_residential_carpet_sqm, project.manual_commercial_carpet_sqm);
    }
    let resi = 0, comm = 0;
    units.forEach((u) => {
      if (u.status === 'Cancelled') return;
      if (u.unit_type === 'Residential') resi += Number(u.carpet_area_sqm) || 0;
      else comm += Number(u.carpet_area_sqm) || 0;
    });
    return testRrep(resi, comm);
  }, [project, units]);

  /** Classification for a saved unit, using its stored charges. */
  const classifyStored = useCallback((u: UnitRow) => classifyUnit({
    unitType: u.unit_type,
    carpetAreaSqM: Number(u.carpet_area_sqm) || 0,
    baseConsideration: Number(u.base_consideration) || 0,
    charges: (charges[u.id] || []).map((c) => ({
      charge_head: c.charge_head, amount: Number(c.amount) || 0, include_override: c.include_override,
    })),
    isMetro: project?.is_metro ?? false,
    isRrep: rrep.isRrep,
    settings,
  }), [charges, project, rrep.isRrep, settings]);

  /** Feed for the bulk opening-balances grid — one row per unit, block by block. */
  const bulkOpeningUnits: BulkOpeningUnit[] = useMemo(() => {
    const orderOf = (u: UnitRow) => {
      const g = groups.find((x) => x.id === u.group_id);
      return g ? g.sort_order : Number.MAX_SAFE_INTEGER;
    };
    const ordered = [...units].sort((a, b) => orderOf(a) - orderOf(b));
    return ordered.map((u) => {
    const cls = classifyStored(u);
    const existing = openings[u.id];
    return {
      unitId: u.id,
      unitNo: u.unit_no,
      rateCode: cls.rateCode,
      ratePct: cls.ratePct,
      isAffordable: cls.affordable.isAffordable,
      defaultAgreementValue: cls.gross.gross,
      groupLabel: groups.find((g) => g.id === u.group_id)?.name || null,
      existing: existing ? {
        as_at_date: existing.as_at_date,
        agreement_value: existing.agreement_value,
        cumulative_receipts: existing.cumulative_receipts,
        cumulative_value_taxed: existing.cumulative_value_taxed,
        cumulative_cgst: existing.cumulative_cgst,
        cumulative_sgst: existing.cumulative_sgst,
        cumulative_tds_194ia: existing.cumulative_tds_194ia,
      } : undefined,
    };
    });
  }, [units, openings, classifyStored, groups]);

  /** Live classification for whatever is currently in the unit dialog. */
  const formClassification = useMemo(() => classifyUnit({
    unitType: unitForm.unit_type,
    carpetAreaSqM: parseFloat(unitForm.carpet_area_sqm) || 0,
    baseConsideration: parseFloat(unitForm.base_consideration) || 0,
    charges: unitCharges,
    isMetro: project?.is_metro ?? false,
    isRrep: rrep.isRrep,
    settings,
  }), [unitForm, unitCharges, project, rrep.isRrep, settings]);

  const unitNameMismatch = useMemo(
    () => suggestedUnitTypeMismatch(unitForm.unit_no, unitForm.unit_type),
    [unitForm.unit_no, unitForm.unit_type],
  );

  /** Locked to everyone but Firm Admin once the unit has activity; also
   *  locked (conservatively) while the activity check is still in flight. */
  const canChangeUsedUnitType = can('change_unit_type_with_activity');
  const unitTypeLocked = !!editingUnit && unitHasActivity !== false && !canChangeUsedUnitType;

  // ── Units ────────────────────────────────────────────────────────────────
  const openCreateUnit = () => {
    setEditingUnit(null);
    setUnitForm(emptyUnitForm);
    setUnitCharges([]);
    setUnitHasActivity(false); // a brand-new unit can never have activity yet
    setUnitDialog(true);
  };

  const openEditUnit = async (u: UnitRow) => {
    setEditingUnit(u);
    const stored = chargesOf(charges[u.id]);
    openUnit.current = { unit: u, charges: stored };
    unitLoaded({ ...unitFormOf(u), charges: stored });
    setUnitForm(unitFormOf(u));
    setUnitCharges(stored);
    setUnitHasActivity(null); // unknown while the check below is in flight
    setUnitDialog(true);

    // A unit's type drives every receipt/invoice already posted against it —
    // once any exist, changing it here would silently orphan them from what
    // they were actually taxed as. Checked fresh on every open: cheap, and
    // the answer can change between one open and the next.
    const [bk, rc, iv] = await Promise.all([
      supabase.from('builder_bookings').select('id').eq('unit_id', u.id).limit(1),
      supabase.from('builder_receipts').select('id').eq('unit_id', u.id).limit(1),
      supabase.from('builder_invoices').select('id').eq('unit_id', u.id).limit(1),
    ]);
    setUnitHasActivity(!!(bk.data?.length || rc.data?.length || iv.data?.length));
  };

  /** Names for whoever recorded each history row, so it reads like "Vaidehi,
   *  2026-08-10" instead of a bare uuid — exactly the lookup a real
   *  investigation into a rate mismatch needs first. */
  const [staffNames, setStaffNames] = useState<Record<string, string>>({});

  const openHistory = async (u: UnitRow) => {
    setHistoryUnit(u);
    setHistoryRows([]);
    setHistoryDialog(true);
    setHistoryLoading(true);
    try {
      const { data, error } = await supabase
        .from('builder_unit_classification_history')
        .select('*')
        .eq('unit_id', u.id)
        .order('effective_from', { ascending: false })
        .order('created_at', { ascending: false });
      if (error) throw error;
      const rows = (data || []) as unknown as UnitHistoryRow[];
      setHistoryRows(rows);

      const missing = [...new Set(rows.map((r) => r.created_by).filter(Boolean))]
        .filter((id) => !staffNames[id as string]) as string[];
      if (missing.length) {
        const { data: profiles } = await supabase
          .from('profiles').select('user_id, first_name').in('user_id', missing);
        const found: Record<string, string> = {};
        ((profiles || []) as { user_id: string; first_name: string }[])
          .forEach((p) => { found[p.user_id] = p.first_name; });
        setStaffNames((prev) => ({ ...prev, ...found }));
      }
    } catch (e) {
      toast.error(`Could not load history: ${(e as Error).message}`);
    } finally {
      setHistoryLoading(false);
    }
  };

  /**
   * Write a classification history row when a unit's rate or affordable status
   * differs from what was last recorded. This is the audit trail a retrospective
   * re-rating is built on, so it must record the change even when nothing else
   * about the unit moved.
   */
  const recordClassification = async (
    unitId: string,
    cls: ReturnType<typeof classifyUnit>,
    reason: string,
  ) => {
    const { data: last } = await supabase
      .from('builder_unit_classification_history')
      .select('is_affordable, rate_code')
      .eq('unit_id', unitId)
      .order('effective_from', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    const unchanged = last
      && (last as { is_affordable: boolean }).is_affordable === cls.affordable.isAffordable
      && (last as { rate_code: string }).rate_code === cls.rateCode;
    if (unchanged) return;

    await supabase.from('builder_unit_classification_history').insert({
      unit_id: unitId,
      is_affordable: cls.affordable.isAffordable,
      rate_code: cls.rateCode,
      rate_pct: cls.ratePct,
      effective_rate_pct: cls.effectiveRatePct,
      gross_consideration: cls.gross.gross,
      carpet_area_sqm: parseFloat(unitForm.carpet_area_sqm) || 0,
      area_limit_sqm: cls.areaLimitSqM,
      is_rrep: cls.isRrep,
      reason: last ? reason : 'INITIAL',
      created_by: user?.id ?? null,
    });
  };

  const closeUnit = () => { openUnit.current = null; unitLoaded(null); setUnitDialog(false); };

  const handleSaveUnit = async () => {
    if (!projectId) return;
    if (!unitForm.unit_no.trim()) { toast.error('Unit number is required'); return; }
    if (editingUnit && unitLive.clash) { toast.error('Someone else changed this unit. Choose at the top of the form first.'); return; }
    setIsSaving(true);
    try {
      const payload = {
        project_id: projectId,
        group_id: unitForm.group_id || null,
        unit_no: unitForm.unit_no.trim(),
        unit_type: unitForm.unit_type,
        carpet_area_sqm: parseFloat(unitForm.carpet_area_sqm) || 0,
        base_consideration: parseFloat(unitForm.base_consideration) || 0,
        status: unitForm.status,
        onboarding_status: unitForm.onboarding_status,
        sell_after_completion: unitForm.unit_type === 'Commercial' && unitForm.sell_after_completion,
        updated_by: user?.id ?? null,
      };

      let unitId = editingUnit?.id;
      if (editingUnit) {
        // Only what was changed here, and only while the unit (and its charges) still hold what was loaded.
        const open = openUnit.current;
        const { data: nowRows, error: cErr } = await supabase.from('builder_unit_charges').select('*').eq('unit_id', editingUnit.id);
        if (cErr) throw cErr;
        const row = open?.unit ?? editingUnit;
        const { updated_by, ...values } = payload;
        const same = sameValue(chargesOf(nowRows as unknown as ChargeRow[]), open?.charges ?? []);
        if (!same || !await guardedUpdate('builder_units', { id: editingUnit.id }, changedColumns(row, values), row, { updated_by })) {
          await load(true);
          toast.error(changedElsewhereMsg(`unit ${editingUnit.unit_no}`));
          return;
        }
      } else {
        const { data, error } = await supabase
          .from('builder_units')
          .insert({ ...payload, created_by: user?.id ?? null })
          .select('id').single();
        if (error) throw error;
        unitId = data.id;
      }
      if (!unitId) throw new Error('Unit id missing after save');

      // Charges are replaced wholesale — simpler than diffing, and the set is small.
      const toInsert = unitCharges.filter((c) => (Number(c.amount) || 0) > 0);
      const chargesMoved = !editingUnit || !sameValue(sortCharges(toInsert), openUnit.current?.charges ?? []);
      if (chargesMoved) {
        const { error } = await supabase.from('builder_unit_charges').delete().eq('unit_id', unitId);
        if (error) throw error;
      }
      if (chargesMoved && toInsert.length) {
        const { error } = await supabase.from('builder_unit_charges').insert(
          toInsert.map((c) => ({
            unit_id: unitId,
            charge_head: c.charge_head,
            amount: Number(c.amount) || 0,
            include_override: c.include_override ?? null,
          })),
        );
        if (error) throw error;
      }

      await recordClassification(unitId, formClassification, 'VALUE_CHANGE');
      toast.success(editingUnit ? 'Unit updated' : 'Unit created');
      closeUnit();
      await load();
    } catch (e) {
      toast.error(`Could not save unit: ${(e as Error).message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteUnit = async (u: UnitRow) => {
    if (!window.confirm(`Delete unit ${u.unit_no}? Its charges and opening balance go with it.`)) return;
    const { error } = await supabase.from('builder_units').delete().eq('id', u.id);
    if (error) { toast.error(error.message); return; }
    toast.success('Unit deleted');
    await load();
  };

  const setChargeAmount = (head: ChargeHead, amount: string) => {
    const val = parseFloat(amount) || 0;
    setUnitCharges((prev) => {
      const rest = prev.filter((c) => c.charge_head !== head);
      return val > 0 ? [...rest, { charge_head: head, amount: val, include_override: null }] : rest;
    });
  };
  const chargeAmountOf = (head: ChargeHead): string => {
    const c = unitCharges.find((x) => x.charge_head === head);
    return c ? String(c.amount) : '';
  };

  // ── Groups ───────────────────────────────────────────────────────────────
  const handleAddGroup = async () => {
    if (!projectId || !groupName.trim()) return;
    const { error } = await supabase.from('builder_project_groups').insert({
      project_id: projectId, name: groupName.trim(), sort_order: groups.length,
    });
    if (error) { toast.error(error.message); return; }
    setGroupName(''); setGroupDialog(false);
    toast.success(`${project?.grouping_label || 'Block'} added`);
    await load();
  };

  const handleDeleteGroup = async (g: GroupRow) => {
    if (!window.confirm(`Delete ${g.name}? Units in it stay, but become ungrouped.`)) return;
    const { error } = await supabase.from('builder_project_groups').delete().eq('id', g.id);
    if (error) { toast.error(error.message); return; }
    await load();
  };

  // ── Opening balances ─────────────────────────────────────────────────────
  const openOpening = (u: UnitRow) => {
    const existing = openings[u.id];
    const cls = classifyStored(u);
    setOpeningUnit(u);
    const f = existing ? openingFormOf(existing) : {
      ...emptyOpeningForm,
      as_at_date: project?.opening_cutoff_date || '',
      agreement_value: String(cls.gross.gross || ''),
    };
    openOpeningRow.current = { unitId: u.id, row: existing ?? null };
    openingLoaded(f);
    setOpeningForm(f);
    setOpeningDialog(true);
  };

  const closeOpening = () => { openOpeningRow.current = null; openingLoaded(null); setOpeningDialog(false); };

  const handleSaveOpening = async () => {
    if (!openingUnit) return;
    if (!openingForm.as_at_date) { toast.error('As-at date is required'); return; }
    if (openingLive.clash) { toast.error('Someone else changed this opening balance. Choose at the top of the form first.'); return; }
    setIsSaving(true);
    try {
      const cls = classifyStored(openingUnit);
      const values = {
        as_at_date: openingForm.as_at_date,
        agreement_value: parseFloat(openingForm.agreement_value) || 0,
        cumulative_receipts: parseFloat(openingForm.cumulative_receipts) || 0,
        cumulative_value_taxed: parseFloat(openingForm.cumulative_value_taxed) || 0,
        cumulative_cgst: parseFloat(openingForm.cumulative_cgst) || 0,
        cumulative_sgst: parseFloat(openingForm.cumulative_sgst) || 0,
        cumulative_tds_194ia: parseFloat(openingForm.cumulative_tds_194ia) || 0,
        is_affordable_at_opening: cls.affordable.isAffordable,
        rate_code_at_opening: cls.rateCode,
      };
      // An opening balance on record is changed only while it holds what was
      // loaded; a new one is refused when someone else has just added it.
      const row = openOpeningRow.current?.row;
      let saved = true;
      if (row) {
        saved = await guardedUpdate('builder_opening_balances', { unit_id: openingUnit.id }, changedColumns(row, values), row, { updated_by: user?.id ?? null });
      } else {
        const { error } = await supabase.from('builder_opening_balances').insert({ unit_id: openingUnit.id, ...values, updated_by: user?.id ?? null });
        if (error?.code === '23505') saved = false; else if (error) throw error;
      }
      if (!saved) {
        await load(true);
        toast.error(changedElsewhereMsg(`the opening balance of ${openingUnit.unit_no}`));
        return;
      }
      toast.success('Opening balance saved');
      // This balance may prove the unit was booked before a dastavej/BU
      // cut-off that already froze it Schedule III, before this existed to
      // say otherwise — self-heals that, silently, if so.
      recheckStaleScheduleIII({ unitId: openingUnit.id, userId: user?.id ?? null })
        .then((r) => {
          if (r === 'RECLASSIFIED') {
            toast.info(`${openingUnit.unit_no}'s dastavej was re-checked and is no longer Schedule III.`);
            void load();
          }
        })
        .catch(() => { /* best-effort; the manual BU Events page remains the fallback */ });
      closeOpening();
      await load();
    } catch (e) {
      toast.error(`Could not save: ${(e as Error).message}`);
    } finally {
      setIsSaving(false);
    }
  };

  const groupName_ = (id: string | null) => groups.find((g) => g.id === id)?.name || '—';

  if (isLoading) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 px-4 py-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading project…
        </CardContent>
      </Card>
    );
  }
  if (!project) return null;

  const label = project.grouping_label || 'Block';

  const classTone = rrep.isIndeterminate ? 'neutral' : rrep.isRrep ? 'ok' : 'warn';
  const tiles: KpiItem[] = [
    { key: 'res', label: 'Residential carpet', value: formatSqM(rrep.residentialSqM) },
    { key: 'com', label: 'Commercial carpet', value: formatSqM(rrep.commercialSqM) },
    {
      key: 'share',
      label: 'Commercial share',
      value: rrep.isIndeterminate ? '—' : formatPct(rrep.commercialShare),
      tone: classTone,
    },
    {
      key: 'class',
      label: 'Classification',
      value: rrep.isIndeterminate ? (
        <Badge variant="outline" className="text-[10px] font-medium">No area yet</Badge>
      ) : rrep.isRrep ? (
        <Badge variant="success" className="text-[10px] font-medium">RREP</Badge>
      ) : (
        <Badge variant="warning" className="text-[10px] font-medium">REP (other than RREP)</Badge>
      ),
      tone: classTone,
    },
    { key: 'limit', label: 'Affordable carpet limit', value: project.is_metro ? '60 sq m' : '90 sq m', hint: project.is_metro ? 'Metro' : 'Non-metro' },
  ];

  const unitQuery = unitSearch.trim().toLowerCase();
  const shownUnits = unitQuery ? units.filter((u) => u.unit_no.toLowerCase().includes(unitQuery)) : units;

  const masterTabs = (
    <div role="tablist" aria-label="Unit master" className="inline-flex items-center gap-1 rounded-md border border-primary/20 bg-primary/[0.08] p-0.5">
      {([['units', 'Units', units.length], ['groups', `${label}s`, groups.length]] as const).map(([key, text, n]) => (
        <button
          key={key}
          type="button"
          role="tab"
          aria-selected={masterView === key}
          onClick={() => setMasterView(key)}
          className={cn(
            'inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-sm px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            masterView === key ? 'bg-primary text-primary-foreground shadow' : 'text-foreground/80 hover:bg-card',
          )}
        >
          {text}
          <span className={cn('rounded-full px-1.5 text-[10px] font-semibold tabular-nums', masterView === key ? 'bg-primary-foreground/20' : 'bg-muted text-muted-foreground')}>{n}</span>
        </button>
      ))}
    </div>
  );

  return (
    <div className={WS_PAGE}>
      <BuilderSectionHeader
        compact
        embedded={embedded}
        title={project.name}
        subtitle={[project.rera_number, project.city].filter(Boolean).join(' · ') || 'Builder project'}
        icon={<Layers />}
        actions={embedded ? undefined : (
          <>
            <Button variant="outline" size="sm" className={WS_BTN} onClick={() => navigate('/builder-projects')}>
              <ArrowLeft className="h-3.5 w-3.5" /> Back
            </Button>
            <Button variant="outline" size="sm" className={WS_BTN} onClick={() => navigate(`/builder-projects/${projectId}/bookings`)}>
              <Receipt className="h-3.5 w-3.5" /> Bookings & Receipts
            </Button>
            <MoreMenu
              className="h-8 w-8"
              heading="Project steps"
              items={[
                { key: 'fsi', label: 'TDR / FSI', icon: <Landmark />, onSelect: () => navigate(`/builder-projects/${projectId}/fsi`) },
                { key: 'adj', label: 'Adjustments', icon: <Wrench />, onSelect: () => navigate(`/builder-projects/${projectId}/adjustments`) },
                { key: 'bu', label: 'BU Events', icon: <CalendarCheck />, onSelect: () => navigate(`/builder-projects/${projectId}/bu-events`) },
              ]}
            />
          </>
        )}
      />

      {/* ── The 15% test ─────────────────────────────────────────────────── */}
      <KpiStrip items={tiles} />
      {!rrep.isIndeterminate && !rrep.isRrep && (
        <InfoBanner tone="warn" lead="Commercial carpet area exceeds 15%, so this is a REP other than an RREP.">
          Commercial units here are taxed at 18% on 2/3rd value with proportionate credit, and the
          residential share of input tax is reversed by carpet area.
        </InfoBanner>
      )}
      {project.carpet_area_source === 'MANUAL' && (
        <InfoBanner lead="Manual areas.">Areas are entered manually on the project, not derived from the unit master.</InfoBanner>
      )}

      {/* ── Unit master: Units | Blocks in the card's header ─────────────── */}
      {masterView === 'units' ? (
        <TableCard
          title={<span className="flex flex-wrap items-center gap-2">Unit master {masterTabs}</span>}
          description="Affordable status and rate are derived, never typed. A charge head can push a unit past ₹45 lakh and out of the 1.5% bracket."
          search={units.length > 0 ? { value: unitSearch, onChange: setUnitSearch, placeholder: 'Unit number', width: 200 } : undefined}
          actions={canEditUnits ? (
            <>
              <Button variant="outline" size="sm" className={WS_BTN} onClick={() => setBulkDialog(true)}>
                <Upload className="h-3.5 w-3.5" /> Add many
              </Button>
              <Button variant="outline" size="sm" className={WS_BTN} onClick={() => setBulkOpeningDialog(true)} disabled={!units.length}>
                <Wallet className="h-3.5 w-3.5" /> Opening balances
              </Button>
              <Button size="sm" className={WS_BTN} onClick={openCreateUnit}><Plus className="h-3.5 w-3.5" /> Add unit</Button>
            </>
          ) : undefined}
          bodyClassName="px-0 pb-0"
        >
          {units.length === 0 ? (
            <div className="border-t py-6 text-center text-sm text-muted-foreground">
              <Home className="mx-auto mb-2 h-6 w-6 opacity-40" />
              No units yet.
            </div>
          ) : shownUnits.length === 0 ? (
            <div className="border-t py-6 text-center text-sm text-muted-foreground">No unit matches the search.</div>
          ) : (
            <Table className={B_TABLE} containerClassName={cn(WS_TABLE_WRAP, 'max-h-[70vh] rounded-none border-x-0 border-b-0')}>
              <TableHeader>
                <TableRow className={B_TR_HEAD}>
                  <TableHead className={cn(B_TH, 'sticky left-0 z-20 bg-muted')}>Unit · {label.toLowerCase()}</TableHead>
                  <TableHead className={B_TH}>Type</TableHead>
                  <TableHead className={B_TH_NUM}>Carpet (sq m)</TableHead>
                  <TableHead className={B_TH_NUM}>Base value</TableHead>
                  <TableHead className={B_TH_NUM}>Charges</TableHead>
                  <TableHead className={B_TH_NUM}>Gross</TableHead>
                  <TableHead className={B_TH}>Affordable</TableHead>
                  <TableHead className={B_TH}>Rate</TableHead>
                  <TableHead className={B_TH}>Opening</TableHead>
                  <TableHead className={B_TH}>Status</TableHead>
                  <TableHead className={cn(B_TH, 'w-24')} />
                </TableRow>
              </TableHeader>
              <TableBody>
                {shownUnits.map((u) => {
                  const cls = classifyStored(u);
                  const opening = openings[u.id];
                  return (
                    <TableRow key={u.id} className={B_TR}>
                      <TableCell className={cn(B_TD, 'sticky left-0 z-10 bg-card font-medium')}>
                        <span className="block whitespace-nowrap">
                          {u.unit_no}
                          {u.onboarding_status === 'CLOSED_PRE_ONBOARDING' && (
                            <Badge variant="outline" className="ml-1.5 text-[10px] font-medium">Closed pre-onboarding</Badge>
                          )}
                        </span>
                        <span className="block text-[11px] font-normal text-muted-foreground">{groupName_(u.group_id)}</span>
                      </TableCell>
                      <TableCell className={B_TD}>{u.unit_type}</TableCell>
                      <TableCell className={B_TD_NUM}>{formatCarpet(u.carpet_area_sqm)}</TableCell>
                      <TableCell className={B_TD_NUM}>{formatINR(u.base_consideration)}</TableCell>
                      <TableCell className={B_TD_NUM}>
                        {cls.gross.includedCharges > 0 ? formatINR(cls.gross.includedCharges) : '—'}
                        {cls.gross.excludedCharges > 0 && (
                          <span className="block text-[11px] text-muted-foreground">
                            {formatINR(cls.gross.excludedCharges)} excl.
                          </span>
                        )}
                      </TableCell>
                      <TableCell className={cn(B_TD_NUM, 'font-medium')}>{formatINR(cls.gross.gross)}</TableCell>
                      <TableCell className={B_TD}>
                        {u.unit_type === 'Commercial' ? (
                          <span className="text-muted-foreground">n/a</span>
                        ) : cls.affordable.isAffordable ? (
                          <Badge variant="success" className="text-[10px] font-medium">Yes</Badge>
                        ) : (
                          <Badge variant="outline" className="text-[10px] font-medium">No</Badge>
                        )}
                      </TableCell>
                      <TableCell className={B_TD}>
                        <span className="font-medium tabular-nums">{cls.ratePct}%</span>
                        <span className="block text-[11px] text-muted-foreground">eff. {cls.effectiveRatePct}%</span>
                      </TableCell>
                      <TableCell className={B_TD}>
                        {opening ? (
                          <Badge variant="info" className="text-[10px] font-medium">Set</Badge>
                        ) : (
                          <Badge variant="outline" className="text-[10px] font-medium">—</Badge>
                        )}
                      </TableCell>
                      <TableCell className={B_TD}>
                        <Badge variant={u.status === 'Available' ? 'outline' : 'secondary'} className="text-[10px] font-medium">{u.status}</Badge>
                      </TableCell>
                      <TableCell className={cn(B_TD, 'py-0.5')}>
                        <div className="flex items-center justify-end gap-0.5">
                          <Button variant="ghost" size="icon" className="h-7 w-7" title="Classification history" aria-label={`Classification history of ${u.unit_no}`} onClick={() => openHistory(u)}>
                            <History className="h-3.5 w-3.5" />
                          </Button>
                          {canEditUnits && (
                            <>
                              <Button variant="ghost" size="icon" className="h-7 w-7" title="Edit unit" aria-label={`Edit ${u.unit_no}`} onClick={() => openEditUnit(u)}>
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                              <RowMenu
                                heading={u.unit_no}
                                items={[
                                  { key: 'opening', label: 'Opening balance', icon: <Wallet />, onSelect: () => openOpening(u) },
                                  { key: 'delete', label: 'Delete unit', icon: <Trash2 />, destructive: true, onSelect: () => { void handleDeleteUnit(u); } },
                                ]}
                              />
                            </>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </TableCard>
      ) : (
        <TableCard
          title={<span className="flex flex-wrap items-center gap-2">Unit master {masterTabs}</span>}
          description={(
            <>
              BU permission often arrives {label.toLowerCase()} by {label.toLowerCase()}, so the
              differential can fire in several months for one project.
            </>
          )}
          actions={canEditProject ? (
            <Button size="sm" className={WS_BTN} onClick={() => setGroupDialog(true)}><Plus className="h-3.5 w-3.5" /> Add {label.toLowerCase()}</Button>
          ) : undefined}
          bodyClassName="px-0 pb-0"
        >
          {groups.length === 0 ? (
            <div className="border-t py-6 text-center text-sm text-muted-foreground">
              <Layers className="mx-auto mb-2 h-6 w-6 opacity-40" />
              No {label.toLowerCase()}s defined. Units can stay ungrouped.
            </div>
          ) : (
            <Table className={B_TABLE} containerClassName={cn(WS_TABLE_WRAP, 'rounded-none border-x-0 border-b-0')}>
              <TableHeader>
                <TableRow className={B_TR_HEAD}>
                  <TableHead className={B_TH}>{label}</TableHead>
                  <TableHead className={B_TH_NUM}>Units</TableHead>
                  <TableHead className={B_TH_NUM}>Carpet (sq m)</TableHead>
                  <TableHead className={cn(B_TH, 'w-16')} />
                </TableRow>
              </TableHeader>
              <TableBody>
                {groups.map((g) => {
                  const gu = units.filter((u) => u.group_id === g.id);
                  const area = gu.reduce((s, u) => s + (Number(u.carpet_area_sqm) || 0), 0);
                  return (
                    <TableRow key={g.id} className={B_TR}>
                      <TableCell className={cn(B_TD, 'font-medium')}>{g.name}</TableCell>
                      <TableCell className={B_TD_NUM}>{gu.length}</TableCell>
                      <TableCell className={B_TD_NUM}>{area.toFixed(3)}</TableCell>
                      <TableCell className={cn(B_TD, 'py-0.5 text-right')}>
                        {canEditProject && (
                          <RowMenu
                            heading={g.name}
                            label={`Actions for ${g.name}`}
                            items={[
                              { key: 'delete', label: `Delete ${label.toLowerCase()}`, icon: <Trash2 />, destructive: true, onSelect: () => { void handleDeleteGroup(g); } },
                            ]}
                          />
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </TableCard>
      )}

      {/* ── Unit dialog ──────────────────────────────────────────────────── */}
      {project && (
        <BulkAddUnitsDialog
          open={bulkDialog}
          onOpenChange={setBulkDialog}
          projectId={project.id}
          projectName={project.name}
          groups={groups}
          groupingLabel={project.grouping_label}
          isMetro={project.is_metro}
          isRrep={rrep.isRrep}
          settings={settings}
          existingUnitNos={units.map((u) => u.unit_no)}
          onSaved={async () => { await load(); }}
        />
      )}

      <BulkOpeningBalancesDialog
        open={bulkOpeningDialog}
        onOpenChange={setBulkOpeningDialog}
        units={bulkOpeningUnits}
        defaultAsAtDate={project?.opening_cutoff_date ?? null}
        onSaved={async () => { await load(); }}
      />

      <Dialog open={unitDialog} onOpenChange={(o) => { if (!o) closeUnit(); }}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editingUnit ? `Edit unit ${editingUnit.unit_no}` : 'Add unit'}</DialogTitle>
            <DialogDescription>
              Charge heads are child rows of the unit. Whether each one counts toward the ₹45 lakh limit
              follows the client's setup elections.
            </DialogDescription>
          </DialogHeader>
          <ChangedElsewhere clash={unitLive.clash} what="This unit" onLatest={unitLive.takeLatest} onKeep={unitLive.keepMine} />

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="u-no">Unit number *</Label>
              <Input id="u-no" value={unitForm.unit_no} onChange={(e) => setUnitForm({ ...unitForm, unit_no: e.target.value })} />
            </div>
            <div>
              <Label>{label}</Label>
              <Select
                value={unitForm.group_id || 'NONE'}
                onValueChange={(v) => setUnitForm({ ...unitForm, group_id: v === 'NONE' ? '' : v })}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="NONE">Ungrouped</SelectItem>
                  {groups.map((g) => <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Type</Label>
              <Select
                value={unitForm.unit_type}
                onValueChange={(v) => setUnitForm({ ...unitForm, unit_type: v as UnitType })}
                disabled={unitTypeLocked}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="Residential">Residential</SelectItem>
                  <SelectItem value="Commercial">Commercial</SelectItem>
                </SelectContent>
              </Select>
              {unitTypeLocked && (
                <p className="mt-1 text-xs text-muted-foreground">
                  {unitHasActivity === null
                    ? 'Checking for existing activity…'
                    : 'This unit already has a booking, receipt or invoice against it. '
                      + 'Its type drove their rate — only a Firm Admin can change it now.'}
                </p>
              )}
              {!unitTypeLocked && editingUnit && unitHasActivity && canChangeUsedUnitType && (
                <p className="mt-1 flex items-center gap-1 text-xs text-amber-600 dark:text-amber-500">
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  This unit already has postings at the current type. Changing it won't rewrite them —
                  the reclassification sweep will correct their rate the next time Bookings, Adjustments
                  or Returns runs. Verify the result afterwards.
                </p>
              )}
              {unitNameMismatch && (
                <p className="mt-1 flex items-center gap-1 text-xs text-amber-600 dark:text-amber-500">
                  <AlertTriangle className="h-3 w-3 shrink-0" /> {unitNameMismatch}
                </p>
              )}
            </div>
            <div>
              <Label>Status</Label>
              <Select value={unitForm.status} onValueChange={(v) => setUnitForm({ ...unitForm, status: v })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {UNIT_STATUSES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="u-area">RERA carpet area (sq m)</Label>
              <Input
                id="u-area" type="number" step="0.001"
                value={unitForm.carpet_area_sqm}
                onChange={(e) => setUnitForm({ ...unitForm, carpet_area_sqm: e.target.value })}
              />
            </div>
            {unitForm.unit_type === 'Commercial' && (
              <label className="sm:col-span-2 flex items-start gap-2 text-sm">
                <input
                  type="checkbox" className="mt-1"
                  checked={unitForm.sell_after_completion}
                  onChange={(e) => setUnitForm({ ...unitForm, sell_after_completion: e.target.checked })}
                />
                <span>
                  Kept to sell after completion
                  <span className="block text-xs text-muted-foreground">Rule 42(1): its carpet counts in the exempt carpet (E) for a Partial ITC builder.</span>
                </span>
              </label>
            )}
            <div>
              <Label htmlFor="u-base">Base consideration (excl. GST)</Label>
              <Input
                id="u-base" type="number" step="0.01"
                value={unitForm.base_consideration}
                onChange={(e) => setUnitForm({ ...unitForm, base_consideration: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
              <Label>Onboarding status</Label>
              <Select
                value={unitForm.onboarding_status}
                onValueChange={(v) => setUnitForm({ ...unitForm, onboarding_status: v as OnboardingStatus })}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="LIVE">Live — this software runs its BU/dastavej working on it</SelectItem>
                  <SelectItem value="CLOSED_PRE_ONBOARDING">
                    Closed before onboarding — already fully resolved elsewhere
                  </SelectItem>
                </SelectContent>
              </Select>
              {unitForm.onboarding_status === 'CLOSED_PRE_ONBOARDING' && (
                <Note tone="warn" className="mt-2">
                  This unit is skipped by every BU-event sweep and by the dastavej auto-post differential —
                  this software will never compute or post GST for it. It still counts toward the project's
                  carpet area for the 15% test. Only set this where the firm's own records already show the
                  unit fully and correctly taxed before this project was onboarded here.
                </Note>
              )}
            </div>
          </div>

          <div className="mt-2">
            <Label className="mb-2 block">Charge heads</Label>
            <div className="grid gap-2 sm:grid-cols-2">
              {CHARGE_HEADS.map((head) => (
                <div key={head} className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground flex-1 min-w-0 truncate" title={CHARGE_HEAD_LABEL[head]}>
                    {CHARGE_HEAD_LABEL[head]}
                  </span>
                  <Input
                    type="number" step="0.01" className="w-36"
                    value={chargeAmountOf(head)}
                    onChange={(e) => setChargeAmount(head, e.target.value)}
                  />
                </div>
              ))}
            </div>
          </div>

          {/* Live derivation — the whole point of the dialog */}
          <div className="rounded-lg border p-3 mt-2 space-y-2 bg-muted/30">
            <div className="grid gap-2 sm:grid-cols-4 text-sm">
              <div>
                <p className="text-xs text-muted-foreground">Gross amount charged</p>
                <p className="font-semibold">{formatINR(formClassification.gross.gross)}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Affordable</p>
                <p className="font-semibold">
                  {unitForm.unit_type === 'Commercial'
                    ? 'n/a'
                    : formClassification.affordable.isAffordable ? 'Yes' : 'No'}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">Rate</p>
                <p className="font-semibold">
                  {formClassification.ratePct}% on 2/3rd (eff. {formClassification.effectiveRatePct}%)
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">₹45L headroom</p>
                <p className={`font-semibold ${formClassification.affordable.valueHeadroom < 0 ? 'text-destructive' : ''}`}>
                  {formatINR(formClassification.affordable.valueHeadroom)}
                </p>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">{RATE_CODE_LABEL[formClassification.rateCode]}</p>
            {unitForm.unit_type === 'Residential'
              && !formClassification.affordable.isAffordable
              && formClassification.affordable.areaWithinLimit
              && !formClassification.affordable.valueWithinLimit && (
              <Note tone="warn">
                Carpet area is within the limit but gross consideration exceeds ₹45 lakh, so the unit is
                not affordable. If it was previously taxed at 1.5%, the concession never applied and 7.5%
                is due on everything already offered to tax.
              </Note>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={closeUnit}>Cancel</Button>
            <Button onClick={handleSaveUnit} disabled={isSaving}>
              {isSaving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {editingUnit ? 'Save changes' : 'Add unit'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Classification history ───────────────────────────────────────── */}
      <Dialog open={historyDialog} onOpenChange={setHistoryDialog}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>History — unit {historyUnit?.unit_no}</DialogTitle>
            <DialogDescription>
              Every classification recorded for this unit, most recent first. A row is written whenever
              its rate or affordable status changes — including a type edit, since that always changes
              the rate code.
            </DialogDescription>
          </DialogHeader>
          {historyLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground py-6">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading…
            </div>
          ) : historyRows.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6">No history recorded yet.</p>
          ) : (
            <Table className={B_TABLE} containerClassName={WS_TABLE_WRAP}>
              <TableHeader>
                <TableRow className={B_TR_HEAD}>
                  <TableHead className={B_TH}>When</TableHead>
                  <TableHead className={B_TH}>Rate</TableHead>
                  <TableHead className={B_TH}>Affordable</TableHead>
                  <TableHead className={B_TH_NUM}>Carpet</TableHead>
                  <TableHead className={B_TH_NUM}>Gross</TableHead>
                  <TableHead className={B_TH}>Reason</TableHead>
                  <TableHead className={B_TH}>By</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {historyRows.map((r) => (
                  <TableRow key={r.id} className={B_TR}>
                    <TableCell className={B_TD}>{r.effective_from}</TableCell>
                    <TableCell className={B_TD}>{RATE_CODE_LABEL[r.rate_code]}</TableCell>
                    <TableCell className={B_TD}>{r.is_affordable ? 'Yes' : 'No'}</TableCell>
                    <TableCell className={B_TD_NUM}>{formatSqM(r.carpet_area_sqm)}</TableCell>
                    <TableCell className={B_TD_NUM}>{formatINR(r.gross_consideration)}</TableCell>
                    <TableCell className={B_TD}>{r.reason}</TableCell>
                    <TableCell className={B_TD}>
                      {(r.created_by && staffNames[r.created_by]) || '—'}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </DialogContent>
      </Dialog>

      {/* ── Group dialog ─────────────────────────────────────────────────── */}
      <Dialog open={groupDialog} onOpenChange={setGroupDialog}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Add {label.toLowerCase()}</DialogTitle></DialogHeader>
          <div>
            <Label htmlFor="g-name">Name</Label>
            <Input
              id="g-name" value={groupName} placeholder={`e.g. ${label} A`}
              onChange={(e) => setGroupName(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setGroupDialog(false)}>Cancel</Button>
            <Button onClick={handleAddGroup}>Add</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Opening balance dialog ───────────────────────────────────────── */}
      <Dialog open={openingDialog} onOpenChange={(o) => { if (!o) closeOpening(); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Opening balance — {openingUnit?.unit_no}</DialogTitle>
            <DialogDescription>
              The position carried in from the client's earlier records. "Value already taxed" is the base
              the BU differential deducts from — enter the value offered to tax, not the money received.
            </DialogDescription>
          </DialogHeader>
          <ChangedElsewhere clash={openingLive.clash} what="This opening balance" onLatest={openingLive.takeLatest} onKeep={openingLive.keepMine} />

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <Label htmlFor="o-date">As at date *</Label>
              <Input
                id="o-date" type="date" value={openingForm.as_at_date}
                onChange={(e) => setOpeningForm({ ...openingForm, as_at_date: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="o-agree">Agreement value (excl. GST)</Label>
              <Input
                id="o-agree" type="number" step="0.01" value={openingForm.agreement_value}
                onChange={(e) => setOpeningForm({ ...openingForm, agreement_value: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="o-recd">Receipts to date (memo)</Label>
              <Input
                id="o-recd" type="number" step="0.01" value={openingForm.cumulative_receipts}
                onChange={(e) => setOpeningForm({ ...openingForm, cumulative_receipts: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="o-taxed">Value already taxed</Label>
              <Input
                id="o-taxed" type="number" step="0.01" value={openingForm.cumulative_value_taxed}
                onChange={(e) => setOpeningForm({ ...openingForm, cumulative_value_taxed: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="o-cgst">CGST paid</Label>
              <Input
                id="o-cgst" type="number" step="0.01" value={openingForm.cumulative_cgst}
                onChange={(e) => setOpeningForm({ ...openingForm, cumulative_cgst: e.target.value })}
              />
            </div>
            <div>
              <Label htmlFor="o-sgst">SGST paid</Label>
              <Input
                id="o-sgst" type="number" step="0.01" value={openingForm.cumulative_sgst}
                onChange={(e) => setOpeningForm({ ...openingForm, cumulative_sgst: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
              <Label htmlFor="o-tds">TDS u/s 194-IA deducted to date</Label>
              <Input
                id="o-tds" type="number" step="0.01" value={openingForm.cumulative_tds_194ia}
                onChange={(e) => setOpeningForm({ ...openingForm, cumulative_tds_194ia: e.target.value })}
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={closeOpening}>Cancel</Button>
            <Button onClick={handleSaveOpening} disabled={isSaving}>
              {isSaving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

/** Below 768 px the phone view (phone app, phase 4); the desktop page otherwise. */
const BuilderProjectDetailPage: React.FC<Props> = (props) => {
  const { isPhoneLayout } = useDevice();
  const { projectId } = useParams<{ projectId: string }>();
  if (isPhoneLayout && projectId) return <BuilderProjectPhone projectId={projectId} />;
  return <BuilderProjectDetailPageDesktop {...props} />;
};

export default BuilderProjectDetailPage;
