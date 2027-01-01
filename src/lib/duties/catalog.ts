// The duties catalogue (Roles & Responsibilities, Phase 1, 14 Dec 2026).
//
// The firm's standing rule (13 Dec 2026): no role is ever hard-coded. Every
// role-restricted action is a DUTY, ticked in Settings → User Control → Roles &
// Responsibilities for a level (Firm Admin, GST Manager, every employee), a
// role (staff_positions) or one person for a while (gst_duty_grants). Code asks
// `can('<duty>')` (useAuth) or `gst_can('<duty>')` / `gst_require('<duty>')`
// (SQL), never `role === 'firm_admin'`.
//
// This list is mirrored row for row by the seed of
// supabase/migrations/20261217110000_duties.sql and the later migrations that
// add duties (20261218100000_helper_captcha_key.sql), in file order (table
// gst_duties, and gst_level_duties from `levels`): `node scripts/verify-duties.mjs` (run by
// `npm run typecheck`) fails when the two differ. Adding a duty: add it here,
// add the same row to the migration's seed (a new migration once that one is
// applied), then check `can('<key>')` where the action happens.
//
// `levels` is who holds the duty on day one, exactly as the code did before
// duties (the seed of gst_level_duties): firm_admin and gst_manager hold what
// they held, and `employee` means every employee, whatever their role, held it
// with no permission key. The permission keys of src/lib/permissionCatalog.ts
// are duties too, with the same key (positions keep holding them through
// staff_position_permissions).
//
// No imports: scripts/verify-duties.mjs loads this file with
// `node --experimental-strip-types`.

export type DutyRisk = 'routine' | 'sensitive' | 'critical';
export type DutyLevel = 'firm_admin' | 'gst_manager' | 'employee';

export type DutyModule =
  | 'clients' | 'reco' | 'returns' | 'annual' | 'advances' | 'builder' | 'notices'
  | 'reports' | 'emails' | 'assistant' | 'history' | 'staff' | 'security' | 'firm' | 'approvals' | 'helper';

export const DUTY_MODULES: { key: DutyModule; label: string }[] = [
  { key: 'clients', label: 'Clients' },
  { key: 'reco', label: '2B, ITC, RCM & update sheet' },
  { key: 'returns', label: 'Returns & filing' },
  { key: 'annual', label: 'Annual Return (GSTR-9 / 9C)' },
  { key: 'advances', label: 'Advances' },
  { key: 'builder', label: 'Builder' },
  { key: 'notices', label: 'Notices & litigation' },
  { key: 'reports', label: 'Reports & exports' },
  { key: 'emails', label: 'E-mails to clients' },
  { key: 'assistant', label: 'GST Assistant & AI' },
  { key: 'history', label: 'History, versions & unlocking' },
  { key: 'staff', label: 'Staff & roles' },
  { key: 'security', label: 'Sign-in security' },
  { key: 'firm', label: 'Firm settings & policies' },
  { key: 'approvals', label: 'Approvals' },
  { key: 'helper', label: 'GST Keeper Helper' },
];

export interface DutyDef {
  key: string;
  module: DutyModule;
  label: string;
  risk: DutyRisk;
  /** The screen key the action is done on (permissionCatalog's `needs`). */
  needs: string | null;
  description: string;
  /** Day-one holders by level (gst_level_duties seed). */
  levels: DutyLevel[];
}

const FA_GM: DutyLevel[] = ['firm_admin', 'gst_manager'];
const ALL: DutyLevel[] = ['firm_admin', 'gst_manager', 'employee'];
const FA: DutyLevel[] = ['firm_admin'];

