// What a GSTR-3B draft and its push gate are read from, for the screens that
// show them live (docs/LIVE_UPDATES.md): fetchGstr3b with ITC Summary's
// auto-linked rows, and the database's gstr3b_push_gate.
import type { LiveTable } from '@/lib/live/tables';

export const GSTR3B_DRAFT_TABLES: readonly LiveTable[] = [
  'gstr1_data', 'itc_summaries', 'rcm_data', 'gstr3b_adjustments', 'builder_fsi_workings', 'builder_bu_events', 'filing_status',
  'bills_not_in_2b', 'twob_import_docs', 'clients',
];
export const GSTR3B_GATE_TABLES: readonly LiveTable[] = [
  'suspended_reco', 'gst_receivable_reco', 'manual_source_allowances', 'reco_opening_log', 'bills_not_in_2b', 'twob_ever_filed',
  'itc_summaries', 'gstr3b_adjustments', 'filing_status', 'clients',
];
/** Read again at most this often: each read goes over the whole return. */
export const GSTR3B_LIVE_GAP_MS = 15_000;
