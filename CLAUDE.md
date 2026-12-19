# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Permanent rules (project-specific, do not violate)

- **Supabase project is `gcquafqxbykxkbexcdpy`.** This is the only backend. The credentials in `.env` (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PROJECT_ID`, `VITE_SUPABASE_PUBLISHABLE_KEY`) point here. `.env` and `supabase/config.toml` both point here. Never reintroduce the old Lovable project id `mlgxmhzlqykwdvvybhnk`.
- **Ignore the `SUPABASE_PROJECT_REF` environment variable — it is wrong.** It is set to `hubyywmodekfdzhwiumb`, which is a *different, live* Supabase project on the same account ("info@vjdesai.com's Project"). Applying a migration to it would hit real data belonging to the firm. Always pass `gcquafqxbykxkbexcdpy` explicitly. `SUPABASE_ACCESS_TOKEN` is correct and can reach all three projects on the account, so nothing stops a wrong-project write except naming the ref by hand.
- **Apply DB migrations directly to project `gcquafqxbykxkbexcdpy`.** Add a new timestamped file under `supabase/migrations/` AND apply it to the live project — both must stay in sync. There is **no migration ledger**: this project has never been Supabase-CLI-managed, so `supabase_migrations.schema_migrations` does not exist and nothing records which files were applied. The directory is a convention held together by discipline; verify by checking that the objects a migration declares actually exist. Since 13 Dec 2026 (white-label Phase 0) a new firm's database is built from `supabase/baseline/` (schema dump, reference seed, manifest) and the migrations after it by `scripts/db-migrate.mjs`, which records each file in `public.app_migrations`; so a migration after the baseline must be safe to run twice, never names this project's or app's address (read `tenant_supabase_url()` / `tenant_app_origin()`, set per database by `tenant_instance_set`), and never names a row by its UUID (data fixes go in `supabase/data-fixes/`) — `verify-migrations.mjs` in `npm run typecheck` checks the last two. Read `docs/WHITE_LABEL.md` first. Since 14 Dec 2026 (Phase 1) **no code names the firm**: its name, FRN, address, partner, e-mail, domains and logo come only from `firm_profile` (Settings → Firm profile, Firm Admin, `firm_profile_save`), read through `BRAND` / `REPORT_FIRM` / `useFirmBrand` / `<FirmLogo />` in the app, `firm_name()` etc. in SQL and `_shared/firm.ts` (`loadFirm()`) in Edge Functions; `verify-tenant-branding.mjs` in `npm run typecheck` checks it. Since Phase 2 no code names the app's or the database's address either (the app uses `window.location.origin` / `.env`, Edge Functions `tenant_instance` through `loadFirm()`), and each firm's Chrome extension is built by `node scripts/build-extension.mjs` (the copy in `extension/` is this firm's). Since Phase 3 a new firm is set up by Actions → Provision a firm (`scripts/provision-firm.mjs`, `node scripts/verify-provision-firm.mjs`); the baseline holds only the `public` schema, so **a new storage bucket, storage policy or pg_cron job needs a migration** (as `20261215100000_tenant_storage_and_jobs.sql`), never only the dashboard. Since Phase 4 a firm's database may hold a signed licence (`tenant_licence`, `licence_state()`, installed by Actions → Issue a licence / `scripts/licence.mjs`): it makes the database read-only after expiry plus 15 days and enforces staff / client limits, only where a licence exists (the seller's own database has none and no licence triggers); a new public table is guarded by itself (`licence_guard_on_ddl`), so a table that must stay writable when read-only goes in `licence_guard_exempt`. Firms get updates ring by ring through Actions → Release to firms (`scripts/release-firms.mjs`); a new Edge Function goes in `scripts/lib/edgeFunctions.mjs`.
- **Identity is proven, never claimed (trusted identity, `20261217100000`, 14 Dec 2026).** The app still talks to Postgres with the anon key (`auth.uid()` is NULL), but every request carries `x-gst-session` (the `auth-session` token; `src/lib/changeLogHeaders.ts` adds it to `/rest/v1`, `/functions/v1` and `/storage/v1`), the extension and office agent `x-gst-device` (the paired device key; extension 0.21.6, `MIN_EXTENSION_VERSION`), pg_cron calls to Edge Functions `x-gst-cron` (Vault `gst_cron_secret`). The database answers who is acting only through `gst_session_user_id()` / `gst_session_kind()` / `gst_is_staff()` / `gst_session_client_id()` / `gst_verified_actor()`; `p_actor_id` and `x-gst-actor` count only for an internal call (`gst_internal_call()`: service role or pg_cron). The PostgREST gate `gst_pre_request()` refuses any request with no proven caller except the signed-out pages' calls (its allow-list; kill switch `gst_gate_settings.enforce`), and a client login may call only the functions in `gst_client_rpc_allow`. **RLS policies are no longer open**: a new table gets RLS on, a staff read policy `USING ((select public.gst_is_staff()))` TO anon, authenticated (a client's own rows by `gst_session_client_id()`), and writes through SECURITY DEFINER functions with `SET search_path = public` that check the caller (`gst_require(duty)`); never `USING (true)`. Realtime `postgres_changes` sees no headers, so screens also poll (`src/lib/livePoll.ts`). The four identity functions (`gst_session`, `gst_session_staff_level`, `gst_actor_client_scope`, `gst_actor_hidden_clients`) remember a found answer for one statement and one set of headers (`20261219150000`): per-row helpers inside views re-ran the policies tens of thousands of times a request (Notices Home 12 s, over anon's 3 s timeout); a rewrite of any of them must keep that cache. The deliberate no-policy tables (`portal_sessions`, `client_password_resets`, `doc_links`, `assistant_knowledge`, …) stay as they are. The Supabase management API bypasses RLS: test with the anon key and a session header, or with `supabase/tests/full_schema/run.sh` (baseline + every later migration twice, 8 files of security checks).
- **No role is ever hard-coded (the firm, 13 Dec 2026).** An action said to be for the Firm Admin, the GST Manager or anyone is a **duty** in Settings → User Control → Roles & Responsibilities (`gst_duties`, `src/lib/duties/catalog.ts`, `20261217110000`), ticked there for that role; code asks `can('<duty>', clientId?)` in the app and `gst_can` / `gst_require` in SQL. `verify-no-role-checks.mjs` and `verify-duties.mjs` in `npm run typecheck` enforce it. Approvals go through the engine (`approval_request` / `approval_decide`, `/approvals`, `20261217120000`); strict / needs-approval / liberal rules are policies (`gst_policy(key, client)`, Settings → Controls, `20261217130000`). Read `docs/ROLES_DUTIES_CONTRACT.md` first.
- **Run `npm run build` and `npm run typecheck` before committing.** Both must be green. `vite build` does not type-check, which is how queries naming columns that do not exist shipped to production; `npm run typecheck` (scripts/typecheck.mjs) fails on any type error in the notices & litigation module and on any new error elsewhere (existing ones are frozen in `scripts/tsc-baseline.json`).
- **Every AI call is Claude Sonnet at medium effort, nothing else (the firm, 25 Oct 2026).** The one definition is `supabase/functions/_shared/aiModel.ts` (`AI_MODEL`, `AI_CLI_MODEL`, `AI_EFFORT`; the app reads it through `src/lib/aiModel.ts`, the office agent has the copy `agent/src/read/aiModel.ts`). The callers (`notice-ai/claude.ts`, `notice-ai/cli.ts`, `agent/src/read/claude.ts`) send those values whatever a request, claim or setting names; `ai_settings` refuses any other model or effort (constraint `ai_settings_sonnet_medium_only`, `20261025190000`); and `node scripts/verify-ai-model.mjs`, run by `npm run typecheck`, fails on any other model id or effort, or on code that talks to Claude outside those callers. Never add a model or effort choice, and never widen the constraint.
- **Edge Functions deploy from main by themselves** (`.github/workflows/edge-functions.yml`, 11 Dec 2026): a merged change to a function's folder, `_shared/`, `notice-ai/` or `supabase/config.toml` redeploys it; Actions → Edge Functions → Run workflow redeploys them all. A function the app calls without a Supabase JWT needs `verify_jwt = false` in `supabase/config.toml`. Never leave a merged function change undeployed (after #349 the live `doc-open` still knew only `superadmin`, and every `/d/` link refused the Firm Admin).
- **Never edit via Lovable.** This repo has been migrated off Lovable; all changes happen through Claude Code. Do not rely on Lovable round-tripping, and ignore the Lovable instructions still present in `README.md`.
- **The GST Keeper Helper (`helper/`) is a wrapper around `extension/` (15 Dec 2026).** The Helper is mandatory — portal operations only work through it, not through the Chrome extension alone (`HELPER_REQUIRED` in `src/lib/helperBridge.ts`). The extension source of truth is `extension/`; all code changes go there. The `helper/` folder is the Electron shell (tray, WebSocket bridge, auto-updater, CAPTCHA key cache) that bundles `extension/` at build time. **A Helper release publishes automatically** when a merged PR touches `helper/` or `extension/` on main (`.github/workflows/helper-release.yml`, same pattern as `edge-functions.yml`). The workflow auto-bumps the patch version and publishes to GitHub Releases. Installed Helpers auto-update (checks at start + every hour, installs silently when no portal windows are open) from the firm's own Supabase Storage first (public bucket `helper-releases`, copied there by the same workflow, `20261219230000`; office networks drop GitHub), GitHub Releases second; the app shows an update window as soon as a newer Helper is out (`HelperUpdateGate`, Update now / installer / GitHub page), skippable twice per PC, then work stops until updated (19 Dec 2026). Manual fallback: Actions → Helper release → Run workflow (Publish ticked), or `gh api .../dispatches` from a cloud session. A merged extension change that is not followed by a Helper release will not reach staff PCs (the auto-trigger handles this). The app side (`src/lib/helperBridge.ts`) bridges to the Helper over a local WebSocket (ports 47815–47819); `src/components/layout/PortalLinkBadge.tsx` shows the connection status. CAPTCHA key: single-row `helper_captcha_key` in DB, duty `helper_captcha_key_manage` to save/remove, any paired Helper can fetch it (`helper_captcha_key_for_device`). Read `docs/HELPER_DESKTOP_APP.md` if it exists.
- **Unsubscribe from PR activity right after creating a PR, unless asked to watch it.** Still open a (draft) PR after every push, as usual. The platform auto-subscribes the session to the new PR's activity the instant `create_pull_request` returns — this is not something choosing not to call `subscribe_pr_activity` prevents, confirmed live on 2026-08-14 (PR #51 got a `subscription.created` system event despite no explicit subscribe call). So the actionable move is the opposite: call `unsubscribe_pr_activity` on the just-created PR immediately afterward, before ending the turn, unless a human explicitly asked this session to monitor/babysit that specific PR. Left subscribed, every GitHub event on the PR — including noisy third-party bot comments like a Vercel deploy-status ping on every push — gets relayed into the session as a wake-up.

## Commands

- `npm run dev` — Vite dev server on port 8080 (host `::`)
- `npm run build` — production build (run before every commit)
- `npm run typecheck` — type-check gate (run before every commit; `-- --update-baseline` only after fixing errors)
- `npm run build:dev` — development-mode build
- `npm run lint` — ESLint over the repo
- `npm run preview` — preview the production build

There is no test runner configured in this project.

## Architecture

Single-page React 18 + TypeScript app built with Vite (SWC), styled with Tailwind + shadcn/ui (Radix primitives in `src/components/ui`). It's a GST practice-management tool for a CA firm: staff manage clients, GST filings, 2B reconciliation, RCM, and ITC summaries; clients get a read-only-ish portal.

**Backend.** All data and auth go through Supabase (`@supabase/supabase-js`). The typed client lives in `src/integrations/supabase/client.ts` (auto-generated header — configured from `.env`), and `src/integrations/supabase/types.ts` holds generated DB types. Data fetching is done with direct `supabase.from(...)` calls and `@tanstack/react-query`.

**Auth is custom, not Supabase Auth's email flow.** `src/contexts/AuthContext.tsx` is the heart of it:
- Five roles via the `app_role` enum: `superadmin`, `firm_admin`, `gst_manager`, `employee`, `client`. Since 6 Dec 2026 (`20261206110000` / `110100`) **`firm_admin` holds every operational right** the superadmin held (passwords, levels, overrides, allowances, restores), and `superadmin` is the **seller's login only**: it opens `/subscriptions` alone (MainLayout), keeps one subscription per licensed firm and creates its Firm Admins (`seller_*` functions; `subscriptions`, `subscription_firm_admins`, `subscription_log` are RLS on with no policies; a firm on its own database gets its Firm Admin from `firm_admin_bootstrap`, SQL editor only; the seller login from `seller_bootstrap`). **A new role check names `firm_admin`, never `superadmin`**; re-running section 1 of `20261206110100` rewrites any function that still names `'superadmin'`. The licensing plan: https://claude.ai/artifact/RGqtHNyH7m3C9BWbH1Pf8H.
- Login calls Postgres RPCs: `authenticate_staff` and `authenticate_client` (clients log in by GSTIN or `client_user_id`, not email). First-login password changes go through `complete_first_login` / `complete_client_first_login`; staff snapshot via `get_user_snapshot`.
- Session is persisted in `localStorage` under the key `vjdesai_user` (a fallback layer alongside Supabase's own session).
- Permissions: `firm_admin` and `gst_manager` implicitly have everything (the seller `superadmin` has none). An `employee` holds ONE position (`profiles.position_id` → `staff_positions`), and the position carries the keys (`staff_position_permissions`); a GST Manager / superadmin may also give one person extra keys on top of their role (`staff_user_extra_permissions`, only through `staff_set_user_extras`; never make a role for one person); the DB derives `user_permissions` = role keys ∪ extras and refuses direct writes (`20261014120000_staff_positions.sql`, `20261025100000_staff_roles_and_extras.sql`, tests `supabase/tests/staff/`). Keys, labels and groups live in `src/lib/permissionCatalog.ts`; since 26 Nov 2026 a role also chooses the screens an employee opens (`module_*` keys, `MODULE_PATHS`, checked by the sidebar, MainLayout per route and the GST Assistant; an employee holding no screen key opens every screen; `20261126120000`), each action names its screen (`needs`, linked by `applyKeyChange`), and roles start from `ROLE_PRESETS` or a copy of another role — a new screen needs its key and paths there; checks go through the `can*()` helpers on the auth context — use those rather than checking roles directly. Positions are managed only by GST Manager / superadmin (Settings → User Control). Passwords change only through `staff_set_password` / `staff_set_client_password`, which check who is acting. Levels (`user_roles`) change only through `staff_set_level` / `staff_add_level` / `staff_remove` (a trigger refuses direct writes; the GST Manager level is the superadmin's alone, with their password; changed in Settings → User Control → People or Dashboard → User Management); `staff_end_sessions` signs a person out everywhere (`profiles.sessions_ended_at`, checked by AuthContext) — `20261017100000`/`110000`/`140000`/`150000` (a GST Manager's or the superadmin's sessions only by the superadmin, with their password), tests in `supabase/tests/staff/`. Clients reset their own password by e-mailed link (`/reset-password`, the `client_password_reset_*` RPCs, Edge Function `client-password-reset`, never `email_outbox`), and every staff level may reset a client's (logged in the private `client_password_log`); the link's address is this database's `tenant_instance.app_origin` (no write grant for the public key; set only by `tenant_instance_set` in the SQL editor), never from a setting the app can change, and with none set no link is sent; one lock order, the limits lock (requests and staff links, so the hourly limits are hard), then the `clients` row, then the client's advisory lock; Edit Client's GST-password sync leaves the client's reset link and waiting request alone (`p_close_resets`) (`20261020140000`, tests in `supabase/tests/client_password/`); read `docs/CLIENT_PASSWORD_RESET.md` first.
- Login security (6 Dec 2026, `20261206100000`): every sign-in goes through the Edge Function `auth-session` (password, then an authenticator code for staff; one live session per person in `auth_sessions`, a new sign-in ends the old; IP and browser of every step in the private `auth_login_activity`); the browser holds only a session token (`gstk_session_token`) checked every minute by `auth_session_status`; a 15-minute idle lock asks the password again (`IdleLock`); managers see Settings → User Control → Sign-in security; clients' GST portal passwords live only in the private `client_portal_secrets` (never `clients.gst_password`, kept NULL by a trigger), read by staff through `src/lib/portalSecrets.ts` with their session token and by extension 0.21.0 with its paired device key (`20261206120000`, §7 of the doc); the administrator's Dashboard shows `admin_alerts` (new clients, a user on more than 3 IPs in a financial year); a device that passed the code may be trusted 30 days (`auth_trusted_devices`, browser id `gstk_device_id`, revocable in Sign-in security; never the seller's login; `20261206130000`, §8 of the doc); the login hashes `profiles.password` / `clients.client_password` are not readable or writable with the public key (`20261206140000`, column grants and the trigger `a_login_password_guard`, §9): **never `select('*')` on clients or profiles** (name the columns, `CLIENT_COLUMNS`; `verify-hidden-columns.mjs` in `npm run typecheck`), and a migration adding a column to either ends with `SELECT public.login_hash_columns_regrant();`. Read `docs/LOGIN_SECURITY.md` first.
- Client allotment (25 Nov 2026, `20261125140000`): a GST Manager / superadmin may limit an employee to allotted clients (Settings → User Control → Client access; `staff_client_scope`, `staff_client_allotments`, only through `staff_set_client_allotment`, logged in `staff_client_allotment_log`). Off by default = every client. The database holds it: `gst_actor_client_scope()` reads `x-gst-actor` (NULL = no limit), and the RESTRICTIVE policy `staff_client_scope_guard` sits on every RLS table with `client_id` (and `clients.id`); views over client data are `security_invoker`. **A new table with `client_id` must get the guard** (re-run section 5 of `20261211100000_client_approval.sql`, which supersedes section 4 of that migration: the guard also hides clients not yet approved), a new view over client data must be `security_invoker`, and a new SECURITY DEFINER function that lists several clients' rows must filter by `gst_client_in_scope(client_id)` (definer functions bypass RLS). Read `docs/CLIENT_ALLOTMENT.md` first.
- Client approval (11 Dec 2026, `20261211100000`): every staff member may add a client; one added by anyone but the Firm Admin is saved `clients.approval_status = 'pending'` (BEFORE INSERT trigger from `x-gst-actor`; a request naming no user is pending too) and, until the Firm Admin approves it through `client_approval_decide` (session token; a rejection needs a reason; logged in `client_approval_log`), only the Firm Admin and the person who added it reach it or its rows (`gst_actor_hidden_clients()` in the same guard and in `gst_client_in_scope`; scheduled syncs and the agent on the public key do not reach it). The approval columns change only through that function (trigger `a_clients_approval_guard`). The Firm Admin approves on Dashboard / Clients (`ClientApprovalsSection`) and gets an `admin_alerts` row for every new client and every new staff user (`new_user`). Service-role jobs bypass RLS and still see pending clients. Tests `supabase/tests/client_approval/run.sh`. Read `docs/CLIENT_APPROVAL.md` first.

**Global state** is three nested React contexts (see `src/App.tsx`), in order: `AuthProvider` → `MonthProvider` → `ClientProvider`.
- `MonthContext` holds the selected GST return period as a `MM/YYYY` string, defaulting to the **previous** month (returns filed this month are for last month).
- `ClientContext` holds the currently selected client id. Many pages are scoped by the (month, client) pair.

**Routing.** `react-router-dom` in `src/App.tsx`. `/login` is public; everything else is nested under `MainLayout` (sidebar shell). Pages live in `src/pages/` (Dashboard, Clients, 2B Reconciliation, 2B & RCM, Suspended Reco, ITC Summary, RCM Summary, Manage Masters, Filing Status, GST Running Update, GSTR1 Data, Manage Employees, User Control, Settings).

**Change log.** Every change to a GST working table (2B, ledgers, ITC, recos, filing status and the prior-month tables, GSTR-1/3B, RCM, advances, builder incl. BU confirmations, client GST fields, scheme changes and the Liberal switch, portal pulls incl. DRC-03 and refunds, manual-entry allowances; 109 tables) is kept append-only in `gst_change_log`: a row trigger keeps each changed row in the unlogged `gst_change_log_stage`, and at COMMIT a deferred trigger (`gst_change_log_flush`) writes the log rows, each table by its own `gst_change_log_for_<table>` written by `gst_change_log_attach` (migration `20261021150000`, sorts after the other 21 Oct migrations); the log of a transaction is visible only once it commits (`SET CONSTRAINTS public.gst_change_log_flush IMMEDIATE` to see it earlier), and a save whose log cannot be written fails its COMMIT, never saved untraced, so **a migration that renames or drops a column of a logged table must attach it again**. The person comes from the `x-gst-actor` / `x-gst-source` headers the app (`src/lib/changeLogHeaders.ts`, the tab's own user set by AuthContext, `/rest/v1` only), extension 0.17.0 (the app user's `actorId` on every job the app starts; the requester on queued jobs, Chrome runner and agent) and the agent send, else only a saved-by stamp the change itself wrote; builder rows deleted by a cascade keep their client (`gst_change_log_gone`). Read on `/change-history` (keyset pages by `(at, seq)`, each read led by its client, month, year (`fy`) or person as a one-value range so it reads that index; last 30 days unless a client, month, year or dates are chosen; a deleted client by the name and GSTIN its delete logged) and the pages' History buttons (key `view_change_history`); a new GST table gets `SELECT gst_change_log_attach(...)` in its migration (`p_private` for a token). Read `docs/GST_CHANGE_LOG.md` first.

**GST data reminders** (Settings → GST Reminders, `/reminders`): the dates live in `supabase/functions/_shared/reminderPlan.ts`, shared by the daily job `queue-gst-reminders` (pg_cron 9:30 IST, last month's period and this month's) and the page (`src/lib/reminderPlans.ts`). GSTR-1, GSTR-1 (IFF), GSTR-3B, GSTR-3B (Q, 22nd / 24th by state), GSTR-6 and GSTR-7 follow a period's own dates (`reminder_period_plans`, any day from the first of the period month to the due date) or else the standard days of the following month (`return_reminder_schedules`); at most one reminder a client, return and period a day, only the latest step whose date has come, nothing after the due date, a reminder queued before a step's date not standing for that step, a cancelled one never re-queued, each step deduped (`email_outbox.dedupe_key`); other returns keep the per-client interval ladder; a month's own wording for a step replaces its template for that period only (`reminder_period_emails`, the Dates tab's E-mail button; `20261025120000`), and Send now can carry a one-off wording that is never saved (`customEmail`) (`20261024150000`, `node --experimental-strip-types scripts/verify-reminder-plan.mjs`).

**Database.** Migrations are timestamped SQL files in `supabase/migrations/`. They define the enums (`app_role`, `registration_type`, `filing_status_type`, `return_type`), RLS policies (gated via the `has_role` SQL function), and the RPCs the auth flow depends on.
**Document links.** A stored file is never shown by its storage address: the app links `/d/<id>` (`src/lib/docLinks.ts`, `docHref` / `openDoc`, and a rewriter in `App.tsx` that turns any storage `<a href>` into its short link; exports write `<the app's own origin>/d/<id>`, e-mails the database's `tenant_instance.app_origin`), the page `/d/:id` asks the Edge Function `doc-open`, which checks the signed-in person and streams the file (`20261025210000_doc_links.sql`). Stored URLs stay as they are. `return-pdfs` is private (`20261026080000`; its public address no longer answers, so every reader goes through `doc-open` or a key); the other buckets are still public and the anon key can still read `return-pdfs` until the extension uploads without upsert; read `docs/DOCUMENT_LINKS.md` first.
**Path alias.** `@/` → `src/` (configured in `vite.config.ts` and `tsconfig`).

