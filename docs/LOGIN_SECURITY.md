# Login security (6 Dec 2026)

Migration `20261206100000_login_security.sql`, Edge Function `auth-session`,
app `src/lib/authSession.ts`, `src/contexts/AuthContext.tsx`, `src/pages/LoginPage.tsx`,
`src/components/auth/IdleLock.tsx`, Settings → User Control → Sign-in security
(`src/components/userControl/SignInSecurityTab.tsx`), Dashboard alerts
(`src/components/dashboard/AdminAlertsSection.tsx`).

## What it does

1. **Authenticator (TOTP).** Every staff sign-in is User ID + password, then the
   6-digit code from an authenticator app (RFC 6238, SHA-1, 30 s, ±1 step, a code
   never accepted twice: `auth_totp.last_step`). First time: a QR code and key are
   shown and the first correct code finishes set-up. Clients sign in with the
   password alone unless the superadmin turns on `auth_security_settings.client_totp_required`.
   Lost phone: a GST Manager / the superadmin resets it (Sign-in security tab);
   the person sets it up again at their next sign-in.
   A wrong code is never accepted, but it is told apart (`driftOf`, ±10 minutes):
   right for a nearby time = the phone's clock is off by N minutes; right for no
   time near now = another entry in the app (set-up: delete old entries, scan
   again). The reason is shown to the person and kept in the `totp_failed` detail.
2. **One sign-in per person and device class** (since 19 Dec 2026, §10: one
   phone and one desktop). A new sign-in ends the older one of the same class (`auth_sessions`,
   unique live row per person and class); the old browser hears it within a minute
   (`auth_session_status`, every minute and on focus) and says why.
   Ending sessions from User Management (`staff_end_sessions`) still works:
   `auth_session_of` ends a session that began before `profiles.sessions_ended_at`.
3. **Idle lock.** 15 minutes (`auth_security_settings.idle_lock_minutes`) with no
   key, mouse, touch or scroll in any tab locks every tab of the browser
   (localStorage, survives a reload). The password unlocks (checked by the
   function); five wrong passwords end the sign-in.
4. **IP log.** Every step (signed in, wrong password, wrong code, blocked,
   replaced, locked, unlocked, signed out, reset) is a row in
   `auth_login_activity` with the caller's IP (`x-forwarded-for`) and browser.
   Managers read it in Sign-in security (Excel / PDF in the house style).
   Rate limit: 20 failures an IP or 8 a User ID in 15 minutes blocks sign-in.
5. **Alerts** (`admin_alerts`, read by `admin_alerts_list`, who sees them is
   `admin_alert_viewer(level)`, today superadmin and firm_admin): every new client
   (trigger on `clients`, the adder from `x-gst-actor`), and a user whose sign-ins
   this financial year (April to March, IST) come from more than 3 IP addresses
   (one alert per new IP past 3; the user is told on the login screen every time).
6. **Rollout.** The migration ends every staff sign-in once (marker row
   `rollout_logout`), and the app drops any saved sign-in without a session token.

## Rules

- The private tables (`auth_totp`, `auth_sessions`, `auth_login_challenges`,
  `auth_login_activity`, `admin_alerts`) have RLS on and no policies; only the
  service role (the function) and the SECURITY DEFINER functions, which check
  the caller's own session token, reach them.
- Run the migration before the app that calls `auth-session` goes live, or no one can sign in.
- Limitation: data tables stay open to the anon key (CLAUDE.md, RLS open to
  `public`). This hardens who can use the app's screens, not what the public key can read.

## 7. Clients' GST portal passwords (6 Dec 2026, `20261206120000`)

Found live on 6 Dec 2026: the public key could read `clients.gst_password`
for every client. Now:

- The passwords live in `client_portal_secrets` (RLS on, no policies, no
  grants to anon / authenticated). `clients.gst_password` is always NULL:
  the BEFORE trigger `a_client_portal_secret_move` moves any written value
  there (Add client, the notices popover, an old build) and stamps
  `gst_password_changed_at` only when the password really changed. A NULL
  write never clears; clearing is `client_portal_password_set`.
