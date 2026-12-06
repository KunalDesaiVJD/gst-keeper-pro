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
2. **One sign-in per person.** A new sign-in ends the older one (`auth_sessions`,
   unique live row per person); the old browser hears it within a minute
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
