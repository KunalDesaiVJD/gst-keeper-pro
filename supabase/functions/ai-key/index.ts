// ai-key: the Claude API key, set from the app (Reply Factory → AI → Claude API
// key; 4 November 2026, migration 20261104100000_ai_api_key_vault.sql).
//
// Request (POST, JSON): { action, password?, key? } with the session token
// (header x-gst-session, else body.sessionToken; _shared/session.ts)
//   status  what may be shown: the masked key, who saved it and when, and which
//           key the AI functions use now (the saved one, the ANTHROPIC_API_KEY
//           secret, or none)
//   save    { password, key }: the key, checked to start with sk-ant-, into Vault
//   test    one tiny call to Claude with the key in use, answered OK or the error
//   remove  { password }: the saved key overwritten in Vault and forgotten
// Only a Firm Admin or a GST Manager, by their live session (an actorId in
// the body is ignored), and a save or a removal also needs their own
// password, checked by the database function itself. The key goes to the
// database once and never comes back: no answer, log line or error carries it.
import { createClient } from '@supabase/supabase-js';
import { callClaude, makeClaudeClient, scrub } from '../notice-ai/claude.ts';
import { AI_EFFORT, AI_MODEL } from '../_shared/aiModel.ts';
import { ALLOW_HEADERS, authFailure, MANAGERS, requireSession } from '../_shared/session.ts';
import { clearClaudeKeyCache, looksLikeClaudeKey, resolveClaudeKey } from '../_shared/claudeKey.ts';

export const VERSION = 'ai-key 1.0.0';

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': ALLOW_HEADERS,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const MAX_BODY = 4096;
const TEST_TIMEOUT_MS = 30_000;

// What the database functions raise, said to the person as it is (they name nothing secret).
const PLAIN = [
  'Only a GST Manager or the Firm Admin can manage the Claude API key.',
  'Your password is not correct.',
  'That is not a Claude API key: it must start with sk-ant-.',
];

function plainError(message: string | undefined, fallback: string): string {
  const m = message ?? '';
  return PLAIN.find((p) => m.includes(p)) ?? fallback;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const answer = (status: number, body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  if (req.method !== 'POST') return answer(405, { error: 'POST only' });

  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > MAX_BODY) return answer(413, { error: 'The request is too large.' });
    body = JSON.parse(raw || '{}');
  } catch {
    return answer(400, { error: 'The request could not be read.' });
  }
  const str = (k: string) => (typeof body[k] === 'string' ? (body[k] as string) : '');
  const action = str('action');
  let actorId: string;
  try {
    actorId = (await requireSession(req, body, { levels: MANAGERS, forbidden: 'Only a GST Manager or the Firm Admin can manage the Claude API key.' })).userId;
  } catch (e) {
    return authFailure(e, CORS, (m) => ({ error: m })) ?? answer(500, { error: 'Who is signed in could not be checked. Try again.' });
  }

  const sb = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    { auth: { persistSession: false, autoRefreshToken: false } });

  const readSaved = async () => {
    const { data, error } = await sb.rpc('ai_api_key_read');
    if (error) throw new Error('read');
    return data as { key?: string | null } | null;
  };
  const status = async () => {
    const { data, error } = await sb.rpc('ai_api_key_status', { p_actor_id: actorId });
    if (error) throw new Error(plainError(error.message, 'The key\'s details could not be read.'));
    const k = await resolveClaudeKey(readSaved);
    return { ...(data as Record<string, unknown>), active: k.source, env_set: !!(Deno.env.get('ANTHROPIC_API_KEY') ?? '').trim() };
  };

  try {
    if (action === 'status') return answer(200, await status());

    if (action === 'save') {
      const key = str('key').trim();
      if (!looksLikeClaudeKey(key)) return answer(400, { error: 'That is not a Claude API key: it must start with sk-ant-.' });
      const { error } = await sb.rpc('ai_api_key_set', { p_actor_id: actorId, p_password: str('password'), p_key: key });
      if (error) return answer(400, { error: plainError(error.message, 'The key could not be saved. Try again.') });
      clearClaudeKeyCache();
      return answer(200, await status());
    }

    if (action === 'remove') {
      const { error } = await sb.rpc('ai_api_key_remove', { p_actor_id: actorId, p_password: str('password') });
      if (error) return answer(400, { error: plainError(error.message, 'The key could not be removed. Try again.') });
      clearClaudeKeyCache();
      return answer(200, await status());
    }

    if (action === 'test') {
      clearClaudeKeyCache();
      const k = await resolveClaudeKey(readSaved);
      if (!k.key) return answer(200, { ok: false, active: k.source, error: 'No Claude API key is set: save one here, or set ANTHROPIC_API_KEY in Supabase.' });
      const client = makeClaudeClient({ apiKey: k.key, maxRetries: 0, timeoutMs: TEST_TIMEOUT_MS });
      const signal = AbortSignal.timeout(TEST_TIMEOUT_MS);
      const out = await callClaude(client, {
        model: AI_MODEL, effort: AI_EFFORT, budgets: [2048], signal, what: 'the test',
        system: 'This is a connection test. Answer with ok set to true.',
        content: [{ type: 'text', text: 'Connection test.' }],
        schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
      });
      const result = out.ok
        ? { ok: true, active: k.source, model: out.model, ms: out.usage.duration_ms }
        : { ok: false, active: k.source, error: out.reason === 'api_key' ? 'Claude refused this key: it is wrong, revoked or disabled.' : scrub(out.error).slice(0, 300) };
      await sb.rpc('ai_api_key_log_test', { p_actor_id: actorId, p_outcome: result.ok ? 'ok' : String(result.error) });
      return answer(200, result);
    }

    return answer(400, { error: 'Unknown action.' });
  } catch (e) {
    const m = String((e as Error)?.message ?? e);
    // The messages this function raises itself are plain; anything else stays in the log.
    if (PLAIN.includes(m) || m.startsWith('The key')) return answer(500, { error: m });
    console.error(VERSION, scrub(m).slice(0, 300));
    return answer(500, { error: 'The request failed on the server. Try again.' });
  }
});
