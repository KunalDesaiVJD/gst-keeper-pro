// queue-notice-alerts — thin wrapper over the database alert engine.
//
// The alert logic lives in Postgres (public.notice_alerts_run, migration
// 20261006115000_notice_alerts_engine.sql) and pg_cron runs it directly:
// events every 15 minutes, the morning reminders at 09:30 IST, the weekly MIS
// on Mondays. This function only exists so an older schedule or a manual call
// that still targets it runs the same engine — there is one implementation.
//
// Body: { mode?: "events" | "daily" | "weekly" | "all" } (default "all";
// the old "digest" mode maps to "daily"). Only the schedule (x-gst-cron or
// the service-role key) or a Firm Admin / GST Manager's live session.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { ALLOW_HEADERS, AuthError, isCronCall, MANAGERS, requireSession } from '../_shared/session.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': ALLOW_HEADERS,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const json = (o: unknown, s = 200) =>
    new Response(JSON.stringify(o), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });

  let mode = 'all';
  let b: Record<string, unknown> = {};
  try { b = (await req.json()) ?? {}; } catch { /* no body */ }
  if (b?.mode) mode = String(b.mode) === 'digest' ? 'daily' : String(b.mode);
  if (!['events', 'daily', 'weekly', 'all'].includes(mode)) return json({ error: 'unknown mode' }, 400);

  if (!(await isCronCall(req))) {
    try {
      await requireSession(req, b, { levels: MANAGERS });
    } catch (e) {
      return e instanceof AuthError ? json({ error: e.message }, e.status) : json({ error: 'Who is signed in could not be checked. Try again.' }, 500);
    }
  }

  const sb = createClient(SUPABASE_URL, SERVICE_KEY);
  const { data, error } = await sb.rpc('notice_alerts_run', { p_mode: mode });
  if (error) {
    console.error('notice_alerts_run', error.message);
    return json({ error: 'The alerts could not be run. Try again.' }, 500);
  }
  return json(data);
});
