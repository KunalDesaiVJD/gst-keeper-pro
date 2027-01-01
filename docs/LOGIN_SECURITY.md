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
   phone and one desktop; more computers for a person given them, §12). A new sign-in ends the older one of the same class (`auth_sessions`,
   unique live row per person and class); the old browser hears it within a minute
   (`auth_session_status`, every minute and on focus) and says why.
   Ending sessions from User Management (`staff_end_sessions`) still works:
   `auth_session_of` ends a session that began before `profiles.sessions_ended_at`.
3. **Idle lock.** 15 minutes (`auth_security_settings.idle_lock_minutes`) with no
   key, mouse, touch or scroll in any tab locks every tab of the browser
   (localStorage, survives a reload). The password unlocks (checked by the
   function); five wrong passwords end the sign-in. The lock is a native modal
   `<dialog>` (`showModal`, 1 Jan 2027), above every pop-up and with the page under
   it inert; as a plain layer, an open pop-up (the Helper update window) took its
   clicks and typing and nobody could unlock. Never turn it back into a `div`.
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

## 11. Face ID / fingerprint passkeys (19 Dec 2026, `20261220060000`)

The firm decided that a passkey (WebAuthn platform authenticator: Face ID or
Touch ID on Apple devices, fingerprint on Android, Windows Hello) unlocks the
idle lock and confirms sign-offs and password re-prompts, on the phone and on
the desktop, with the password always available as the fallback.

- **Never a sign-in.** The password and the authenticator code (TOTP) are
  still asked at every sign-in; "Trust this phone for 30 days" stays unticked
  by default on the phone (§10). A passkey works only inside a live session.
