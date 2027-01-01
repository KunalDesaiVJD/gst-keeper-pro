// Background service worker — does ALL Supabase calls. Cross-origin fetches with
// host_permissions are reliable here (unlike from the popup/content directly).
// The popup + content script message it (see db.js).
importScripts('config.js');

const { SUPABASE_URL, SUPABASE_ANON_KEY } = globalThis.GSTK_CONFIG;
const base = SUPABASE_URL + '/rest/v1/';
const H = {
  apikey: SUPABASE_ANON_KEY,
  Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
  'Content-Type': 'application/json',
};
const enc = encodeURIComponent;

// The GSTR-3A summary API (return.gst.gov.in/returns/auth/api/gstr3a/summary)
// WAF-rejects any request whose Referer isn't the portal's own "View Notices
// and Orders" page — confirmed live 2026-09-03: a plain fetch() from this
// worker got a 200 "Access Denied" HTML page instead of JSON (every row,
// every client), while clicking the notice's own "View" link on the portal
// (which sends that Referer naturally) succeeded. `fetch()` cannot set
// Referer itself — it's a forbidden header per the Fetch spec, extension or
// not — so this rewrites it at the network layer instead via
// declarativeNetRequest, which is allowed to. Registered once per worker
// startup; scoped narrowly to this one endpoint so it can't affect any other
// cross-origin fetch this file makes.
// 0.8.0: the registration is awaited before the first cross-origin fetch
// (dnrReady, used by fetchCrossOriginAsBase64 below). Registering is async,
// and this worker starts on the very message that wants the rule — so a
// GSTR-3A summary fetched in the first moments of a worker's life went out
// with the page's own Referer, came back as the 200 "Access Denied" HTML page
// described above, and failed as "not JSON". That is the GSTR-3A "no PDF
// captured" row: not a notice the portal has no PDF for, just one whose
// request raced the rule. Dynamic rules persist across worker restarts, so
// after the first registration this resolves immediately.
const dnrReady = (async () => {
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [1],
      addRules: [{
        id: 1,
        priority: 1,
        condition: { urlFilter: '||return.gst.gov.in/returns/auth/api/gstr3a/summary', resourceTypes: ['xmlhttprequest'] },
        action: {
          type: 'modifyHeaders',
          requestHeaders: [{ header: 'Referer', operation: 'set', value: 'https://services.gst.gov.in/services/auth/notices' }],
        },
      }],
    });
    return true;
  } catch (e) { return false; } // best-effort — a failed registration just leaves the old fetch behavior
})();

// 0.17.0: who is acting, for the change log (gst_change_log, migration
// 20261021150000). Every /rest/v1 request says it comes from the extension
// and, while a job the app started is running, names the app user who started
// it (the job's actorId, the same id the app sends). A scheduled sync names no
// one. Storage uploads (another API) carry neither (0.21.6: they carry x-gst-device).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 0.21.6: this Chrome's device key (chrome.storage.local.gstk_device_key, given
// by GST Keeper when a staff member signs in to the app in this Chrome:
// appbridge.js, __gstkPairDevice) goes with EVERY request to the database, as
// x-gst-device: the database takes it as the staff member who paired this
// Chrome, since the extension holds no app session. /rest/v1 (tables and RPCs)
// through hdrs() below, Storage in uploadPdf, the popup's reads in db.js. A
// Chrome without one sends none, and a refusal then says it is not paired.
const deviceKey = async () => {
  try {
    const { gstk_device_key: k } = await chrome.storage.local.get('gstk_device_key');
    return typeof k === 'string' && k.length >= 32 && /^[\x21-\x7e]+$/.test(k) ? k : null;
  } catch (e) { return null; }
};
const deviceHeader = async () => { const k = await deviceKey(); return k ? { 'x-gst-device': k } : {}; };
const actorHeaders = async () => {
  const h = {
    'x-gst-source': 'extension',
    'x-gst-request': 'extension ' + chrome.runtime.getManifest().version + ' ' + Math.random().toString(16).slice(2, 10),
    ...(await deviceHeader()),
  };
  try {
    const { gstk_active_job: job } = await chrome.storage.local.get('gstk_active_job');
    const actor = job && job.actorId;
    if (typeof actor === 'string' && UUID_RE.test(actor)) h['x-gst-actor'] = actor;
  } catch (e) { /* no job storage: no actor */ }
  return h;
};
const hdrs = async (extra) => ({ ...H, ...(await actorHeaders()), ...(extra || {}) });
// 0.21.6: a request the database refused (401 / 403) from a Chrome holding no
// device key is told as "not paired", not as a bare status code.
const dbError = async (r, label, text) => {
  const err = (r.status === 401 || r.status === 403) && !(await deviceKey())
    ? new Error(NOT_PAIRED_DB)
    : new Error(label + ' -> ' + r.status + (text ? ' ' + text : ''));
  err.status = r.status;
  return err;
};

const sel = async (path) => {
  const r = await fetch(base + path, { headers: await hdrs() });
  if (!r.ok) throw await dbError(r, 'GET ' + path, (await r.text()).slice(0, 120));
  return r.json();
};
const patch = async (path, body) => {
  const r = await fetch(base + path, { method: 'PATCH', headers: await hdrs({ Prefer: 'return=minimal' }), body: JSON.stringify(body) });
  if (!r.ok) throw await dbError(r, 'PATCH ' + path);
  return true;
};
const post = async (table, rows, prefer = 'return=minimal') => {
  const r = await fetch(base + table, { method: 'POST', headers: await hdrs({ Prefer: prefer }), body: JSON.stringify(rows) });
  if (!r.ok) throw await dbError(r, 'POST ' + table, (await r.text()).slice(0, 120));
  return true;
};
const del = async (table, query) => {
  const r = await fetch(base + table + '?' + query, { method: 'DELETE', headers: await hdrs() });
  if (!r.ok) throw await dbError(r, 'DELETE ' + table);
  return true;
};
const upsert = async (table, conflictCols, rows) => {
  const r = await fetch(base + table + '?on_conflict=' + conflictCols, {
    method: 'POST',
    headers: await hdrs({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
    body: JSON.stringify(rows),
  });
  if (!r.ok) throw await dbError(r, 'UPSERT ' + table, (await r.text()).slice(0, 120));
  return true;
};

// ── Sync write guards (Phase 0, notices roadmap) ───────────────────────────
// A pull that returned nothing, or only part of what it should have, must
// never mark the client's existing rows as gone. Callers pass
// { complete: false } when any sub-fetch failed; an empty batch is treated the
// same way; and a pass that would remove more than half of a client's live
// rows (and more than 5) is held back and reported instead of applied.
const dedupeRows = (rows, keys) => {
  const m = new Map();
  for (const r of rows) m.set(keys.map((k) => String(r[k] ?? '')).join('\u0001'), r);
  return [...m.values()];
};
const guardedSoftDelete = async (table, scopeQuery, rows, pullTs, opts) => {
  const complete = !opts || opts.complete !== false;
  if (!rows.length) return { softDeleted: 0, held: 'empty pull — nothing marked missing' };
  if (!complete) return { softDeleted: 0, held: 'partial pull — nothing marked missing' };
  const live = await sel(`${table}?${scopeQuery}&deleted_at=is.null&select=id`);
  const stale = await sel(`${table}?${scopeQuery}&deleted_at=is.null&last_seen_at=lt.${enc(pullTs)}&select=id`);
  if (stale.length > 5 && stale.length > live.length / 2) {
    return { softDeleted: 0, held: `would mark ${stale.length} of ${live.length} rows missing — held back for review` };
  }
  if (stale.length) await patch(`${table}?${scopeQuery}&deleted_at=is.null&last_seen_at=lt.${enc(pullTs)}`, { deleted_at: pullTs });
  return { softDeleted: stale.length, held: null };
};

// ── One ingest door and the run ledger (0.5.0; notices roadmap Phase 1) ─────
// Portal rows go through public.sync_ingest(): one advisory lock per client
// and step, server timestamps, a content hash for new/changed/removed counts,
// the same guarded soft-delete as above, a sync_run_items ledger row, and the
// closing sweep after notices / DRC-03. A database without the RPC (404) falls
// back to the REST path above.
const EXT_VERSION = chrome.runtime.getManifest().version;
const rpc = async (fn, body) => {
  const r = await fetch(base + 'rpc/' + fn, { method: 'POST', headers: await hdrs(), body: JSON.stringify(body) });
  const text = await r.text();
  if (!r.ok) throw await dbError(r, 'RPC ' + fn, text.slice(0, 160));
  return text ? JSON.parse(text) : null;
};
// 0.21.1: one wording for a Chrome without its device key (see getPortalPassword).
const NOT_PAIRED = 'This Chrome is not paired with GST Keeper, so it cannot read the saved GST portal passwords. '
  + `Open GST Keeper (${String((GSTK_CONFIG.APP_ORIGINS || [])[0] || 'the app').replace(/^https?:\/\//, '')}) in this Chrome, reload the page and sign in; it pairs by itself. Then try again.`;
// 0.21.6: the database refuses a request carrying no device key.
const NOT_PAIRED_DB = 'This Chrome is not paired with GST Keeper, so GST Keeper\'s database refused it. '
  + `Open GST Keeper (${String((GSTK_CONFIG.APP_ORIGINS || [])[0] || 'the app').replace(/^https?:\/\//, '')}) in this Chrome, reload the page and sign in; it pairs by itself. Then try again.`;
// 0.21.13: the ledgers, challans, credit reversal and RCM statement are saved
// through portal_pull_replace(): the rows held go only in the transaction that
// brings the new ones, and a failed pull is recorded in gst_pull_status and
// touches nothing. A database without it (migration 20261226210000 not applied)
// gets the rows the old way, without the columns it does not have, and a
// failure then writes nothing: the rows held stay.
const PULL_TABLES = {
  credit_ledger: ['gst_credit_ledger_transactions', 'period_month'],
  cash_ledger: ['gst_cash_ledger_entries', 'period_month'],
  liability_ledger: ['gst_liability_ledger_entries', 'period_month'],
  challans: ['gst_challans', null],
  credit_reversal: ['gst_credit_reversal_reclaim_entries', 'financial_year'],
  rcm_statement: ['gst_rcm_liability_itc_entries', 'financial_year'],
};
const PULL_NEW_COLUMNS = {
  credit_ledger: ['cess', 'entry_date', 'reference_no', 'balance'],
  cash_ledger: ['reference_no', 'return_period', 'interest', 'late_fee', 'penalty', 'other_amount', 'heads'],
  liability_ledger: ['reference_no', 'return_period', 'interest', 'late_fee', 'penalty', 'other_amount', 'heads'],
};
const pullReplace = async (area, clientId, period, rows, error) => {
  try {
    return await rpc('portal_pull_replace', { p_area: area, p_client_id: clientId, p_period: period, p_rows: error ? null : rows, p_error: error || null });
  } catch (e) { if (!isMissingRpc(e)) throw e; }
  if (error || !PULL_TABLES[area]) return { ok: false, kept: true };
  const [table, col] = PULL_TABLES[area];
  const drop = PULL_NEW_COLUMNS[area] || [];
  const old = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !drop.includes(k))));
  await del(table, `client_id=eq.${clientId}` + (col ? `&${col}=eq.${enc(period)}` : ''));
  if (old.length) await post(table, old);
  return { ok: true, rows: old.length };
};
const isMissingRpc = (e) => e && (e.status === 404 || /PGRST202|Could not find the function/.test(String(e.message)));

// ── The job slot (0.7.0) ────────────────────────────────────────────────────
// One job runs in this browser at a time (gstk_active_job). Every start goes
// through jobSlot, and so does the scheduled-sync runner (runner.js), so a check
// and a write never interleave: a person's sync always gets the slot (the runner
// gives its client back to the queue and closes its window), and the runner only
// takes an empty slot.
let jobSlotChain = Promise.resolve();
function jobSlot(fn) {
  const run = jobSlotChain.then(() => fn());
  jobSlotChain = run.catch(() => {});
  return run;
}
// 0.15.0 (round 2): a filed-return pull replaced by another start reports
// the returns it did not reach (endedReturnPull) instead of vanishing.
const setActiveJob = (job) => jobSlot(async () => {
  const { gstk_active_job: cur } = await chrome.storage.local.get('gstk_active_job');
  if (cur && cur.mode === 'returnpdf' && !(job && job.mode === 'returnpdf' && job.requestId === cur.requestId && job.startedAt === cur.startedAt)) {
    await endedReturnPull(cur, 'another portal job was started in this browser before this return was pulled');
  }
  // 0.20.0: a queued Pull replaced by another start: the rest are not run.
  if (cur && cur.pullQueue && !(job && job.pullQueue && job.pullQueue.id === cur.pullQueue.id)) {
    await pullQueueEnd(cur, 'another portal job was started in this browser');
  }
  await chrome.storage.local.set({ gstk_active_job: job });
});

// ── A filed-return pull that ends early (0.15.0, round 2) ───────────────────
// Its portal tab closed, it sat idle 10 minutes or ran 3 hours, it was
// stopped from the popup, or another start took the job slot: every return
// it did not reach is logged in GST Keeper (filing_pull_report, failed,
// not_reached) and the page that asked hears the whole pull
// (gstk_return_pull_result, with ended: why). The caller removes the job.
async function endedReturnPull(job, why, extra) {
  const done = job.retResults || [];
  const k = (x) => x.clientId + '|' + x.return_type + '|' + x.period_month;
  const seen = new Set(done.map(k));
  const results = done.slice();
  for (const c of job.clients || []) {
    for (const r of c.rets || []) {
      const x = { clientId: c.clientId, return_type: r.return_type, period_month: r.period_month };
      if (seen.has(k(x))) continue;
      seen.add(k(x));
      results.push({ ...x, outcome: 'not_reached', message: 'Not pulled: ' + why + '.' });
      // Logged in GST Keeper too, so Filing Status shows it after a reload.
      await API.reportFiledPull({ clientId: c.clientId, returnType: r.return_type, periodMonth: r.period_month, outcome: 'failed',
        message: 'Not pulled: ' + why + '.', actorId: job.actorId || null,
        detail: { ext_version: EXT_VERSION, request_id: job.requestId || null, not_reached: true } });
    }
  }
  await chrome.storage.local.set({ gstk_return_pull_result: { requestId: job.requestId || null, at: Date.now(), ended: why, results, ...(extra || {}) } });
}
// Why a running filed-return pull is over without anyone saying so, or null
// while it is live: the content script's rule (10 idle minutes, 3 hours),
// and a portal tab that is gone (a browser restart).
async function returnPullStale(job) {
  const now = Date.now();
  if (now - (job.lastActivityAt || job.startedAt || now) >= IDLE_LIMIT_MS) return 'the pull sat idle for more than 10 minutes (CAPTCHA not typed, or the tab left alone)';
  if (now - (job.startedAt || now) > RUN_LIMIT_MS) return 'the pull ran for more than 3 hours and was stopped';
  if (job.tabId != null && chrome.tabs && chrome.tabs.get) {
    try { await chrome.tabs.get(job.tabId); } catch (e) { return 'its portal tab is gone'; }
  }
  return null;
}
// Inside the job slot: the live filed-return pull, or null. A stale one is
// ended (reported) and removed first.
async function liveReturnPull() {
  const { gstk_active_job: cur } = await chrome.storage.local.get('gstk_active_job');
  if (!cur || cur.mode !== 'returnpdf') return null;
  const why = await returnPullStale(cur);
  if (!why) return cur;
  await endedReturnPull(cur, why);
  await chrome.storage.local.remove('gstk_active_job');
  return null;
}
const RETURN_PULL_BUSY = 'A pull of filed returns is already running in this browser. Wait until it ends (or close its portal tab), then pull again.';

// ── A Reports Hub Pull's several jobs, run in order (0.20.0) ────────────────
// A report that needs several jobs (GSTR-3B of 7 months and GSTR-1 of 3, or
// the selected client then another GSTIN of its PAN) sends them in one Pull:
// the first as before, the rest as info.queue. They are kept on the active job
// (job.pullQueue: items[0] is the first job, items[1..] the queue, each with
// its state: pending, started, done, failed, not_run, and a note), and when
// one ends the content script asks pullQueueNext for the next: the same
// client goes on in the same tab from a logged-in page (no new login or
// CAPTCHA while the portal session lasts; a session that ended is logged in
// again as usual), another client is logged out and logged in. A job stopped
// by a person (its tab closed, Stop in the popup, the CAPTCHA cancelled, or
// left idle) ends the Pull: the rest are not run, and say so. The app hears
// each job start and end (gstk_pull_queue_progress -> __gstkPullQueueProgress)
// and the end (gstk_pull_queue_done -> __gstkPullQueueDone), through appbridge.js.
const PULL_QUEUE_MAX = 24;
// Modes a queued job may have: the section pulls that log in and end through
// content.js's advance() (or the e-invoice year's own end). Not the IRP
// status check (no login), the vendor GSTIN lookup (its GSTINs and run), pushes,
// uploads or the filed-return pull.
const PULL_QUEUE_MODES = new Set([
  'notices', 'notices_bundle', 'refunds', 'refund_docs', 'drc03', 'applications', 'taxpayerprofile', 'challans',
  'liabilityledger', 'cashledger', 'creditledgertxn', 'gstr3b_pull', 'gstr9_pull', 'gstr9_8a_pull', 'gstr1_pull',
  'gstr1_json_pull', 'gstr1_full_pull', 'gstr2a_pull', 'gstr2b_pull', 'gstr2a2b_pull', 'revrclm_pull', 'rcmliab_pull',
  'einvoice_year_pull', 'annual_status_pull', 'annual_pdf_pull', 'gstr1a_pull',
  'ims_pull', 'tdstcs_pull', 'liability2_pull', 'blockedcredit_pull',
]);
// Modes that read a period: a queued job of one of these needs its months.
const PULL_QUEUE_NEEDS_PERIODS = new Set([
  'liabilityledger', 'cashledger', 'creditledgertxn', 'gstr3b_pull', 'gstr9_pull', 'gstr9_8a_pull', 'gstr1_pull',
  'gstr1_json_pull', 'gstr1_full_pull', 'gstr2a_pull', 'gstr2b_pull', 'gstr2a2b_pull', 'revrclm_pull', 'rcmliab_pull',
  'einvoice_year_pull', 'annual_status_pull', 'annual_pdf_pull', 'gstr1a_pull',
  'ims_pull', 'tdstcs_pull', 'liability2_pull', 'blockedcredit_pull',
]);
// 0.20.2: the GSTR-9 / 9C filed status reads a FY by its closing March (03/YYYY).
const ANNUAL_PERIOD_RE = /^03\/\d{4}$/;
// The first job may carry a queue when it ends through the same doors.
const PULL_QUEUE_FIRST = new Set([...PULL_QUEUE_MODES, 'gstin_search']);
const PULL_PERIOD_RE = /^(0[1-9]|1[0-2])\/\d{4}$/;
const PULL_CLIENT_ID_RE = /^[0-9A-Za-z_-]{1,64}$/;
const PULL_QUEUE_LOGGED_IN_URL = 'https://services.gst.gov.in/services/auth/fowelcome';
const PULL_QUEUE_LOGOUT_URL = 'https://services.gst.gov.in/services/logout';
const pqClip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n || 300);
const pqLabel = (label, mode, periods) => pqClip(label, 200)
  || (mode + (periods && periods.filter(Boolean).length ? ' ' + periods.filter(Boolean).join(', ') : '')).slice(0, 200);