**Other notable libs:** `react-hook-form` + `zod` for forms, `recharts` for charts, `jspdf`/`jspdf-autotable` and `xlsx` for PDF/Excel export, `date-fns`, `sonner` + the shadcn toaster for notifications.

## GST Assistant

The side panel on every staff screen (Ctrl J; 23 Nov 2026): answers from the docs and live figures, takes the user to a screen, shows a numbered screenshot and a guided walk, and fills a screen's own fields after the user approves (the screen's own Save stores them; it never writes to the database itself). Edge Function `gst-assistant` (Sonnet 5.5 at medium effort, pinned in `verify-ai-model.mjs`; reads only `readRules.ts` tables, never a client with `ai_opt_out`); tokens per user in `assistant_usage` (read-only to the app), Settings → AI Assistant (`20261123100000`). It keeps up by itself: the live page, `src/lib/assistant/screens.generated.ts` (written by `npm run build` / `typecheck`), and the private `assistant_knowledge` loaded from main by `.github/workflows/assistant-knowledge.yml`, so **a GST change only has to keep its doc current**. Read `docs/GST_ASSISTANT.md` first.

## Builder module (GST on real estate promoters)

A self-contained module for promoter clients (`clients.regular_sub_type = 'Builder'`):
project and unit masters, bookings and receipts, BU events and the unit-wise
differential, a corrections layer, TDR/FSI reverse charge, and working papers.
Engines are `src/utils/builder*.ts`, data access `src/lib/builder*.ts`, pages
`src/pages/Builder*.tsx`, schema `supabase/migrations/*_builder_phase*.sql`.
Step pages head with `BuilderSectionHeader` (not PageHeader's compact form); a
project with no units shows `BuilderGettingStarted`. Builder Reports are an
audit file (`WP_REF`, `withWorkingPaperFrame` in `src/utils/builderReportTables.ts`:
W/P ref, preparer, sign-off sheet); the page previews the very ReportTable it exports.
A BU event's `bu_date` is the completion date, the earlier of the permission and
first occupation (`20261025100000`); FSI reverse charge is never 4A(3) ITC (`rcmItcBlocked`)
except the commercial leg in a REP other than an RREP for Claim/Partial-ITC (`itc_cgst`/`itc_sgst`,
`builderFsiCredit.ts`, outside the carpet apportionment, counted by the GST Receivable reco), and its
3.1(d) value is the FSI portions, not tax ÷ 18% (`20261025130000`, §12 of the positions doc).

**Read `docs/BUILDER_GST_POSITIONS.md` before changing anything here.** Several
behaviours are the firm's elected *positions*, not obvious defaults — the flat
18% on delay interest departs from s.15(2)(d) deliberately, bounce reversals are
unavailable on invoiced amounts, the BU cut-off deducts value *taxed* rather than
value *received*, and the 1%/5% cap on FSI is summed per unit rather than
blended. Changing one of these without reading why it is that way will produce
wrong tax, not just a failing test.
BU agreement value confirmation: one e-mail per send to typed To/CC addresses, one link listing the outstanding units; only an address on the e-mail may answer, proved by a 6-digit code e-mailed to it (Edge Function `bu-confirm-code`, never `email_outbox`, no Sent Items copy; hashes in the private `builder_bu_confirm_codes`, RLS on and no policies like `client_password_resets`), never the firm's own (`vjdesai.com`, staff profile e-mails: staff clear a unit only through the override); the send carries what the pop-up showed, so a dispute given meanwhile stops it and a dispute asked about again is kept in `builder_bu_confirm_answer_history`; a unit left unticked gets a `NOT_SENT` row that still blocks filing; a newer request replaces the earlier link only once its e-mail is out; the posting gate still reads `builder_bu_agreement_confirmations`; the public key only reads the requests, the per-unit rows and the history, and the trigger `builder_bu_confirm_write_guard` refuses any write the send, the answer or Accept did not make; a unit's own token answers only for a per-unit e-mail of before 21 Oct 2026, and only by `legacy_emails`, recorded once when the migration is applied (never from `clients.email` or `email_outbox`, which the public key can write); a caller (one IPv4 address or IPv6 /64) gets 5 codes an hour and 10 a day to an address on a link (a proof holds on one link only) and 20 a day over all links, and over every link and caller at most 40 codes are e-mailed a day to an address (none on a link with nothing open); each code e-mail is marked with a reference the page shows next to the Code box (never "the latest e-mail"), and a code whose digits are typed on another page is spent (`typed_elsewhere_at`), so that answer is no free guess; the proof lives only in the tab's sessionStorage (`20261021140000`, `20261021160000`, tests `supabase/tests/bu_confirm/run.sh`, `deno test --allow-read supabase/functions/bu-confirm-code/test/` and `node scripts/verify-bu-confirm.mjs`, §6 of the positions doc).

**Filing Status is pulled only** (20261021110000, extension 0.15.0; released inside 0.17.0, which also carries 0.16.0's reco pull and push gate and the change log's headers; `MIN_EXTENSION_VERSION` 0.16.0): Filed, ARN, filing date and PDF come from `filing_record_pull` (the extension's checked pull, for a staff member's request, PDF only at this project's return-pdfs address) or `filing_attach_manual`; pulled only are GSTR-1 and GSTR-3B (a manual upload needs a superadmin's `manual_source_allowances` entry, closed by a pull that lands the checked PDF), while GSTR-1 (IFF), GSTR-3B (Q), GSTR-6 and GSTR-7 keep a manual route until their pull is proven (`filing_pull_only` / `PULL_ONLY_RETURN_TYPES`, `filing_manual_reason`; proven = `filing_pulls_landed()`), as CMP-08 / ITC-04 (no pull), and the period's return decides a manual upload (`filing_effective_return_type` / `manualRuleType`: a monthly client's IFF / 3B (Q) twin row never files its GSTR-1 / 3B by hand); a pull without a checked PDF (or an accepted conflict) never takes a PDF attached by hand off (marked "attached by hand, not checked by a pull", `pdf_note`; only 0.14.0's own stored PDFs go) and keeps a typed date marked (`date_note`); a refused pull writes nothing; the page waits while the extension says the pull is running (`PullWatch`, `returnPullStatus`); a scheme change never takes a return off Filed, the extension runs one pull at a time and reports any it drops, the migration refuses to apply before 20261021100000; a trigger refuses every other write and any move of a filed row, side effects of Filed run in the database (no e-mail until the portal's date is read), every change is in `filing_status_log`; the allowance block is byte-identical with the reco branch's 20261021120000; read `docs/FILING_STATUS_PULL_ONLY.md` first.

