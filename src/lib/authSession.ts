// Login security (6 Dec 2026, migration 20261206100000_login_security.sql,
// Edge Function auth-session; read docs/LOGIN_SECURITY.md).
//
// Every sign-in goes through the Edge Function, which sees the caller's IP
// address, checks the password and the authenticator code, and opens the one
// live session the person may hold. The browser keeps only the random token;
// the database keeps its SHA-256. A sign-in saved without a token (before this
// existed) is not a sign-in any more: everyone signs in again once.
import { supabase } from '@/integrations/supabase/client';
import { sessionHeaders } from '@/lib/changeLogHeaders';
import { detectDeviceClass, deviceWord } from '@/lib/device';

const ENV = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};
const SUPABASE_URL = ENV.VITE_SUPABASE_URL ?? '';
const ANON = ENV.VITE_SUPABASE_PUBLISHABLE_KEY ?? '';
const FN_URL = `${SUPABASE_URL}/functions/v1/auth-session`;

/** localStorage: the session token (shared by the browser's tabs, like the saved user). */
export const SESSION_TOKEN_KEY = 'gstk_session_token';
/** localStorage: last time the person used any tab (ms). */
export const LAST_ACTIVITY_KEY = 'gstk_last_activity';
/** localStorage: '1' while the screen is locked for inactivity (every tab, and after a reload). */
export const IDLE_LOCKED_KEY = 'gstk_idle_locked';
/** The idle lock, unless auth_security_settings says otherwise. */
export const DEFAULT_IDLE_MINUTES = 15;
/** localStorage: this browser's random device id (kept through sign-out; trusted devices, 20261206130000). */
export const DEVICE_ID_KEY = 'gstk_device_id';

/** This browser's device id (64 hex), made the first time. Null when storage is unavailable. */
export function deviceId(): string | null {
  try {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id || !/^[0-9a-f]{64}$/.test(id)) {
      id = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  } catch {
    return null;
  }
}

export function getSessionToken(): string | null {
  try { return localStorage.getItem(SESSION_TOKEN_KEY); } catch { return null; }
}
export function setSessionToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(SESSION_TOKEN_KEY, token);
    else localStorage.removeItem(SESSION_TOKEN_KEY);
  } catch { /* storage unavailable */ }
}

export type SessionUser = {
  kind: 'staff' | 'client';
  id: string;
  firstName: string;
  email: string;
  role: 'superadmin' | 'firm_admin' | 'gst_manager' | 'employee' | 'client';
  /** Staff: their name; a client: the GSTIN. */
  userId: string;
};

export type LoginStep =
  | { step: 'first_login'; kind: 'staff' | 'client'; userId: string; firstName: string }
  | { step: 'totp'; challenge: string; firstName: string; canTrust?: boolean }
  | { step: 'enroll'; challenge: string; firstName: string; secret: string; otpauthUri: string; canTrust?: boolean }
  | { step: 'done'; sessionToken: string; user: SessionUser; replaced: boolean; ipWarning?: { count: number; ips: string[] } | null; trustedUntil?: string | null };

export class AuthFnError extends Error {
  constructor(message: string, readonly status: number, readonly body: Record<string, unknown> = {}) { super(message); }
  /** The server says: start again from User ID and password. */
  get restart(): boolean { return this.body.restart === true; }
  /** The server says: this sign-in is over. */
  get ended(): boolean { return this.body.ended === true; }
}

async function call<T>(action: string, body: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch(FN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: `Bearer ${ANON}`, ...sessionHeaders() },
      body: JSON.stringify({ action, ...body }),
    });
  } catch {
    throw new AuthFnError('The sign-in service could not be reached. Check the internet connection and try again.', 0);
  }
  let json: Record<string, unknown> = {};
  try { json = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new AuthFnError(typeof json.error === 'string' ? json.error : 'Sign-in failed. Try again.', res.status, json);
  return json as T;
}

/** One auth-session call (passkeys, src/lib/passkeys.ts); throws AuthFnError. */
export const authSessionCall = <T>(action: string, body: Record<string, unknown>) => call<T>(action, body);

// deviceClass (PWA, 19 Dec 2026): 'phone' or 'desktop'. A person holds one
// phone session and one desktop session at the same time; a new sign-in ends
// only the older one of its own class, and a phone sign-in needs the duty
// use_phone_app (the server decides and says why when it refuses).