const pqWant = (w) => (w && typeof w === 'object' && !Array.isArray(w)) ? w : null;
// The queue as the job keeps it: every entry checked as startSectionPull
// checks its own input; one that is not a job it can run is left out with why.
async function pullQueueBuild(info, first, firstPeriods) {
  const items = [{
    index: 0, clientId: first.id, mode: info.mode, label: pqLabel(info.label, info.mode, firstPeriods), state: 'started',
  }];
  const dropped = [];
  const raw = info.queue.slice(0, 200);
  const clients = new Map([[first.id, first]]);
  if (!PULL_QUEUE_FIRST.has(info.mode)) {
    for (const e of raw) {
      dropped.push({ index: null, label: pqLabel(e && e.label, (e && typeof e.mode === 'string' && e.mode) || '?', null), mode: (e && typeof e.mode === 'string') ? e.mode : null,
        clientId: null, state: 'not_run', note: 'Not run: the extension cannot queue jobs after a ' + info.mode + ' pull. Pull again for it.' });
    }
    return { id: crypto.randomUUID(), cur: 0, items, dropped, refused: [], retry: false };
  }
  for (let i = 0; i < raw.length; i++) {
    const e = raw[i];
    const ok = e && typeof e === 'object' && !Array.isArray(e);
    const mode = ok && typeof e.mode === 'string' ? e.mode : '';
    const label = pqLabel(ok ? e.label : null, mode || ('job ' + (i + 2)), ok && Array.isArray(e.period_months) ? e.period_months.map(String) : null);
    const cid = ok && e.clientId != null && e.clientId !== '' ? String(e.clientId) : first.id;
    const drop = (why) => dropped.push({ index: null, label, mode: mode || null, clientId: PULL_CLIENT_ID_RE.test(cid) ? cid : null, state: 'not_run', note: 'Not run: ' + why });
    if (!ok) { drop('not a job the extension can read.'); continue; }
    if (items.length - 1 >= PULL_QUEUE_MAX) { drop('more than ' + PULL_QUEUE_MAX + ' jobs in one Pull; pull again for the rest.'); continue; }
    if (!PULL_QUEUE_MODES.has(mode)) { drop('the extension cannot queue a "' + pqClip(mode, 40) + '" pull; pull it on its own.'); continue; }
    if (e.period_months != null && !Array.isArray(e.period_months)) { drop('its months are not a list.'); continue; }
    const periods = (e.period_months || []).map((p) => String(p == null ? '' : p).trim());
    if (periods.length > 120) { drop('too many months (' + periods.length + ').'); continue; }
    if (periods.some((p) => !PULL_PERIOD_RE.test(p))) { drop('a month is not MM/YYYY.'); continue; }
    if (PULL_QUEUE_NEEDS_PERIODS.has(mode) && !periods.length) { drop('no month to pull.'); continue; }
    if ((mode === 'annual_status_pull' || mode === 'annual_pdf_pull') && periods.some((p) => !ANNUAL_PERIOD_RE.test(p))) { drop('a year is not 03/YYYY (the FY\'s closing March).'); continue; }
    if (!PULL_CLIENT_ID_RE.test(cid)) { drop('its client id is not valid.'); continue; }
    if (e.want != null && !pqWant(e.want)) { drop('its want is not an object.'); continue; }
    let c = clients.get(cid);
    if (c === undefined) {
      try { c = await API.getClient(cid); } catch (err) { c = null; }
      clients.set(cid, c);
    }
    if (!c || !c.gst_user_id) { drop((c && c.name ? c.name + ' has' : 'this client has') + ' no saved GST credentials.'); continue; }
    items.push({
      index: items.length, clientId: c.id, mode, label, state: 'pending', periods: [...new Set(periods)],
      want: pqWant(e.want),
      creds: { user: c.gst_user_id, name: c.name, gstin: c.gstin, selectedReturns: c.selected_returns || [] },
    });
  }
  // 0.21.17: info.retry (the one Pull for 9/9C): a job that failed is tried once more after the others.
  // The first job keeps what its second try needs.
  if (info.retry === true) {
    Object.assign(items[0], {
      periods: [...new Set((firstPeriods || []).map((p) => String(p || '').trim()).filter((p) => PULL_PERIOD_RE.test(p)))], want: pqWant(info.want),
      creds: { user: first.gst_user_id, name: first.name, gstin: first.gstin, selectedReturns: first.selected_returns || [] },
    });
  }
  return { id: crypto.randomUUID(), cur: 0, items, dropped, refused: [], retry: info.retry === true };
}
const pqPublic = (it) => ({ index: it.index, label: it.label, mode: it.mode, clientId: it.clientId || null, state: it.state === 'started' ? 'failed' : it.state, ...(it.note ? { note: it.note } : {}) });
let pqSeq = 0;
// One job started or ended: { index, total, label, mode, state, note? } (appbridge drops at / seq).
async function pullQueueEmit(q, it) {
  try {
    await chrome.storage.local.set({ gstk_pull_queue_progress: {
      index: it.index, total: q.items.length, label: it.label, mode: it.mode, state: it.state,
      ...(it.note ? { note: it.note } : {}), at: Date.now(), seq: ++pqSeq,
    } });
  } catch (e) { /* the done message still lists it */ }
}
async function pullQueuePublishDone(q) {
  try {
    await chrome.storage.local.set({ gstk_pull_queue_done: {
      results: [...q.items.map(pqPublic), ...(q.dropped || []).map(pqPublic)], at: Date.now(), seq: ++pqSeq,
    } });
  } catch (e) { /* nothing more to tell */ }
}
// The Pull is over before its end (stopped): the running job failed with
// why, every job not started is not run, and the app hears the whole Pull.
// The caller removes the job.
async function pullQueueEnd(job, why) {
  const q = job && job.pullQueue;
  if (!q || q.ended) return;
  q.ended = true;
  for (const it of q.items) {
    if (it.state === 'started') { it.state = 'failed'; it.note = pqClip('Stopped: ' + why + '.', 300); await pullQueueEmit(q, it); }
    else if (it.state === 'pending') { it.state = 'not_run'; it.note = pqClip('Not run: ' + why + '.', 300); await pullQueueEmit(q, it); }
  }
  await pullQueuePublishDone(q);
}
// Inside the job slot. info: { queueId, outcome: 'done' | 'failed' | 'stopped',
// note, refusedClientIds }. Answers { next: { url, sameClient, index, label } }
// when the next job is stored (the tab goes to url), { next: null } when the
// Pull is over (the job is removed), or { gone: true } when the stored job is
// no longer this Pull (nothing is touched).
async function pullQueueNext(info) {
  const { gstk_active_job: cur } = await chrome.storage.local.get('gstk_active_job');
  if (!cur || !cur.pullQueue || cur.pullQueue.id !== info.queueId) return { gone: true, next: null };
  const q = cur.pullQueue;
  if (info.outcome === 'stopped') {
    await pullQueueEnd(cur, pqClip(info.note || 'the pull was stopped', 240));
    await chrome.storage.local.remove('gstk_active_job');
    return { next: null };
  }
  const it = q.items[q.cur];
  if (it && it.state === 'started') {
    it.state = info.outcome === 'failed' ? 'failed' : 'done';
    if (info.note) it.note = pqClip(info.note, 300);
    else if (it.retried) delete it.note;
    // 0.21.17: the months that failed: the second try asks those alone.
    if (it.state === 'failed') it.failPeriods = (Array.isArray(info.failPeriods) ? info.failPeriods : []).map(String).filter((p) => (it.periods || []).includes(p));
    await pullQueueEmit(q, it);
  }
  for (const id of Array.isArray(info.refusedClientIds) ? info.refusedClientIds : []) {
    if (typeof id === 'string' && !q.refused.includes(id)) q.refused.push(id);
  }
  let nx = null;
  for (let i = q.cur + 1; i < q.items.length; i++) {
    const n = q.items[i];
    if (n.state !== 'pending') continue;
    if (q.refused.includes(n.clientId)) {
      n.state = 'not_run';
      n.note = 'Not run: the portal refused this client\'s login earlier in this Pull.';
      await pullQueueEmit(q, n);
      continue;
    }
    nx = n;
    q.cur = i;
    break;
  }
  // 0.21.17: everything was asked once: a job that failed is tried once more.
  if (!nx && q.retry) {
    const i = q.items.findIndex((n) => n.state === 'failed' && !n.retried && n.creds && !q.refused.includes(n.clientId));
    if (i >= 0) {
      nx = q.items[i];
      nx.retried = true;
      if (nx.failPeriods && nx.failPeriods.length) nx.periods = nx.failPeriods;
      q.cur = i;
    }
  }
  if (!nx) {
    q.cur = q.items.length;
    q.ended = true;
    await pullQueuePublishDone(q);
    await chrome.storage.local.remove('gstk_active_job');
    return { next: null };
  }
  // A queued Pull's job is one client (advance() may have moved idx past it).
  const cl = Array.isArray(cur.clients) ? cur.clients : [];
  const prev = cl[Math.min(cur.idx || 0, Math.max(cl.length - 1, 0))] || {};
  const sameClient = nx.clientId === prev.clientId;
  const periods = nx.periods && nx.periods.length ? nx.periods : [''];
  nx.state = 'started';
  // A fresh job, as startSectionPull builds it, in the same tab.
  const job = {
    mode: nx.mode, period: periods[0], periods, periodIdx: 0, idx: 0,
    // The same client: the login step finds the session still logged in (and
    // checks whose it is) and goes straight to the mode's page; another
    // client: logged out first, then its own login.
    step: sameClient ? 'login' : 'logout',
    startedAt: Date.now(), lastActivityAt: Date.now(), actorId: cur.actorId || null, tabId: cur.tabId,
    clients: [{ clientId: nx.clientId, creds: nx.creds }],
    want: nx.want || null,
    ...(nx.mode === 'einvoice_year_pull' ? { einvYear: { outcomes: [] } } : {}),
    pullQueue: q,
  };
  await chrome.storage.local.set({ gstk_active_job: job });
  await pullQueueEmit(q, nx);
  return { next: { url: sameClient ? PULL_QUEUE_LOGGED_IN_URL : PULL_QUEUE_LOGOUT_URL, sameClient, index: nx.index, label: nx.label, total: q.items.length } };
}

// The REST path needs the bookkeeping columns the RPC sets on the server.
const legacyRows = (rows, extra) => rows.map((r) => ({ ...r, ...extra }));
const LEGACY_REPLACE = {
  notices: (clientId, rows, pullTs, opts) => API.replaceNotices(clientId,
    legacyRows(rows, { client_id: clientId, source: 'notices', pulled_at: pullTs, last_seen_at: pullTs, deleted_at: null }), pullTs, opts),
  refunds: (clientId, rows, pullTs, opts) => API.replaceRefundApplications(clientId,
    legacyRows(rows, { client_id: clientId, pulled_at: pullTs, last_seen_at: pullTs, deleted_at: null }), pullTs, opts),
  drc03: (clientId, rows, pullTs, opts) => API.replaceDrc03Filings(clientId,
    legacyRows(rows, { client_id: clientId, pulled_at: pullTs, last_seen_at: pullTs, deleted_at: null }), pullTs, opts),
  case_folder: (clientId, rows, pullTs, opts, scope) => API.replaceCaseFolderItems(clientId, scope,
    legacyRows(rows, { client_id: clientId, case_id: scope, pulled_at: pullTs, last_seen_at: pullTs, deleted_at: null }), pullTs, opts),
};

