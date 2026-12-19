// Who is calling an Edge Function (P0 security audit, 13 Dec 2026).
//
// The app has no Supabase auth session (custom sign-in, CLAUDE.md): it signs
// in through auth-session, which keeps one live session per person in
// public.auth_sessions (the token's SHA-256 only). The app sends that token
// with every function call, in the header x-gst-session (preferred) or the
// JSON body's sessionToken. requireSession resolves it with the service role
// through public.auth_session_of (which also ends a staff session that
// User Management ended since), and answers who is calling:
// { userId, kind: 'staff' | 'client', level }. Nothing a caller types (an
// actorId in the body, a role) is ever trusted.
//
// A scheduled call (pg_cron via net.http_post) carries no session; it proves
// itself with isCronCall: the header x-gst-cron holding the secret kept in
// Supabase Vault ('gst_cron_secret', checked by the database's
// gst_cron_check, which only the service role may run), or an Authorization
// bearer equal to this function's own SUPABASE_SERVICE_ROLE_KEY.
//
// Plain fetch to PostgREST, no supabase-js: every function may import it
// (engagement-letter's bundle takes nothing from a registry).

export const SESSION_HEADER = 'x-gst-session';
export const CRON_HEADER = 'x-gst-cron';
/** Access-Control-Allow-Headers for every function the browser calls. */
export const ALLOW_HEADERS = 'authorization, x-client-info, apikey, content-type, x-gst-session';

/** The levels that work in the firm. 'superadmin' is the seller's login only (CLAUDE.md). */
export const OPERATIONAL_STAFF: readonly string[] = ['firm_admin', 'gst_manager', 'employee'];
/** Firm Admin and GST Manager: every operational right. */
export const MANAGERS: readonly string[] = ['firm_admin', 'gst_manager'];

const LEVEL_ORDER = ['firm_admin', 'gst_manager', 'employee', 'superadmin'];
const TOKEN_RE = /^[A-Za-z0-9_-]{32,256}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Session {
  userId: string;
  kind: 'staff' | 'client';
  /** The staff level (firm_admin, gst_manager, employee, superadmin), 'client', or null (staff with no level). */
  level: string | null;
  /** The name the session was opened under (auth_sessions.display_name). */
  name: string | null;
  sessionId: string;
  /** The raw token, to forward as x-gst-session on the caller's own reads. */
  token: string;
  /** The device the session was opened on (auth_sessions.device_class, 20261219230500): the phone app or the desktop. */
  deviceClass?: 'desktop' | 'phone';
}

/** A refused call: status and a message safe to show the caller. */
export class AuthError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

export interface Backend {
  /** SUPABASE_URL (defaults to the env). */
  url?: string;
  /** SUPABASE_SERVICE_ROLE_KEY (defaults to the env). */
  serviceKey?: string;
  /** fetch (tests give a fake). */
  fetch?: typeof fetch;
}

export interface SessionOpts extends Backend {
  /** Only staff of these levels (default: the operational staff). */
  staff?: boolean;
  /** Only these levels (implies staff unless it names 'client'). */
  levels?: readonly string[];
  /** The message for a caller of the wrong kind or level. */
  forbidden?: string;
}

const env = (k: string) => {
  try { return Deno.env.get(k) ?? ''; } catch { return ''; }
};

function backend(b: Backend) {
  return {
    url: (b.url ?? env('SUPABASE_URL')).replace(/\/+$/, ''),
    key: b.serviceKey ?? env('SUPABASE_SERVICE_ROLE_KEY'),
    fetch: b.fetch ?? fetch,
  };
}

/** The session token a request carries: x-gst-session, else body.sessionToken. */
export function sessionTokenOf(req: Request, body?: unknown): string | null {
  const h = (req.headers.get(SESSION_HEADER) ?? '').trim();
  if (h) return TOKEN_RE.test(h) ? h : null;
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>).sessionToken : null;
  return typeof b === 'string' && TOKEN_RE.test(b.trim()) ? b.trim() : null;
}