## Import 2B → 2B Reconciliation → Suspended Reco → GSTR-3B

`twob_import_docs` / `books_register` (Import 2B tab) is the **only**
data-entry surface for 2B classification, RCM aside. There is no "Post to
Reconciliation" (the firm, 21 Oct 2026): every Import 2B save writes through,
in the database and in the same statement, to the live `bills_not_in_2b` /
`bills_not_in_books` ledger that ITC Summary, Suspended Reco and
month-to-month carry-forward already read from, by Post's rules
(`planImport2BPost` in `src/lib/postImport2B.ts`, mirrored row for row by the
triggers of `20261021170000_import2b_autopost.sql`; a save that would take
back an entry holding a reclaim, Expense out or book entry is refused and
says where to undo it, e.g. Pending items' Booked list). A save that changes
the ledger needs Import 2B & post (`work_2b_import`, DB: the user
`x-gst-actor` names, a pairing call's `p_actor_id`, a delete taking an entry
off included; the page asks each save first with
`docChangeTouchesLedger` / `bookSaveTouchesLedger`, and every other save stays
open to all staff, a books row's pairing that changes nothing on the ledger
included). A reclaim (`twob_import2b_reclaim`), a document out of
Reclaim (`twob_import2b_unreclaim`, only while it evidences the reclaim the
page shows on its row, `p_expect_entry` from `loadReclaimEvidence`; a pair
named before the one-reclaim rule leaves with either, both released) and a
books row's pairing (`twob_import2b_save_book`) are one call each, all or
nothing. The money
rules are database invariants, whatever screen, tab or app version writes:
an entry newly names a 2B document only while it is Reclaim and no other
entry names it (trigger `twob__reclaim_via_check`, the document locked while
it checks; it holds on live, where the unique index
`bills_not_in_2b_reclaimed_via_uq` cannot be made because a filed July
document already evidences two reclaims, left as filed; the index is a second
hold where the data allows), so the app of before's Reclaim (entry before
document) is refused once this migration is applied, and the reclaim call
also refuses, in the page's words, a document already evidencing one or no
longer holding the treatment the page showed (`p_expect_action`); a document
stays Reclaim, and undeleted, while an entry is reclaimed against it
(`twob__reclaim_evidence_guard`: only `twob_import2b_unreclaim` and Delete 2B,
which release it first, take it out; one named while not Reclaim, recorded
before, can only become Reclaim); an entry names its reclaiming document only
while it holds the reclaim (`twob__reclaim_via_tidy`); Restore brings a
version's reclaim back only on those terms, else the entry comes back
Awaiting reclaim, named (`reclaims_back`); a reclaim comes back reclaimed
only with its document known exactly, never looked for by its amounts
(round 9): the one the version names, before the one the month's entry of
that id names, before the month's only original invoice or debit note that
is the same document (`twob_doc_ident`), this last only while it is the
version's only reclaim naming nothing that is that document, whatever the
amounts (round 11), and no other reclaim of the version takes it (round 10),
and is linked to it; otherwise, whenever the month holds any
2B document, Strict and Liberal alike, it comes back Awaiting reclaim, named
("reclaim it again on Import 2B"); only a Liberal client's in a month with no
2B document comes back as typed; a Restore never changes a 2B document and
names each Reclaim one it leaves evidencing no reclaim (`docs_left`, its ITC
counted nowhere), which Pending items' Link & Reclaim offers and its row
flags (`reclaimCandidateDocs`, `reclaimNoEvidenceNote`); Restore takes the month's Reclaim documents before the client's lock
(the saves' order: documents, client, entries), then the month's books rows
and documents without waiting (a delete of one running stops it with a plain
message, never a deadlock), and returns the month as it left it, which the
page records as the RESTORE version (the page hears its own Restore as its
own, as a Save); a books row is saved only while it
holds what the page loaded (changed columns only, guarded; `p_expect` on the
pairing and filed-month calls; one page's saves of a row one at a time,
`queueBookSave`; `src/lib/import2bGuardedSaves.ts`), and the treatment Save
writes each document only while it holds the treatment loaded; a re-import
skips and names a refused row, and keeps (and lists) a document gone from 2B
while it has a Not in Books entry (`src/lib/twobReimport.ts`). An own unlinked entry of the same bill is
linked instead of a twin only when it carries this month's reversal (in-2B)
month, and goes back to what it held (`adopted_from`), never removed, when
its row stops posting. A prior month's books row is saved with its entry
through the door (`twob_import2b_prior_save`, same linking); a month out of
step shows a line read in one statement (`twob_import2b_step`) and "Bring the
reconciliation up to date" (`twob_import2b_catch_up`; a filed month's line
shows its Not in 2B side only); the catch-up and a filed month's save write
only what their confirm showed (the preview's digest sent back; a month
changed meanwhile writes nothing; a filed month's save runs the door once and
digests what it saved); Import 2B keys every read and save result
to the (client, month) it was started for (`src/lib/viewReads.ts`, one count
never restarted; Pending items' buttons write only in that month, and only
while the entry still holds the decision the list showed); 2B Reconciliation
never reloads over unsaved edits or pending deletes (a banner instead; a
change heard during its Save is looked at again when it ends; Save sends only
the changed rows, each update and delete guarded by every column the row held,
its reclaim, Expense out, book entry and link with the figures, and keeps the
edits when it stops before writing; `src/lib/twobLiveSync.ts`,
`writeOpenMonthSave`); Delete 2B is one call, Clear Data one call a
month (both stop at once, never deadlock, when a save of the month is
running); versions are coalesced per minute, recorded as the saver's, and
carry each entry's link, which Restore (`twob_restore_version_linked`) puts
back; a decision carried into an open month from a filed month cannot be
changed there (`twob__carried_decision_guard`) (§15 of the doc; tests
`supabase/tests/twob_simple/` test_9a to 9n, `autopost.test.mjs`, `round3.test.mjs` to `round8.test.mjs`;
`node scripts/verify-twob-live.mjs`). `2B Reconciliation`
(`TwoBReconciliationPage.tsx`) is **read-only for Strict clients** (the
default) — display, export, version history/restore, and destructive Clear
Data only. A per-client `clients.liberal_2b_reconciliation` flag
(superadmin/gst_manager only, set from Edit Client or the Clients page's
Liberal / Strict pop-up; every switch logged in `client_liberal_log`) opts a specific client
into Liberal mode, which restores the full directly-editable page for that
client — see §5 of the doc below before assuming every client behaves the
same way.