// 0.8.1: refused portal passwords (API.pwRefusal*). Keyed by client id; each
// entry holds a fingerprint of the refused user ID + password, never either.
const PW_REFUSED_KEY = 'gstk_pw_refused';
const PW_SALT_KEY = 'gstk_pw_salt';
async function pwRefusals() {
  try { return (await chrome.storage.local.get(PW_REFUSED_KEY))[PW_REFUSED_KEY] || {}; } catch (e) { return {}; }
}
async function pwSalt() {
  const got = (await chrome.storage.local.get(PW_SALT_KEY))[PW_SALT_KEY];
  if (got) return got;
  const salt = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  await chrome.storage.local.set({ [PW_SALT_KEY]: salt });
  return salt;
}
async function pwFingerprint(user, pass) {
  const data = new TextEncoder().encode(await pwSalt() + '\n' + String(user || '').trim().toLowerCase() + '\n' + String(pass == null ? '' : pass));
  const buf = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// 0.21.6: the modes a queued portal job (portal_jobs, run by runner.js in this
// Chrome or by the office agent through startAgentJob) may run: exactly what
// autopilot_enqueue writes (20261007120000_autopilot_queue.sql: 'notices_bundle'
// for PULL_NOTICES_BUNDLE, 'login' for LOGIN_TEST, autopilot_report_modes() for
// FETCH_REPORT). A job naming any other mode is not run.
const QUEUE_MODES = new Set([
  'login', 'notices_bundle', 'notices', 'refunds', 'refund_docs', 'drc03', 'taxpayerprofile', 'challans',
  'gstr3b_pull', 'gstr1_pull', 'gstr1_json_pull', 'gstr2a_pull', 'gstr2b_pull', 'gstr9_pull',
  'liabilityledger', 'cashledger', 'creditledgertxn', 'revrclm_pull', 'rcmliab_pull',
]);

const API = {
  // 0.8.2: portal_login_issue too (a client the portal refused is skipped); a
  // database without that column is read as before.
  getClients: () => sel('clients?select=id,name,gstin,gst_user_id,selected_returns,notices_sync_excluded,inactive_at_hand,portal_login_issue&order=name')
    .catch(() => sel('clients?select=id,name,gstin,gst_user_id,selected_returns,notices_sync_excluded,inactive_at_hand&order=name')),
  getClient: (id) => sel(`clients?id=eq.${id}&select=id,name,gstin,gst_user_id,selected_returns,portal_login_issue,portal_login_issue_message,portal_login_issue_at&limit=1`)
    .catch(() => sel(`clients?id=eq.${id}&select=id,name,gstin,gst_user_id,selected_returns&limit=1`)).then((a) => a[0] || null),
  loginIssueSet: async (clientId, reason, message) => {
    try { return await rpc('client_login_issue_set', { p_client_id: clientId, p_reason: reason || null, p_message: message ? String(message).slice(0, 500) : null }); }
    catch (e) { return null; } // a database without migration 20261010100000
  },
  // 0.16.0: a reco pull is saved through reco_record_pull (migration
  // 20261021120000), the one way in for portal figures from 06/2026: the
  // database stamps when and who (the app user who asked, from the page's
  // message; the popup's full sync has none and does not save the recos),
  // keeps an override made against the same figure and closes an open
  // manual allowance. A direct table write is refused there.
  // reco: 'suspended' (reversal ledger) or 'receivable' (credit ledger);
  // opening / utilised / drc: { igst, cgst, sgst }; utilised null when no
  // ledger row was read.
  // noRows: the month's statement loaded with no balance row (the portal
  // says it is empty); saved as 0 and marked so. The database refuses a pull
  // without a staff actorId.
  recordRecoPull: ({ reco, clientId, period, actorId, opening, utilised, drc, noRows }) => rpc('reco_record_pull', {
    p_actor_id: actorId || null, p_reco: reco, p_client_id: clientId, p_period: period,
    p_opening: opening || null, p_utilised: utilised || null, p_drc: drc || null, p_ext_version: EXT_VERSION,
    p_no_rows: !!noRows,
  }),
  // 0.21.8: a reco pull that saved nothing says why (reco_pull_failed, a
  // 'pull_failed' line in reco_opening_log the reco page shows).
  recordRecoPullFailed: ({ reco, clientId, period, actorId, reason, page }) => rpc('reco_pull_failed', {
    p_actor_id: actorId || null, p_reco: reco, p_client_id: clientId, p_period: period,
    p_reason: String(reason || '').slice(0, 500), p_page: page ? String(page).slice(0, 600) : null, p_ext_version: EXT_VERSION,
  }),
  // 0.16.0: the GSTR-3B push gate (gstr3b_push_gate), the same function the
  // app's GSTR-3B page asks. Returns { ok, reasons: [{ code, message }], ... }.
  gstr3bPushGate: (clientId, period) => rpc('gstr3b_push_gate', { p_client_id: clientId, p_period: period }),
  replaceTwob: async (clientId, period, rows) => {
    await del('twob_import_docs', `client_id=eq.${clientId}&period_month=eq.${enc(period)}`);
    return rows.length ? post('twob_import_docs', rows) : true;
  },

  // Persist the full credit-ledger transaction rows a 'ledger' pull already
  // scrapes (readLedgerRows() in content.js) but previously only used to
  // derive ITC-utilised/DRC-03 totals for GST Receivable Reco, discarding
  // the individual rows afterward. Feeds the "Credit Ledger" (full detail)
  // report. Replaced per client+period by pullReplace above.
  recordPullFailure: (area, clientId, period, reason) => pullReplace(area, clientId, period, null, String(reason || 'the pull failed')),
  // Refunds and DRC-03 are saved by the notices door; here only their try is
  // recorded, with how many rows the portal listed.
  recordPullDone: (area, clientId, period, count) => pullReplace(area, clientId, period, Array.from({ length: Number(count) || 0 }, () => ({}))),
  replaceCreditLedgerTxns: (clientId, period, rows) => pullReplace('credit_ledger', clientId, period, rows),

  // Electronic Liability Register (Part-I, return-related) and Electronic Cash
  // Ledger — replaced the same way as the credit ledger, fed by the
  // 'liabilityledger'/'cashledger' job steps in content.js (direct fetch of
  // the portal's own JSON APIs, not DOM scraping).
  replaceLiabilityLedgerEntries: (clientId, period, rows) => pullReplace('liability_ledger', clientId, period, rows),
  replaceCashLedgerEntries: (clientId, period, rows) => pullReplace('cash_ledger', clientId, period, rows),

  // View Notices and Orders — upsert on (client_id, source, portal_key).
  // Staff workflow columns (staff_status, priority, reply_*, etc.) are NOT
  // in the request body so PostgREST's merge-duplicates preserves them.
  // Rows the portal no longer returns are soft-deleted (deleted_at set)
  // rather than hard-deleted, so staff notes survive even if the portal
  // drops a notice temporarily.
  replaceNotices: async (clientId, rows, pullTs, opts) => {
    const batch = dedupeRows(rows, ['client_id', 'source', 'portal_key']);
    if (batch.length > 0) {
      await upsert('gst_notices', 'client_id,source,portal_key', batch);
    }
    // Manual notices (portal_key 'manual:…') are never marked missing: the
    // portal never returns them. A DB trigger enforces the same rule for
    // older extension copies.
    return guardedSoftDelete('gst_notices', `client_id=eq.${clientId}&source=eq.notices&portal_key=not.like.manual:*`, batch, pullTs, opts);
  },

  // Refund applications — upsert on (client_id, portal_key).
  replaceRefundApplications: async (clientId, rows, pullTs, opts) => {
    const batch = dedupeRows(rows, ['client_id', 'portal_key']);
    if (batch.length > 0) {
      await upsert('gst_refund_applications', 'client_id,portal_key', batch);
    }
    return guardedSoftDelete('gst_refund_applications', `client_id=eq.${clientId}`, batch, pullTs, opts);
  },

  // Best-effort document capture (application/query-memo/order PDFs) writes
  // here separately from the base scrape above, keyed by client+ARN rather
  // than needing the row's own id back from the insert (which the app skips
  // via Prefer: return=minimal). A missing target row or a not-yet-migrated
  // document column both fail this PATCH harmlessly — the caller in
  // content.js already treats it as non-fatal — without touching the
  // financial data replaceRefundApplications already saved.
  patchRefundDocument: async (clientId, arn, patchObj) =>
    patch(`gst_refund_applications?client_id=eq.${clientId}&arn=eq.${enc(arn)}`, patchObj),

  // 0.8.0 — one notice's own columns, separately from the notices upsert.
  // Two things need this. The DIN: this extension cannot migrate the
  // database, and an unknown column anywhere in the upsert body would fail
  // the whole client's notices save, so the DIN goes in a PATCH of its own
  // that fails harmlessly on a database without the column — the same
  // reasoning patchRefundDocument above is built on. And a refund notice's
  // PDF and reply date: those live in the refund case's folder, which the
  // refunds step reads after the notices are already saved, so patching is
  // the only way to get them onto the notice in the same run.
  // Manual rows (portal_key 'manual:…') are never touched: they are the
  // firm's own, and the portal has nothing to say about them.
  // 0.8.0: this client's portal notices that are still missing a PDF, a reply
  // date or an officer. Read once by the refunds step so its link pass patches
  // only what is actually missing, and never a notice the firm entered itself.
  noticesNeedingDetail: async (clientId) => {
    try {
      const rows = await sel(`gst_notices?client_id=eq.${clientId}&source=eq.notices&deleted_at=is.null`
        + '&or=(pdf_url.is.null,due_date.is.null,issued_by.is.null)'
        + '&reference_number=not.is.null'
        + '&select=portal_key,reference_number,pdf_url,due_date,issued_by&limit=2000');
      // The firm's own rows are filtered here rather than in the query: a
      // `not.like.manual:*` filter whose value carries a colon is the kind of
      // thing PostgREST answers with a 400, and this reader swallows its own
      // errors, so a filter that failed would silently return nothing at all.
      return (rows || []).filter((r) => String(r.portal_key || '').indexOf('manual:') !== 0);
    } catch (e) { return []; }
  },

  patchNoticeFields: async (clientId, portalKey, patchObj) => {
    const key = String(portalKey || '');
    if (!key || key.indexOf('manual:') === 0) return false;
    if (!patchObj || !Object.keys(patchObj).length) return false;
    await patch(`gst_notices?client_id=eq.${clientId}&source=eq.notices&portal_key=eq.${enc(key)}`, patchObj);
    return true;
  },

  // DRC-03 voluntary payments — upsert on (client_id, portal_key).
  replaceDrc03Filings: async (clientId, rows, pullTs, opts) => {
    const batch = dedupeRows(rows, ['client_id', 'portal_key']);
    if (batch.length > 0) {
      await upsert('gst_drc03_filings', 'client_id,portal_key', batch);
    }
    return guardedSoftDelete('gst_drc03_filings', `client_id=eq.${clientId}`, batch, pullTs, opts);
  },

  // Taxpayer profile — one row per client (client_id UNIQUE), so this is a
  // true upsert rather than delete-then-insert: a failed re-pull leaves
  // whatever the last successful pull wrote untouched instead of blanking
  // it, unlike the list tables above.
  // One row per Sync All attempt (success or failed) — see db.js's
  // logClientSync doc comment for the guard that keeps this scoped to the
  // 'notices' Sync All job only.
  logClientSync: (clientId, action, status, message) =>
    post('client_sync_log', [{ client_id: clientId, action, status, message: message || null }]),

  // 0.21.13: a login that worked, written only where the client's last login on
  // record failed (client_sync_status then read "failed" for good).
  loginOk: async (clientId, runId) => {
    const rows = await sel(`client_sync_status?client_id=eq.${enc(clientId)}&step=eq.login&select=last_status&limit=1`);
    if (!rows[0] || rows[0].last_status !== 'failed') return false;
    await API.logStep(runId || null, clientId, 'login', 'ok', null, 'Logged in to the GST portal.');
    await API.logClientSync(clientId, 'login_failed', 'success', 'Logged in to the GST portal.');
    return true;
  },

  // Case folder items — upsert on (client_id, case_id, portal_key).
  replaceCaseFolderItems: async (clientId, caseId, rows, pullTs, opts) => {
    const batch = dedupeRows(rows, ['client_id', 'case_id', 'portal_key']);
    if (batch.length > 0) {
      await upsert('gst_case_folder_items', 'client_id,case_id,portal_key', batch);
    }
    return guardedSoftDelete('gst_case_folder_items', `client_id=eq.${clientId}&case_id=eq.${enc(caseId)}`, batch, pullTs, opts);
  },

  // Closing sweep (public.notices_sweep): fills case due dates from the case
  // folder and auto-closes untriaged rows by rule, for this one client.
  runSweep: async (clientId) => {
    const r = await fetch(base + 'rpc/notices_sweep', { method: 'POST', headers: await hdrs(), body: JSON.stringify({ p_client_id: clientId }) });
    if (!r.ok) throw new Error('RPC notices_sweep -> ' + r.status + ' ' + (await r.text()).slice(0, 120));
    return r.json();
  },

  // { status, new, changed, unchanged, removed, held, held_reason } — see sync_ingest.
  ingest: async (clientId, runId, step, rows, opts, scope) => {
    const complete = !opts || opts.complete !== false;
    try {
      return await rpc('sync_ingest', {
        p_client_id: clientId, p_run_id: runId || null, p_step: step, p_rows: rows || [],
        p_ext_version: EXT_VERSION, p_complete: complete, p_scope: scope || null,
      });
    } catch (e) {
      if (!isMissingRpc(e)) throw e;
      const pullTs = new Date().toISOString();
      const res = await LEGACY_REPLACE[step](clientId, rows || [], pullTs, opts, scope);
      if (step === 'notices' || step === 'drc03') { try { await API.runSweep(clientId); } catch (e2) { /* nightly sweep */ } }
      return { status: res && res.held ? 'held' : 'ok', held_reason: res && res.held, legacy: true };
    }
  },
  runStart: async (mode, clientsTotal) => {
    try { return await rpc('sync_run_start', { p_mode: mode, p_clients_total: clientsTotal, p_ext_version: EXT_VERSION, p_machine: null }); }
    catch (e) { return null; } // ledger is diagnostic; a sync never waits on it
  },
  runFinish: async (runId, status, note) => {
    if (!runId) return null;
    try { return await rpc('sync_run_finish', { p_run_id: runId, p_status: status || 'done', p_note: note || null }); }
    catch (e) { return null; }
  },
  logStep: async (runId, clientId, step, status, reasonClass, message) => {
    try {
      return await rpc('sync_log_step', {
        p_run_id: runId || null, p_client_id: clientId, p_step: step, p_status: status,
        p_reason_class: reasonClass || null, p_message: message || null, p_ext_version: EXT_VERSION,
      });
    } catch (e) { return null; }
  },
  // 0.6.0: applications on the portal and kept notice detail (GSTR-3A). Both
  // are no-ops on a database without migration 20261007122000.
  ingestApplications: async (clientId, runId, rows, caseTypes, complete) => {
    try {
      return await rpc('sync_ingest_applications', {
        p_client_id: clientId, p_run_id: runId || null, p_rows: rows || [], p_case_types: caseTypes || [],
        p_ext_version: EXT_VERSION, p_complete: complete !== false,
      });
    } catch (e) {
      if (isMissingRpc(e)) return { status: 'skipped', reason: 'database not updated' };
      throw e;
    }
  },
  noticeDetails: async (clientId, rows) => {
    if (!rows || !rows.length) return 0;
    try { return await rpc('sync_notice_details', { p_client_id: clientId, p_rows: rows }); }
    catch (e) { if (isMissingRpc(e)) return 0; throw e; }
  },

  // Portal Autopilot (agent/, 0.6.0): the office agent starts one client's job
  // here, in its own browser, exactly as a person's Sync does — same steps,
  // same ingest. job.agent marks it: the CAPTCHA goes to the app's CAPTCHA
  // wall (no desktop notice), the login wait has no 60-second give-up and the
  // watchdog leaves it to the agent, and the run belongs to the queue, so this
  // worker never finishes it.
  startAgentJob: async (info) => {
    const mode = info.mode || 'notices_bundle';
    if (!QUEUE_MODES.has(mode)) throw new Error('This extension does not run a queued job of mode "' + String(mode).slice(0, 40) + '".');
    const c = await API.getClient(info.clientId);
    if (!c || !c.gst_user_id) throw new Error('This client has no saved GST credentials.');
    const periods = Array.isArray(info.periods) && info.periods.length ? info.periods : [''];
    const job = {
      mode, period: periods[0], periods, periodIdx: 0, idx: 0, step: 'login',
      startedAt: Date.now(), lastActivityAt: Date.now(), runId: info.runId || null,
      logSync: mode === 'notices' || mode === 'notices_bundle',
      agent: { jobId: info.jobId || null },
      // 0.17.0: the person who queued the job (portal_jobs.requested_by), for the change log; none for a scheduled one.
      actorId: info.actorId || null,
      clients: [{ clientId: c.id, creds: { user: c.gst_user_id, name: c.name, gstin: c.gstin, selectedReturns: c.selected_returns || [] } }],
    };
    // The job is stored before the tab loads the portal, so the first page
    // already finds it (a fast page could otherwise run ahead of the store).
    const tab = await chrome.tabs.create({ url: 'about:blank' });
    job.tabId = tab.id;
    await setActiveJob(job);
    armWatchdog();
    await chrome.tabs.update(tab.id, { url: info.startUrl || 'https://services.gst.gov.in/services/login' });
    return { started: true, tabId: tab.id, client: c.name, version: EXT_VERSION };
  },
  // What the agent watches: null once the job is over.
  agentJobState: async () => {
    const { gstk_active_job: job } = await chrome.storage.local.get('gstk_active_job');
    if (!job) return null;
    return {
      step: job.step, mode: job.mode, periodIdx: job.periodIdx || 0, periods: (job.periods || []).length,
      captchaRetry: job.captchaRetry || 0, retries: job.retries || 0, lastActivityAt: job.lastActivityAt || null,
      tabId: job.tabId, jobId: job.agent ? job.agent.jobId : null,
    };
  },
  agentClearJob: async () => { await chrome.storage.local.remove('gstk_active_job'); return true; },
  // The popup's ledger pull opens its own tab and hands the job here, so it
  // takes the job slot like every other start (0.7.0).
  putActiveJob: async (job) => { await setActiveJob(job); return true; },

  // What is already stored for a client, so a run skips PDFs and attachments it
  // already has and fetches case folders only for new / open cases.
  knownDocs: async (clientId) => {
    // 0.10.0: seen = every notice already stored, with its portal status, so a
    // run fetches only what is fresh (a new notice, or one whose status moved).
    const out = { noticePdf: {}, openCases: [], knownCases: [], itemDocs: {}, drc03Pdf: {}, refundDocs: {}, seen: {} };
    try {
      const notices = await sel(`gst_notices?client_id=eq.${clientId}&source=eq.notices&deleted_at=is.null&select=portal_key,pdf_url,case_id,staff_status,status`);
      const closedRe = /^(closed|withdrawn|dropped|disposed|deleted|adjudged)/i;
      for (const n of notices) {
        out.seen[n.portal_key] = n.status || '';
        if (n.pdf_url) out.noticePdf[n.portal_key] = n.pdf_url;
        if (n.case_id) {
          out.knownCases.push(n.case_id);
          if (!closedRe.test((n.staff_status || '').trim())) out.openCases.push(n.case_id);
        }
      }
      const items = await sel(`gst_case_folder_items?client_id=eq.${clientId}&deleted_at=is.null&select=case_id,portal_key,attachments`);
      for (const it of items) out.itemDocs[it.case_id + '|' + it.portal_key] = Array.isArray(it.attachments) ? it.attachments : [];
      const drc = await sel(`gst_drc03_filings?client_id=eq.${clientId}&deleted_at=is.null&select=arn,pdf_url`);
      for (const d of drc) if (d.arn && d.pdf_url) out.drc03Pdf[d.arn] = d.pdf_url;
      // 0.7.1: refund documents already saved, per ARN ({tab, label, url}).
      const rf = await sel(`gst_refund_applications?client_id=eq.${clientId}&deleted_at=is.null&arn=not.is.null&select=arn,documents`);
      for (const r of rf) if (r.arn && Array.isArray(r.documents) && r.documents.length) out.refundDocs[r.arn] = r.documents;
    } catch (e) { /* best-effort: an empty map just means "fetch everything" */ }
    return out;
  },
  // Sync All order: open notices due within 7 days (or overdue) first, then
  // never-synced, then the stalest (public.sync_queue). Null when unavailable.
  syncQueue: async (clientIds) => {
    try { return await rpc('sync_queue', { p_client_ids: clientIds && clientIds.length ? clientIds : null }); }
    catch (e) { return null; }
  },
  // Desktop notice that a CAPTCHA is waiting (the sync tab may be behind other windows).
  notifyCaptcha: async (clientName, progress) => {
    if (!chrome.notifications) return false;
    chrome.notifications.create('gstk-captcha', {
      type: 'basic', iconUrl: 'icon128.png', priority: 2, requireInteraction: true,
      title: 'GST Keeper: CAPTCHA waiting',
      message: 'Type the CAPTCHA for ' + (clientName || 'the next client') + (progress || '') + ' to continue the sync.',
    });
    return true;
  },
  clearCaptchaNotice: async () => { if (chrome.notifications) chrome.notifications.clear('gstk-captcha'); return true; },

  // The portal password is fetched only at the moment the login form is
  // filled, never stored with the job in chrome.storage.
  // 0.21.0: the passwords left clients.gst_password (the public key could read
  // them) for a private table; this Chrome reads them with its own device key,
  // given by GST Keeper when a staff member signs in to the app in this Chrome
  // (appbridge.js, __gstkPairDevice). A database from before that change still
  // has the column, which was read as before until 0.21.6.
  // 0.21.6: never read from clients.gst_password (a trigger keeps it NULL since
  // 20261206120000); a database without extension_portal_password is told so.
  getPortalPassword: async (clientId) => {
    const { gstk_device_key: key } = await chrome.storage.local.get('gstk_device_key');
    try {
      const v = await rpc('extension_portal_password', { p_device_key: key || '', p_client_id: clientId });
      return v || null;
    } catch (e) {
      if (isMissingRpc(e)) {
        throw new Error('GST Keeper\'s database cannot give this Chrome the saved password (extension_portal_password, migration 20261206120000, is missing).');
      }
      // A revoked or unknown key: forget it, so the app pairs this Chrome again at its next sign-in.
      if (e && (e.status === 401 || e.status === 403)) {
        await chrome.storage.local.remove('gstk_device_key');
        throw new Error(NOT_PAIRED);
      }
      // 0.21.1: anything else (no network, the database down) is not a pairing problem.
      throw new Error('GST Keeper did not answer when asked for the saved password (' + String((e && e.message) || e).slice(0, 120) + '). Try again.');
    }
  },

  // 0.21.1: asked before a job that logs a client in opens the portal, so a
  // Chrome that cannot read the saved passwords is told at the button, in
  // GST Keeper, and not on the portal's login page as "No saved password".
  // A Chrome holding a key passes (a revoked one is found at the login);
  // without one, a database from before 0.21.0 (no extension_portal_password)
  // passes too, and the login says what is missing (0.21.6: the old column is
  // no longer read).
  checkPaired: async () => {
    const { gstk_device_key: key } = await chrome.storage.local.get('gstk_device_key');
    if (typeof key === 'string' && key.length >= 32) return true;
    try {
      await rpc('extension_portal_password', { p_device_key: '', p_client_id: '00000000-0000-0000-0000-000000000000' });
    } catch (e) {
      if (e && e.status === 404) return true;
      if (e && (e.status === 401 || e.status === 403)) throw new Error(NOT_PAIRED);
      return true; // the network: the login itself will say what is wrong
    }
    return true;
  },

  // 0.8.1 — a password the portal refused is never offered again. A bulk or
  // scheduled sync skips that client at once, logged as a failed login, and
  // moves to the next one, until the user ID or password saved in GST Keeper
  // changes (or someone logs that client in once by hand). Retrying a wrong
  // password achieves nothing and, a few tries in, the portal locks the
  // client's account. Only a salted SHA-256 fingerprint of the refused user ID
  // and password is kept, in this Chrome's own storage; never the password.
  // `pass` is the one the login form was filled with; the runner, which has
  // none, leaves it out and the saved one is read.
  pwRefusalCheck: async (clientId, user, pass) => {
    const all = await pwRefusals();
    const m = all[clientId];
    if (!m) return null;
    if (pass == null) pass = await API.getPortalPassword(clientId);
    if (m.fp === await pwFingerprint(user, pass)) return { at: m.at, reason: m.reason, message: m.message };
    // Changed in GST Keeper since it was refused: the new one is tried.
    delete all[clientId];
    await chrome.storage.local.set({ [PW_REFUSED_KEY]: all });
    return null;
  },
  pwRefusalMark: async (clientId, user, pass, info) => {
    const all = await pwRefusals();
    all[clientId] = {
      fp: await pwFingerprint(user, pass), at: new Date().toISOString(),
      reason: String((info && info.reason) || 'wrong_password'), message: String((info && info.message) || '').slice(0, 300),
      name: String((info && info.name) || '').slice(0, 120),
    };
    await chrome.storage.local.set({ [PW_REFUSED_KEY]: all });
    return true;
  },
  pwRefusalClear: async (clientId) => {
    const all = await pwRefusals();
    if (!all[clientId]) return false;
    delete all[clientId];
    await chrome.storage.local.set({ [PW_REFUSED_KEY]: all });
    return true;
  },
  // Every client whose saved password is waiting to be changed (name, when, why).
  pwRefusalList: async () => Object.entries(await pwRefusals())
    .map(([clientId, m]) => ({ clientId, name: m.name || null, at: m.at, reason: m.reason, message: m.message })),

  // 0.19.0: one Search Taxpayer lookup of a vendor GSTIN (mode gstin_search),
  // one new row of vendor_gstin_lookups (history: never updated). Only the
  // table's own columns are sent; looked_up_at is the database's clock.
  saveVendorGstinLookup: async (row) => {
    const r = row || {};
    const gstin = String(r.gstin || '').trim().toUpperCase();
    if (!/^[0-9A-Z]{15}$/.test(gstin)) throw new Error('not a GSTIN: ' + String(r.gstin || '').slice(0, 20));
    if (!['ok', 'not_found', 'error'].includes(r.status)) throw new Error('unknown lookup status ' + r.status);
    const cols = ['status', 'error', 'extension_version', 'looked_up_by', 'via_client_id', 'legal_name', 'trade_name', 'reg_status',
      'reg_date', 'cancel_date', 'cancel_reason', 'taxpayer_type', 'constitution', 'state_jurisdiction', 'centre_jurisdiction',
      'address', 'nature_of_business', 'ato_slab', 'einvoice_status', 'filings', 'payload', 'run_id'];
    const out = { gstin, source: 'gst_portal_search_taxpayer' };
    for (const k of cols) if (r[k] !== undefined) out[k] = r[k];
    if (out.looked_up_by != null && !UUID_RE.test(String(out.looked_up_by))) out.looked_up_by = null;
    // 0.19.3: the run (vendor_lookup_runs) the lookup belongs to; sent only when the job carries one.
    if (out.run_id != null && !UUID_RE.test(String(out.run_id))) delete out.run_id;
    if (!out.extension_version) out.extension_version = EXT_VERSION;
    await post('vendor_gstin_lookups', [out]);
    return true;
  },

  // 0.19.3: the run ledger of the vendor GSTIN lookup (vendor_lookup_runs,
  // migration 20261128120000). The app inserts the run when Pull is clicked;
  // the extension only updates it, through the same /rest/v1 path (with
  // x-gst-source / x-gst-actor): status, stage, counts, heartbeat, the stop
  // reason and, when a page could not be read, its address and a snapshot.
  // `detail` is merged under detail.extension (the app's own detail is kept).
  updateVendorLookupRun: async (id, p) => {
    if (!UUID_RE.test(String(id || ''))) throw new Error('not a run id');
    const r = p || {};
    const out = {};
    for (const k of ['status', 'stage', 'found', 'not_found', 'failed', 'stop_reason', 'page_url', 'page_snapshot', 'heartbeat_at', 'finished_at', 'extension_version']) {
      if (r[k] !== undefined) out[k] = r[k];
    }
    if (out.status !== undefined && !['started', 'running', 'done', 'stopped', 'failed'].includes(out.status)) delete out.status;
    for (const k of ['found', 'not_found', 'failed']) if (out[k] !== undefined) out[k] = Math.max(0, Math.floor(Number(out[k]) || 0));
    if (typeof out.stop_reason === 'string') out.stop_reason = out.stop_reason.slice(0, 2000);
    if (typeof out.page_url === 'string') out.page_url = out.page_url.slice(0, 1000);
    if (typeof out.page_snapshot === 'string') out.page_snapshot = out.page_snapshot.slice(0, 42000);
    if (typeof out.stage === 'string') out.stage = out.stage.slice(0, 60);
    if (r.detail && typeof r.detail === 'object') {
      let prev = {};
      try { const rows = await sel(`vendor_lookup_runs?id=eq.${id}&select=detail&limit=1`); prev = (rows[0] && rows[0].detail) || {}; } catch (e) { prev = {}; }
      out.detail = { ...prev, extension: { ...((prev && prev.extension) || {}), ...r.detail } };
    }
    if (!Object.keys(out).length) return true;
    await patch(`vendor_lookup_runs?id=eq.${id}`, out);
    return true;
  },

  // 0.19.6: one IRP "e-Invoice Status of Taxpayer" lookup of a vendor GSTIN
  // (mode einvoice_status), one new row of vendor_einvoice_lookups (history:
  // never updated), through the same /rest/v1 path (x-gst-source / x-gst-actor).
  // Only the table's own columns are sent; looked_up_at is the database's clock.
  saveVendorEinvoiceLookup: async (row) => {
    const r = row || {};
    const gstin = String(r.gstin || '').trim().toUpperCase();
    if (!/^[0-9A-Z]{15}$/.test(gstin)) throw new Error('not a GSTIN: ' + String(r.gstin || '').slice(0, 20));
    if (!['ok', 'not_found', 'error'].includes(r.status)) throw new Error('unknown lookup status ' + r.status);
    const cols = ['status', 'error', 'extension_version', 'looked_up_by', 'via_client_id', 'run_id', 'enabled', 'enabled_on',
      'status_text', 'legal_name', 'exemption_note', 'payload'];
    const out = { gstin, source: 'irp_einvoice_status' };
    for (const k of cols) if (r[k] !== undefined) out[k] = r[k];
    for (const k of ['looked_up_by', 'via_client_id']) if (out[k] != null && !UUID_RE.test(String(out[k]))) out[k] = null;
    if (out.run_id != null && !UUID_RE.test(String(out.run_id))) delete out.run_id;
    if (out.enabled !== undefined && typeof out.enabled !== 'boolean') out.enabled = null;
    if (out.enabled_on != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(out.enabled_on))) out.enabled_on = null;
    const cut = { error: 2000, status_text: 500, legal_name: 300, exemption_note: 2000 };
    for (const [k, n] of Object.entries(cut)) if (typeof out[k] === 'string') out[k] = out[k].slice(0, n);
    if (!out.extension_version) out.extension_version = EXT_VERSION;
    await post('vendor_einvoice_lookups', [out]);
    return true;
  },

  upsertTaxpayerProfile: async (clientId, patchObj) => {
    const write = async (obj) => {
      const ex = await sel(`gst_taxpayer_profile?client_id=eq.${clientId}&select=id&limit=1`);
      if (ex[0]) return patch(`gst_taxpayer_profile?id=eq.${ex[0].id}`, obj);
      return post('gst_taxpayer_profile', [{ client_id: clientId, ...obj }]);
    };
    try { return await write(patchObj); }
    catch (e) {
      // A database without migration 20261007122000 has no status columns yet.
      const { gstin_status, cancellation_date, profile_json, ...rest } = patchObj || {};
      if (gstin_status === undefined && cancellation_date === undefined && profile_json === undefined) throw e;
      return write(rest);
    }
  },

  // Quick DB-only check (no portal visit) for a client's known registration
  // date, so a Refund/DRC-03 pull can bound its portal date-window walks to
  // this client's real history instead of guessing or defaulting to GST's
  // 2017 inception for everyone. Returns null if Taxpayer Profile has never
  // been pulled for this client yet.
  getTaxpayerRegistrationDate: async (clientId) => {
    const rows = await sel(`gst_taxpayer_profile?client_id=eq.${clientId}&select=registration_date&limit=1`);
    return (rows[0] && rows[0].registration_date) || null;
  },

  // Challans. Also not period-scoped — the client's whole list is replaced,
  // fed by the 'challans' job step.
  replaceChallans: (clientId, rows) => pullReplace('challans', clientId, 'all', rows),

  // Filed GSTR-3B / GSTR-1 / GSTR-2B — as-filed figures pulled directly from
  // the portal's own JSON APIs (see content.js handleGstr3bPull/handleGstr1Pull/
  // handleGstr2bPull), one row per client+period+return_type. A true upsert
  // (not delete-then-insert): a failed re-pull leaves the last good summary
  // untouched instead of blanking it, same reasoning as upsertTaxpayerProfile.
  // 0.20.0: patchObj carries pulled_at on a pull that wrote figures (passed
  // through unchanged); a database without that column yet is written
  // without it, so the figures are never lost to the stamp.
  upsertFiledReturn: async (clientId, period, returnType, patchObj) => {
    const write = async (p) => {
      const ex = await sel(`gst_filed_returns?client_id=eq.${clientId}&period_month=eq.${enc(period)}&return_type=eq.${enc(returnType)}&select=id&limit=1`);
      if (ex[0]) return patch(`gst_filed_returns?id=eq.${ex[0].id}`, p);
      return post('gst_filed_returns', [{ client_id: clientId, period_month: period, return_type: returnType, ...p }]);
    };
    try { return await write(patchObj); }
    catch (e) {
      if (!patchObj || !('pulled_at' in patchObj) || !/pulled_at| -> 400\b/.test(String(e && e.message))) throw e;
      const { pulled_at: _drop, ...rest } = patchObj;
      return write(rest);
    }
  },

  // 0.21.4: a filed-return row's ARN and status, so the GSTR-1A pull never
  // writes over a filed one ({ arn, status } or null when there is no row).
  getFiledReturnHead: async (clientId, period, returnType) => {
    const ex = await sel(`gst_filed_returns?client_id=eq.${enc(clientId)}&period_month=eq.${enc(period)}&return_type=eq.${enc(returnType)}&select=arn,status&limit=1`);
    return ex[0] ? { arn: ex[0].arn || null, status: ex[0].status || null } : null;
  },

  // Electronic Credit Reversal and Re-claimed Statement, and RCM Liability/ITC
  // Statement — both real Dashboard Quick Links, confirmed live 2026-08-22
  // against return.gst.gov.in's own internalapi (see the
  // rcm_credit_reversal_statements migration for the full endpoint shapes).
  // A pull fetches a client's WHOLE financial year in one call, so replace is
  // scoped to client+financial_year rather than client+period_month.
  replaceCreditReversalReclaimEntries: (clientId, financialYear, rows) => pullReplace('credit_reversal', clientId, financialYear, rows),
  replaceRcmLiabilityItcEntries: (clientId, financialYear, rows) => pullReplace('rcm_statement', clientId, financialYear, rows),

  // Cross-origin fetch relay. content.js's own fetch() is same-origin only
  // (it runs in the page's security context, subject to the page's CORS
  // policy — the SAME reason every Supabase call in this file already goes
  // through the background worker, see the file's own header comment). The
  // GSTR-1 offline-download ZIP is served from files.gst.gov.in, a
  // DIFFERENT origin from whatever *.gst.gov.in page triggered the
  // generation, so content.js can't fetch it directly — this relay can,
  // since host_permissions covers *.gst.gov.in for the background worker.
  fetchCrossOriginAsBase64: async (url) => {
    // Wait for the Referer-rewrite rule above, or this request can beat it.
    // Never blocks longer than a moment: a slow or failed registration falls
    // through to the fetch, exactly as before 0.8.0.
    try { await Promise.race([dnrReady, new Promise((r) => setTimeout(r, 3000))]); } catch (e) { /* fetch anyway */ }
    // 0.21.6: a portal file only: https, never the database (or a file:// address).
    let target = null;
    try { target = new URL(String(url)); } catch (e) { target = null; }
    if (!target || target.protocol !== 'https:' || target.origin === new URL(SUPABASE_URL).origin) {
      throw new Error('fetchCrossOriginAsBase64: not a portal address');
    }
    const r = await fetch(url, { credentials: 'include' });
    if (!r.ok) throw new Error('fetchCrossOriginAsBase64 -> HTTP ' + r.status);
    const buf = await r.arrayBuffer();
    return { base64: abToBase64(buf), contentType: r.headers.get('content-type') || 'application/octet-stream' };
  },

  // Diagnostic-only, called once per GSTR-3A batch from content.js and folded
  // into the same client_sync_log message the rest of that batch's errors
  // already go to — confirms whether the Referer-rewrite declarativeNetRequest
  // rule (registered at the top of this file) actually registered, without
  // needing anyone to open the service worker's own DevTools to check.
  getDnrDebug: async () => {
    try {
      const rules = await chrome.declarativeNetRequest.getDynamicRules();
      return { ok: true, rules };
    } catch (e) {
      return { ok: false, error: String(e && e.message ? e.message : e) };
    }
  },

  // Upload a base64 data-URL PDF to the return-pdfs bucket, return its public URL.
  // AbortController timeout (not just a content.js-side race) so a stuck
  // upload doesn't leave the request itself running indefinitely — this
  // call went from "once per notice row" to "once per case-folder
  // attachment, across every case" (see content.js's Additional Notice
  // Folder capture), multiplying how often a single slow/stuck request can
  // occur. Confirmed live 2026-08-27: a real sync hung 20+ minutes with no
  // progress and no error, on exactly this class of unbounded fetch.
  // opts.upsert === false (0.15.0, a filed return's checked PDF): never put
  // over an existing file; every other caller keeps overwriting as before.
  uploadPdf: async (path, dataUrl, opts) => {
    const b64 = String(dataUrl).split(',')[1] || '';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const r = await fetch(SUPABASE_URL + '/storage/v1/object/return-pdfs/' + path, {
        method: 'POST',
        headers: {
          apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
          'Content-Type': 'application/pdf', 'x-upsert': opts && opts.upsert === false ? 'false' : 'true',
          // 0.21.6: this Chrome's device key, as on every /rest/v1 request.
          ...(await deviceHeader()),
        },
        body: bytes,
        signal: controller.signal,
      });
      if (!r.ok) throw await dbError(r, 'PDF upload', (await r.text()).slice(0, 100));
      return SUPABASE_URL + '/storage/v1/object/public/return-pdfs/' + path;
    } finally {
      clearTimeout(timer);
    }
  },
  // 0.21.16: annualguard.js asks how far a GSTR-9 / 9C working is before the portal's file button works.
  annualFilingLockState: (gstin, fy) => rpc('annual_filing_lock_state', { p_gstin: gstin, p_fy: fy }),
  annualFilingWarningPassed: (gstin, fy, reason) => rpc('annual_filing_warning_passed', { p_gstin: gstin, p_fy: fy, p_reason: reason }),

  // 0.15.0: a filed return is recorded only through filing_record_pull
  // (20261021110000), which decides filed / refreshed / conflict / refused:
  // the same ARN refreshes, a different ARN is never put over a stored one
  // (the superadmin decides), and the filing date is the portal's, never the
  // pull's day. 0.14.0's markFiled upserted filing_status directly; the
  // database now refuses that. A database without the function (404) is
  // older than this extension: nothing is written.
  recordFiledPull: async (p) => {
    try {
      return await rpc('filing_record_pull', {
        p_client_id: p.clientId, p_return_type: p.returnType, p_period_month: p.periodMonth,
        p_arn: p.arn, p_filed_date: p.filedDate || null, p_pdf_url: p.pdfUrl || null, p_pdf_note: p.pdfNote || null,
        p_actor_id: p.actorId || null, p_detail: p.detail || {},
      });
    } catch (e) {
      if (isMissingRpc(e)) throw new Error('GST Keeper\'s database does not have filing_record_pull yet (migration 20261021110000). Nothing was recorded.');
      throw e;
    }
  },
  // A pull that wrote nothing (not found, failed, a GSTR-1A seen), so the
  // Filing Status page shows it even when it was closed. Best-effort.
  reportFiledPull: async (p) => {
    try {
      return await rpc('filing_pull_report', {
        p_client_id: p.clientId, p_return_type: p.returnType, p_period_month: p.periodMonth,
        p_outcome: p.outcome, p_message: p.message ? String(p.message).slice(0, 500) : null,
        p_actor_id: p.actorId || null, p_detail: p.detail || {},
      });
    } catch (e) { return null; }
  },

  // From the app's Filing Status: pull filed returns (0.15.0: one return, a
  // client's returns, or every return in view). info.items lists
  // { clientId, return_type, period_month }; 0.14.0's app sent one return as
  // info itself. One login per client, its returns one after another. A
  // client without saved credentials is reported at once and left out.
  // info.actorId is the GST Keeper user who asked; info.requestId comes back
  // with every result.
  startReturnPull: async (info) => {
    // One filed-return pull at a time (round 2): a second one used to replace
    // the first, which then reported nothing. A stale one is ended first.
    if (await jobSlot(liveReturnPull)) throw new Error(RETURN_PULL_BUSY);
    const items = Array.isArray(info.items) && info.items.length ? info.items
      : [{ clientId: info.clientId, return_type: info.return_type, period_month: info.period_month }];
    const byClient = new Map();
    for (const it of items) {
      if (!it || !it.clientId || !it.return_type || !/^(0[1-9]|1[0-2])\/\d{4}$/.test(String(it.period_month || ''))) continue;
      if (!byClient.has(it.clientId)) byClient.set(it.clientId, []);
      const rets = byClient.get(it.clientId);
      if (!rets.some((r) => r.return_type === it.return_type && r.period_month === it.period_month)) {
        rets.push({ return_type: it.return_type, period_month: it.period_month });
      }
    }
    const clients = [];
    const skipped = [];
    for (const [clientId, rets] of byClient) {
      const c = await API.getClient(clientId);
      if (!c || !c.gst_user_id) {
        skipped.push(c ? c.name : clientId);
        for (const r of rets) {
          await API.reportFiledPull({ clientId, returnType: r.return_type, periodMonth: r.period_month, outcome: 'failed',
            message: 'This client has no saved GST portal user ID, so it was not pulled.', actorId: info.actorId || null, detail: { ext_version: EXT_VERSION } });
        }
        continue;
      }
      clients.push({ clientId: c.id, creds: { user: c.gst_user_id, name: c.name, gstin: c.gstin, selectedReturns: c.selected_returns || [] }, rets });
    }
    if (!clients.length) throw new Error(skipped.length ? 'No saved GST credentials for ' + skipped.join(', ') + '.' : 'Nothing to pull.');
    const first = clients[0].rets[0];
    const [mm, yyyy] = String(first.period_month).split('/').map((n) => parseInt(n, 10));
    const job = {
      mode: 'returnpdf', period: first.period_month, fyStart: mm >= 4 ? yyyy : yyyy - 1, idx: 0, retIdx: 0, step: 'login', startedAt: Date.now(),
      clients, actorId: info.actorId || null, requestId: info.requestId || null, retResults: [],
    };
    const tab = await chrome.tabs.create({ url: 'https://services.gst.gov.in/services/login' });
    job.tabId = tab.id;
    await setActiveJob(job);
    // The watchdog ends it (reported) if it sits idle 10 minutes or runs 3 hours.
    armWatchdog();
    return { started: true, clients: clients.length, returns: clients.reduce((n, c) => n + c.rets.length, 0), skipped };
  },
  // Round 3: the Filing Status page asks every 30 s whether the pull it
  // started is still running, and waits as long as the answer is yes (it
  // used to give up 15 minutes after the start, in the middle of every long
  // bulk pull). A pull past the idle or 3-hour limit is ended (and reported)
  // first, as the watchdog does, so the answer is never "running" for a pull
  // that is over. live: this request is the running pull.
  returnPullStatus: async (requestId) => jobSlot(async () => {
    const cur = await liveReturnPull();
    const total = cur ? (cur.clients || []).reduce((n, c) => n + ((c.rets || []).length), 0) : 0;
    return {
      requestId: requestId || null,
      live: !!cur && !!requestId && cur.requestId === requestId,
      running: cur ? cur.requestId || null : null,
      done: cur ? (cur.retResults || []).length : 0,
      total,
      lastActivityAt: cur ? cur.lastActivityAt || cur.startedAt || null : null,
    };
  }),
  // The popup's Stop and the content script's idle rule end a filed-return
  // pull through here, so its returns not reached are reported (round 2).
  // Only the pull named (requestId) is ended; false when it is already gone.
  endReturnPull: async (requestId, why) => jobSlot(async () => {
    const { gstk_active_job: cur } = await chrome.storage.local.get('gstk_active_job');
    if (!cur || cur.mode !== 'returnpdf' || (requestId && cur.requestId !== requestId)) return false;
    await endedReturnPull(cur, String(why || 'the pull was stopped'));
    await chrome.storage.local.remove('gstk_active_job');
    return true;
  }),

  // From the app's Import 2B "Pull from portal" button: log in, download the
  // GSTR-2B for this client+period, and stash the file for the app to import
  // (the app parses it with its own GSTR-2B parser). Opens a portal tab.
  startTwobPull: async (info) => {
    const c = await API.getClient(info.clientId);
    if (!c || !c.gst_user_id) throw new Error('This client has no saved GST credentials.');
    const job = {
      mode: 'twob', period: info.period_month, idx: 0, step: 'login', startedAt: Date.now(),
      actorId: info.actorId || null,
      clients: [{ clientId: c.id, creds: { user: c.gst_user_id, name: c.name, gstin: c.gstin, selectedReturns: c.selected_returns || [] } }],
    };
    const tab = await chrome.tabs.create({ url: 'https://services.gst.gov.in/services/login' });
    job.tabId = tab.id;
    await setActiveJob(job);
    return { started: true, client: c.name };
  },

  // From the GSTR-2A Import card's "Pull from portal" button. Mirrors
  // startTwobPull exactly — same dashboard, same tile-and-download pattern,
  // different tile (GSTR-2A instead of GSTR-2B). See content.js handleTwoA /
  // handleTwoADownload — this is the one new-page automation in this batch
  // that has NOT been verified against a real GSTR-2A download; the tile
  // click and cascading-dropdown steps reuse code already proven against the
  // sibling GSTR-2B tile on the same dashboard, but the download page itself
  // (button label, whether it's a direct file or a blob) is inferred from
  // that same pattern, not confirmed against a real GSTR-2A download page.
  startTwoAPull: async (info) => {
    const c = await API.getClient(info.clientId);
    if (!c || !c.gst_user_id) throw new Error('This client has no saved GST credentials.');
    const job = {
      mode: 'twoa', period: info.period_month, idx: 0, step: 'login', startedAt: Date.now(),
      actorId: info.actorId || null,
      clients: [{ clientId: c.id, creds: { user: c.gst_user_id, name: c.name, gstin: c.gstin, selectedReturns: c.selected_returns || [] } }],
    };
    const tab = await chrome.tabs.create({ url: 'https://services.gst.gov.in/services/login' });
    job.tabId = tab.id;
    await setActiveJob(job);
    return { started: true, client: c.name };
  },

  // From the Filing Status login icon: log the client in and open the given
  // return's filing page (current tab's return + period). The human does the
  // CAPTCHA and the final OTP/DSC submission — we only log in + navigate.
  //
  // Opened in the BACKGROUND (active: false) — the user asked not to watch
  // the automated Returns-Dashboard navigation (FY/Quarter/Month/Search/tile
  // click) play out on screen. content.js brings it back to the foreground
  // itself at the two points that actually need a human: right before the
  // CAPTCHA wait in handleLogin, and right before the final "Prepare Online"
  // click in handleFiling (see focusTab/backgroundTab below). Every other
  // job-opened tab in this file is untouched — this is scoped to job.mode
  // 'filing' only, not a blanket change.
  startFilingOpen: async (info) => {
    const c = await API.getClient(info.clientId);
    if (!c || !c.gst_user_id) throw new Error('This client has no saved GST credentials.');
    const job = {
      mode: 'filing', period: info.period_month, idx: 0, step: 'login', startedAt: Date.now(),
      actorId: info.actorId || null,
      clients: [{ clientId: c.id, creds: { user: c.gst_user_id, name: c.name, gstin: c.gstin, selectedReturns: c.selected_returns || [] } }],
      ret: { return_type: info.return_type, period_month: info.period_month },
    };
    const tab = await chrome.tabs.create({ url: 'https://services.gst.gov.in/services/login', active: false });
    job.tabId = tab.id;
    await setActiveJob(job);
    return { started: true, client: c.name, return_type: info.return_type };
  },

  // From a reco page "Pull" button (GST Receivable Reco or Suspended Reco —
  // same button, same message, both pages): log the client in and pull the
  // ledger opening balances (credit ledger -> GST Receivable Reco, reversal
  // ledger -> Suspended Reco). Human does the CAPTCHA.
  //
  // mode: 'ledgers' stops the job right after the reversal ledger
  // (handleReversal's own chainOrStop) instead of falling through to
  // Liability Ledger, Cash Ledger, Notices, Refunds, DRC-03, Taxpayer
  // Profile, Challans, ... — the "no mode set" behavior this job used to
  // have, which is really the full comprehensive sync, not something
  // either reco page's own Pull button ever meant to trigger. Confirmed
  // with the user 2026-09-16: they use both pages' Pull buttons together
  // and only want the two ledgers each pull already covers, not a silent
  // full-client sync as a side effect.
  // 0.16.0: info.actorId (the app user who pressed Pull) rides on the job,
  // and the pull's save names them (reco_record_pull).
  startLedgerPull: async (info) => {
    const c = await API.getClient(info.clientId);
    if (!c || !c.gst_user_id) throw new Error('This client has no saved GST credentials.');
    const job = {
      mode: 'ledgers', period: info.period_month, idx: 0, step: 'login', startedAt: Date.now(),
      actorId: info.actorId || null,
      clients: [{ clientId: c.id, creds: { user: c.gst_user_id, name: c.name, gstin: c.gstin, selectedReturns: c.selected_returns || [] } }],
    };
    const tab = await chrome.tabs.create({ url: 'https://services.gst.gov.in/services/login' });
    job.tabId = tab.id;
    await setActiveJob(job);
    return { started: true, client: c.name };
  },

  // From a Reports Hub "Pull" button on one specific report: log the client
  // in and jump straight to that one section (Notices / Refunds / DRC-03 /
  // Taxpayer Profile / Challans / Liability Ledger / Cash Ledger), then stop
  // — instead of running the whole ledger->reversal->...->challans chain that
  // GST Receivable Reco's "Pull" kicks off. `info.mode` is one of
  // 'notices' | 'refunds' | 'drc03' | 'taxpayerprofile' | 'challans' |
  // 'liabilityledger' | 'cashledger' (see reportsCatalog.ts `pull.mode` and
  // content.js's chainOrStop()). Human does the CAPTCHA.
  // 0.20.0: info.queue lists further jobs ({ clientId?, mode, period_months,
  // want?, label? }) run after this one, in order (pullQueueBuild /
  // pullQueueNext below); the answer says how many were accepted (queued).
  startSectionPull: async (info) => {
    // 0.20.0: a running filed-return pull refuses the whole Pull (a new job
    // would otherwise take its slot and end it).
    if (await jobSlot(liveReturnPull)) throw new Error(RETURN_PULL_BUSY);
    // 0.19.6: the IRP's e-invoice status search needs no portal login (its own start below).
    if (info && info.mode === 'einvoice_status') return API.startEinvoiceStatus(info);
    const c = await API.getClient(info.clientId);
    if (!c || !c.gst_user_id) throw new Error('This client has no saved GST credentials.');
    // Reports Hub can select several periods at once ("This FY" etc) — queue
    // all of them for this one client so a single Pull click covers every
    // selected period instead of just the first (content.js's advance()
    // walks the queue one period at a time, no re-login needed in between).
    const periods = Array.isArray(info.period_months) && info.period_months.length
      ? info.period_months
      : [info.period_month || ''];
    // 0.19.5: e-invoice details (Excel) for a year: MM/YYYY months only.
    if (info.mode === 'einvoice_year_pull' && (!periods.length || periods.some((p) => !/^(0[1-9]|1[0-2])\/\d{4}$/.test(String(p || ''))))) {
      throw new Error('Bad period_months for the e-invoice year pull (MM/YYYY each).');
    }
    // 0.21.4: GSTR-1A figures: MM/YYYY months only.
    if (info.mode === 'gstr1a_pull' && periods.some((p) => !/^(0[1-9]|1[0-2])\/\d{4}$/.test(String(p || '')))) {
      throw new Error('Bad period_months for the GSTR-1A pull (MM/YYYY each).');
    }
    // 0.20.2: the GSTR-9 / 9C filed status: each FY by its closing March.
    if ((info.mode === 'annual_status_pull' || info.mode === 'annual_pdf_pull') && periods.some((p) => !ANNUAL_PERIOD_RE.test(String(p || '')))) {
      throw new Error('Bad period for the GSTR-9 / 9C status pull (03/YYYY, the FY\'s closing March).');
    }
    const job = {
      mode: info.mode, period: periods[0], periods, periodIdx: 0, idx: 0, step: 'login', startedAt: Date.now(),
      actorId: info.actorId || null,
      clients: [{ clientId: c.id, creds: { user: c.gst_user_id, name: c.name, gstin: c.gstin, selectedReturns: c.selected_returns || [] } }],
      // 0.13.0: gstr2a2b_pull's per-period list of what to fetch ({ 'MM/YYYY': ['2A', '2B'] }).
      want: (info.want && typeof info.want === 'object' && !Array.isArray(info.want)) ? info.want : null,
      // 0.19.0: gstin_search's list of vendor GSTINs to look up (only that mode carries one).
      ...(info.mode === 'gstin_search' ? { gstins: Array.isArray(info.gstins) ? info.gstins.map((g) => String(g || '').trim().toUpperCase()).filter((g) => /^[0-9A-Z]{15}$/.test(g)).slice(0, 500) : [] } : {}),
      // 0.19.3: the run the app recorded for this Pull (vendor_lookup_runs); not job.runId, which is the ledger sync's.
      ...(info.mode === 'gstin_search' && UUID_RE.test(String(info.run_id || '')) ? { vendorRunId: String(info.run_id) } : {}),
      // 0.19.5: the year of e-invoice details keeps each month's outcome here (content.js einvYearRecord).
      ...(info.mode === 'einvoice_year_pull' ? { einvYear: { outcomes: [] } } : {}),
    };
    // 0.20.0: the jobs to run after this one (none from an app before 0.20.0).
    const pq = Array.isArray(info.queue) && (info.queue.length || info.retry === true) ? await pullQueueBuild(info, c, periods) : null;
    // 0.21.17: a one-job Pull asked with retry is a queue of one, so the app hears its end and a failure is tried again.
    if (pq && (pq.items.length > 1 || pq.retry)) job.pullQueue = pq;
    const tab = await chrome.tabs.create({ url: 'https://services.gst.gov.in/services/login' });
    job.tabId = tab.id;
    await setActiveJob(job);
    // 0.19.3: picked up: the run says so, with this extension's version (a record only, never a reason not to start).
    if (job.vendorRunId) {
      try {
        await API.updateVendorLookupRun(job.vendorRunId, { status: 'started', stage: 'login', extension_version: EXT_VERSION, heartbeat_at: new Date().toISOString() });
      } catch (e) { /* the run row stays planned; the report shows it stalled */ }
    }
    const queued = job.pullQueue ? pq.items.length - 1 : 0;
    if (job.pullQueue) await pullQueueEmit(pq, pq.items[0]);
    return { started: true, client: c.name, mode: info.mode, periods: periods.length, queued,
      ...(pq && pq.dropped.length ? { queueDropped: pq.dropped.map((d) => ({ label: d.label, mode: d.mode, note: d.note })) } : {}) };
  },
  // 0.20.0: the content script's job ended (done or failed: go on with the
  // next queued job; stopped: the rest are not run). See pullQueueNext.
  pullQueueNext: async (info) => jobSlot(() => pullQueueNext(info || {})),
  // 0.20.0: the popup's Stop on a queued Pull: the rest are not run, and the app hears it.
  pullQueueStop: async (why) => jobSlot(async () => {
    const { gstk_active_job: cur } = await chrome.storage.local.get('gstk_active_job');
    if (!cur || !cur.pullQueue) return false;
    await pullQueueEnd(cur, String(why || 'the pull was stopped'));
    return true;
  }),

  // 0.19.6: the Vendor GSTIN Risk report's e-invoice status Pull (mode
  // einvoice_status). No GST portal login and no saved credentials needed: the
  // tab opens the IRP (einvoice1.gst.gov.in), where content.js looks each GSTIN
  // up on the public "e-Invoice Status of Taxpayer" search; the CAPTCHA is the
  // firm's CAPTCHA extension's or a person's. The client only names the row's
  // via_client_id. gstins and run_id as for gstin_search.
  startEinvoiceStatus: async (info) => {
    let c = null;
    try { c = info.clientId ? await API.getClient(info.clientId) : null; } catch (e) { c = null; }
    const gstins = Array.isArray(info.gstins) ? info.gstins.map((g) => String(g || '').trim().toUpperCase()).filter((g) => /^[0-9A-Z]{15}$/.test(g)).slice(0, 500) : [];
    const job = {
      mode: 'einvoice_status', step: 'einvoice_status', period: '', periods: [''], periodIdx: 0, idx: 0, startedAt: Date.now(),
      actorId: info.actorId || null,
      clients: [{ clientId: (c && c.id) || info.clientId || null, creds: { name: (c && c.name) || 'IRP e-invoice status', gstin: (c && c.gstin) || null } }],
      gstins,
      ...(UUID_RE.test(String(info.run_id || '')) ? { vendorRunId: String(info.run_id) } : {}),
    };
    const tab = await chrome.tabs.create({ url: 'https://einvoice1.gst.gov.in/' });
    job.tabId = tab.id;
    await setActiveJob(job);
    if (job.vendorRunId) {
      try {
        await API.updateVendorLookupRun(job.vendorRunId, { status: 'started', stage: 'irp_search_page', extension_version: EXT_VERSION, heartbeat_at: new Date().toISOString() });
      } catch (e) { /* the run row stays planned; the report shows it stalled */ }
    }
    return { started: true, client: (c && c.name) || null, mode: 'einvoice_status', gstins: gstins.length };
  },

  // Same as startSectionPull but queues MULTIPLE clients with saved
  // credentials instead of one — the Notices Dashboard's "Sync All" (every
  // credentialed client, info.clientIds omitted) and the Company List
  // page's selection-scoped "Sync"/"Fetch Company" buttons (info.clientIds
  // = the checked rows, confirmed live against Notice Alert 2026-08-26:
  // both of their equivalent buttons require and respect a row selection,
  // not "run for everyone"). content.js's queue processor (job.idx/
  // job.clients, see the top of the file) already handles an arbitrary-
  // length clients array generically — filtering which clients populate
  // that array is the only new piece, reusing the same machinery rather
  // than adding a second one. Each client still needs its own CAPTCHA typed
  // in the portal tab before the next one starts, same as the extension
  // popup's own "All clients" option.
  startAllClientsSectionPull: async (info) => {
    // 0.20.2: the GSTR-9 / 9C filed status: the FY by its closing March.
    if (info.mode === 'annual_status_pull' && !ANNUAL_PERIOD_RE.test(String(info.period_month || ''))) {
      throw new Error('Bad period for the GSTR-9 / 9C status pull (03/YYYY, the FY\'s closing March).');
    }
    const all = await API.getClients();
    let withCreds = all.filter((c) => c.gst_user_id);
    // "Exclude from Notices Dashboard sync" (Edit Client) — only gates the
    // Notices Dashboard's own bulk pulls, not every bulk section pull this
    // same function serves (e.g. Company List's "Fetch Company", mode
    // 'taxpayerprofile', is unaffected). Applied even when info.clientIds is
    // scoped (a hand-picked selection), as a safety net — Company List
    // already filters its own Sync button's selection before it gets here,
    // but Notices Dashboard's unscoped "Sync All" has no such pre-filter.
    if (info.mode === 'notices' || info.mode === 'notices_bundle') {
      withCreds = withCreds.filter((c) => !c.notices_sync_excluded);
    }
    const scoped = Array.isArray(info.clientIds) && info.clientIds.length;
    if (scoped) {
      const idSet = new Set(info.clientIds);
      withCreds = withCreds.filter((c) => idSet.has(c.id));
    }
    // 0.10.1: an inactive client (Edit Client) is still synced for notices: an
    // inactive registration still gets notices. Only "not handled" clients
    // (notices_sync_excluded, above) are left out.
    // 0.8.2: a client whose portal login was refused (Notices · Settings,
    // "Portal password issues") is skipped until its password is fixed.
    const passwordIssues = withCreds.filter((c) => c.portal_login_issue);
    withCreds = withCreds.filter((c) => !c.portal_login_issue);
    if (!withCreds.length) {
      throw new Error(passwordIssues.length
        ? 'Every selected client has a portal password issue; fix them in Notices · Settings first.'
        : scoped ? 'None of the selected clients have saved GST portal credentials.' : 'No clients have saved GST portal credentials.');
    }
    const isNotices = info.mode === 'notices' || info.mode === 'notices_bundle';
    // Notices runs go most urgent first: open notices due within 7 days (or
    // overdue), then never synced, then the stalest. Anything the queue does
    // not know keeps its name order at the end.
    if (isNotices) {
      const queue = await API.syncQueue(withCreds.map((c) => c.id));
      if (Array.isArray(queue) && queue.length) {
        const rank = new Map(queue.map((q, i) => [q.client_id, i]));
        withCreds = [...withCreds].sort((a, b) => (rank.has(a.id) ? rank.get(a.id) : 1e9) - (rank.has(b.id) ? rank.get(b.id) : 1e9));
      }
    }
    const runId = isNotices ? await API.runStart(info.mode, withCreds.length) : null;
    const job = {
      mode: info.mode, period: info.period_month || '', idx: 0, step: 'login', startedAt: Date.now(), runId,
      actorId: info.actorId || null,
      // Only the Notices Dashboard's Sync All records a Company List
      // sync-log row per client — every other section (refunds/drc03/
      // taxpayerprofile/etc) uses this exact same job machinery unchanged.
      // 'notices_bundle' is that same Sync All button, just also chaining
      // through Refunds and DRC-03 (see chainOrStop in content.js) — still
      // one client_sync_log entry per client, from the notices step itself.
      logSync: info.mode === 'notices' || info.mode === 'notices_bundle',
      clients: withCreds.map((c) => ({
        clientId: c.id,
        creds: { user: c.gst_user_id, name: c.name, gstin: c.gstin, selectedReturns: c.selected_returns || [] },
      })),
    };
    const tab = await chrome.tabs.create({ url: 'https://services.gst.gov.in/services/login' });
    job.tabId = tab.id;
    job.lastActivityAt = Date.now();
    await setActiveJob(job);
    armWatchdog();
    return { started: true, count: withCreds.length, mode: info.mode, skippedPasswordIssues: passwordIssues.length };
  },

  // From the Clients → Credentials "Login" button: just log the client into the
  // GST portal and stop (mode 'login'). No return/ledger navigation.
  startPortalLogin: async (info) => {
    const c = await API.getClient(info.clientId);
    if (!c || !c.gst_user_id) throw new Error('This client has no saved GST credentials.');
    const job = {
      mode: 'login', idx: 0, step: 'login', startedAt: Date.now(), requestId: info.requestId || null,
      clients: [{ clientId: c.id, creds: { user: c.gst_user_id, name: c.name, gstin: c.gstin, selectedReturns: c.selected_returns || [] } }],
    };
    await chrome.storage.local.set({ gstk_portal_login_status: {
      requestId: job.requestId, clientId: c.id, clientName: c.name, status: 'pending', at: Date.now(),
    } });
    const tab = await chrome.tabs.create({ url: 'https://services.gst.gov.in/services/login' });
    job.tabId = tab.id;
    await setActiveJob(job);
    return { started: true, client: c.name };
  },

  // From a Notices Dashboard row's "Portal" icon: log the client in and land
  // directly on the Notices & Orders list — saves "find the right client,
  // log in, navigate to Notices & Orders" before staff can search for the
  // specific reference number themselves. This does NOT open the specific
  // notice's own case/reply page: that varies by notice type (plain
  // document fetch, litserv case/folder, or a dedicated spikeweb module
  // depending on the notice — confirmed live 2026-08-25) and the actual
  // reply-submission flow couldn't be reverse-engineered because the GST
  // portal's own reply modal wasn't rendering for anyone at the time, not
  // just automation. This is the safe subset of that task: get the human to
  // the right list, logged in as the right client, instead of doing nothing.
  startNoticeOpen: async (info) => {
    const c = await API.getClient(info.clientId);
    if (!c || !c.gst_user_id) throw new Error('This client has no saved GST credentials.');
    const job = {
      mode: 'noticeopen', idx: 0, step: 'login', startedAt: Date.now(),
      clients: [{ clientId: c.id, creds: { user: c.gst_user_id, name: c.name, gstin: c.gstin, selectedReturns: c.selected_returns || [] } }],
      referenceNumber: info.referenceNumber || '',
    };
    const tab = await chrome.tabs.create({ url: 'https://services.gst.gov.in/services/login' });
    job.tabId = tab.id;
    await setActiveJob(job);
    return { started: true, client: c.name };
  },

  // From the GSTR-1 "Upload to GST Portal" button. Fetches the stored GSTR-1
  // JSON + client credentials, then opens a portal tab. The content script
  // logs in, navigates to the return dashboard, uploads the JSON, waits for
  // the portal to finish processing, and writes the outcome (accepted /
  // partial / failed + per-invoice errors) to chrome.storage — appbridge.js
  // relays it to the app. Filing / signing stays manual.
  // 0.8.4: info.nil === true is a NIL push — no stored JSON is needed (rowId
  // stays null); content.js ticks the portal's "File Nil GSTR-1" option
  // instead of uploading.
  // 0.8.7: e-invoices are kept, not re-sent. The page sends
  // info.einvoice = { keep: [{ section, ctin, doc_type, doc_no }], planAt }:
  // the books documents already on the portal's GSTR-1 as e-invoices with the
  // same figures. Each is left out of the copy uploaded (keepEinvoices below),
  // so the portal keeps its own record with the Source, IRN and IRN date; an
  // uploaded copy would overwrite it and lose them (GSTN advisory para 6).
  // Every other document, HSN (Table 12) and Table 13 go up as stored. The
  // IRN fields themselves are never written into an upload any more.
  // The plan also names the version of the return it was made on
  // (basisUpdatedAt: gstr1_data.updated_at as the page read it). The stored
  // row is read with its updated_at, and a different one (the return was
  // edited, re-imported or regenerated after the plan) refuses the push
  // before anything else: before the Upload History snapshot is cleared and
  // before a portal tab opens. A kept document edited meanwhile would
  // otherwise be left out with its new figures never sent. Compared by
  // instant (Date.parse), and only against the database's own timestamp, so
  // no PC's clock is involved.
  startGstr1Upload: async (info) => {
    const c = await API.getClient(info.clientId);
    if (!c || !c.gst_user_id) throw new Error('This client has no saved GST credentials.');
    // gstr1_data.period_month is stored as the short label (e.g. "Jun-26")
    // — convert from the app's MM/YYYY.
    const [mm, yyyy] = String(info.period_month).split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) throw new Error('Bad period_month.');
    const short = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][mm - 1] + '-' + String(yyyy).slice(-2);
    const nil = info.nil === true;
    let stored = null;
    let json = null;
    // null when the page sent no e-invoice plan (an older page): nothing is
    // left out, and the version row records no count.
    let einvoiceKept = null;
    let einvoiceKeepUnmatched = 0;
    const plan = !nil && info.einvoice && Array.isArray(info.einvoice.keep) ? info.einvoice : null;
    const basis = plan && plan.basisUpdatedAt != null && String(plan.basisUpdatedAt).trim() ? String(plan.basisUpdatedAt) : null;
    if (!nil) {
      const rows = await sel(`gstr1_data?client_id=eq.${c.id}&period_month=eq.${enc(short)}&select=id,raw_json,updated_at&limit=1`);
      stored = rows && rows[0];
      if (!stored) throw new Error(`No stored GSTR-1 JSON for ${c.name} / ${short}. Import a JSON first.`);
      if (basis && Date.parse(stored.updated_at) !== Date.parse(basis)) throw new Error(EINVOICE_BASIS_CHANGED);
      // 0.8.6: an earlier upload's Upload History snapshot (content.js
      // pretopKey) goes before anything else, so a push that dies before its
      // file is attached leaves none and Refresh errors records nothing for it.
      await chrome.storage.local.remove(PRETOP_PREFIX + stored.id);
      json = stored.raw_json;
      if (plan) {
        const res = keepEinvoices(json, plan.keep);
        json = res.json;
        einvoiceKept = res.kept;
        einvoiceKeepUnmatched = res.unmatched;
      }
    }
    const job = {
      mode: 'gstr1_upload',
      idx: 0,
      step: 'login',
      startedAt: Date.now(),
      period: info.period_month,
      actorId: info.actorId || null,
      clients: [{
        clientId: c.id,
        creds: { user: c.gst_user_id, name: c.name, gstin: c.gstin, selectedReturns: c.selected_returns || [] },
      }],
      gstr1: {
        rowId: stored ? stored.id : null,
        periodShort: short,
        // Serialize once here — content.js will reconstruct a File from this.
        json,
        einvoiceKept,
        einvoiceKeepUnmatched,
        einvoicePlanAt: plan && plan.planAt ? String(plan.planAt) : null,
        nil,
      },
    };
    const tab = await chrome.tabs.create({ url: 'https://services.gst.gov.in/services/login' });
    job.tabId = tab.id;
    await setActiveJob(job);
    return { started: true, client: c.name, period: short, nil, einvoiceKept: einvoiceKept || 0, einvoiceKeepUnmatched };
  },

  // From the GSTR-3B "Push to GST Portal" button. Unlike GSTR-1, there is no
  // gstr3b_data table — GSTR-3B is computed on the fly by the app's own
  // buildGstr3bJson() every time the page loads — so the app computes the
  // draft itself and passes the finished JSON straight through here rather
  // than this function re-deriving it from gstr1_data/itc_summaries/rcm_data
  // a second time (which would duplicate real tax-computation logic in two
  // languages and risk them drifting apart). 0.8.6: the outcome is recorded
  // by recordGstr3bPush below, with this job's client and period.
  //
  // 0.16.0: before anything opens, the push asks the database's GSTR-3B push
  // gate (gstr3b_push_gate) for this client and period, whatever the page
  // decided: Suspended Reco and GST Receivable Reco pulled (or allowed
  // manual) and without a difference. A gate that says no, an error, or no
  // answer stops the push here ("fails closed"), with the reasons; the check
  // that passed is kept on the job and in the Push History row (gate).
  startGstr3bPush: async (info) => {
    const c = await API.getClient(info.clientId);
    if (!c || !c.gst_user_id) throw new Error('This client has no saved GST credentials.');
    if (!info.gstr3bJson) throw new Error('No GSTR-3B draft data was passed in — recompute the page and try again.');
    let gate;
    try { gate = await API.gstr3bPushGate(info.clientId, info.period_month); }
    catch (e) { throw new Error('GSTR-3B push stopped: the reconciliation check could not run (' + ((e && e.message) || 'no answer') + ').'); }
    const reasons = gate && Array.isArray(gate.reasons) ? gate.reasons.map((r) => r && r.message).filter(Boolean) : [];
    if (!gate || gate.ok !== true || reasons.length) {
      throw new Error('GSTR-3B push stopped: ' + (reasons.length ? reasons.join(' ') : 'the reconciliation check did not pass.'));
    }
    const job = {
      mode: 'gstr3b_push',
      idx: 0,
      step: 'login',
      startedAt: Date.now(),
      period: info.period_month,
      actorId: info.actorId || null,
      clients: [{
        clientId: c.id,
        creds: { user: c.gst_user_id, name: c.name, gstin: c.gstin, selectedReturns: c.selected_returns || [] },
      }],
      gstr3b: { json: info.gstr3bJson, gate: { ok: true, checked_at: gate.checked_at || null } },
    };
    const tab = await chrome.tabs.create({ url: 'https://services.gst.gov.in/services/login' });
    job.tabId = tab.id;
    await setActiveJob(job);
    return { started: true, client: c.name };
  },

  // Content script calls this after the portal finishes processing an upload,
  // to persist the outcome so the "last uploaded" indicator survives a refresh.
  // Also records the attempt in gstr1_upload_versions for the Version History
  // dialog — one row per portal upload / refresh so the audit trail is
  // complete no matter which path triggered it.
  // 0.8.7: an UPLOAD row also says which extension pushed (ext_version) and
  // how many e-invoices it left out so the portal keeps their IRN
  // (einvoice_kept; only when the page sent an e-invoice plan). A database
  // without those columns refuses the row; it is then written without them,
  // so a push is never recorded worse than before over them.
  saveGstr1UploadResult: async ({ rowId, status, summary, errors, actorId, actionType, einvoiceKept }) => {
    // 0.8.4: a NIL push has no stored row — nothing to write.
    if (!rowId) return false;
    // Pull client_id + period_month back from gstr1_data — we need them for
    // the versions insert but the content script only knows the row id.
    const rows = await sel(`gstr1_data?id=eq.${rowId}&select=client_id,period_month,raw_json&limit=1`);
    const row = rows && rows[0];

    await patch(`gstr1_data?id=eq.${rowId}`, {
      last_uploaded_at: new Date().toISOString(),
      last_uploaded_by: actorId || null,
      last_upload_status: status,
      last_upload_summary: summary || null,
      last_upload_errors: errors || null,
    });

    if (row) {
      // action_type defaults to UPLOAD; content.js passes 'REFRESH_ERRORS'
      // when this write comes from the refresh flow.
      const action = actionType || 'UPLOAD';
      const version = {
        client_id: row.client_id,
        period_month: row.period_month,
        action_type: action,
        actor_id: actorId || null,
        status: status || null,
        summary: summary || null,
        errors: errors || null,
        // Snapshot of the stored books JSON (not the copy with e-invoices left
        // out), so Version History can diff two attempts down to the
        // individual invoice and figure.
        payload: row.raw_json || null,
      };
      const extra = {};
      if (action === 'UPLOAD') {
        extra.ext_version = EXT_VERSION;
        if (Number.isInteger(einvoiceKept) && einvoiceKept >= 0) extra.einvoice_kept = einvoiceKept;
      }
      try {
        await post('gstr1_upload_versions', [{ ...version, ...extra }]);
      } catch (e) {
        // A database without migration 0.8.7's columns (PGRST204, "Could not
        // find the 'einvoice_kept' column"): the row goes in without them.
        // Any other failure is tried the same way once; if the versions table
        // isn't there at all, the main row update above still stands.
        if (Object.keys(extra).length) {
          try { await post('gstr1_upload_versions', [version]); } catch (e2) { /* ignore */ }
        }
      }
    }
    return true;
  },

  // From the GSTR-1 "Refresh errors" button — same client + period as a
  // previous Upload, but without re-sending the JSON. The content script
  // logs in, navigates to Offline Upload → Download tab, and scrapes the
  // now-generated Error Report so per-invoice reasons can be surfaced in the
  // app.
  startGstr1RefreshErrors: async (info) => {
    const c = await API.getClient(info.clientId);
    if (!c || !c.gst_user_id) throw new Error('This client has no saved GST credentials.');
    const [mm, yyyy] = String(info.period_month).split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) throw new Error('Bad period_month.');
    const short = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][mm - 1] + '-' + String(yyyy).slice(-2);
    const rows = await sel(`gstr1_data?client_id=eq.${c.id}&period_month=eq.${enc(short)}&select=id&limit=1`);
    const stored = rows && rows[0];
    if (!stored) throw new Error(`No stored GSTR-1 row for ${c.name} / ${short}.`);
    const job = {
      mode: 'gstr1_refresh',
      idx: 0,
      step: 'login',
      startedAt: Date.now(),
      period: info.period_month,
      actorId: info.actorId || null,
      clients: [{
        clientId: c.id,
        creds: { user: c.gst_user_id, name: c.name, gstin: c.gstin, selectedReturns: c.selected_returns || [] },
      }],
      gstr1: { rowId: stored.id, periodShort: short },
    };
    const tab = await chrome.tabs.create({ url: 'https://services.gst.gov.in/services/login' });
    job.tabId = tab.id;
    await setActiveJob(job);
    return { started: true, client: c.name, period: short };
  },

  // 0.8.4: from the GSTR-1 page's "Pull e-invoices" button. Logs the client in
  // like the other single-client pulls; content.js (handleEinvoicePull) then
  // downloads the portal's own GSTR-1 JSON for the period — the same
  // offline/download/generate API handleGstr1JsonPull uses — and hands it to
  // saveEinvoicePull below. Human does the CAPTCHA.
  startEinvoicePull: async (info) => {
    const c = await API.getClient(info.clientId);
    if (!c || !c.gst_user_id) throw new Error('This client has no saved GST credentials.');
    const [mm, yyyy] = String(info.period_month).split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) throw new Error('Bad period_month.');
    const job = {
      mode: 'einvoice_pull',
      idx: 0,
      step: 'login',
      startedAt: Date.now(),
      period: info.period_month,
      actorId: info.actorId || null,
      clients: [{
        clientId: c.id,
        creds: { user: c.gst_user_id, name: c.name, gstin: c.gstin, selectedReturns: c.selected_returns || [] },
      }],
    };
    const tab = await chrome.tabs.create({ url: 'https://services.gst.gov.in/services/login' });
    job.tabId = tab.id;
    await setActiveJob(job);
    return { started: true, client: c.name, period: info.period_month };
  },

  // 0.8.5: a NIL push is recorded here, not only by the GSTR-1 page — the
  // page may have been closed while the portal was being driven, and then
  // the period never showed as Pushed in Filing Status. Same RPC the page
  // calls (mark_filing_pushed: stamps pushed_at, 'Pushed' unless Filed).
  markGstr1NilPushed: async ({ clientId, period_month, actorId }) => {
    if (!clientId || !period_month) return false;
    return rpc('mark_filing_pushed', {
      p_client_id: clientId, p_return_type: 'GSTR-1', p_period_month: period_month, p_actor: actorId || null,
    });
  },

  // 0.8.6: every GSTR-3B push (filled, partial or failed) is recorded here, by
  // the job's own client and period, as a Push History row — before, only an
  // open GSTR-3B page recorded it, against whatever client it showed. Same
  // REST path and anon key as gstr1_upload_versions (the table's policy is
  // open to public). status: 'ok' for 'filled', else 'partial' / 'failed'; a
  // database trigger turns an 'ok' row into Pushed in Filing Status, so
  // mark_filing_pushed is not called here. portalFilled entries (3.1(a)/(b),
  // left to the portal) are kept with the skipped ones. The content script
  // awaits this and tells the page whether it landed (`recorded`).
  // 0.16.0: also the gate check that let the push start (gate), when the
  // job carries one; a database without that column takes the row without it.
  recordGstr3bPush: async ({ clientId, period_month, actorId, status, summary, filled, skipped, portalFilled, payload, gate }) => {
    if (!clientId || !period_month) return false;
    const row = {
      client_id: clientId,
      period_month,
      actor_id: actorId || null,
      status: status === 'filled' ? 'ok' : status,
      summary: summary || null,
      filled_count: Number(filled) || 0,
      skipped: [...(skipped || []), ...(portalFilled || [])],
      payload: payload || null,
    };
    if (gate) {
      try { await post('gstr3b_push_versions', [{ ...row, gate }]); return true; }
      catch (e) { if (!/gate/.test(String(e && e.message))) throw e; }
    }
    await post('gstr3b_push_versions', [row]);
    return true;
  },

  // 0.8.6: how every GSTR-3B push ends (content.js finishGstr3b): its Push
  // History row (recordGstr3bPush), then the result for the page saying
  // whether that row landed, then the job cleared, in one step of the job
  // slot. pushTabClosed runs in the same slot, so a portal tab closed
  // meanwhile finds either the push unfinished (and reports it) or no job
  // (and writes nothing): never a second row, or the tab's words for a push
  // whose own outcome was known.
  finishGstr3bPush: (outcome) => jobSlot(async () => {
    const { tabId, status, summary, error, filled, skipped, portalFilled } = outcome || {};
    const target = { clientId: (outcome && outcome.clientId) || null, period_month: (outcome && outcome.period_month) || null };
    let recorded = false;
    try { recorded = (await API.recordGstr3bPush(outcome || {})) === true; } catch (e) { recorded = false; }
    await chrome.storage.local.set({ gstk_gstr3b_push_result: {
      ok: status !== 'failed', status, summary, ...(error ? { error } : {}), filled, skipped, portalFilled,
      ...target, recorded, at: Date.now(),
    } });
    const { gstk_active_job: job } = await chrome.storage.local.get('gstk_active_job');
    if (job && job.mode === 'gstr3b_push' && (tabId == null || job.tabId === tabId)) await chrome.storage.local.remove('gstk_active_job');
    return recorded;
  }),

  // Saves one e-invoice pull. With `json` (the portal's GSTR-1 JSON):
  //   - 0.8.7: the JSON must be this client's (gstin) and this period's (fp,
  //     MMYYYY). A portal session left open for another client, or a file for
  //     another month, is 'failed' and no document is saved or marked.
  //   - 0.8.7: the file must have been generated today (IST). The portal
  //     names it returns_<ddmmyyyy>_..., the day it generated the file, and
  //     flag=0 can hand back a file generated days ago, which lacks every
  //     e-invoice auto-populated since. A file from an earlier day is recorded
  //     as status 'stale' with the steps to generate a fresh one, and no
  //     document is saved or marked. A name with no date is taken as today's,
  //     with a warning in the message. einvoice_pulls.generated_on keeps the
  //     date (null when the name gives none).
  //   - its IRN-bearing documents are upserted into einvoice_docs (source
  //     'portal_gstr1'), one row per section, buyer GSTIN, document type and
  //     exact document number (doc_key: upper case, spaces collapsed), so a
  //     credit note and a debit note with the same number are two rows.
  //     first_seen_at is not sent, so the database default stays on insert
  //     and is kept on update. Each carries last_seen_at = now and
  //     gone_at = null (a document back on the draft is no longer gone).
  //   - 0.8.7: once every upsert has succeeded, that client and period's
  //     'portal_gstr1' rows this pull did not see are marked gone_at = now,
  //     never deleted: the IRN stays on record, and the page reads the
  //     document as "IRN lost on the portal" rather than as never e-invoiced.
  //     Which rows went is decided by identity (section, buyer, type, number)
  //     against this pull's own rows, then patched by id, so no PC's clock is
  //     compared with another's.
  //   - 0.8.7: before its first write to einvoice_docs, the pull records
  //     itself in einvoice_pulls as status 'running' ('Pull in progress',
  //     pulled_at = now), and its final status replaces that at the end. The
  //     page refuses to push (or download the JSON) on a running pull, and a
  //     push re-reads the row before it starts, so it never plans on records
  //     half-way through a save. If 'running' cannot be written, nothing is
  //     saved or marked and the pull is 'failed'. A failure part-way through
  //     the save ends 'failed', never left 'running'.
  // Every call (ok / none / stale / pending / failed) records the attempt in
  // einvoice_pulls (source 'portal_gstr1'), with pulled_at = the same `now`
  // the pull stamped on last_seen_at and gone_at. A file for another client
  // or period, or a stale one, writes no document, so it goes straight to
  // its final status.
  // Written for migration 0.8.7's schema (doc_type in the unique key, source
  // in both keys, gone_at, generated_on); an older database refuses the
  // upsert and the pull is 'failed', never saved on the old key.
  // Not in the job slot by itself: content.js reaches it through
  // finishEinvoicePull below, which is.
  saveEinvoicePull: async ({ clientId, period_month, actorId, json, status, message, fileName, excelStep }) => {
    const now = new Date().toISOString();
    let st = status || 'failed';
    let msg = message || null;
    let docsFound = 0;
    let goneMarked = 0;
    let generatedOn = null;
    if (json) {
      generatedOn = einvoiceFileDate(fileName);
      try {
        const wrong = await einvoicePullMismatch(clientId, period_month, json);
        if (wrong) {
          st = 'failed';
          msg = wrong;
        } else if (generatedOn && generatedOn < istDay(now)) {
          st = 'stale';
          msg = einvoiceStaleText(generatedOn, period_month);
        } else {
          const rows = dedupeRows(extractEinvoiceDocs(json).map((d) => ({
            ...d, client_id: clientId, period_month, source: 'portal_gstr1', last_seen_at: now, gone_at: null,
          })), ['section', 'ctin', 'doc_type', 'doc_key']);
          // 'running' first: a push that reads the records from here until
          // the final status is written is refused (it throws if not saved).
          await writeEinvoicePullRow({
            client_id: clientId, period_month, source: 'portal_gstr1', status: 'running', docs_found: 0,
            message: EINVOICE_PULL_RUNNING, pulled_by: actorId || null, pulled_at: now, generated_on: generatedOn,
          });
          docsFound = rows.length;
          for (let i = 0; i < rows.length; i += 500) {
            await upsert('einvoice_docs', 'client_id,period_month,section,ctin,doc_type,doc_key,source', rows.slice(i, i + 500));
          }
          goneMarked = await markEinvoicesGone(clientId, period_month, rows, now);
          st = docsFound ? 'ok' : 'none';
          // 0.8.9: say exactly what the file held, and how it compares with
          // the e-invoice Excel imported for the month (10 Oct 2026: "no
          // document carries an IRN" read as "no e-invoices", when uploads
          // had replaced them on GSTR-1).
          let excel = null;
          try { excel = await einvoiceExcelOnDraft(clientId, period_month, rows); } catch (e) { excel = null; }
          msg = einvoicePullText(period_month, generatedOn, gstr1DocCounts(json), docsFound, excel)
            + (goneMarked ? ' ' + goneMarked + ' e-invoice(s) saved by an earlier pull are no longer on the portal as e-invoices.' : '')
            + (generatedOn ? '' : ' ' + einvoiceNoDateText(fileName));
        }
      } catch (e) {
        st = 'failed';
        docsFound = 0;
        goneMarked = 0;
        msg = 'Could not save the e-invoice documents: ' + ((e && e.message) || e);
      }
    }
    // 0.9.0: what the pull did on the month's GSTR-1 first (its e-invoice details).
    // 0.9.1: an import that landed after the pull stopped waiting is found here
    // (database time against database time: the row is not the baseline one).
    if (excelStep && excelStep.ok && !excelStep.imported && 'baseline' in excelStep) {
      try {
        const latest = await API.einvoiceExcelLatest(clientId, period_month);
        if (latest && latest.status === 'ok' && latest.pulled_at !== excelStep.baseline) {
          excelStep.imported = { docs: latest.docs_found, at: latest.pulled_at, message: latest.message || '' };
        }
      } catch (e) { /* said as not imported */ }
    }
    if (excelStep) msg = einvoiceEndText(excelStep, period_month, msg);
    const pull = {
      client_id: clientId, period_month, source: 'portal_gstr1', status: st, docs_found: docsFound, message: msg,
      pulled_by: actorId || null, pulled_at: now, generated_on: generatedOn,
    };
    try {
      await writeEinvoicePullRow(pull);
    } catch (e) {
      console.warn('[GSTKeeper] einvoice_pulls write failed:', e && e.message);
    }
    // staleRemoved: the same count under its first 0.8.7 name, for a page
    // written against it.
    return { status: st, docsFound, goneMarked, staleRemoved: goneMarked, generatedOn, message: msg };
  },

  // 0.8.7: how every e-invoice pull ends (content.js reportEinvoicePull): the
  // save (saveEinvoicePull), the result for the page, and the job cleared, in
  // one step of the job slot, as finishGstr3bPush does for GSTR-3B.
  // pushTabClosed runs in the same slot, so whichever comes first decides,
  // and the page hears one result:
  //   - the save first: it is done, the page hears its real outcome and the
  //     job is cleared; the closed tab then finds no job and writes nothing.
  //   - the closed tab first: the page hears "Nothing was saved" and the job
  //     is cleared; this then finds no job and saves nothing, so that stays
  //     true (also when the sync was stopped from the popup).
  // A job of another tab or mode (another sync took the slot meanwhile): the
  // pull is still saved (it was checked against its own client and period)
  // and its result written, and that other job is left alone. Never throws.
  // 0.9.0: the e-invoice Excel import recorded for this client and month
  // (einvoice_pulls, source einvoice_excel: one row, replaced by each import,
  // pulled_at = the database's now()), or null. 0.9.1: the pull reads it
  // before pressing the portal's download button and waits for a row that is
  // not that one, so no PC clock is compared with the database's.
  einvoiceExcelLatest: async (clientId, period_month) => {
    const rows = await sel(`einvoice_pulls?client_id=eq.${clientId}&period_month=eq.${enc(period_month)}&source=eq.einvoice_excel&select=status,docs_found,pulled_at,message&limit=1`);
    return (rows && rows[0]) || null;
  },

  finishEinvoicePull: (info) => jobSlot(async () => {
    const i = info || {};
    const target = { clientId: i.clientId || null, period_month: i.period_month || null };
    const { gstk_active_job: job } = await chrome.storage.local.get('gstk_active_job');
    if (!job) {
      return { status: 'failed', docsFound: 0, goneMarked: 0, staleRemoved: 0, generatedOn: null, message: EINVOICE_ENDED, saved: false, ...target };
    }
    let res;
    try {
      res = await API.saveEinvoicePull(i);
    } catch (e) {
      res = { status: 'failed', docsFound: 0, goneMarked: 0, staleRemoved: 0, generatedOn: null, message: 'Could not save the e-invoice documents: ' + ((e && e.message) || e) };
    }
    const gone = Number(res.goneMarked) || 0;
    await chrome.storage.local.set({ gstk_einvoice_pull_result: {
      ok: res.status === 'ok' || res.status === 'none', status: res.status, docsFound: res.docsFound || 0,
      goneMarked: gone, staleRemoved: gone, generatedOn: res.generatedOn || null, message: res.message || '',
      ...target, at: Date.now(),
    } });
    if (job.mode === 'einvoice_pull' && (i.tabId == null || job.tabId === i.tabId)) await chrome.storage.local.remove('gstk_active_job');
    return { ...res, saved: true, ...target };
  }),
};

