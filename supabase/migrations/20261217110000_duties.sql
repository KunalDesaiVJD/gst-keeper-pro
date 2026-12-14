-- Roles & responsibilities, Phase 1: duties (14 Dec 2026).
--
-- The firm's standing rule (13 Dec 2026): no role is ever hard-coded. Every
-- role-restricted action is a DUTY, ticked in Settings → User Control → Roles &
-- Responsibilities. Code asks gst_can(duty) / gst_require(duty) here and
-- can(duty) in the app, never `role = 'firm_admin'`.
-- Contract: docs/ROLES_DUTIES_CONTRACT.md (Phase 1; "Phase 1 as built").
--
-- Who holds a duty:
--   * a level (gst_level_duties: firm_admin, gst_manager, and `employee` = every
--     employee), seeded so that on day one everybody holds exactly what the code
--     gave them before; the Firm Admin level never loses manage_roles;
--   * a role (staff_positions → staff_position_permissions, as today: the
--     permission keys are duties with the same key), and a person's extras
--     (user_permissions, as today);
--   * one person for a while (gst_duty_grants: expiry, reason, optional team);
--     a grant with a team holds only for that team's clients (gst_teams,
--     gst_team_members, gst_team_clients).
--
-- Reads: gst_can, gst_require, gst_my_duties, gst_my_scoped_duties,
-- gst_duty_holders. Writes only through gst_duty_set_level, gst_duty_grant,
-- gst_duty_revoke, gst_team_save, gst_team_delete (each needs manage_roles, and
-- the duty itself: nobody hands on a duty they do not hold), logged in
-- gst_duty_log. Roles' own ticks stay table writes from User Control, now held
-- by the trigger staff_positions_duty_guard (manage_roles).
--
-- Held in the database from here (each lets the service role, pg_cron and
-- migrations through, gst_internal_call()):
--   delete a client (delete_clients), the Strict / Liberal switch
--   (switch_liberal_mode), the GSTR-1 import mode (edit_gstr1_import_mode),
--   marking a client inactive (mark_client_inactive), roles and their ticks
--   (manage_roles), portal passwords (view_portal_passwords), and the helpers
--   twob__staff_may, filing__can_edit, staff_require_employee_manager,
--   builder_bu_confirm_may_send, notice_case_admin (manage_notice_cases),
--   auth_require_manager (view_signin_security), annual_return_actor
--   (unlock_sheets), gst_staff_can, client_approver_level (approve_clients)
--   and admin_alert_viewer (view_admin_alerts), which now read the duties.
--   The other functions that check a level by name keep doing so until each is
--   moved to gst_require (listed in the contract's "Phase 1 as built").
--
-- Idempotent: safe to run again (a level's ticks are seeded once per duty,
-- so a re-run never puts back a tick the firm took off). No row ids, no
-- addresses, no firm name.

SET lock_timeout = '10s';

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.gst_duties (
  key         text PRIMARY KEY,
  module      text NOT NULL,
  label       text NOT NULL,
  risk        text NOT NULL CHECK (risk IN ('routine', 'sensitive', 'critical')),
  needs       text NULL,
  description text NOT NULL DEFAULT '',
  sort        int  NOT NULL DEFAULT 1000,
  seeded_at   timestamptz NULL
);

CREATE TABLE IF NOT EXISTS public.gst_level_duties (
  level      public.app_role NOT NULL,
  duty       text NOT NULL REFERENCES public.gst_duties(key) ON DELETE CASCADE,
  set_by     uuid NULL,
  set_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (level, duty)
);

CREATE TABLE IF NOT EXISTS public.gst_teams (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL CHECK (btrim(name) <> ''),
  created_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS gst_teams_name_uq ON public.gst_teams (lower(btrim(name)));

CREATE TABLE IF NOT EXISTS public.gst_team_members (
  team_id uuid NOT NULL REFERENCES public.gst_teams(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX IF NOT EXISTS gst_team_members_user_idx ON public.gst_team_members (user_id);

CREATE TABLE IF NOT EXISTS public.gst_team_clients (
  team_id   uuid NOT NULL REFERENCES public.gst_teams(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, client_id)
);
CREATE INDEX IF NOT EXISTS gst_team_clients_client_idx ON public.gst_team_clients (client_id);

CREATE TABLE IF NOT EXISTS public.gst_duty_grants (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL,
  duty       text NOT NULL REFERENCES public.gst_duties(key) ON DELETE CASCADE,
  team_id    uuid NULL REFERENCES public.gst_teams(id) ON DELETE CASCADE,
  expires_at timestamptz NULL,
  reason     text NOT NULL CHECK (btrim(reason) <> ''),
  granted_by uuid NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz NULL,
  revoked_by uuid NULL,
  revoke_reason text NULL
);
CREATE INDEX IF NOT EXISTS gst_duty_grants_user_idx ON public.gst_duty_grants (user_id, duty) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.gst_duty_log (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid NULL,
  actor_name  text NULL,
  action      text NOT NULL,   -- level_on | level_off | grant | revoke | team_save | team_delete
  level       text NULL,
  duty        text NULL,
  user_id     uuid NULL,
  team_id     uuid NULL,
  grant_id    uuid NULL,
  reason      text NULL,
  detail      jsonb NULL
);
CREATE INDEX IF NOT EXISTS gst_duty_log_at_idx ON public.gst_duty_log (at DESC);

-- RLS: staff read; no write policy (writes go through the functions below).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['gst_duties', 'gst_level_duties', 'gst_teams', 'gst_team_members',
                           'gst_team_clients', 'gst_duty_grants', 'gst_duty_log'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    EXECUTE format('DROP POLICY IF EXISTS gst_session_staff_select ON public.%I', t);
    EXECUTE format('CREATE POLICY gst_session_staff_select ON public.%I AS PERMISSIVE FOR SELECT TO anon, authenticated '
                   'USING ((select public.gst_is_staff()))', t);
  END LOOP;
END $$;
GRANT USAGE, SELECT ON SEQUENCE public.gst_duty_log_id_seq TO service_role;

-- gst_team_clients names clients: the allotment / approval guard of
-- 20261211100000 section 5, for this table.
DROP POLICY IF EXISTS staff_client_scope_guard ON public.gst_team_clients;
CREATE POLICY staff_client_scope_guard ON public.gst_team_clients AS RESTRICTIVE FOR ALL TO public
  USING (client_id IS NULL OR (((SELECT public.gst_actor_client_scope()) IS NULL OR client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[]))
         AND NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))))
  WITH CHECK (client_id IS NULL OR (((SELECT public.gst_actor_client_scope()) IS NULL OR client_id = ANY ((SELECT public.gst_actor_client_scope())::uuid[]))
         AND NOT (client_id = ANY ((SELECT public.gst_actor_hidden_clients())::uuid[]))));

-- ---------------------------------------------------------------------------
-- 2. The catalogue (mirrors src/lib/duties/catalog.ts; scripts/verify-duties.mjs)
-- ---------------------------------------------------------------------------
INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES
  ('module_clients', 'clients', 'Open Clients', 'routine', NULL, 'The Clients list, Add Client and Edit Client screens', 10),
  ('add_clients', 'clients', 'Add a client', 'routine', NULL, 'Add a new client; one added by someone without Approve clients waits for approval', 20),
  ('add_edit_clients', 'clients', 'Add / edit clients', 'routine', 'module_clients', 'Add new clients and edit client records (Add Client, Edit Client)', 30),
  ('delete_clients', 'clients', 'Delete clients', 'critical', 'module_clients', 'Delete client records (held by the database too)', 40),
  ('edit_gstr1_import_mode', 'clients', 'GSTR-1 import mode', 'sensitive', 'module_clients', 'Change how a client''s GSTR-1 is prepared: JSON, Manual, or JSON + Manual (held by the database too)', 50),
  ('mark_client_inactive', 'clients', 'Mark a client inactive', 'sensitive', NULL, 'Mark a client inactive (or active again) and set the date it stops (held by the database too)', 60),
  ('switch_liberal_mode', 'clients', 'Strict / Liberal 2B switch', 'critical', NULL, 'Switch a client''s 2B Reconciliation between Strict and Liberal (held by the database too)', 70),
  ('export_client_credentials', 'clients', 'Export portal credentials', 'critical', 'module_clients', 'Export clients'' GST portal user IDs and passwords', 80),
  ('view_portal_passwords', 'clients', 'See portal passwords', 'sensitive', NULL, 'Read a client''s GST portal password (held by the database too)', 90),
  ('reset_client_passwords', 'clients', 'Reset a client''s app password', 'sensitive', NULL, 'Set a client''s app-login password or e-mail them a reset link', 100),
  ('view_client_password_log', 'clients', 'Client password log', 'sensitive', NULL, 'See who reset a client''s app password, and when', 110),
  ('module_2b', 'reco', 'Open 2B Reconciliation', 'routine', NULL, 'Import 2B, 2B Reconciliation, Suspended Reco and GST Receivable Reco', 120),
  ('module_itc', 'reco', 'Open ITC Summary', 'routine', NULL, 'The ITC Summary screen', 130),
  ('module_rcm', 'reco', 'Open RCM Summary', 'routine', NULL, 'The RCM Summary screen', 140),
  ('module_update_sheet', 'reco', 'Open GST Update Sheet', 'routine', NULL, 'The GST Running Update sheet', 150),
  ('work_2b_import', 'reco', 'Import 2B & post', 'routine', 'module_2b', 'Import or pull 2B; the Import 2B saves that change the 2B Reconciliation ledger; bring a month''s ledger up to date', 160),
  ('import_excel', 'reco', 'Import Excel (2B Reconciliation)', 'routine', 'module_2b', 'Import Excel into the 2B Reconciliation page (Liberal clients)', 170),
  ('delete_2b_rows', 'reco', 'Delete 2B rows', 'sensitive', 'module_2b', 'Delete 2B and books rows on Import 2B and 2B Reconciliation', 180),
  ('delete_carried_rows', 'reco', 'Delete carried-forward rows', 'sensitive', 'module_2b', 'Delete a row carried forward from an earlier month on 2B Reconciliation', 190),
  ('clear_data', 'reco', 'Clear data', 'critical', 'module_2b', 'Wipe a period''s 2B / ITC / RCM / Suspended Reco data (Clear Data)', 200),
  ('edit_locked_sheets', 'reco', 'Edit locked months', 'critical', NULL, 'Edit a filed (locked) month and carried-forward rows on 2B Reconciliation, ITC Summary and RCM Summary, and a Strict client''s 2B Reconciliation directly', 210),
  ('change_prior_books', 'reco', 'Change a filed month''s books', 'critical', 'module_2b', 'Change books entries of a month whose GSTR-3B is filed (previewed, carried to later months)', 220),
  ('reopen_filed_month', 'reco', 'Reopen a filed month', 'critical', 'module_2b', 'Reopen a return marked Filed by mistake, with a reason', 230),
  ('carry_rerun', 'reco', 'Re-run carry forward', 'sensitive', 'module_2b', 'Re-run the carry forward of a filed month (previewed, one month at a time)', 240),
  ('manual_override', 'reco', 'Override opening balances', 'critical', 'module_2b', 'Override a Suspended Reco or GST Receivable Reco opening balance, with a reason', 250),
  ('edit_itc_summary', 'reco', 'Edit ITC Summary cells', 'routine', 'module_itc', 'Type into the ITC Summary cells that are not filled from 2B', 260),
  ('edit_rcm_summary', 'reco', 'Edit RCM Summary cells', 'routine', 'module_rcm', 'Type into the RCM Summary cells', 270),
  ('edit_suspended_reco', 'reco', 'Edit Suspended Reco cells', 'routine', 'module_2b', 'Type into the Suspended Reco and GST Receivable Reco cells', 280),
  ('manage_rcm_masters', 'reco', 'RCM masters', 'routine', 'module_rcm', 'Add, edit and delete RCM expense masters', 290),
  ('edit_update_sheet', 'reco', 'Edit GST Running Update', 'routine', 'module_update_sheet', 'Edit entries on the GST Running Update sheet', 300),
  ('module_gstr1', 'returns', 'Open GSTR-1', 'routine', NULL, 'The GSTR-1 screen: import, prepare and upload', 310),
  ('module_gstr3b', 'returns', 'Open GSTR-3B', 'routine', NULL, 'The GSTR-3B screen and its push history', 320),
  ('module_filing_status', 'returns', 'Open Filing Status', 'routine', NULL, 'The Filing Status screen: who has filed what, ARNs and return PDFs', 330),
  ('import_gstr1_json', 'returns', 'Import GSTR-1 JSON', 'routine', 'module_gstr1', 'Import a client''s GSTR-1 JSON or Excel on the GSTR-1 screen', 340),
  ('gstr3b_adjustments', 'returns', 'GSTR-3B adjustments', 'sensitive', 'module_gstr3b', 'The GSTR-3B Adjustments screen: adjustments carried into a GSTR-3B', 350),
  ('edit_filing_status', 'returns', 'Filing status & portal push', 'sensitive', 'module_filing_status', 'Change filing status, tick NIL, and push GSTR-1 / GSTR-3B to the GST portal', 360),
  ('delete_return_data', 'returns', 'Delete return data', 'sensitive', 'module_gstr1', 'Delete a period''s GSTR-1 data and rows of the GST Running Update', 370),
  ('allow_manual_source', 'returns', 'Allow a manual upload', 'critical', 'module_filing_status', 'Allow a return (or an opening) to be entered by hand once when a pull cannot be done, with a reason', 380),
  ('unfile_returns', 'returns', 'Take a return off Filed', 'critical', 'module_filing_status', 'Take a return off Filed, clearing its ARN and source', 390),
  ('approve_direct_filing', 'returns', 'Approve direct filing', 'critical', 'module_filing_status', 'Decide requests to file a return directly on the portal, past the app', 400),
  ('decide_pull_conflict', 'returns', 'Decide pull conflicts', 'sensitive', 'module_filing_status', 'Accept or refuse a pulled filing that differs from what the app holds', 410),
  ('module_annual_return', 'annual', 'Open Annual Return', 'routine', NULL, 'GSTR-9 / 9C workings: prepare and verify the workings allotted to them', 420),
  ('allot_annual', 'annual', 'Allot annual workings', 'sensitive', 'module_annual_return', 'Allot the preparer, verifier and reviewer of a GSTR-9 / 9C working; withdraw others'' sign-offs before a review starts', 430),
  ('review_lock_annual', 'annual', 'Review & lock annual workings', 'critical', 'module_annual_return', 'Verify any working, review and lock the year', 440),
  ('return_annual_working', 'annual', 'Return annual workings for changes', 'sensitive', 'module_annual_return', 'Return a GSTR-9 / 9C working under review to its preparer or verifier for changes; only that person can edit it until they submit it again', 445),
  ('override_annual_signoff', 'annual', 'Lock past the three-person rule', 'critical', 'module_annual_return', 'Review and lock a working the reviewer prepared or verified, with a reason', 450),
  ('edit_annual_source_figures', 'annual', 'Type over source figures', 'critical', 'module_annual_return', 'Type over a figure that comes from the portal or another working', 460),
  ('edit_annual_gstr1a_effect', 'annual', 'GSTR-1A effect', 'sensitive', 'module_annual_return', 'Type the GSTR-1A effect on GSTR-9 Tables 4 and 5', 470),
  ('set_annual_applicability', 'annual', 'Override GSTR-9 / 9C applicability', 'sensitive', 'module_annual_return', 'Set a client Required / Not required for GSTR-9 / 9C against the turnover', 480),
  ('close_builder_advance_year', 'annual', 'Close a builder advance year', 'sensitive', 'module_annual_return', 'Close a year of a builder''s advance roll-forward', 490),
  ('reopen_builder_advance_year', 'annual', 'Reopen a builder advance year', 'critical', 'module_annual_return', 'Reopen a closed year of a builder''s advance roll-forward', 500),
  ('module_advances', 'advances', 'Open Advances', 'routine', NULL, 'The Advances screen: the advance register and set-offs', 510),
  ('manage_advance_register', 'advances', 'Advance register', 'routine', 'module_advances', 'Add and edit advance receipt vouchers and their set-off against invoices', 520),
  ('override_advance_setoff', 'advances', 'Request set-off override', 'sensitive', 'module_advances', 'Ask to file past a blocked advance set-off check', 530),
  ('approve_advance_override', 'advances', 'Approve set-off override', 'critical', 'module_advances', 'Let a return out past a blocked advance set-off check (never your own request)', 540),
  ('module_builder', 'builder', 'Open Builder', 'routine', NULL, 'The Builder workspace, its projects, returns and Builder Reports', 550),
  ('manage_builder_projects', 'builder', 'Builder projects', 'routine', 'module_builder', 'Create and edit projects, blocks and client-level GST elections', 560),
  ('delete_builder_projects', 'builder', 'Delete builder projects', 'sensitive', 'module_builder', 'Delete a builder project', 570),
  ('manage_builder_units', 'builder', 'Builder units', 'routine', 'module_builder', 'Add and edit units, charge heads and opening balances', 580),
  ('change_unit_type_with_activity', 'builder', 'Change a used unit''s type', 'sensitive', 'module_builder', 'Change the type of a unit that already has bookings or receipts', 590),
  ('enter_builder_receipts', 'builder', 'Bookings & receipts', 'routine', 'module_builder', 'Record bookings, advances, receipts and milestone invoices', 600),
  ('post_bu_event', 'builder', 'Post BU events', 'sensitive', 'module_builder', 'Create BU events and post the unit-wise differential', 610),
  ('override_bu_agreement', 'builder', 'Accept BU agreement value', 'critical', 'module_builder', 'Accept a unit''s agreement value at BU without the client''s confirmation (with a reason)', 620),
  ('override_bu_no_reason', 'builder', 'Accept BU value without a reason', 'sensitive', 'module_builder', 'Accept a BU agreement value without giving a reason', 630),
  ('post_builder_adjustments', 'builder', 'Builder adjustments', 'sensitive', 'module_builder', 'Cancellations, conversions, credit notes, refunds and bounce reversals', 640),
  ('mark_builder_drc03_filed', 'builder', 'Mark builder DRC-03 filed', 'sensitive', 'module_builder', 'Mark the DRC-03 of a posted builder adjustment filed, with its ARN', 650),
  ('reverse_builder_adjustments', 'builder', 'Reverse builder adjustments', 'critical', 'module_builder', 'Reverse a posted builder adjustment, with a reason', 660),
  ('approve_fsi_consent', 'builder', 'Approve FSI consent', 'critical', 'module_builder', 'Sign off a client''s written instruction to skip RCM on TDR / FSI', 670),
  ('approve_builder_itc_reversal', 'builder', 'Approve builder ITC reversal', 'critical', 'module_builder', 'Approve or withdraw a Builder ITC Reversal working', 680),
  ('edit_builder_locked_fields', 'builder', 'Correct fetched builder figures', 'critical', 'module_builder', 'Correct ITC Reversal figures fetched from a filed GSTR-9', 690),
  ('view_builder_reports', 'builder', 'Builder reports', 'routine', 'module_builder', 'Working papers and their Excel / PDF exports', 700),
  ('module_notices', 'notices', 'Open Notices & Litigation', 'routine', NULL, 'Notices, cases, calendar, refunds, DRC-03 and litigation', 710),
  ('edit_notice_status', 'notices', 'Edit notice status', 'routine', 'module_notices', 'Open / close notices, priority, and reply / order / submission details', 720),
  ('sign_off_law_library', 'notices', 'Sign off the GST law library', 'sensitive', 'module_notices', 'Mark a law library authority verified against its source (or withdraw that), so replies may cite it', 725),
  ('draft_appeals', 'notices', 'Draft appeals', 'routine', 'module_notices', 'Draft the statement of facts, grounds of appeal and written submission of an appeal', 730),
  ('manage_notice_settings', 'notices', 'Notice types, law rules & officers', 'sensitive', 'module_notices', 'Notice types, law rules and the officers list (Notices · Settings)', 740),
  ('manage_notice_cases', 'notices', 'Hide or close cases', 'sensitive', 'module_notices', 'Hide a case handled elsewhere, close a case for good, link against the law with a reason', 750),
  ('manage_notice_alerts', 'notices', 'Notice alerts, autopilot & Reply Factory', 'critical', 'module_notices', 'Switch notice alerts and the portal autopilot, and change Reply Factory settings (templates, rules, AI reading, learning, consent, engagement letters)', 760),
  ('approve_notice_replies', 'notices', 'Approve notice replies', 'sensitive', 'module_notices', 'Approve a reply draft in partner review', 770),
  ('module_reports', 'reports', 'Open Reports', 'routine', NULL, 'The Reports Hub: every report, pulled from the portal', 780),
  ('export_reports', 'reports', 'Download Reports Hub exports', 'routine', 'module_reports', 'Download a Reports Hub report as Excel or PDF', 790),
  ('export_data', 'reports', 'Export data', 'routine', NULL, 'Download Excel / PDF exports from GST, reconciliation and notice pages', 800),
  ('send_client_emails', 'emails', 'Send client e-mails', 'sensitive', NULL, 'Send GST reminders and e-invoice threshold letters to clients', 810),
  ('manage_email_templates', 'emails', 'E-mail templates & reminder rules', 'sensitive', NULL, 'Edit e-mail templates and switch reminder rules on or off', 820),
  ('module_assistant', 'assistant', 'Use the GST Assistant', 'routine', NULL, 'The side panel (Ctrl J): answers, guided walks and filling a screen''s fields', 830),
  ('manage_assistant_settings', 'assistant', 'GST Assistant settings', 'sensitive', NULL, 'Switch the GST Assistant and its form filling on or off, and see everyone''s tokens', 840),
  ('manage_ai_api_key', 'assistant', 'Claude API key', 'critical', NULL, 'Save or remove the Claude API key (with your own password)', 850),
  ('view_version_history', 'history', 'Version history', 'routine', NULL, 'Open saved versions of 2B, ITC, RCM and the GST Running Update', 860),
  ('restore_versions', 'history', 'Restore saved versions', 'critical', NULL, 'Restore a saved version of 2B, ITC, RCM or the GST Running Update', 870),
  ('delete_versions', 'history', 'Delete saved versions', 'critical', NULL, 'Delete a saved version', 880),
  ('view_change_history', 'history', 'Change history', 'routine', NULL, 'See who changed what on the GST working pages, and when (Change history, History buttons)', 890),
  ('unlock_sheets', 'history', 'Unlock sheets', 'sensitive', NULL, 'Unlock locked filing records, RCM and annual return workings', 900),
  ('manage_employees', 'staff', 'Manage employees', 'sensitive', NULL, 'Add and remove employee accounts and reset employees'' passwords', 910),
  ('manage_roles', 'staff', 'Roles & responsibilities', 'critical', NULL, 'Roles, who holds them, the duties ticked for each level and role, grants to one person, and teams', 920),
  ('change_staff_level', 'staff', 'GST Manager level', 'critical', NULL, 'Give or take away the GST Manager level; log out or remove a GST Manager', 930),
  ('reset_staff_passwords', 'staff', 'Reset staff passwords', 'sensitive', NULL, 'Set a staff member''s password', 940),
  ('manage_client_allotment', 'staff', 'Client allotment', 'sensitive', NULL, 'Limit an employee to allotted clients (User Control → Client access)', 950),
  ('manage_chat_groups', 'staff', 'Chat group members', 'routine', NULL, 'See the members of a staff chat group', 960),
  ('view_signin_security', 'security', 'Sign-in security', 'sensitive', NULL, 'See sign-in activity, trusted devices and extension devices (User Control → Sign-in security)', 970),
  ('require_client_totp', 'security', 'Client authenticator rule', 'critical', NULL, 'Require clients to use an authenticator app', 980),
  ('view_admin_alerts', 'security', 'Administrator alerts', 'sensitive', NULL, 'See and clear the administrator''s alerts (new clients, new users, many IP addresses)', 990),
  ('manage_firm_settings', 'firm', 'Firm profile', 'critical', NULL, 'The firm''s name, registration, address, partner, e-mail and logo', 1000),
  ('manage_policies', 'firm', 'Controls & policies', 'critical', NULL, 'Settings → Controls: strict / approval / liberal per policy, for the firm, a group or a client', 1010),
  ('approve_clients', 'approvals', 'Approve clients', 'critical', NULL, 'Approve or reject a client added by someone else', 1020),
  ('approve_returns', 'approvals', 'Approve returns requests', 'critical', NULL, 'Approve requests on returns and filing', 1030),
  ('approve_reco', 'approvals', 'Approve reconciliation requests', 'critical', NULL, 'Approve requests on 2B, ITC, RCM and the recos', 1040),
  ('approve_annual', 'approvals', 'Approve annual return requests', 'critical', NULL, 'Approve requests on GSTR-9 / 9C workings', 1050),
  ('approve_notices', 'approvals', 'Approve notices requests', 'critical', NULL, 'Approve requests on notices and litigation', 1060),
  ('approve_builder', 'approvals', 'Approve builder requests', 'critical', NULL, 'Approve requests on the Builder module', 1070),
  ('approve_any', 'approvals', 'Approve any request', 'critical', NULL, 'Approve any request, and the escalated ones', 1080)
ON CONFLICT (key) DO UPDATE
  SET module = excluded.module, label = excluded.label, risk = excluded.risk,
      needs = excluded.needs, description = excluded.description, sort = excluded.sort;

-- ---------------------------------------------------------------------------
-- 3. Day-one holders by level: exactly what the code gave each level before
--    duties. Seeded once per duty (seeded_at), so a re-run never puts back a
--    tick the firm took off.
-- ---------------------------------------------------------------------------
WITH seed(level, duty) AS (VALUES
  ('firm_admin', 'module_clients'),
  ('gst_manager', 'module_clients'),
  ('firm_admin', 'add_clients'),
  ('gst_manager', 'add_clients'),
  ('employee', 'add_clients'),
  ('firm_admin', 'add_edit_clients'),
  ('gst_manager', 'add_edit_clients'),
  ('firm_admin', 'delete_clients'),
  ('gst_manager', 'delete_clients'),
  ('firm_admin', 'edit_gstr1_import_mode'),
  ('gst_manager', 'edit_gstr1_import_mode'),
  ('firm_admin', 'mark_client_inactive'),
  ('gst_manager', 'mark_client_inactive'),
  ('employee', 'mark_client_inactive'),
  ('firm_admin', 'switch_liberal_mode'),
  ('gst_manager', 'switch_liberal_mode'),
  ('firm_admin', 'export_client_credentials'),
  ('gst_manager', 'export_client_credentials'),
  ('firm_admin', 'view_portal_passwords'),
  ('gst_manager', 'view_portal_passwords'),
  ('employee', 'view_portal_passwords'),
  ('firm_admin', 'reset_client_passwords'),
  ('gst_manager', 'reset_client_passwords'),
  ('employee', 'reset_client_passwords'),
  ('firm_admin', 'view_client_password_log'),
  ('gst_manager', 'view_client_password_log'),
  ('firm_admin', 'module_2b'),
  ('gst_manager', 'module_2b'),
  ('firm_admin', 'module_itc'),
  ('gst_manager', 'module_itc'),
  ('firm_admin', 'module_rcm'),
  ('gst_manager', 'module_rcm'),
  ('firm_admin', 'module_update_sheet'),
  ('gst_manager', 'module_update_sheet'),
  ('firm_admin', 'work_2b_import'),
  ('gst_manager', 'work_2b_import'),
  ('firm_admin', 'import_excel'),
  ('gst_manager', 'import_excel'),
  ('firm_admin', 'delete_2b_rows'),
  ('gst_manager', 'delete_2b_rows'),
  ('firm_admin', 'delete_carried_rows'),
  ('gst_manager', 'delete_carried_rows'),
  ('firm_admin', 'clear_data'),
  ('gst_manager', 'clear_data'),
  ('firm_admin', 'edit_locked_sheets'),
  ('firm_admin', 'change_prior_books'),
  ('gst_manager', 'change_prior_books'),
  ('firm_admin', 'reopen_filed_month'),
  ('gst_manager', 'reopen_filed_month'),
  ('firm_admin', 'carry_rerun'),
  ('gst_manager', 'carry_rerun'),
  ('firm_admin', 'manual_override'),
  ('gst_manager', 'manual_override'),
  ('firm_admin', 'edit_itc_summary'),
  ('gst_manager', 'edit_itc_summary'),
  ('employee', 'edit_itc_summary'),
  ('firm_admin', 'edit_rcm_summary'),
  ('gst_manager', 'edit_rcm_summary'),
  ('employee', 'edit_rcm_summary'),
  ('firm_admin', 'edit_suspended_reco'),
  ('gst_manager', 'edit_suspended_reco'),
  ('employee', 'edit_suspended_reco'),
  ('firm_admin', 'manage_rcm_masters'),
  ('gst_manager', 'manage_rcm_masters'),
  ('firm_admin', 'edit_update_sheet'),
  ('gst_manager', 'edit_update_sheet'),
  ('firm_admin', 'module_gstr1'),
  ('gst_manager', 'module_gstr1'),
  ('firm_admin', 'module_gstr3b'),
  ('gst_manager', 'module_gstr3b'),
  ('firm_admin', 'module_filing_status'),
  ('gst_manager', 'module_filing_status'),
  ('firm_admin', 'import_gstr1_json'),
  ('gst_manager', 'import_gstr1_json'),
  ('employee', 'import_gstr1_json'),
  ('firm_admin', 'gstr3b_adjustments'),
  ('gst_manager', 'gstr3b_adjustments'),
  ('firm_admin', 'edit_filing_status'),
  ('gst_manager', 'edit_filing_status'),
  ('firm_admin', 'delete_return_data'),
  ('gst_manager', 'delete_return_data'),
  ('firm_admin', 'allow_manual_source'),
  ('firm_admin', 'unfile_returns'),
  ('firm_admin', 'approve_direct_filing'),
  ('firm_admin', 'decide_pull_conflict'),
  ('firm_admin', 'module_annual_return'),
  ('gst_manager', 'module_annual_return'),
  ('firm_admin', 'allot_annual'),
  ('gst_manager', 'allot_annual'),
  ('firm_admin', 'review_lock_annual'),
  ('gst_manager', 'review_lock_annual'),
  ('firm_admin', 'return_annual_working'),
  ('gst_manager', 'return_annual_working'),
  ('firm_admin', 'override_annual_signoff'),
  ('firm_admin', 'edit_annual_source_figures'),
  ('firm_admin', 'edit_annual_gstr1a_effect'),
  ('gst_manager', 'edit_annual_gstr1a_effect'),
  ('firm_admin', 'set_annual_applicability'),
  ('firm_admin', 'close_builder_advance_year'),
  ('gst_manager', 'close_builder_advance_year'),
  ('firm_admin', 'reopen_builder_advance_year'),
  ('firm_admin', 'module_advances'),
  ('gst_manager', 'module_advances'),
  ('firm_admin', 'manage_advance_register'),
  ('gst_manager', 'manage_advance_register'),
  ('firm_admin', 'override_advance_setoff'),
  ('gst_manager', 'override_advance_setoff'),
  ('firm_admin', 'approve_advance_override'),
  ('gst_manager', 'approve_advance_override'),
  ('firm_admin', 'module_builder'),
  ('gst_manager', 'module_builder'),
  ('firm_admin', 'manage_builder_projects'),
  ('gst_manager', 'manage_builder_projects'),
  ('firm_admin', 'delete_builder_projects'),
  ('gst_manager', 'delete_builder_projects'),
  ('firm_admin', 'manage_builder_units'),
  ('gst_manager', 'manage_builder_units'),
  ('firm_admin', 'change_unit_type_with_activity'),
  ('firm_admin', 'enter_builder_receipts'),
  ('gst_manager', 'enter_builder_receipts'),
  ('firm_admin', 'post_bu_event'),
  ('gst_manager', 'post_bu_event'),
  ('firm_admin', 'override_bu_agreement'),
  ('gst_manager', 'override_bu_agreement'),
  ('firm_admin', 'override_bu_no_reason'),
  ('firm_admin', 'post_builder_adjustments'),
  ('gst_manager', 'post_builder_adjustments'),
  ('firm_admin', 'mark_builder_drc03_filed'),
  ('gst_manager', 'mark_builder_drc03_filed'),
  ('firm_admin', 'reverse_builder_adjustments'),
  ('firm_admin', 'approve_fsi_consent'),
  ('gst_manager', 'approve_fsi_consent'),
  ('firm_admin', 'approve_builder_itc_reversal'),
  ('firm_admin', 'edit_builder_locked_fields'),
  ('firm_admin', 'view_builder_reports'),
  ('gst_manager', 'view_builder_reports'),
  ('firm_admin', 'module_notices'),
  ('gst_manager', 'module_notices'),
  ('firm_admin', 'edit_notice_status'),
  ('gst_manager', 'edit_notice_status'),
  ('firm_admin', 'sign_off_law_library'),
  ('gst_manager', 'sign_off_law_library'),
  ('firm_admin', 'draft_appeals'),
  ('gst_manager', 'draft_appeals'),
  ('employee', 'draft_appeals'),
  ('firm_admin', 'manage_notice_settings'),
  ('gst_manager', 'manage_notice_settings'),
  ('firm_admin', 'manage_notice_cases'),
  ('gst_manager', 'manage_notice_cases'),
  ('firm_admin', 'manage_notice_alerts'),
  ('gst_manager', 'manage_notice_alerts'),
  ('firm_admin', 'approve_notice_replies'),
  ('gst_manager', 'approve_notice_replies'),
  ('firm_admin', 'module_reports'),
  ('gst_manager', 'module_reports'),
  ('firm_admin', 'export_reports'),
  ('gst_manager', 'export_reports'),
  ('employee', 'export_reports'),
  ('firm_admin', 'export_data'),
  ('gst_manager', 'export_data'),
  ('firm_admin', 'send_client_emails'),
  ('gst_manager', 'send_client_emails'),
  ('firm_admin', 'manage_email_templates'),
  ('gst_manager', 'manage_email_templates'),
  ('firm_admin', 'module_assistant'),
  ('gst_manager', 'module_assistant'),
  ('firm_admin', 'manage_assistant_settings'),
  ('gst_manager', 'manage_assistant_settings'),
  ('firm_admin', 'manage_ai_api_key'),
  ('gst_manager', 'manage_ai_api_key'),
  ('firm_admin', 'view_version_history'),
  ('gst_manager', 'view_version_history'),
  ('firm_admin', 'restore_versions'),
  ('firm_admin', 'delete_versions'),
  ('firm_admin', 'view_change_history'),
  ('gst_manager', 'view_change_history'),
  ('firm_admin', 'unlock_sheets'),
  ('gst_manager', 'unlock_sheets'),
  ('firm_admin', 'manage_employees'),
  ('gst_manager', 'manage_employees'),
  ('firm_admin', 'manage_roles'),
  ('gst_manager', 'manage_roles'),
  ('firm_admin', 'change_staff_level'),
  ('firm_admin', 'reset_staff_passwords'),
  ('gst_manager', 'reset_staff_passwords'),
  ('firm_admin', 'manage_client_allotment'),
  ('gst_manager', 'manage_client_allotment'),
  ('firm_admin', 'manage_chat_groups'),
  ('gst_manager', 'manage_chat_groups'),
  ('firm_admin', 'view_signin_security'),
  ('gst_manager', 'view_signin_security'),
  ('firm_admin', 'require_client_totp'),
  ('firm_admin', 'view_admin_alerts'),
  ('firm_admin', 'manage_firm_settings'),
  ('firm_admin', 'manage_policies'),
  ('firm_admin', 'approve_clients'),
  ('firm_admin', 'approve_returns'),
  ('gst_manager', 'approve_returns'),
  ('firm_admin', 'approve_reco'),
  ('gst_manager', 'approve_reco'),
  ('firm_admin', 'approve_annual'),
  ('gst_manager', 'approve_annual'),
  ('firm_admin', 'approve_notices'),
  ('gst_manager', 'approve_notices'),
  ('firm_admin', 'approve_builder'),
  ('gst_manager', 'approve_builder'),
  ('firm_admin', 'approve_any')
  -- not the GST Manager: approve_any lifts every approval limit
  -- (approval__blocker), and the GST Manager's limit is Rs 1,00,000.
)
INSERT INTO public.gst_level_duties (level, duty)
SELECT s.level::public.app_role, s.duty
  FROM seed s
  JOIN public.gst_duties d ON d.key = s.duty AND d.seeded_at IS NULL
ON CONFLICT (level, duty) DO NOTHING;
UPDATE public.gst_duties SET seeded_at = now() WHERE seeded_at IS NULL;
-- No lock-out: the Firm Admin level always holds manage_roles.
INSERT INTO public.gst_level_duties (level, duty) VALUES ('firm_admin', 'manage_roles')
ON CONFLICT (level, duty) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 4. Who holds a duty
-- ---------------------------------------------------------------------------
-- Whether a staff member reaches a client by allotment (the approval guard is
-- the session's own, gst_client_in_scope, added by gst_can).
CREATE OR REPLACE FUNCTION public.gst_user_reaches_client(p_user uuid, p_client uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p_client IS NULL
      OR COALESCE(public.staff_level_of(p_user) IN ('firm_admin', 'gst_manager'), false)
      OR NOT EXISTS (SELECT 1 FROM public.staff_client_scope s WHERE s.user_id = p_user AND s.restricted)
      OR EXISTS (SELECT 1 FROM public.staff_client_allotments a WHERE a.user_id = p_user AND a.client_id = p_client);
$$;

-- Whether a person holds a duty: their level's duties, their role's and extra
-- keys (staff_position_permissions, user_permissions), and live grants (a
-- team's grant only for a client of that team the person is a member of).
-- A key not in the catalogue answers as before duties (level, then the key).
CREATE OR REPLACE FUNCTION public.gst_user_can(p_user uuid, p_duty text, p_client uuid DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_level text;
BEGIN
  IF p_user IS NULL OR p_duty IS NULL THEN
    RETURN false;
  END IF;
  v_level := public.staff_level_of(p_user);
  IF v_level IS NULL THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.gst_duties WHERE key = p_duty) THEN
    RETURN v_level IN ('firm_admin', 'gst_manager')
        OR EXISTS (SELECT 1 FROM public.user_permissions up WHERE up.user_id = p_user AND up.permission_key = p_duty);
  END IF;
  IF NOT public.gst_user_reaches_client(p_user, p_client) THEN
    RETURN false;
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.gst_level_duties ld WHERE ld.level::text = v_level AND ld.duty = p_duty)
      OR EXISTS (SELECT 1 FROM public.user_permissions up WHERE up.user_id = p_user AND up.permission_key = p_duty)
      OR EXISTS (SELECT 1
                   FROM public.profiles pr
                   JOIN public.staff_positions sp ON sp.id = pr.position_id AND sp.is_active
                   JOIN public.staff_position_permissions spp ON spp.position_id = sp.id AND spp.permission_key = p_duty
                  WHERE pr.user_id = p_user)
      OR EXISTS (SELECT 1
                   FROM public.gst_duty_grants g
                  WHERE g.user_id = p_user AND g.duty = p_duty AND g.revoked_at IS NULL
                    AND (g.expires_at IS NULL OR g.expires_at > now())
                    AND (g.team_id IS NULL
                         OR (p_client IS NOT NULL
                             AND EXISTS (SELECT 1 FROM public.gst_team_clients tc WHERE tc.team_id = g.team_id AND tc.client_id = p_client)
                             AND EXISTS (SELECT 1 FROM public.gst_team_members tm WHERE tm.team_id = g.team_id AND tm.user_id = p_user))));
END;
$$;

-- The proven caller holds the duty (for this client, when one is named).
-- Internal callers (service role, pg_cron, migrations) always; clients and
-- signed-out callers never.
CREATE OR REPLACE FUNCTION public.gst_can(p_duty text, p_client uuid DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid;
  v_kind text;
BEGIN
  IF public.gst_internal_call() THEN
    RETURN true;
  END IF;
  SELECT s.user_id, s.user_kind INTO v_uid, v_kind FROM public.gst_session() s LIMIT 1;
  IF v_uid IS NULL OR v_kind IS DISTINCT FROM 'staff' THEN
    RETURN false;
  END IF;
  RETURN public.gst_user_can(v_uid, p_duty, p_client)
     AND (p_client IS NULL OR public.gst_client_in_scope(p_client));
END;
$$;

CREATE OR REPLACE FUNCTION public.gst_require(p_duty text, p_client uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.gst_can(p_duty, p_client) THEN
    RAISE EXCEPTION 'You do not have the duty: %',
      COALESCE((SELECT d.label FROM public.gst_duties d WHERE d.key = p_duty), p_duty)
      USING ERRCODE = '42501';
  END IF;
END;
$$;

-- The duties the signed-in staff member holds for every client (the app's can()).
CREATE OR REPLACE FUNCTION public.gst_my_duties()
RETURNS SETOF text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid;
  v_kind text;
BEGIN
  SELECT s.user_id, s.user_kind INTO v_uid, v_kind FROM public.gst_session() s LIMIT 1;
  IF v_uid IS NULL OR v_kind IS DISTINCT FROM 'staff' THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT d.key FROM public.gst_duties d WHERE public.gst_user_can(v_uid, d.key, NULL) ORDER BY d.sort, d.key;
END;
$$;

-- Duties the signed-in staff member holds only for some clients (team grants).
CREATE OR REPLACE FUNCTION public.gst_my_scoped_duties()
RETURNS TABLE (duty text, client_id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid;
  v_kind text;
BEGIN
  SELECT s.user_id, s.user_kind INTO v_uid, v_kind FROM public.gst_session() s LIMIT 1;
  IF v_uid IS NULL OR v_kind IS DISTINCT FROM 'staff' THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT DISTINCT g.duty, tc.client_id
      FROM public.gst_duty_grants g
      JOIN public.gst_team_members tm ON tm.team_id = g.team_id AND tm.user_id = v_uid
      JOIN public.gst_team_clients tc ON tc.team_id = g.team_id
     WHERE g.user_id = v_uid AND g.team_id IS NOT NULL AND g.revoked_at IS NULL
       AND (g.expires_at IS NULL OR g.expires_at > now())
       AND public.gst_user_reaches_client(v_uid, tc.client_id);
END;
$$;

-- Who can do it (Phase 2 routes approvals by it). Staff and internal callers only.
CREATE OR REPLACE FUNCTION public.gst_duty_holders(p_duty text, p_client uuid DEFAULT NULL)
RETURNS SETOF uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.gst_internal_call() AND NOT public.gst_is_staff() THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT DISTINCT r.user_id
      FROM public.user_roles r
     WHERE r.role::text IN ('firm_admin', 'gst_manager', 'employee')
       AND public.gst_user_can(r.user_id, p_duty, p_client);
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. The panel's writes (manage_roles; nobody hands on a duty they do not hold)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.gst_duty__log(
  p_action text, p_level text, p_duty text, p_user uuid, p_team uuid, p_grant uuid, p_reason text, p_detail jsonb)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO public.gst_duty_log (actor_id, actor_name, action, level, duty, user_id, team_id, grant_id, reason, detail)
  SELECT public.gst_verified_actor(),
         (SELECT COALESCE(NULLIF(btrim(p.first_name), ''), p.email) FROM public.profiles p WHERE p.user_id = public.gst_verified_actor() LIMIT 1),
         p_action, p_level, p_duty, p_user, p_team, p_grant, NULLIF(btrim(COALESCE(p_reason, '')), ''), p_detail;
$$;

CREATE OR REPLACE FUNCTION public.gst_duty__may_hand_on(p_duty text)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.gst_require('manage_roles');
  IF NOT EXISTS (SELECT 1 FROM public.gst_duties WHERE key = p_duty) THEN
    RAISE EXCEPTION 'There is no duty %.', p_duty USING ERRCODE = 'check_violation';
  END IF;
  IF NOT public.gst_can(p_duty) THEN
    RAISE EXCEPTION 'You can only give or take a duty you hold yourself: %',
      (SELECT label FROM public.gst_duties WHERE key = p_duty) USING ERRCODE = '42501';
  END IF;
END;
$$;

-- Tick or untick a duty for a level. The Firm Admin level is changed only by
-- someone at that level, and never loses manage_roles.
CREATE OR REPLACE FUNCTION public.gst_duty_set_level(p_level text, p_duty text, p_on boolean, p_reason text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_changed boolean := false;
BEGIN
  PERFORM public.gst_duty__may_hand_on(p_duty);
  IF p_level NOT IN ('firm_admin', 'gst_manager', 'employee') THEN
    RAISE EXCEPTION 'Duties are set for the Firm Admin, GST Manager or employee level.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_level = 'firm_admin' AND NOT public.gst_internal_call()
     AND public.gst_session_staff_level() IS DISTINCT FROM 'firm_admin' THEN
    RAISE EXCEPTION 'Only the Firm Admin changes the Firm Admin level''s duties.' USING ERRCODE = '42501';
  END IF;
  IF p_level = 'firm_admin' AND p_duty = 'manage_roles' AND NOT p_on THEN
    RAISE EXCEPTION 'The Firm Admin always keeps Roles & responsibilities.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_on THEN
    INSERT INTO public.gst_level_duties (level, duty, set_by)
    VALUES (p_level::public.app_role, p_duty, public.gst_verified_actor())
    ON CONFLICT (level, duty) DO NOTHING;
    v_changed := FOUND;
  ELSE
    DELETE FROM public.gst_level_duties WHERE level = p_level::public.app_role AND duty = p_duty;
    v_changed := FOUND;
  END IF;
  IF v_changed THEN
    PERFORM public.gst_duty__log(CASE WHEN p_on THEN 'level_on' ELSE 'level_off' END, p_level, p_duty, NULL, NULL, NULL, p_reason, NULL);
  END IF;
  RETURN v_changed;
END;
$$;

-- Give one person a duty for a while (or for one team's clients), with a reason.
CREATE OR REPLACE FUNCTION public.gst_duty_grant(
  p_user uuid, p_duty text, p_team uuid DEFAULT NULL, p_expires_at timestamptz DEFAULT NULL, p_reason text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  PERFORM public.gst_duty__may_hand_on(p_duty);
  IF COALESCE(length(btrim(p_reason)), 0) < 3 THEN
    RAISE EXCEPTION 'Give a reason for the grant.' USING ERRCODE = 'check_violation';
  END IF;
  IF COALESCE(public.staff_level_of(p_user), '') NOT IN ('firm_admin', 'gst_manager', 'employee') THEN
    RAISE EXCEPTION 'Duties are given to the firm''s staff only.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_expires_at IS NOT NULL AND p_expires_at <= now() THEN
    RAISE EXCEPTION 'The grant would end before it starts.' USING ERRCODE = 'check_violation';
  END IF;
  IF p_team IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.gst_teams WHERE id = p_team) THEN
    RAISE EXCEPTION 'That team is no longer there.' USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO public.gst_duty_grants (user_id, duty, team_id, expires_at, reason, granted_by)
  VALUES (p_user, p_duty, p_team, p_expires_at, btrim(p_reason), public.gst_verified_actor())
  RETURNING id INTO v_id;
  PERFORM public.gst_duty__log('grant', NULL, p_duty, p_user, p_team, v_id, p_reason,
                               jsonb_build_object('expires_at', p_expires_at));
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.gst_duty_revoke(p_grant_id uuid, p_reason text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  g public.gst_duty_grants;
BEGIN
  SELECT * INTO g FROM public.gst_duty_grants WHERE id = p_grant_id FOR UPDATE;
  IF g.id IS NULL THEN
    RAISE EXCEPTION 'That grant is no longer there.' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM public.gst_duty__may_hand_on(g.duty);
  IF g.revoked_at IS NOT NULL THEN
    RETURN false;
  END IF;
  UPDATE public.gst_duty_grants
     SET revoked_at = now(), revoked_by = public.gst_verified_actor(), revoke_reason = NULLIF(btrim(COALESCE(p_reason, '')), '')
   WHERE id = g.id;
  PERFORM public.gst_duty__log('revoke', NULL, g.duty, g.user_id, g.team_id, g.id, p_reason, NULL);
  RETURN true;
END;
$$;

-- Create or change a team: its name, members and clients (each set to exactly the lists).
CREATE OR REPLACE FUNCTION public.gst_team_save(p_team_id uuid, p_name text, p_members uuid[], p_clients uuid[])
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid := p_team_id;
BEGIN
  PERFORM public.gst_require('manage_roles');
  IF COALESCE(btrim(p_name), '') = '' THEN
    RAISE EXCEPTION 'Name the team.' USING ERRCODE = 'check_violation';
  END IF;
  IF v_id IS NULL THEN
    INSERT INTO public.gst_teams (name, created_by) VALUES (btrim(p_name), public.gst_verified_actor()) RETURNING id INTO v_id;
  ELSE
    UPDATE public.gst_teams SET name = btrim(p_name), updated_at = now() WHERE id = v_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That team is no longer there.' USING ERRCODE = 'no_data_found';
    END IF;
  END IF;
  DELETE FROM public.gst_team_members WHERE team_id = v_id AND NOT (user_id = ANY (COALESCE(p_members, '{}')));
  INSERT INTO public.gst_team_members (team_id, user_id)
  SELECT v_id, m FROM unnest(COALESCE(p_members, '{}')) m
   WHERE COALESCE(public.staff_level_of(m), '') IN ('firm_admin', 'gst_manager', 'employee')
  ON CONFLICT DO NOTHING;
  DELETE FROM public.gst_team_clients WHERE team_id = v_id AND NOT (client_id = ANY (COALESCE(p_clients, '{}')));
  INSERT INTO public.gst_team_clients (team_id, client_id)
  SELECT v_id, c FROM unnest(COALESCE(p_clients, '{}')) c
   WHERE EXISTS (SELECT 1 FROM public.clients WHERE id = c) AND public.gst_client_in_scope(c)
  ON CONFLICT DO NOTHING;
  PERFORM public.gst_duty__log('team_save', NULL, NULL, NULL, v_id, NULL, NULL,
    jsonb_build_object('name', btrim(p_name), 'members', COALESCE(array_length(p_members, 1), 0), 'clients', COALESCE(array_length(p_clients, 1), 0)));
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.gst_team_delete(p_team_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_name text;
BEGIN
  PERFORM public.gst_require('manage_roles');
  DELETE FROM public.gst_teams WHERE id = p_team_id RETURNING name INTO v_name;
  IF v_name IS NULL THEN
    RETURN false;
  END IF;
  PERFORM public.gst_duty__log('team_delete', NULL, NULL, NULL, p_team_id, NULL, NULL, jsonb_build_object('name', v_name));
  RETURN true;
END;
$$;

DO $$
DECLARE f text;
BEGIN
  -- Called by the app.
  FOREACH f IN ARRAY ARRAY[
    'public.gst_can(text, uuid)', 'public.gst_require(text, uuid)', 'public.gst_my_duties()',
    'public.gst_my_scoped_duties()', 'public.gst_duty_holders(text, uuid)',
    'public.gst_duty_set_level(text, text, boolean, text)', 'public.gst_duty_grant(uuid, text, uuid, timestamptz, text)',
    'public.gst_duty_revoke(uuid, text)', 'public.gst_team_save(uuid, text, uuid[], uuid[])', 'public.gst_team_delete(uuid)'
  ] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM public', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated, service_role', f);
  END LOOP;
  -- Internal: they answer for any person, so only definer code calls them.
  FOREACH f IN ARRAY ARRAY[
    'public.gst_user_can(uuid, text, uuid)', 'public.gst_user_reaches_client(uuid, uuid)',
    'public.gst_duty__log(text, text, text, uuid, uuid, uuid, text, jsonb)', 'public.gst_duty__may_hand_on(text)'
  ] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM public, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 6. Ready-made roles (no one is moved into them): "Deputy Firm Admin" holds
--    every duty but the firm's own settings and policies; "Reviewer /
--    Approver" opens every screen and approves. Seeded once: a role the firm
--    changed or retired is left as it is.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_id uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.staff_positions WHERE lower(btrim(name)) = 'deputy firm admin') THEN
    INSERT INTO public.staff_positions (name, description, sort_order)
    VALUES ('Deputy Firm Admin', 'Every duty of the Firm Admin except the firm''s profile and its controls & policies', 10)
    RETURNING id INTO v_id;
    INSERT INTO public.staff_position_permissions (position_id, permission_key)
    SELECT v_id, d.key FROM public.gst_duties d
     WHERE d.key NOT IN ('manage_policies', 'manage_firm_settings')
    ON CONFLICT DO NOTHING;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.staff_positions WHERE lower(btrim(name)) = 'reviewer / approver') THEN
    INSERT INTO public.staff_positions (name, description, sort_order)
    VALUES ('Reviewer / Approver', 'Opens every screen, reviews and approves; changes no working', 20)
    RETURNING id INTO v_id;
    INSERT INTO public.staff_position_permissions (position_id, permission_key)
    SELECT v_id, d.key FROM public.gst_duties d
     WHERE d.key LIKE 'module\_%'
        OR d.key IN ('approve_returns', 'approve_reco', 'approve_annual', 'approve_notices', 'approve_builder', 'approve_any',
                     'approve_notice_replies', 'review_lock_annual', 'view_version_history', 'view_change_history',
                     'export_data', 'export_reports')
    ON CONFLICT DO NOTHING;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 7. Roles and their ticks are changed only by a holder of manage_roles (they
--    were screen-only), and a role is given only duties its changer holds.
--    Writes made by another trigger (a cascade, the legacy-role tidy) pass.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.staff_positions_duty_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.gst_internal_call() OR pg_trigger_depth() > 1 THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  PERFORM public.gst_require('manage_roles');
  IF TG_TABLE_NAME = 'staff_position_permissions' AND TG_OP IN ('INSERT', 'UPDATE')
     AND EXISTS (SELECT 1 FROM public.gst_duties WHERE key = NEW.permission_key)
     AND NOT public.gst_can(NEW.permission_key) THEN
    RAISE EXCEPTION 'You can only give a role duties you hold yourself: %',
      (SELECT label FROM public.gst_duties WHERE key = NEW.permission_key) USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.staff_positions_duty_guard() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS a_staff_positions_duty_guard ON public.staff_positions;
CREATE TRIGGER a_staff_positions_duty_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.staff_positions
  FOR EACH ROW EXECUTE FUNCTION public.staff_positions_duty_guard();
DROP TRIGGER IF EXISTS a_staff_position_permissions_duty_guard ON public.staff_position_permissions;
CREATE TRIGGER a_staff_position_permissions_duty_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.staff_position_permissions
  FOR EACH ROW EXECUTE FUNCTION public.staff_positions_duty_guard();

-- ---------------------------------------------------------------------------
-- 8. Client writes that were held on screen only
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.clients_duty_delete_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.gst_internal_call() AND pg_trigger_depth() <= 1 THEN
    PERFORM public.gst_require('delete_clients', OLD.id);
  END IF;
  RETURN OLD;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.clients_duty_delete_guard() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS a_clients_duty_delete_guard ON public.clients;
CREATE TRIGGER a_clients_duty_delete_guard
  BEFORE DELETE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.clients_duty_delete_guard();

CREATE OR REPLACE FUNCTION public.clients_duty_update_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.gst_internal_call() OR pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;
  IF NEW.gstr1_import_mode IS DISTINCT FROM OLD.gstr1_import_mode THEN
    PERFORM public.gst_require('edit_gstr1_import_mode', NEW.id);
  END IF;
  IF NEW.inactive_at_hand IS DISTINCT FROM OLD.inactive_at_hand
     OR NEW.inactive_from IS DISTINCT FROM OLD.inactive_from THEN
    PERFORM public.gst_require('mark_client_inactive', NEW.id);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.clients_duty_update_guard() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS a_clients_duty_update_guard ON public.clients;
CREATE TRIGGER a_clients_duty_update_guard
  BEFORE UPDATE OF gstr1_import_mode, inactive_at_hand, inactive_from ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.clients_duty_update_guard();

-- The Strict / Liberal switch (Phase 0's guard, now by duty).
CREATE OR REPLACE FUNCTION public.clients_liberal_switch_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.liberal_2b_reconciliation IS DISTINCT FROM OLD.liberal_2b_reconciliation
     AND NOT public.gst_can('switch_liberal_mode', NEW.id) THEN
    RAISE EXCEPTION 'You do not have the duty: %',
      COALESCE((SELECT label FROM public.gst_duties WHERE key = 'switch_liberal_mode'), 'switch_liberal_mode')
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.clients_liberal_switch_guard() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS a_clients_liberal_switch_guard ON public.clients;
CREATE TRIGGER a_clients_liberal_switch_guard
  BEFORE UPDATE OF liberal_2b_reconciliation ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.clients_liberal_switch_guard();

-- ---------------------------------------------------------------------------
-- 9. The shared helpers read the duties (same signatures; on day one each
--    answers as before, since every level holds what it held).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.gst_staff_can(p_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT COALESCE(public.gst_user_can(public.gst_session_user_id(), p_key, NULL)
                  AND public.gst_session_staff_level() IS NOT NULL, false);
$$;

CREATE OR REPLACE FUNCTION public.twob__staff_may(p_actor_id uuid, p_key text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_actor_id IS NOT NULL AND public.gst_user_can(p_actor_id, p_key, NULL);
$$;

CREATE OR REPLACE FUNCTION public.filing__can_edit(p_actor_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_actor_id IS NOT NULL AND public.gst_user_can(p_actor_id, 'edit_filing_status', NULL);
$$;

CREATE OR REPLACE FUNCTION public.builder_bu_confirm_may_send(p_actor_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT p_actor_id IS NOT NULL AND public.gst_user_can(p_actor_id, 'post_bu_event', NULL);
$$;

CREATE OR REPLACE FUNCTION public.notice_case_admin(p_actor_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT public.gst_user_can(public.gst_actor(p_actor_id), 'manage_notice_cases', NULL);
$$;

CREATE OR REPLACE FUNCTION public.staff_require_employee_manager(p_actor_id uuid)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.gst_user_can(p_actor_id, 'manage_employees', NULL) THEN
    RETURN;
  END IF;
  RAISE EXCEPTION 'You are not allowed to add or remove staff.' USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE OR REPLACE FUNCTION public.auth_require_manager(p_token text)
RETURNS public.auth_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  s public.auth_sessions;
BEGIN
  s := public.auth_session_of(p_token);
  IF s.id IS NULL OR s.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'Your sign-in has ended. Please log in again.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF s.user_kind <> 'staff' OR NOT public.gst_user_can(s.user_id, 'view_signin_security', NULL) THEN
    RAISE EXCEPTION 'You do not have the duty: %',
      COALESCE((SELECT label FROM public.gst_duties WHERE key = 'view_signin_security'), 'view_signin_security')
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN s;
END;
$$;

CREATE OR REPLACE FUNCTION public.portal_secret_staff(p_token text)
RETURNS public.auth_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  s public.auth_sessions := public.auth_session_of(p_token);
BEGIN
  IF s.id IS NULL OR s.ended_at IS NOT NULL OR s.user_kind <> 'staff' THEN
    RAISE EXCEPTION 'Your sign-in has ended. Please log in again.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The firm's own staff only (the seller's login holds no duty).
  IF NOT public.gst_user_can(s.user_id, 'view_portal_passwords', NULL) THEN
    RAISE EXCEPTION 'You do not have the duty: %',
      COALESCE((SELECT label FROM public.gst_duties WHERE key = 'view_portal_passwords'), 'view_portal_passwords')
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN s;
END;
$$;

-- Level-taking helpers (their callers pass staff_level_of): the level's ticks.
CREATE OR REPLACE FUNCTION public.client_approver_level(p_level text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.gst_level_duties
                  WHERE level::text = p_level AND duty = 'approve_clients');
$$;

CREATE OR REPLACE FUNCTION public.admin_alert_viewer(p_level text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.gst_level_duties
                  WHERE level::text = p_level AND duty = 'view_admin_alerts');
$$;

CREATE OR REPLACE FUNCTION public.annual_return_actor(p_user_id uuid)
RETURNS TABLE (name text, role text, can_unlock boolean)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH r AS (
    SELECT ur.role::text AS role
      FROM public.user_roles ur
     WHERE ur.user_id = p_user_id AND ur.role::text IN ('firm_admin', 'gst_manager', 'employee')
     ORDER BY CASE ur.role::text WHEN 'firm_admin' THEN 1 WHEN 'gst_manager' THEN 2 ELSE 3 END
     LIMIT 1
  )
  SELECT COALESCE(NULLIF(btrim(p.first_name), ''), split_part(p.email, '@', 1)),
         r.role,
         public.gst_user_can(p_user_id, 'unlock_sheets', NULL)
    FROM r
    JOIN public.profiles p ON p.user_id = p_user_id
   LIMIT 1;
$$;

-- ---------------------------------------------------------------------------
-- 10. Checks (each should return the value in its comment)
-- ---------------------------------------------------------------------------
-- SELECT count(*) FROM public.gst_duties;                                       -- 110
-- SELECT count(*) FROM public.gst_level_duties WHERE level = 'firm_admin';      -- 110 less what the firm untick
-- SELECT count(*) FROM public.gst_level_duties WHERE level = 'gst_manager';     -- 87 on day one
-- SELECT count(*) FROM public.gst_level_duties WHERE level = 'employee';        -- 10 on day one
-- SELECT public.client_approver_level('firm_admin'), public.client_approver_level('gst_manager');  -- t, f