/** Step 1: User ID and password. */
export const startLogin = (identifier: string, password: string) =>
  call<LoginStep>('login', { identifier, password, deviceId: deviceId(), deviceClass: detectDeviceClass() });

/** Step 2: the 6-digit code from the authenticator app (also finishes enrolment). */
export const verifyCode = (challenge: string, code: string, trustDevice = false) =>
  call<LoginStep>('verify', { challenge, code, deviceId: deviceId(), trustDevice, deviceClass: detectDeviceClass() });

/** The idle lock: the person's own password again. */
export const unlockSession = (password: string) =>
  call<{ ok: true }>('unlock', { sessionToken: getSessionToken(), password });

/** Records that the screen locked (the log shows it). Never throws. */
export const noteIdleLock = () =>
  call('lock', { sessionToken: getSessionToken() }).catch(() => undefined);

/** Ends this sign-in on the server. Never throws. */
export const endSession = () =>
  call('logout', { sessionToken: getSessionToken() }).catch(() => undefined);

export type SessionStatus = {
  status: 'active' | 'ended' | 'unknown';
  reason: string | null;
  /** Whose session the token is (auth_sessions.user_id); null for an unknown token. */
  userId: string | null;
  /** 'staff' or 'client'; null for an unknown token. */
  userKind: 'staff' | 'client' | null;
} | null;

/** Whether this browser's session is still the person's live one; null when it could not be read. */
export async function sessionStatus(token: string | null = getSessionToken()): Promise<SessionStatus> {
  if (!token) return { status: 'unknown', reason: null, userId: null, userKind: null };
  const { data, error } = await supabase.rpc('auth_session_status' as never, { p_token: token } as never);
  if (error) return null;
  const rows = data as unknown;
  const row = (Array.isArray(rows) ? rows[0] : rows) as
    { status?: string; reason?: string | null; user_id?: string | null; user_kind?: string | null } | null | undefined;
  if (!row?.status) return null;
  const status = row.status === 'active' || row.status === 'ended' ? row.status : 'unknown';
  const kind = row.user_kind === 'staff' || row.user_kind === 'client' ? row.user_kind : null;
  return { status, reason: row.reason ?? null, userId: row.user_id ?? null, userKind: kind };
}

/**
 * Whether a live session belongs to the user this browser holds: the same id,
 * and a client sign-in for a client, a staff one for staff (audit H7). A
 * session that is not active, or names no user, never matches.
 */
export function sessionBelongsTo(st: SessionStatus, user: { id: string; role: string } | null | undefined): boolean {
  if (!st || st.status !== 'active' || !user || !st.userId || !st.userKind) return false;
  if (st.userId !== user.id) return false;
  return st.userKind === (user.role === 'client' ? 'client' : 'staff');
}

/** What to tell the person when their sign-in ended elsewhere. */
export function endedMessage(reason: string | null): string {
  switch (reason) {
    // Phone and computer sign-ins run together: only a sign-in of the same kind replaces this one.
    case 'replaced': return `A newer sign-in on another ${deviceWord()} took this one's place. A phone and a computer can stay signed in together.`;
    case 'ended_by_admin': return 'You were logged out by an administrator.';
    case 'authenticator_reset': return 'Your authenticator was reset by an administrator. Sign in again to set it up.';
    case 'unlock_failed': return 'Too many wrong passwords on the lock screen.';
    case 'logout': return 'You signed out.';
    default: return 'Your sign-in has ended.';
  }
}

/** The idle-lock minutes from settings (falls back to 15). */
export async function idleLockMinutes(): Promise<number> {
  const { data, error } = await supabase
    .from('auth_security_settings' as never).select('idle_lock_minutes').eq('id', 1).maybeSingle();
  const m = !error && data ? Number((data as { idle_lock_minutes?: number }).idle_lock_minutes) : NaN;
  return Number.isFinite(m) && m > 0 ? m : DEFAULT_IDLE_MINUTES;
}

