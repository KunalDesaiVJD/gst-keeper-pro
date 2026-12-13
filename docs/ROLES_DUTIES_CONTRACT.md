# Roles, duties, approvals and policies: build contract (14 Dec 2026)

Shared contract for Phases 1 to 3 of the plan
(https://claude.ai/artifact/UTKTjCzJ8W6K6jc275WAer). Each phase is built in
parallel against the names below; change a name here first.

## Standing rule (the firm, 13 Dec 2026)

No role is ever hard-coded. An action said to be "for the Firm Admin / GST
Manager / anyone" is a **duty** in the Roles & Responsibilities panel, ticked
there for that role. Code asks `gst_can(duty)` (DB) or `can(duty)` (app), never
`role === 'firm_admin'`. `scripts/verify-no-role-checks.mjs` (in
`npm run typecheck`) refuses any new direct role comparison.

## Identity (Phase 0, `20261214120000_trusted_identity.sql`)

`gst_session_user_id()`, `gst_session_kind()` ('staff'|'client'),
`gst_session_staff_level()`, `gst_is_staff()`, `gst_session_client_id()`,
`gst_internal_call()` (service role / pg_cron), `gst_client_in_scope(client)`.
Never trust `p_actor_id` or `x-gst-actor`. Open `USING (true)` policies are
gone: a new table gets RLS on, a staff read policy
`USING ((select public.gst_is_staff()))` (TO anon, authenticated), and writes
only through SECURITY DEFINER functions with `SET search_path = public`.
A new table with `client_id` also gets `staff_client_scope_guard` (section 5 of
`20261211100000_client_approval.sql`).

## Phase 1: duties (`20261214130000_duties.sql`)

- `gst_duties(key text PK, module text, label text, risk text CHECK IN
  ('routine','sensitive','critical'), needs text NULL /* screen key */,
  description text, sort int)`. The existing permission keys are duties too
  (same key). Catalogue mirrored in `src/lib/duties/catalog.ts` (`DUTIES`);
  `scripts/verify-duties.mjs` checks the two match.
- Who holds a duty:
  - levels: `gst_level_duties(level app_role, duty)`; seeded so firm_admin and
    gst_manager hold exactly what they hold today (no change on day one).
    `firm_admin` can never lose `manage_roles` (no lock-out).
  - positions (employee roles): `staff_position_permissions` as today (keys =
    duties). Ready-made positions "Deputy Firm Admin" and "Reviewer / Approver"
    are seeded rows in `staff_positions` (not new `app_role` values).
  - per person: `gst_duty_grants(id, user_id, duty, team_id NULL, expires_at
    NULL, reason, granted_by, granted_at, revoked_at)` (temporary rights).
  - teams: `gst_teams(id, name)`, `gst_team_members(team_id, user_id)`,
    `gst_team_clients(team_id, client_id)`; a grant with `team_id` holds only for
    that team's clients.
- `gst_can(p_duty text, p_client uuid DEFAULT NULL) RETURNS boolean`
  (SECURITY DEFINER, STABLE): internal call → true; else the session user's
  level duties ∪ position duties ∪ live grants (team-scoped ones only for a
  client in the team), and `gst_client_in_scope(p_client)` when a client is
  given. Clients and signed-out callers → false.
- `gst_require(p_duty text, p_client uuid DEFAULT NULL)` raises SQLSTATE 42501
  `'You do not have the duty: <label>'`.
- `gst_my_duties() RETURNS SETOF text` for the app; `gst_duty_holders(p_duty,
  p_client DEFAULT NULL) RETURNS SETOF uuid` (who can do it; Phase 2 routing).
- Panel writes only through `gst_duty_set_level`, `gst_duty_grant`,
  `gst_duty_revoke`, `gst_team_save` (each `gst_require('manage_roles')`,
  logged in `gst_duty_log`).
- App: `can(duty, clientId?)` on the auth context (`useAuth().can`), loaded
  from `gst_my_duties()`.
- Duties Phases 2/3 rely on: `manage_roles`, `manage_policies`,
  `approve_returns`, `approve_reco`, `approve_annual`, `approve_notices`,
  `approve_builder`, `approve_clients`, `approve_any`.

## Phase 2: approvals (`20261214140000_approvals.sql`)

- `approval_actions(key PK, duty, module, label, fn regproc-name text,
  amount_path text NULL)`: a registered action runs `fn(payload jsonb) RETURNS
  jsonb` under the approver's session.
- `approval_requests(id, action, client_id NULL, payload jsonb, amount numeric
  NULL, reason text NOT NULL, requested_by, status 'pending'|'approved'|
  'rejected'|'cancelled'|'failed', step int, due_at, decided_by, decided_at,
  decision_note, result jsonb, created_at)`.
- `approval_routes(module, step, approver_duty text, hours int)`: default per
  module step 1 `approve_<module>` 24 h, step 2 `approve_any` 48 h.
- `approval_limits(action, holder_level app_role NULL, position_id NULL,
  max_amount numeric)`: default gst_manager up to ₹1,00,000.
- RPCs: `approval_request(action, client, payload, amount, reason)`,
  `approval_decide(id, approve boolean, note)` (never the requester; amount
  within limit; runs the action in the same transaction), `approval_cancel`,
  `approval_inbox()`, `approval_escalate()` (pg_cron hourly), daily digest to
  `email_outbox` (link to `/approvals`, never approve-by-link).
- App: `/approvals` page, Dashboard tile, `RequestApprovalButton`.

## Phase 3: policies (`20261214150000_policies.sql`)

- `gst_policy_defs(key PK, module, label, kind 'mode'|'number'|'choice',
  allowed jsonb, default_value jsonb, per_client bool, locked bool, risk text,
  help text, sort int)`; the 20 policies of the plan plus the product-locked
  list (`locked = true`, shown, never changed).
- `gst_client_groups(id, name)`, `gst_client_group_members(group_id,
  client_id)`.
- `gst_policy_values(policy, scope 'firm'|'group'|'client', scope_id uuid NULL,
  value jsonb, reason, set_by, set_at)`; log `gst_policy_log`.
- `gst_policy(p_key text, p_client uuid DEFAULT NULL) RETURNS jsonb` (client,
  then group, then firm, then default); `gst_policy_mode(p_key, p_client)
  RETURNS text` ('strict'|'approval'|'liberal').
- `gst_policy_set(p_key, p_scope, p_scope_id, p_value, p_reason)` needs
  `manage_policies`.
- "Needs approval" calls Phase 2's `approval_request`.
- App: Settings → Controls (`/controls`), `usePolicy(key, clientId)`.

## SQL rules for all three

Idempotent (safe twice), no UUID literals, no app or database address, no firm
name. All SQL is run once by the firm at the end, combined with Phase 0.

## Phase 3 as built (14 Dec 2026)

Migration `20261214150000_policies.sql` (stand-ins for `gst_can` / `gst_require`
when Phase 1 is not applied: the Firm Admin holds every duty), tests
`supabase/tests/policies/run.sh` (local PostgreSQL; applies the file twice).
App: `src/lib/policies.ts` (`usePolicy`, `pushTolerance`, `useHsnRequired`,
`setPolicy`, client groups), `src/pages/ControlsPage.tsx` (`/controls`, sidebar
"Controls", and a Controls tab on Settings that opens it): firm defaults,
client groups, per client, history; Excel / PDF through the Reports Hub export.

Beyond the contract: `gst_policy_defs.enforced` / `enforced_where` (set by the
migration only when the wiring is in place; Controls shows "Not yet enforced"
otherwise), `gst_policy_number`, `gst_policy_item` (per-item maps),
`gst_policy_can_manage()`, `gst_client_group_save` / `_delete` (manage_policies,
a reason, logged), `gst_hsn_required(client, fy)`. A client sits in one group at
most. Policy 4 is two rows (`gstr3b_push_tolerance`, `gstr3b_push_untied`), so
there are 21 switchable rows and 6 locked ones.

Wiring rewrites the **live** definition of a function (as the trusted identity
migration does) rather than pasting an older copy over later rewrites; a block
whose pattern is not found leaves its policy not enforced and raises a NOTICE.
Older switches that hold the same rule stay and are kept in step both ways
(`gst_policy_apply` writes them; a trigger turns a change on the old screen into
a policy value, logged with `source = 'screen'`; the session setting
`gst.policy_sync` stops the round trip). Values that differed from the defaults
on the day (Liberal clients, the idle minutes, the client authenticator, the AI
reading scope) were carried over as values, so nothing changes on day one.

| # | Policy (key) | Enforced where, or why not yet |
|---|---|---|
| 1 | 2B Reconciliation editing (`twob_reco_editing`, per client) | Enforced: `clients.liberal_2b_reconciliation`, kept in step both ways (`gst_policy_apply`, trigger `z_gst_policy_from_liberal`, new clients follow the firm default); every page and function reads the column as before. `clients_liberal_switch_guard` lets the policy's own sync through. |
| 2 | Filing status by pull only, per return type (`filing_pull_only`) | Not yet: `filing_pull_only(return type)` takes no client and the app mirrors it in `PULL_ONLY_RETURN_TYPES`; wiring one without the other would split them. |
| 3 | Reco openings from pull only (`reco_openings_pull_only`) | Enforced (Strict): trigger `trg_manual_source_policy` refuses a `reco:` manual allowance. Approval keeps today's one-off allowance, not yet routed through `approval_request`. |
| 4a | GSTR-3B push gate tolerance (`gstr3b_push_tolerance`, firm) | Enforced: `reco_tol()` (gate and reco functions) and the app's push check (`suspendedRecoCalc.ts`, `gstReceivableRecoCalc.ts` through `pushTolerance()`). The reco pages' own display of a difference is not changed. |
| 4b | Push untied (`gstr3b_push_untied`) | Not yet: Approval needs the push registered as a Phase 2 action; today Strict. |
| 5 | Changing a filed month's books (`prior_month_books`) | Not yet: `twob_prior_books_apply` is applied directly by a manager; no approval route. |
| 6 | Reopening a filed return (`reopen_filed_return`) | Not yet: routing `twob_reopen_filed` through `approval_request` would change today's behaviour (a manager reopens with a reason) and needs a registered action. |
| 7 | Annual return sign-off people (`annual_signoff_people`) | Not yet: three people are held in `annual_return_signoff` and `signoffFlow.ts` in several places. |
| 8 | Typing over portal figures (`gstr9_portal_override`) | Not yet: the source lock is not rewired. |
| 9 | HSN Table 17 compulsory (`gstr9_hsn_required`, per client) | Enforced: `annual_return_hsn_problem` wraps the live check (kept as `annual_return_hsn_problem_core`) with `gst_hsn_required()`, so Mark prepared, Verify and Lock follow it; the app's self-check and `stampHsn` read `useHsnRequired()`. Unknown turnover counts as above. The self-validation question "hsn" is still asked. |
| 10 | Books-vs-portal gate (`gstr9_books_portal_gate`) | Not yet: Approval needs an approval action for Verify / Lock; today Strict. |
| 11 | BU value confirmation (`builder_bu_confirmation`) | Not yet: Approval needs an approval action; today Strict with the override right. |
| 12 | New client approval (`client_approval`, firm) | Enforced: the end of `clients_approval_on_insert` (live definition) approves a pending client when Off, or Off for managers and the adder holds `approve_any`. Clients already pending stay pending. |
| 13 | Notice auto-link confidence (`notice_link_confidence`, firm) | Enforced: `notice_case_link_min_confidence()`, read by `notice_case_links_gate`. |
| 14 | Notice auto-close per form (`notice_auto_close`, per client) | Enforced: part 3 of `notices_sweep` (closing by form rule). The other closing parts (closure folder, paid refund, LUT, DRC-03) are not switched. |
| 15 | AI reading of client documents (`ai_reading_scope`, firm) | Enforced: `ai_settings.consent_scope`, kept in step both ways with Reply Factory -> AI. |
| 16 | Version restore (`version_restore`) | Not yet: the restore functions check the restorer themselves. |
| 17 | Idle lock minutes (`idle_lock_minutes`, firm) | Enforced: `auth_security_settings.idle_lock_minutes`, kept in step both ways; read by `IdleLock`. |
| 18 | Trusted device days (`trusted_device_days`, firm) | Enforced: `auth_trusted_device_add` (0 trusts no device); a trust given before keeps its date. |
| 19 | Client authenticator (`client_authenticator`, firm) | Enforced: `auth_security_settings.client_totp_required`, kept in step both ways; read by `auth-session`. |
| 20 | Exports of all-client reports (`all_client_exports`) | Not yet: exports are made in the browser; no approval before download. |
| L | One reclaim per 2B document, FSI never 4A(3), password hashes hidden, change log, Sonnet-only AI, staff authenticator | Locked: shown, `gst_policy_set` refuses them. |