**Read `docs/2B_RECONCILIATION_FLOW.md` before changing this flow.** The
per-document mapping (MATCHED/MISMATCHED claimed at the 2B value, INELIGIBLE
and ITC_OF_OTHERS excluded entirely, NOT_IN_BOOKS/NOT_IN_2B the only rows that
reach the ledger) and ITC Summary row 5.1's auto-link are elected positions,
not settled law — and were implemented without a firm sign-off conversation,
so treat them as reversible defaults pending confirmation, not fixed rules.
Import 2B reads every B2B sheet of the 2B Excel (§10 of that doc): debit notes
count like invoices in 5.1; credit notes fill row 5.3 "Debit Note" for Strict
clients (`full_2b` months only), or, parked Not in Books like an invoice, wait on the
ledger as negative rows and, once booked, are reduced in row 5.2 (the one ITC Summary
row that takes a negative head); amendments count only revised minus the
earlier version's `base_*`, or are HELD; a re-import merges, never wipes.
The books register takes invoices and debit notes only, never a minus amount: a booked supplier credit note waits for its 2B row (`bookHasMinus`, §10). Document meaning (type, sign, effect, colour) lives in `src/lib/twobDocs.ts`.
A books register "Debit note" is the client's purchase return: no effect until the supplier's credit note is in 2B (never posted; pairs with 2B credit notes only; §10). From 06/2026 Suspended Reco / GST Receivable Reco openings (and ITC utilised, DRC-03) come only from the extension's pull (`reco_record_pull`, 0.16.0, Nil returns too), or once from a manual entry the superadmin allowed (`manual_source_allowances`, shared with Filing Status), and their overrides are the superadmin's or a GST Manager's, with a reason, through `reco_override_opening` (rows never move month or client; every door logs who in `reco_opening_log`, which outlives a deleted client; `reco_source_guard`, `opening_override_guard`); one function, `gstr3b_push_gate`, gates the GSTR-3B push, its JSON and the extension (fails closed; every head must tally, not only the total), and a Push History row carries the database's own gate answer: an `ok` push it does not pass is recorded but never marks the return Pushed, and `mark_filing_pushed` refuses a GSTR-3B it does not pass; the GSTR-3B page keeps its draft, gate answer and filing status with the client and month they were loaded for, so a switch never sends another pair's draft (`src/lib/gstr3bSelection.ts`) (§14 of the doc; 20261021120000).
Prior months (§13, `20261021100000`): a month is prior once its GSTR-3B, its quarter's GSTR-3B (Q) or any later month's is Filed (unlock does not reopen it; `twob_month_state`, `src/lib/twobPriorMonth.ts`); there only a GST Manager or the superadmin changes books entries (Not in 2B, the books register, Not in Books typed without a 2B source; a Not in Books entry from a 2B document, and a carried copy of one (`twob_nib_2b_copies`), follows the filed 2B and never changes), through `twob_prior_books_apply` (preview; reaches each later copy of the same entry, later copies paired one to one with this month's rows and the own entries of the months between, on the reversal / in-2B month first, then on the document alone; an added entry reaches up to the open month, and is not added where a row the same call keeps already holds it; refuses while a later month has reclaimed or booked it), the DB guard `twob_guard` refuses every other write; filing carries a list once, into an open next month with no carried list only (`twob_carry_first`, recorded in `twob_carry_log`; an empty list counts as carried; never into a filed month, never again on a re-file, nor after a reopen), and out-of-order filings are repaired only by Re-run (GST Manager / superadmin, previewed, one month at a time, adds only into a filed month and marks it to be re-run on; Filing Status marks a filed month not carried until a Re-run from it, which is recorded even with nothing to add); Restore only on the client's latest month holding entries, its own entries only, carried entries kept, a version's own entry the month now holds as carried left out and named (`twob_restore_version`); 2B Reconciliation's open-month Save writes only the columns changed and only while a row still holds what the page loaded (`src/lib/twobPendingWrites.ts`); every writer takes the client's advisory lock before row locks, and the 2B Reconciliation figures a check reads for a prior month are recorded just before its first such change (`twob_filed_figures`), never taken from the saved ITC Summary, and any push-check read that fails blocks Push with the read named (`src/lib/pushRecoGate.ts`); a return Filed by mistake is reopened by a GST Manager / superadmin with a reason (`twob_reopen_filed`), never one still holding an ARN or a filing source (Unlock keeps both; the superadmin's Take off Filed clears them first; the client's lock is taken before the rows are read), and Filing Status keys its Import 2B row actions on the row's own return type (`filingRowTwobActions`: a GSTR-3B (Q) row on the GSTR-3B tab); tests `supabase/tests/twob_simple/run.sh` (applies the migration as a non-superuser).
"Email bills not in books" (Import 2B header, §11) mails the client its open Not in Books list as an
Excel working paper via `email_outbox` (`attachments`, `cc_email`) and `send-gst-email` v5 (`src/lib/billsNotInBooksMail.ts`).

GSTR-3B Table 3.1 / 3.2 from GSTR-1: which row a document goes to (SEZ SEWP/SEWOP, exports and their notes 3.1(b); R, DE, CBW, B2C 3.1(a)) is decided only in `src/lib/gstr1/supplyKind.ts`; total liability is 3.1(a) + (b) + (d) everywhere; amendments are flagged, never folded. Read `docs/GSTR3B_OUTWARD_POSITIONS.md` and run `node scripts/verify-gstr3b-outward.mjs` after any change there.

## GSTR-2A vs GSTR-2B reconciliation (Reports Hub)

The report `gstr2a-vs-gstr2b-reco` (`src/utils/gstr2aVs2bReports.ts`) matches the portal-pulled 2A and 2B
(`gst_filed_returns`) document by document and gives each difference a reason and an action. The engine
`src/lib/itcReco/` is generic over document sources, so GSTR-9 Table 8A (2A vs 8A, 8A vs 2B, all three)
plugs in as another source: the reports `gstr2a-vs-gstr8a-reco`, `gstr2b-vs-gstr8a-reco` and
`gstr8a-vs-gstr2a-vs-gstr2b-reco` (per FY; the 8A uploaded from the portal's Table 8A document details as
`GSTR9_8A`, or pulled by extension 0.18.0's `gstr9_8a_pull` (the portal's file as it came, `gstk-8a-pull-v1`, read by
`src/lib/itcReco/eightAPull.ts`), else rebuilt from the year's 2B; the three-way one judges each document and the FY's final ITC,
`src/lib/itcReco/threeWay.ts`; every figure is walked to the final ITC with a nil difference, `proofOf`, and each statement's last pull and each 2B month against its own summary are shown, §5b to §5e; a large 2B saved as its summary only (`fc`, no `docdata`) is read in parts by extension 0.19.8). **Read `docs/GSTR8A_RECO_POSITIONS.md` first**; run `node scripts/verify-gstr8a-reco.mjs`. Pull uses
extension 0.13.0's `gstr2a2b_pull` (one login, per-month `want`); older extensions pull one return type per
click; 0.14.0's 2A pull also reads the credit and debit notes (`summary.cdn`, not confirmed live; a failed read
leaves them "Not compared" with `_meta.cdnProblem`). **Read `docs/GSTR2A_2B_RECO_POSITIONS.md` before changing a reason rule**; run
`node scripts/verify-itc-reco.mjs` after any engine change.