- Staff read them with their session token: `client_portal_password`,
  `client_portal_passwords` (allotted clients only), set or clear with
  `client_portal_password_set`; every read and change is a row in the private
  `client_portal_secret_log`. The seller's login (superadmin) never reads them.
  App: `src/lib/portalSecrets.ts` (falls back to the column on a database
  without the functions).
- The extension (0.21.0) reads them with its device key,
  `extension_portal_password(p_device_key, p_client_id)`. The key is made by
  `extension_device_pair` when a staff member's app sees an unpaired extension
  (`ExtensionPairing`, the `__gstkPairDevice` page message); only its SHA-256
  is stored (`extension_devices`). Managers see and revoke paired Chromes in
  Sign-in security (`extension_devices_list`, `extension_device_revoke`); a
  refused key is forgotten by the extension and paired again at the next sign-in.
- `gst-push` reads `client_portal_secrets` with the service role.
- Release: install extension 0.21.0 and the app first, then run the SQL.
  Extension 0.20.x and older read the column, which is empty after the SQL.

## 8. Trusted devices: no code for 30 days (6 Dec 2026, `20261206130000`)

The firm asked that the authenticator code not be asked every time on a
device the person uses, except for the seller's login, and that a new device
always asks.

- The browser keeps a random device id in `localStorage` (`gstk_device_id`,
  `deviceId()` in `src/lib/authSession.ts`); sign-out never clears it. It is
  sent with `login` and `verify`; only its SHA-256 is stored.
- On the code step the login page shows "Trust this device for 30 days"
  (ticked by default) when `auth-session` answers `canTrust` (from
  `auth_trust_allowed`). A correct code with it ticked stores a row in the
  private `auth_trusted_devices` (RLS on, no policies) valid 30 days, through
  `auth_trusted_device_add` (service role only).
- At the next sign-in, after the password, `auth_trusted_device_use` finds a
  live, unexpired row for the same person and device and the session opens
  without a code (log event `trusted_device_used`). The password is always
  asked; one sign-in per person, the idle lock and the IP log are unchanged.
- Never trusted: the seller's login (role `superadmin`, which holds no
  operational level), and staff left with no level. Checked at every use, so
  a person who loses their level loses their trusted devices with it.
- A trust ends: after 30 days; when a manager revokes it (Settings, User
  Control, Sign-in security, Trusted devices: one device, or all of a person's;
  `auth_trusted_device_revoke`, the same who-may rules as a reset); when the
  person's authenticator is reset (trigger on `auth_totp`); when the browser's
  storage is cleared (the device is then new).
- Clients are trusted the same way, only when clients are asked a code at all.

## 9. Login password hashes hidden from the public key (6 Dec 2026, `20261206140000`)

