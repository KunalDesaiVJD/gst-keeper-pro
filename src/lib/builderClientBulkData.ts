import { supabase } from '@/integrations/supabase/client';
import {
  DEFAULT_CHARGE_INCLUSIONS, classifyUnit, testRrep,
  type ChargeInclusionSettings, type UnitType,
} from '@/utils/builderRates';
import { computeUnitLedger } from '@/utils/builderLedger';
import { fetchBuilderSettings } from '@/lib/builderSettings';
import { allOk } from '@/lib/liveForm';
import type { BulkReceiptUnit } from '@/components/builder/BulkReceiptsDialog';
import type { BulkOpeningUnit } from '@/components/builder/BulkOpeningBalancesDialog';

// Build the feed for a client-wide bulk run — every project the client has,
// in one grid, grouped project → block. This is the same classification and
// ledger math the per-project Bookings and Project Detail pages already use;
// it just spans projects instead of one, so a single collection run across a
// client's whole portfolio can be keyed in one place.

interface ProjectRow {
  id: string; name: string; is_metro: boolean;
  carpet_area_source: 'DERIVED' | 'MANUAL';
  manual_residential_carpet_sqm: number; manual_commercial_carpet_sqm: number;
  doc_series_prefix: string | null;
}
interface UnitRow {
  id: string; project_id: string; unit_no: string; unit_type: UnitType;
  carpet_area_sqm: number; base_consideration: number; status: string;
  group_id: string | null; bu_event_id: string | null;
  onboarding_status?: 'LIVE' | 'CLOSED_PRE_ONBOARDING' | null;
}
interface GroupRow { id: string; project_id: string; name: string; sort_order: number }
interface ChargeRow { unit_id: string; charge_head: string; amount: number; include_override: boolean | null }
interface BookingRow { id: string; unit_id: string; status: string; total_consideration: number; booking_date?: string | null }
interface MemberRow { booking_id: string; name: string; ownership_ratio: number; sort_order: number }
interface ReceiptRow {
  id: string; unit_id: string; consideration: number; cgst: number; sgst: number;
  tds_194ia: number; bank_credit: number | null; receipt_nature: string;
  cheque_status: string; gst_already_discharged: boolean; subsumed_by_bu_event_id: string | null;
  cancelled_via_id: string | null;
}
interface InvoiceRow { id: string; unit_id: string; consideration: number; cgst: number; sgst: number }
interface AdjRow { invoice_id: string; consideration_adjusted: number; cgst: number; sgst: number }
interface OpeningRow {
  unit_id: string; as_at_date: string; agreement_value: number; cumulative_value_taxed: number;
  cumulative_cgst: number; cumulative_sgst: number; cumulative_receipts: number;
  cumulative_tds_194ia: number;
}

interface ClientBulkContext {
  projects: ProjectRow[];
  units: UnitRow[];
  groups: GroupRow[];
  chargesByUnit: Record<string, ChargeRow[]>;
  bookingsByUnit: Record<string, BookingRow[]>;
  membersByBooking: Record<string, MemberRow[]>;
  receiptsByUnit: Record<string, ReceiptRow[]>;
  invoicesByUnit: Record<string, InvoiceRow[]>;
  adjustments: AdjRow[];
  openingAdjustments: AdjRow[];
  openingsByUnit: Record<string, OpeningRow>;
  settings: ChargeInclusionSettings;
  rrepByProject: Record<string, boolean>;
  metroByProject: Record<string, boolean>;
  docSeriesByProject: Record<string, string | null>;
}