The GSTR 2B Supplier Wise report (`gstr2b-supplier-wise`, 4 Dec 2026) keeps its supplier summary (B2B) and adds every 2B section invoice-wise on its own sheet and tab (B2B, CDNR, B2BA, CDNRA, ISD, ISDA, imports; credit notes negative; several months one list), read through `docsFrom2B` (`src/utils/gstr2bInvoiceSheets.ts`); run `node scripts/verify-gstr2b-invoice-sheets.mjs`.

The view (`ReasonReconciliationView` + `views/reco/*`) reads `table.reco` (`viewModel.ts`: one signed row per
pair, aggregates by supplier / month / reason) and filters every facet through `src/lib/itcReco/filters.ts`;
several months merge through the report's own `merge` hook (a Month column, summaries recomputed), not period bands.

**Every Reports Hub download is a Big4 working paper:** `renderReportToExcel` / `renderReportToPdf` (async) go
through `src/lib/reportExport/` (`excel.ts` ExcelJS on demand, `pdf.ts` on the `reportTheme` letterhead), which
lay out any `ReportTable` from `layout.ts` (identification strip from the subtitle's "Label: value" parts, column
kinds from the values, TOTAL / period / section rows) plus its optional hints (`meta`, `kpis`, `columnGroups`,
`headerLabels`, `rowTones`, `extraSheets`). Checks: `scripts/verify-report-exports.mjs`, `verify-report-pdf.mjs`,
`verify-doc-table-model.mjs` (the table kit's filters, `views/tableKit/tableModel.ts`, shared by every view through `useTableKit`).

**Every report's Pull fetches all it reads** (`src/lib/reportPullPlans.ts`, 25 Oct 2026): both returns of a comparison, every month of the FY for a year report or ledger (a failed month again), every GSTIN of the PAN for a PAN report, once a year for a year statement, and for an all-clients report the clients missing the month's GSTR-3B in one extension all-clients run (`pull.allClients`); only what is missing, else the months picked again; only modes extension 0.17.0+ already runs. Run `node scripts/verify-report-pull-plans.mjs` after changing a report's Pull. Every Pull asks first (30 Nov 2026, `PullConfirmDialog`, `src/lib/pullCoverage.ts`): month by month what is held with its last pull time (IST) and what will be fetched, and Fetch missing / Re-pull all / Pick months; never starts silently; extension 0.20.0 runs a Pull's jobs as one queue; every built table carries `pulls` (preview header, Excel "Data pulls" sheet, PDF section); `gst_filed_returns.pulled_at` is the last pull that brought figures (`20261130120000`); a report reading more than its mode declares `pull.reads`. Read `docs/REPORT_PULLS.md`.

**Vendor GSTIN Risk Report** (`vendor-gstin-risk`, 27 Nov 2026, `20261127140000`): one client and FY, one row per supplier GSTIN (2A / 2B, Import 2B, books, the 2B ledgers, the uploaded vendor master `vendor_master_entries`) with registration (portal Search Taxpayer lookups, `vendor_gstin_latest`, Pull mode `gstin_search`, extension 0.19.0), filing, e-invoice, 2B matching and ITC risk bands, each finding with its source, date and provision; no silent gaps (28 Nov 2026, `20261128120000`, extension 0.19.3): every cell not filled reads "Not retrieved — <reason>" (judgements "Verification required (<reason>)", never non-compliance), a Data coverage sheet and KPIs go into every export, every Pull is a run in `vendor_lookup_runs` (inserted by the app, `refused` when the extension is missing or old, kept current by the extension with a heartbeat, stalled after 3 minutes silent; `run_id` on each lookup row), the Pull fetches the FY's missing 2A / 2B first, Re-pull missing takes the unanswered GSTINs, and Upload vendor lookup sheet (`uploads`, `source = 'manual_upload'`) stands in when the portal cannot be reached; and cancelled / composition / RCM / TDS-TCS vendors are "conditionally eligible" / "verify", never blanket ineligible. Engine `src/lib/vendorRisk/` (pure `gstin.ts`, `rules.ts`, `engine.ts`; reads `load.ts`), report `src/utils/vendorRiskReports.ts`, view `VendorRiskView`. E-invoice assessment (29 Nov 2026, `20261129120000`, extension 0.19.6, live IRP layout read since 0.19.7, asked for from 0.19.9): applicability judged per document date against the limit then in force (₹500 Cr from 1 Oct 2020 down to ₹5 Cr from 1 Aug 2023, `src/lib/vendorRisk/einvoice.ts`), exempt classes (the firm's record authoritative, name hints only "verify"), approaching / next FY, enablement from the IRP's public search (Pull → Check e-invoice on IRP, mode `einvoice_status`, `vendor_einvoice_lookups` / `vendor_einvoice_latest`, runs of `kind` einvoice_status; the CAPTCHA filled by the firm's CAPTCHA extension or a person, never solved), sheet "E-Invoice Assessment" (§7 of the doc). The bands and thresholds are elected positions: **read `docs/VENDOR_GSTIN_RISK.md` first**; run `node scripts/verify-vendor-risk.mjs` after any change.