/** One PostgREST call with the service role; throws on a refusal (detail logged, never shown). */
async function rest(b: ReturnType<typeof backend>, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<unknown> {
  if (!b.url || !b.key) throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set');
  const r = await b.fetch(`${b.url}/rest/v1/${path}`, {
    method: init.method ?? 'GET',
    headers: { apikey: b.key, Authorization: `Bearer ${b.key}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${path.split('?')[0]} ${r.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

/** The highest level among a person's user_roles rows. */
export function levelOf(roles: string[]): string | null {
  return LEVEL_ORDER.find((l) => roles.includes(l)) ?? null;
}

/**
 * The live session of the request, or an AuthError (401 none / ended,
 * 403 wrong kind or level, 500 the check failed).
 */
export async function requireSession(req: Request, body?: unknown, opts: SessionOpts = {}): Promise<Session> {
  const token = sessionTokenOf(req, body);
  if (!token) throw new AuthError(401, 'Please log in again.');
  const b = backend(opts);
  let row: Record<string, unknown> | null;
  let level: string | null = null;
  try {
    const got = await rest(b, 'rpc/auth_session_of', { method: 'POST', body: { p_token: token } });
    row = (Array.isArray(got) ? got[0] : got) as Record<string, unknown> | null;
    if (row?.id && !row.ended_at && row.user_kind === 'staff') {
      const roles = await rest(b, `user_roles?select=role&user_id=eq.${encodeURIComponent(String(row.user_id))}`) as { role: string }[] | null;
      level = levelOf((roles ?? []).map((r) => r.role));
    }
  } catch (e) {
    console.error('session check failed:', (e as Error)?.message ?? e);
    throw new AuthError(500, 'Who is signed in could not be checked. Try again.');
  }
  if (!row?.id || row.ended_at || !UUID_RE.test(String(row.user_id ?? ''))) {
    throw new AuthError(401, 'Your sign-in has ended. Please log in again.');
  }
  const kind = row.user_kind === 'client' ? 'client' : row.user_kind === 'staff' ? 'staff' : null;
  if (!kind) throw new AuthError(401, 'Your sign-in has ended. Please log in again.');
  const s: Session = {
    userId: String(row.user_id), kind, level: kind === 'client' ? 'client' : level,
    name: typeof row.display_name === 'string' ? row.display_name : null, sessionId: String(row.id), token,
    deviceClass: row.device_class === 'phone' ? 'phone' : 'desktop',
  };
  const levels = opts.levels ?? (opts.staff ? OPERATIONAL_STAFF : null);
  if (levels && !(s.level && levels.includes(s.level) && (s.kind === 'staff' || s.level === 'client'))) {
    throw new AuthError(403, opts.forbidden ?? 'You are not allowed to do this.');
  }
  return s;
}

/** Portal work (pull or push) never starts from the phone app (the firm, 19 Dec 2026). */
export const PHONE_PORTAL_REFUSED = 'Pulling from and pushing to the GST portal works only on the desktop with the GST Keeper Helper.';

/** Refuses a phone session (403) for portal work; any other session passes. */
export function requireNotPhone(s: Session): void {
  if (s.deviceClass === 'phone') throw new AuthError(403, PHONE_PORTAL_REFUSED);
}

/** The answer for a refused call, in the function's own shape; null for any other error. */
export function authFailure(e: unknown, cors: Record<string, string>, shape: (message: string) => unknown = (m) => ({ ok: false, error: m })): Response | null {
  if (!(e instanceof AuthError)) return null;
  return new Response(JSON.stringify(shape(e.message)), {
    status: e.status,
    headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

/** Constant-time string equality. */
export function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/**
 * A scheduled call: x-gst-cron holds the Vault secret (checked by the
 * database), or the bearer is this project's service-role key. Never throws.
 */
export async function isCronCall(req: Request, opts: Backend = {}): Promise<boolean> {
  const b = backend(opts);
  const bearer = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  if (bearer && b.key && sameSecret(bearer, b.key)) return true;
  const secret = (req.headers.get(CRON_HEADER) ?? '').trim();
  if (!secret || secret.length < 32 || secret.length > 256) return false;
  try {
    return (await rest(b, 'rpc/gst_cron_check', { method: 'POST', body: { p_secret: secret } })) === true;
  } catch (e) {
    console.error('cron check failed:', (e as Error)?.message ?? e);
    return false;
  }
}

/** Headers that make a PostgREST request act as the session's person (allotment, approval, change log). */
export function actingHeaders(s: Session): Record<string, string> {
  return { [SESSION_HEADER]: s.token, 'x-gst-actor': s.userId };
}

/**
 * May this session reach the client? A client only itself; staff by the
 * database's allotment and approval (gst_client_in_scope, read as the
 * session's person). Fails closed.
 */
export async function clientInScope(s: Session, clientId: string, opts: Backend = {}): Promise<boolean> {
  if (!UUID_RE.test(clientId)) return false;
  if (s.kind === 'client') return clientId.toLowerCase() === s.userId.toLowerCase();
  try {
    return (await rest(backend(opts), 'rpc/gst_client_in_scope', {
      method: 'POST', body: { p_client_id: clientId }, headers: actingHeaders(s),
    })) === true;
  } catch (e) {
    console.error('client scope check failed:', (e as Error)?.message ?? e);
    return false;
  }
}

/** The ids among these that are clients (service role). */
export async function clientIdsAmong(ids: string[], opts: Backend = {}): Promise<string[]> {
  const list = [...new Set(ids.filter((i) => UUID_RE.test(i)).map((i) => i.toLowerCase()))];
  if (!list.length) return [];
  const rows = await rest(backend(opts), `clients?select=id&id=in.(${list.join(',')})`) as { id: string }[] | null;
  return (rows ?? []).map((r) => r.id);
}