// What a pull's einvoice_pulls row says while it saves (status 'running').
const EINVOICE_PULL_RUNNING = 'Pull in progress';
// 0.8.7: one einvoice_pulls row (client, period, source). A database without
// generated_on (PGRST204) gets the row without the date; any other failure
// is tried once more the same way. Throws when neither write lands.
async function writeEinvoicePullRow(pull) {
  try {
    await upsert('einvoice_pulls', 'client_id,period_month,source', [pull]);
  } catch (e) {
    const older = { ...pull };
    delete older.generated_on;
    await upsert('einvoice_pulls', 'client_id,period_month,source', [older]);
  }
}

// 0.8.7: the day an e-invoice pull's file was generated, as yyyy-mm-dd, from
// the name of the JSON inside the portal's ZIP (returns_<ddmmyyyy>_R1_
// <gstin>_offline..., the day the portal generated it); null when the name
// carries no such date, or an impossible one.
function einvoiceFileDate(name) {
  const m = /returns_(\d{2})(\d{2})(\d{4})_/i.exec(einvStr(name));
  if (!m) return null;
  const dd = Number(m[1]), mm = Number(m[2]), yyyy = Number(m[3]);
  if (yyyy < 2017 || yyyy > 2100 || mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  const d = new Date(Date.UTC(yyyy, mm - 1, dd));
  if (d.getUTCFullYear() !== yyyy || d.getUTCMonth() !== mm - 1 || d.getUTCDate() !== dd) return null;
  return yyyy + '-' + String(mm).padStart(2, '0') + '-' + String(dd).padStart(2, '0');
}
// The IST calendar day (yyyy-mm-dd) of an ISO instant.
const istDay = (iso) => new Date(Date.parse(iso) + 330 * 60 * 1000).toISOString().slice(0, 10);
const einvDmy = (ymd) => ymd.slice(8, 10) + '-' + ymd.slice(5, 7) + '-' + ymd.slice(0, 4);
// How staff make the portal generate a fresh GSTR-1 JSON for the period.
const EINVOICE_FRESH_STEPS = 'open GSTR-1 for the period on the portal and choose Prepare Offline → Download → Generate JSON file to download';
// 0.9.0: what the pull did on the month's GSTR-1 before reading its file:
// opened it and downloaded its e-invoice details (and whether GST Keeper
// imported them, when, and how many), or why it could not.
function einvoiceExcelStepText(step, period_month) {
  const [mm, yyyy] = String(period_month || '').split('/').map((n) => parseInt(n, 10));
  const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const label = mm && yyyy ? names[mm - 1] + ' ' + yyyy : einvStr(period_month);
  const ist = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t + 330 * 60000).toISOString().slice(11, 16) + ' IST' : ''; };
  if (!step.ok) return 'Could not take the e-invoice details from the portal: ' + (step.note || 'unknown reason') + '.';
  const opened = 'Opened GSTR-1 for ' + label + ' on the portal and downloaded its e-invoice details (Excel)';
  if (!step.imported) {
    return opened + ', but GST Keeper did not import them (its GSTR-1 page was not open, or the file held no e-invoice of this client for this month; the GSTR-1 page says which): import the Excel by hand if the month has e-invoices.';
  }
  const n = Number(step.imported.docs) || 0;
  return opened + '; GST Keeper imported ' + n + ' e-invoice' + (n === 1 ? '' : 's') + ' from them' + (step.imported.at ? ' at ' + ist(step.imported.at) : '') + '.';
}
// The pull's message with what it did on the month's GSTR-1 in front. Once the
// e-invoice details were imported, "Nothing was saved" (a pull that then
// failed, stalled or lost its tab) is about the GSTR-1 file only.
function einvoiceEndText(step, period_month, text) {
  let t = text || '';
  if (step && step.ok && step.imported) t = t.replace(/Nothing was saved/g, 'Nothing from the GSTR-1 file was saved');
  return einvoiceExcelStepText(step, period_month) + (t ? ' ' + t : '');
}
// 0.8.9: how many documents a GSTR-1 JSON holds, per table the pull reads.
function gstr1DocCounts(json) {
  const n = { b2b: 0, cdnr: 0, cdnur: 0, exp: 0 };
  for (const p of (json && json.b2b) || []) n.b2b += ((p && p.inv) || []).length;
  for (const p of (json && json.cdnr) || []) n.cdnr += ((p && p.nt) || []).length;
  n.cdnur = ((json && json.cdnur) || []).length;
  for (const e of (json && json.exp) || []) n.exp += ((e && e.inv) || []).length;
  return n;
}
// The e-invoices the Excel imported for this month lists (cancelled IRNs, which
// the app stores since 30 Nov 2026, are left out), and how many of them the portal's GSTR-1 holds with an IRN
// (same identity as a pulled row). Null when no Excel was imported.
async function einvoiceExcelOnDraft(clientId, period_month, rows) {
  // In pages: the server caps a read at 1,000 rows (as markEinvoicesGone does).
  const xs = [];
  for (let offset = 0; ; offset += 1000) {
    const page = await sel(`einvoice_docs?client_id=eq.${clientId}&period_month=eq.${enc(period_month)}&source=eq.einvoice_excel&or=(irn_status.is.null,irn_status.neq.cancelled)&select=id,section,ctin,doc_type,doc_key&order=id&limit=1000&offset=${offset}`);
    if (!page || !page.length) break;
    xs.push(...page);
    if (page.length < 1000) break;
  }
  if (!xs.length) return null;
  const key = (d) => einvDocKey(d.section, d.ctin, d.doc_type, d.doc_key);
  const onDraft = new Set(rows.map(key));
  return { count: xs.length, onDraft: xs.filter((d) => onDraft.has(key(d))).length };
}
// The pull's result in exact numbers: the period, the file's date, its
// documents per table, how many carry an IRN, and the Excel's e-invoices.
function einvoicePullText(period_month, generatedOn, c, withIrn, excel) {
  const total = c.b2b + c.cdnr + c.cdnur + c.exp;
  const parts = [['B2B', c.b2b], ['CDNR', c.cdnr], ['CDNUR', c.cdnur], ['Exports', c.exp]].filter((x) => x[1]).map((x) => x[0] + ' ' + x[1]).join(', ');
  // 0.9.1: only what the file shows, never more: "none carries an IRN" is about
  // the GSTR-1 file, and the month's e-invoice details (when imported) say how
  // many e-invoices there are and how many of them the file holds with an IRN.
  let t = 'The portal\'s GSTR-1 file for ' + einvStr(period_month) + (generatedOn ? ' (generated ' + einvDmy(generatedOn) + ')' : '')
    + ' holds ' + total + ' document' + (total === 1 ? '' : 's') + (parts ? ' (' + parts + ')' : '') + '; '
    + (withIrn ? withIrn + (withIrn === 1 ? ' of them carries an IRN.' : ' of them carry an IRN.')
      : (total ? 'none of them carries an IRN.' : 'it holds no document.'));
  if (excel && excel.count) {
    const missing = excel.count - excel.onDraft;
    t += ' The month\'s e-invoice details list ' + excel.count + ' e-invoice' + (excel.count === 1 ? '' : 's')
      + (missing
        ? (excel.onDraft ? ': ' + excel.onDraft + ' in the GSTR-1 file with ' + (excel.onDraft === 1 ? 'its' : 'their') + ' IRN, ' + missing : ': ' + missing)
          + (missing === 1 ? ' has' : ' have') + ' no IRN in the GSTR-1 file (an upload replaced ' + (missing === 1 ? 'it' : 'them')
          + ', or auto-population has not run yet).'
        : (excel.count === 1 ? ', in the GSTR-1 file with its IRN.' : ', all in the GSTR-1 file with their IRN.'));
  }
  return t;
}
function einvoiceStaleText(generatedOn, period_month) {
  return 'The portal gave a GSTR-1 JSON generated on ' + einvDmy(generatedOn) + ', not today, so it lacks every e-invoice'
    + ' auto-populated since. Nothing was saved. To get a fresh file, ' + EINVOICE_FRESH_STEPS + ' (' + einvStr(period_month) + '),'
    + ' wait until the portal has generated it (up to 20 minutes), then pull e-invoices again.';
}
function einvoiceNoDateText(fileName) {
  return 'Warning: the portal\'s file name (' + (einvStr(fileName) || 'none') + ') carries no generation date, so GST Keeper could'
    + ' not check that the file is today\'s. If e-invoices were added since it was last generated, ' + EINVOICE_FRESH_STEPS
    + ', wait, then pull again.';
}
// 0.8.7: marks gone_at = now on the client and period's 'portal_gstr1' rows
// whose identity is not among `seen` (this pull's rows, already upserted).
// Read by identity, patched by id in chunks: no timestamp from any PC is
// compared, and a row this pull saw is never marked. Read page by page until
// an empty page, so a server row cap cannot hide a row. Returns how many.
async function markEinvoicesGone(clientId, period_month, seen, now) {
  const keyOf = (r) => einvDocKey(r.section, r.ctin, r.doc_type, r.doc_key);
  const seenKeys = new Set(seen.map(keyOf));
  const scope = 'einvoice_docs?client_id=eq.' + enc(clientId) + '&period_month=eq.' + enc(period_month) + '&source=eq.portal_gstr1';
  const gone = [];
  for (let offset = 0; ;) {
    const page = await sel(scope + '&select=id,section,ctin,doc_type,doc_key&order=id&limit=1000&offset=' + offset);
    if (!Array.isArray(page) || !page.length) break;
    page.forEach((r) => { if (r && r.id && !seenKeys.has(keyOf(r))) gone.push(r.id); });
    offset += page.length;
  }
  for (let i = 0; i < gone.length; i += 100) {
    await patch('einvoice_docs?id=in.(' + gone.slice(i, i + 100).map(enc).join(',') + ')&source=eq.portal_gstr1', { gone_at: now });
  }
  return gone.length;
}

