// send-gst-email — delivers queued GST emails.
//
// Drains public.email_outbox (status='pending') by sending each message from
// gst@vjdesai.com via the Microsoft Graph API (application permission Mail.Send,
// client-credentials flow). Marks each row sent/failed. to_email and cc_email
// may hold several addresses (comma or semicolon separated); attachments
// ([{ name, content_type, content_base64 }], e.g. Import 2B's bills not in
// books workbook) go out as Graph file attachments.
//
// Invoked by (P0 security audit, _shared/session.ts; nothing else is served):
//   • the app's buttons and saves, with a live staff session (x-gst-session), and
//   • the pg_cron job, with x-gst-cron (the Vault secret) or the service-role key.
//
// Secrets (Supabase vault, never in the repo):
//   GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET, GRAPH_SENDER
// Auto-injected: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
import { FIRM, loadFirm } from '../_shared/firm.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { buildEmailHtml } from '../_shared/email.ts';
import { ALLOW_HEADERS, AuthError, isCronCall, requireSession } from '../_shared/session.ts';

const TENANT = Deno.env.get('GRAPH_TENANT_ID')!;
const CLIENT_ID = Deno.env.get('GRAPH_CLIENT_ID')!;
const CLIENT_SECRET = Deno.env.get('GRAPH_CLIENT_SECRET')!;
const senderOf = () => Deno.env.get('GRAPH_SENDER') || FIRM.email;
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': ALLOW_HEADERS,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

async function graphToken(): Promise<string> {
  const body = new URLSearchParams({
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    scope: 'https://graph.microsoft.com/.default',
    grant_type: 'client_credentials',
  });
  const r = await fetch(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`token ${r.status}: ${JSON.stringify(j).slice(0, 300)}`);
  return j.access_token as string;
}

interface Attachment { name: string; content_type?: string; content_base64: string }

const recipients = (list: string | null | undefined) =>
  String(list ?? '').split(/[,;]+/).map((a) => a.trim()).filter(Boolean)
    .map((address) => ({ emailAddress: { address } }));

async function sendMail(
  token: string, to: string, subject: string, body: string,
  extra: { cc?: string | null; attachments?: Attachment[] | null } = {},
): Promise<void> {
  const files = (extra.attachments ?? []).filter((a) => a && a.name && a.content_base64);
  const payload = {
    message: {
      subject: subject || '(no subject)',
      // Templates are corporate HTML; send as HTML so the layout renders.
      body: { contentType: 'HTML', content: body ?? '' },
      toRecipients: recipients(to),
      ...(recipients(extra.cc).length ? { ccRecipients: recipients(extra.cc) } : {}),
      ...(files.length ? {
        attachments: files.map((a) => ({
          '@odata.type': '#microsoft.graph.fileAttachment',
          name: a.name,
          contentType: a.content_type || 'application/octet-stream',
          contentBytes: a.content_base64,
        })),
      } : {}),
    },
    saveToSentItems: true,
  };
  const r = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(senderOf())}/sendMail`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  // Graph sendMail returns 202 Accepted with an empty body on success.
  if (r.status !== 202) {
    const t = await r.text();
    throw new Error(`sendMail ${r.status}: ${t.slice(0, 400)}`);
  }
}

Deno.serve(async (req) => {
  await loadFirm();
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const json = (o: unknown, s = 200) =>
    new Response(JSON.stringify(o), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });

  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  // Optional body: { limit?: number, id?: string } — id targets one row.
  let limit = 200;
  let onlyId: string | null = null;
  let b: Record<string, unknown> = {};
  try { b = (await req.json()) ?? {}; } catch { /* no body */ }
  if (b?.limit) limit = Math.min(500, Math.max(1, Number(b.limit) || 1));
  if (b?.id) onlyId = String(b.id);

  // Only the schedule or a live staff session: never an arbitrary caller.
  if (!(await isCronCall(req))) {
    try {
      await requireSession(req, b, { staff: true });
    } catch (e) {
      return e instanceof AuthError ? json({ error: e.message }, e.status) : json({ error: 'Who is signed in could not be checked. Try again.' }, 500);
    }
  }

  const sb = createClient(SUPABASE_URL, SERVICE_KEY);

  let q = sb.from('email_outbox')
    .select('id, to_email, cc_email, subject, body, kind, template_key, render_vars, attachments')
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .limit(limit);
  if (onlyId) q = q.eq('id', onlyId);
  const { data: rows, error } = await q;
  if (error) {
    console.error('send-gst-email outbox', error.message);
    return json({ error: 'The outbox could not be read. Try again.' }, 500);
  }
  if (!rows?.length) return json({ sent: 0, failed: 0, message: 'nothing pending' });

  let token: string;
  try {
    token = await graphToken();
  } catch (e) {
    console.error('send-gst-email graph auth', (e as Error).message);
    return json({ error: 'The mail service could not be reached. Try again.' }, 502);
  }

  let sent = 0, failed = 0, skipped = 0;
  const errors: Array<{ id: string; error: string }> = [];
  for (const row of rows) {
    // Atomically claim the row so a concurrent run can't send it twice.
    const { data: claim } = await sb.from('email_outbox')
      .update({ status: 'sending' })
      .eq('id', row.id).eq('status', 'pending')
      .select('id');
    if (!claim?.length) continue; // already claimed elsewhere

    if (!recipients(row.to_email).length) {
      await sb.from('email_outbox').update({ status: 'skipped', error: 'no recipient email' }).eq('id', row.id);
      skipped++;
      continue;
    }
    try {
      // Frame the staff-edited message in the corporate shell (render_vars holds
      // the client/return values). Legacy rows without render_vars send as-is.
      const html = row.render_vars
        ? buildEmailHtml({ key: row.template_key, kind: row.kind, message: row.body ?? '', vars: row.render_vars })
        : (row.body ?? '');
      await sendMail(token, row.to_email, row.subject, html, { cc: row.cc_email, attachments: row.attachments });
      await sb.from('email_outbox')
        .update({ status: 'sent', sent_at: new Date().toISOString(), error: null })
        .eq('id', row.id);
      sent++;
    } catch (e) {
      const msg = ((e as Error).message ?? 'send error').slice(0, 500);
      await sb.from('email_outbox').update({ status: 'failed', error: msg }).eq('id', row.id);
      errors.push({ id: row.id, error: msg });
      failed++;
    }
  }
  // Each failure's detail is on its email_outbox row; the answer names the rows only.
  if (errors.length) console.error('send-gst-email failures', JSON.stringify(errors.slice(0, 10)));
  return json({ sent, failed, skipped, failed_ids: errors.slice(0, 10).map((x) => x.id) });
});