## GSTR-1 e-invoices (IRN)

**Read `docs/GSTR1_EINVOICE_POSITIONS.md` before changing any e-invoice code** (`src/lib/einvoice/einvoice.ts`, `excel.ts`, the GSTR-1 page's e-invoice parts, the extension's GSTR-1 upload or e-invoice pull): the elected mechanism is "keep, don't re-send" (e-invoices already on the portal with the same figures are left out of the upload; the app never writes irn / irngendate / srctyp), matching is by exact document identity only, and e-invoice clients are found by evidence, PAN-wide.

The Reports Hub report `einvoice-vs-gstr1-full-year` (30 Nov 2026, `src/utils/einvoiceVsGstr1Year.ts`, engine `src/lib/einvoiceYear/reco.ts`) compares a FY's e-invoice details (`einvoice_docs` source `einvoice_excel`, pulled by extension 0.19.5's `einvoice_year_pull`, which the Reports page imports, or uploaded as the portal's Excel / ZIP) with the filed GSTR-1 (`gst_filed_returns.full_json`), by the same exact identity across the year; a month missing on either side is "not compared"; cancelled IRNs are stored (`irn_status` 'cancelled', never counted, left out of the GSTR-1 page by `loadEinvoiceRecords`) and flagged when still in GSTR-1. Read `docs/EINVOICE_VS_GSTR1_YEAR.md`; run `node scripts/verify-einvoice-year.mjs`.

## Notices module

Data from the GST portal's notices, refunds, and LUT cases, synced by a
Chrome Extension (MV3, in `extension/`; the app refuses to sync from versions
below `MIN_EXTENSION_VERSION` in `src/lib/extensionVersion.ts`). The sync uses
upsert + soft-delete (`deleted_at` timestamp) — all notice queries filter
`deleted_at IS NULL`. DB triggers on `gst_notices` keep sync writes from blanking
`pdf_url`/`case_id`, protect `manual:` notices and turn hard deletes into soft
deletes; clients with notices or matters cannot be deleted (FK RESTRICT).

**Tables:** `gst_notices` (notices + tasks), `gst_case_folder_items`
(case-folder contents with `raw_json`, joined to notices on `(client_id,
case_id)`). Refund status tracked in `gst_refund_applications`, DRC-03 in
`gst_drc03_filings` — both have `client_id`, `arn`, `status`.

**One canonical set (Phase 1):** every tile, list, report, e-mail and MIS reads the
view `notice_facts` (plus `refund_facts`, `drc03_facts`, `notice_exposure`), whose
flags (`is_open`, `is_overdue`, `is_due_in_7`, `is_new`, `is_unassigned`,
`effective_due`, `exposure_amount` once per dispute) are computed in the DB against
today IST. Load through `src/lib/noticeFacts.ts` / `src/lib/noticeQueries.ts`; don't re-derive
flags in the browser (`src/utils/noticeDefinitions.ts` only reads them, with a
fallback for an old DB). Staff writes go through `src/lib/noticeWrites.ts` (stamps
`edited_by_*`, which the event triggers attribute).

**Server side:** form rules (`notice_form_rules` → `form_code`, short clocks,
auto-close), the sweep `notices_sweep(client)`, events (`notice_events`, written by
triggers), statutory clocks (`notice_clocks_refresh` → `matter_deadlines`), the
extension's ingest door + run ledger (`sync_ingest`, `sync_runs`, `sync_run_items`,
`client_sync_status`) and the alert engine (`notice_alerts_run`, pg_cron; starts in
**preview** — `notice_settings.alerts_mode`). Tests: `supabase/tests/notices/run.sh`
(local Postgres) and `extension/test/notices-sync.sim.mjs`; see the README there.

**Phase 2:** one stage vocabulary — `notice_stages` keys in `gst_notices.stage` and
`litigation_matters.stage` (FK); label and tone from `src/lib/noticeStages.ts`, never
the old labels; `staff_status` is only a mirror. One page per notice at
`/notices/:id` (`src/lib/noticeWorkspace.ts`; `notice_issues`, `notice_drafts`,
`notice_doc_requests`, `notice_payments`). The command centre is one RPC
(`notices_command_centre`) over `notice_facts` + `notice_plan` (rank, next action), so
every number equals its list's count; Ctrl K is `notices_search`. Module pages use
`NoticesShell` and the WS_* house style. Alert e-mails link to `/notices/<id>`; their
shell is `supabase/functions/_shared/email.ts` (redeploy `send-gst-email` before
alerts go live).

