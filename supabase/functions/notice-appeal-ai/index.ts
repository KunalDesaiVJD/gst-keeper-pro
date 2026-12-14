// notice-appeal-ai: the Appeal workspace's drafts (Notices §33, migration
// 20261025180000). Drafts or improves an appeal's statement of facts, grounds
// of appeal or written submission (appeal.ts), reaching Claude the way
// notice-ai does (notice-ai/backend.ts: the Claude API with the key saved from the app or the
// ANTHROPIC_API_KEY secret; the Claude CLI gateway only when there is no key). Its own function, so notice-ai's reader and assistant are
// never redeployed for it.
//
// Body: {"client_id", "case_key", "appeal_key", "doc_type": "facts" | "grounds" |
// "submission", "mode": "draft" | "improve", "text"?, "instructions"?} with the session token
// (header x-gst-session; _shared/session.ts: staff only, the client in its
// allotment; the actor recorded is the session's name, never the body's):
// answered at once with the run's id ({"started": true, "run_id"}), drafted in
// the background; the page watches notice_appeal_ai_runs. {"action": "status"}
// says whether a way to Claude is set. Since 1.5.0 (16 December 2026, §43) a
// draft stands on the law library and the firm's filed and approved replies,
// reads the order in full with the limitation test computed, and gets a
// second, review pass kept on the run (notice_appeal_ai_review_save).
import { createClient } from '@supabase/supabase-js';
import { ALLOW_HEADERS, authFailure, clientInScope, requireSession, type Session } from '../_shared/session.ts';
import { scrub } from '../notice-ai/claude.ts';
import { resolveCaller, rpcKeyReader } from '../notice-ai/backend.ts';
import { beginAppeal, type AppealDeps } from './appeal.ts';

export const VERSION = 'notice-appeal-ai 1.5.0';

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': ALLOW_HEADERS,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

async function deps(): Promise<AppealDeps> {
  const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    { auth: { persistSession: false, autoRefreshToken: false } });
  const db = {
    async rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
      const { data, error } = await sb.rpc(fn, args ?? {});
      if (error) throw new Error(`${fn}: ${error.message}`);
      return data as T;
    },
  };
  const { caller } = await resolveCaller(rpcKeyReader((fn) => db.rpc(fn)));
  return { db, claude: caller, sb };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const json = (o: unknown, s = 200) =>
    new Response(JSON.stringify(o), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* no body */ }
  const str = (k: string) => (typeof body[k] === 'string' ? body[k] as string : undefined);
  // A live staff session (header x-gst-session), and the client in its allotment.
  let session: Session;
  try {
    session = await requireSession(req, body, { staff: true });
  } catch (e) {
    return authFailure(e, CORS, (m) => ({ error: m })) ?? json({ error: 'Who is signed in could not be checked. Try again.' }, 500);
  }
  const clientId = str('client_id');
  if (clientId && !(await clientInScope(session, clientId))) return json({ error: 'not_found' }, 200);
  const actor = session.name ?? session.userId;
  try {
    if (str('action') === 'status') {
      const c = (await deps()).claude;
      return json({ version: VERSION, key: !!c, backend: c?.backend ?? null });
    }
    const r = await beginAppeal(await deps(), {
      client_id: str('client_id'), case_key: str('case_key'), appeal_key: str('appeal_key'), doc_type: str('doc_type'),
      mode: str('mode'), text: str('text') ?? null, instructions: str('instructions') ?? null, actor,
    });
    if (r.error || !r.done) return json({ error: r.error ?? 'failed' }, r.error === 'bad_request' ? 400 : 200);
    const done = r.done.catch((e) => ({ error: scrub(String((e as Error)?.message ?? e)) }));
    if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime?.waitUntil) {
      EdgeRuntime.waitUntil(done.then((x) => console.log(JSON.stringify({ appeal: { run: r.run_id, status: (x as Record<string, unknown>).status ?? (x as Record<string, unknown>).error } }))));
      return json({ started: true, run_id: r.run_id }, 202);
    }
    return json(await done);
  } catch (e) {
    console.error(VERSION, scrub(String((e as Error)?.message ?? e)).slice(0, 400));
    return json({ error: 'failed' }, 500);
  }
});
