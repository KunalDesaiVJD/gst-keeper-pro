import type { LiveTable } from './tables';

/** What approval_inbox() reads: the engine's requests, and the approvals that live on other screens. */
export const APPROVAL_TABLES: readonly LiveTable[] = [
  'approval_requests', 'approval_actions', 'approval_limits', 'approval_routes', 'gst_teams', 'gst_team_members', 'gst_team_clients',
  'clients', 'advance_setoff_overrides', 'annual_return_periods', 'builder_fsi_consents', 'builder_itc_reversal_workings', 'notice_drafts',
];