// 0.8.7: why a downloaded GSTR-1 JSON is not this client's or this period's,
// or null when it is. The client's GSTIN is read from the database, not from
// the portal session (which may still be another client's).
async function einvoicePullMismatch(clientId, period_month, json) {
  const [mm, yyyy] = String(period_month || '').split('/');
  const wantFp = String(parseInt(mm, 10) || '').padStart(2, '0') + String(yyyy || '').trim();
  const c = await API.getClient(clientId);
  const wantGstin = einvStr(c && c.gstin).toUpperCase();
  if (!wantGstin) return 'This client has no GSTIN saved in GST Keeper, so the portal\'s GSTR-1 JSON could not be checked. Nothing was saved.';
  const gotGstin = einvStr(json && json.gstin).toUpperCase();
  const gotFp = einvStr(json && json.fp);
  if (gotGstin !== wantGstin) {
    return 'The portal\'s GSTR-1 JSON is for GSTIN ' + (gotGstin || '(none)') + ', not this client\'s ' + wantGstin
      + ' (the portal session may still be another client\'s). Nothing was saved; log out of the portal and pull again.';
  }
  if (gotFp !== wantFp) {
    return 'The portal\'s GSTR-1 JSON is for period ' + (gotFp || '(none)') + ', not ' + wantFp + '. Nothing was saved; pull again.';
  }
  return null;
}