Before: the anon key could read `profiles.password` and `clients.client_password`
(bcrypt hashes, and 50 clients' passwords as plain text), and write them, so
anyone holding the key could set a known hash on an account.

- Plain text left in either column was hashed in place (bcrypt): the same
  password keeps working.
- Reads: `anon` / `authenticated` hold SELECT on every column of `clients` and
  `profiles` except those two (column grants, `login_hash_columns_regrant()`).
  The sign-in and password functions are SECURITY DEFINER and read them as their
  owner. So **`select('*')` on clients or profiles is refused by the database**:
  name the columns (`CLIENT_COLUMNS` in `src/lib/clientColumns.ts` for a whole
  client row). `scripts/verify-hidden-columns.mjs`, run by `npm run typecheck`,
  fails on `select('*')`, a bare `select()` or a `clients(*)` / `profiles(*)`
  embed in the app, the extension or the agent.
- A new column on clients or profiles: end its migration with
  `SELECT public.login_hash_columns_regrant();` (the event trigger
  `login_hash_columns_on_ddl` does it by itself where the database allows event
  triggers), and add it to `CLIENT_COLUMNS` if a whole client row should carry it.
- Writes: the trigger `a_login_password_guard` refuses any change of a password
  column made directly with the public key (only the password functions may),
  and hashes plain text a new row brings (Add client, bulk add).

## 10. Phone and desktop sessions (19 Dec 2026, `20261219230500`)

The firm decided that the phone app (the PWA) and the desktop app work at the
same time for the same person, and that the GST portal is never pulled from or
pushed to from a phone.

- **Two live sessions a person.** `auth_sessions.device_class` is `desktop` or
  `phone` (every session before this is `desktop`); the unique index
  `auth_sessions_one_live_per_class_uq` holds one live session per person and
  class (it replaces `auth_sessions_one_live_uq`). A new sign-in ends only the
  older session of the same class (`session_replaced`). Ending sessions is
  unchanged and ends both: Log out everywhere (`staff_end_sessions`), End
  session (`auth_admin_end_session`) and an authenticator reset.
- **The request.** `auth-session` 1.2.0 takes `deviceClass: 'phone' | 'desktop'`
  on `login` (anything else, or none, is `desktop`); the class is kept on the
  challenge (`auth_login_challenges.device_class`), so `verify` opens a session
  of the class `login` was given. The `done` answer carries `deviceClass`.
  Every activity row records it (`auth_login_activity.device_class`, NULL for
  rows before this and for steps with no person).
- **Who may use a phone.** The duty "Use the phone app" (`use_phone_app`,
  Sign-in security group), ticked for every level on day one. After the
  password, a staff phone sign-in without it is refused (403, event
  `phone_refused`): "Your role does not include the phone app. Ask the Firm
  Admin to tick "Use the phone app" for you." Checked by
  `auth_phone_allowed(kind, user)` (service role only; `gst_user_can`, so a
  role, an extra or a grant counts). Clients always may. The seller's login
  holds no duty, so it never signs in on a phone.
- **No portal work from a phone.** `gst_session_device_class()` answers `phone`
  / `desktop` for the caller's `x-gst-session` (`desktop` for a paired device's
  `x-gst-device`, NULL with no session and for internal calls; remembered for
  one statement like the identity functions). `gst_require_not_phone()`
  refuses a phone session (42501, hint `phone_portal_refused`): "Pulling from
  and pushing to the GST portal works only on the desktop with the GST Keeper
  Helper." It opens every function that queues, runs or records portal work
  (`autopilot_enqueue`, `portal_job_retry`, `portal_job_answer`,
  `autopilot_wall_ping`, `mark_filing_pushed`, `filing_record_pull`,
  `filing_pull_report`, `reco_record_pull`, `reco_pull_failed`, `sync_ingest`,
  `sync_ingest_applications`, `sync_notice_details`, `portal_email_ingest`,
  `portal_job_claim`, `portal_job_finish`, `portal_jobs_release`,
  `autopilot_heartbeat`), and a BEFORE INSERT statement trigger
  (`a0_phone_portal_guard`) holds `portal_jobs`, `sync_runs`, `sync_run_items`,
  `vendor_lookup_runs`, `gstr3b_push_versions` and `einvoice_pulls`. The Edge
  Function `gst-push` refuses a phone session too (`requireNotPhone`,
  `_shared/session.ts`). A migration that re-creates one of those functions
  from its text keeps the line `PERFORM public.gst_require_not_phone();` (or
  runs section 5 of `20261219230500` again).
- **The IP alert counts desktops.** `ipWarning` and the `many_ips` alert count
  only desktop sign-ins (`auth_ips_this_year(kind, user, extra_ip,
  device_class)`; rows before this count as desktop); a phone changes IP
  address all day. A phone sign-in is never warned or alerted.
- **Trust this device** is allowed on a phone as on a desktop; the phone app's
  login page leaves the box unticked by default.
- **Sign-in security.** `auth_security_overview` gives one row a person: the
  latest live session, its `session_device_class`, and `live_sessions` (0, 1
  or 2); `auth_activity_list` returns `device_class`.
- **Release.** Run the migration before (or with) the merge that deploys
  `auth-session` 1.2.0. On a database without it the function still signs
  people in as before (one live session per person, no class written); a phone
  sign-in of staff is then refused, since `auth_phone_allowed` is missing.
  Tests: `supabase/tests/full_schema/test_96_phone_sessions.sql`.