async function loadClientBulkContext(clientId: string): Promise<ClientBulkContext | null> {
  const { data: proj, error: pErr } = await supabase
    .from('builder_projects').select('*').eq('client_id', clientId).order('name');
  if (pErr) throw pErr;
  const projects = (proj || []) as unknown as ProjectRow[];
  if (!projects.length) return null;
  const projectIds = projects.map((p) => p.id);

  const [{ data: unt }, { data: grp }, settings] = allOk(await Promise.all([
    supabase.from('builder_units').select('*').in('project_id', projectIds)
      .order('sort_order').order('unit_no'),
    supabase.from('builder_project_groups').select('*').in('project_id', projectIds)
      .order('sort_order').order('name'),
    fetchBuilderSettings(clientId, true),
  ]));
  const units = (unt || []) as unknown as UnitRow[];
  const groups = (grp || []) as unknown as GroupRow[];
  const unitIds = units.map((u) => u.id);

  const chargesByUnit: Record<string, ChargeRow[]> = {};
  const bookingsByUnit: Record<string, BookingRow[]> = {};
  const membersByBooking: Record<string, MemberRow[]> = {};
  const receiptsByUnit: Record<string, ReceiptRow[]> = {};
  const invoicesByUnit: Record<string, InvoiceRow[]> = {};
  const openingsByUnit: Record<string, OpeningRow> = {};
  let adjustments: AdjRow[] = [];
  let openingAdjustments: AdjRow[] = [];

  if (unitIds.length) {
    const [{ data: chg }, { data: bkg }, { data: rcp }, { data: inv }, { data: opn }] =
      allOk(await Promise.all([
        supabase.from('builder_unit_charges').select('*').in('unit_id', unitIds),
        supabase.from('builder_bookings').select('*').in('unit_id', unitIds),
        supabase.from('builder_receipts').select('*').in('unit_id', unitIds),
        supabase.from('builder_invoices').select('*').in('unit_id', unitIds),
        supabase.from('builder_opening_balances').select('*').in('unit_id', unitIds),
      ]));
    ((chg || []) as unknown as ChargeRow[]).forEach((c) => { (chargesByUnit[c.unit_id] ||= []).push(c); });
    const bookingRows = (bkg || []) as unknown as BookingRow[];
    bookingRows.forEach((b) => { (bookingsByUnit[b.unit_id] ||= []).push(b); });
    ((rcp || []) as unknown as ReceiptRow[]).forEach((r) => { (receiptsByUnit[r.unit_id] ||= []).push(r); });
    const invoiceRows = (inv || []) as unknown as InvoiceRow[];
    invoiceRows.forEach((i) => { (invoicesByUnit[i.unit_id] ||= []).push(i); });
    ((opn || []) as unknown as OpeningRow[]).forEach((o) => { openingsByUnit[o.unit_id] = o; });

    const bookingIds = bookingRows.map((b) => b.id);
    if (bookingIds.length) {
      const { data: mem, error: mErr } = await supabase
        .from('builder_booking_members').select('*').in('booking_id', bookingIds).order('sort_order');
      if (mErr) throw mErr;
      ((mem || []) as unknown as MemberRow[]).forEach((m) => { (membersByBooking[m.booking_id] ||= []).push(m); });
    }
    const invoiceIds = invoiceRows.map((i) => i.id);
    if (invoiceIds.length) {
      const [{ data: adj }, { data: obAdj }] = allOk(await Promise.all([
        supabase.from('builder_advance_adjustments').select('*').in('invoice_id', invoiceIds),
        supabase.from('builder_opening_balance_adjustments').select('*').in('invoice_id', invoiceIds),
      ]));
      adjustments = (adj || []) as unknown as AdjRow[];
      openingAdjustments = (obAdj || []) as unknown as AdjRow[];
    }
  }

  // RREP + metro are per project; the classification engine needs both.
  const rrepByProject: Record<string, boolean> = {};
  const metroByProject: Record<string, boolean> = {};
  const docSeriesByProject: Record<string, string | null> = {};
  projects.forEach((p) => {
    metroByProject[p.id] = p.is_metro;
    docSeriesByProject[p.id] = p.doc_series_prefix;
    if (p.carpet_area_source === 'MANUAL') {
      rrepByProject[p.id] = testRrep(p.manual_residential_carpet_sqm, p.manual_commercial_carpet_sqm).isRrep;
    } else {
      const projUnits = units.filter((u) => u.project_id === p.id && u.status !== 'Cancelled');
      const resi = projUnits.filter((u) => u.unit_type === 'Residential').reduce((s, u) => s + (Number(u.carpet_area_sqm) || 0), 0);
      const comm = projUnits.filter((u) => u.unit_type === 'Commercial').reduce((s, u) => s + (Number(u.carpet_area_sqm) || 0), 0);
      rrepByProject[p.id] = testRrep(resi, comm).isRrep;
    }
  });

  return {
    projects, units, groups, chargesByUnit, bookingsByUnit, membersByBooking,
    receiptsByUnit, invoicesByUnit, adjustments, openingAdjustments, openingsByUnit,
    settings: settings as ChargeInclusionSettings,
    rrepByProject, metroByProject, docSeriesByProject,
  };
}