// ── E-invoice (IRN) documents (0.8.4; keep, don't re-send since 0.8.7) ──────
// Plain-JS copy of extractDocs from src/lib/einvoice/einvoice.ts (no bundler
// here) — keep the two in step. extractDocs adds `raw` (the document as the
// portal gave it) for einvoice_docs.
// 0.8.7: a document's identity is its section, buyer GSTIN (upper case; ''
// for exp, cdnur and b2cl), type (INV, or CRN / DBN from ntty) and its number
// exactly as in the JSON, trimmed, upper case, with runs of spaces made one
// (einvExactNo). That number is einvoice_docs.doc_key. The page's normalised
// number (separators and case stripped) only finds "number differs" pairs; it
// never decides what is left out of an upload. attachIrn is gone: the IRN
// fields are never written into an upload.
const einvNum = (v) => { const n = typeof v === 'number' ? v : parseFloat(String(v == null ? '' : v)); return Number.isFinite(n) ? n : 0; };
const einvStr = (v) => (v == null ? '' : String(v)).trim();
const einvArr = (v) => (Array.isArray(v) ? v : []);
const einvRound2 = (n) => Math.round(n * 100) / 100;
const einvExactNo = (docNo) => einvStr(docNo).replace(/\s+/g, ' ').toUpperCase();
const einvDocKey = (section, ctin, docType, docNo) =>
  [einvStr(section).toLowerCase(), einvStr(ctin).toUpperCase(), einvStr(docType).toUpperCase(), einvExactNo(docNo)].join('|');