// ── Managers' view (Settings → User Control → Sign-in security) ────────────
export type SecurityOverviewRow = {
  user_id: string; first_name: string; email: string; role: string;
  totp_enabled_at: string | null; totp_pending: boolean;
  session_started_at: string | null; session_last_seen_at: string | null; session_ip: string | null; session_user_agent: string | null;
  last_login_at: string | null; last_login_ip: string | null; failed_24h: number;
  /** The latest live session's class ('phone' / 'desktop'), and how many sessions are live (19 Dec 2026). */
  session_device_class?: 'phone' | 'desktop' | null; live_sessions?: number | null;
  /** Computers signed in now, and how many this person may use at a time (31 Dec 2026; 1 unless set). */
  live_computers?: number | null; max_computers?: number | null;
};
export type ActivityRow = {
  id: number; at: string; user_kind: 'staff' | 'client' | null; user_id: string | null; identifier: string | null;
  display_name: string | null; event: string; ip: string | null; user_agent: string | null; session_id: string | null; detail: string | null;
  /** 'phone' / 'desktop' (null before 19 Dec 2026). */
  device_class?: 'phone' | 'desktop' | null;
};
export type ActivityFilter = { userId?: string | null; event?: string | null; ip?: string | null; from?: string | null; to?: string | null };

const rpc = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
  const { data, error } = await supabase.rpc(fn as never, args as never);
  if (error) throw new Error(error.message || 'The request failed.');
  return data as T;
};

export const loadSecurityOverview = () =>
  rpc<SecurityOverviewRow[]>('auth_security_overview', { p_token: getSessionToken() });

export const loadActivity = (f: ActivityFilter, before?: { at: string; id: number } | null, limit = 200) =>
  rpc<ActivityRow[]>('auth_activity_list', {
    p_token: getSessionToken(), p_user_id: f.userId || null, p_event: f.event || null, p_ip: f.ip || null,
    p_from: f.from || null, p_to: f.to || null, p_before_at: before?.at ?? null, p_before_id: before?.id ?? null, p_limit: limit,
  });

export const resetAuthenticator = (targetUserId: string) =>
  rpc<void>('auth_admin_reset_totp', { p_token: getSessionToken(), p_target_user_id: targetUserId });

export const endUserSession = (targetUserId: string) =>
  rpc<void>('auth_admin_end_session', { p_token: getSessionToken(), p_target_user_id: targetUserId });

/** How many computers a person may be signed in on at a time (1 to 5). Returns how many sign-ins a lower limit ended. */
export const setSigninPlaces = (targetUserId: string, max: number) =>
  rpc<number>('auth_set_signin_places', { p_token: getSessionToken(), p_target_user_id: targetUserId, p_max: max });

/** "Desktop", "3 desktops and phone": the live sign-ins in words, '' when none is known. */
export const liveSessionText = (r: SecurityOverviewRow): string => {
  const n = Number(r.live_sessions || 0);
  if (n < 1) return r.session_device_class === 'phone' ? 'Phone' : r.session_device_class === 'desktop' ? 'Desktop' : '';
  // Before live_computers, two live sessions were always one of each class.
  const pc = r.live_computers ?? (n > 1 || r.session_device_class !== 'phone' ? 1 : 0);
  const ph = n - pc;
  return [pc > 1 ? `${pc} desktops` : pc ? 'Desktop' : '', ph ? (pc ? 'phone' : 'Phone') : ''].filter(Boolean).join(' and ');
};

export const setClientTotpRequired = (required: boolean) =>
  rpc<void>('auth_set_client_totp_required', { p_token: getSessionToken(), p_required: required });

/** Every event the log holds, in words. */
export const ACTIVITY_EVENT_LABEL: Record<string, string> = {
  login: 'Signed in',
  login_failed: 'Wrong User ID or password',
  login_blocked: 'Sign-in blocked (too many attempts)',
  password_ok: 'Password accepted, code asked',
  totp_failed: 'Wrong authenticator code',
  totp_enrolled: 'Authenticator set up',
  first_login: 'First sign-in (password change)',
  session_replaced: 'Signed out by a newer sign-in',
  session_ended_by_admin: 'Logged out by an administrator',
  logout: 'Signed out',
  idle_lock: 'Screen locked (15 minutes idle)',
  unlock: 'Unlocked with password',
  unlock_failed: 'Wrong password on lock screen',
  authenticator_reset: 'Authenticator reset',
  setting_changed: 'Setting changed',
  rollout_logout: 'Everyone signed out (security upgrade)',
  trusted_device_added: 'Device trusted for 30 days',
  trusted_device_used: 'Signed in on a trusted device (no code)',
  trusted_device_revoked: 'Trusted device revoked',
  passkey_added: 'Face ID / fingerprint set up',
  passkey_unlock: 'Unlocked with Face ID / fingerprint',
  passkey_confirm: 'Confirmed with Face ID / fingerprint',
  password_confirm: 'Confirmed with password',
  passkey_confirm_used: 'Confirmation used in place of the password',
  passkey_failed: 'Face ID / fingerprint check failed',
  passkey_password_failed: 'Wrong password (Face ID set-up or confirm)',
  passkey_revoked: 'Face ID / fingerprint removed',
  phone_refused: 'Phone sign-in refused (no duty)',
};