function classifyOne(ctx: ClientBulkContext, u: UnitRow) {
  return classifyUnit({
    unitType: u.unit_type,
    carpetAreaSqM: Number(u.carpet_area_sqm) || 0,
    baseConsideration: Number(u.base_consideration) || 0,
    charges: (ctx.chargesByUnit[u.id] || []).map((c) => ({
      charge_head: c.charge_head as never, amount: Number(c.amount) || 0, include_override: c.include_override,
    })),
    isMetro: ctx.metroByProject[u.project_id] ?? false,
    isRrep: ctx.rrepByProject[u.project_id] ?? false,
    settings: ctx.settings || DEFAULT_CHARGE_INCLUSIONS,
  });
}

function ledgerOne(ctx: ClientBulkContext, u: UnitRow, agreementValue: number) {
  const opening = ctx.openingsByUnit[u.id];
  const invIds = new Set((ctx.invoicesByUnit[u.id] || []).map((i) => i.id));
  return computeUnitLedger({
    agreementValue: opening?.agreement_value || agreementValue,
    opening,
    receipts: (ctx.receiptsByUnit[u.id] || []).map((r) => ({
      consideration: r.consideration, cgst: r.cgst, sgst: r.sgst, tds_194ia: r.tds_194ia,
      bank_credit: r.bank_credit, receipt_nature: r.receipt_nature as never,
      cheque_status: r.cheque_status as never, gst_already_discharged: r.gst_already_discharged,
      subsumed_by_bu_event_id: r.subsumed_by_bu_event_id, cancelled_via_id: r.cancelled_via_id,
    })),
    invoices: (ctx.invoicesByUnit[u.id] || []).map((i) => ({ consideration: i.consideration, cgst: i.cgst, sgst: i.sgst })),
    adjustments: ctx.adjustments.filter((a) => invIds.has(a.invoice_id))
      .map((a) => ({ consideration_adjusted: a.consideration_adjusted, cgst: a.cgst, sgst: a.sgst })),
    openingAdjustments: ctx.openingAdjustments.filter((a) => invIds.has(a.invoice_id))
      .map((a) => ({ consideration_adjusted: a.consideration_adjusted, cgst: a.cgst, sgst: a.sgst })),
  });
}

/** Sort key that keeps a client-wide list ordered project → block → unit. */
function sortUnits(ctx: ClientBulkContext): UnitRow[] {
  const projName = new Map(ctx.projects.map((p) => [p.id, p.name]));
  const groupOrder = (u: UnitRow) => {
    const g = ctx.groups.find((x) => x.id === u.group_id);
    return g ? g.sort_order : Number.MAX_SAFE_INTEGER;
  };
  return [...ctx.units].sort((a, b) =>
    (projName.get(a.project_id) || '').localeCompare(projName.get(b.project_id) || '')
    || groupOrder(a) - groupOrder(b)
    || a.unit_no.localeCompare(b.unit_no));
}

/**
 * Every not-yet-BU-closed unit across a client's projects, ready for a bulk
 * receipt run. Unbooked units are included with a null bookingId — the dialog
 * auto-books them on save, so a client-wide collection run never skips a unit
 * merely because no booking has been keyed for it yet.
 */
export async function fetchClientBulkReceiptUnits(clientId: string): Promise<{
  units: BulkReceiptUnit[]; docSeriesPrefix: string | null;
}> {
  const ctx = await loadClientBulkContext(clientId);
  if (!ctx) return { units: [], docSeriesPrefix: null };
  const projName = new Map(ctx.projects.map((p) => [p.id, p.name]));
  const groupName = (u: UnitRow) => ctx.groups.find((g) => g.id === u.group_id)?.name || null;

  const out: BulkReceiptUnit[] = [];
  sortUnits(ctx).forEach((u) => {
    if (u.bu_event_id) return;
    if (u.status === 'Cancelled') return;
    const booking = (ctx.bookingsByUnit[u.id] || []).find((b) => b.status === 'Active');
    const cls = classifyOne(ctx, u);
    const led = ledgerOne(ctx, u, cls.gross.gross);
    const agreement = ctx.openingsByUnit[u.id]?.agreement_value || cls.gross.gross;
    const total = booking ? Number(booking.total_consideration) || 0 : agreement;
    out.push({
      unitId: u.id,
      unitNo: u.unit_no,
      bookingId: booking ? booking.id : null,
      rateCode: cls.rateCode,
      ratePct: cls.ratePct,
      totalConsideration: total,
      balanceToTax: Math.max(0, total - (led?.valueTaxed || 0)),
      members: booking
        ? (ctx.membersByBooking[booking.id] || []).map((m) => ({ name: m.name, ratio: Number(m.ownership_ratio) || 0 }))
        : [],
      groupLabel: groupName(u),
      projectName: projName.get(u.project_id),
    });
  });
  // A client-wide run can't stamp one project's doc series; the caller leaves it null.
  return { units: out, docSeriesPrefix: null };
}