const einvNoteType = (nt) => (einvStr(nt.ntty != null ? nt.ntty : (nt.typ != null ? nt.typ : 'C')).toUpperCase().startsWith('D') ? 'DBN' : 'CRN');

function extractDocs(json) {
  const j = json || {};
  const out = [];
  const push = (section, docType, docNo, ctin, d, date, pos, raw) => {
    const t = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
    einvArr(d.itms).forEach((it) => {
      const x = (it && it.itm_det) || it || {};
      t.taxable += einvNum(x.txval); t.igst += einvNum(x.iamt); t.cgst += einvNum(x.camt);
      t.sgst += einvNum(x.samt); t.cess += einvNum(x.csamt);
    });
    out.push({
      section,
      doc_type: docType,
      doc_no: einvStr(docNo),
      doc_key: einvExactNo(docNo),
      ctin: einvStr(ctin).toUpperCase(),
      doc_date: einvStr(date) || null,
      irn: einvStr(d.irn) || null,
      irn_date: einvStr(d.irngendate) || null,
      inv_typ: einvStr(d.inv_typ != null ? d.inv_typ : d.typ) || null,
      pos: einvStr(pos) || null,
      doc_value: einvRound2(einvNum(d.val)),
      taxable: einvRound2(t.taxable),
      igst: einvRound2(t.igst),
      cgst: einvRound2(t.cgst),
      sgst: einvRound2(t.sgst),
      cess: einvRound2(t.cess),
      raw: raw || d,
    });
  };
  einvArr(j.b2b).forEach((p) => einvArr(p.inv).forEach((inv) => push('b2b', 'INV', inv.inum, p.ctin, inv, inv.idt, inv.pos)));
  einvArr(j.cdnr).forEach((p) => einvArr(p.nt).forEach((nt) => push('cdnr', einvNoteType(nt), nt.nt_num, p.ctin, nt, nt.nt_dt, nt.pos)));
  einvArr(j.cdnur).forEach((nt) => push('cdnur', einvNoteType(nt), nt.nt_num, '', nt, nt.nt_dt, nt.pos));
  einvArr(j.exp).forEach((e) => einvArr(e.inv).forEach((inv) => push('exp', 'INV', inv.inum, '', { ...inv, typ: e.exp_typ }, inv.idt, null, inv)));
  einvArr(j.b2cl).forEach((s) => einvArr(s.inv).forEach((inv) => push('b2cl', 'INV', inv.inum, '', inv, inv.idt, s.pos)));
  return out.filter((d) => d.doc_key);
}
const extractEinvoiceDocs = (portalJson) => extractDocs(portalJson).filter((d) => !!d.irn);

// 0.8.7: a copy of the books `json` with every document named in `keep` left
// out — { section, ctin, doc_type, doc_no } as the page read them from the
// stored JSON, matched on the exact identity above (b2b inv[].inum, cdnr
// nt[].nt_num with its ntty, cdnur[].nt_num, exp inv[].inum, b2cl inv[].inum).
// A buyer, export or B2CL group left with no document goes, and so does a
// section left empty. Nothing else changes: other documents, other sections,
// HSN (Table 12) and Table 13 go up exactly as stored, and no IRN field is
// added. kept: documents left out. unmatched: keep entries that named no
// document here (the push still goes ahead; the page is told how many).
function keepEinvoices(json, keep) {
  const wanted = new Set();
  einvArr(keep).forEach((k) => {
    if (k && typeof k === 'object') wanted.add(einvDocKey(k.section, k.ctin, k.doc_type, k.doc_no));
  });
  if (!wanted.size || !json || typeof json !== 'object') return { json, kept: 0, unmatched: wanted.size };
  const copy = JSON.parse(JSON.stringify(json));
  const hit = new Set();
  let kept = 0;
  const leaveOut = (key) => {
    if (!wanted.has(key)) return false;
    hit.add(key);
    kept += 1;
    return true;
  };
  // Grouped sections: drop matched documents from each group's list, then a
  // group that lost documents and has none left, then the section if empty.
  const grouped = (section, listKey, ctinOf, typeOf, noOf) => {
    if (!Array.isArray(copy[section])) return;
    let touched = false;
    copy[section] = copy[section].filter((g) => {
      if (!g || !Array.isArray(g[listKey])) return true;
      const before = g[listKey].length;
      g[listKey] = g[listKey].filter((d) => !(d && leaveOut(einvDocKey(section, ctinOf(g), typeOf(d), noOf(d)))));
      if (g[listKey].length === before) return true;
      touched = true;
      return g[listKey].length > 0;
    });
    if (touched && !copy[section].length) delete copy[section];
  };
  grouped('b2b', 'inv', (g) => g.ctin, () => 'INV', (d) => d.inum);
  grouped('cdnr', 'nt', (g) => g.ctin, (d) => einvNoteType(d), (d) => d.nt_num);
  grouped('exp', 'inv', () => '', () => 'INV', (d) => d.inum);
  grouped('b2cl', 'inv', () => '', () => 'INV', (d) => d.inum);
  if (Array.isArray(copy.cdnur)) {
    const before = copy.cdnur.length;
    copy.cdnur = copy.cdnur.filter((d) => !(d && leaveOut(einvDocKey('cdnur', '', einvNoteType(d), d.nt_num))));
    if (copy.cdnur.length !== before && !copy.cdnur.length) delete copy.cdnur;
  }
  return { json: kept ? copy : json, kept, unmatched: wanted.size - hit.size };
}

// ---- GSTR-2B Excel capture (to-disk download) ------------------------------
// The GSTR-2B Excel downloads via a direct URL (not a JS blob), so the page hook
// can't see it. While a 'twob' pull is active, watch chrome.downloads, re-fetch
// the file with the user's logged-in session (cookies via host_permissions), and
// hand the bytes to the app. The downloaded file is left on disk untouched (the
// user keeps it for their client folder).
function abToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