// ── Trusted devices (no code for 30 days on a device that passed it) ──
export type TrustedDevice = {
  id: string; user_kind: 'staff' | 'client'; user_id: string; display_name: string | null;
  ip: string | null; user_agent: string | null; created_at: string; expires_at: string;
  last_used_at: string | null; last_ip: string | null;
};
export const loadTrustedDevices = () =>
  rpc<TrustedDevice[]>('auth_trusted_devices_list', { p_token: getSessionToken() });
/** One device (id), or every device of one person (userId). Returns how many were revoked. */
export const revokeTrustedDevice = (target: { id?: string; userId?: string }) =>
  rpc<number>('auth_trusted_device_revoke', { p_token: getSessionToken(), p_id: target.id ?? null, p_user_id: target.userId ?? null });

/** "Chrome 131 on Windows" from a user agent. */
export function browserLabel(ua: string | null | undefined): string {
  if (!ua) return '';
  const os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS'
    : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'Other';
  const m = ua.match(/Edg\/(\d+)/) ? ['Edge', ua.match(/Edg\/(\d+)/)![1]]
    : ua.match(/OPR\/(\d+)/) ? ['Opera', ua.match(/OPR\/(\d+)/)![1]]
    : ua.match(/Firefox\/(\d+)/) ? ['Firefox', ua.match(/Firefox\/(\d+)/)![1]]
    : ua.match(/Chrome\/(\d+)/) ? ['Chrome', ua.match(/Chrome\/(\d+)/)![1]]
    : ua.match(/Version\/(\d+).*Safari/) ? ['Safari', ua.match(/Version\/(\d+).*Safari/)![1]]
    : null;
  return m ? `${m[0]} ${m[1]} on ${os}` : os;
}

// ── Administrator alerts (Dashboard): new clients, new users, users on many IP addresses ──
export type AdminAlert = {
  id: number; at: string; kind: 'new_client' | 'many_ips' | 'new_user' | 'annual_lock'; user_id: string | null; user_name: string | null;
  client_id: string | null; title: string; detail: string | null; acknowledged_at: string | null;
};

/** Where a GSTR-9 / 9C lock alert opens: the client's working of the year its text names. */
export const annualAlertPath = (a: Pick<AdminAlert, 'client_id' | 'detail'>): string => {
  const fy = /FY (\d{4}-\d{2})/.exec(a.detail ?? '')?.[1];
  const q = new URLSearchParams({ ...(fy ? { fy } : {}), ...(a.client_id ? { client: a.client_id } : {}) }).toString();
  return `/annual-return${q ? `?${q}` : ''}`;
};

/** Open alerts, newest first; empty for anyone who is not the administrator. */
export const loadAdminAlerts = (includeDone = false) =>
  rpc<AdminAlert[]>('admin_alerts_list', { p_token: getSessionToken(), p_include_done: includeDone, p_limit: 100 });

/** Marks alerts seen (none given: every open one). */
export const acknowledgeAdminAlerts = (ids?: number[]) =>
  rpc<number>('admin_alerts_ack', { p_token: getSessionToken(), p_ids: ids ?? null });

// ── New clients wait for the Firm Admin's approval (20261211100000) ──
/** Approve or reject a pending client (Firm Admin only; a rejection needs a reason). */
export const decideClientApproval = (clientId: string, decision: 'approved' | 'rejected', note?: string) =>
  rpc<{ client_id: string; approval_status: string; unchanged?: boolean }>('client_approval_decide', {
    p_token: getSessionToken(), p_client_id: clientId, p_decision: decision, p_note: note ?? null,
  });
