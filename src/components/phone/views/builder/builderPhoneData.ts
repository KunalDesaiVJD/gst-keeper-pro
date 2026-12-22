// Reads for the Builder phone views (Phase 4, 19 Dec 2026). Read only: the
// same tables and views the desktop pages read (builder_projects,
// builder_project_areas, builder_units, builder_unit_ledger, builder_bookings,
// builder_receipts, builder_bu_events, builder_bu_event_units), and the
// desktop's own libs for the rest (builderReportData, builderAgreementConfirmData).
// No figure is worked out here: tax, taxable value and the BU differential
// are the stored ones.
import { supabase } from '@/integrations/supabase/client';
import { fetchAgreementConfirmations, type AgreementConfirmStatus } from '@/lib/builderAgreementConfirmData';

export interface PhoneProject {
  id: string; client_id: string; name: string; city: string | null; rera_number: string | null; status: string; is_metro: boolean;
  residential_sqm: number; commercial_sqm: number; unit_count: number;
}

export async function loadPhoneProjects(clientId: string): Promise<PhoneProject[]> {
  const [{ data: proj, error }, { data: area, error: aErr }] = await Promise.all([
    supabase.from('builder_projects').select('id, client_id, name, city, rera_number, status, is_metro').eq('client_id', clientId).order('name'),
    supabase.from('builder_project_areas').select('project_id, residential_sqm, commercial_sqm, unit_count').eq('client_id', clientId),
  ]);
  if (error) throw new Error(error.message);
  if (aErr) throw new Error(aErr.message);
  const areas = new Map((area ?? []).map((a) => [a.project_id as string, a]));
  return (proj ?? []).map((p) => {
    const a = areas.get(p.id);
    return { ...p, residential_sqm: Number(a?.residential_sqm) || 0, commercial_sqm: Number(a?.commercial_sqm) || 0, unit_count: Number(a?.unit_count) || 0 };
  });
}

export async function loadPhoneProject(projectId: string): Promise<PhoneProject | null> {
  const { data: p, error } = await supabase.from('builder_projects').select('id, client_id, name, city, rera_number, status, is_metro').eq('id', projectId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!p) return null;
  const { data: a, error: aErr } = await supabase.from('builder_project_areas').select('residential_sqm, commercial_sqm, unit_count').eq('project_id', projectId).maybeSingle();
  if (aErr) throw new Error(aErr.message);
  return { ...p, residential_sqm: Number(a?.residential_sqm) || 0, commercial_sqm: Number(a?.commercial_sqm) || 0, unit_count: Number(a?.unit_count) || 0 };
}

export interface PhoneUnit {
  id: string; unit_no: string; unit_type: string; status: string; carpet_area_sqm: number; base_consideration: number;
  dastavej_date: string | null; bu_event_id: string | null;
  /** builder_unit_ledger: what was received and taxed, and the open advance. */
  received: number; valueTaxed: number; openAdvance: number;
}

export async function loadPhoneUnits(projectId: string): Promise<PhoneUnit[]> {
  const [{ data: units, error }, { data: led, error: lErr }] = await Promise.all([
    supabase.from('builder_units').select('id, unit_no, unit_type, status, carpet_area_sqm, base_consideration, dastavej_date, bu_event_id')
      .eq('project_id', projectId).order('sort_order').order('unit_no'),
    supabase.from('builder_unit_ledger').select('unit_id, total_received, value_taxed, open_advance').eq('project_id', projectId),
  ]);
  if (error) throw new Error(error.message);
  if (lErr) throw new Error(lErr.message);
  const byUnit = new Map((led ?? []).map((l) => [l.unit_id as string, l]));
  return (units ?? []).map((u) => {
    const l = byUnit.get(u.id);
    return {
      ...u, carpet_area_sqm: Number(u.carpet_area_sqm) || 0, base_consideration: Number(u.base_consideration) || 0,
      received: Number(l?.total_received) || 0, valueTaxed: Number(l?.value_taxed) || 0, openAdvance: Number(l?.open_advance) || 0,
    };
  });
}

export interface PhoneBooking { id: string; unit_id: string; booking_date: string; status: string; total_consideration: number }
export interface PhoneReceipt {
  id: string; unit_id: string; booking_id: string; receipt_date: string; period_month: string; receipt_nature: string;
  amount_entered: number; consideration: number; taxable_value: number; cgst: number; sgst: number; rate_pct: number;
  instrument_type: string; instrument_ref: string | null; cheque_status: string; doc_no: string | null; doc_series: string | null;
  bounced_on: string | null;
}