// One row per duty: key, module, risk, label, needs, levels, description.
// Keep one row per line (scripts/verify-duties.mjs and the SQL seed follow this order).
const ROWS: [string, DutyModule, DutyRisk, string, string | null, DutyLevel[], string][] = [
  // Clients
  ['module_clients', 'clients', 'routine', 'Open Clients', null, FA_GM, 'The Clients list, Add Client and Edit Client screens'],
  ['add_clients', 'clients', 'routine', 'Add a client', null, ALL, 'Add a new client; one added by someone without Approve clients waits for approval'],
  ['add_edit_clients', 'clients', 'routine', 'Add / edit clients', 'module_clients', FA_GM, 'Add new clients and edit client records (Add Client, Edit Client)'],
  ['delete_clients', 'clients', 'critical', 'Delete clients', 'module_clients', FA_GM, 'Delete client records (held by the database too)'],
  ['edit_gstr1_import_mode', 'clients', 'sensitive', 'GSTR-1 import mode', 'module_clients', FA_GM, "Change how a client's GSTR-1 is prepared: JSON, Manual, or JSON + Manual (held by the database too)"],
  ['mark_client_inactive', 'clients', 'sensitive', 'Mark a client inactive', null, ALL, 'Mark a client inactive (or active again) and set the date it stops (held by the database too)'],
  ['switch_liberal_mode', 'clients', 'critical', 'Strict / Liberal 2B switch', null, FA_GM, "Switch a client's 2B Reconciliation between Strict and Liberal (held by the database too)"],
  ['export_client_credentials', 'clients', 'critical', 'Export portal credentials', 'module_clients', FA_GM, "Export clients' GST portal user IDs and passwords"],
  ['view_portal_passwords', 'clients', 'sensitive', 'See portal passwords', null, ALL, "Read a client's GST portal password (held by the database too)"],
  ['reset_client_passwords', 'clients', 'sensitive', "Reset a client's app password", null, ALL, "Set a client's app-login password or e-mail them a reset link"],
  ['view_client_password_log', 'clients', 'sensitive', 'Client password log', null, FA_GM, "See who reset a client's app password, and when"],

  // 2B, ITC, RCM & update sheet
  ['module_2b', 'reco', 'routine', 'Open 2B Reconciliation', null, FA_GM, 'Import 2B, 2B Reconciliation, Suspended Reco and GST Receivable Reco'],
  ['module_itc', 'reco', 'routine', 'Open ITC Summary', null, FA_GM, 'The ITC Summary screen'],
  ['module_rcm', 'reco', 'routine', 'Open RCM Summary', null, FA_GM, 'The RCM Summary screen'],
  ['module_update_sheet', 'reco', 'routine', 'Open GST Update Sheet', null, FA_GM, 'The GST Running Update sheet'],
  ['work_2b_import', 'reco', 'routine', 'Import 2B & post', 'module_2b', FA_GM, 'Import or pull 2B; the Import 2B saves that change the 2B Reconciliation ledger; bring a month\'s ledger up to date'],
  ['import_excel', 'reco', 'routine', 'Import Excel (2B Reconciliation)', 'module_2b', FA_GM, 'Import Excel into the 2B Reconciliation page (Liberal clients)'],
  ['delete_2b_rows', 'reco', 'sensitive', 'Delete 2B rows', 'module_2b', FA_GM, 'Delete 2B and books rows on Import 2B and 2B Reconciliation'],
  ['delete_carried_rows', 'reco', 'sensitive', 'Delete carried-forward rows', 'module_2b', FA_GM, 'Delete a row carried forward from an earlier month on 2B Reconciliation'],
  ['clear_data', 'reco', 'critical', 'Clear data', 'module_2b', FA_GM, "Wipe a period's 2B / ITC / RCM / Suspended Reco data (Clear Data)"],
  ['edit_locked_sheets', 'reco', 'critical', 'Edit locked months', null, FA, 'Edit a filed (locked) month and carried-forward rows on 2B Reconciliation, ITC Summary and RCM Summary, and a Strict client\'s 2B Reconciliation directly'],
  ['change_prior_books', 'reco', 'critical', 'Change a filed month\'s books', 'module_2b', FA_GM, 'Change books entries of a month whose GSTR-3B is filed (previewed, carried to later months)'],
  ['reopen_filed_month', 'reco', 'critical', 'Reopen a filed month', 'module_2b', FA_GM, 'Reopen a return marked Filed by mistake, with a reason'],
  ['carry_rerun', 'reco', 'sensitive', 'Re-run carry forward', 'module_2b', FA_GM, 'Re-run the carry forward of a filed month (previewed, one month at a time)'],
  ['manual_override', 'reco', 'critical', 'Override opening balances', 'module_2b', FA_GM, 'Override a Suspended Reco or GST Receivable Reco opening balance, with a reason'],
  ['edit_itc_summary', 'reco', 'routine', 'Edit ITC Summary cells', 'module_itc', ALL, 'Type into the ITC Summary cells that are not filled from 2B'],
  ['edit_rcm_summary', 'reco', 'routine', 'Edit RCM Summary cells', 'module_rcm', ALL, 'Type into the RCM Summary cells'],
  ['edit_suspended_reco', 'reco', 'routine', 'Edit Suspended Reco cells', 'module_2b', ALL, 'Type into the Suspended Reco and GST Receivable Reco cells'],
  ['manage_rcm_masters', 'reco', 'routine', 'RCM masters', 'module_rcm', FA_GM, 'Add, edit and delete RCM expense masters'],
  ['edit_update_sheet', 'reco', 'routine', 'Edit GST Running Update', 'module_update_sheet', FA_GM, 'Edit entries on the GST Running Update sheet'],

  // Returns & filing
  ['module_gstr1', 'returns', 'routine', 'Open GSTR-1', null, FA_GM, 'The GSTR-1 screen: import, prepare and upload'],
  ['module_gstr3b', 'returns', 'routine', 'Open GSTR-3B', null, FA_GM, 'The GSTR-3B screen and its push history'],
  ['module_filing_status', 'returns', 'routine', 'Open Filing Status', null, FA_GM, 'The Filing Status screen: who has filed what, ARNs and return PDFs'],
  ['import_gstr1_json', 'returns', 'routine', 'Import GSTR-1 JSON', 'module_gstr1', ALL, "Import a client's GSTR-1 JSON or Excel on the GSTR-1 screen"],
  ['gstr3b_adjustments', 'returns', 'sensitive', 'GSTR-3B adjustments', 'module_gstr3b', FA_GM, 'The GSTR-3B Adjustments screen: adjustments carried into a GSTR-3B'],
  ['edit_filing_status', 'returns', 'sensitive', 'Filing status & portal push', 'module_filing_status', FA_GM, 'Change filing status, tick NIL, and push GSTR-1 / GSTR-3B to the GST portal'],
  ['delete_return_data', 'returns', 'sensitive', 'Delete return data', 'module_gstr1', FA_GM, "Delete a period's GSTR-1 data and rows of the GST Running Update"],
  ['allow_manual_source', 'returns', 'critical', 'Allow a manual upload', 'module_filing_status', FA, 'Allow a return (or an opening) to be entered by hand once when a pull cannot be done, with a reason'],
  ['unfile_returns', 'returns', 'critical', 'Take a return off Filed', 'module_filing_status', FA, 'Take a return off Filed, clearing its ARN and source'],
  ['approve_direct_filing', 'returns', 'critical', 'Approve direct filing', 'module_filing_status', FA, 'Decide requests to file a return directly on the portal, past the app'],
  ['decide_pull_conflict', 'returns', 'sensitive', 'Decide pull conflicts', 'module_filing_status', FA, 'Accept or refuse a pulled filing that differs from what the app holds'],

  // Annual Return
  ['module_annual_return', 'annual', 'routine', 'Open Annual Return', null, FA_GM, 'GSTR-9 / 9C workings: prepare and verify the workings allotted to them'],
  ['allot_annual', 'annual', 'sensitive', 'Allot annual workings', 'module_annual_return', FA_GM, 'Allot the preparer, verifier and reviewer of a GSTR-9 / 9C working; withdraw or send back others\' sign-offs'],
  ['review_lock_annual', 'annual', 'critical', 'Review & lock annual workings', 'module_annual_return', FA_GM, 'Verify any working, review and lock the year'],
  ['override_annual_signoff', 'annual', 'critical', 'Lock past the three-person rule', 'module_annual_return', FA, 'Review and lock a working the reviewer prepared or verified, with a reason'],
  ['edit_annual_source_figures', 'annual', 'critical', 'Type over source figures', 'module_annual_return', FA, 'Type over a figure that comes from the portal or another working'],
  ['edit_annual_gstr1a_effect', 'annual', 'sensitive', 'GSTR-1A effect', 'module_annual_return', FA_GM, 'Type the GSTR-1A effect on GSTR-9 Tables 4 and 5'],
  ['set_annual_applicability', 'annual', 'sensitive', 'Override GSTR-9 / 9C applicability', 'module_annual_return', FA, 'Set a client Required / Not required for GSTR-9 / 9C against the turnover'],
  ['close_builder_advance_year', 'annual', 'sensitive', 'Close a builder advance year', 'module_annual_return', FA_GM, "Close a year of a builder's advance roll-forward"],
  ['reopen_builder_advance_year', 'annual', 'critical', 'Reopen a builder advance year', 'module_annual_return', FA, "Reopen a closed year of a builder's advance roll-forward"],

  // Advances
  ['module_advances', 'advances', 'routine', 'Open Advances', null, FA_GM, 'The Advances screen: the advance register and set-offs'],
  ['manage_advance_register', 'advances', 'routine', 'Advance register', 'module_advances', FA_GM, 'Add and edit advance receipt vouchers and their set-off against invoices'],
  ['override_advance_setoff', 'advances', 'sensitive', 'Request set-off override', 'module_advances', FA_GM, 'Ask to file past a blocked advance set-off check'],
  ['approve_advance_override', 'advances', 'critical', 'Approve set-off override', 'module_advances', FA_GM, 'Let a return out past a blocked advance set-off check (never your own request)'],

  // Builder
  ['module_builder', 'builder', 'routine', 'Open Builder', null, FA_GM, 'The Builder workspace, its projects, returns and Builder Reports'],
  ['manage_builder_projects', 'builder', 'routine', 'Builder projects', 'module_builder', FA_GM, 'Create and edit projects, blocks and client-level GST elections'],
  ['delete_builder_projects', 'builder', 'sensitive', 'Delete builder projects', 'module_builder', FA_GM, 'Delete a builder project'],
  ['manage_builder_units', 'builder', 'routine', 'Builder units', 'module_builder', FA_GM, 'Add and edit units, charge heads and opening balances'],
  ['change_unit_type_with_activity', 'builder', 'sensitive', 'Change a used unit\'s type', 'module_builder', FA, 'Change the type of a unit that already has bookings or receipts'],
  ['enter_builder_receipts', 'builder', 'routine', 'Bookings & receipts', 'module_builder', FA_GM, 'Record bookings, advances, receipts and milestone invoices'],
  ['post_bu_event', 'builder', 'sensitive', 'Post BU events', 'module_builder', FA_GM, 'Create BU events and post the unit-wise differential'],
  ['override_bu_agreement', 'builder', 'critical', 'Accept BU agreement value', 'module_builder', FA_GM, "Accept a unit's agreement value at BU without the client's confirmation (with a reason)"],
  ['override_bu_no_reason', 'builder', 'sensitive', 'Accept BU value without a reason', 'module_builder', FA, 'Accept a BU agreement value without giving a reason'],
  ['post_builder_adjustments', 'builder', 'sensitive', 'Builder adjustments', 'module_builder', FA_GM, 'Cancellations, conversions, credit notes, refunds and bounce reversals'],
  ['mark_builder_drc03_filed', 'builder', 'sensitive', 'Mark builder DRC-03 filed', 'module_builder', FA_GM, 'Mark the DRC-03 of a posted builder adjustment filed, with its ARN'],
  ['reverse_builder_adjustments', 'builder', 'critical', 'Reverse builder adjustments', 'module_builder', FA, 'Reverse a posted builder adjustment, with a reason'],
  ['approve_fsi_consent', 'builder', 'critical', 'Approve FSI consent', 'module_builder', FA_GM, "Sign off a client's written instruction to skip RCM on TDR / FSI"],
  ['approve_builder_itc_reversal', 'builder', 'critical', 'Approve builder ITC reversal', 'module_builder', FA, 'Approve or withdraw a Builder ITC Reversal working'],
  ['edit_builder_locked_fields', 'builder', 'critical', 'Correct fetched builder figures', 'module_builder', FA, 'Correct ITC Reversal figures fetched from a filed GSTR-9'],
  ['view_builder_reports', 'builder', 'routine', 'Builder reports', 'module_builder', FA_GM, 'Working papers and their Excel / PDF exports'],

  // Notices & litigation
  ['module_notices', 'notices', 'routine', 'Open Notices & Litigation', null, FA_GM, 'Notices, cases, calendar, refunds, DRC-03 and litigation'],
  ['edit_notice_status', 'notices', 'routine', 'Edit notice status', 'module_notices', FA_GM, 'Open / close notices, priority, and reply / order / submission details'],
  ['sign_off_law_library', 'notices', 'sensitive', 'Sign off the GST law library', 'module_notices', FA_GM, 'Mark a law library authority verified against its source (or withdraw that), so replies may cite it'],
  ['draft_appeals', 'notices', 'routine', 'Draft appeals', 'module_notices', ALL, 'Draft the statement of facts, grounds of appeal and written submission of an appeal'],
  ['manage_notice_settings', 'notices', 'sensitive', 'Notice types, law rules & officers', 'module_notices', FA_GM, 'Notice types, law rules and the officers list (Notices · Settings)'],
  ['manage_notice_cases', 'notices', 'sensitive', 'Hide or close cases', 'module_notices', FA_GM, 'Hide a case handled elsewhere, close a case for good, link against the law with a reason'],
  ['manage_notice_alerts', 'notices', 'critical', 'Notice alerts, autopilot & Reply Factory', 'module_notices', FA_GM, 'Switch notice alerts and the portal autopilot, and change Reply Factory settings (templates, rules, AI reading, learning, consent, engagement letters)'],
  ['approve_notice_replies', 'notices', 'sensitive', 'Approve notice replies', 'module_notices', FA_GM, 'Approve a reply draft in partner review'],

  // Reports & exports
  ['module_reports', 'reports', 'routine', 'Open Reports', null, FA_GM, 'The Reports Hub: every report, pulled from the portal'],
  ['export_reports', 'reports', 'routine', 'Download Reports Hub exports', 'module_reports', ALL, 'Download a Reports Hub report as Excel or PDF'],
  ['export_data', 'reports', 'routine', 'Export data', null, FA_GM, 'Download Excel / PDF exports from GST, reconciliation and notice pages'],

  // E-mails to clients
  ['send_client_emails', 'emails', 'sensitive', 'Send client e-mails', null, FA_GM, 'Send GST reminders and e-invoice threshold letters to clients'],
  ['manage_email_templates', 'emails', 'sensitive', 'E-mail templates & reminder rules', null, FA_GM, 'Edit e-mail templates and switch reminder rules on or off'],

  // GST Assistant & AI
  ['module_assistant', 'assistant', 'routine', 'Use the GST Assistant', null, FA_GM, "The side panel (Ctrl J): answers, guided walks and filling a screen's fields"],
  ['manage_assistant_settings', 'assistant', 'sensitive', 'GST Assistant settings', null, FA_GM, "Switch the GST Assistant and its form filling on or off, and see everyone's tokens"],
  ['manage_ai_api_key', 'assistant', 'critical', 'Claude API key', null, FA_GM, 'Save or remove the Claude API key (with your own password)'],

  // History, versions & unlocking
  ['view_version_history', 'history', 'routine', 'Version history', null, FA_GM, 'Open saved versions of 2B, ITC, RCM and the GST Running Update'],
  ['restore_versions', 'history', 'critical', 'Restore saved versions', null, FA, 'Restore a saved version of 2B, ITC, RCM or the GST Running Update'],
  ['delete_versions', 'history', 'critical', 'Delete saved versions', null, FA, 'Delete a saved version'],
  ['view_change_history', 'history', 'routine', 'Change history', null, FA_GM, 'See who changed what on the GST working pages, and when (Change history, History buttons)'],
  ['unlock_sheets', 'history', 'sensitive', 'Unlock sheets', null, FA_GM, 'Unlock locked filing records, RCM and annual return workings'],

  // Staff & roles
  ['manage_employees', 'staff', 'sensitive', 'Manage employees', null, FA_GM, "Add and remove employee accounts and reset employees' passwords"],
  ['manage_roles', 'staff', 'critical', 'Roles & responsibilities', null, FA_GM, 'Roles, who holds them, the duties ticked for each level and role, grants to one person, and teams'],
  ['change_staff_level', 'staff', 'critical', 'GST Manager level', null, FA, 'Give or take away the GST Manager level; log out or remove a GST Manager'],
  ['reset_staff_passwords', 'staff', 'sensitive', 'Reset staff passwords', null, FA_GM, "Set a staff member's password"],
  ['manage_client_allotment', 'staff', 'sensitive', 'Client allotment', null, FA_GM, 'Limit an employee to allotted clients (User Control → Client access)'],
  ['manage_chat_groups', 'staff', 'routine', 'Chat group members', null, FA_GM, 'See the members of a staff chat group'],

  // Sign-in security
  ['view_signin_security', 'security', 'sensitive', 'Sign-in security', null, FA_GM, 'See sign-in activity, trusted devices and extension devices (User Control → Sign-in security)'],
  ['require_client_totp', 'security', 'critical', 'Client authenticator rule', null, FA, 'Require clients to use an authenticator app'],
  ['view_admin_alerts', 'security', 'sensitive', 'Administrator alerts', null, FA, 'See and clear the administrator\'s alerts (new clients, new users, many IP addresses)'],

  // Firm settings & policies
  ['manage_firm_settings', 'firm', 'critical', 'Firm profile', null, FA, "The firm's name, registration, address, partner, e-mail and logo"],
  ['manage_policies', 'firm', 'critical', 'Controls & policies', null, FA, 'Settings → Controls: strict / approval / liberal per policy, for the firm, a group or a client'],

  // Approvals
  ['approve_clients', 'approvals', 'critical', 'Approve clients', null, FA, 'Approve or reject a client added by someone else'],
  ['approve_returns', 'approvals', 'critical', 'Approve returns requests', null, FA_GM, 'Approve requests on returns and filing'],
  ['approve_reco', 'approvals', 'critical', 'Approve reconciliation requests', null, FA_GM, 'Approve requests on 2B, ITC, RCM and the recos'],
  ['approve_annual', 'approvals', 'critical', 'Approve annual return requests', null, FA_GM, 'Approve requests on GSTR-9 / 9C workings'],
  ['approve_notices', 'approvals', 'critical', 'Approve notices requests', null, FA_GM, 'Approve requests on notices and litigation'],
  ['approve_builder', 'approvals', 'critical', 'Approve builder requests', null, FA_GM, 'Approve requests on the Builder module'],
  ['approve_any', 'approvals', 'critical', 'Approve any request', null, FA, 'Approve any request, and the escalated ones'],

  // GST Keeper Helper: seeded by 20261218100000_helper_captcha_key.sql
  ['helper_captcha_key_manage', 'helper', 'critical', 'Manage the Helper CAPTCHA key', null, FA, "Save or remove the CAPTCHA service key that paired GST Keeper Helper PCs put into the firm's CAPTCHA extension"],
  // Annual return: seeded by 20261219110000_annual_return_prior_fy_supplies.sql
  ['edit_annual_prior_fy_supplies', 'annual', 'sensitive', 'Previous FY supplies in GSTR-9', 'module_annual_return', FA_GM, "Take an earlier FY's supplies declared in this FY's returns off GSTR-9 Tables 4 and 5"],
  // Annual return: seeded by 20261219120000_annual_return_additional_liability.sql
  ['edit_annual_additional_liability', 'annual', 'sensitive', 'Additional liability in GSTR-9', 'module_annual_return', FA_GM, "Declare in GSTR-9 Table 4 a supply the GSTR-1 / 3B left out, its tax paid by DRC-03"],
  // Annual return: seeded by 20261219200000_annual_return_verified_freeze.sql
  ['withdraw_annual_verification', 'annual', 'critical', "Withdraw another's verification", 'module_annual_return', FA, 'Withdraw, or send back, a GSTR-9 / 9C verification another person gave, with a reason (otherwise only the verifier can)'],
  ['return_annual_working', 'annual', 'sensitive', 'Return annual workings for changes', 'module_annual_return', FA_GM, 'Return a GSTR-9 / 9C working under review to its preparer or verifier for changes; only that person can edit it until they submit it again'],
  // Sign-in security: seeded by 20261219230500_phone_app_foundations.sql (checked by auth-session at a phone sign-in)
  ['use_phone_app', 'security', 'routine', 'Use the phone app', null, ALL, 'Sign in to GST Keeper on a phone; pulling from and pushing to the GST portal stays on the desktop'],
  // Annual return: seeded by 20261220100000_annual_return_interest_date.sql
  ['set_annual_interest_date', 'annual', 'routine', 'Set the interest date', 'module_annual_return', ALL, 'Enter the date interest u/s 50 runs to in a GSTR-9 / 9C working (Rule 42 / 43, Rule 86B, write-offs, Payables); open even when the working is verified, as it is not a figure of the return'],
  // Annual return: seeded by 20261220110000_annual_return_signed_edit.sql
  ['edit_annual_prepared', 'annual', 'sensitive', 'Edit a prepared working', 'module_annual_return', FA_GM, 'Change a GSTR-9 / 9C working after it is marked prepared, without taking it back; every change is logged and shown to the verifier'],
  ['edit_annual_verified', 'annual', 'critical', 'Edit a verified working', 'module_annual_return', FA, 'Change a GSTR-9 / 9C working after it is verified, without withdrawing the verification; every change is logged and shown to the reviewer'],
  // Annual return: seeded by 20261225100000_annual_return_r86b_client.sql
  ['exempt_annual_rule86b', 'annual', 'critical', "Rule 86B: client's decision", 'module_annual_return', FA, "Record a client's mailed decision not to pay the Rule 86B shortfall; it is shown but no longer carried to Payables (not an exception of the rule)"],
  // Annual return: seeded by 20261231100000_annual_return_after_pull_edits.sql
  ['edit_annual_hsn_signed', 'annual', 'sensitive', 'Edit HSN after sign-off', 'module_annual_return', FA_GM, 'Add or change GSTR-9 Tables 17 and 18 (HSN) in a prepared, verified or locked working; no other figure opens, and every change is logged and shown'],
  ['edit_annual_reasons_signed', 'annual', 'sensitive', 'Edit reasons after sign-off', 'module_annual_return', FA_GM, 'Write or change the reasons of differences and the GSTR-9C reasons tables in a prepared, verified or locked working; no figure opens, and every change is logged and shown'],
  ['remove_annual_setoff_locked', 'annual', 'sensitive', 'Remove a DRC-03 after the lock', 'module_annual_return', FA_GM, 'Remove a DRC-03 or GSTR-3B set-off of a locked GSTR-9 / 9C working, with a reason; the payable opens again at once'],
  // Annual return: seeded by 20261231140000_annual_file_needs_lock.sql
  ['allow_annual_filing_unlocked', 'annual', 'critical', 'Allow filing without the lock', 'module_annual_return', FA, "Let one client's GSTR-9 / 9C be filed before its working is reviewed and locked, with a reason, for 2 days; it is recorded and alerted"],
  // Reports: seeded by 20261231160000_vendor_risk_decisions.sql
  ['decide_vendor_risk', 'reports', 'sensitive', 'Decide on a vendor risk', 'module_reports', FA_GM, 'Record or take back the answer on a point of the Vendor GSTIN Risk Report (IRN seen, exempt, ITC reversed), so it is not asked again'],
  // Sign-in security: seeded by 20261231170000_signin_places.sql
  ['set_signin_places', 'security', 'critical', 'Set how many computers a person may use', null, FA, 'Let a person stay signed in on more than one computer at a time (User Control → Sign-in security)'],
  // Annual return: seeded by 20261231190000_annual_return_rule4243_override.sql
  ['override_annual_rule4243', 'annual', 'critical', 'Override Rule 42 / 43 reversal', 'module_annual_return', FA, "Type the year's final Rule 42 / 43 ITC reversal over the computed one, with a reason; it goes to GSTR-9 7C / 7D, Payables and interest"],
  // Annual return: seeded by 20270101120000_annual_return_interest_overrides.sql
  ['exclude_annual_interest', 'annual', 'sensitive', 'Leave out an interest line', 'module_annual_return', FA_GM, 'Leave an interest u/s 50 line out of Payables of a GSTR-9 / 9C working for good, with a reason, or bring it back; it stays out through every recalculation and pull'],
  ['amend_annual_interest', 'annual', 'sensitive', 'Amend an interest amount', 'module_annual_return', FA_GM, 'Type the amount of an interest u/s 50 line of Payables of a GSTR-9 / 9C working over the one worked out, with a reason, or take it off; it stands through every recalculation and pull'],
  // Annual return: seeded by 20270102100000_annual_books_tally.sql
  ['match_tally_company', 'annual', 'sensitive', 'Match a Tally company to a client', 'module_annual_return', FA_GM, 'Confirm which company open in Tally is which client, so its books can be read for GSTR-9 / 9C, or take the match off'],
  ['read_tally_books', 'annual', 'sensitive', 'Read Tally and prepare 9/9C', 'module_annual_return', FA_GM, "Read a matched client's ledgers, entries and narrations from Tally on this PC into its GSTR-9 / 9C working"],
  // Annual return: seeded by 20270104100000_annual_last_year.sql
  ['edit_annual_last_year_figures', 'annual', 'critical', 'Edit figures brought from last year', 'module_annual_return', FA, "Change a figure of a GSTR-9 / 9C working that was filled from last year's return (opening advances and unbilled revenue, last year's ITC, Annexure-4, Table 14), with a reason, or put last year's figure back"],
];