/** Every unit across a client's projects, ready for a bulk opening-balance run. */
export async function fetchClientBulkOpeningUnits(clientId: string): Promise<BulkOpeningUnit[]> {
  const ctx = await loadClientBulkContext(clientId);
  if (!ctx) return [];
  const projName = new Map(ctx.projects.map((p) => [p.id, p.name]));
  const groupName = (u: UnitRow) => ctx.groups.find((g) => g.id === u.group_id)?.name || null;

  return sortUnits(ctx).map((u) => {
    const cls = classifyOne(ctx, u);
    const existing = ctx.openingsByUnit[u.id];
    return {
      unitId: u.id,
      unitNo: u.unit_no,
      rateCode: cls.rateCode,
      ratePct: cls.ratePct,
      isAffordable: cls.affordable.isAffordable,
      defaultAgreementValue: cls.gross.gross,
      groupLabel: groupName(u),
      projectName: projName.get(u.project_id),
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
}

/** One unit's position for the unit register (lead schedule) working paper. */
export interface UnitPosition {
  unitId: string;
  projectId: string;
  projectName: string;
  groupLabel: string | null;
  unitNo: string;
  unitType: UnitType;
  carpetAreaSqM: number;
  rateCode: string;
  ratePct: number;
  effectiveRatePct: number;
  isAffordable: boolean;
  valueHeadroom: number;
  impliedByReceipts: boolean;
  status: string;
  bookingDate: string | null;
  primaryMember: string | null;
  agreementValue: number;
  valueTaxed: number;
  openAdvance: number;
  totalReceived: number;
  tds: number;
  balanceToTax: number;
  closedAtBu: boolean;
  closedPreOnboarding: boolean;
}

/**
 * Every unit of a client (or one project) with the same classification and
 * ledger the Ledger tab shows, for the unit register working paper. Read with
 * the bulk runs' loader, so the register can never disagree with them.
 */
export async function fetchClientUnitPositions(clientId: string, projectId?: string): Promise<UnitPosition[]> {
  const ctx = await loadClientBulkContext(clientId);
  if (!ctx) return [];
  const projName = new Map(ctx.projects.map((p) => [p.id, p.name]));
  const groupName = (u: UnitRow) => ctx.groups.find((g) => g.id === u.group_id)?.name || null;
  return sortUnits(ctx)
    .filter((u) => !projectId || u.project_id === projectId)
    .map((u) => {
      const bookings = ctx.bookingsByUnit[u.id] || [];
      const booking = bookings.find((b) => b.status === 'Active') || null;
      const cls = classifyOne(ctx, u);
      const agreement = ctx.openingsByUnit[u.id]?.agreement_value || cls.gross.gross;
      const led = ledgerOne(ctx, u, agreement);
      const member = booking ? (ctx.membersByBooking[booking.id] || [])[0] : undefined;
      return {
        unitId: u.id,
        projectId: u.project_id,
        projectName: projName.get(u.project_id) || '',
        groupLabel: groupName(u),
        unitNo: u.unit_no,
        unitType: u.unit_type,
        carpetAreaSqM: Number(u.carpet_area_sqm) || 0,
        rateCode: cls.rateCode,
        ratePct: cls.ratePct,
        effectiveRatePct: cls.effectiveRatePct,
        isAffordable: cls.affordable.isAffordable,
        valueHeadroom: cls.affordable.valueHeadroom,
        impliedByReceipts: cls.gross.impliedByReceipts,
        status: u.status,
        bookingDate: booking?.booking_date || null,
        primaryMember: member?.name || null,
        agreementValue: agreement,
        valueTaxed: led.valueTaxed,
        openAdvance: led.openAdvance,
        totalReceived: led.totalReceived,
        tds: led.totalTds194ia,
        balanceToTax: led.balanceToTax,
        closedAtBu: !!u.bu_event_id,
        closedPreOnboarding: u.onboarding_status === 'CLOSED_PRE_ONBOARDING',
      };
    });
}
