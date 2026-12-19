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

## Identity (Phase 0, `20261217100000_trusted_identity.sql`)

`gst_session_user_id()`, `gst_session_kind()` ('staff'|'client'),
`gst_session_staff_level()`, `gst_is_staff()`, `gst_session_client_id()`,
`gst_internal_call()` (service role / pg_cron), `gst_client_in_scope(client)`.
Never trust `p_actor_id` or `x-gst-actor`. Open `USING (true)` policies are
gone: a new table gets RLS on, a staff read policy
`USING ((select public.gst_is_staff()))` (TO anon, authenticated), and writes
only through SECURITY DEFINER functions with `SET search_path = public`.
A new table with `client_id` also gets `staff_client_scope_guard` (section 5 of
`20261211100000_client_approval.sql`).

## Phase 1: duties (`20261217110000_duties.sql`)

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

### Phase 1 as built (14 Dec 2026)

- **Catalogue**: 108 duties in `src/lib/duties/catalog.ts`, mirrored row for row by the seed of `gst_duties` (`node --experimental-strip-types scripts/verify-duties.mjs` fails when they differ, when a permission key is not a duty, or when code calls `can('x')` for an uncatalogued key). Every permission key is a duty with the same key. Day-one holders: firm_admin 108, gst_manager 85 (not `approve_any`, which lifts every approval limit, so the GST Manager's ₹1,00,000 limit holds), employee (every employee, whatever the role) 10.
- **Later duties** go in a later migration with the same two seed blocks (`INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES` and `WITH seed(level, duty) AS (VALUES`), appended to the end of `catalog.ts`; `verify-duties.mjs` reads every migration from `20261217110000` on, in file order. First: `helper_captcha_key_manage` (module `helper`, Firm Admin), `20261218100000_helper_captcha_key.sql`: save or remove the CAPTCHA service key that paired GST Keeper Helper PCs read.
- **`gst_level_duties` has an `employee` row set** as well as firm_admin and gst_manager: duties every employee held with no permission key before (add clients, mark inactive, reset client passwords, view portal passwords, edit ITC / RCM / Suspended, import GSTR-1 JSON, draft appeals, export reports).
- **Seed once**: a level's ticks are seeded only for a duty whose `gst_duties.seeded_at` is NULL, so a re-run never puts back a tick a manager took off. `('firm_admin','manage_roles')` is always ensured, and the Firm Admin can never lose it.
- **Extra functions** beyond the contract: `gst_user_can(user, duty, client)` and `gst_user_reaches_client(user, client)` (the decision for a named user, used by the rewritten helpers), `gst_my_scoped_duties()` (team-limited grants as `(duty, client_id)`), and `gst_team_delete(team_id)`.
- **Signatures**: `gst_duty_set_level(p_level, p_duty, p_on, p_reason)`, `gst_duty_grant(p_user, p_duty, p_team, p_expires_at, p_reason) → uuid` (a reason of 3+ characters, staff target, future expiry), `gst_duty_revoke(p_grant_id, p_reason)`, `gst_team_save(p_team_id, p_name, p_members uuid[], p_clients uuid[]) → uuid`.
- **Hand on only what you hold**: every panel write needs `manage_roles` and the duty itself; only a Firm Admin session changes the Firm Admin column. The trigger `staff_positions_duty_guard` holds the same rule for a role's ticks (`staff_positions`, `staff_position_permissions`).
- **A key not in the catalogue** answers as before duties (`gst_can` falls back to `user_permissions`).
- **Enforced in the database**: deleting a client (`delete_clients`, BEFORE DELETE trigger), GSTR-1 import mode and inactive marks (`edit_gstr1_import_mode`, `mark_client_inactive`), the Liberal switch (`switch_liberal_mode`). Helpers that were rewritten with the same signatures to read duties: `gst_staff_can`, `twob__staff_may`, `filing__can_edit`, `builder_bu_confirm_may_send`, `notice_case_admin`, `staff_require_employee_manager`, `auth_require_manager`, `portal_secret_staff`, `client_approver_level`, `admin_alert_viewer` (both now STABLE, not IMMUTABLE) and `annual_return_actor.can_unlock`.
- **Moved 14 Dec 2026** (`20261219220000`, applied 19 Dec 2026): `annual_return_signoff` and `set_annual_return_status` read `review_lock_annual`, `return_annual_working` (new), `allot_annual`, `override_annual_signoff` and `unlock_sheets` through `gst_user_can`.
- **Not moved yet** (still check the level by name in SQL; a duty given to an employee for these shows in the app but the database refuses the action until each moves to `gst_require`): `twob_restore_version*`, `staff_set_level` / `_password` / `_remove` / `_end_sessions`, `filing_status_unfile`, `manual_source_allow` / `_revoke`, `filing_pull_conflict_decide`, `annual_return_allot` / `_set_applicability_override` / the builder advance year open-close, `builder_itc_reversal_*`, `builder_bu_agreement_override`, `reco_override_opening`, `twob_prior_books_apply` / `twob_reopen_filed` / carry re-run / `twob_import2b_save_book` / reclaim / prior save, `staff_set_user_extras`, `staff_set_client_allotment`, `auth_set_client_totp_required`, `ai_api_key_admin`, `engagement_letter_audit`, `client_password_log_for`, `annual_return_docs_role_lock` / source lock.
- **App**: `can(duty, clientId?)` on the auth context reads `gst_my_duties` and `gst_my_scoped_duties`; until they answer (or on a database without duties) the catalogue's level holders plus the person's own permission keys stand in. Every `can*()` helper now asks `can()`. The panel is Settings → User Control → Roles & Responsibilities (`src/components/userControl/RolesDutiesTab.tsx`): who holds what (levels and roles, by area, with risk), grants to one person (end date, team), teams, what can this person do, copy from person, duty log.
- **Role comparisons left on purpose** (`scripts/verify-no-role-checks.mjs` allows them): AuthContext's own role derivation, the seller-only routing in MainLayout and SubscriptionsPage, `staffLevels.ts` (another person's level, as data), and lines marked `duties-ok:` comparing a *target's* level (sign-off allot block, bulk allot). Label switches by level are display, not checks.

