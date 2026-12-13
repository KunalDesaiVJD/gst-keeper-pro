// doc-open — streams a stored file to the app's page /d/:id (short document
// links, migration 20261025210000_doc_links.sql, _shared/docLink.ts).
//
// Request (POST, JSON, from the page): { id, download?, sessionToken? }
//   id               the 12-character link id
//   download         a file name: answer as an attachment of that name
//   the sign-in      the session token (header x-gst-session, else the body's
//                    sessionToken), resolved by _shared/session.ts; an
//                    actorId in the body is ignored
//
// Who may open: a live session of an operational staff level (the seller's
// login none), and, when the file's path names a client, only while that
// client is in the person's allotment and approved (gst_client_in_scope);
// a client only a file whose path carries the client's own id (every
// client's file does: notices/<client>/…, refund/<client>/…,
// <client>/<MM-YYYY>/…). Every answer is kept in doc_link_opens.
//
// The file is read with the service role and streamed, so the storage address
// never reaches the browser; it works the same once the buckets are private.
//
// Auto-injected: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { DOC_LINK_RE } from '../_shared/docLink.ts';
import { ALLOW_HEADERS, AuthError, clientIdsAmong, clientInScope, OPERATIONAL_STAFF, requireSession, type Session } from '../_shared/session.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': ALLOW_HEADERS,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Expose-Headers': 'content-type, content-length, content-disposition, x-doc-name',
};

function answer(status: number, error: string): Response {
  return new Response(JSON.stringify({ ok: false, error }), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

// A file name safe for a header: no path, no control characters.
function cleanName(s: string): string {
  const base = s.split('/').pop() ?? '';
  // eslint-disable-next-line no-control-regex
  return base.replace(/[\u0000-\u001f\u007f"\\]/g, '').trim().slice(0, 180) || 'document';
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return answer(405, 'Use POST.');

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return answer(400, 'The request could not be read.');
  }
  const id = typeof body.id === 'string' ? body.id : '';
  const download = typeof body.download === 'string' && body.download.trim() ? cleanName(body.download) : null;
  if (!DOC_LINK_RE.test(id)) return answer(404, 'This link is not a document link.');

  const sb = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
  let who: Session | null = null;
  const log = (outcome: 'opened' | 'refused' | 'not_found' | 'failed', detail: string | null) =>
    sb.from('doc_link_opens').insert({ link_id: id, actor_id: who?.userId ?? null, outcome, detail }).then(() => {}, () => {});

  try {
    who = await requireSession(req, body, { levels: [...OPERATIONAL_STAFF, 'client'] });
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500;
    if (status !== 500) await log('refused', status === 403 ? 'not a firm level' : 'no live session');
    return status === 401 ? answer(401, 'Please log in to open this document.')
      : status === 403 ? answer(403, 'This document cannot be opened with this login.')
      : answer(500, 'Who is signed in could not be checked. Try again.');
  }
  const staff = who.kind === 'staff';

  const { data: found, error: findErr } = await sb.rpc('doc_link_resolve', { p_id: id });
  if (findErr) {
    console.error('doc_link_resolve', findErr.message);
    return answer(500, 'The document could not be looked up. Try again.');
  }
  const file = (found as { bucket: string; name: string }[] | null)?.[0];
  if (!file) {
    await log('not_found', null);
    return answer(404, 'This document is not stored any more, or the link is wrong.');
  }

  const segments = file.name.split('/');
  if (!staff && !segments.some((p) => p.toLowerCase() === who!.userId.toLowerCase())) {
    await log('refused', 'not this client\'s file');
    return answer(403, 'This document is not one of yours.');
  }
  if (staff) {
    // The clients the path names (a client's id is a path segment): each
    // must be in this person's allotment and approved.
    let clients: string[];
    try {
      clients = await clientIdsAmong(segments.filter((p) => UUID_RE.test(p)));
    } catch (e) {
      console.error('doc-open client lookup', (e as Error).message);
      return answer(500, 'The document could not be looked up. Try again.');
    }
    for (const c of clients) {
      if (!(await clientInScope(who, c))) {
        await log('refused', 'client not in scope');
        return answer(403, 'This document belongs to a client you do not have access to.');
      }
    }
  }

  const path = file.name.split('/').map(encodeURIComponent).join('/');
  let up: Response;
  try {
    up = await fetch(`${SUPABASE_URL}/storage/v1/object/authenticated/${encodeURIComponent(file.bucket)}/${path}`, {
      headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY },
    });
  } catch (e) {
    await log('failed', (e as Error).message.slice(0, 200));
    return answer(502, 'The document could not be read. Try again.');
  }
  if (!up.ok || !up.body) {
    await up.body?.cancel().catch(() => {});
    await log(up.status === 400 || up.status === 404 ? 'not_found' : 'failed', `storage ${up.status}`);
    return up.status === 400 || up.status === 404
      ? answer(404, 'This document is not stored any more.')
      : answer(502, 'The document could not be read. Try again.');
  }

  const name = download ?? cleanName(file.name);
  const headers: Record<string, string> = {
    ...CORS,
    'Content-Type': up.headers.get('content-type') ?? 'application/octet-stream',
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(name)}`,
    'X-Doc-Name': encodeURIComponent(name),
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  const len = up.headers.get('content-length');
  if (len) headers['Content-Length'] = len;
  await log('opened', null);
  return new Response(up.body, { status: 200, headers });
});
