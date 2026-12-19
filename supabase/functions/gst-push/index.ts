// Supabase Edge Function: gst-push
// -----------------------------------------------------------------------------
// Pushes a single client's stored GSTR-1 return for a given period to the GST
// portal via the Humonex Push API (https://app.humonex.com/api/v1/gst-push/run).
//
// Why this runs server-side (and not from the browser):
//   * The Humonex bearer token is a SECRET. It must never ship in the frontend
//     bundle. Here it lives only in the HUMONEX_BEARER_TOKEN function secret.
//   * Humonex is a server-to-server API and will typically block a browser
//     (CORS) call. The frontend calls THIS function; this function calls Humonex.
//   * The client's GST-portal username/password are read from the DB with the
//     service-role key, so they never travel through the browser at push time.
//
// Request body (from the app): { clientId, periodMonth } with the session
// token (header x-gst-session, else body.sessionToken; _shared/session.ts).
// actorId / actorRole in the body are ignored.
//   - periodMonth is "MM/YYYY" (the app's shared MonthContext format).
//
// Response: always HTTP 200 for anything we handle gracefully, with an `ok`
// boolean so the frontend can read `data` uniformly (supabase-js `invoke` only
// populates `data` on 2xx). Only unexpected crashes return 500.
// -----------------------------------------------------------------------------

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { ALLOW_HEADERS, AuthError, clientInScope, OPERATIONAL_STAFF, requireNotPhone, requireSession, type Session } from '../_shared/session.ts';

const HUMONEX_URL = 'https://app.humonex.com/api/v1/gst-push/run';

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_FULL = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': ALLOW_HEADERS,
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