**Phase 3 (Portal Autopilot):** jobs on `portal_jobs` (`portal_job_claim`, SKIP LOCKED)
are run by `autopilot_settings.runner`. Default since 2026-10-06 (the firm's decision):
`chrome` = extension 0.7.0 in the firm's own Chrome ("Run scheduled syncs in this
Chrome"), one client at a time, CAPTCHA filled by the firm's own CAPTCHA extension, no
CAPTCHA wall. `office_agent` = `agent/` on an office PC driving the extension
(`startAgentJob`) with people typing CAPTCHAs on the wall. Never build or ship a CAPTCHA
solver, OCR or solving service, a proxy or a cloud runner. Ships off
(`autopilot_settings.enabled`); schedule (05:30 / 13:00 IST) and close via
`autopilot_tick` (pg_cron). Portal e-mails queue a priority sync
(`portal_email_ingest`). Tests: `test_99_autopilot.sql`, the extension sim and
`agent/test/agent.e2e.test.ts` (fake portal), `test_99b_chrome_runner.sql`. **Read
`docs/PORTAL_AUTOPILOT_POSITIONS.md` before changing the agent, the runner or its hooks.**

**Phase 4 (Reply Factory I):** notices are read into typed facts with provenance
(`read_fields`) and issues (`reply_issue_types` codes): the portal case folder always,
the PDF through the Claude API in the office agent (`agent/src/read/`, off by default,
per-client consent). Evidence recipes (`src/lib/reply/`) build versioned annexures from
portal-pulled figures only. Notice types (`notice_type_settings`: critical / optional /
none, and whether the command centre shows them; lists opened from it carry `dash=1`;
or `hidden` everywhere, left out of `notice_facts`: GSTR-3A since 7 Oct 2026).
Reply options are rendered by DB triggers from `reply_templates` when a notice arrives
or changes, with no hyphen or dash anywhere (CHECK constraints), and start drafts. Notices
& Litigation is one sidebar entry, last; its pages are reached from `NoticesTopNav`.
Read `docs/REPLY_FACTORY_POSITIONS.md` and `docs/REPLY_TEMPLATES.md` first.
Engagement letters (Reply Factory → Client consent, 28 Oct 2026, `20261028110000`; version 2 `20261028130000`: three pages, the AI clause in two lines naming no tool; version 3 `20261028150000`: no fee of any kind named, liability to direct loss from the firm's own negligence): a versioned template (published only by a GST Manager / superadmin with the firm's details, kept once in `firm_profile` and `REPORT_FIRM`; a published version never changes), sent per client by the Edge Function `engagement-letter` (the e-mail carries only the link: `/engagement/<token>` opens the one page summary, each clause opening `?clause=n` of the full letter; the signed e-mail only the download, `?download=1`), e-signed on that public page only after the full letter was opened, with an e-mailed code, the signature being the consent to the whole letter, AI included (no separate question, and no withdrawal on the page: a client withdraws by e-mail to the grievance officer), which it writes onto the client (`ai_consent_at`); the token and codes never touch `email_outbox` (hashes only, private tables), every step is an event with its IP and browser (`engagement_letter_audit`), the text is fingerprinted (`doc_sha256`, checked in the browser); read `docs/ENGAGEMENT_LETTERS.md` first.

**Phase 7 (AI assistant, master filters):** the Edge Function `notice-ai`
(`supabase/functions/notice-ai/`, Deno; tests `deno test test/`) reads notices and every
case folder document (`ai_documents`, pg_cron `notice-ai-tick`), keeps reply ↔ paragraph
pairs (`ai_learning_pairs`) that an admin chooses to learn from (Reply Factory → Learning),
and drafts or improves replies on the notice page; off until `ai_settings.read_enabled`,
reaches Claude directly through the Claude API (`notice-ai/backend.ts`, notice-ai 1.8.0, 4 Nov 2026) with the key a GST Manager / superadmin saves under Reply Factory → AI → Claude API key (Edge Function `ai-key`, kept in Supabase Vault, `ai_api_key` holds only its id and mask, RLS on with no policies and service-role-only functions, a save or removal needs the person's own password; `20261104100000`, tests `supabase/tests/ai_api_key/run.sh`), else the `ANTHROPIC_API_KEY` secret; the Claude CLI gateway (`CLAUDE_CLI_GATEWAY_URL` / `CLAUDE_CLI_GATEWAY_SECRET`, `cli.ts`) only when no key is set, and GST Keeper's own Vercel Sandbox gateway (`api/claude-cli.ts`) is removed; read `docs/CLAUDE_API_KEY.md` first. Master filters
(client, FY, owner, form, priority) run on every list page via `src/lib/masterFilters.ts`
and in `notices_command_centre(p_user_id, p_filters)`. Module pages use the panels in
`src/components/notices/ui/Panel.tsx` (pairs of equal height, explanations behind (i)).
Extension 0.8.2 offers a refused portal password once and records it on the client (`clients.portal_login_issue`, skipped by every sync); 0.8.3 files a rejected CAPTCHA as `captcha_failed`, never a password issue. Notices · Settings (`/notices-settings`) switches litigation handling per client (`clients.notices_handled`, off = out of `notice_facts`); closing sweep part 4 closes notices the portal has moved past (§20 of the positions).

**Cases and kinds (9 Oct 2026):** notices are grouped into one case per issue (view
`notice_cases`: the portal case ID, registration one case per client) with a tab per kind
(`notice_track`: notices & demands, refunds, registration, other) on the command centre and
`/notices-cases`; a case's page `/notices-case/:clientId/:caseKey` merges its notices and
case folder documents and flags what is new. Notice pages show the facts and tabs of their
kind (`src/lib/noticeCases.ts`, §21 of the positions). Every client's documents are read by
the AI and fill the overview (`notice_case_overview`): a long PDF in part (its first pages and last five), a partly scanned one by its typed pages, a refund's own documents too (source `refund`), a copy of a file read elsewhere carrying its reading, a reading following its file to the live folder item after a refresh, and nothing read twice (a document by its address and SHA-256, a notice PDF by `notice_read_hash`, the advice by distinct files) (§38, `20261028120000`, `160000`, notice-ai 1.6.0; a whole scan waits for a reader of images); Learning is chosen per client
(`clients.ai_learning`). Lines under a page title show problems only (`ProblemLine`). Linked cases (§28, `20261024100000`): cases sharing a portal number on their papers link by themselves (`notice_case_links_refresh`), others are scored suggestions (`notice_case_link_candidates`), a person's link or unlink stands (`notice_case_link_blocks`); Cases shows them Linked (`notice_cases`) or Apart (`notice_cases_flat`, kept in step with `notice_cases`), the case page the chain (`notice_case_chain`). Module layout (§32, UX audit of 25 Oct 2026): six tabs (Home, Cases, Notices, Calendar, Refunds, Clients) and More (Reports, Setup); record pages use `NoticesShell record crumbs`; Work queue, Hearings, GSTIN-wise count and the case folder page are redirects (`src/pages/NoticesRedirects.tsx`, `CaseFolderRedirect.tsx`); the sync table is `/notices-portal-sync`; the Calendar reads `notice_case_key_dates_range` (`20261025160000`). Linking follows the law's shape (§37, `20261027140000`): one show cause proceeding per chain (`notice_case_link_check`, trigger `notice_case_links_law`); a person links through `notice_case_link_set_checked` / `notice_case_review_decide_checked`, warned first (`LinkWarnDialog`), against the law only with a reason (`notice_case_link_overrides`); the AI's second opinion is `notice-link-ai`. The system links by itself only when at least 90% sure (`notice_case_link_confidence`, gate trigger on `notice_case_links`); a scrutiny, audit or DRC-01A followed by its show cause notice is scored as the statutory sequence (number on the papers, form and date cited, or the year's sole pair), and two show cause notices are kept apart by the system, never asked (§42, `20261213120000`); weaker links, appeals linked to no order and likely twin cases wait in Cases → Links to check (`notice_case_link_reviews`, `notice_case_review_queue` / `_decide`, `20261025100000`). A refund is suggested only an appeal against its order or the same refund filed again (same type and period, `notice_refund_ident`, `20261025150000`). A case's timeline (§30, `20261025140000`) holds every paper (an appeal's APL-01 is never taken for the order whose number it carries) with what its portal record says (`notice_case_items.facts`), and the dates the law attaches (`notice_case_key_dates`: time to appeal, pre-deposit, hearings, adjournments, replies due, pay-to-close); every list opens a notice's case (`noticeCaseHref`, `/notices-open/:id`), only Work on it opens `/notices/:id`. An appeal's pre-deposit is read from the APL-01's `orddtl.predepositamt`, else `orddtl.paidamt` (PRN `orddtl.prn`; `20261025170000`), never "₹0 paid" for a record with no amount; after any change to `notice_folder_facts` or the key dates run `test_116_predeposit.sql` and `SELECT * FROM notice_predeposit_audit()` on live (`20261025190000`): every verdict but `paid` is for a person, and `unread` means a portal field the reader must learn first. The law audit of 26 Oct 2026 (§34, `20261026100000` to `130000`, `test_117_law_audit.sql`): limitation per FY (`gst_limitation_years`, `notice_limitation`), the pre-deposit per Act (`notice_predeposit_required`), one appealable list equal to the form rules with an appeal section, orders never overdue (`is_payment_overdue`), appeal clocks met by an appeal, Tribunal appeals recorded by hand (`notice_tribunal_appeals`), holidays (`gst_holidays`) and the partner sign-off of every rule (Notices · Settings → Law rules). Section C (§36, app only, `node --experimental-strip-types scripts/verify-notice-section-c.mjs`): the pay-to-close quote (`noticePayToClose.ts`, Payments tab), the order check feeding the grounds of appeal (`noticeOrderCheck.ts`, Appeal view), the hearing pack PDF, Part B of DRC-01B/01C from the annexure (`reply/partB.ts`), the refund grid's last day to file, and a REG-19 the client asked for closed by one click. A case under appeal (or with an order still appealable) has a Case | Appeal switch (`?side=appeal`, §33, `20261025180000`): per appeal (keyed by the order's reference) a statement of facts, grounds of appeal and written submission in versions (`notice_appeal_drafts`), drafted by the Edge Function `notice-appeal-ai` (shares notice-ai's `claude.ts` / `cli.ts`, never redeploys notice-ai) from the case's evidence, the order as read, the firm's replies and precedents (another client's only when chosen under Learning); only what can still be drafted is offered: a filed appeal drafts only its written submission, a withdrawn or decided one nothing (`supabase/functions/_shared/appealStage.ts`, refused by the function too), and a notice page offers reply drafting by its stage (`src/lib/noticeDrafting.ts`: an order gets Letters and the Appeal view, a reply filed, overtaken or closed keeps its drafts to read). The Appeal view is the appeal's one place (28 Oct 2026): where it stands, its road and next step (`src/lib/appealProgress.ts`, `node --experimental-strip-types scripts/verify-appeal-workspace.mjs`) and its own papers and dates; an appeal's papers (`isAppealPaper`) open it, never a reply workspace; a refund order's appeal is worked on the refund page (`?side=appeal`, `notice_case_appeals` gives `refund_rejected` and drops a full sanction, `20261028100000`); `notice-ai/cli.ts` mends a long CLI answer's JSON (`repairJson`). Every open case gets an AI "What to do now" (`notice_case_advice`, notice-ai `advise`, pg_cron `notice-ai-advise`; the usual step per form until then, `src/lib/noticeAdvice.ts`; §23). Per client the firm handles chosen kinds (`clients.notices_tracks_off`) and a superadmin/GST manager can hide a case as handled elsewhere (`gst_notices.excluded_at`) or close it for good (`notice_case_close`); every case is with us / with the department / closed (`notice_cases.waiting_on`); documents are read by `ai_settings.doc_model` (Haiku) (§24). Extension 0.10.0 fetches only fresh notices and documents (new or changed; open cases weekly; full pass every 30 days); officers' mobiles live in `notice_officers` (§25). Inactive clients are synced for notices; only password/CAPTCHA problems count as failing (`sync_reason_actionable`); one notice can be hidden (`notice_exclude`); system generated notices and DRC-01B/01C need no reply and sit under Other (`notice_facts.system_generated`); correspondence is dated by the paper, then the portal, never the sync (§26, §27).

**Read `docs/NOTICES_LITIGATION_POSITIONS.md` before changing auto-close
logic, tile definitions, due dates, clocks, stages, the plan ranking or alerts.** The positions were
implemented by engineering judgement, not confirmed in a firm sign-off.


## Annual Return module (GSTR-9 / GSTR-9C)

`/annual-return` rebuilds the firm's `MASTER_PMS.xlsx` working as a guided
step workspace. Its home lists every client for the FY with the aggregate
turnover (`client_annual_turnover`) and decides who files GSTR-9 / 9C
(`src/lib/gstr9/applicability.ts`: above ₹2 crore / ₹5 crore, or by the
client's wish below). Workings are one JSONB doc per (client, FY, sheet) in
`annual_return_docs` (version-checked saves, DB-enforced lock, history);
every figure comes from the pure engine `src/lib/gstr9/engine.ts`. Every
saved change is logged per figure by a DB trigger (`annual_return_change_log`,
select-only); a verified working is frozen for everyone until the person who verified withdraws it (or a holder of the duty `withdraw_annual_verification`, with a reason; trigger `annual_return_docs_verified_freeze`, `20261219200000`); each working is allotted, then prepared → verified → reviewed &
locked by three different people (review & lock: GST manager / superadmin;
verify and lock only inside the working — `src/lib/gstr9/signoffFlow.ts`); figures from a
source (portal data, filled-in overrides — `src/lib/gstr9/sourceLock.ts`) can be
typed over only by the superadmin, enforced in the DB too; payables are
set off only via an imported DRC-03 or a GSTR-3B effect with its copy
(`annual_return_payable_setoffs`, not blocked by the lock). A working is marked prepared only after the preparer's self-validation (`src/lib/gstr9/selfCheck.ts`, sheet `selfcheck`, every question answered, a No with a remark, no open difference; refused by `annual_return_signoff` too, `20261125100000`), and a GSTR-9C difference stays open until its form reasons table (6, 8, 10, 13, 15) is typed (`DiffLine.remarkMissing`). Mark prepared also needs GSTR-9 Table 17 (HSN, outward) filled, every row with a code, and its taxable value equal to 5N less 5F (`src/lib/gstr9/hsnCheck.ts`, re-summed by the DB, `20261201100000`, §15); Verify and Lock run the same check (`stampHsn`, trigger `annual_return_periods_hsn_guard`, `20261202120000`).

Rule 42 (common credit, exempt supplies) and Rule 43 (capital goods in common use, read from the shared `capital_goods_register` and its use history) are the working on ITC reco › Rule 42/43 (`src/lib/gstr9/rule42.ts`, `rule43.ts`, §6 positions 39–40, `node scripts/verify-gstr9-rule42.mjs`): off per client/FY until switched on, then 7C is Rule 42's final figure, 7D is Σ Te, and Payables carries what is still to reverse with interest; a builder's approved Builder › ITC Reversal working adds to 7C / 7D in its posting year (position 42), and the GSTR-9C step offers the working's Table 13/15 reason and Table 16 figures (position 43).

Builder clients' GSTR-9C Table 5 comes from the advance roll-forward on Sales › Advances (`src/lib/gstr9/builderAdvances.ts`, §6 position 41, `node scripts/verify-gstr9-builder-adv.mjs`): one open year per client, earlier years closed and read-only, held by the trigger of `20261123150000`; its collections tie-out is typed from the books unless the Builder module holds the year's receipts.

**Read `docs/GSTR9_9C_WORKINGS.md` before changing anything here.** Two
rules are firm decisions: the workings never read the app's own GSTR-1 /
GSTR-3B data (portal figures come only from the extension's portal pulls,
uploads or typing), and several figures deliberately depart from the
workbook (§6 positions). After any engine change run
`node scripts/verify-gstr9-engine.mjs /path/to/MASTER_PMS.xlsx` (275 figures).
Capital goods sold (s.18(6), 23 Nov 2026): the client-level `capital_goods_register` (shared with Rule 43; `20261123120000`) feeds the Sales step's "Capital goods sold" tab and Annexure-5; the higher of tax on value and ITC less 5 points a quarter or part (`src/lib/gstr9/quarters.ts`, `capitalGoods.ts`), the shortfall to 7H (§6 items 34–38, §9 of that doc); run `node --experimental-strip-types scripts/verify-capital-goods-sold.mjs`.
Remarks on difference lines (25 Nov 2026) are read into a GSTR-9 effect (rules, then `gst-assistant` mode `remark_effect`; `src/lib/gstr9/remarkEffects.ts`, stored on `Justification.effect`): Tables 10 to 13, 6A1, DRC-03, timing or none; written to the table only on Apply, taken off by Undo; the next FY reads the previous FY's applied next-FY effects (Overview / Annexure-4 card, a ready reason); §10 of that doc, `node --experimental-strip-types scripts/verify-remark-effects.mjs`.
The home's GSTR-9 / 9C filed status comes from extension 0.20.2's `annual_status_pull` (portal form details, rows `GSTR9_STATUS` / `GSTR9C_STATUS` in `gst_filed_returns`; one client's Pull with 0.20.3 also stores the filed PDF, `annual_pdf_pull`, rows `GSTR9_PDF` / `GSTR9C_PDF`, verdict and colours in `src/lib/gstr9/filedStatus.ts`, §14 of that doc; `node --experimental-strip-types scripts/verify-annual-filed-status.mjs`).
The GSTR-9C step's Portal JSON tab writes the file the government's GSTR-9C offline utility
(v2.9, FY 2025-26) writes, with its checks (`src/lib/gstr9/gstr9cJson.ts`; 14T is S − R as on the
form); read `docs/GSTR9C_PORTAL_JSON.md` and run `node scripts/verify-gstr9c-json.mjs` after any 9C change.
Books vs portal must tie (11 Dec 2026, §16 of that doc): every books-vs-portal line (Table 4 rows and total, 4G, Table 5, Annexure-1, 4N tax vs Table 9) closes only by tie or by a disposition (`src/lib/gstr9/bvpRule.ts`: DRC-03, which stays out of GSTR-9 but is named in the remark and set off in Payables; Table 10 / 11; another row; value only; portal tax higher), never by a remark alone; the GSTR-9C JSON is held until everything ties (`BOOKSTIE`), a GSTR-9-only client at Verify and Lock (`signoffBlockers`, trigger `annual_return_periods_hsn_guard`, `20261211170000`); Verify and Review & lock of a 9C client are never held; run `node scripts/verify-gstr9-books-portal.mjs`. The 12 Dec 2026 recheck (§16) put ITC on the same rule (7J vs books with Table 12 / 13 / lapsed / DRC-03 dispositions, `bvpDispositionsFor`), the monthly Duties lines, Table 10 / 11 amounts and Table 14 ties, typed-over portal cells (`PortalDoc.system`), 5I to 5K, 7E vs 4B(1), and 9C Tables 11 / 16 into Payables.
Why the system-computed GSTR-9 differs from GSTR-1 / GSTR-1A / 3B (12 Dec 2026, §18 of that doc): hints only, never a figure or a closed line; `src/lib/gstr9/portalBridge.ts` reads the pulled GSTR-1 / GSTR-1A `full_json` (this FY, and next FY April to November) and the 3B months, `BridgeHints` on each step, Portal data › GSTR-9 vs GSTR-1 / 3B; extension 0.21.4's `gstr1a_pull` pulls GSTR-1A figures; run `node scripts/verify-gstr9-portal-bridge.mjs`.
Under review nobody edits (14 Dec 2026, `20261219220000`, §25 of that doc, on top of §22 verified freeze): once marked prepared a working is frozen for everyone until a reviewer Returns it for changes (`send_back`, duty `return_annual_working`) to a named person, who alone edits and resubmits with a note; Start review stops withdrawals; the save trigger holds it (`annual_return_edit_refusal`), `editAccess` / `reviewBlock` in the app.
GSTR-9C's 5Q, 7F, 9Q, 12E and 14S (the cells the portal checks against GSTR-9) are never typed (10 Dec 2026): they come only from the filed GSTR-9 pulled from the portal (`GSTR9_FILED`, Tables 4, 5, 9, 10, 14 from extension 0.21.2; `src/lib/gstr9/filedG9Ties.ts`, `ctx.filedG9`), else show the working's GSTR-9 as provisional (11 Dec 2026: Mark prepared, Verify and Review & lock go ahead; only the 9C JSON waits for the pull) (§6 item 8 of the workings doc).