export const DUTIES: DutyDef[] = ROWS.map(([key, module, risk, label, needs, levels, description]) => ({
  key, module, risk, label, needs, levels, description,
}));

export const DUTY_KEYS: string[] = DUTIES.map((d) => d.key);
export const DUTY_BY_KEY: Map<string, DutyDef> = new Map(DUTIES.map((d) => [d.key, d]));
export const dutyLabel = (key: string): string => DUTY_BY_KEY.get(key)?.label ?? key;
export const dutiesInModule = (m: DutyModule): DutyDef[] => DUTIES.filter((d) => d.module === m);

/** The duties a level held on day one (used when the database has no gst_my_duties yet). */
export const levelDuties = (level: string): string[] => DUTIES.filter((d) => (d.levels as string[]).includes(level)).map((d) => d.key);

/** Duties the Firm Admin level never loses (no lock-out). */
export const FIRM_ADMIN_FIXED: string[] = ['manage_roles'];

/** "Deputy Firm Admin": every duty but the firm's own settings and policies. */
export const DEPUTY_FIRM_ADMIN_EXCLUDES: string[] = ['manage_policies', 'manage_firm_settings'];

/** "Reviewer / Approver": opens every screen and approves; changes no working. */
export const REVIEWER_APPROVER_DUTIES: string[] = [
  ...DUTIES.filter((d) => d.key.startsWith('module_')).map((d) => d.key),
  'approve_returns', 'approve_reco', 'approve_annual', 'approve_notices', 'approve_builder', 'approve_any',
  'approve_notice_replies', 'review_lock_annual', 'view_version_history', 'view_change_history', 'export_data', 'export_reports',
];

export const RISK_LABEL: Record<DutyRisk, string> = { routine: 'Routine', sensitive: 'Sensitive', critical: 'Critical' };