// "MM/YYYY" -> the filing-period fields Humonex expects, plus the short label
// ("May-26") that gstr1_data.period_month is keyed on. Uses the Indian financial
// year (Apr–Mar) for quarter and financial_year.
function derivePeriod(mmYyyy: string) {
  const [mmStr, yyyyStr] = String(mmYyyy).split('/');
  const mm = Number(mmStr);
  const yyyy = Number(yyyyStr);
  if (!mm || mm < 1 || mm > 12 || !yyyy) return null;

  const shortLabel = `${MONTH_SHORT[mm - 1]}-${String(yyyy).slice(-2)}`;
  const period = MONTH_FULL[mm - 1];

  // Indian FY: Apr(4)..Dec belong to year Y; Jan..Mar belong to the prior year's FY.
  const fyStart = mm >= 4 ? yyyy : yyyy - 1;
  const fyEnd = fyStart + 1;
  const financialYear = `${fyStart}-${String(fyEnd).slice(-2)}`;

  let quarter: string;
  if (mm >= 4 && mm <= 6) quarter = 'Quarter 1 (Apr - Jun)';
  else if (mm >= 7 && mm <= 9) quarter = 'Quarter 2 (Jul - Sep)';
  else if (mm >= 10 && mm <= 12) quarter = 'Quarter 3 (Oct - Dec)';
  else quarter = 'Quarter 4 (Jan - Mar)';

  return { shortLabel, period, financialYear, quarter };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ ok: false, error: 'Method not allowed. Use POST.' });

  try {
    const token = Deno.env.get('HUMONEX_BEARER_TOKEN');
    if (!token) {
      console.error('gst-push: HUMONEX_BEARER_TOKEN is not set');
      return json({ ok: false, error: 'The push is not set up on the server.' });
    }

    let payload: Record<string, unknown>;
    try {
      payload = await req.json();
    } catch {
      return json({ ok: false, error: 'Request body is not valid JSON.' });
    }

    // Who is calling: a live staff session (never an actorId from the body).
    let session: Session;
    try {
      session = await requireSession(req, payload, { staff: true, forbidden: 'Not authorized to push returns to the GST portal.' });
      // Never from the phone app (20261219230500): portal work is the desktop's.
      requireNotPhone(session);
    } catch (e) {
      const status = e instanceof AuthError ? e.status : 500;
      return json({ ok: false, error: e instanceof AuthError ? e.message : 'Who is signed in could not be checked. Try again.' }, status);
    }
    const actorId = session.userId;

    const clientId = typeof payload?.clientId === 'string' ? payload.clientId : undefined;
    const periodMonth = typeof payload?.periodMonth === 'string' ? payload.periodMonth : undefined;

    if (!clientId || !periodMonth) {
      return json({ ok: false, error: 'clientId and periodMonth are required.' });
    }

    const derived = derivePeriod(periodMonth);
    if (!derived) {
      return json({ ok: false, error: `Invalid periodMonth "${periodMonth}" (expected "MM/YYYY").` });
    }

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    // 0) Authorize: Firm Admin / GST Manager, or an employee holding
    // 'edit_filing_status' (canEditFilingStatus() in-app), and the client in
    // their allotment and approved.
    const resolvedRole = session.level as string;
    let authorized = resolvedRole === 'firm_admin' || resolvedRole === 'gst_manager';
    if (!authorized) {
      const { data: permRow } = await supabase
        .from('user_permissions')
        .select('permission_key')
        .eq('user_id', actorId)
        .eq('permission_key', 'edit_filing_status')
        .maybeSingle();
      authorized = !!permRow;
    }
    if (!authorized) {
      return json({ ok: false, error: 'You do not have permission to push returns to the GST portal.' });
    }
    if (!(await clientInScope(session, clientId))) {
      return json({ ok: false, error: 'Client not found.' });
    }

    // 1) Client + GST-portal credentials (stored on the client record).
    const { data: clientRow, error: clientErr } = await supabase
      .from('clients')
      .select('id, name, gstin, gst_user_id, gst_password')
      .eq('id', clientId)
      .maybeSingle();

    if (clientErr) { console.error('gst-push client', clientErr.message); return json({ ok: false, error: 'Failed to load the client. Try again.' }); }
    if (!clientRow) return json({ ok: false, error: 'Client not found.' });
    // 6 Dec 2026 (20261206120000): the password lives in the private
    // client_portal_secrets (clients.gst_password is kept empty); a database
    // from before that still has it on the client.
    const { data: secret } = await supabase
      .from('client_portal_secrets').select('gst_password').eq('client_id', clientId).maybeSingle();
    const client = { ...clientRow, gst_password: (secret?.gst_password as string | undefined) || clientRow.gst_password };
    if (!client.gst_user_id || !client.gst_password) {
      return json({
        ok: false,
        error: `GST portal credentials are not set for ${client.name}. Add the GST User ID and Password on the client record first.`,
      });
    }

    // 2) The stored GSTR-1 payload for this client + period.
    const { data: gstr1, error: gstr1Err } = await supabase
      .from('gstr1_data')
      .select('raw_json, file_name')
      .eq('client_id', clientId)
      .eq('period_month', derived.shortLabel)
      .maybeSingle();

    if (gstr1Err) { console.error('gst-push gstr1', gstr1Err.message); return json({ ok: false, error: 'Failed to load the GSTR-1 data. Try again.' }); }
    if (!gstr1 || !gstr1.raw_json) {
      return json({
        ok: false,
        error: `No GSTR-1 data saved for ${client.name} for ${derived.shortLabel}. Import the JSON first.`,
      });
    }

    // Guard against pushing one client's return under another's GSTIN.
    const jsonGstin = (gstr1.raw_json as Record<string, unknown>)?.gstin as string | undefined;
    if (jsonGstin && client.gstin && jsonGstin.toUpperCase() !== client.gstin.toUpperCase()) {
      return json({
        ok: false,
        error: `GSTIN mismatch: the saved GSTR-1 JSON is for ${jsonGstin} but ${client.name}'s GSTIN is ${client.gstin}. Re-import the correct file.`,
      });
    }

    // 3) Build the Humonex request and send it.
    // Strip this app's own provenance fields (_source/_generated_at, added by
    // Builder Returns so the UI can show where a return came from) — the
    // portal's upload schema doesn't recognise them, and a strict validator
    // rejects the whole file over one unexpected key.
    const { _source: _unusedSource, _generated_at: _unusedGeneratedAt, ...portalJson } =
      gstr1.raw_json as Record<string, unknown>;
    const humonexBody = {
      username: client.gst_user_id,
      password: client.gst_password,
      quarter: derived.quarter,
      financial_year: derived.financialYear,
      period: derived.period,
      gstr1_json: portalJson,
    };

    let httpStatus = 0;
    let response: unknown = null;
    try {
      const resp = await fetch(HUMONEX_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(humonexBody),
      });
      httpStatus = resp.status;
      const text = await resp.text();
      try {
        response = JSON.parse(text);
      } catch {
        response = text;
      }
    } catch (e) {
      console.error('gst-push humonex', e instanceof Error ? e.message : String(e));
      return json({ ok: false, error: 'Could not reach Humonex. Try again.' });
    }

    const ok = httpStatus >= 200 && httpStatus < 300;
    const pushMessage = ok
      ? null
      : (typeof response === 'object' && response !== null
          ? ((response as Record<string, unknown>).message ?? (response as Record<string, unknown>).error ?? `HTTP ${httpStatus}`)
          : (typeof response === 'string' && response ? response : `HTTP ${httpStatus}`));

    // Persist the "last pushed" status onto the return so the team can see what
    // has already been filed. Best-effort: if the push-status columns are not
    // present yet (migration not applied), this quietly no-ops.
    try {
      await supabase
        .from('gstr1_data')
        .update({
          last_pushed_at: new Date().toISOString(),
          last_push_status: ok ? 'success' : 'failed',
          last_push_by: actorId,
          last_push_message: pushMessage,
        })
        .eq('client_id', clientId)
        .eq('period_month', derived.shortLabel);
    } catch (_) {
      // ignore — never block the push result on a status write
    }

    // Best-effort audit trail (reuses the existing audit_log table). Never let a
    // logging failure change the push result the operator sees.
    try {
      await supabase.from('audit_log').insert({
        user_id: actorId,
        user_role: resolvedRole,
        client_id: client.id,
        client_name: client.name,
        module: 'GSTR-1 Push',
        action: ok ? 'push_success' : 'push_failed',
        financial_year: derived.financialYear,
        details: {
          period: derived.period,
          quarter: derived.quarter,
          period_month: derived.shortLabel,
          gstin: client.gstin,
          file_name: gstr1.file_name,
          http_status: httpStatus,
          response,
        },
      });
    } catch (_) {
      // ignore
    }

    return json({
      ok,
      httpStatus,
      quarter: derived.quarter,
      period: derived.period,
      financialYear: derived.financialYear,
      periodMonth: derived.shortLabel,
      response,
      ...(ok ? {} : { error: `Humonex rejected the push (HTTP ${httpStatus}).` }),
    });
  } catch (e) {
    // Truly unexpected — surface as a 500 so the client shows a hard failure.
    console.error('gst-push', e instanceof Error ? e.message : String(e));
    return json({ ok: false, error: 'Unexpected server error. Try again.' }, 500);
  }
});