- **Tables.** `auth_passkeys` (one row a passkey: credential id, public key,
  sign count, transports, relying party id, device label and class, the
  browser's device-id hash, created / last used, revoked), the one-time
  `auth_passkey_challenges` (5 minutes, spent once) and
  `auth_passkey_confirmations` (SHA-256 of a token, 2 minutes, spent once).
  RLS on, no policies, no grants: only `auth-session` (service role) and the
  SECURITY DEFINER function below reach them.
- **auth-session 1.3.0** (`supabase/functions/auth-session/passkey.ts`,
  `@simplewebauthn/server` 14). Every action needs the live session
  (`x-gst-session` or `sessionToken`):
  `passkey_register_options` (the person's password once; wrong passwords
  count with the idle lock's five) then `passkey_register`;
  `passkey_status` (how many, and whether one was made on this device);
  `passkey_auth_options` then `passkey_unlock` (unlocks this session's idle
  lock only) or `passkey_confirm` (returns `gstk-pk1.<64 hex>`);
  `password_confirm` (the password fallback of a confirmation sheet: the same
  token); `passkey_list` / `passkey_revoke` (one's own; everyone's for a
  holder of the duty `view_signin_security`). User verification is required.
  The relying party id is the hostname of the request's `Origin` (the app's
  own address; no domain is written anywhere), stored with each passkey and
  checked on every use. Every step is in `auth_login_activity`
  (`passkey_added`, `passkey_unlock`, `passkey_confirm`, `password_confirm`,
  `passkey_confirm_used`, `passkey_failed`, `passkey_password_failed`,
  `passkey_revoked`).
- **The token in place of a password.** `auth_passkey_confirm_take(secret,
  hash)` is true only for a live, unspent token whose person's own password
  hash is the one the calling function compares (so it stands for that very
  account), whose session is still live, and whose person is the signed-in
  caller when the request carries a session; it spends the token. Section 3
  of the migration writes it beside the password comparison of
  `staff_require_superadmin` (the Firm Admin's password for GST Manager levels
  and ending sessions), `ai_api_key_admin` (Claude API key) and
  `helper_captcha_key_actor` (Helper CAPTCHA key), so a password works exactly
  as before. Changing one's own password and the seller's login take the
  password only. A later migration that re-creates one of those functions
  from its text keeps the call (or runs section 3 again).
- **App.** `src/lib/passkeys.ts` (`@simplewebauthn/browser`);
  `PasskeyManager` (list, "Set up Face ID / fingerprint", Remove; `all` for
  the managers' view, mounted by Settings later) and on More;
  `PasskeySetupPrompt` asks once per person per phone after a phone sign-in;
  `IdleLock` shows "Unlock with Face ID" when the person has a passkey on this
  device; `SuperadminPasswordDialog` offers "Confirm with Face ID";
  `useIdentityConfirm()` (`src/components/auth/IdentityConfirm.tsx`) and the
  phone kit's `DecisionSheet` (`confirmIdentity`) confirm a sign-off with Face
  ID, the password as fallback, and hand back the token (a step that asks
  nothing today goes ahead when there is no passkey on the device).

## 12. Phone notifications (Web Push, 19 Dec 2026, `20261220060000`)

- **What is sent.** `push_due_items()` (service role only): notices assigned
  to the person, open, due within 2 days or overdue (`notice_facts`);
  approvals waiting on them (pending `approval_requests` and the screens' own
  waiting items, decided by a duty they hold, not asked by themselves);
  annual return workings returned to them for changes. Each item once a day
  a person (`push_sent_log`, unique per person, item and IST day). A
  notification names the client and the form, never a figure or a GSTIN;
  tapping it opens the item in the app. Staff only.
- **Edge Function `push-notify`** (`verify_jwt = false`, in
  `scripts/lib/edgeFunctions.mjs`): `public_key`, `subscribe`, `unsubscribe`,
  `test` with the session (`_shared/session.ts`), `send` only for pg_cron
  (`x-gst-cron`). The job `push-notify-due` runs every 15 minutes. Web Push is
  written on WebCrypto (`push-notify/webpush.ts`, RFC 8291 aes128gcm and RFC
  8292 VAPID; `node --experimental-strip-types
  supabase/functions/push-notify/test/webpush.test.mjs <path to http_ece>`).
  A subscription is deleted when its push service answers 404 / 410 or after
  10 failures; at most 10 devices a person.
- **Keys.** Secrets `PUSH_VAPID_PUBLIC` (base64url, uncompressed P-256 public
  key), `PUSH_VAPID_PRIVATE` (base64url, 32 bytes) and `PUSH_VAPID_SUBJECT`
  (`mailto:` or `https:`) win when set. Otherwise push-notify 1.1.0 makes this
  database's own pair on first use and keeps it in the private
  `push_vapid_keys` (one row, service role only, `20261220060100`; subject =
  `tenant_app_origin()`), so a firm needs no hand step. Deleting that row (or
  changing the secrets) makes every phone turn notifications on again.
- **Tables.** `push_subscriptions` (endpoint, p256dh / auth keys, person,
  device class, last success, failures) and `push_sent_log`: RLS on, no
  policies, service role only.
- **App.** `src/lib/pushNotifications.ts`, `PushToggle` on More (staff),
  `public/push-sw.js` imported by the PWA's service worker
  (`workbox.importScripts`). On iPhone notifications work only in the app
  added to the Home Screen (iOS 16.4 or later); the toggle says so. Signing
  out turns them off for that browser.

## 12. More than one computer for a person (31 Dec 2026, `20261231170000`)

The firm asked that one login stay signed in at three places. Every computer
sign-in had been ending the one before it (Chrome, Edge and another browser on
the same PC count as three computers).

- **The rule for everyone stays** one phone and one computer. A person may be
  given 1 to 5 computers at a time (`auth_session_places`, private; no row = 1).
  The phone keeps its own single place and is never counted.
- **Set in** Settings, User Control, Sign-in security: the computer icon on the
  person's row (phone: tap the person, Computers at a time), through
  `auth_set_signin_places`, by the duty `set_signin_places` (Firm Admin on day
  one). Logged as `setting_changed`. A lower limit logs out the extra ones at
  once, the one used longest ago first, never the sign-in that is doing it.
- **When every place is taken** a new sign-in ends the one *seen* longest ago,
  so a browser closed without signing out goes before one in use. A browser that
  signs in again replaces only its own sign-in (`auth_sessions.device_hash`,
  `20261231180000`, `auth-session` 1.4.1).
- **Held by the database.** `auth_sessions.slot` (1 to 5) and the unique index
  `auth_sessions_one_live_per_slot_uq` (it replaces
  `auth_sessions_one_live_per_class_uq`); `auth_session_open` (service role
  only) makes room and opens the session in one step under a lock per person.
  `auth-session` 1.4.0 calls it, and works as before on a database without it.
- Authenticator, trusted devices, idle lock (each browser its own) and the IP
  log are unchanged. End sign-in and Log out everywhere end every place.
- Tests: `supabase/tests/full_schema/test_97_signin_places.sql`.