export async function loadPhoneBookings(unitIds: string[]): Promise<{ bookings: PhoneBooking[]; receipts: PhoneReceipt[] }> {
  if (!unitIds.length) return { bookings: [], receipts: [] };
  const [{ data: b, error }, { data: r, error: rErr }] = await Promise.all([
    supabase.from('builder_bookings').select('id, unit_id, booking_date, status, total_consideration').in('unit_id', unitIds).order('booking_date'),
    supabase.from('builder_receipts').select('id, unit_id, booking_id, receipt_date, period_month, receipt_nature, amount_entered, consideration, taxable_value, cgst, sgst, rate_pct, instrument_type, instrument_ref, cheque_status, doc_no, doc_series, bounced_on')
      .in('unit_id', unitIds).order('receipt_date'),
  ]);
  if (error) throw new Error(error.message);
  if (rErr) throw new Error(rErr.message);
  return { bookings: (b ?? []) as PhoneBooking[], receipts: (r ?? []) as PhoneReceipt[] };
}

export interface PhoneBuEvent {
  id: string; bu_date: string; bu_ref_no: string | null; status: string; posting_period: string; posted_at: string | null; scope: string;
}
export interface PhoneBuEventUnit {
  id: string; bu_event_id: string; unit_id: string; booked_at_cutoff: boolean; agreement_value: number;
  differential_value: number; differential_taxable_value: number; differential_cgst: number; differential_sgst: number; cut_off_source: string;
}

export async function loadPhoneBuEvents(projectId: string): Promise<{
  events: PhoneBuEvent[]; units: Record<string, PhoneBuEventUnit[]>; confirmations: Record<string, AgreementConfirmStatus[]>;
}> {
  const { data: ev, error } = await supabase.from('builder_bu_events').select('id, bu_date, bu_ref_no, status, posting_period, posted_at, scope')
    .eq('project_id', projectId).order('bu_date', { ascending: false });
  if (error) throw new Error(error.message);
  const events = (ev ?? []) as PhoneBuEvent[];
  if (!events.length) return { events, units: {}, confirmations: {} };
  const ids = events.map((e) => e.id);
  const [{ data: eu, error: euErr }, confirmations] = await Promise.all([
    supabase.from('builder_bu_event_units').select('id, bu_event_id, unit_id, booked_at_cutoff, agreement_value, differential_value, differential_taxable_value, differential_cgst, differential_sgst, cut_off_source').in('bu_event_id', ids),
    fetchAgreementConfirmations(ids),
  ]);
  if (euErr) throw new Error(euErr.message);
  const units: Record<string, PhoneBuEventUnit[]> = {};
  ((eu ?? []) as PhoneBuEventUnit[]).forEach((r) => { (units[r.bu_event_id] ||= []).push(r); });
  return { events, units, confirmations };
}

export interface PhoneAdjustments {
  reclassifications: { id: string; unit_id: string; status: string; from_rate_pct: number; to_rate_pct: number; total_differential_tax: number; posting_period: string }[];
  bounces: { id: string; unit_id: string; bounced_on: string; status: string; cgst: number; sgst: number; consideration: number }[];
  creditNotes: { id: string; unit_id: string; note_date: string; note_type: string; taxable_value: number; cgst: number; sgst: number; doc_no: string | null }[];
  cancellations: { id: string; unit_id: string; cancellation_date: string; status: string; total_received: number; refund_payable: number }[];
}

export async function loadPhoneAdjustments(projectId: string, unitIds: string[]): Promise<PhoneAdjustments> {
  const none = { data: [] as never[], error: null };
  const [rc, bo, cn, ca] = await Promise.all([
    unitIds.length ? supabase.from('builder_reclassifications').select('id, unit_id, status, from_rate_pct, to_rate_pct, total_differential_tax, posting_period').in('unit_id', unitIds) : none,
    supabase.from('builder_bounce_reversals').select('id, unit_id, bounced_on, status, cgst, sgst, consideration').eq('project_id', projectId),
    unitIds.length ? supabase.from('builder_credit_notes').select('id, unit_id, note_date, note_type, taxable_value, cgst, sgst, doc_no').in('unit_id', unitIds).order('note_date') : none,
    supabase.from('builder_cancellations').select('id, unit_id, cancellation_date, status, total_received, refund_payable').eq('project_id', projectId).order('cancellation_date'),
  ]);
  const failed = rc.error ?? bo.error ?? cn.error ?? ca.error;
  if (failed) throw new Error(failed.message);
  return {
    reclassifications: (rc.data ?? []) as PhoneAdjustments['reclassifications'],
    bounces: (bo.data ?? []) as PhoneAdjustments['bounces'],
    creditNotes: (cn.data ?? []) as PhoneAdjustments['creditNotes'],
    cancellations: (ca.data ?? []) as PhoneAdjustments['cancellations'],
  };
}
