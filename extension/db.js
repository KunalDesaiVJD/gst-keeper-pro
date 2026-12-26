// Messaging proxy — every DB call goes to the background worker (which does the
// actual Supabase fetch reliably). Used by both the popup and the content script.
(() => {
  function call(fn, ...args) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage({ gstk: true, fn, args }, (resp) => {
          if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
          if (!resp) return reject(new Error('no response from background worker'));
          if (resp.error) return reject(new Error(resp.error));
          resolve(resp.data);
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  globalThis.GSTKdb = {
    whoami: () => call('whoami'),
    // Bring the calling tab to/from the foreground — see background.js's
    // onMessage listener for why this has to be a message rather than a
    // direct chrome.tabs.* call (content scripts don't have that API).
    focusTab: () => call('focusTab'),
    backgroundTab: () => call('backgroundTab'),
    getClients: () => call('getClients'),
    getClient: (id) => call('getClient', id),
    einvoiceExcelLatest: (clientId, period) => call('einvoiceExcelLatest', clientId, period),
    // 0.16.0: a reco pull goes through reco_record_pull (see background.js).
    recordRecoPull: (info) => call('recordRecoPull', info),
    // 0.21.8: why a reco pull saved nothing (reco_pull_failed).
    recordRecoPullFailed: (info) => call('recordRecoPullFailed', info),
    replaceTwob: (clientId, period, rows) => call('replaceTwob', clientId, period, rows),
    // 0.21.13: clears a failed login on record once a login works.
    loginOk: (clientId, runId) => call('loginOk', clientId, runId),
    // 0.21.13: a pull that failed (the rows held stay) / a pull saved elsewhere, in gst_pull_status.
    recordPullFailure: (area, clientId, period, reason) => call('recordPullFailure', area, clientId, period, reason),
    recordPullDone: (area, clientId, period, count) => call('recordPullDone', area, clientId, period, count),
    replaceCreditLedgerTxns: (clientId, period, rows) => call('replaceCreditLedgerTxns', clientId, period, rows),
    replaceLiabilityLedgerEntries: (clientId, period, rows) => call('replaceLiabilityLedgerEntries', clientId, period, rows),
    replaceCashLedgerEntries: (clientId, period, rows) => call('replaceCashLedgerEntries', clientId, period, rows),
    replaceNotices: (clientId, rows, pullTs, opts) => call('replaceNotices', clientId, rows, pullTs, opts),
    replaceRefundApplications: (clientId, rows, pullTs, opts) => call('replaceRefundApplications', clientId, rows, pullTs, opts),
    patchRefundDocument: (clientId, arn, patchObj) => call('patchRefundDocument', clientId, arn, patchObj),
    // 0.8.0: one notice's own columns, patched on their own after the notices
    // save — the link pass's DIN, and a refund notice's PDF and reply date,
    // which only become known when the refunds step reads that case's folder
    // later in the same run. Isolated on purpose: see background.js.
    patchNoticeFields: (clientId, portalKey, patchObj) => call('patchNoticeFields', clientId, portalKey, patchObj),
    // 0.8.0: the open notices of this client that still have no PDF, reply
    // date or officer — what the refunds step's link pass patches.
    noticesNeedingDetail: (clientId) => call('noticesNeedingDetail', clientId),
    replaceDrc03Filings: (clientId, rows, pullTs, opts) => call('replaceDrc03Filings', clientId, rows, pullTs, opts),
    upsertTaxpayerProfile: (clientId, patchObj) => call('upsertTaxpayerProfile', clientId, patchObj),
    // 0.19.0: one vendor GSTIN lookup (Search Taxpayer), one vendor_gstin_lookups row.
    saveVendorGstinLookup: (row) => call('saveVendorGstinLookup', row),
    // 0.19.3: the vendor lookup's run ledger (vendor_lookup_runs), updated as the run goes.
    updateVendorLookupRun: (id, patchObj) => call('updateVendorLookupRun', id, patchObj),
    // 0.19.6: one IRP e-invoice status lookup, one vendor_einvoice_lookups row.
    saveVendorEinvoiceLookup: (row) => call('saveVendorEinvoiceLookup', row),
    getTaxpayerRegistrationDate: (clientId) => call('getTaxpayerRegistrationDate', clientId),
    replaceChallans: (clientId, rows) => call('replaceChallans', clientId, rows),
    upsertFiledReturn: (clientId, period, returnType, patchObj) => call('upsertFiledReturn', clientId, period, returnType, patchObj),
    // 0.21.4: { arn, status } of a gst_filed_returns row, or null (the GSTR-1A pull).
    getFiledReturnHead: (clientId, period, returnType) => call('getFiledReturnHead', clientId, period, returnType),
    // 0.20.0: a Reports Hub Pull's queued jobs (background.js pullQueueNext / pullQueueStop).
    pullQueueNext: (info) => call('pullQueueNext', info),
    pullQueueStop: (why) => call('pullQueueStop', why),
    replaceCreditReversalReclaimEntries: (clientId, financialYear, rows) => call('replaceCreditReversalReclaimEntries', clientId, financialYear, rows),
    replaceRcmLiabilityItcEntries: (clientId, financialYear, rows) => call('replaceRcmLiabilityItcEntries', clientId, financialYear, rows),
    fetchCrossOriginAsBase64: (url) => call('fetchCrossOriginAsBase64', url),
    getDnrDebug: () => call('getDnrDebug'),
    uploadPdf: (path, dataUrl, opts) => call('uploadPdf', path, dataUrl, opts),
    // 0.15.0: a pulled return goes through filing_record_pull only.
    recordFiledPull: (p) => call('recordFiledPull', p),
    reportFiledPull: (p) => call('reportFiledPull', p),
    // 0.15.0 (round 2): end a filed-return pull, reporting the returns it did not reach.
    endReturnPull: (requestId, why) => call('endReturnPull', requestId, why),
    // 0.8.4: one e-invoice pull — upserts einvoice_docs (from the portal's
    // GSTR-1 JSON, when given) and einvoice_pulls. See background.js.
    saveEinvoicePull: (info) => call('saveEinvoicePull', info),
    // 0.8.5: records a NIL push as Pushed in Filing Status (see background.js).
    markGstr1NilPushed: (info) => call('markGstr1NilPushed', info),
    // Records one Sync All attempt's outcome for a client — feeds the
    // Notices Dashboard's Company List "Last Download Date / Status /
    // Status Message" columns. Only called from the 'notices' Sync All job
    // (see content.js's logSyncAttempt, gated on job.logSync) — every other
    // job/mode is untouched.
    logClientSync: (clientId, action, status, message) => call('logClientSync', clientId, action, status, message),
    // Additional Notice Folder detail — one row per case-folder item, see
    // handleNotices' task-list loop in content.js for the capture.
    replaceCaseFolderItems: (clientId, caseId, rows, pullTs, opts) => call('replaceCaseFolderItems', clientId, caseId, rows, pullTs, opts),
    getPortalPassword: (clientId) => call('getPortalPassword', clientId),
    // 0.8.1: passwords the portal refused (background.js, pwRefusal*): checked
    // before a bulk or scheduled login, marked on a refusal, cleared on a login.
    pwRefusalCheck: (clientId, user, pass) => call('pwRefusalCheck', clientId, user, pass),
    pwRefusalMark: (clientId, user, pass, info) => call('pwRefusalMark', clientId, user, pass, info),
    pwRefusalClear: (clientId) => call('pwRefusalClear', clientId),
    pwRefusalList: () => call('pwRefusalList'),
    // 0.8.2: the client's portal password issue in GST Keeper (NULL clears it).
    loginIssueSet: (clientId, reason, message) => call('loginIssueSet', clientId, reason, message),
    runSweep: (clientId) => call('runSweep', clientId),
    // 0.5.0: one ingest door (public.sync_ingest) and the run ledger.
    ingest: (clientId, runId, step, rows, opts, scope) => call('ingest', clientId, runId, step, rows, opts, scope),
    runFinish: (runId, status, note) => call('runFinish', runId, status, note),
    logStep: (runId, clientId, step, status, reasonClass, message) => call('logStep', runId, clientId, step, status, reasonClass, message),
    knownDocs: (clientId) => call('knownDocs', clientId),
    // 0.6.0: applications on the portal; kept notice detail (GSTR-3A period).
    ingestApplications: (clientId, runId, rows, caseTypes, complete) => call('ingestApplications', clientId, runId, rows, caseTypes, complete),
    noticeDetails: (clientId, rows) => call('noticeDetails', clientId, rows),
    notifyCaptcha: (clientName, progress) => call('notifyCaptcha', clientName, progress),
    clearCaptchaNotice: () => call('clearCaptchaNotice'),
    logEvent: (clientId, level, message) => { console.log('[GSTKeeper]', level, clientId, message); },
    // 0.5.1 popup: start a section pull (the app's "Sync now" uses the same
    // background function) and read-only sync status straight from PostgREST.
    startSectionPull: (info) => call('startAllClientsSectionPull', info),
    getSyncStatus: () => restGet('client_sync_status?step=in.(notices,login)'
      + '&select=client_id,step,last_attempt_at,last_status,last_reason_class,last_message,last_success_at'),
    // 0.6.0: the office agent (Portal Autopilot) — is it on, and queue clients for it.
    getAutopilot: () => restRpc('autopilot_wall_ping', {}),
    queueOnAgent: (clientIds) => restRpc('autopilot_enqueue', {
      p_client_ids: clientIds && clientIds.length ? clientIds : null, p_job_type: 'PULL_NOTICES_BUNDLE',
      p_origin: 'manual', p_requested_by_name: 'Extension popup',
    }),
    getLastRun: () => restGet('sync_runs?select=id,started_at,finished_at,status,mode,clients_total,clients_done,note'
      + '&order=started_at.desc&limit=1').then((a) => (a && a[0]) || null),
    // 0.7.0: scheduled syncs in this Chrome (runner.js). runnerEndJob is the
    // content script's: a scheduled client that ended on its page.
    runnerEndJob: (info) => call('runnerEndJob', info),
    runnerGet: () => call('runnerGet'),
    runnerSet: (patch) => call('runnerSet', patch),
    runnerNow: () => call('runnerNow'),
    putActiveJob: (job) => call('putActiveJob', job),
    // Who runs the autopilot queue (chrome | office_agent), from the header badge's RPC.
    getRunnerMode: () => restRpc('autopilot_badge', {}),
  };

  // 0.21.6: this Chrome's device key (background.js deviceKey) on the popup's
  // own reads too; without one a refusal says the Chrome is not paired.
  async function deviceKey() {
    try {
      const { gstk_device_key: k } = await chrome.storage.local.get('gstk_device_key');
      return typeof k === 'string' && k.length >= 32 && /^[\x21-\x7e]+$/.test(k) ? k : null;
    } catch (e) { return null; }
  }
  async function restHeaders(cfg, extra) {
    const key = await deviceKey();
    return { apikey: cfg.SUPABASE_ANON_KEY, Authorization: 'Bearer ' + cfg.SUPABASE_ANON_KEY, 'x-gst-source': 'extension', ...(key ? { 'x-gst-device': key } : {}), ...(extra || {}) };
  }
  async function restError(r, label) {
    if ((r.status === 401 || r.status === 403) && !(await deviceKey())) {
      const app = String(((globalThis.GSTK_CONFIG || {}).APP_ORIGINS || [])[0] || 'the app').replace(/^https?:\/\//, '');
      return new Error('This Chrome is not paired with GST Keeper: open GST Keeper (' + app + ') in this Chrome and sign in.');
    }
    return new Error(label + ' -> ' + r.status + ' ' + (await r.text()).slice(0, 120));
  }

  // An RPC from an extension page that loads config.js (the popup).
  async function restRpc(fn, body) {
    const cfg = globalThis.GSTK_CONFIG;
    if (!cfg) throw new Error('config.js is not loaded on this page');
    const r = await fetch(cfg.SUPABASE_URL + '/rest/v1/rpc/' + fn, {
      method: 'POST',
      headers: await restHeaders(cfg, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(body || {}),
    });
    if (!r.ok) throw await restError(r, 'RPC ' + fn);
    return r.json();
  }

  // GET only, for extension pages that load config.js (the popup). The
  // background worker has no generic reader, and content scripts never call these.
  async function restGet(path) {
    const cfg = globalThis.GSTK_CONFIG;
    if (!cfg) throw new Error('config.js is not loaded on this page');
    const r = await fetch(cfg.SUPABASE_URL + '/rest/v1/' + path, { headers: await restHeaders(cfg) });
    if (!r.ok) throw await restError(r, 'GET ' + path.split('?')[0]);
    return r.json();
  }
})();