// ---- 0.18.3: the Table 8A file read back from the disk --------------------
// The 8A pull's download (recorded in G8A_SEEN_KEY by onCreated below) is read
// back once the browser has saved it, through an offscreen page (fetch cannot
// read file:// addresses; an extension page's XMLHttpRequest can, when
// "Allow access to file URLs" is on). Only that one download, only while the
// 8A job runs; every other download is left alone.
const G8A_SEEN_KEY = 'gstk_g8a_seen';
function g8aFileUrl(path) {
  const p = String(path || '').replace(/\\/g, '/');
  const abs = /^[A-Za-z]:\//.test(p) ? '/' + p : p; // C:/x -> /C:/x
  return 'file://' + abs.split('/').map((seg, i) => (i === 1 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg))).join('/');
}
async function g8aReadDisk(path) {
  if (!chrome.offscreen) throw new Error('this Chrome has no offscreen pages');
  let open = false;
  try { open = chrome.runtime.getContexts ? (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length > 0 : false; } catch (e) { open = false; }
  if (!open) {
    try { await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['BLOBS'], justification: 'Read back the GSTR-9 Table 8A file the portal downloaded' }); }
    catch (e) { if (!/single offscreen|already/i.test(String(e && e.message))) throw e; }
  }
  const resp = await chrome.runtime.sendMessage({ gstkReadFile: g8aFileUrl(path) });
  if (!resp || !resp.ok) throw new Error((resp && resp.error) || 'the offscreen page did not answer');
  return resp;
}
async function g8aOnDownloadDone(delta) {
  try {
    if (!delta || !delta.state || delta.state.current === 'in_progress') return;
    const o = await chrome.storage.local.get([G8A_SEEN_KEY, 'gstk_g8a_result', 'gstk_active_job']);
    const seen = o[G8A_SEEN_KEY];
    const job = o.gstk_active_job;
    if (!seen || seen.id !== delta.id || !job || job.mode !== 'gstr9_8a_pull') return;
    const put = async (patch) => {
      const now = (await chrome.storage.local.get(G8A_SEEN_KEY))[G8A_SEEN_KEY];
      if (now && now.id === seen.id) await chrome.storage.local.set({ [G8A_SEEN_KEY]: { ...now, ...patch } });
    };
    if (delta.state.current === 'interrupted') { await put({ disk: 'the download stopped (' + ((delta.error && delta.error.current) || 'interrupted') + ')' }); return; }
    if (delta.state.current !== 'complete') return;
    const r = o.gstk_g8a_result;
    if (r && r.downloadId === seen.id) { await put({ disk: 'not needed (fetched)' }); return; }
    const [it] = await chrome.downloads.search({ id: seen.id });
    if (!it || !it.filename) { await put({ disk: 'saved, but the browser did not say where' }); return; }
    let allowed = true;
    try { if (chrome.extension && chrome.extension.isAllowedFileSchemeAccess) allowed = await chrome.extension.isAllowedFileSchemeAccess(); } catch (e) { allowed = true; }
    if (!allowed) { await put({ disk: 'not read: turn on "Allow access to file URLs" for GST Keeper on chrome://extensions' }); return; }
    let got = null;
    try { got = await g8aReadDisk(it.filename); }
    catch (e) { await put({ disk: 'not read: ' + ((e && e.message) || e) }); return; }
    const head = atob(String(got.b64 || '').slice(0, 8));
    const isZip = head.charCodeAt(0) === 0x50 && head.charCodeAt(1) === 0x4b;
    const isJson = /^\s*[{[]/.test(head);
    if (!isZip && !isJson) { await put({ disk: 'read, but not a ZIP, Excel or JSON' }); return; }
    const name = String(it.filename).split(/[\\/]/).pop();
    const mime = isJson ? 'application/json' : /\.zip$/i.test(name) ? 'application/zip' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    await chrome.storage.local.set({ gstk_g8a_result: {
      clientId: seen.clientId, period: seen.period, fileB64: 'data:' + mime + ';base64,' + got.b64,
      fileName: name, at: Date.now(), via: 'disk', downloadId: seen.id,
    } });
    await put({ disk: 'read ' + Math.max(1, Math.round((got.size || 0) / 1024)) + ' KB' });
  } catch (e) { /* diagnostic only; the page records what it saw */ }
}
if (chrome.downloads && chrome.downloads.onChanged) chrome.downloads.onChanged.addListener(g8aOnDownloadDone);

if (chrome.downloads && chrome.downloads.onCreated) {
chrome.downloads.onCreated.addListener(async (item) => {
  try {
    const { gstk_active_job: job } = await chrome.storage.local.get('gstk_active_job');
    if (!job || !job.clients) return;
    // 0.19.5: the same file for the year pull (step einvyr_excel), the same checks.
    if (job.mode === 'einvoice_year_pull') { await einvYearOnDownload(item, job); return; }
    // 0.9.0: the e-invoice details (Excel) the pull downloads from the month's GSTR-1.
    if (job.mode === 'einvoice_pull') {
      if (job.step !== 'einvoice_excel') return;
      const url0 = item.finalUrl || item.url || '';
      // 0.9.1: only the portal's own download, from the GSTR-1 page, and only a workbook or ZIP.
      let host0 = '';
      try { host0 = new URL(url0).hostname; } catch (e) { return; }
      if (!/^https?:/i.test(url0) || !/(^|\.)gst\.gov\.in$/i.test(host0)) return;
      if (item.referrer && !/^https:\/\/return\.gst\.gov\.in\//i.test(item.referrer)) return;
      if (!/\.(xlsx|xls|zip)(\?|$)|einv|e-invoice/i.test((item.filename || '') + ' ' + url0)) return;
      const r0 = await fetch(url0, { credentials: 'include' });
      if (!r0.ok) return;
      const b0 = await r0.arrayBuffer();
      if (!b0 || b0.byteLength < 100) return;
      const head0 = new Uint8Array(b0, 0, 2);
      if (head0[0] !== 0x50 || head0[1] !== 0x4b) return; // "PK": an .xlsx or a ZIP
      const c0 = job.clients[job.idx || 0];
      if (!c0) return;
      const mime0 = r0.headers.get('content-type') || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      await chrome.storage.local.set({ gstk_einvoice_excel_result: {
        clientId: c0.clientId, gstin: (c0.creds && c0.creds.gstin) || '', period_month: job.period,
        fileB64: 'data:' + mime0 + ';base64,' + abToBase64(b0), fileName: (item.filename || '').split(/[\\/]/).pop() || ('EINV_' + c0.clientId + '.xlsx'),
        at: Date.now(), via: 'download',
      } });
      return;
    }
    // 0.18.0: the Table 8A document details (an Excel or a ZIP) the GSTR-9
    // 8A pull downloads; content.js keeps it with the page's own Blob, if any.
    // 0.18.3: seen live, the portal hands the ZIP straight to the browser and
    // fetching its address again brought nothing. So what the browser did is
    // recorded (G8A_SEEN, read into the row's status), the address is fetched
    // again only on gst.gov.in, and once the browser has saved the file it is
    // read back from the disk (g8aOnDownloadDone below).
    if (job.mode === 'gstr9_8a_pull') {
      if (job.step !== 'gstr9_8a_pull') return;
      const c8 = job.clients[job.idx || 0];
      if (!c8) return;
      const url8 = item.finalUrl || item.url || '';
      let u8 = null;
      try { u8 = new URL(url8); } catch (e) { return; }
      const portal8 = /^https?:$/.test(u8.protocol) && /(^|\.)gst\.gov\.in$/i.test(u8.hostname);
      const fromPortal = portal8 || /^blob:https:\/\/[^/]*\.gst\.gov\.in\//i.test(url8) || /^https:\/\/[^/]*\.gst\.gov\.in\//i.test(item.referrer || '');
      if (!fromPortal) return;
      const seen = {
        id: item.id, at: Date.now(), clientId: c8.clientId, period: job.period,
        from: u8.protocol === 'blob:' ? 'the page (blob)' : u8.hostname + u8.pathname.slice(0, 120),
        name: (item.filename || '').split(/[\\/]/).pop() || null, fetch: null, disk: null,
      };
      await chrome.storage.local.set({ [G8A_SEEN_KEY]: seen });
      if (!portal8) return; // a Blob, or a file from elsewhere: read back from the disk once saved
      try {
        const r8 = await fetch(url8, { credentials: 'include' });
        const b8 = r8.ok ? await r8.arrayBuffer() : null;
        const h8 = b8 && b8.byteLength >= 100 ? new Uint8Array(b8, 0, 2) : null;
        const json8 = !!h8 && (h8[0] === 0x7b || h8[0] === 0x5b); // "{" or "["
        if (!r8.ok) seen.fetch = 'HTTP ' + r8.status;
        else if (!h8) seen.fetch = 'empty (' + (b8 ? b8.byteLength : 0) + ' bytes)';
        else if (!(h8[0] === 0x50 && h8[1] === 0x4b) && !json8) seen.fetch = 'not a ZIP, Excel or JSON (' + (r8.headers.get('content-type') || 'no type') + ')';
        else {
          seen.fetch = 'ok';
          const mime8 = json8 ? 'application/json' : (r8.headers.get('content-type') || 'application/octet-stream');
          await chrome.storage.local.set({ gstk_g8a_result: {
            clientId: c8.clientId, period: job.period, fileB64: 'data:' + mime8 + ';base64,' + abToBase64(b8),
            fileName: seen.name, at: Date.now(), via: 'download', downloadId: item.id,
          } });
        }
      } catch (e) { seen.fetch = 'error: ' + ((e && e.message) || e); }
      const cur8 = (await chrome.storage.local.get(G8A_SEEN_KEY))[G8A_SEEN_KEY];
      if (cur8 && cur8.id === seen.id) await chrome.storage.local.set({ [G8A_SEEN_KEY]: { ...cur8, fetch: seen.fetch } });
      return;
    }
    if (job.mode !== 'twob' && job.mode !== 'twoa') return;
    const is2a = job.mode === 'twoa';
    const fileUrl = item.finalUrl || item.url || '';
    const hint = (item.filename || '') + ' ' + fileUrl;
    const looksLikeMatch = is2a
      ? ((/\.(xlsx|xls|zip)(\?|$)/i.test(hint) || /gstr-?2a|gstr2a/i.test(hint)))
      : ((/\.(xlsx|xls|zip)(\?|$)/i.test(hint) || /gstr-?2b|gstr2b/i.test(hint)));
    if (!looksLikeMatch || !/^https?:/i.test(fileUrl)) return; // blob:/data: handled in-page
    const resp = await fetch(fileUrl, { credentials: 'include' });
    if (!resp.ok) return;
    const buf = await resp.arrayBuffer();
    if (!buf || buf.byteLength < 100) return;
    const mime = resp.headers.get('content-type') || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const dataUrl = 'data:' + mime + ';base64,' + abToBase64(buf);
    const cur = job.clients[job.idx || 0];
    if (!cur) return;
    const resultKey = is2a ? 'gstk_twoa_result' : 'gstk_twob_result';
    const fileNamePrefix = is2a ? 'GSTR2A_' : 'GSTR2B_';
    await chrome.storage.local.set({ [resultKey]: {
      ok: true, clientId: cur.clientId, gstin: (cur.creds && cur.creds.gstin) || '', period: job.period,
      fileB64: dataUrl, fileName: item.filename || (fileNamePrefix + cur.clientId + '.xlsx'), at: Date.now(),
    } });
  } catch (e) { /* ignore — the in-page path or a timeout will report */ }
});
}

// ── Watchdog (0.5.0) ────────────────────────────────────────────────────────
// A job used to be dropped silently by the next page load once it had been
// idle 10 minutes (or run 3 hours). Now an alarm checks every minute: a
// client stuck for 10 minutes is recorded in the run ledger (CAPTCHA not
// typed, or stalled) and the run moves on to the next client; a run past
// 3 hours is closed as abandoned with every remaining client recorded.
const WATCHDOG = 'gstk-watchdog';
const IDLE_LIMIT_MS = 10 * 60 * 1000;
const RUN_LIMIT_MS = 3 * 60 * 60 * 1000;
function armWatchdog() {
  try { chrome.alarms.create(WATCHDOG, { periodInMinutes: 1 }); } catch (e) { /* alarms unavailable */ }
}
async function watchdogTick() {
  const { gstk_active_job: job } = await chrome.storage.local.get('gstk_active_job');
  if (!job) { try { chrome.alarms.clear(WATCHDOG); } catch (e) { /* ignore */ } return; }
  // A filed-return pull (round 2): ended and reported on the same rule as the
  // content script's, even when no portal page loads to notice it.
  if (job.mode === 'returnpdf') {
    const why = await returnPullStale(job);
    if (why) { await endedReturnPull(job, why); await chrome.storage.local.remove('gstk_active_job'); }
    return;
  }
  // Only notices runs (they carry a ledger run id); every other sync keeps the
  // content script's old rule (dropped on the next page load after 10 idle
  // minutes or 3 hours), exactly as content.js expects.
  if (!job.runId) return;
  const now = Date.now();
  const clients = job.clients || [];
  const idx = job.idx || 0;
  const cur = clients[idx];
  const idle = now - (job.lastActivityAt || job.startedAt || now);
  // An agent job or a scheduled job (job.runner, runner.js): the agent or the
  // runner owns the CAPTCHA wait and the run. A step stuck for 10 minutes is
  // recorded and the job dropped; the agent or the runner sees it go.
  if (job.agent || job.runner) {
    if (job.step === 'login' || idle < IDLE_LIMIT_MS || !cur) return;
    await API.logStep(job.runId, cur.clientId, job.step || 'notices', 'failed', 'stalled',
      'No progress for 10 minutes on step ' + job.step + '.');
    await chrome.storage.local.remove('gstk_active_job');
    return;
  }
  if (now - (job.startedAt || now) > RUN_LIMIT_MS) {
    for (let i = idx; i < clients.length; i++) {
      await API.logStep(job.runId, clients[i].clientId, job.step === 'login' ? 'login' : (job.step || 'notices'), 'skipped', 'stalled', 'Run stopped after 3 hours before reaching this client.');
    }
    await API.runFinish(job.runId, 'abandoned', 'Stopped after 3 hours.');
    await chrome.storage.local.remove('gstk_active_job');
    notify('gstk-run', 'GST Keeper: sync stopped', 'The sync ran for 3 hours and was stopped. ' + (clients.length - idx) + ' client(s) were not reached; they are marked in the run ledger.');
    return;
  }
  if (idle < IDLE_LIMIT_MS || !cur) return;
  const atLogin = job.step === 'login';
  await API.logStep(job.runId, cur.clientId, atLogin ? 'login' : (job.step || 'notices'), 'failed',
    atLogin ? 'captcha_timeout' : 'stalled',
    atLogin ? 'No CAPTCHA entered for 10 minutes — moved on.' : 'No progress for 10 minutes on step ' + job.step + ' — moved on.');
  job.idx = idx + 1;
  delete job.captchaRetry;
  job.retries = 0;
  job.lastActivityAt = now;
  if (job.idx >= clients.length) {
    await API.runFinish(job.runId, 'done', 'Last client stalled.');
    await chrome.storage.local.remove('gstk_active_job');
    return;
  }
  job.periodIdx = 0;
  if (Array.isArray(job.periods)) job.period = job.periods[0];
  job.step = 'logout';
  await chrome.storage.local.set({ gstk_active_job: job });
  if (job.tabId != null) {
    try { await chrome.tabs.update(job.tabId, { url: 'https://services.gst.gov.in/services/logout' }); } catch (e) { /* tab closed */ }
  }
  notify('gstk-run', 'GST Keeper: moved on', (cur.creds && cur.creds.name ? cur.creds.name : 'A client') + ' made no progress for 10 minutes and was skipped.');
}
function notify(id, title, message) {
  try { chrome.notifications.create(id, { type: 'basic', iconUrl: 'icon128.png', title, message, priority: 1 }); } catch (e) { /* ignore */ }
}
if (chrome.alarms && chrome.alarms.onAlarm) {
  // Inside the job slot: its read, ledger write and write-back never interleave with a new start.
  chrome.alarms.onAlarm.addListener((a) => { if (a.name === WATCHDOG) jobSlot(watchdogTick).catch(() => {}); });
}
// ── 0.19.5: e-invoice details (Excel) for a year (mode einvoice_year_pull) ──
// The file the portal downloads on the month's GSTR-1, caught as the per-month
// pull's (chrome.downloads.onCreated above, the same checks), for the job's
// current month; content.js waits for it in gstk_einvoice_excel_result.
async function einvYearOnDownload(item, job) {
  if (job.step !== 'einvyr_excel') return;
  const url0 = item.finalUrl || item.url || '';
  let host0 = '';
  try { host0 = new URL(url0).hostname; } catch (e) { return; }
  if (!/^https?:/i.test(url0) || !/(^|\.)gst\.gov\.in$/i.test(host0)) return;
  if (item.referrer && !/^https:\/\/return\.gst\.gov\.in\//i.test(item.referrer)) return;
  if (!/\.(xlsx|xls|zip)(\?|$)|einv|e-invoice/i.test((item.filename || '') + ' ' + url0)) return;
  const r0 = await fetch(url0, { credentials: 'include' });
  if (!r0.ok) return;
  const b0 = await r0.arrayBuffer();
  if (!b0 || b0.byteLength < 100) return;
  const head0 = new Uint8Array(b0, 0, 2);
  if (head0[0] !== 0x50 || head0[1] !== 0x4b) return; // "PK": an .xlsx or a ZIP
  const c0 = job.clients[job.idx || 0];
  if (!c0) return;
  const mime0 = r0.headers.get('content-type') || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  await chrome.storage.local.set({ gstk_einvoice_excel_result: {
    clientId: c0.clientId, gstin: (c0.creds && c0.creds.gstin) || '', period_month: job.period,
    fileB64: 'data:' + mime0 + ';base64,' + abToBase64(b0), fileName: (item.filename || '').split(/[\\/]/).pop() || ('EINV_' + c0.clientId + '.xlsx'),
    at: Date.now(), via: 'download',
  } });
}
// Its portal tab closed: the report hears every month's outcome, those not
// reached marked failed, and the job ends.
async function einvYearTabClosed(job) {
  const y = (job.einvYear && Array.isArray(job.einvYear.outcomes)) ? job.einvYear : { outcomes: [] };
  const periods = Array.isArray(job.periods) && job.periods.length ? job.periods : [job.period];
  const stopped = 'The portal tab was closed before the pull finished.';
  const outcomes = y.outcomes.slice();
  for (const p of periods) {
    if (outcomes.some((o) => o.period === p)) continue;
    outcomes.push({ period: p, status: 'failed', note: stopped + ' Nothing more was downloaded; click Pull again on the report to fetch the remaining months.', docs: null });
  }
  const order = (p) => { const i = periods.indexOf(p); return i < 0 ? periods.length : i; };
  outcomes.sort((a, b) => order(a.period) - order(b.period));
  const c = (job.clients && job.clients[job.idx || 0]) || {};
  await chrome.storage.local.set({ gstk_einvoice_year_result: {
    ok: false, clientId: c.clientId || job.clientId || null, periods: outcomes, stopped, tabClosed: true, at: Date.now(),
  } });
  await chrome.storage.local.remove('gstk_active_job');
}
// ── A push whose portal tab was closed (0.8.6) ──────────────────────────────
// A GSTR-1 upload, NIL, Refresh errors or GSTR-3B push reports from its own
// portal tab; closed before that, the page waited for a result for ever. Now
// it hears that the tab went (`tabClosed`: the outcome is unknown, not a
// failure). Nothing is written to gstr3b_push_versions, and gstr1_data only
// for a JSON upload whose file was attached (its Upload History snapshot is
// there): it is saved 'failed' with words the GSTR-1 page offers Refresh
// errors for, which can then record what the portal did with the file.
// 0.8.7: an e-invoice pull too. Its page hears a failed pull marked
// tabClosed, and nothing is written (einvoice_docs and einvoice_pulls keep
// the last pull that finished). Its save runs in this same slot
// (finishEinvoicePull), so a tab closed while it is saving waits for it,
// then finds no job and writes nothing: the page hears the save's outcome.
const PUSH_RESULT_KEYS = {
  gstr1_upload: 'gstk_gstr1_upload_result', gstr1_refresh: 'gstk_gstr1_upload_result', gstr3b_push: 'gstk_gstr3b_push_result',
  einvoice_pull: 'gstk_einvoice_pull_result',
};
const PRETOP_PREFIX = 'gstk_gstr1_pretop_';
const PUSH_TAB_CLOSED = 'The portal tab was closed before the push finished. Check the portal and push again.';
const PUSH_TAB_CLOSED_UPLOAD = 'Portal tab closed during the upload; outcome unknown. Use Refresh errors once the portal shows a result.';
const REFRESH_TAB_CLOSED = 'The portal tab was closed before Refresh errors finished. Nothing was changed; click Refresh errors again.';
const EINVOICE_TAB_CLOSED = 'The portal tab was closed before the e-invoice pull finished. Nothing was saved; pull e-invoices again.';
// startGstr1Upload: the stored return is not the version the e-invoice plan
// was made on (0.8.7, basisUpdatedAt).
const EINVOICE_BASIS_CHANGED = 'This return changed after the e-invoice plan was made. Reload it and click Upload again.';
// What finishEinvoicePull answers when the pull's job was already gone (its
// tab closed first, or the sync stopped from the popup): nothing is saved.
const EINVOICE_ENDED = 'The e-invoice pull ended (its portal tab was closed, or the sync was stopped) before its documents were saved. Nothing was saved; pull e-invoices again.';
// What a GSTR-1 upload's result says about e-invoices left out (0.8.7).
const einvoiceTally = (g) => ({ einvoiceKept: Number(g && g.einvoiceKept) || 0, einvoiceKeepUnmatched: Number(g && g.einvoiceKeepUnmatched) || 0 });
async function pushTabClosed(tabId) {
  const { gstk_active_job: job, gstk_portal_login_status: loginStatus } = await chrome.storage.local.get(['gstk_active_job', 'gstk_portal_login_status']);
  if (job && job.mode === 'login' && job.tabId === tabId) {
    const c = job.clients && job.clients[0];
    if (!loginStatus || loginStatus.requestId !== (job.requestId || null) || !['success', 'failed'].includes(loginStatus.status)) {
      await chrome.storage.local.set({ gstk_portal_login_status: {
        requestId: job.requestId || null, clientId: c && c.clientId, clientName: c && c.creds && c.creds.name,
        status: 'closed', at: Date.now(),
      } });
    }
    await chrome.storage.local.remove('gstk_active_job');
    return;
  }
  // 0.20.0: a queued Pull whose tab was closed: the running job and the rest
  // are reported (failed, not run), then its own mode's handling below; a
  // plain section pull's job is removed (its tab is gone).
  if (job && job.pullQueue && job.tabId === tabId) {
    await pullQueueEnd(job, 'the portal tab was closed');
    if (job.mode !== 'einvoice_year_pull') { await chrome.storage.local.remove('gstk_active_job'); return; }
  }
  // 0.15.0: a filed-return pull whose tab was closed says which returns it
  // did and which it did not reach.
  if (job && job.mode === 'returnpdf' && job.tabId === tabId) {
    await endedReturnPull(job, 'the portal tab was closed before this return was pulled', { tabClosed: true });
    await chrome.storage.local.remove('gstk_active_job');
    return;
  }
  // 0.19.5: a year of e-invoice details whose tab was closed.
  if (job && job.mode === 'einvoice_year_pull' && job.tabId === tabId) { await einvYearTabClosed(job); return; }
  const key = job && PUSH_RESULT_KEYS[job.mode];
  if (!key || job.tabId !== tabId) return;
  const c = (job.clients && job.clients[job.idx || 0]) || {};
  const target = { clientId: c.clientId || null, period_month: job.period || null };
  if (job.mode === 'einvoice_pull') {
    // 0.9.1: an e-invoice Excel already imported by this pull is said, not denied.
    const message = job.einvExcel ? einvoiceEndText(job.einvExcel, job.period, EINVOICE_TAB_CLOSED) : EINVOICE_TAB_CLOSED;
    await chrome.storage.local.set({ [key]: {
      ok: false, status: 'failed', docsFound: 0, goneMarked: 0, staleRemoved: 0, generatedOn: null, message, tabClosed: true, ...target, at: Date.now(),
    } });
    await chrome.storage.local.remove('gstk_active_job');
    return;
  }
  const g = job.gstr1 || {};
  let text = job.mode === 'gstr1_refresh' ? REFRESH_TAB_CLOSED : PUSH_TAB_CLOSED;
  if (job.mode === 'gstr1_upload' && !g.nil && g.rowId
    && (await chrome.storage.local.get(PRETOP_PREFIX + g.rowId))[PRETOP_PREFIX + g.rowId]) {
    const saved = await API.saveGstr1UploadResult({ rowId: g.rowId, status: 'failed', summary: PUSH_TAB_CLOSED_UPLOAD, errors: null,
      actorId: job.actorId || null, einvoiceKept: g.einvoiceKept })
      .then(() => true, () => false);
    if (saved) text = PUSH_TAB_CLOSED_UPLOAD;
  }
  const result = {
    ok: false, status: 'failed', error: text, summary: text, tabClosed: true, ...target, at: Date.now(),
  };
  if (job.mode === 'gstr3b_push') Object.assign(result, { filled: 0, skipped: [], portalFilled: [], recorded: false });
  else result.errors = [];
  if (job.mode === 'gstr1_upload' && !g.nil) Object.assign(result, einvoiceTally(g));
  await chrome.storage.local.set({ [key]: result });
  await chrome.storage.local.remove('gstk_active_job');
}
// In the job slot, so it never interleaves with a new start or the watchdog.
if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => { jobSlot(() => pushTabClosed(tabId)).catch(() => {}); });
}

if (chrome.notifications && chrome.notifications.onClicked) {
  // Clicking the CAPTCHA notice brings the sync tab forward.
  chrome.notifications.onClicked.addListener(async (id) => {
    if (id !== 'gstk-captcha') return;
    const { gstk_active_job: job } = await chrome.storage.local.get('gstk_active_job');
    if (job && job.tabId != null) {
      try {
        const tab = await chrome.tabs.update(job.tabId, { active: true });
        if (tab && tab.windowId != null) await chrome.windows.update(tab.windowId, { focused: true });
      } catch (e) { /* tab closed */ }
    }
  });
}

const NO_LOGIN_STARTS = new Set(['startEinvoiceStatus']);

// 0.21.6: who may call what. A message reaches this worker from three kinds of
// sender, and each may call only what it needs:
//  - 'extension': the extension's own pages (the popup, the offscreen page):
//    no tab, and an address inside this extension. Everything but the password.
//  - 'app': appbridge.js on a GST Keeper tab (config.js APP_ORIGINS): only the
//    starts the app asks for, and whether a filed-return pull still runs.
//  - 'portal': content.js / filedpdf.js on a *.gst.gov.in tab: the job's own
//    reads and writes; the saved portal password only for the running job's
//    own tab and its clients.
// Any other sender (another origin, another extension) is refused.
const APP_FNS = new Set([
  'returnPullStatus', 'startAllClientsSectionPull', 'startEinvoicePull', 'startFilingOpen', 'startGstr1RefreshErrors',
  'startGstr1Upload', 'startGstr3bPush', 'startLedgerPull', 'startNoticeOpen', 'startPortalLogin', 'startReturnPull',
  'startSectionPull', 'startTwoAPull', 'startTwobPull',
]);
const PORTAL_FNS = new Set([
  'whoami', 'focusTab', 'backgroundTab', 'annualFilingLockState', 'annualFilingWarningPassed',
  'clearCaptchaNotice', 'einvoiceExcelLatest', 'endReturnPull', 'fetchCrossOriginAsBase64', 'getDnrDebug',
  'getFiledReturnHead', 'getPortalPassword', 'ingest', 'ingestApplications', 'knownDocs', 'logClientSync', 'logStep',
  'loginIssueSet', 'loginOk', 'markGstr1NilPushed', 'noticeDetails', 'noticesNeedingDetail', 'notifyCaptcha', 'patchNoticeFields',
  'patchRefundDocument', 'pullQueueNext', 'pwRefusalCheck', 'pwRefusalClear', 'pwRefusalMark', 'recordFiledPull',
  'recordPullDone', 'recordPullFailure', 'recordRecoPull', 'recordRecoPullFailed', 'replaceCaseFolderItems', 'replaceCashLedgerEntries', 'replaceChallans', 'replaceCreditLedgerTxns',
  'replaceCreditReversalReclaimEntries', 'replaceLiabilityLedgerEntries', 'replaceRcmLiabilityItcEntries',
  'reportFiledPull', 'runFinish', 'runnerEndJob', 'saveVendorEinvoiceLookup', 'saveVendorGstinLookup',
  'updateVendorLookupRun', 'uploadPdf', 'upsertFiledReturn', 'upsertTaxpayerProfile',
  'saveGstr1UploadResult', 'finishGstr3bPush', 'finishEinvoicePull',
]);
const originOf = (u) => { try { return new URL(u).origin; } catch (e) { return null; } };
function senderKind(sender) {
  if (!sender) return null;
  if (chrome.runtime.id && sender.id && sender.id !== chrome.runtime.id) return null;
  const own = chrome.runtime.id ? 'chrome-extension://' + chrome.runtime.id : null;
  const origin = sender.origin || (sender.url ? originOf(sender.url) : null);
  if (!sender.tab) {
    // An extension page (no tab). Its address, when Chrome gives one, is this extension's.
    if (sender.url && own && origin !== own) return null;
    return 'extension';
  }
  if (own && origin === own) return 'extension'; // the popup opened in a tab
  if (sender.frameId != null && sender.frameId !== 0) return null; // the content scripts run in the top frame only
  const apps = (GSTK_CONFIG.APP_ORIGINS || []);
  if (origin && apps.includes(origin)) return 'app';
  if (origin && /^https:\/\/([a-z0-9-]+\.)*gst\.gov\.in$/i.test(origin)) return 'portal';
  return null;
}
// The saved portal password goes only to the running job's own portal tab, for one of its clients.
async function passwordAllowed(sender, clientId) {
  const { gstk_active_job: job } = await chrome.storage.local.get('gstk_active_job');
  if (!job || job.tabId == null || !sender.tab || sender.tab.id !== job.tabId) return false;
  if (Array.isArray(job.clients) && !job.clients.some((c) => c && c.clientId === clientId)) return false;
  return true;
}
const PASSWORD_FNS = new Set(['getPortalPassword']);
function fnAllowed(kind, fn) {
  if (kind === 'extension') return true;
  if (kind === 'app') return APP_FNS.has(fn);
  if (kind === 'portal') return PORTAL_FNS.has(fn);
  return false;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.gstk) return;
  const kind = senderKind(sender);
  if (!fnAllowed(kind, msg.fn)) {
    sendResponse({ error: 'not allowed from this page: ' + String(msg.fn).slice(0, 60) });
    return;
  }
  if (msg.fn === 'whoami') {
    sendResponse({ ok: true, data: { tabId: sender && sender.tab ? sender.tab.id : null, version: chrome.runtime.getManifest().version } });
    return true;
  }
  // Bring/send the CALLING tab to/from the foreground — content.js's own
  // tab, identified via sender.tab.id the same way whoami() is (a content
  // script has no chrome.tabs.* access itself; only the background worker
  // does). Currently only called from the 'filing' job mode (see
  // handleLogin/handleFiling in content.js) — first precedent for this
  // pattern in the extension, kept generic in case another flow wants it
  // later rather than being filing-specific itself.
  if (msg.fn === 'focusTab' || msg.fn === 'backgroundTab') {
    const tabId = sender && sender.tab ? sender.tab.id : null;
    if (tabId == null) { sendResponse({ error: 'no sender tab' }); return true; }
    const active = msg.fn === 'focusTab';
    chrome.tabs.update(tabId, { active })
      .then((tab) => (active && tab && tab.windowId != null) ? chrome.windows.update(tab.windowId, { focused: true }) : null)
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ error: String(e && e.message ? e.message : e) }));
    return true;
  }
  const fn = Object.prototype.hasOwnProperty.call(API, msg.fn) ? API[msg.fn] : null;
  if (typeof fn !== 'function') { sendResponse({ error: 'unknown fn: ' + msg.fn }); return; }
  if (PASSWORD_FNS.has(msg.fn)) {
    (kind === 'portal' ? passwordAllowed(sender, (msg.args || [])[0]) : Promise.resolve(false))
      .then((allowed) => {
        if (!allowed) throw new Error('The saved password is given only to the portal tab of the job that is running.');
        return fn(...(msg.args || []));
      })
      .then((data) => sendResponse({ ok: true, data }))
      .catch((e) => sendResponse({ error: String(e && e.message ? e.message : e) }));
    return true;
  }
  // 0.21.1: every start that logs a client in first checks that this Chrome can
  // read the saved passwords (startEinvoiceStatus only searches the IRP).
  // Any other call starts at once, as before (a finish racing a closed tab counts on that).
  let run;
  try {
    run = (/^start/.test(msg.fn) && !NO_LOGIN_STARTS.has(msg.fn))
      ? API.checkPaired().then(() => fn(...(msg.args || [])))
      : Promise.resolve(fn(...(msg.args || [])));
  } catch (e) { run = Promise.reject(e); } // 0.21.6: a call that throws at once is answered, not left hanging
  run
    .then((data) => sendResponse({ ok: true, data }))
    .catch((e) => sendResponse({ error: String(e && e.message ? e.message : e) }));
  return true; // keep the channel open for the async response
});

// Scheduled syncs in this Chrome (0.7.0): the runner, off until switched on in the popup.
importScripts('runner.js');
