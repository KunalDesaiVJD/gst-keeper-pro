// Who is acting, sent with every database request so the change log
// (gst_change_log, migration 20261021150000) can name the person.
//
// The app has no Supabase auth session (auth.uid() is NULL), so the database
// cannot know the user by itself. Every request to /rest/v1 (tables and RPCs)
// carries:
//   x-gst-actor    the user signed in in this tab (staff user_id, or the
//                  client id for the client portal)
//   x-gst-source   'app'
//   x-gst-request  the page and a short random id, so the rows one request
//                  wrote can be found together
// PostgREST hands request headers to the database (request.headers). Only
// /rest/v1 gets them: the API gateway allows any header there (checked in a
// browser against the live project on 21 Oct 2026), but each Edge Function
// lists the headers it allows and would refuse these.
//
// The person is this tab's own: AuthContext sets it whenever its user
// changes (setChangeLogActor). It is never read from the saved sign-in at
// request time: another tab's sign-in overwrites that, while this tab still
// shows, and saves as, its own user (round 2 review).
//
// x-gst-session (P0, Dec 2026): the database trusts only the sign-in's own
// session token (public.gst_session_token() reads this header, gst_session()
// resolves it against auth_sessions), not x-gst-actor. It goes on every
// request to /rest/v1, /functions/v1 (each Edge Function lists
// x-gst-session in its CORS allow-list) and /storage/v1 (uploads need a
// proven caller); the other x-gst-* headers go to /rest/v1 only. The token is this tab's own (setChangeLogSession, called by
// AuthContext with the user); while the tab has none yet (restoring or
// finishing a sign-in) it falls back to the token saved in this browser.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let tabActor: string | null = null;

/** This tab's signed-in user (AuthContext calls it with every change of user; null when signed out). */
export function setChangeLogActor(id: string | null | undefined): void {
  tabActor = typeof id === 'string' && UUID_RE.test(id) ? id : null;
}

let tabSession: string | null = null;

/** This tab's session token (AuthContext calls it with every change of user; null when signed out). */
export function setChangeLogSession(token: string | null | undefined): void {
  tabSession = typeof token === 'string' && token.trim() ? token.trim() : null;
}

/** The session token this tab's requests carry: its own, else the one saved in this browser. */
export function currentSessionToken(): string | null {
  if (tabSession) return tabSession;
  try {
    const t = typeof localStorage === 'undefined' ? null : localStorage.getItem('gstk_session_token');
    return t && t.trim() ? t.trim() : null;
  } catch {
    return null;
  }
}

/** Header value of the session token (plain ASCII, as every header value must be). */
function sessionHeaderValue(): string | null {
  const t = currentSessionToken();
  return t && /^[\x21-\x7e]+$/.test(t) ? t : null;
}

/** { 'x-gst-session': token } for a raw fetch to Supabase (empty when signed out). */
export function sessionHeaders(): Record<string, string> {
  const t = sessionHeaderValue();
  return t ? { 'x-gst-session': t } : {};
}

/** The user signed in in this tab, or null. */
export function currentActorId(): string | null {
  return tabActor;
}

function shortId(): string {
  try {
    return crypto.randomUUID().slice(0, 8);
  } catch {
    return Math.random().toString(16).slice(2, 10).padEnd(8, '0');
  }
}

/** This browser tab, in every request id, so live updates know its own saves (live_note, 20261222130000). */
export const TAB_ID = shortId();

// A tag put before the page in x-gst-request while the GST Assistant applies a
// change the user approved ("assistant /itc-summary 1a2b3c4d"), so Change
// History shows which saves went through the assistant. The person is still
// the tab's own user and the source still 'app' (gst_change_log.actor_source).
let pageTag: string | null = null;
let pageTagUntil = 0;

/** Tags this tab's requests for `ms` milliseconds (null clears it). */
export function setChangeLogPageTag(tag: string | null, ms = 20_000): void {
  pageTag = tag ? tag.replace(/[^\x20-\x7e]/g, '').slice(0, 20) : null;
  pageTagUntil = tag ? Date.now() + ms : 0;
}

function taggedPage(page: string | null): string | null {
  if (!pageTag || Date.now() > pageTagUntil) return page;
  return `${pageTag} ${page ?? ''}`.trim();
}

/** The headers for one request. Header values must be plain ASCII. */
export function changeLogHeaders(actorId: string | null, page: string | null): Record<string, string> {
  const h: Record<string, string> = { 'x-gst-source': 'app' };
  if (actorId) h['x-gst-actor'] = actorId;
  const where = (page || '').replace(/[^\x20-\x7e]/g, '').slice(0, 60);
  h['x-gst-request'] = (where ? where + ' ' : '') + `${TAB_ID}-${shortId()}`;
  return h;
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/**
 * Adds the headers to a request to /rest/v1 (who is acting, the page, the
 * session) or /functions/v1 and /storage/v1 (the session only); anything else
 * is left as it is.
 */
export function withChangeLogHeaders(input: RequestInfo | URL, init?: RequestInit, actorId: string | null = currentActorId(),
  page: string | null = typeof location === 'undefined' ? null : location.pathname): RequestInit | undefined {
  const url = urlOf(input);
  const rest = url.includes('/rest/v1/');
  // /storage/v1 too: uploads are allowed only to a proven caller (storage
  // policies of 20261217100000_trusted_identity.sql read x-gst-session).
  const fn = !rest && (url.includes('/functions/v1/') || url.includes('/storage/v1/'));
  if (!rest && !fn) return init;
  const headers = new Headers(init?.headers ?? (typeof Request !== 'undefined' && input instanceof Request ? input.headers : undefined));
  if (rest) for (const [k, v] of Object.entries(changeLogHeaders(actorId, taggedPage(page)))) headers.set(k, v);
  const token = sessionHeaderValue();
  if (token) headers.set('x-gst-session', token);
  else headers.delete('x-gst-session');
  return { ...init, headers };
}

/** The fetch the Supabase client uses. */
export const changeLogFetch: typeof fetch = (input, init) => fetch(input, withChangeLogHeaders(input, init));