## Phase 2: approvals (`20261217120000_approvals.sql`)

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

## Phase 3: policies (`20261217130000_policies.sql`)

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

## Phase 2 as built (`20261217120000_approvals.sql`, 14 Dec 2026)

Every name above is built as written. What the contract left open, and the
few additions (no name above changed):

- **Who decides.** A staff member who is not the requester, holds the action's
  duty or any route step's duty up to the request's current step (escalation
  widens, never narrows), has the client in scope (`gst_client_in_scope`), and,
  when the request carries an amount, is within the lowest matching
  `approval_limits` row for their level or position (action key or `'*'`), or
  holds `approve_any`. `approval__blocker()` gives the reason; the inbox shows
  it on rows that cannot be decided.
- **Running the action.** `approval_decide` runs `fn(payload || {approve,
  note, request_id, request_reason, requested_by, client_id})` inside a
  sub-block: an error marks the request `failed` with the message in `result`
  and keeps nothing the function did. The existing functions keep their own
  checks, so a decider who holds the duty but not the level that function asks
  for (e.g. `client_approval_decide`, `manual_source_allow`,
  `builder_itc_reversal_approve`: Firm Admin) gets a `failed` request, not a
  change. A rejection does not run `fn`, except for items already waiting on
  their own screens (below), whose rejection is the screen's own.
- **The seven existing approvals** are actions (`approval_actions`), each
  `public.approval_fn_<key>(jsonb)` (not callable with the public key):
  `client_approval` (`client_approval_decide` with the session token),
  `manual_source_allow`, `reco_override_opening` (amount from `p_amount` or
  payload `amount`), `twob_reopen_filed`, `advance_setoff_override` (decides
  the PENDING row as `decideOverride` does, mirrored to `audit_log`),
  `builder_fsi_consent` (approve sets `approved_at`; reject changes nothing and
  hides the item until the instruction is received again),
  `notice_reply_approval` (in_review → approved / changes_requested, as
  `setDraftStatus`; the trigger logs it), `builder_itc_reversal` (approve with
  the lines frozen at submission; reject = `builder_itc_reversal_withdraw`).
  The screens are unchanged and keep working.
- **One inbox.** `approval_inbox()` also lists what waits on those screens
  (`approval__existing_items()`: clients pending, overrides PENDING, FSI
  instructions received, drafts in review, ITC reversals submitted), with
  `request_id` null; `approval_decide_item(action, ref, approve, note)` records
  such an item as a request (asked by whoever asked on the screen, at that
  time; payload `{ref, _title, _link}`) and decides it through
  `approval_decide`. Their step is read from their age along the route.
  A requester's payload may not carry `ref` or `approve`.
- **Additions.** `approval_history(id)`; `approval_log.by_name` / `step`;
  `approval_escalate()` is also callable by a holder of `approve_any`;
  `approval_digest()` (pg_cron `approval-digest`, 03:30 UTC = 09:00 IST;
  `approval-escalate` at minute 7 of every hour) queues `email_outbox` kind
  `approval_digest` (added to `email_outbox_kind_check`), dedupe
  `approval_digest:<user>:<IST date>`, to each duty holder with something to
  decide (from `gst_duty_holders`), linking `tenant_app_origin()/approvals`;
  nothing is sent while the database has no app address.
- **Defaults.** Routes: step 1 `approve_<module>` 24 h, step 2 `approve_any`
  48 h for clients, returns, reco, annual, notices, builder. Limits: GST
  Manager up to ₹1,00,000 on `reco_override_opening` and
  `builder_itc_reversal` (the two actions that carry an amount).
  `approve_annual` has a route but no action yet.
- **Without Phase 1** the migration makes stand-ins for `gst_can` (the two
  manager levels hold every duty, so the limit never bites) and
  `gst_duty_holders`; it adds the `approve_*` duties to `gst_duties` only when
  missing, and only those it added get level holders (Firm Admin all; GST
  Manager the module approvals except clients).
- **App.** `src/lib/approvals.ts`, `/approvals` (`ApprovalsPage`: To decide /
  My requests / Decided, bulk decide with one note, filters by module and
  client, Excel / PDF through `src/lib/reportExport`), the Dashboard tile
  (`ApprovalsDashboardTile`), `RequestApprovalButton` (reason required). The
  page is open to all staff (no screen key); the sidebar lists it. The button
  is not yet placed on the existing screens.
## Phase 3 as built (14 Dec 2026)

Migration `20261217130000_policies.sql` (stand-ins for `gst_can` / `gst_require`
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
