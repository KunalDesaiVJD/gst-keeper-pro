// Runs on *.gst.gov.in pages. Driven by a small state machine kept in
// chrome.storage (survives navigations). Steps: login -> filing -> ledger -> done.
// Because this executes in the user's OWN browser on their normal IP, the portal
// treats it as a normal user (no datacenter firewall block). The Helper can
// solve a login CAPTCHA; a person can enter it when needed.
(async () => {
  const JOB_KEY = 'gstk_active_job';
  const store = chrome.storage.local;
  // 0.21.6: a file posted by inject.js (__gstkPdf) is taken only from this
  // page itself (its own window and origin), never from a frame or another page.
  const ownPageMsg = (e) => !!e && e.source === window && e.origin === location.origin;
  const getJob = async () => (await store.get(JOB_KEY))[JOB_KEY] || null;
  // A scheduled job (job.runner, 0.7.0) only ever writes or clears itself: a
  // sync a person starts in this Chrome takes the slot, and this tab is closed.
  const stillMine = async (j) => {
    if (!j || !j.runner) return true;
    const cur = await getJob();
    return !!(cur && cur.runner && cur.runner.jobId === j.runner.jobId);
  };
  const setJob = async (j) => { j.lastActivityAt = Date.now(); if (!(await stillMine(j))) return; return store.set({ [JOB_KEY]: j }); };
  // 0.20.0: a Pull with queued jobs (job.pullQueue, background.js) goes on
  // with the next one instead of ending: the background stores it and says
  // where this tab goes (a logged-in page for the same client, the logout page
  // for another). clearJob({ stopped: why }) (or pqStopWhy) ends the whole
  // Pull: the jobs not yet run are reported not run.
  let pqStopWhy = null;
  const clearJob = async (opts) => {
    if (!(await stillMine(job))) return;
    if (job && job.pullQueue && job.pullQueue.id) {
      let r = null;
      try { r = await GSTKdb.pullQueueNext(pqOutcome(job, opts || (pqStopWhy ? { stopped: pqStopWhy } : null))); } catch (e) { r = null; }
      if (r && r.next && r.next.url) {
        banner('Next in this Pull (' + (r.next.index + 1) + ' of ' + r.next.total + '): ' + r.next.label
          + (r.next.sameClient ? ' (same client, no new login while the portal session lasts)…' : ' (another client: logging out, then its own login)…'), '#2563eb');
        await sleep(1200);
        location.href = r.next.url;
        return;
      }
      if (r) return; // the Pull is over (the background removed the job), or another job holds the slot
    }
    return store.remove(JOB_KEY);
  };
  const EXT_VERSION = chrome.runtime.getManifest().version;
  // While a long step works (hundreds of PDFs on a first run), keep the job's
  // lastActivityAt fresh so the background watchdog does not take it for a
  // stalled client. Never runs during the CAPTCHA wait, so that still times out.
  function startHeartbeat() {
    const t = setInterval(async () => {
      try {
        const j = (await store.get(JOB_KEY))[JOB_KEY];
        if (j && (!job.runner || (j.runner && j.runner.jobId === job.runner.jobId))) { j.lastActivityAt = Date.now(); await store.set({ [JOB_KEY]: j }); }
      } catch (e) { /* the next tick retries */ }
    }, 30000);
    return () => clearInterval(t);
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const url = location.href;
  // Used by parseDrc03Case(), called from the job dispatcher below — must be
  // initialized before that point in the script's top-to-bottom execution,
  // not down near where it's textually used, or it's a TDZ ReferenceError.
  const MONTH_ABBR = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
  // Same rule for every constant below: the dispatcher awaits the step handlers
  // inside this IIFE, so a const declared further down is still uninitialized
  // when a handler reads it ("Cannot access … before initialization").
  // A notices run reads the portal's list (one call), but FETCHES only what is
  // fresh (0.10.0, the firm's request of 12 October 2026: "only fresh notices &
  // documents to be fetched, not the old notices"):
  //  - a notice's PDF only when the notice is new (not stored yet); an old one
  //    still missing its PDF is tried by the gap fill at most once a week;
  //  - a case's folder only when the case is new, a notice or task in it is new
  //    or changed status, or its notice still lacks PDF / date / officer (gap
  //    fill, once a week) — an open case with nothing new is looked at once a
  //    week (OPEN_CASE_RECHECK_MS), no longer on every run;
  //  - one full pass per client every 30 days, so a silent change in an old
  //    case is still caught in the end.
  // PDFs and folder attachments already stored are never downloaded again.
  const FULL_FOLDER_PASS_MS = 30 * 24 * 60 * 60 * 1000;
  const OPEN_CASE_RECHECK_MS = 7 * 24 * 60 * 60 * 1000;
  const GAP_FILL_MS = 7 * 24 * 60 * 60 * 1000;
  const REFUND_FOLDER_LABELS = { APLCN: 'Applications', NOTAC: 'Notice/Acknowledgement', REPLY: 'Replies', ORDRS: 'Orders', AUDIT: 'Audit History' };
  // The NIL GSTR-1 push (handleGstr1Nil): a fallback label, any "nil" that is
  // not the Nil Rated / exempt supplies table, and whether a toggle is on.
  const NIL_LOOSE = /^(?![\s\S]*(rated|exempt))[\s\S]*\bnil\b/i;
  const nilToggleOn = (el) => !!(el && (el.checked || el.getAttribute('aria-checked') === 'true'));
  // 0.18.6: how long a GSTR-1 upload waits for the portal's status after its
  // JSON was attached (GSTN: up to 15 minutes, plus a login if the portal
  // logs the tab out), and how long one look at the Upload History lasts
  // before the upload page is opened again to refresh it.
  const GSTR1_WATCH_MS = 20 * 60 * 1000;
  const GSTR1_LOOK_MS = 2 * 60 * 1000;
  // 0.8.0: the officer, the DIN and the reply date a notice row takes from its
  // case-folder item (noticeFieldsFromItem, further down). Declared up here
  // with every other constant a step handler reads, for the same reason: the
  // dispatcher awaits those handlers inside this IIFE, so a const sitting next
  // to its own function further down is still in its temporal dead zone when
  // pullNotices runs ("Cannot access ... before initialization", CHANGELOG 0.5.0).
  // The portal spells the same field differently from one folder section to the
  // next, so each entry is a list of candidate key names, compared with
  // separators stripped and case ignored (dueDt == due_dt == DUEDT).
  const NOTICE_FIELD_KEYS = {
    due: ['replyduedt', 'replyduedate', 'duedt', 'duedate', 'dtofreply', 'replydt', 'replybydt', 'lastdtofreply', 'dtofsubmission'],
    officer: ['issuedby', 'officername', 'issuedbyname', 'empname', 'officerfullname', 'issuername', 'issuer'],
    designation: ['designation', 'issuedbydesignation', 'officerdesignation', 'desgn', 'dsgn', 'desig', 'officerdesg'],
    din: ['din', 'dinno', 'dinnumber', 'docdin', 'dinnum', 'dinid'],
  };
  const normKey = (k) => String(k || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const isRealText = (s) => s.length > 1 && !/^(na|n\/a|null|none|-+|0)$/i.test(s);
  // 0.8.1: how the portal answers a Login press, read off the login form (it
  // shows its refusal in place). A refused user ID or password, or a locked or
  // expired account, ends that client for the run and is remembered, so the
  // same password is never offered again (background.js, pwRefusal*); a
  // CAPTCHA typo is tried again; anything else gets one more try. Every
  // refusal needs a negative word next to a credential noun, so the form's own
  // labels ("Password", "Forgot Password") can never read as one. Declared up
  // here for the reason NOTICE_FIELD_KEYS is.
  const LOGIN_ERR_SEL = '.alert-danger, .toast-error, .toast-message, .error-msg, .err, .text-danger, .help-block, .invalid-feedback, '
    + '[role="alert"], .modal.in .modal-body, .modal.show .modal-body';
  const LOGIN_REFUSALS = [
    { reason: 'account_locked', rx: /\b(account|user\s*id|user\s*name|username|user|login)\b\W+(?:\w+\W+){0,5}?(locked|blocked|suspended|disabled|deactivated|frozen)\b/i },
    { reason: 'account_locked', rx: /\b(maximum|exceeded|too\s+many)\b\W+(?:\w+\W+){0,4}?(attempts?|tries|logins?)\b/i },
    { reason: 'password_expired', rx: /\bpassword\b\W+(?:\w+\W+){0,4}?(has\s+)?expired\b|\bexpired\b\W+(?:\w+\W+){0,3}?password\b/i },
    { reason: 'wrong_password', rx: /\b(invalid|incorrect|wrong|not\s+valid|does\s*n[o']?t\s+match|did\s*n[o']?t\s+match|mismatch(?:ed)?)\b\W+(?:\w+\W+){0,4}?(user\s*name|username|user\s*id|userid|password|credentials?)\b/i },
    { reason: 'wrong_password', rx: /\b(user\s*name|username|user\s*id|userid|password|credentials?)\b\W+(?:\w+\W+){0,5}?(invalid|incorrect|wrong|not\s+valid|not\s+match|mismatch(?:ed)?)\b/i },
    { reason: 'wrong_password', rx: /\b(user\s*name|username|user\s*id|userid)\b\W+(?:\w+\W+){0,3}?(does\s*n[o']?t\s+exist|not\s+(found|registered|exist))\b/i },
  ];
  const LOGIN_CAPTCHA_RX = /captcha|letters\s+shown|characters\s+(shown|displayed|in\s+the\s+image)|image\s+text|verification\s+code|security\s+code/i;
  const REFUSAL_WORDS = {
    wrong_password: 'Wrong user ID or password',
    password_expired: 'The portal password has expired',
    account_locked: 'The portal account is locked',
    password_change_required: 'The portal asks for a new password',
  };
  // "My Applications" types the notices bundle reads (handleApplications, 0.6.0).
  const APPLICATION_TYPES = {
    APPEL: { form: 'GST APL-01', label: 'Appeal to Appellate Authority' },
    ADJRO: { form: null, label: 'Application for rectification of order' },
    ADJAT: { form: null, label: 'Objection against provisional attachment' },
    ADJWS: { form: null, label: 'Waiver scheme under section 128A' },
    COMPD: { form: null, label: 'Compounding application' },
    ADJPA: { form: 'GST ASMT-01', label: 'Provisional assessment' },
  };
  // rtnprd from the reversal / RCM liability APIs is 'YYYYMM' (e.g. '202603') —
  // this app's own convention is 'MM/YYYY'.
  const rtnPrdToPeriod = (rtnprd) => {
    const s = String(rtnprd || '');
    return s.length === 6 ? (s.slice(4) + '/' + s.slice(0, 4)) : null;
  };
  const numOr0 = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);

  function simpleHash(s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  async function waitFor(sel, ms = 20000) {
    const t = Date.now();
    while (Date.now() - t < ms) {
      const el = $(sel);
      if (el && el.offsetParent !== null) return el;
      await sleep(300);
    }
    return null;
  }
  // AngularJS ng-model updates on input/change — set value AND dispatch events.
  function setVal(el, val) {
    el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function loginCaptchaImage() {
    const image = $('#imgCaptcha');
    if (!image || !image.complete || !image.naturalWidth || !image.naturalHeight) return null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext('2d').drawImage(image, 0, 0);
      return canvas.toDataURL('image/png');
    } catch (e) { return null; }
  }
  function selectByText(sel, textStart) {
    const s = $(sel);
    if (!s) return false;
    const opt = [...s.options].find((o) => (o.textContent || '').trim().startsWith(textStart));
    if (!opt) return false;
    setVal(s, opt.value);
    return true;
  }
  // Robustly select an <option> by its VISIBLE text across ALL selects on the
  // page — no reliance on element IDs. Polls until the option exists, because on
  // the AngularJS portal the option lists load asynchronously and cascading
  // dropdowns (e.g. Month) only render AFTER a prior select changes. Setting
  // .value + .selected and firing input+change is what makes ng-model register it.
  async function selectWhereOption(desired, opts = {}) {
    // accept (0.15.0): a test of the option's normalised text instead of an
    // equal / startsWith match.
    const { startsWith = false, alnum = false, timeout = 12000, accept = null } = opts;
    const norm = alnum
      ? (s) => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
      : (s) => (s || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const target = norm(desired);
    if (!target) return null;
    const matches = (o) => { const txt = norm(o && o.textContent); return !!txt && (accept ? accept(txt) : startsWith ? txt.startsWith(target) : txt === target); };
    // Apply a selection the way AngularJS registers it: set value AND selectedIndex,
    // then fire input/change/blur so ng-model + ng-change both run.
    const apply = (s, opt) => {
      try { s.focus(); } catch (e) { /* noop */ }
      s.value = opt.value;
      s.selectedIndex = opt.index;
      opt.selected = true;
      s.dispatchEvent(new Event('input', { bubbles: true }));
      s.dispatchEvent(new Event('change', { bubbles: true }));
      s.dispatchEvent(new Event('blur', { bubbles: true }));
    };
    const t = Date.now();
    while (Date.now() - t < timeout) {
      for (const s of $$('select')) {
        if (s.disabled || s.offsetParent === null) continue;
        const opt = [...s.options].find(matches);
        if (opt && !opt.disabled) {
          apply(s, opt);
          // AngularJS can revert a programmatic set on its next digest (especially a
          // cascade parent). Verify it stuck; if it reverted, re-apply, then keep
          // polling — once the form settles the selection holds.
          await sleep(300);
          if (matches(s.options[s.selectedIndex])) return s;
          apply(s, opt);
          await sleep(300);
          if (matches(s.options[s.selectedIndex])) return s;
        }
      }
      await sleep(200);
    }
    return null;
  }
  // Wait for a real DATA row (>=4 cells) in the first table — filters out the
  // "no records"/placeholder single-cell row while results are still loading.
  async function waitForRow(ms = 12000) {
    const t = Date.now();
    while (Date.now() - t < ms) {
      const tbl = $('table');
      const tr = tbl && tbl.querySelector('tbody tr');
      if (tr && tr.children.length >= 4 && (tr.textContent || '').replace(/\s+/g, '').length > 0) return tr;
      await sleep(300);
    }
    return null;
  }
  function banner(msg, color = '#2563eb') {
    let b = document.getElementById('gstk-banner');
    if (!b) {
      b = document.createElement('div');
      b.id = 'gstk-banner';
      b.style.cssText =
        'position:fixed;top:0;left:0;right:0;z-index:2147483647;padding:8px 14px;font:14px system-ui,sans-serif;color:#fff;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.3)';
      document.documentElement.appendChild(b);
    }
    b.style.background = color;
    b.gstkColor = color; // 0.20.0: a queued Pull reads it (pqOutcome)
    b.textContent = 'GST Keeper Sync — ' + msg;
  }
  function askCaptcha() {
    return new Promise((resolve, reject) => {
      const wrap = document.createElement('div');
      wrap.style.cssText =
        'position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;font:14px system-ui,sans-serif';
      const imgSrc = ($('#imgCaptcha') || {}).src || '';
      wrap.innerHTML =
        '<div style="background:#fff;border-radius:10px;padding:18px;max-width:340px;text-align:center;box-shadow:0 10px 40px rgba(0,0,0,.4)">' +
        '<div style="font-weight:600;margin-bottom:8px">Enter the CAPTCHA to log in</div>' +
        (imgSrc ? '<img src="' + imgSrc + '" style="border:1px solid #ddd;border-radius:6px;margin:6px 0;max-width:100%"/>' : '<div style="color:#888">(look at the CAPTCHA on the page)</div>') +
        '<input id="gstk-cap" placeholder="Type the characters" autocomplete="off" style="width:90%;padding:8px;text-align:center;letter-spacing:3px;border:1px solid #ccc;border-radius:6px;margin:8px 0"/>' +
        '<div><button id="gstk-cap-ok" style="background:#2563eb;color:#fff;border:0;border-radius:6px;padding:8px 16px;cursor:pointer">Log in</button>' +
        '<button id="gstk-cap-cancel" style="background:#eee;border:0;border-radius:6px;padding:8px 16px;margin-left:6px;cursor:pointer">Cancel</button></div></div>';
      document.documentElement.appendChild(wrap);
      const inp = wrap.querySelector('#gstk-cap');
      setTimeout(() => inp.focus(), 50);
      wrap.querySelector('#gstk-cap-ok').onclick = () => {
        const v = inp.value.trim();
        if (v) { wrap.remove(); resolve(v); }
      };
      inp.onkeydown = (e) => { if (e.key === 'Enter') wrap.querySelector('#gstk-cap-ok').click(); };
      wrap.querySelector('#gstk-cap-cancel').onclick = () => { wrap.remove(); reject(new Error('cancelled')); };
    });
  }
  function isLoggedIn() {
    if (/services\/login/.test(url)) return false;
    // 0.8.2: the portal's own "set a new password" page sits under /auth/ but
    // is not a usable session: nothing can be synced until the password changes.
    if (passwordChangePage()) return false;
    if ($$('a,button').some((a) => /logout/i.test(a.textContent || ''))) return true;
    return /\/auth\//.test(url);
  }

  const job = await getJob();
  if (!job) return;

  // Only act in the sync tab we opened, and drop stale jobs — so the extension
  // NEVER prompts a CAPTCHA during normal portal browsing (the "harassment" bug).
  // A notices run (job.runId) is watched by the background watchdog, which
  // records a stuck client in the run ledger and moves on; other jobs keep the
  // old rule and are dropped after 10 idle minutes or 3 hours.
  const now = Date.now();
  const idleMs = now - (job.lastActivityAt || job.startedAt || now);
  const totalMs = now - (job.startedAt || now);
  if (!job.runId && (idleMs > 10 * 60 * 1000 || totalMs > 3 * 60 * 60 * 1000)) {
    // 0.15.0 (round 2): a filed-return pull reports every return it did not
    // reach and tells its page (through the background, which ends only this
    // pull), never a bare clearJob().
    if (job.mode === 'returnpdf') {
      const why = idleMs > 10 * 60 * 1000
        ? 'the pull sat idle for more than 10 minutes (CAPTCHA not typed, or the tab left alone)'
        : 'the pull ran for more than 3 hours and was stopped';
      try { await GSTKdb.endReturnPull(job.requestId || null, why); } catch (e) { await clearJob(); }
      return;
    }
    // 0.20.0: a queued Pull left idle ends there (the rest are not run).
    pqStopWhy = idleMs > 10 * 60 * 1000
      ? 'the pull sat idle for more than 10 minutes (CAPTCHA not typed, or the tab left alone)'
      : 'the pull ran for more than 3 hours';
    // 0.19.5: a year of e-invoice details ends with every month's outcome.
    if (job.mode === 'einvoice_year_pull') {
      await einvYearEnd(job, idleMs > 10 * 60 * 1000
        ? 'The pull sat idle for more than 10 minutes (CAPTCHA not typed, or the tab left alone) and was stopped.'
        : 'The pull ran for more than 3 hours and was stopped.');
      return;
    }
    // 0.8.6: a push's page is waiting for a result; a dropped push says so.
    const failPush = pushFailer(job);
    if (failPush) {
      await failPush(job, job.mode === 'einvoice_pull'
        ? 'The e-invoice pull sat idle for more than 10 minutes (CAPTCHA not typed, or the tab left alone) and was stopped. Nothing was saved; pull e-invoices again.'
        : 'The push sat idle for more than 10 minutes (CAPTCHA not typed, or the tab left alone) and was stopped. Nothing more was sent to the portal; push again.');
    } else await clearJob();
    return;
  }
  // Right after the extension is reloaded, any ALREADY-OPEN gst.gov.in tab's
  // content script becomes orphaned — its chrome.runtime.sendMessage calls
  // reject ("Extension context invalidated"). whoami() then resolves to null
  // via the .catch below, which used to be treated as "can't disprove a
  // match, so proceed" — letting an orphaned script on a totally unrelated
  // tab (confirmed: a leftover GSTR-2B download tab) run the CURRENT job's
  // step regardless of which page it was actually on, producing a "JSON
  // upload input not found" banner on the GSTR-2B page while the real GSTR-1
  // tab was still working correctly. Fail CLOSED instead — if job.tabId is
  // set but we can't positively confirm this IS that tab, don't act.
  if (job.tabId != null) {
    const me = await GSTKdb.whoami().catch(() => null);
    if (!me || me.tabId == null || me.tabId !== job.tabId) return;
  }

  // Support the single-client shape AND the multi-client queue shape.
  if (!job.clients) job.clients = [{ clientId: job.clientId, creds: job.creds }];
  if (job.idx == null) job.idx = 0;
  const cur = job.clients[job.idx];
  // Same shape for periods: a section-pull job may carry a queue of periods
  // for the current client (see advance() below), one at a time, without
  // logging out between them — the tab is already authenticated.
  if (!job.periods) job.periods = job.period ? [job.period] : [''];
  if (job.periodIdx == null) job.periodIdx = 0;
  job.period = job.periods[job.periodIdx];
  const progressParts = [];
  if (job.clients.length > 1) progressParts.push('client ' + (job.idx + 1) + '/' + job.clients.length);
  if (job.periods.length > 1) progressParts.push('period ' + (job.periodIdx + 1) + '/' + job.periods.length);
  const progress = progressParts.length ? ' (' + progressParts.join(', ') + ')' : '';

  // Loop guard: if the session died mid-sync (Access Denied / bounced to login)
  // while we expected to be logged in, DON'T keep navigating. Re-login a couple of
  // times, then give up on this client — never loop forever.
  const bounced = /services\/error|accessdenied/.test(url) || /services\/login/.test(url);
  const uploadSteps = ['gstr1_dash', 'gstr1_upload', 'gstr1_nil', 'gstr3b_dash', 'gstr3b_fill31', 'gstr3b_fill4', 'einvoice_dash', 'einvoice_excel', 'einvoice_pull'];
  // 0.18.6: a GSTR-1 upload whose JSON is already attached (gstr1Attached)
  // and that the portal sends to its login or error page is never uploaded
  // again. Before, the bounce below logged in again and the dashboard step
  // attached the same JSON a second time, the portal logged the tab out
  // again, and the push went round the login page until the tab was closed
  // (every push from 30 Oct to 2 Nov 2026 ended "Portal tab closed during the
  // upload"). Now the tab logs in again only to read the upload's status
  // from the Upload History, twice at most: a login resets job.retries, so
  // the count is kept on the upload itself (gstr1.relogins).
  if (bounced && uploadSteps.includes(job.step) && gstr1Attached(job)) {
    const g = job.gstr1;
    g.relogins = (g.relogins || 0) + 1;
    if (g.relogins > 2 || Date.now() > g.attached.at + GSTR1_WATCH_MS) {
      await failUpload(job, g.relogins > 2
        ? 'the portal logged the tab out ' + (g.relogins - 1) + ' times after the upload'
        : 'the portal logged the tab out after the upload, ' + Math.round(GSTR1_WATCH_MS / 60000) + ' minutes after it was sent');
      return;
    }
    job.step = 'login';
    delete job.captchaWaitSince;
    await setJob(job);
    banner('The portal logged out after the JSON was uploaded (' + istTime(g.attached.at) + '). Logging in again only to read the upload\'s status; the JSON is not sent again…', '#f59e0b');
    location.href = 'https://services.gst.gov.in/services/login';
    return;
  }
  // 0.19.5: a year of e-invoice details whose session dropped logs in again
  // and resumes at the same month (job.periodIdx is kept); after 3 drops the
  // run ends, the months not reached marked failed.
  if (bounced && (job.step === 'einvyr_dash' || job.step === 'einvyr_excel')) {
    const y = einvYearState(job);
    y.relogins = (y.relogins || 0) + 1;
    if (y.relogins > 3) {
      await einvYearEnd(job, 'The portal session kept dropping (sent back to the login or error page ' + (y.relogins - 1) + ' times).');
      return;
    }
    job.step = 'login';
    delete job.captchaWaitSince;
    delete job.einvYearRetry;
    await setJob(job);
    banner('Session expired — signing in again, then on with ' + einvMonthLabel(job.period) + '…', '#f59e0b');
    location.href = 'https://services.gst.gov.in/services/login';
    return;
  }
  if ((job.step === 'ledger' || job.step === 'reversal' || job.step === 'liabilityledger' || job.step === 'cashledger' || job.step === 'notices' || job.step === 'refunds_reg_check' || job.step === 'refunds_warmup' || job.step === 'refunds' || job.step === 'refund_docs' || job.step === 'drc03' || job.step === 'applications' || job.step === 'taxpayerprofile' || job.step === 'challans' || job.step === 'efiledpdf' || job.step === 'efiledview' || job.step === 'twob' || job.step === 'twobdwld' || job.step === 'twoa' || job.step === 'twoadwld' || job.step === 'filing' || job.step === 'gstr3b_pull' || job.step === 'gstr9_pull' || job.step === 'gstr9_8a_pull' || job.step === 'annual_status' || job.step === 'annual_pdf' || job.step === 'gstr1_pull' || job.step === 'gstr2a_pull' || job.step === 'gstr2b_pull_dash' || job.step === 'gstr2b_pull' || job.step === 'creditledgertxn' || job.step === 'gstr1_json_pull' || job.step === 'gstr1_full_pull' || job.step === 'gstr1a_pull' || job.step === 'revrclm_pull' || job.step === 'rcmliab_pull' || job.step === 'newportal' || uploadSteps.includes(job.step)) && bounced) {
    job.retries = (job.retries || 0) + 1;
    if (job.retries > 2) {
      // 0.8.6: a GSTR-1 upload, NIL, Refresh errors or GSTR-3B push ends with a
      // result the page hears (and GSTR-3B with a Push History row), never a
      // bare advance() that left the page spinning.
      const failPush = pushFailer(job);
      if (failPush) {
        // Refresh errors is named only to a Refresh: an upload's page offers it
        // for the 6-minute timeout and a closed tab, never for this.
        await failPush(job, job.mode === 'gstr3b_push'
          ? 'The portal session kept dropping (sent back to the login or error page 3 times) while filling GSTR-3B. Check what the portal saved, then push again.'
          : job.mode === 'gstr1_refresh'
            ? 'The portal session kept dropping (sent back to the login or error page 3 times) before the portal reported a result. Nothing was changed; click Refresh errors again.'
            : job.mode === 'einvoice_pull'
              ? 'Session kept dropping (bounced to login/error page 3x) while reading the GSTR-1 JSON. Nothing was saved; pull e-invoices again.'
              : 'The portal session kept dropping (sent back to the login or error page 3 times) before the portal reported a result. Check the portal and push again.');
        return;
      }
      // 'filing' jobs run on a backgrounded tab (see startFilingOpen in
      // background.js) — this give-up banner is meaningless if nobody can
      // see it. Every other mode's tab was already foreground, so this is
      // scoped to 'filing' only, not a behavior change for the rest.
      if (job.mode === 'filing') { try { await GSTKdb.focusTab(); } catch (e) { /* non-fatal */ } }
      banner('Session kept dropping for ' + cur.creds.name + ' — moving on.', '#dc2626');
      job.pqFail = 'The portal session kept dropping on ' + job.step + (job.period ? ' (' + job.period + ')' : '') + '.'; // 0.20.0
      // Leave a trace (the pull's own status row) — this job's tab is usually not
      // being watched live, so a silent give-up here would look identical to "ran
      // fine, portal just had nothing to report." 0.21.13: never over the rows held.
      if (job.step === 'liabilityledger') await notePullFailure(job, cur, 'liability_ledger', job.period, 'session kept dropping (bounced to login/error page 3x) while reading the Liability Register');
      else if (job.step === 'cashledger') await notePullFailure(job, cur, 'cash_ledger', job.period, 'session kept dropping (bounced to login/error page 3x) while reading the Cash Ledger');
      else if (job.step === 'notices') {
        try { await GSTKdb.logClientSync(cur.clientId, 'notices', 'failed', 'PULL FAILED: session kept dropping (bounced to login/error page 3x)'); } catch (e2) { /* diagnostic only */ }
        try { await GSTKdb.logStep(job.runId, cur.clientId, 'notices', 'failed', 'portal_error', 'Session kept dropping (bounced to login/error page 3x).'); } catch (e2) { /* diagnostic only */ }
        await logSyncAttempt(job, cur, 'failed', 'Session kept dropping (bounced to login/error page 3x) while reading Notices & Orders.');
      } else if (job.step === 'refunds') {
        try { await GSTKdb.logClientSync(cur.clientId, 'refunds', 'failed', 'PULL FAILED: session kept dropping (bounced to login/error page 3x)'); } catch (e2) { /* diagnostic only */ }
        await notePullFailure(job, cur, 'refunds', 'all', 'session kept dropping (bounced to login/error page 3x) while reading Refunds');
      } else if (job.step === 'drc03') {
        try { await GSTKdb.logClientSync(cur.clientId, 'drc03', 'failed', 'PULL FAILED: session kept dropping (bounced to login/error page 3x)'); } catch (e2) { /* diagnostic only */ }
        await notePullFailure(job, cur, 'drc03', 'all', 'session kept dropping (bounced to login/error page 3x) while reading DRC-03');
      } else if (job.step === 'challans') {
        await notePullFailure(job, cur, 'challans', 'all', 'session kept dropping (bounced to login/error page 3x) while reading the Challan Summary');
      } else if (job.step === 'gstr3b_pull') {
        try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR3B', { status: 'PULL FAILED: session kept dropping (bounced to login/error page 3x) while reading GSTR-3B', updated_at: new Date().toISOString() }); } catch (e2) { /* diagnostic only */ }
      } else if (job.step === 'gstr9_pull') {
        // updated_at too: the Annual Return page polls for a row newer than its click.
        try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, job.want && job.want.filedOnly ? 'GSTR9_FILED' : 'GSTR9_CALC', { status: 'PULL FAILED: session kept dropping (bounced to login/error page 3x) while reading GSTR-9', updated_at: new Date().toISOString() }); } catch (e2) { /* diagnostic only */ }
      } else if (job.step === 'annual_status') {
        // 0.20.2: both rows say so (updated_at: the Annual Return dashboard polls for a row newer than its click).
        for (const rt of ['GSTR9_STATUS', 'GSTR9C_STATUS']) {
          try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, rt, { status: 'PULL FAILED: session kept dropping (bounced to login/error page 3x) while reading the annual return status', updated_at: new Date().toISOString() }); } catch (e2) { /* diagnostic only */ }
        }
      } else if (job.step === 'annual_pdf') {
        // 0.20.3: both PDF rows say so.
        for (const rt of ['GSTR9_PDF', 'GSTR9C_PDF']) {
          try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, rt, { status: 'PDF FAILED: session kept dropping (bounced to login/error page 3x) while downloading the annual return PDF', updated_at: new Date().toISOString() }); } catch (e2) { /* diagnostic only */ }
        }
      } else if (job.step === 'gstr9_8a_pull') {
        // 0.18.0: the status only, so an 8A saved earlier still counts.
        try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR9_8A', { status: 'PULL FAILED: session kept dropping (bounced to login/error page 3x) while reading Table 8A', updated_at: new Date().toISOString() }); } catch (e2) { /* diagnostic only */ }
      } else if (job.step === 'gstr1_pull') {
        try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR1', { status: 'PULL FAILED: session kept dropping (bounced to login/error page 3x) while reading GSTR-1', updated_at: new Date().toISOString() }); } catch (e2) { /* diagnostic only */ }
      } else if (job.step === 'gstr2a_pull') {
        try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR2A', { status: 'PULL FAILED: session kept dropping (bounced to login/error page 3x) while reading GSTR-2A', updated_at: new Date().toISOString() }); } catch (e2) { /* diagnostic only */ }
      } else if (job.step === 'gstr2b_pull_dash' || job.step === 'gstr2b_pull') {
        try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR2B', { status: 'PULL FAILED: session kept dropping (bounced to login/error page 3x) while reading GSTR-2B', updated_at: new Date().toISOString() }); } catch (e2) { /* diagnostic only */ }
      } else if (job.step === 'creditledgertxn') {
        await notePullFailure(job, cur, 'credit_ledger', job.period, 'session kept dropping (bounced to login/error page 3x) while reading the Credit Ledger');
      } else if (job.step === 'gstr1_json_pull') {
        // 0.21.3: a year's Pull (job.g1j) marks every month not yet saved in advance(), never one it saved.
        if (!job.g1j) { try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR1', { status: 'PULL FAILED: session kept dropping (bounced to login/error page 3x) while reading the filed GSTR-1 JSON', updated_at: new Date().toISOString() }); } catch (e2) { /* diagnostic only */ } }
      } else if (job.step === 'gstr1_full_pull') {
        try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR1', { status: 'PULL FAILED: session kept dropping (bounced to login/error page 3x) while reading GSTR-1 section by section', updated_at: new Date().toISOString() }); } catch (e2) { /* diagnostic only */ }
      } else if (job.step === 'gstr1a_pull') {
        // 0.21.4: never over a filed GSTR-1A's status (g1aRecordFailure).
        await g1aRecordFailure(job, cur, 'session kept dropping (bounced to login/error page 3x) while reading GSTR-1A');
      } else if (job.step === 'revrclm_pull') {
        const fy = (fyRangeForPull(job.period) || {}).fy || job.period;
        await notePullFailure(job, cur, 'credit_reversal', fy, 'session kept dropping (bounced to login/error page 3x) while reading the Credit Reversal and Re-claimed Statement');
      } else if (job.step === 'rcmliab_pull') {
        const fy = (fyRangeForPull(job.period) || {}).fy || job.period;
        await notePullFailure(job, cur, 'rcm_statement', fy, 'session kept dropping (bounced to login/error page 3x) while reading the RCM Liability/ITC Statement');
      }
      else if (job.step === 'newportal') { const k = npKinds()[job.mode]; await npFail(job, cur, k, npPeriod(k, job.period), 'session kept dropping (sent back to the login or error page 3 times)', progress); }
      // 'taxpayerprofile' has no diagnostic row: it's a single-row upsert
      // per client, so a failed pull just leaves any prior good data as-is
      // rather than needing a "pull failed" marker.
      await advance(job);
      return;
    }
    job.step = 'login';
    delete job.captchaWaitSince;
    await setJob(job);
    banner('Session expired — signing in again…', '#f59e0b');
    location.href = 'https://services.gst.gov.in/services/login';
    return;
  }

  // 0.8.2: the portal sent this client to its change or reset password page
  // (an expired password, a first login after a reset, a forced change). Before
  // 0.8.2 that page counted as logged in, the sync steps kept opening pages the
  // portal sent back to it, and the run never moved on. Now the client is
  // recorded as having a password issue and the run goes to the next client.
  // 0.19.6: never on the IRP's e-invoice status search, which logs no client in.
  if (job.step !== 'logout' && job.step !== 'einvoice_status' && passwordChangePage()) {
    const heading = oneLine((($('h1,h2,h3,h4') || {}).textContent) || '').slice(0, 160);
    let pass = cur.creds && cur.creds.pass || null;
    if (!pass) { try { pass = await GSTKdb.getPortalPassword(cur.clientId); } catch (e) { pass = null; } }
    await refuseClient(job, cur, progress, pass, {
      kind: 'refused', reason: 'password_change_required',
      message: 'The portal asks for a new password' + (heading ? ' ("' + heading + '")' : '') + ' at ' + location.pathname,
    });
    return;
  }

  try {
    if (job.step === 'login') await handleLogin(job, cur, progress);
    else if (job.step === 'ledger') await handleLedger(job, cur, progress);
    else if (job.step === 'reversal') await handleReversal(job, cur, progress);
    else if (job.step === 'liabilityledger') await handleLiabilityLedger(job, cur, progress);
    else if (job.step === 'cashledger') await handleCashLedger(job, cur, progress);
    else if (job.step === 'notices') await handleNotices(job, cur, progress);
    else if (job.step === 'refunds') await handleRefunds(job, cur, progress);
    else if (job.step === 'refund_docs') await handleRefundDocs(job, cur, progress);
    else if (job.step === 'drc03') await handleDrc03(job, cur, progress);
    else if (job.step === 'applications') await handleApplications(job, cur, progress);
    else if (job.step === 'taxpayerprofile') await handleTaxpayerProfile(job, cur, progress);
    else if (job.step === 'challans') await handleChallans(job, cur, progress);
    else if (job.step === 'gstr3b_pull') await handleGstr3bPull(job, cur, progress);
    else if (job.step === 'gstr9_pull') await handleGstr9Pull(job, cur, progress);
    else if (job.step === 'gstr9_8a_pull') await handleGstr9EightAPull(job, cur, progress);
    // 0.20.2: GSTR-9 / 9C filed status for the Annual Return dashboard.
    else if (job.step === 'annual_status') await handleAnnualStatus(job, cur, progress);
    // 0.20.3: one client's filed GSTR-9 / 9C PDF (with its status).
    else if (job.step === 'annual_pdf') await handleAnnualPdf(job, cur, progress);
    // 0.19.0: vendor GSTINs on Search Taxpayer (the Vendor GSTIN Risk report's Pull).
    else if (job.step === 'gstin_search') await handleGstinSearch(job, cur, progress);
    // 0.19.6: vendor e-invoice status on the IRP's public search (no portal login).
    else if (job.step === 'einvoice_status') await handleEinvoiceStatus(job, cur, progress);
    else if (job.step === 'gstr1_pull') await handleGstr1Pull(job, cur, progress);
    else if (job.step === 'gstr2a_pull') await handleGstr2aPull(job, cur, progress);
    else if (job.step === 'creditledgertxn') await handleCreditLedgerTxnOnly(job, cur, progress);
    else if (job.step === 'gstr1_json_pull') await handleGstr1JsonPull(job, cur, progress);
    else if (job.step === 'gstr1_full_pull') await handleGstr1FullPull(job, cur, progress);
    // 0.21.4: GSTR-1A figures for the GSTR-9 Annual Return module.
    else if (job.step === 'gstr1a_pull') await handleGstr1aPull(job, cur, progress);
    else if (job.step === 'revrclm_pull') await handleRevRclmPull(job, cur, progress);
    else if (job.step === 'rcmliab_pull') await handleRcmLiabPull(job, cur, progress);
    // IMS, TDS / TCS credit received, Liability Register Part II, blocked credit.
    else if (job.step === 'newportal') await handleNewPortalPull(job, cur, progress);
    else if (job.step === 'gstr2b_pull_dash') await handleGstr2bPullDash(job, cur, progress);
    else if (job.step === 'gstr2b_pull') await handleGstr2bPull(job, cur, progress);
    else if (job.step === 'efiledpdf') await handleReturnPdf(job, cur, progress);
    else if (job.step === 'efiledview') await handleReturnView(job, cur, progress);
    else if (job.step === 'twob') await handleTwob(job, cur, progress);
    else if (job.step === 'twobdwld') await handleTwobDownload(job, cur, progress);
    else if (job.step === 'twoa') await handleTwoA(job, cur, progress);
    else if (job.step === 'twoadwld') await handleTwoADownload(job, cur, progress);
    else if (job.step === 'filing') await handleFiling(job, cur, progress);
    else if (job.step === 'gstr1_dash') await handleGstr1UploadDashboard(job, cur, progress);
    // A Refresh errors reloaded on the upload page reads it again; it never
    // uploads (handleGstr1UploadDashboard routes the same way).
    else if (job.step === 'gstr1_upload') {
      if (job.mode !== 'gstr1_refresh') await handleGstr1Upload(job, cur, progress);
      else if (await onOfflineUploadPageOrRetry(job, progress)) await handleGstr1RefreshErrors(job, cur, progress);
    }
    else if (job.step === 'gstr1_nil') await handleGstr1Nil(job, cur, progress);
    else if (job.step === 'einvoice_dash') await handleEinvoiceDashboard(job, cur, progress);
    else if (job.step === 'einvoice_excel') await handleEinvoiceExcel(job, cur, progress);
    else if (job.step === 'einvoice_pull') await handleEinvoicePull(job, cur, progress);
    // 0.19.5: e-invoice details (Excel) for a whole year (einvoice_year_pull).
    else if (job.step === 'einvyr_dash') await handleEinvYearDashboard(job, cur, progress);
    else if (job.step === 'einvyr_excel') await handleEinvYearExcel(job, cur, progress);
    else if (job.step === 'gstr3b_dash') await handleGstr3bDashboard(job, cur, progress);
    else if (job.step === 'gstr3b_fill31') await handleGstr3bFill31(job, cur, progress);
    else if (job.step === 'gstr3b_fill4') await handleGstr3bFill4(job, cur, progress);
    else if (job.step === 'logout') await handleLogout(job);
    else if (job.step === 'done') { await clearJob(); }
  } catch (e) {
    if (e && e.message === 'cancelled') { banner('Cancelled.', '#6b7280'); await clearJob({ stopped: 'the CAPTCHA was cancelled in the portal tab' }); }
    else {
      const reason = (e && e.message) || 'unknown error';
      banner('Error on ' + (job.step || '?') + ': ' + reason + ' — moving on.', '#dc2626');
      job.pqFail = 'Error on ' + (job.step || '?') + ' (' + (job.period || '') + '): ' + reason; // 0.20.0
      try { await GSTKdb.logClientSync(cur.clientId, job.step || 'unknown', 'failed', 'Unhandled: ' + reason + ' [ext ' + EXT_VERSION + ']'); } catch (_) {}
      if (ledgerJob(job)) { try { await GSTKdb.logStep(job.runId, cur.clientId, job.step || 'unknown', 'failed', /timed out/.test(reason) ? 'timeout' : 'other', reason); } catch (_) {} }
      // 0.19.5: a year of e-invoice details notes the month and goes on.
      if (job.mode === 'einvoice_year_pull') {
        if (job.step === 'einvyr_dash' || job.step === 'einvyr_excel') await einvYearAfterError(job, reason, progress);
        else await einvYearEnd(job, 'Unexpected error on step ' + (job.step || '?') + ': ' + reason + '.');
        return;
      }
      // 0.8.6: a push reports the error to its page (see the bounce above).
      const failPush = pushFailer(job);
      if (failPush) {
        await failPush(job, 'Unexpected error on step ' + (job.step || '?') + ': ' + reason
          + (job.mode === 'einvoice_pull' ? '. Nothing was saved; pull e-invoices again.' : '. Check the portal before pushing again.'));
      } else await advance(job);
    }
  }

  // 0.8.6: the result writer of a push job, or null for every other mode. A
  // push is one client and one period, and its page waits for a result, so
  // every way it can end goes through failUpload or failGstr3b.
  // 0.8.7: an e-invoice pull's page waits too: an idle or broken pull is
  // reported failed (failEinvoicePull), never left spinning.
  // 0.20.0: how the job of a queued Pull ended, for pullQueueNext: stopped
  // (opts.stopped), failed (a login that did not complete, a session that
  // kept dropping, an error, or a red banner when the job was cleared), else
  // done. Months that failed inside a job that went on are recorded on their
  // own rows (status), not here.
  function pqOutcome(j, opts) {
    const o = opts || {};
    const refusedClientIds = (j.loginRefused || []).map((r) => r && r.clientId).filter(Boolean);
    const base = { queueId: j.pullQueue.id, refusedClientIds, failPeriods: j.pqFailPeriods || [] };
    if (o.stopped) return { ...base, outcome: 'stopped', note: String(o.stopped) };
    const b = document.getElementById('gstk-banner');
    const red = !!(b && b.gstkColor === '#dc2626');
    if (j.pqFail || red || refusedClientIds.length) {
      return { ...base, outcome: 'failed', note: String(j.pqFail || (refusedClientIds.length ? 'The portal refused the saved login.' : bannerWords()) || '').slice(0, 300) };
    }
    const amber = !!(b && /^#(f59e0b|d97706)$/.test(b.gstkColor || ''));
    return { ...base, outcome: 'done', ...(amber ? { note: bannerWords().slice(0, 300) } : {}) };
  }
  function pushFailer(j) {
    if (!j) return null;
    if (j.mode === 'gstr3b_push') return failGstr3b;
    if (j.mode === 'gstr1_upload' || j.mode === 'gstr1_refresh') return failUpload;
    if (j.mode === 'einvoice_pull') return failEinvoicePull;
    return null;
  }
  // Which return a push result belongs to, as the page sent it (the job's
  // client and its 'MM/YYYY' period), so the page and the database never
  // apply it to whatever client happens to be selected when it arrives.
  function pushTarget(j) {
    const c = (j && j.clients && j.clients[j.idx || 0]) || {};
    return { clientId: c.clientId || (j && j.clientId) || null, period_month: (j && j.period) || null };
  }
  // The banner's words without its prefix, or a "moving on" that means
  // nothing for a one-client push.
  function bannerWords() {
    const b = document.getElementById('gstk-banner');
    return oneLine(b ? b.textContent : '').replace(/^GST Keeper Sync — /, '').replace(/(\s*—\s*(logged;\s*)?|\.\s*)moving\b.*$/i, '').replace(/[.\s]+$/, '');
  }

  // Move to the next period for the SAME client first (no logout — the tab
  // is already authenticated, so this just re-runs the same job.step against
  // the dashboard for the next period). Only once every period is done does
  // this fall through to the next client (log out first), or finish.
  async function advance(job) {
    // 0.21.17: a queued Pull remembers which months failed (they alone are asked
    // again), and a month that was read gives the session its full count of
    // new logins back, so a long Pull survives more than two logouts.
    if (job && job.pullQueue) {
      if (job.pqFail && job.pqFail !== job.pqFailSeen) { job.pqFailSeen = job.pqFail; job.pqFailPeriods = [...(job.pqFailPeriods || []), job.period]; }
      else if ((job.retries || 0) <= 2) delete job.retries;
    }
    // 0.21.13: another client's login was found while saving: this client's remaining months are not read from it.
    if (job && job.otherLogin && job.clients && job.clients[job.idx || 0]) {
      const why = job.otherLogin;
      delete job.otherLogin;
      if ((await stopForIdentity(job, job.clients[job.idx || 0], '', why)) === 'stopped') return;
    }
    // 0.21.3: a GSTR-1 filed JSON Pull ended by its login (the session kept dropping, a refused
    // password) says so for every month it had not saved, then ends for this client.
    if (job && job.mode === 'gstr1_json_pull' && job.g1j && job.clients && job.clients[job.idx || 0]) {
      await g1jFinish(job, job.clients[job.idx || 0], job.g1j, 'session');
      return;
    }
    // 0.19.3: a vendor GSTIN lookup reaches here only when its login (or an
    // error outside its own handler) ended it: its run says so.
    if (job && job.mode === 'gstin_search' && job.vendorRunId) await gsRunEnd(job, 'stopped', 'the portal login did not complete (' + (bannerWords() || 'no answer from the portal') + ')');
    // 0.19.5: a year of e-invoice details reaches here only when its login (or
    // an error outside its own steps) ended it: the months not reached say so.
    if (job && job.mode === 'einvoice_year_pull') { await einvYearEnd(job, 'The portal login did not complete (' + (bannerWords() || 'no answer from the portal') + ').'); return; }
    // 0.8.6: a push reaches here only when its login ended it (a refused
    // password, a CAPTCHA the portal kept rejecting, an unexpected page): the
    // bounce and error paths above report themselves. Its page still waits.
    const failPush = pushFailer(job);
    if (failPush) { await failPush(job, 'The portal login did not complete, so nothing was pushed: ' + (bannerWords() || 'no answer from the portal') + '.'); return; }
    if (job.mode === 'login') { await clearJob(); return; }
    if (job.periodIdx + 1 < job.periods.length) {
      job.periodIdx++;
      job.period = job.periods[job.periodIdx];
      // 0.13.0: a GSTR-2B pull starts each month from the dashboard tile again
      // (the step stayed 'gstr2b_pull', so the next month landed on the wrong
      // host and the job was cleared after the first month); the combined 2A +
      // 2B pull starts each month with whatever that month wants.
      if (job.mode === 'gstr2b_pull') job.step = 'gstr2b_pull_dash';
      else if (job.mode === 'gstr2a2b_pull') job.step = stepFor2a2b(job);
      await setJob(job);
      banner('Period done — moving to ' + job.period + '…', '#2563eb');
      // GSTR-9 years go to the Annual Return page, not the current FY's return filing.
      location.href = job.mode === 'gstr9_pull' || job.mode === 'gstr9_8a_pull' || job.mode === 'annual_status_pull' || job.mode === 'annual_pdf_pull' ? 'https://return.gst.gov.in/returns2/auth/annualreturn' : 'https://return.gst.gov.in/returns/auth/dashboard';
      return;
    }
    // 0.15.0: returns of this client the pull did not reach (a refused
    // password, a session that kept dropping) are logged in GST Keeper as
    // well, so Filing Status shows why after a reload.
    if (job.mode === 'returnpdf') await reportUnreached(job, job.clients[job.idx], bannerWords());
    job.idx++;
    // 0.15.0: a filed-return pull starts each client at its first return.
    job.retIdx = 0;
    if (job.idx < job.clients.length) {
      job.periodIdx = 0;
      job.period = job.periods[0];
      job.step = 'logout';
      // Confirmed live 2026-09-13: this counter was never reset per client —
      // a client that genuinely exhausted all 3 auto-retries left
      // job.captchaRetry at 3, so the VERY NEXT client in the queue would
      // skip straight to "retries exhausted" on its own first bounce-back,
      // even for a plain one-off CAPTCHA typo unrelated to their password.
      delete job.captchaRetry;
      await setJob(job);
      banner('Client done — switching to the next…', '#2563eb');
      location.href = 'https://services.gst.gov.in/services/logout';
    } else {
      // 0.8.1: say which clients were left out for a refused password.
      const refused = job.loginRefused || [];
      // 0.15.0: a filed-return pull says what each return came to.
      if (job.mode === 'returnpdf') {
        const n = {};
        for (const r of job.retResults || []) n[r.outcome] = (n[r.outcome] || 0) + 1;
        const words = { filed: 'filed', refreshed: 'pulled again', conflict: 'conflict', refused: 'refused', not_found: 'not found', failed: 'failed' };
        const parts = Object.keys(words).filter((k) => n[k]).map((k) => n[k] + ' ' + words[k]);
        const clean = !(n.conflict || n.refused || n.not_found || n.failed) && !refused.length;
        banner('Pull done: ' + (parts.join(', ') || 'nothing pulled') + (clean ? ' ✓' : '. See Filing Status for each return.')
          + (refused.length ? ' Not logged in (password refused): ' + refused.map((r) => r.name).join(', ') + '.' : '')
          + ' You can close this tab.', clean ? '#16a34a' : '#d97706');
      } else banner('All ' + job.clients.length + ' client(s) done ✓'
        + (refused.length ? ' · not logged in (password refused): ' + refused.map((r) => r.name).join(', ') + ' — change them in Edit Client' : '')
        + ' — you can close this tab.', refused.length ? '#d97706' : '#16a34a');
      // An agent or scheduled job's run belongs to the queue (portal_job_finish closes it).
      if (job.runId && !job.agent && !job.runner) { try { await GSTKdb.runFinish(job.runId, 'done'); } catch (e) { /* ledger is diagnostic */ } }
      // 0.15.0: the Filing Status page hears every return's outcome.
      if (job.mode === 'returnpdf') await publishReturnResults(job);
      await clearJob();
    }
  }
  // Records one Sync All attempt for the Notices Dashboard's Company List
  // page — only when job.logSync is set (see background.js's
  // startAllClientsSectionPull: only the 'notices' Sync All sets it). Every
  // other job/mode never sets this flag, so this is a no-op for them, and a
  // failure here is diagnostic-only — it must never block the job itself.
  async function logSyncAttempt(job, cur, status, message) {
    if (!job.logSync) return;
    try { await GSTKdb.logClientSync(cur.clientId, 'notices', status, message || null); } catch (e) { /* diagnostic only */ }
  }

  // Unlike logSyncAttempt above, NOT gated on job.logSync — a login failure
  // means we never even reached this client's actual pull step, for ANY job
  // mode (Sync All, Fetch Company, a single Reports Hub pull, ...), so it's
  // worth recording regardless of which flow triggered it. Read by Company
  // List's Status/Status Message columns exactly like every other
  // client_sync_log row — surfaces as a real, distinguishable failure
  // instead of looking identical to "never synced".
  // 0.8.3: `reason` says why. Only a refused password is 'login_failed'; a
  // CAPTCHA the portal kept rejecting is 'captcha_failed' and an unexpected
  // page 'portal_error', so neither reads as a password issue anywhere.
  async function logLoginFailure(job, cur, message, reason) {
    await reportPortalLogin(job, 'failed', message || 'The GST portal login did not complete.');
    const why = reason || 'login_failed';
    job.pqFail = 'Login did not complete: ' + (message || why); // 0.20.0: a queued Pull reports this job failed
    try { await GSTKdb.logClientSync(cur.clientId, 'login_failed', 'failed', message || null); } catch (e) { /* diagnostic only */ }
    if (ledgerJob(job)) { try { await GSTKdb.logStep(job.runId, cur.clientId, 'login', 'failed', why, message || null); } catch (e) { /* diagnostic only */ } }
  }

  async function reportPortalLogin(job, status, message) {
    if (job.mode !== 'login') return;
    const client = job.clients && job.clients[0];
    try { await store.set({ gstk_portal_login_status: {
      requestId: job.requestId || null, clientId: client && client.clientId,
      clientName: client && client.creds && client.creds.name,
      status, ...(message ? { message } : {}), at: Date.now(),
    } }); } catch (e) { /* the portal job can still continue without page status */ }
  }

  // ── 0.8.1: a refused password ends the client, once ──────────────────────
  // Before 0.8.1 a wrong or changed password kept the run on that client: a
  // person typing the CAPTCHAs was asked for one after another for the same
  // client (the portal's answer was read only after an automatic fill), and an
  // automatic fill tried three more times when it could not read the answer.
  // Now the answer is read after every Login press, whoever pressed it; a
  // refusal is logged once, remembered, and the run moves to the next client.

  // A bulk or scheduled run: never offers a password the portal refused. One
  // client logged in by a person's own click is still tried (and clears the
  // mark when it works), so the firm can always check a password by hand.
  // Function declarations, not consts: the dispatcher runs a step before the
  // lines of this file below it have run (CHANGELOG 0.5.0, "before initialization").
  function bulkJob(job) { return !!(job.runner || job.agent || (Array.isArray(job.clients) && job.clients.length > 1)); }

  function shown(el) { return !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'; }
  function oneLine(t) { return String(t || '').replace(/\s+/g, ' ').trim(); }

  // The portal's change, reset or first-time password page: by its address, or
  // by what it shows (two or more password boxes and words about a new password).
  // The login form itself has one password box, so it never reads as one.
  function passwordChangePage() {
    const href = String(location.href || '');
    if (/services\/login/.test(href)) return false;
    if (/(change|reset|new|force|expir|update|first)[-_]?(user)?[-_]?pass(word)?|pwd(change|reset)|forgotpassword/i.test(href)) return true;
    const boxes = $$('input[type=password]').filter((el) => shown(el));
    if (boxes.length < 2) return false;
    const text = oneLine((document.body && document.body.innerText) || '').slice(0, 4000);
    return /(new|change|reset|confirm|re-?enter)\s+(your\s+)?password|password\s+(has\s+)?expired/i.test(text);
  }

  // What the login form says now: the portal's message elements that are on
  // screen, and any line of the form that reads as a refusal.
  function loginMessages() {
    const out = [];
    const add = (t) => { t = oneLine(t); if (t && t.length <= 300 && !out.includes(t)) out.push(t); };
    for (const el of $$(LOGIN_ERR_SEL)) if (shown(el) && !el.closest('#gstk-banner')) add(el.innerText || el.textContent);
    const user = $('#username');
    const form = user && user.closest('form');
    if (form) for (const line of String(form.innerText || '').split('\n')) if (LOGIN_REFUSALS.some((r) => r.rx.test(line))) add(line);
    return out;
  }

  // 'refused' (with why), 'captcha', 'other', or 'none' when nothing is shown.
  function classifyLogin(msgs) {
    const refusal = (m) => LOGIN_REFUSALS.find((r) => r.rx.test(m));
    for (const m of msgs) {
      const hit = !LOGIN_CAPTCHA_RX.test(m) && refusal(m);
      if (hit) return { kind: 'refused', reason: hit.reason, message: m };
    }
    const cap = msgs.find((m) => LOGIN_CAPTCHA_RX.test(m) && !refusal(m));
    if (cap) return { kind: 'captcha', message: cap };
    if (msgs.length) return { kind: 'other', message: msgs[0] };
    return { kind: 'none', message: '' };
  }

  function whenText(iso) {
    const d = new Date(iso);
    return isNaN(d) ? 'an earlier run' : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function noteRefused(job, cur, skipped) {
    job.loginRefused = [...(job.loginRefused || []), { name: (cur.creds && cur.creds.name) || 'Client', skipped: !!skipped, clientId: cur.clientId || null }];
  }

  // The portal refused this client's saved password: remember it, log it once,
  // and move to the next client. Never tried again until the password changes.
  async function refuseClient(job, cur, progress, pass, verdict) {
    const words = REFUSAL_WORDS[verdict.reason] || 'The portal refused the saved password';
    try { await GSTKdb.pwRefusalMark(cur.clientId, cur.creds.user, pass, { reason: verdict.reason, message: verdict.message, name: cur.creds.name }); }
    catch (e) { /* the sync log below still says it */ }
    // 0.8.2: and in GST Keeper itself (Notices · Settings, "Portal password
    // issues"), so the team sees it and every sync, in any Chrome, skips it.
    try { await GSTKdb.loginIssueSet(cur.clientId, verdict.reason, verdict.message); } catch (e) { /* older database */ }
    noteRefused(job, cur, false);
    banner(cur.creds.name + ': ' + words.toLowerCase() + ' — logged; moving to the next client.' + progress, '#dc2626');
    await logLoginFailure(job, cur, words + ' (the portal said: "' + verdict.message.slice(0, 200) + '"). '
      + 'Not tried again until the password is changed in Edit Client.');
    await sleep(1500); // long enough to read the banner
    await advance(job);
  }

  // A Login press, noted in the tab's sessionStorage (it survives a page load),
  // so a refusal the portal answers with a fresh login page rather than in
  // place is still read as this press's answer on the next load.
  function notePress(cur) {
    try { sessionStorage.setItem('gstk_login_pressed', JSON.stringify({ client: cur.clientId, at: Date.now() })); } catch (e) { /* in-place answers are read anyway */ }
  }
  function takePress(cur) {
    try {
      const p = JSON.parse(sessionStorage.getItem('gstk_login_pressed') || 'null');
      sessionStorage.removeItem('gstk_login_pressed');
      return !!p && p.client === cur.clientId && Date.now() - p.at < 90000;
    } catch (e) { return false; }
  }

  // After an automatic Login press: wait for the portal's answer (a new page,
  // or a new message on the form) and act on it. `before` are the messages the
  // form already showed, which say nothing about this press.
  async function settleAutoLogin(job, cur, progress, pass, before, guard) {
    // A refusal is acted on the moment it shows; any other message only once
    // the page has had 2.5 s to settle (a "please wait" is not an answer).
    let msgs = [];
    const t0 = Date.now();
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      if (!/services\/login/.test(location.href)) { if (isLoggedIn()) return; continue; }
      msgs = loginMessages().filter((m) => !before.includes(m));
      if (classifyLogin(msgs).kind === 'refused' || (msgs.length && Date.now() - t0 >= 2500)) break;
    }
    if (!/services\/login/.test(location.href)) {
      if (isLoggedIn() || guard.done) return; // genuinely logged in: the dispatcher carries on
      guard.done = true;
      const heading = (($('h1,h2,h3') || {}).textContent || '').trim().slice(0, 160);
      const reason = 'Landed on an unrecognized page after login (' + location.pathname + (heading ? ': "' + heading + '"' : '') + ') — not the login form, but no logged-in signal either.';
      banner('Could not log in ' + cur.creds.name + ' — unexpected page after login. Moving on.' + progress, '#dc2626');
      await logLoginFailure(job, cur, reason, 'portal_error');
      await advance(job);
      return;
    }
    if (guard.done) return; // the person watcher already acted on this answer
    guard.done = true;
    const verdict = classifyLogin(msgs);
    if (verdict.kind === 'refused') { await refuseClient(job, cur, progress, pass, verdict); return; }
    const tries = Number(job.captchaRetry || 0);
    // An answer that is neither a refusal nor a CAPTCHA gets one more try with
    // the same password, never three; the same answer again ends the client.
    if (verdict.kind === 'other') {
      if (job.loginOther) {
        banner('Could not log in ' + cur.creds.name + ' (' + verdict.message.slice(0, 120) + ') — logged; moving on.' + progress, '#dc2626');
        await logLoginFailure(job, cur, 'The portal did not log in: "' + verdict.message.slice(0, 200) + '"');
        await advance(job);
        return;
      }
      job.loginOther = verdict.message;
    }
    if ($('#captcha') && tries < 3) {
      job.captchaRetry = tries + 1;
      delete job.captchaWaitSince;
      await setJob(job);
      location.reload();
      return;
    }
    // 0.8.3: three CAPTCHAs the portal would not take (or no answer at all) say
    // nothing about the password: logged as a CAPTCHA failure, never marked as
    // a password issue, and the client is tried again on the next sync.
    banner('Could not log in ' + cur.creds.name + ': the portal did not accept the CAPTCHA 3 times — moving on.' + progress, '#dc2626');
    await logLoginFailure(job, cur, 'CAPTCHA not accepted 3 times'
      + (verdict.message ? ' (the portal said: "' + verdict.message.slice(0, 200) + '")' : ' (the portal gave no answer)')
      + '. The password was not refused; tried again on the next sync.', 'captcha_failed');
    await advance(job);
  }

  // A person types the CAPTCHA and presses Login: the portal's answer is read
  // the same way, so a refused password moves the run on instead of asking
  // for another CAPTCHA for the same client. Only a refusal is acted on; a
  // CAPTCHA typo is left to the person, as on the portal itself.
  function watchPersonLogin(job, cur, progress, pass, guard) {
    const before = loginMessages();
    const pressed = (e) => {
      const t = e.target && e.target.closest ? e.target : null;
      if (e.type === 'keydown' ? (e.key === 'Enter' && t && t.closest('form, #username, #user_pass, #captcha'))
        : (t && /log\s*in/i.test(((t.closest('button, input[type=submit]') || {}).textContent || '') + ((t.closest('input[type=submit]') || {}).value || '')))) notePress(cur);
    };
    document.addEventListener('click', pressed, true);
    document.addEventListener('keydown', pressed, true);
    const timer = setInterval(async () => {
      if (guard.done) { clearInterval(timer); return; }
      if (!/services\/login/.test(location.href)) return;
      const verdict = classifyLogin(loginMessages().filter((m) => !before.includes(m)));
      if (verdict.kind !== 'refused') return;
      guard.done = true;
      clearInterval(timer);
      await refuseClient(job, cur, progress, pass, verdict);
    }, 750);
  }

  // The run ledger (sync_run_items) records the notices module's syncs only;
  // a GSTR-3B or ledger pull keeps writing client_sync_log as before.
  function ledgerJob(job) {
    return !!job.runId || ['notices', 'notices_bundle', 'refunds', 'drc03'].includes(job.mode);
  }

  // A scheduled job (runner.js) waits captcha_wait_secs for the CAPTCHA box.
  function runnerWaitMs(job) {
    return Math.min(900, Math.max(30, Number(job.runner && job.runner.captchaWaitSecs) || 120)) * 1000;
  }
  // A scheduled job that ends on this page (CAPTCHA not filled in time, no login
  // form): the runner records it on the queue, which tries the client again later.
  async function runnerEnd(job, outcome, reason, error) {
    try { await GSTKdb.runnerEndJob({ jobId: job.runner.jobId, outcome, reason, error }); } catch (e) { /* the runner's own deadline ends it */ }
  }

  async function handleLogout(job) {
    // On the logout page now — let the previous client's session fully clear, then
    // start the next client's login.
    await sleep(2000);
    job.step = 'login';
    delete job.captchaWaitSince;
    await setJob(job);
    location.href = 'https://services.gst.gov.in/services/login';
  }

  async function handleLogin(job, cur, progress) {
    if (isLoggedIn()) {
      // 0.8.8: whose session is this? Another taxpayer's is logged out first.
      banner('Checking which taxpayer the GST portal is logged in as…' + progress);
      if ((await confirmSessionIdentity(job, cur, progress)) !== 'ok') return;
      job.retries = 0;
      delete job.captchaRetry;
      delete job.captchaWaitSince;
      delete job.loginOther;
      try { sessionStorage.removeItem('gstk_login_pressed'); } catch (e) { /* none noted */ }
      // 0.8.1: the portal took this password: any earlier refusal is over.
      try { await GSTKdb.pwRefusalClear(cur.clientId); } catch (e) { /* only a later skip would notice */ }
      try { await GSTKdb.loginIssueSet(cur.clientId, null, null); } catch (e) { /* older database */ }
      // 0.21.13: a failed login on record is over too (only a failure was ever logged).
      try { await GSTKdb.loginOk(cur.clientId, ledgerJob(job) ? job.runId : null); } catch (e) { /* a status line only */ }
      try { await GSTKdb.clearCaptchaNotice(); } catch (e) { /* optional */ }
      if (job.mode === 'returnpdf') {
        banner('Logged in — fetching the return + PDF…' + progress);
        job.step = 'efiledpdf';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/efiledReturns';
      } else if (job.mode === 'twob') {
        banner('Logged in — opening the returns dashboard…' + progress);
        job.step = 'twob';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'twoa') {
        banner('Logged in — opening the returns dashboard…' + progress);
        job.step = 'twoa';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'filing') {
        banner('Logged in — opening the filing page…' + progress);
        job.step = 'filing';
        await setJob(job);
        // The tab was foregrounded for the CAPTCHA step below — send it
        // back to the background for the automated dashboard navigation
        // (FY/Quarter/Month/Search/tile-finding in handleFiling); it comes
        // back to the foreground right before the final "Prepare Online"
        // click. Best-effort: a failure here just leaves the tab visible,
        // it never blocks the actual job.
        try { await GSTKdb.backgroundTab(); } catch (e) { /* non-fatal */ }
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'gstr1_upload') {
        banner((gstr1Attached(job)
          ? 'Logged in — opening the GSTR-1 upload page to read the status of the upload (the JSON is not sent again)…'
          : 'Logged in — opening the returns dashboard for the GSTR-1 upload…') + progress);
        job.step = 'gstr1_dash';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'einvoice_pull') {
        // 0.9.0: the month's GSTR-1 is opened first, for its e-invoice details.
        banner('Logged in — opening GSTR-1 for ' + job.period + ' on the returns dashboard…' + progress);
        job.step = 'einvoice_dash';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'gstr1_refresh') {
        banner('Logged in — checking the portal for the latest error report…' + progress);
        job.step = 'gstr1_dash';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'gstr3b_push') {
        banner('Logged in — opening the returns dashboard for GSTR-3B…' + progress);
        job.step = 'gstr3b_dash';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'liabilityledger') {
        banner('Logged in — reading the Liability Register…' + progress);
        job.step = 'liabilityledger';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/ledger/taxdetailedledger';
      } else if (job.mode === 'cashledger') {
        banner('Logged in — reading the Cash Ledger…' + progress);
        job.step = 'cashledger';
        await setJob(job);
        location.href = 'https://payment.gst.gov.in/payment/auth/ledger/detailedledger';
      } else if (job.mode === 'notices' || job.mode === 'notices_bundle') {
        // 'notices_bundle' is the Notices Dashboard's "Sync All" — starts the
        // same place as a standalone Notices pull, but (via chainOrStop
        // below) continues on through Refunds and DRC-03 for the same
        // client instead of stopping, since a human clicking one "Sync All"
        // button expects all three, not just the first.
        banner('Logged in — reading Notices & Orders…' + progress);
        job.step = 'notices';
        await setJob(job);
        location.href = 'https://services.gst.gov.in/services/auth/notices';
      } else if (job.mode === 'refunds') {
        // Reads the case list straight from the same JSON API DRC-03 already
        // uses (litserv/auth/api/case/search, caseTypeCd 'RFUND' instead of
        // 'ADJVP') — confirmed live 2026-09-07 directly from the portal's
        // own public casesearchctrl.js source, not guessed. No registration-
        // date lookup needed for this (DRC-03 doesn't need one either — that
        // was only ever a Filing-Year-form workaround, now moot since the
        // whole DOM form is gone). 'refund_docs' (the document harvest,
        // below) is now the exact same story — see handleRefundDocs — so it
        // shares this same direct routing rather than its old separate
        // reg-date/window-walk detour. 'notices_bundle' never reaches here —
        // it's matched earlier in this same if-chain (starts at Notices,
        // chains into 'refunds' afterward, see chainOrStop).
        banner('Logged in — reading Refund applications…' + progress);
        job.step = 'refunds';
        await setJob(job);
        location.href = 'https://services.gst.gov.in/litserv/auth/case/search';
      } else if (job.mode === 'refund_docs') {
        banner('Logged in — reading Refund documents…' + progress);
        job.step = 'refund_docs';
        await setJob(job);
        location.href = 'https://services.gst.gov.in/litserv/auth/case/search';
      } else if (job.mode === 'drc03') {
        banner('Logged in — reading DRC-03 filings…' + progress);
        job.step = 'drc03';
        await setJob(job);
        location.href = 'https://services.gst.gov.in/litserv/auth/case/search';
      } else if (job.mode === 'taxpayerprofile') {
        banner('Logged in — reading Taxpayer Profile…' + progress);
        job.step = 'taxpayerprofile';
        await setJob(job);
        location.href = 'https://services.gst.gov.in/services/auth/myprofile';
      } else if (job.mode === 'challans') {
        banner('Logged in — reading Challan Summary…' + progress);
        job.step = 'challans';
        await setJob(job);
        location.href = 'https://payment.gst.gov.in/payment/auth/challanhistory';
      } else if (job.mode === 'gstr3b_pull') {
        banner('Logged in — reading filed GSTR-3B…' + progress);
        job.step = 'gstr3b_pull';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'gstr9_pull') {
        banner('Logged in — opening the Annual Return page for GSTR-9…' + progress);
        job.step = 'gstr9_pull';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns2/auth/annualreturn';
      } else if (job.mode === 'annual_status_pull') {
        // 0.20.2: GSTR-9 / 9C filed status (read only, nothing pressed).
        banner('Logged in — reading the GSTR-9 / 9C filed status…' + progress);
        job.step = 'annual_status';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns2/auth/annualreturn';
      } else if (job.mode === 'annual_pdf_pull') {
        // 0.20.3: one client's filed GSTR-9 / 9C PDF (read and download only).
        banner('Logged in — downloading the filed GSTR-9 / 9C PDF…' + progress);
        job.step = 'annual_pdf';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns2/auth/annualreturn';
      } else if (job.mode === 'gstr9_8a_pull') {
        banner('Logged in — opening the Annual Return page for GSTR-9 Table 8A…' + progress);
        job.step = 'gstr9_8a_pull';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns2/auth/annualreturn';
      } else if (job.mode === 'gstr1_pull') {
        banner('Logged in — reading filed GSTR-1…' + progress);
        job.step = 'gstr1_pull';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'gstr1_json_pull') {
        banner('Logged in — requesting the filed GSTR-1 JSON…' + progress);
        job.step = 'gstr1_json_pull';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'revrclm_pull') {
        banner('Logged in — reading the Credit Reversal and Re-claimed Statement…' + progress);
        job.step = 'revrclm_pull';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'rcmliab_pull') {
        banner('Logged in — reading the RCM Liability/ITC Statement…' + progress);
        job.step = 'rcmliab_pull';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (npKinds()[job.mode]) {
        banner('Logged in — opening ' + npKinds()[job.mode].label + '…' + progress);
        job.step = 'newportal';
        delete job.np;
        await setJob(job);
        location.href = 'https://services.gst.gov.in/services/auth/fowelcome';
      } else if (job.mode === 'creditledgertxn') {
        banner('Logged in — reading Credit Ledger (transaction detail)…' + progress);
        job.step = 'creditledgertxn';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/ledger/detailedledger';
      } else if (job.mode === 'gstr2a_pull') {
        banner('Logged in — reading GSTR-2A (B2B)…' + progress);
        job.step = 'gstr2a_pull';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'gstr2b_pull') {
        banner('Logged in — opening the returns dashboard for GSTR-2B…' + progress);
        job.step = 'gstr2b_pull_dash';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'gstr2a2b_pull') {
        // 0.13.0: the 2A vs 2B report's Pull. One login; per period, the 2A
        // and / or the 2B that job.want asks for (see stepFor2a2b / afterGstr2a).
        banner('Logged in: reading GSTR-2A and GSTR-2B…' + progress);
        job.step = stepFor2a2b(job);
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'gstr1_full_pull') {
        // 0.19.1: the full-year GSTR-1 documents report's Pull (see handleGstr1FullPull).
        banner('Logged in — reading filed GSTR-1, every section…' + progress);
        job.step = 'gstr1_full_pull';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'gstr1a_pull') {
        // 0.21.4: GSTR-1A figures, every section of every month (see handleGstr1aPull).
        banner('Logged in — reading filed GSTR-1A, every section…' + progress);
        job.step = 'gstr1a_pull';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'einvoice_year_pull') {
        // 0.19.5: e-invoice details (Excel) for every month asked for; a login
        // after a dropped session resumes at the month it was on (periodIdx).
        banner('Logged in — opening GSTR-1 for ' + job.period + ' to download its e-invoice details…' + progress);
        job.step = 'einvyr_dash';
        delete job.einvYearRetry;
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      } else if (job.mode === 'gstin_search') {
        // 0.19.0: the Vendor GSTIN Risk report's Pull. The lookups run from a
        // logged-in services.gst.gov.in page (see handleGstinSearch).
        banner('Logged in: looking up vendor GSTINs on Search Taxpayer…' + progress);
        job.step = 'gstin_search';
        await setJob(job);
        // 0.19.3: the run ledger (vendor_lookup_runs): past the login.
        await gsRun(job, { status: 'running', stage: 'search_page' });
        location.href = 'https://services.gst.gov.in/services/auth/fowelcome';
      } else if (job.mode === 'login') {
        // Simple login from the Clients → Credentials "Login" button: log in and
        // stop on the portal, no return/ledger navigation.
        banner('Logged in ✓ — ' + cur.creds.name + '. You are on the GST portal; this tab is yours now.', '#16a34a');
        await reportPortalLogin(job, 'success');
        await clearJob();
      } else if (job.mode === 'noticeopen') {
        // From a Notices Dashboard row's "Portal" icon: log in and land on
        // Notices & Orders, then stop — the specific notice's own view/reply
        // flow varies by notice type (see background.js's startNoticeOpen),
        // so we get the human to the right list logged in as the right
        // client and let them take it from there (search by ref no.).
        const ref = job.referenceNumber ? ' — search for "' + job.referenceNumber + '" in the list.' : '';
        banner('Logged in ✓ — ' + cur.creds.name + '. Opening Notices & Orders' + ref, '#16a34a');
        await clearJob();
        location.href = 'https://services.gst.gov.in/services/auth/notices';
      } else {
        banner('Logged in — reading ledgers…' + progress);
        job.step = 'ledger';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/ledger/detailedledger';
      }
      return;
    }
    if (!/services\/login/.test(url)) { location.href = 'https://services.gst.gov.in/services/login'; return; }
    // 'filing' jobs open this tab in the background (see startFilingOpen in
    // background.js) so the automated Returns-Dashboard navigation doesn't
    // play out on screen — but everything from here through the CAPTCHA is
    // either shown to a human (the login form itself) or could fail in a
    // way only a human can act on ("Login form did not load"), so bring it
    // forward now rather than right before the CAPTCHA wait specifically.
    // Every other job mode's tab was already foreground from creation, so
    // this is a no-op for them either way.
    if (job.mode === 'filing') { try { await GSTKdb.focusTab(); } catch (e) { /* non-fatal */ } }
    banner('Logging in ' + cur.creds.name + '…' + progress
      + (gstr1Attached(job) ? ' The GSTR-1 JSON was already uploaded (' + istTime(job.gstr1.attached.at) + '): this login only reads its status; the JSON is not sent again.' : ''));
    if (!(await waitFor('#username'))) {
      banner('Login form did not load — reload the page.', '#dc2626');
      if (job.mode === 'login') { await reportPortalLogin(job, 'failed', 'The GST portal login form did not load.'); await clearJob(); }
      if (job.runner) await runnerEnd(job, 'retry', 'portal_error', 'The portal login page did not load.');
      return;
    }
    let portalPass = cur.creds.pass || null; // jobs saved by extension < 0.4.0 still carry it
    // 0.21.1: a Chrome that cannot read the password (not paired with GST
    // Keeper, or the database not answering) is told so; 0.21.0 said "No saved
    // GST portal password" for it, though the password was saved.
    let passProblem = null;
    if (!portalPass) {
      try { portalPass = await GSTKdb.getPortalPassword(cur.clientId); }
      catch (e) { portalPass = null; passProblem = String((e && e.message) || e || '').replace(/^Error:\s*/, '') || 'The saved password could not be read.'; }
    }
    // 0.8.1: this page may itself be the portal's answer to this client's Login
    // press (a refusal sent back as a fresh page): read it before filling again.
    if (takePress(cur)) {
      await sleep(600);
      const answer = classifyLogin(loginMessages());
      if (answer.kind === 'refused') { await refuseClient(job, cur, progress, portalPass, answer); return; }
    }
    setVal($('#username'), cur.creds.user);
    if (!portalPass) {
      if (passProblem) banner('Could not read the GST portal password for ' + cur.creds.name + ': ' + passProblem, '#dc2626');
      else banner('No saved GST portal password for ' + cur.creds.name + ' — update it in Edit Client.', '#dc2626');
      if (job.mode === 'login') { await reportPortalLogin(job, 'failed', passProblem || 'No saved GST portal password for this client.'); await clearJob(); }
      // Nobody is at a scheduled sync to read the banner: it goes in the run ledger, and the client fails with it.
      if (job.runner) { await logLoginFailure(job, cur, passProblem ? 'Could not read the saved portal password: ' + passProblem : 'No saved GST portal password for this client.'); await advance(job); }
      // 0.8.6: nor at a push, whose page waits for a result.
      else if (pushFailer(job)) await advance(job);
      return;
    }
    // 0.8.8: the portal takes passwords of 8 to 15 characters, and its own
    // password box stops at 15. A longer saved password (MAHIL INFRA, 17, saved
    // when the portal asked for a new one) is never accepted: the form is not
    // even sent, the portal says nothing, and 0.8.7 read the silence as a
    // CAPTCHA the portal kept rejecting. It is not tried: the client is marked
    // with a password issue that says what to fix.
    if (portalPass.length < 8 || portalPass.length > 15) {
      const message = 'The GST portal password saved for ' + cur.creds.name + ' is ' + portalPass.length + ' characters long; the portal accepts 8 to 15, so it cannot log in. '
        + (portalPass.length > 15 ? 'The portal\'s password box stops at 15 characters, so the password set on the portal is probably the first 15 of the saved one. ' : '')
        + 'Log in by hand once, then save the correct password in Edit Client.';
      banner(message + progress, '#dc2626');
      try { await GSTKdb.loginIssueSet(cur.clientId, 'wrong_password', message); } catch (e) { /* older database */ }
      await logLoginFailure(job, cur, message, 'wrong_password');
      const failPush = pushFailer(job);
      if (failPush) { await failPush(job, message); return; }
      if (job.runner || job.agent || bulkJob(job)) { await sleep(1500); await advance(job); return; }
      await clearJob();
      return;
    }
    // 0.8.1: a password the portal already refused is not offered again in a
    // bulk or scheduled run: the client is logged and the run moves on, until
    // the password saved in GST Keeper changes.
    if (bulkJob(job)) {
      let refused = null;
      try { refused = await GSTKdb.pwRefusalCheck(cur.clientId, cur.creds.user, portalPass); } catch (e) { refused = null; }
      if (refused) {
        banner('Skipping ' + cur.creds.name + ' — the portal refused this password on ' + whenText(refused.at) + '; logged.' + progress, '#dc2626');
        noteRefused(job, cur, true);
        await logLoginFailure(job, cur, 'Not tried: the portal refused this saved password on ' + whenText(refused.at)
          + (refused.message ? ' ("' + String(refused.message).slice(0, 160) + '")' : '')
          + '. Change it in Edit Client, or log the client in once from GST Keeper, and the next sync tries it again.');
        await sleep(1200);
        await advance(job);
        return;
      }
    }
    setVal($('#user_pass'), portalPass);
    // One answer to a Login press is acted on, whoever pressed it. A person may
    // type this CAPTCHA (any sync but a scheduled or agent one): their Login is
    // watched from now, since the wait below only ends for an automatic fill.
    const guard = { done: false };
    if (!job.runner && !job.agent) watchPersonLogin(job, cur, progress, portalPass, guard);
    await waitFor('#imgCaptcha', 8000);
    // A notices sync tab is often behind other windows: say so on the desktop.
    // An agent job's CAPTCHA goes to the app's CAPTCHA wall instead, a
    // scheduled job's is filled by the CAPTCHA extension in this Chrome, and
    // every other pull (2B, GSTR-1, 3B, ledgers…) logs in as it always did.
    if (!job.agent && !job.runner && ledgerJob(job)) { try { await GSTKdb.notifyCaptcha(cur.creds.name, progress); } catch (e) { /* optional */ } }
    // No custom popup — the CAPTCHA is typed straight into the portal's own
    // native #captcha field. The field has no maxlength/expected-length we
    // can read (confirmed live: only a numeric-only ng-pattern), so "is it
    // done yet" can't be answered by length. Instead we tell a HUMAN typing
    // it from an AUTOMATED fill (an OCR result, or any other script setting
    // .value in one shot) by how the value changes: a real keystroke grows
    // the value by exactly one character at a time, while a programmatic
    // fill jumps the value by more than one character in a single 'input'
    // event (the field also blocks a real clipboard paste via
    // data-ng-paste, so a multi-character jump can only mean a script wrote
    // it, never a person). Only an automated jump auto-submits; a human
    // typing one character at a time is left alone entirely — they press
    // Enter or click Login themselves, same as using the portal directly.
    // This replaces the old "click the instant the box is non-empty" logic,
    // which fired on literally the first keystroke and submitted a
    // guaranteed-wrong, half-typed CAPTCHA.
    const cap = $('#captcha');
    let autoFilled = false;
    if (cap) {
      if (job.runner) {
        // The runner (background) ends a wait this page's timer misses, e.g. in a throttled tab.
        job.captchaWaitSince = Date.now();
        await setJob(job);
        banner('Waiting for the CAPTCHA extension in this Chrome to fill the CAPTCHA…' + progress);
      }
      autoFilled = await new Promise((resolve) => {
        let prevLen = (cap.value || '').length;
        let keyed = false;
        let settled = false;
        let poll = null;
        const done = (filled) => {
          if (settled) return;
          settled = true;
          cap.removeEventListener('input', onInput);
          cap.removeEventListener('keydown', onKey);
          document.documentElement.removeAttribute('data-gstk-helper-captcha');
          clearTimeout(giveUp);
          if (poll) clearInterval(poll);
          resolve(filled);
        };
        const onInput = () => {
          const newLen = (cap.value || '').length;
          const delta = newLen - prevLen;
          prevLen = newLen;
          if (delta > 1 && newLen > 0) done(true);
          // A one-character-at-a-time change (typing or backspacing) never
          // resolves here — the human submits manually, and this promise
          // is left to time out below.
        };
        const onKey = (e) => { if (e.isTrusted) keyed = true; };
        cap.addEventListener('input', onInput);
        cap.addEventListener('keydown', onKey);
        document.documentElement.setAttribute('data-gstk-helper-captcha', 'ready');
        // The office agent waits for this before it shows the CAPTCHA on the wall.
        if (job.agent) document.documentElement.setAttribute('data-gstk-captcha', 'ready');
        // A scheduled job also takes a box the CAPTCHA extension filled before
        // this script was listening, or filled in steps with no key pressed:
        // once it holds still for 1.5 s. Only the box's value is looked at,
        // never the CAPTCHA image; a person's keys leave it to them.
        if (job.runner) {
          let last = cap.value || '';
          let since = Date.now();
          poll = setInterval(() => {
            const v = cap.value || '';
            if (v !== last) { last = v; since = Date.now(); return; }
            if (!keyed && v.length >= 4 && Date.now() - since >= 1500) done(true);
          }, 500);
        }
        // A person types within a minute; the agent relays a CAPTCHA typed on
        // the wall, which may take longer (it reloads a stale one itself); a
        // scheduled job waits captcha_wait_secs (Autopilot settings).
        const giveUp = setTimeout(() => done(false), job.agent ? 30 * 60000 : job.runner ? runnerWaitMs(job) : 60000);
      });
    }
    if (!autoFilled && job.runner) {
      const secs = Math.round(runnerWaitMs(job) / 1000);
      banner('The CAPTCHA was not filled within ' + secs + ' seconds — this client is tried again later.' + progress, '#dc2626');
      await runnerEnd(job, 'retry', 'captcha_timeout', 'The CAPTCHA was not filled within ' + secs + ' seconds.');
      return;
    }
    if (!autoFilled) {
      await reportPortalLogin(job, 'manual_required', 'Enter the CAPTCHA in the portal window and press Login.');
      banner('Type the CAPTCHA and press Login yourself — auto-submit only kicks in for a scripted/OCR fill.' + progress, '#2563eb');
      return; // Human takes it from here; their own click navigates the page and re-runs this script.
    }
    if (cap && cap.gstkSolvedImage) {
      // The portal can replace the image after an input event. An answer for
      // the previous image must never be submitted with the new challenge.
      await sleep(500);
      if (loginCaptchaImage() !== cap.gstkSolvedImage) {
        setVal(cap, '');
        delete cap.gstkSolvedImage;
        job.captchaImageRefreshes = (job.captchaImageRefreshes || 0) + 1;
        await setJob(job);
        if (job.captchaImageRefreshes < 3) {
          banner('The portal refreshed its CAPTCHA. Solving the new image…' + progress);
          location.reload();
        } else {
          await reportPortalLogin(job, 'manual_required', 'The portal refreshed its CAPTCHA repeatedly. Enter the current CAPTCHA in the portal window.');
          banner('The portal kept refreshing its CAPTCHA. Enter it and press Login yourself.' + progress, '#2563eb');
        }
        return;
      }
      if (job.captchaImageRefreshes) {
        delete job.captchaImageRefreshes;
        await setJob(job);
      }
    }
    const btn =
      $$('button').find((b) => /login/i.test(b.textContent || '') && /btn-primary/.test(b.className || '')) ||
      $('button[type=submit]');
    if (btn) {
      // A wrong CAPTCHA and a wrong saved password bring back the same login
      // form; only the portal's own message tells them apart, so it is read
      // (settleAutoLogin) rather than every bounce being taken for a CAPTCHA
      // typo. Confirmed live before 0.4: a WRONG PASSWORD was retried with a
      // fresh CAPTCHA, pointlessly, and stalled the run behind it. 0.8.1 reads
      // the answer as soon as it appears, from more of the page, and never
      // offers a refused password again.
      // 0.8.8: Chrome's password manager (or another extension) may have put
      // another client's login into the form since it was filled: the form
      // goes up with this client's user ID and password, never another's.
      const userEl = $('#username');
      const passEl = $('#user_pass');
      if (userEl && userEl.value !== cur.creds.user) setVal(userEl, cur.creds.user);
      if (passEl && passEl.value !== portalPass) setVal(passEl, portalPass);
      const before = loginMessages();
      notePress(cur);
      btn.click();
      settleAutoLogin(job, cur, progress, portalPass, before, guard).catch(() => { /* the watchdog ends a stuck client */ });
    } else if (job.mode === 'login') {
      await reportPortalLogin(job, 'failed', 'The GST portal Login button was not found.');
      await clearJob();
    }
    // Page navigates; next content-script load (step still 'login') re-checks isLoggedIn().
  }

  // ── Filed-return pull helpers (0.15.0) ──────────────────────────────────
  // Pure: test/16-filed-return-pull.test.mjs runs them from this file.
  // The portal's Return Type, as letters and digits ("GSTR1", "GSTR3B").
  function filedRetAlnum(returnType) {
    const rt = String(returnType || '');
    if (rt === 'GSTR-1A') return 'GSTR1A';
    if (/^GSTR-1\b/.test(rt)) return 'GSTR1';
    if (/^GSTR-3B\b/.test(rt)) return 'GSTR3B';
    return rt.toUpperCase().replace(/[^A-Z0-9]/g, '');
  }
  // Exact: a GSTR-1A is never the GSTR-1 (0.14.0 took any type starting with
  // "GSTR1", so SBL-UK 09/2026 got its GSTR-1A ARN on the GSTR-1 row; it
  // would also have taken GSTR-10). A label may go on in words ("GSTR1 -
  // Details of outward supplies", "GSTR1 (IFF)"), but never straight on with a
  // digit or an A: GSTR1A, GSTR10, GSTR6A, GSTR7A are other forms.
  function filedTypeMatches(portalType, returnType) {
    const t = String(portalType || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const want = filedRetAlnum(returnType);
    if (!t || !want) return false;
    const alt = { CMP08: ['GSTCMP08'], ITC04: ['GSTITC04'], GSTR1: ['IFF'] }[want] || [];
    return [want].concat(alt).some((w) => t === w || (t.startsWith(w) && !/^[0-9A]/.test(t.slice(w.length))));
  }
  // "18/09/2026", "18-09-2026", "18/09/2026 10:22" -> "2026-09-18"; else null.
  function portalDateToIso(s) {
    const m = String(s || '').trim().match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/);
    if (!m) return null;
    const dd = Number(m[1]), mm = Number(m[2]), yyyy = Number(m[3]);
    const d = new Date(Date.UTC(yyyy, mm - 1, dd));
    if (yyyy < 2017 || d.getUTCFullYear() !== yyyy || d.getUTCMonth() !== mm - 1 || d.getUTCDate() !== dd) return null;
    return yyyy + '-' + String(mm).padStart(2, '0') + '-' + String(dd).padStart(2, '0');
  }
  // One row of View e-Filed Returns: Return Type, Financial Year, Tax Period,
  // Acknowledgement Number (ARN), Date of filing, ...
  function efiledRowInfo(cells) {
    const c = (cells || []).map((x) => String(x || '').replace(/\s+/g, ' ').trim());
    return { type: c[0] || '', fy: c[1] || '', period: c[2] || '', arn: (c[3] || '').toUpperCase().replace(/\s+/g, ''), date: c[4] || '' };
  }
  // Is this row the return asked for: exact type, the financial year and the
  // month (a quarterly return names its quarter or its last month)?
  function efiledRowMatches(info, want) {
    const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    const [mm, yyyy] = String(want.period_month || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy || !filedTypeMatches(info.type, want.return_type)) return false;
    const fyStart = mm >= 4 ? yyyy : yyyy - 1;
    const fyShort = fyStart + '-' + String((fyStart + 1) % 100).padStart(2, '0');
    if (/\d{4}\s*-\s*\d{2}/.test(info.fy) && info.fy.replace(/\s+/g, '') !== fyShort) return false;
    const p = info.period.toUpperCase();
    if (p && !p.includes(MONTHS[mm - 1])) return false;
    return /^[A-Z]{2}[0-9]{6}[A-Z0-9]{7}$/.test(info.arn);
  }
  // Where a pulled return's checked PDF is stored. 0.15.0: a new name for
  // every pull (the pull's time on the end), uploaded without overwrite, so
  // an older copy of the extension cannot put another file under a checked
  // one's name, and a pull of the same ARN gives a new address that the log
  // keeps next to the old one.
  function filedPdfPath(clientId, ret, arn, stamp) {
    return clientId + '/' + String(ret.period_month).replace('/', '-') + '/' + ret.return_type + '-' + arn + '-' + stamp + '.pdf';
  }
  // ── end of filed-return pull helpers ──────────────────────────────────

  // The return this step works on: the client's queue (0.15.0), or the
  // single return of a job started by 0.14.0's app.
  function currentRet(job, cur) {
    const rets = (cur && cur.rets) || (job.ret ? [job.ret] : []);
    return rets[job.retIdx || 0] || job.ret || {};
  }

  // The portal's own form details for a GSTR-1 or GSTR-3B: ARN and the date
  // of filing (fil_dt), the same API the Reports Hub pull reads. null when
  // not available for this return.
  async function filedFormDetails(ret) {
    const typ = filedRetAlnum(ret.return_type);
    if (typ !== 'GSTR1' && typ !== 'GSTR3B') return null;
    const [mm, yyyy] = String(ret.period_month).split('/');
    try {
      const r = await fetch('https://return.gst.gov.in/returns/auth/api/formdetails?rtn_prd=' + mm + yyyy + '&rtn_typ=' + typ, { credentials: 'include' });
      if (!r.ok) return null;
      const j = await r.json();
      if (!j || j.status !== 1 || !j.data) return null;
      return { arn: String(j.data.arn || '').toUpperCase() || null, filedDate: portalDateToIso(String(j.data.fil_dt || '').replace(/-/g, '/')), raw: j.data.fil_dt || null, status: j.data.status || null };
    } catch (e) { return null; }
  }

  // One return is done (whatever the outcome): tell GST Keeper and the page,
  // then the next return of this client, or the next client.
  async function finishReturn(job, cur, ret, result) {
    const r = Object.assign({ clientId: cur.clientId, return_type: ret.return_type, period_month: ret.period_month }, result);
    if (r.outcome === 'not_found' || r.outcome === 'failed') {
      try {
        await GSTKdb.reportFiledPull({ clientId: cur.clientId, returnType: ret.return_type, periodMonth: ret.period_month,
          outcome: r.outcome, message: r.message, actorId: job.actorId || null, detail: { ext_version: EXT_VERSION, request_id: job.requestId || null } });
      } catch (e) { /* the page still hears it below */ }
    }
    job.retResults = (job.retResults || []).concat([{ clientId: r.clientId, return_type: r.return_type, period_month: r.period_month, outcome: r.outcome, message: r.message || '' }]);
    try { await store.set({ gstk_return_pull_progress: Object.assign({ requestId: job.requestId || null, at: Date.now() }, job.retResults[job.retResults.length - 1]) }); } catch (e) { /* progress only */ }
    const tone = r.outcome === 'filed' || r.outcome === 'refreshed' ? '#16a34a' : r.outcome === 'conflict' || r.outcome === 'not_found' ? '#d97706' : '#dc2626';
    banner(ret.return_type + ' ' + ret.period_month + ': ' + (r.message || r.outcome), tone);
    await sleep(1500);
    const rets = cur.rets || [ret];
    if ((job.retIdx || 0) + 1 < rets.length) {
      job.retIdx = (job.retIdx || 0) + 1;
      delete job.pdfClicked; delete job.viewClicked; delete job.summaryClicked; delete job.ret;
      job.step = 'efiledpdf';
      await setJob(job);
      location.href = 'https://return.gst.gov.in/returns/auth/efiledReturns';
      return;
    }
    job.retIdx = 0;
    delete job.pdfClicked; delete job.viewClicked; delete job.summaryClicked; delete job.ret;
    await advance(job);
  }

  // The client's returns this pull did not reach (its login was refused,
  // the session kept dropping): logged in GST Keeper as failed, with the
  // reason, and kept for the page as not reached.
  async function reportUnreached(job, cur, why) {
    if (!cur) return;
    const done = new Set((job.retResults || []).filter((r) => r.clientId === cur.clientId).map((r) => r.return_type + '|' + r.period_month));
    for (const r of cur.rets || []) {
      if (done.has(r.return_type + '|' + r.period_month)) continue;
      const message = 'Not pulled. ' + (why || 'The portal login for this client did not complete') + '.';
      try {
        await GSTKdb.reportFiledPull({ clientId: cur.clientId, returnType: r.return_type, periodMonth: r.period_month, outcome: 'failed', message,
          actorId: job.actorId || null, detail: { ext_version: EXT_VERSION, request_id: job.requestId || null, not_reached: true } });
      } catch (e) { /* the page still hears it */ }
      job.retResults = (job.retResults || []).concat([{ clientId: cur.clientId, return_type: r.return_type, period_month: r.period_month, outcome: 'not_reached', message }]);
    }
  }

  // Every return asked for, with its outcome (one not reached: the login
  // failed or the session kept dropping), for the page that asked.
  async function publishReturnResults(job, extra) {
    const done = job.retResults || [];
    const key = (x) => x.clientId + '|' + x.return_type + '|' + x.period_month;
    const seen = new Set(done.map(key));
    const results = done.slice();
    for (const c of job.clients || []) {
      for (const r of c.rets || []) {
        const x = { clientId: c.clientId, return_type: r.return_type, period_month: r.period_month };
        if (!seen.has(key(x))) results.push(Object.assign(x, { outcome: 'not_reached', message: (extra && extra.message) || 'Not reached: the portal login for this client did not complete.' }));
      }
    }
    try { await store.set({ gstk_return_pull_result: Object.assign({ requestId: job.requestId || null, at: Date.now(), results }, extra || {}) }); } catch (e) { /* the log in GST Keeper still has each pull */ }
  }

  // Records what was read on the portal through GST Keeper's one door
  // (filing_record_pull): it decides filed / refreshed / conflict / refused.
  async function recordReturnPull(job, cur, ret, pdf) {
    try {
      const res = await GSTKdb.recordFiledPull({
        clientId: cur.clientId, returnType: ret.return_type, periodMonth: ret.period_month,
        arn: ret.arn, filedDate: ret.filedDate || null, pdfUrl: pdf.url || null, pdfNote: pdf.note || null,
        actorId: job.actorId || null,
        detail: { ext_version: EXT_VERSION, request_id: job.requestId || null, date_from: ret.dateFrom || null,
          efiled_date_text: ret.efiledDateText || null, formdetails_date: ret.formDate || null, pdf_form: pdf.form || null, pdf_arn_date: pdf.arnDate || null },
      });
      return { outcome: (res && res.outcome) || 'failed', message: (res && res.message) || 'GST Keeper gave no answer.' };
    } catch (e) {
      return { outcome: 'failed', message: 'Read on the portal, but GST Keeper could not record it: ' + ((e && e.message) || e) };
    }
  }

  // Waits for the PDF the click produces and keeps the first one that is the
  // filed return showing the ARN (GSTKFiledPdf, filedpdf.js). A System
  // generated summary, a GSTR-1A or another month's return is passed over.
  // 0.21.9: when nothing has come by half the wait, the control is clicked
  // once more (the portal can take the first click while still busy), and a
  // wait that ends with nothing names what the portal showed on screen after
  // the click (an error or alert that was not there before), so the row says
  // why instead of only "no PDF came".
  function visibleNotes() {
    const sel = '.alert, .alert-danger, .alert-warning, .err, .error, .text-danger, .toast, .toast-message, .modal.in .modal-body, .modal.show .modal-body, [role="alert"]';
    const out = new Set();
    for (const el of $$(sel)) {
      if (!el || el.offsetParent === null) continue;
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && t.length > 3) out.add(t.slice(0, 220));
    }
    return out;
  }
  function captureFiledPdf(clickEl, want, ms) {
    return new Promise((resolve) => {
      let done = false;
      let lastReason = null;
      let got = 0;
      const helperNotes = new Set(); // what the Helper saw (a window the portal opened, a document it downloaded)
      const before = visibleNotes();
      const finish = (r) => { if (done) return; done = true; window.removeEventListener('message', onMsg); clearTimeout(timer); clearTimeout(again); resolve(r); };
      const onMsg = async (e) => {
        if (!ownPageMsg(e)) return;
        if (e.data && typeof e.data.__gstkHelperNote === 'string') { helperNotes.add(e.data.__gstkHelperNote.slice(0, 200)); return; }
        const d = e.data && e.data.__gstkPdf;
        if (!d || done) return;
        got++;
        let v;
        try { v = await globalThis.GSTKFiledPdf.checkDataUrl(d, want); } catch (err) { v = { ok: false, reason: 'The PDF could not be checked (' + ((err && err.message) || err) + ').' }; }
        if (v.ok) finish({ dataUrl: d, check: v });
        else lastReason = v.reason;
      };
      window.addEventListener('message', onMsg);
      const again = setTimeout(() => {
        if (done || got) return;
        try { if (clickEl && clickEl.isConnected) clickEl.click(); } catch (e) { /* the wait goes on */ }
      }, Math.round(ms / 2));
      const timer = setTimeout(() => {
        if (lastReason) { finish({ dataUrl: null, check: null, reason: lastReason }); return; }
        const shown = [...visibleNotes()].filter((t) => !before.has(t)).concat([...helperNotes]);
        const secs = Math.round(ms / 1000);
        const reason = shown.length
          ? 'No PDF came from the portal\'s download in ' + secs + ' s (clicked twice). Seen: ' + shown.join(' | ').slice(0, 300)
          : 'No PDF came from the portal\'s download in ' + secs + ' s (clicked twice; the portal showed no message). Pull again, or download it on the portal to see whether the portal gives it.';
        finish({ dataUrl: null, check: null, reason });
      }, ms);
      clickEl.click();
    });
  }

  // Stores a checked PDF (or none, with the reason) and records the pull.
  async function saveCheckedReturn(job, cur, ret, captured) {
    let pdf = { url: null, note: captured.reason || null, form: captured.check && captured.check.form, arnDate: captured.check && captured.check.arnDate };
    if (captured.dataUrl) {
      try {
        pdf.url = await GSTKdb.uploadPdf(filedPdfPath(cur.clientId, ret, ret.arn, Date.now()), captured.dataUrl, { upsert: false });
        pdf.note = null;
      } catch (e) {
        pdf = { url: null, note: 'The checked PDF could not be uploaded (' + ((e && e.message) || e) + ').' };
      }
    }
    if (!ret.filedDate && pdf.arnDate) { ret.filedDate = pdf.arnDate; ret.dateFrom = 'pdf'; }
    const res = await recordReturnPull(job, cur, ret, pdf);
    await finishReturn(job, cur, ret, res);
  }

  // "One return" mode — the Filing Status "Pull from portal" (one return, a
  // client's returns, or every return in view). Opens View e-Filed Returns
  // for each return, takes the row of exactly that return, reads its ARN and
  // filing date (the portal's form details when there are any, else the
  // row's date, never today), downloads the filed return's PDF and keeps it
  // only when it is that return and shows that ARN, then records it all
  // through filing_record_pull. 0.15.0.
  async function handleReturnPdf(job, cur) {
    // The ARN and date already read (job.ret) survive a download that
    // navigated and brought the tab back here, as in handleReturnView.
    const ret = Object.assign({}, currentRet(job, cur), job.ret || {});
    if (!/efiledReturns/.test(url)) { location.href = 'https://return.gst.gov.in/returns/auth/efiledReturns'; return; }
    // If we already clicked the download once and bounced back here, the link
    // opened a viewer/page instead of downloading a file — no loop.
    if (job.pdfClicked) {
      if (ret.arn) await saveCheckedReturn(job, cur, ret, { dataUrl: null, reason: 'The download opened a page instead of a file, so no PDF was stored.' });
      else await finishReturn(job, cur, ret, { outcome: 'failed', message: 'The download opened a page instead of a file.' });
      return;
    }
    if (!(await waitFor('select', 20000))) { await finishReturn(job, cur, ret, { outcome: 'failed', message: 'The e-Filed Returns page did not load.' }); return; }
    const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const [mm, yyyy] = String(ret.period_month || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) { await finishReturn(job, cur, ret, { outcome: 'failed', message: 'Bad return period.' }); return; }
    const fyStart = mm >= 4 ? yyyy : yyyy - 1;
    const fyShort = fyStart + '-' + String((fyStart + 1) % 100).padStart(2, '0');
    const monthName = MONTHS_FULL[mm - 1];
    const freq = /\(Q\)|IFF/.test(ret.return_type || '') ? 'Quarterly' : 'Monthly';
    const retAlnum = filedRetAlnum(ret.return_type);

    banner('Finding ' + ret.return_type + ' ' + ret.period_month + '…');
    if (!(await selectWhereOption(fyShort))) { await finishReturn(job, cur, ret, { outcome: 'failed', message: 'Could not set the financial year ' + fyShort + ' on e-Filed Returns.' }); return; }
    await sleep(700);
    if (!(await selectWhereOption(freq))) { await finishReturn(job, cur, ret, { outcome: 'failed', message: 'Could not set the filing period (' + freq + ').' }); return; }
    await sleep(700);
    if (freq === 'Quarterly') {
      const q = mm >= 4 ? Math.ceil((mm - 3) / 3) : 4;
      await selectWhereOption('Quarter' + q, { alnum: true, startsWith: true, timeout: 6000 });
      await sleep(500);
    }
    const monthSel = await selectWhereOption(monthName, { timeout: freq === 'Monthly' ? 15000 : 6000 });
    if (freq === 'Monthly' && !monthSel) { await finishReturn(job, cur, ret, { outcome: 'failed', message: 'Could not set the month (' + monthName + ').' }); return; }
    // The exact return type (0.14.0 took the first option starting with it).
    const typeSel = await selectWhereOption(retAlnum, { alnum: true, timeout: 6000, accept: (txt) => filedTypeMatches(txt, ret.return_type) });
    const chosen = typeSel && typeSel.options[typeSel.selectedIndex];
    if (!typeSel || !chosen || !filedTypeMatches(chosen.textContent, ret.return_type)) {
      await finishReturn(job, cur, ret, { outcome: 'failed', message: 'Could not choose ' + ret.return_type + ' as the return type on e-Filed Returns.' });
      return;
    }
    await sleep(300);
    const search = $$('button, input[type=submit], input[type=button]').find((b) => /search/i.test((b.textContent || '') + ' ' + (b.value || ''))) || $('button.btn-primary.pull-right');
    if (!search) { await finishReturn(job, cur, ret, { outcome: 'failed', message: 'Could not find the Search button on e-Filed Returns.' }); return; }
    search.click();

    if (!(await waitForRow(12000))) {
      await finishReturn(job, cur, ret, { outcome: 'not_found', message: 'No filed ' + ret.return_type + ' for ' + ret.period_month + ' on the portal.' });
      return;
    }
    const table = $('table');
    const rows = [...(table ? table.querySelectorAll('tbody tr') : [])]
      .map((tr) => ({ tr, info: efiledRowInfo([...tr.children].map((td) => td.textContent)) }))
      .filter((r) => r.tr.children.length >= 4);
    // A GSTR-1A seen next to the GSTR-1 is kept as its own record.
    if (filedRetAlnum(ret.return_type) === 'GSTR1') {
      for (const r of rows) {
        if (efiledRowMatches(r.info, { return_type: 'GSTR-1A', period_month: ret.period_month })) {
          try { await GSTKdb.upsertFiledReturn(cur.clientId, ret.period_month, 'GSTR1A', { arn: r.info.arn, filed_date: portalDateToIso(r.info.date), status: 'Filed', updated_at: new Date().toISOString(), pulled_at: new Date().toISOString() }); } catch (e) { /* recorded below anyway */ }
          try {
            await GSTKdb.reportFiledPull({ clientId: cur.clientId, returnType: ret.return_type, periodMonth: ret.period_month, outcome: 'gstr1a_seen',
              message: 'A GSTR-1A was also filed for ' + ret.period_month + ' (ARN ' + r.info.arn + '). It is kept as its own record, never on the GSTR-1 row.',
              actorId: job.actorId || null, detail: { gstr1a_arn: r.info.arn, ext_version: EXT_VERSION } });
          } catch (e) { /* diagnostic */ }
        }
      }
    }
    const matches = rows.filter((r) => efiledRowMatches(r.info, ret));
    if (!matches.length) {
      const seenTypes = [...new Set(rows.map((r) => r.info.type).filter(Boolean))].join(', ');
      await finishReturn(job, cur, ret, { outcome: 'not_found', message: 'No filed ' + ret.return_type + ' for ' + ret.period_month + ' on the portal'
        + (seenTypes ? ' (the list showed ' + seenTypes + ').' : '.') });
      return;
    }
    if (new Set(matches.map((r) => r.info.arn)).size > 1) {
      await finishReturn(job, cur, ret, { outcome: 'failed', message: 'The portal lists more than one ' + ret.return_type + ' for ' + ret.period_month + ' (' + matches.map((r) => r.info.arn).join(', ') + '). Nothing was recorded.' });
      return;
    }
    const row = matches[0];
    const arn = row.info.arn;
    // ARN and date from the portal's form details when it has them; the row's
    // date otherwise. Never the day of the pull.
    const form = await filedFormDetails(ret);
    if (form && form.arn && form.arn !== arn) {
      await finishReturn(job, cur, ret, { outcome: 'failed', message: 'The portal disagrees with itself: e-Filed Returns shows ARN ' + arn + ', the form details ' + form.arn + '. Nothing was recorded.' });
      return;
    }
    const rowDate = portalDateToIso(row.info.date);
    const filedDate = (form && form.filedDate) || rowDate || null;
    const r0 = Object.assign({}, ret, { arn, filedDate, dateFrom: form && form.filedDate ? 'formdetails' : rowDate ? 'efiled row' : null,
      efiledDateText: row.info.date || null, formDate: form && form.raw });
    // Prefer the "View" page: it has a dedicated Download-PDF button that yields
    // a capturable file. The row's inline download icon tends to open a PDF
    // VIEWER page instead of saving a file, so only use it when there's NO View.
    const viewLink = row.tr.querySelector('a.btn-edit') || [...row.tr.querySelectorAll('a, button')].find((a) => /^\s*view\s*$/i.test(a.textContent || ''));
    if (viewLink) {
      job.ret = r0;
      job.step = 'efiledview';
      job.viewClicked = false;
      await setJob(job);
      banner('Opening the filed ' + ret.return_type + ' to download its PDF…');
      viewLink.click();
      return;
    }
    const directDl = row.tr.querySelector('a[title="download" i], a[download], a[href$=".pdf" i], a[href*="pdf" i]')
      || (row.tr.querySelector('i.fa-download') && row.tr.querySelector('i.fa-download').closest('a, button'))
      || [...row.tr.querySelectorAll('a, button')].find((a) => /download/i.test((a.textContent || '') + ' ' + (a.getAttribute('title') || '') + ' ' + (a.className || '')) && !/view/i.test(a.textContent || ''));
    if (!directDl) { await saveCheckedReturn(job, cur, r0, { dataUrl: null, reason: 'The portal row had no View or Download control, so no PDF was stored.' }); return; }
    banner('Downloading the ' + ret.return_type + ' PDF…');
    job.pdfClicked = true;
    job.ret = r0;
    await setJob(job);
    const captured = await captureFiledPdf(directDl, { arn, returnType: ret.return_type }, 40000);
    await saveCheckedReturn(job, cur, r0, captured);
  }

  // The return-view page reached by clicking "View" on View e-Filed Returns.
  // Find the PDF-download button (e.g. "DOWNLOAD FILED GSTR-3B"), capture the
  // blob (inject.js hook), keep it only when it is the filed return showing
  // the ARN, and record the pull. Runs when step === 'efiledview'.
  async function handleReturnView(job, cur) {
    await sleep(400);
    const ret = Object.assign({}, currentRet(job, cur), job.ret || {});
    const arn = (ret.arn || '').toUpperCase();
    if (!/^[A-Z0-9]{15}$/.test(arn)) { await finishReturn(job, cur, ret, { outcome: 'failed', message: 'Lost the ARN on the way to the return; pull again.' }); return; }
    // Already clicked download and bounced back → it opened a viewer we can't
    // capture: record the ARN and date without a PDF instead of looping.
    if (job.viewClicked) { await saveCheckedReturn(job, cur, ret, { dataUrl: null, reason: 'The portal\'s download opened a page instead of a file, so no PDF was stored.' }); return; }

    // For GSTR-1 the "View" link lands on the itemized table-by-table page
    // (…/returns/auth/gstr1), which has NO download control at all — the
    // actual "DOWNLOAD (PDF)" button only exists one click deeper, on the
    // summary sub-page (…/returns/auth/gstr1/gstr1sum) reached via its own
    // "VIEW SUMMARY" button. Confirmed live. Polled: the page is Angular.
    if (/GSTR-?1\b/i.test(ret.return_type || '') && !/gstr1sum/i.test(url) && !job.summaryClicked) {
      banner('Opening the GSTR-1 summary page for the PDF download…');
      let summaryBtn = null;
      const ts0 = Date.now();
      while (Date.now() - ts0 < 12000 && !summaryBtn) {
        // One <button> with two ng-show spans ("PROCEED FILE/SUMMARY" and
        // "VIEW SUMMARY"): match the phrase as a substring.
        summaryBtn = $$('a, button').find((x) => x.offsetParent !== null && /\bview\s+summary\b/i.test(x.textContent || ''));
        if (!summaryBtn) await sleep(400);
      }
      if (summaryBtn) {
        job.summaryClicked = true;
        await setJob(job);
        summaryBtn.click();
        await sleep(2000);
      }
    }

    let dl = null;
    // GSTR-3B: the page opens with the "System generated summary" popup
    // (#statustable) over the real download button, and also has a red
    // "SYSTEM GENERATED GSTR-3B" button. The filed return's button is the one
    // with ng-click downloadPrePdf(). Whatever is clicked, only a PDF that is
    // the filed GSTR-3B showing the ARN is kept (captureFiledPdf).
    if (/GSTR-?3B/i.test(ret.return_type || '')) {
      banner('Closing the system-generated-summary popup, if it\'s open…');
      const pt0 = Date.now();
      while (Date.now() - pt0 < 6000) {
        const popup = $('#statustable');
        if (popup && getComputedStyle(popup).display === 'block') {
          const closeBtn = popup.querySelector('button[data-dismiss="modal"]');
          if (closeBtn) closeBtn.click();
          await sleep(300);
          continue;
        }
        if (Date.now() - pt0 > 1500) break; // it did not open (or is closed)
        await sleep(300);
      }
      const blueBtn = await waitFor('button[data-ng-click="downloadPrePdf()"]', 15000);
      if (blueBtn) {
        blueBtn.scrollIntoView({ block: 'center' });
        await sleep(300);
        dl = blueBtn;
      }
    }

    if (!dl) banner('Looking for the ' + ret.return_type + ' PDF download…');
    const t = (x) => (x.textContent || '') + ' ' + (x.getAttribute('title') || '');
    const t0 = Date.now();
    while (Date.now() - t0 < 20000 && !dl) {
      // Only content controls — not the top-nav "Downloads" menu, and never a
      // "System generated" button.
      const cands = $$('a, button').filter((x) => x.offsetParent !== null && !/system\s*generated/i.test(t(x)) &&
        !x.closest('nav, header, .navbar, .nav, .navbar-nav, .dropdown-menu, .top-nav, .mega-menu, ul.nav'));
      dl = cands.find((x) => /download/i.test(t(x)) && /pdf/i.test(t(x)))
        || cands.find((x) => /download/i.test(t(x)) && /(gstr|filed|return)/i.test(t(x)))
        || cands.find((x) => /^\s*download\s*$/i.test((x.textContent || '').trim()))
        || cands.find((x) => x.querySelector && x.querySelector('i.fa-download'));
      if (!dl) await sleep(500);
    }
    if (!dl) {
      await saveCheckedReturn(job, cur, ret, { dataUrl: null, reason: 'No PDF download button was found on ' + location.pathname + ', so no PDF was stored.' });
      return;
    }

    banner('Downloading the ' + ret.return_type + ' PDF and checking it…');
    job.viewClicked = true;
    await setJob(job);
    const captured = await captureFiledPdf(dl, { arn, returnType: ret.return_type }, 60000);
    await saveCheckedReturn(job, cur, ret, captured);
  }

  // Find an action button inside the dashboard tile that names `returnRe`, and is
  // NOT a wrapper that also names any of `excludeRes` (all the dashboard action
  // buttons share the text "Download"/"View", so a wrapper of several tiles would
  // otherwise yield the wrong return's button). Picks the SMALLEST element that
  // contains BOTH the return name and a matching button (= the tile card itself).
  function findTileButton(returnRe, btnRe, excludeRes) {
    const cands = $$('div[class*="col-"]').filter((t) => {
      const txt = t.textContent || '';
      if (!returnRe.test(txt)) return false;
      if (excludeRes.some((re) => re.test(txt))) return false;
      return [...t.querySelectorAll('button, a')].some((b) => btnRe.test((b.textContent || '').trim()));
    });
    cands.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
    const tile = cands[0];
    return tile ? ([...tile.querySelectorAll('button, a')].find((b) => btnRe.test((b.textContent || '').trim())) || null) : null;
  }

  // Map an app return_type to its dashboard tile + filing button. `excl` rejects
  // wrapper/other-return tiles (see findTileButton).
  function filingTileFor(returnType) {
    const rt = String(returnType || '').toUpperCase();
    if (/GSTR-?3B/.test(rt)) return { re: /gstr[\s-]*3b/i, label: 'GSTR-3B', excl: [/gstr[\s-]*1\b/i, /gstr[\s-]*2/i] };
    if (/GSTR-?1/.test(rt)) return { re: /gstr[\s-]*1\b/i, label: 'GSTR-1', excl: [/gstr[\s-]*1a/i, /gstr[\s-]*2/i, /gstr[\s-]*3/i, /gstr[\s-]*6/i, /gstr[\s-]*7/i] };
    if (/ITC-?0?4/.test(rt)) return { re: /itc[\s-]*0?4/i, label: 'ITC-04', excl: [] };
    if (/GSTR-?6/.test(rt)) return { re: /gstr[\s-]*6\b/i, label: 'GSTR-6', excl: [/gstr[\s-]*1/i, /gstr[\s-]*2/i, /gstr[\s-]*3/i] };
    if (/GSTR-?7/.test(rt)) return { re: /gstr[\s-]*7\b/i, label: 'GSTR-7', excl: [/gstr[\s-]*1/i, /gstr[\s-]*2/i, /gstr[\s-]*3/i] };
    if (/CMP-?0?8/.test(rt)) return { re: /cmp[\s-]*0?8/i, label: 'CMP-08', excl: [] };
    return null;
  }

  // "Open filing page" mode — from the Filing Status login icon. Log in (done),
  // then on the dashboard pick FY + quarter + month, Search, and click the
  // return's "Prepare Online" so the human lands on the filing page. We DO NOT
  // submit — CAPTCHA and the final OTP/DSC submission stay with the human.
  // This whole function runs on a BACKGROUNDED tab (see startFilingOpen in
  // background.js) — any banner it shows on its way to failing is invisible
  // until the tab is foregrounded again, so every exit that leaves a banner
  // for a human to read goes through this instead of a bare banner() call.
  // (The very first check below, a plain redirect with no banner, is the
  // one exception — it's not a terminal state, just internal navigation.)
  async function failFiling(job, msg, color) {
    try { await GSTKdb.focusTab(); } catch (e) { /* non-fatal */ }
    banner(msg, color);
    await clearJob();
  }

  async function handleFiling(job, cur, progress) {
    if (!/returns\/auth\/dashboard/.test(url)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    if (!(await waitFor('select', 20000))) { await failFiling(job, 'Returns dashboard did not load.', '#dc2626'); return; }
    const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const ret = job.ret || {};
    const map = filingTileFor(ret.return_type);
    if (!map) { await failFiling(job, 'This return type is not supported for one-click filing: ' + ret.return_type, '#dc2626'); return; }
    const [mm, yyyy] = String(ret.period_month || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) { await failFiling(job, 'Bad filing period.', '#dc2626'); return; }
    const fyStart = mm >= 4 ? yyyy : yyyy - 1;
    const fyShort = fyStart + '-' + String((fyStart + 1) % 100).padStart(2, '0');
    const monthName = MONTHS_FULL[mm - 1];
    const q = mm >= 4 ? Math.ceil((mm - 3) / 3) : 4;

    banner('Opening ' + map.label + ' for ' + monthName + ' ' + yyyy + '…' + progress);
    if (!(await selectWhereOption(fyShort))) { await failFiling(job, 'Could not set the financial year on the dashboard.', '#dc2626'); return; }
    await sleep(700);
    await selectWhereOption('Quarter ' + q, { startsWith: true, timeout: 8000 });
    await sleep(700);
    if (!(await selectWhereOption(monthName, { timeout: 12000 }))) { await failFiling(job, 'Could not set the month on the dashboard.', '#dc2626'); return; }
    await sleep(300);
    const search = $('button.srchbtn') || $$('button').find((b) => /^search$/i.test((b.textContent || '').trim()));
    if (!search) { await failFiling(job, 'Could not find the dashboard Search button.', '#dc2626'); return; }
    search.click();

    // Find the return tile's filing button ("Prepare Online" for unfiled returns).
    let btn = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 15000 && !btn) {
      await sleep(400);
      btn = findTileButton(map.re, /prepare\s*online/i, map.excl) || findTileButton(map.re, /prepare|proceed|file\b/i, map.excl);
    }
    if (!btn) {
      await failFiling(job, 'Logged in — but no "Prepare Online" for ' + map.label + ' (already filed, or a different button). You are on the dashboard for ' + monthName + ' — open it yourself.', '#f59e0b');
      return;
    }
    // Back to the foreground for the actual destination — the one page this
    // whole flow exists to reach. Foregrounded right before the click (not
    // after) so the visible transition is the real filing page loading, not
    // a jump-cut from an already-loaded dashboard.
    try { await GSTKdb.focusTab(); } catch (e) { /* non-fatal */ }
    banner('Opening the ' + map.label + ' filing page — review and submit with OTP/DSC yourself.', '#16a34a');
    await clearJob(); // stop acting; a reload here won't re-trigger. The human takes over.
    btn.click();
  }

  // ── GSTR-3B "Push to Portal" mode ───────────────────────────────────────
  // Triggered by the GSTR-3B page's "Push to GST Portal" button. Unlike
  // GSTR-1, GSTR-3B has no offline-JSON upload path — it's a live web form —
  // so this fills the form's Table 3.1 and Table 4 inputs directly with the
  // app's already-computed draft numbers (job.gstr3b.json, same GSTN-schema
  // shape gstr1's assembleGstr1Json produces, built by the app's own
  // buildGstr3bJson()). It deliberately never touches Table 5 (inward exempt/
  // nil/non-GST — the app doesn't compute it, and NEVER clicks Confirm /
  // Offset Liability / File — the human reviews the whole form and submits.
  // Table 4(D)(1) — ITC reclaimed which was reversed under 4(B)(2) in an
  // earlier period — IS computed by the app (auto-linked from this period's
  // reclaim bills, same source as 4(B)(2)(i)) and is now filled from
  // job.gstr3b.json.itc_elg.itc_rclmd (see the app's buildGstr3bJson.ts). It
  // used to be skipped here on the wrong assumption that it was always 0 —
  // that field simply didn't exist in the JSON yet, so there was nothing to
  // read; it does now.
  //
  // Portal flow:
  //   gstr3b_dash   → Returns Dashboard, pick FY + Quarter + Month, Search,
  //                   click GSTR-3B tile's "Prepare Online".
  //   gstr3b_fill31 → On the tile dashboard, open the "3.1 Tax on outward…"
  //                   tile, fill it, Save, then navigate back to the
  //                   dashboard (a real reload — see goBackToGstr3bTiles).
  //   gstr3b_fill4  → Fresh load of the dashboard; open "4. Eligible ITC",
  //                   fill it, Save, report the combined result, done.
  // Split into two steps because returning from a tile's sub-form requires a
  // real navigation, which ends the current script's execution — a single
  // function spanning both tiles would silently never reach the second one.

  // Mirrors failUpload() but reports under the gstr3b_push result key — every
  // early-exit path in handleGstr3bDashboard / handleGstr3bFill31 /
  // handleGstr3bFill4 must go through this (not a bare banner()+clearJob()),
  // otherwise the app's "pushing…" state on the GSTR-3B page has nothing to
  // resolve it and hangs
  // forever waiting for a __gstkPushGstr3bResult that never arrives.
  // 0.8.6: a failure after Table 3.1 was saved still reports what 3.1 filled.
  // The red banner goes up once the result is stored (finishGstr3b).
  async function failGstr3b(job, error) {
    banner('GSTR-3B push failed: ' + error + ' Recording it in GST Keeper…', '#f59e0b');
    const g = job.gstr3b || {};
    const c = classifyGstr3bSkips(g.skipped31 || []);
    await finishGstr3b(job, { status: 'failed', summary: error, error, filled: (g.filled31 || []).length, skipped: c.skipped, portalFilled: c.portalFilled });
    banner('GSTR-3B push failed: ' + error, '#dc2626');
  }

  // 0.8.6: every GSTR-3B push ends here. The background worker records it in
  // gstr3b_push_versions (Push History; a database trigger turns an 'ok' row
  // into Pushed in Filing Status), so the push is on record even when the
  // GSTR-3B page was closed, reloaded or moved to another client meanwhile.
  // It does so in one step in its job slot (finishGstr3bPush: the row, then
  // the result for the page with `recorded` and the job's client and period,
  // then the job cleared), so a portal tab closed meanwhile either finds the
  // push unfinished or finds nothing: never a second row or a wrong reason.
  // Only if the worker does not answer does this tab publish the result.
  async function finishGstr3b(job, outcome) {
    const target = pushTarget(job);
    const { status, summary, error, filled, skipped, portalFilled } = outcome;
    const resp = await askBackground('finishGstr3bPush', [{
      ...target, tabId: job.tabId == null ? null : job.tabId, actorId: job.actorId || null,
      status, summary, error, filled, skipped, portalFilled,
      payload: (job.gstr3b && job.gstr3b.json) || null,
      gate: (job.gstr3b && job.gstr3b.gate) || null,
    }], 60000);
    if (resp || !(await getJob())) return;
    await chrome.storage.local.set({ gstk_gstr3b_push_result: {
      ok: status !== 'failed', status, summary, ...(error ? { error } : {}), filled, skipped, portalFilled,
      ...target, recorded: false, at: Date.now(),
    } });
    await clearJob();
  }

  // A message to the background worker whose answer is awaited, at most `ms`:
  // null when it errs or does not answer in time.
  function askBackground(fn, args, ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), ms);
      try {
        chrome.runtime.sendMessage({ gstk: true, fn, args }, (resp) => {
          clearTimeout(timer);
          resolve(chrome.runtime.lastError || !resp || resp.error ? null : resp);
        });
      } catch (e) { clearTimeout(timer); resolve(null); }
    });
  }

  // 0.8.6: what a skipped GSTR-3B entry means for the push. Tolerated, so the
  // push is still 'filled': a column the portal locks ('portal-locked'), the
  // 2nd/3rd column of an import row, which has no such input ('no input at
  // that position'), and 3.1(a)/(b) 'row not found': those rows carry what the
  // portal filled from GSTR-1 and are listed under portalFilled instead. Any
  // other entry makes the push 'partial'. The app applies the same rule to
  // older extensions' results (src/lib/gstr3bPushStatus.ts), so the words of
  // the skip messages ('— row not found', 'portal-locked', 'no input at that
  // position') must not change.
  function classifyGstr3bSkips(entries) {
    const skipped = [];
    const portalFilled = [];
    const problems = [];
    for (const entry of entries || []) {
      const s = String(entry);
      const outward = s.match(/^(3\.1\([ab]\)[^—]*?) — row not found(.*)$/);
      // The row diagnostic after 'row not found' is kept: it is how the
      // portal's real labels for these rows reach Push History.
      if (outward) { portalFilled.push(outward[1] + ' — not typed; the portal keeps the value it filled from GSTR-1' + outward[2]); continue; }
      skipped.push(s);
      if (/portal-locked/.test(s)) continue;
      if (/^4A\([12]\).* col [23] — no input at that position/.test(s)) continue;
      problems.push(s);
    }
    return { skipped, portalFilled, problems, status: problems.length ? 'partial' : 'filled' };
  }
  function gstr3bSummary(filledCount, c) {
    const short = (s) => s.replace(/ \((rows in the open form|no visible rows).*$/, '');
    const left = c.skipped.length - c.problems.length;
    return `Filled ${filledCount} field(s).`
      + (c.problems.length ? ` Could not set ${c.problems.length}: ${c.problems.slice(0, 6).map(short).join('; ')}${c.problems.length > 6 ? '…' : ''}.` : '')
      + (c.portalFilled.length ? ` Not typed, the portal keeps the value it filled from GSTR-1: ${c.portalFilled.map((s) => s.split(' — ')[0]).join(', ')}.` : '')
      + (left ? ` ${left} column(s) left as the portal has them (locked, or no such input on the row).` : '')
      + ' Table 5 was left untouched by design (not computed by the app) — review that (and everything else, including both tiles\' Save) before Confirm / Offset Liability / File.';
  }

  async function handleGstr3bDashboard(job, cur, progress) {
    if (!/returns\/auth\/dashboard/.test(url)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    if (!(await waitFor('select', 20000))) { await failGstr3b(job, 'Returns dashboard did not load.'); return; }
    if (await headerShowsOther(job, cur, progress)) return;
    const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const [mm, yyyy] = String(job.period || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) { await failGstr3b(job, 'Bad period.'); return; }
    const fyStart = mm >= 4 ? yyyy : yyyy - 1;
    const fyShort = fyStart + '-' + String((fyStart + 1) % 100).padStart(2, '0');
    const monthName = MONTHS_FULL[mm - 1];
    const q = mm >= 4 ? Math.ceil((mm - 3) / 3) : 4;

    banner('Opening GSTR-3B for ' + monthName + ' ' + yyyy + '…' + progress);
    if (!(await selectWhereOption(fyShort))) { await failGstr3b(job, 'Could not set the financial year on the dashboard.'); return; }
    await sleep(700);
    await selectWhereOption('Quarter ' + q, { startsWith: true, timeout: 8000 });
    await sleep(700);
    if (!(await selectWhereOption(monthName, { timeout: 12000 }))) { await failGstr3b(job, 'Could not set the month on the dashboard.'); return; }
    await sleep(300);
    const search = $('button.srchbtn') || $$('button').find((b) => /^search$/i.test((b.textContent || '').trim()));
    if (!search) { await failGstr3b(job, 'Could not find the dashboard Search button.'); return; }
    search.click();

    const excl = [/gstr[\s-]*1\b/i, /gstr[\s-]*2/i];
    let btn = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 15000 && !btn) {
      await sleep(400);
      btn = findTileButton(/gstr[\s-]*3b/i, /prepare\s*online/i, excl);
    }
    if (!btn) { await failGstr3b(job, 'No "Prepare Online" for GSTR-3B — already filed, or a different button. Open the GSTR-3B tile yourself.'); return; }

    // Re-entrant: this function runs a SECOND time to reach Table 4, after
    // Table 3.1 is filled and saved. Confirmed live: navigating straight to
    // the GSTR-3B URL (bypassing this dashboard's own FY/Quarter/Month
    // selection + Search) produced the portal's own "Oops! System seems to
    // have encountered an error" page, consistently, even after a retry —
    // the return-period selection is very plausibly server-side session
    // state that only gets set by actually going through this flow, not
    // just landing on the URL. So the second pass re-does the whole real
    // sequence rather than shortcutting to a URL that's proven unreliable.
    const nextStep = (job.gstr3b && job.gstr3b.filled31) ? 'gstr3b_fill4' : 'gstr3b_fill31';
    job.step = nextStep;
    await setJob(job);
    banner('Opening GSTR-3B…');
    btn.click();

    // Same in-place-Angular-navigation pattern as GSTR-1's upload dashboard —
    // wait for the URL to actually move off the dashboard before handing off.
    // Confirmed live: this tile lands on …/returns/auth/gstr3b.
    const navDeadline = Date.now() + 15000;
    while (Date.now() < navDeadline && /returns\/auth\/dashboard/.test(location.href)) {
      await sleep(300);
    }
    if (nextStep === 'gstr3b_fill4') await handleGstr3bFill4(job, cur, progress);
    else await handleGstr3bFill31(job, cur, progress);
  }

  // Shared GSTR-3B fill helpers. Split across TWO job steps (gstr3b_fill31,
  // gstr3b_fill4) because returning from a tile's sub-form to the dashboard
  // requires a REAL navigation (location.href = the known-good dashboard
  // URL — clicking a "Back" button by text match turned out to be unreliable
  // here, see goBackToGstr3bTiles below), and a real navigation destroys the
  // current script's execution context. A single function spanning both
  // tiles would have silently stopped after the first tile's navigate —
  // Table 4 would never even be attempted, and no result would ever be
  // reported. Each step persists its own filled/skipped into job.gstr3b so
  // the SECOND step's final report covers both tiles' outcomes.
  // All hoisted `function` declarations (not `const name = () => {}`) —
  // deliberately, not stylistically: these are called from
  // handleGstr3bDashboard / handleGstr3bFill31 / handleGstr3bFill4, which
  // are themselves invoked from the top-level dispatcher earlier in this
  // file. A `const` arrow function positioned here is in the temporal dead
  // zone at that call time — the outer script's linear execution never
  // reaches this line before the dispatcher's call chain needs it, so
  // referencing it throws "Cannot access before initialization" (confirmed
  // live). Function declarations are hoisted in full regardless of position,
  // same as findTileButton/filingTileFor elsewhere in this file — matching
  // that existing, working pattern instead of introducing a new one.
  // 0.8.6: rounded to 2 decimals — a float such as 3942.4500000000003 from
  // the draft was typed digit by digit into a 2-decimal portal field.
  function gstr3bNum(v) {
    if (v == null) return null;
    const n = Number(v);
    return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : null;
  }
  // Whether the portal kept what was typed (0.8.6): commas and a trailing
  // '.00' are the portal's formatting, not a change.
  function gstr3bSameValue(shown, sent) {
    const clean = (s) => String(s == null ? '' : s).replace(/[,\s]/g, '').replace(/\.00$/, '');
    const a = clean(shown);
    const b = clean(sent);
    if (a === b) return true;
    return a !== '' && b !== '' && Number.isFinite(Number(a)) && Number.isFinite(Number(b)) && Math.abs(Number(a) - Number(b)) < 0.005;
  }
  // When a row is not found (0.8.6): the first visible row labels of the open
  // form, so the skip message itself says what the portal calls its rows.
  function gstr3bRowsSeen() {
    const labels = [];
    for (const tr of $$('tr')) {
      if (tr.offsetParent === null) continue;
      const label = [...tr.querySelectorAll('td, th')].map((c) => oneLine(c.textContent)).find(Boolean) || '';
      if (label && !labels.includes(label.slice(0, 40))) labels.push(label.slice(0, 40));
      if (labels.length >= 8) break;
    }
    return labels.length ? ' (rows in the open form: ' + labels.join(' | ') + ')' : ' (no visible rows in the open form)';
  }
  // 3.1(a)/(b) when their label does not match (0.8.6): the row starting
  // '(a)' / '(b)' in the open 3.1 form, i.e. the table holding 3.1(c)-(e).
  // Lower case only, and never a row about ITC: Table 4's rows are '(A) ITC
  // Available' / '(B) ITC Reversed'.
  function find31RowByLetter(letter) {
    const anchor = findGstr3bRow(/other\s+outward\s+supplies|\(d\)\s*inward\s+supplies|non-gst\s+outward/i);
    const form = anchor && anchor.closest('table');
    if (!form) return null;
    const re = new RegExp('^\\(' + letter + '\\)');
    return [...form.querySelectorAll('tr')].find((tr) => tr.offsetParent !== null && re.test(oneLine(tr.textContent))
      && !/\bitc\b|import\s+of|reversed/i.test(tr.textContent || '')) || null;
  }
  // Scoped to VISIBLE rows only. Confirmed live: 3.1(d)'s fill silently
  // landed on the wrong row — most likely Table 4's very similarly-worded
  // "(3) Inward supplies liable to reverse charge…" row, matched instead
  // because this portal toggles sections with ng-show/ng-if (confirmed via
  // data-ng-show="showtiles" seen earlier) rather than removing inactive
  // views from the DOM, and the unscoped search had no way to prefer the
  // genuinely visible row over a hidden one elsewhere on the page.
  function findGstr3bRow(labelRe) { return $$('tr').find((tr) => tr.offsetParent !== null && labelRe.test(tr.textContent || '')); }
  // Confirmed live (screenshot of the actual "4. Eligible ITC" sub-form):
  // rows have FOUR columns — Integrated / Central / State-UT / CESS — and
  // for rows like "Import of goods"/"Import of services" (which never carry
  // CGST/SGST under GST law), the middle two are correctly disabled by the
  // portal. Pre-filtering out disabled inputs before mapping our 3 values
  // (igst/cgst/sgst — we never compute cess) shifted everything: on a row
  // with cols 2-3 disabled, the filtered list became [col1, col4], so
  // values[1] (cgst) landed in the CESS box instead of being skipped. Map by
  // FIXED column index against ALL inputs (not a pre-filtered list) instead,
  // so a locked column is skipped in place rather than shifting the rest.
  async function setGstr3bNumericVal(el, val) {
    // Confirmed live (definitive test: manually set a DIFFERENT value, 99000,
    // then pushed — it stayed at 99000, proving this field was never touched
    // at all). The previous version dispatched keydown/keyup with NO actual
    // key info (no `key`/`keyCode`) — a numeric-only validator checking
    // "is this keypress a real digit?" would see that as invalid and could
    // reject/reset the field, which may be actively working against us here
    // even though it didn't visibly hurt Table 4's simpler fields. Simulate
    // REAL character-by-character typing instead — clear the field, then for
    // each digit dispatch keydown/keypress/input/keyup WITH that digit's
    // actual key data, building the value up incrementally the way a human
    // typing would, which is the closest a content script can get to
    // satisfying a strict per-keystroke numeric validator.
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    const setRaw = (s) => { if (setter) setter.call(el, s); else el.value = s; };
    try { el.focus(); } catch (e) {}
    setRaw('');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    const str = String(val);
    let acc = '';
    for (const ch of str) {
      acc += ch;
      const opts = { bubbles: true, key: ch, code: /\d/.test(ch) ? 'Digit' + ch : undefined, charCode: ch.charCodeAt(0), keyCode: ch.charCodeAt(0), which: ch.charCodeAt(0) };
      el.dispatchEvent(new KeyboardEvent('keydown', opts));
      el.dispatchEvent(new KeyboardEvent('keypress', opts));
      setRaw(acc);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new KeyboardEvent('keyup', opts));
      await sleep(60);
    }
    el.dispatchEvent(new Event('change', { bubbles: true }));
    try { el.blur(); } catch (e) {}
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }
  // Async and paced deliberately. Confirmed live (DevTools): the input
  // carries Angular's own ng-valid/ng-not-empty/ng-dirty classes after our
  // script sets it, meaning the model IS registering the change — but the
  // final saved tile summary still totalled ₹0. AngularJS commits an
  // ng-model change via a synchronous $digest triggered off the input event
  // — firing that across many fields back-to-back with zero gap, then
  // clicking Save immediately after, is a known way to either collide with
  // a digest still in progress or click Save before the last field's digest
  // has actually settled. Give each field, and the Save click after them,
  // real time to land.
  // 0.8.6: `fallback` finds the row another way when the label does not
  // match; a row still not found lists the rows the form does show; and each
  // value is read back, so one the portal did not keep is a skip, not a fill.
  async function fillGstr3bRow(filled, skipped, name, labelRe, values, fallback) {
    const row = findGstr3bRow(labelRe) || (fallback ? fallback() : null);
    if (!row) { skipped.push(name + ' — row not found' + gstr3bRowsSeen()); return; }
    const inputs = [...row.querySelectorAll('input')];
    if (!inputs.length) { skipped.push(name + ' — no input elements in the row at all'); return; }
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (v == null) continue; // this row has no value for this column — leave it alone
      const el = inputs[i];
      if (!el) { skipped.push(name + ' col ' + (i + 1) + ' — no input at that position'); continue; }
      if (el.disabled || el.readOnly) { skipped.push(name + ' col ' + (i + 1) + ' — portal-locked (e.g. CGST/SGST on an import row)'); continue; }
      await setGstr3bNumericVal(el, v);
      // Confirmed live: this alone still wasn't enough for 3.1(d) — the one
      // row with a "Total Taxable value" column in addition to tax amounts
      // (Table 4's rows are tax-amount-only). A real human keystroke sticks
      // there, so the field is genuinely editable; very likely there's a
      // watcher on taxable value that recalculates/re-validates the tax
      // columns, and 300ms wasn't long enough for that to settle before
      // moving on to the next field. Give it real room.
      await sleep(1500);
      const kept = el.value;
      if (!gstr3bSameValue(kept, v)) { skipped.push(name + ' col ' + (i + 1) + ' — portal kept ' + (oneLine(kept) || '(blank)')); continue; }
      filled.push(name + ' col ' + (i + 1));
    }
  }
  // The "System generated summary" modal covers the tile dashboard on every
  // fresh load of the GSTR-3B dashboard URL (confirmed: it reappeared on the
  // second load too, not just the first) — close it before searching tiles.
  async function closeGstr3bModal() {
    for (let i = 0; i < 3; i++) {
      const closeBtn = $$('button, a, .close, [aria-label="Close" i]').find((x) =>
        x.offsetParent !== null && (/^\s*close\s*$/i.test((x.textContent || '').trim()) || /^close$/i.test(x.getAttribute('aria-label') || ''))
      );
      if (!closeBtn) break;
      try { closeBtn.click(); } catch (e) {}
      await sleep(500);
    }
  }
  // Click a dashboard tile by its heading text. Confirmed live (DevTools
  // breadcrumb): div.col-sm-4.col-xs-12 > a > div.hd > p.inv — the tile is
  // wrapped in a real <a> link, and ".hd" is the specific title-bar class
  // (not a generic Bootstrap grid class like div[class*="col-"], which is
  // too broad — every layout wrapper on this page matches "col-"). Poll for
  // it — same lesson as GSTR-1's "VIEW SUMMARY" button: this Angular portal
  // renders the tile grid asynchronously, and a single synchronous find()
  // right after the modal closes can run straight into that render race.
  async function openGstr3bTile(headingRe) {
    let hd = null;
    const tt0 = Date.now();
    while (Date.now() - tt0 < 10000 && !hd) {
      hd = $$('.hd').find((x) => x.offsetParent !== null && headingRe.test((x.textContent || '').trim().slice(0, 100)));
      if (!hd) await sleep(400);
    }
    if (!hd) return false;
    const tile = hd.closest('a') || hd;
    const before = location.href;
    try { tile.click(); } catch (e) { return false; }
    const t0 = Date.now();
    while (Date.now() - t0 < 8000 && location.href === before) await sleep(300);
    await sleep(1000);
    return location.href !== before;
  }
  async function saveGstr3bIfPresent() {
    // Extra settle time before even looking for Save — on top of the pacing
    // now built into fillGstr3bRow between fields, give the LAST field's
    // digest cycle a moment to fully land before Save reads the model.
    await sleep(500);
    const save = $$('button').find((x) => x.offsetParent !== null && /^\s*(save|confirm)\s*$/i.test((x.textContent || '').trim()));
    // Confirmed live: force-navigating away too soon after Save produced a
    // genuine portal-side "Oops! System seems to have encountered an error"
    // page on the next load — plausibly the save request was still in
    // flight when the hard navigation in goBackToGstr3bTiles cut it off.
    // 1.2s wasn't enough; be generously patient instead of guessing again.
    if (save) { try { save.click(); } catch (e) {} await sleep(3000); }
  }
  // Confirmed live: clicking a tile's own "Confirm" only STAGES that tile's
  // changes locally — it does NOT persist them. Persisting requires a
  // SEPARATE "SAVE GSTR3B" button back on the tile dashboard (the same
  // dashboard page saveGstr3bIfPresent's Confirm click returns to). This was
  // being called only once, at the very end after Table 4 — meaning Table
  // 3.1's staged changes were being discarded the moment
  // goBackToGstr3bTiles hard-navigated all the way out to the OUTER Returns
  // Dashboard without ever persisting them. Must be called after EVERY
  // tile's Confirm, not just the last one.
  async function saveAllGstr3b() {
    const saveAll = $$('button').find((x) => x.offsetParent !== null && /save\s*gstr\s*3b/i.test((x.textContent || '').trim()));
    if (saveAll) { try { saveAll.click(); } catch (e) {} await sleep(1500); }
  }
  // True if the current page is the portal's own generic error page
  // ("Oops! System seems to have encountered an error…") rather than real
  // content — confirmed live as the result of navigating back to the
  // dashboard too soon after a Save. Check for this explicitly so a failure
  // here is reported honestly instead of a misleading "could not open tile".
  function isGstr3bErrorPage() {
    return /system seems to have encountered an error/i.test(document.body.innerText || '');
  }
  // Confirmed live: clicking a "Back" button by text match is NOT reliable
  // here — after saving Table 3.1 it led into an unrelated "Do you want to
  // file Nil return?" wizard step instead of the tile dashboard (a
  // genuinely consequential screen this automation must never wander into).
  // Also confirmed live: jumping straight to the GSTR-3B URL (instead of
  // going through the Returns Dashboard's own FY/Quarter/Month + Search
  // flow) hit the portal's own "Oops!" error page consistently — the period
  // selection is very plausibly server-side session state that only gets
  // set by actually running that flow. So go back to the DASHBOARD and let
  // handleGstr3bDashboard redo the real sequence, not a URL shortcut. This
  // ends the CURRENT script's execution — callers must not run anything
  // after it (setJob must be awaited first, which is why this takes job).
  async function goBackToGstr3bTiles(job) {
    job.step = 'gstr3b_dash';
    await setJob(job);
    location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
  }

  async function handleGstr3bFill31(job, cur, progress) {
    const j = (job.gstr3b && job.gstr3b.json) || {};
    banner('Filling GSTR-3B Table 3.1 from the computed draft…' + progress);
    await sleep(1200);
    await closeGstr3bModal();

    // Confirmed live: unlike GSTR-1's Prepare Offline, GSTR-3B's landing page
    // ("Please click on a box (tile) and enter relevant details therein")
    // shows read-only TILE SUMMARIES for every table — the actual editable
    // per-row form for each table lives one click deeper, behind its own
    // tile. Also confirmed: for a client whose GSTR-1 is Filed, 3.1's fields
    // are portal-locked (source return already filed) — fillGstr3bRow's
    // disabled/readonly filter reports that honestly rather than silently
    // skipping it.
    const filled = [];
    const skipped = [];
    const det = j.sup_details?.osup_det || {};
    const zero = j.sup_details?.osup_zero || {};
    const nilx = j.sup_details?.osup_nil_exmp || {};
    const rev = j.sup_details?.isup_rev || {};
    const nongst = j.sup_details?.osup_nongst || {};
    if (await openGstr3bTile(/3\.1\s+tax on outward/i)) {
      // 0.8.6: 3.1(a)/(b) were 'row not found' on every push up to 0.8.5. The
      // labels now take any whitespace (a line break or a non-breaking space
      // inside them), then the '(a)' / '(b)' row of this form; a row still not
      // found lists the labels the form shows, so the next push tells.
      await fillGstr3bRow(filled, skipped, '3.1(a) Outward taxable supplies', /outward\s+taxable\s+supplies\s*\(\s*other\s+than\s+zero\s+rated/i, [gstr3bNum(det.txval), gstr3bNum(det.iamt), gstr3bNum(det.camt), gstr3bNum(det.samt)], () => find31RowByLetter('a'));
      await fillGstr3bRow(filled, skipped, '3.1(b) Zero rated', /outward\s+taxable\s+supplies\s*\(\s*zero\s+rated\s*\)/i, [gstr3bNum(zero.txval), gstr3bNum(zero.iamt)], () => find31RowByLetter('b'));
      await fillGstr3bRow(filled, skipped, '3.1(c) Nil/exempt', /other outward supplies/i, [gstr3bNum(nilx.txval)]);
      // Confirmed live: the loose wildcard here was ambiguous with Table
      // 4(A)(3)'s near-identical "Inward supplies liable to reverse charge"
      // wording, and the fill silently landed on the wrong (Table 4) row —
      // 3.1(d) stayed at 0 with no error reported. Require the real "(d)"
      // prefix this row actually carries, which 4(A)(3) — labeled "(3)" —
      // can never match.
      await fillGstr3bRow(filled, skipped, '3.1(d) Inward RCM', /\(d\)\s*inward supplies/i, [gstr3bNum(rev.txval), gstr3bNum(rev.iamt), gstr3bNum(rev.camt), gstr3bNum(rev.samt)]);
      await fillGstr3bRow(filled, skipped, '3.1(e) Non-GST outward', /non-gst outward/i, [gstr3bNum(nongst.txval)]);
      await saveGstr3bIfPresent();
      // Confirmed live: without this, 3.1's changes were being discarded —
      // Confirm only stages them, this is what actually persists them,
      // BEFORE goBackToGstr3bTiles hard-navigates away to the outer
      // dashboard below.
      await saveAllGstr3b();
    } else {
      skipped.push('3.1(a)-(e) — could not open the "3.1 Tax on outward…" tile');
    }

    // job.step is set inside goBackToGstr3bTiles (to 'gstr3b_dash', not
    // 'gstr3b_fill4' directly) — the dashboard needs to run again for Table
    // 4, see handleGstr3bDashboard's re-entrant comment.
    job.gstr3b = job.gstr3b || {};
    job.gstr3b.filled31 = filled;
    job.gstr3b.skipped31 = skipped;
    banner(`Table 3.1: filled ${filled.length}, skipped ${skipped.length}. Returning to the dashboard for Table 4…` + progress);
    await goBackToGstr3bTiles(job);
  }

  async function handleGstr3bFill4(job, cur, progress) {
    const j = (job.gstr3b && job.gstr3b.json) || {};
    banner('Filling GSTR-3B Table 4 from the computed draft…' + progress);
    await sleep(1200);

    // Defensive only — we now arrive here via the real Dashboard → Search →
    // click-tile flow (handleGstr3bDashboard is re-entrant, see its
    // comment), the same flow that's worked reliably every time, not a URL
    // shortcut. If the portal's error page still shows up here, don't retry
    // with a direct URL nav — that's the exact approach already proven
    // unreliable. Just fail cleanly.
    if (isGstr3bErrorPage()) {
      await failGstr3b(job, 'Table 3.1 was filled and saved, but the portal returned its own error page ("System seems to have encountered an error") when reaching Table 4. Table 3.1\'s Save should still have gone through — check it on the portal, then push again to pick up Table 4, or fill it manually.');
      return;
    }
    await closeGstr3bModal();

    const filled = [];
    const skipped = [];
    if (await openGstr3bTile(/4\.\s*eligible itc/i)) {
      for (const [name, labelRe, values] of gstr3bTable4Rows(j)) await fillGstr3bRow(filled, skipped, name, labelRe, values);
      await saveGstr3bIfPresent();
    } else {
      skipped.push('Table 4 — could not open the "4. Eligible ITC" tile');
    }

    await saveAllGstr3b();

    // 0.8.6: 'filled' or 'partial' (classifyGstr3bSkips), recorded by the
    // background worker before the page hears it (finishGstr3b). The final
    // banner goes up only once the result is stored, so a tab closed on
    // seeing it never loses the result.
    const allFilled = [...(job.gstr3b?.filled31 || []), ...filled];
    const c = classifyGstr3bSkips([...(job.gstr3b?.skipped31 || []), ...skipped]);
    const resultSummary = gstr3bSummary(allFilled.length, c);
    banner('Recording the push in GST Keeper…' + progress);
    await finishGstr3b(job, { status: c.status, summary: resultSummary, filled: allFilled.length, skipped: c.skipped, portalFilled: c.portalFilled });
    banner(resultSummary, c.status === 'filled' ? '#16a34a' : '#f59e0b'); // the human reviews and files.
  }

  // Table 4's rows: name, label, and the [IGST, CGST, SGST] to type (cess is
  // never computed). 0.8.6: 4A(1) Import of goods and 4A(2) Import of
  // services carry IGST only. Those rows render two inputs, IGST and CESS
  // (seen on every push: 'col 3 — no input at that position'), so the CGST
  // figure, 0, was typed into the CESS box and could wipe an ICEGATE cess.
  function gstr3bTable4Rows(j) {
    const pick = (list, ty) => ((j.itc_elg && j.itc_elg[list]) || []).find((r) => r.ty === ty) || {};
    const three = (r) => [gstr3bNum(r.igst), gstr3bNum(r.cgst), gstr3bNum(r.sgst)];
    return [
      ['4A(1) Import of goods', /import of goods/i, [gstr3bNum(pick('itc_avl', 'IMPG').igst), null, null]],
      ['4A(2) Import of services', /import of services/i, [gstr3bNum(pick('itc_avl', 'IMPS').igst), null, null]],
      ['4A(3) Inward RCM ITC', /inward supplies liable to reverse charge/i, three(pick('itc_avl', 'ISRC'))],
      ['4A(4) ISD', /inward supplies from isd/i, three(pick('itc_avl', 'ISD'))],
      ['4A(5) All other ITC', /all other itc/i, three(pick('itc_avl', 'OTH'))],
      ['4B(1) Reversed — rules 38/42/43 & 17(5)', /as per rules?\s*38[\s\S]{0,30}42[\s\S]{0,30}43/i, three(pick('itc_rev', 'RUL'))],
      ['4B(2) Reversed — others', /\(2\)\s*others/i, three(pick('itc_rev', 'OTH'))],
      // 4D(1) — reclaim of ITC reversed under 4(B)(2) in an earlier period.
      // Computed by the app (job.itc_elg.itc_rclmd, see buildGstr3bJson.ts) —
      // was skipped here before that field existed; not the case anymore.
      ['4D(1) ITC reclaimed — reversed under 4(B)(2)', /itc reclaimed which was reversed under table 4\(b\)\(2\)/i, three(pick('itc_rclmd', 'OTH'))],
      ['4D(2) Ineligible — 16(4) & PoS', /ineligible itc under section 16\(4\)|itc restricted due to (pos|place of supply)/i, three(pick('itc_inelg', 'OTH'))],
    ];
  }

  // ── GSTR-1 Upload mode ──────────────────────────────────────────────────
  // Triggered by the GSTR-1 "Upload to GST Portal" button. Filing / signing
  // stays manual by design; this mode only populates the return draft on the
  // portal and captures any per-invoice validation errors so the operator can
  // fix them in the source books.
  //
  // Portal flow (short):
  //   gstr1_dash   → Returns Dashboard, pick FY + Quarter + Month, Search,
  //                  click GSTR-1 tile's "Prepare Online".
  //   gstr1_prep   → On the GSTR-1 preparation page, find the JSON file input
  //                  (may live under a top-right "Upload" / "Import Excel/JSON"
  //                  toolbar action) and inject the stored JSON as a File.
  //   gstr1_wait   → Poll for "Processed" / "Processed with Errors" / "Failed"
  //                  after the portal queues the upload for processing.
  //   gstr1_result → Read the counts, download the Error Report JSON if any,
  //                  write the outcome to Supabase, broadcast to the app.
  //
  // Selectors here are best-effort against a moving target; refine when the
  // portal changes them. Errors are surfaced back to the app so nothing fails
  // silently.

  // Build a File object from the stored raw JSON so we can dispatch it to the
  // portal's file input the same way a real drag/drop or picker would.
  function buildGstr1File(job) {
    const name = 'GSTR1_' + (job.clients[job.idx].creds.gstin || 'client') + '_' + (job.gstr1.periodShort || 'period') + '.json';
    const blob = new Blob([JSON.stringify(job.gstr1.json)], { type: 'application/json' });
    return new File([blob], name, { type: 'application/json' });
  }

  // Set a file input's `files` via DataTransfer and fire the `change` event —
  // Chrome's supported way to script an <input type="file"> from a content
  // script without a user gesture.
  function setFileOn(input, file) {
    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    } catch (e) {
      return false;
    }
  }

  async function handleGstr1UploadDashboard(job, cur, progress) {
    if (!/returns\/auth\/dashboard/.test(url)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    if (!(await waitFor('select', 20000))) { await failUpload(job, 'Dashboard did not load'); return; }
    if (await headerShowsOther(job, cur, progress)) return;
    const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const [mm, yyyy] = String(job.period || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) { await failUpload(job, 'Bad period'); return; }
    const fyStart = mm >= 4 ? yyyy : yyyy - 1;
    const fyShort = fyStart + '-' + String((fyStart + 1) % 100).padStart(2, '0');
    const monthName = MONTHS_FULL[mm - 1];
    const q = mm >= 4 ? Math.ceil((mm - 3) / 3) : 4;

    banner('Selecting ' + monthName + ' ' + yyyy + ' on the dashboard…' + progress);
    if (!(await selectWhereOption(fyShort))) { await failUpload(job, 'Could not set financial year'); return; }
    await sleep(700);
    await selectWhereOption('Quarter ' + q, { startsWith: true, timeout: 8000 });
    await sleep(700);
    if (!(await selectWhereOption(monthName, { timeout: 12000 }))) { await failUpload(job, 'Could not set month'); return; }
    await sleep(300);
    const search = $('button.srchbtn') || $$('button').find((b) => /^search$/i.test((b.textContent || '').trim()));
    if (!search) { await failUpload(job, 'Search button missing'); return; }
    search.click();

    // 0.8.4: a NIL push goes to "Prepare Online" (the File Nil option lives
    // there, not on the offline upload page) — see handleGstr1Nil.
    if (job.gstr1 && job.gstr1.nil) { await openGstr1NilPage(job, cur, progress); return; }

    // JSON upload lives on the "Prepare Offline" path (or a plain "Upload"
    // button on some tenants). "Prepare Online" opens the manual-entry tiles
    // interface, which has NO file input — clicking it lands the operator on
    // the wrong page. Try Offline / Upload first; only fall back to Online if
    // neither exists (some very old tenants still bundle upload inside it).
    const excludeOthers = [/gstr[\s-]*1a/i, /gstr[\s-]*2/i, /gstr[\s-]*3/i, /gstr[\s-]*6/i, /gstr[\s-]*7/i];
    let btn = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 15000 && !btn) {
      await sleep(400);
      btn = findTileButton(/gstr[\s-]*1\b/i, /prepare\s*offline/i, excludeOthers)
         || findTileButton(/gstr[\s-]*1\b/i, /^upload$/i, excludeOthers)
         || findTileButton(/gstr[\s-]*1\b/i, /prepare\s*online/i, excludeOthers);
    }
    // 0.8.6: a quarterly (QRMP) client has no GSTR-1 tile in months 1 and 2
    // of the quarter, only IFF (Invoice Furnishing Facility); those pushes
    // failed here. The IFF tile is tried only once no GSTR-1 tile showed, with
    // the same Prepare Offline / Upload flow. UNVERIFIED against the live
    // portal: the tile and its buttons are found by their text, as GSTR-1's
    // are; refine once an IFF month has been pushed.
    let tileName = 'GSTR-1';
    if (!btn) {
      const iffRe = /\bIFF\b|invoice\s+furnishing\s+facility/i;
      const t1 = Date.now();
      while (Date.now() - t1 < 5000 && !btn) {
        btn = findTileButton(iffRe, /prepare\s*offline/i, excludeOthers)
           || findTileButton(iffRe, /^upload$/i, excludeOthers)
           || findTileButton(iffRe, /prepare\s*online/i, excludeOthers);
        if (btn) tileName = 'IFF';
        else await sleep(400);
      }
    }
    if (!btn) { await failUpload(job, 'GSTR-1 "Prepare Offline" / "Upload" button not found (no IFF tile either) — return may already be filed or the tile changed'); return; }
    banner('Opening ' + tileName + ' offline upload page…');
    job.step = 'gstr1_upload';
    await setJob(job);
    btn.click();

    // The portal is an AngularJS SPA, so clicking Prepare Offline changes the
    // route in place — the content script does NOT re-run and the dispatcher
    // never gets a second chance to hit handleGstr1Upload. Wait for the SPA to
    // navigate to the upload page, then continue in this same execution
    // context. If a full reload happens instead (rare), setJob above means the
    // next dispatch on the new page also reaches handleGstr1Upload.
    const navDeadline = Date.now() + 15000;
    while (Date.now() < navDeadline && !/offlineupload/i.test(location.href)) {
      await sleep(300);
    }
    if (!/offlineupload/i.test(location.href)) {
      await failUpload(job, 'Clicked "Prepare Offline" but the upload page did not open');
      return;
    }
    if (job.mode === 'gstr1_refresh') {
      await handleGstr1RefreshErrors(job, cur, progress);
    } else {
      await handleGstr1Upload(job, cur, progress);
    }
  }

  // 0.8.6: what an upload of this app's leaves for Refresh errors. Just before
  // the file is attached (handleGstr1Upload), the Upload History's top row is
  // kept per stored gstr1_data row as { key, at }, until that upload's outcome
  // is recorded (by the poll or by Refresh). A new upload job clears the last
  // one first (background.js startGstr1Upload), so a push that died before
  // attaching leaves none, and Refresh then records nothing from the portal.
  function pretopKey(rowId) { return 'gstk_gstr1_pretop_' + rowId; }
  async function readPretop(rowId) {
    if (!rowId) return null;
    try { return (await store.get(pretopKey(rowId)))[pretopKey(rowId)] || null; } catch (e) { return null; }
  }
  async function clearPretop(rowId) {
    if (!rowId) return;
    try { await store.remove(pretopKey(rowId)); } catch (e) { /* a later upload replaces it */ }
  }
  // Whether the Upload History's top row (readUploadHistoryTop) is the upload
  // that left `sent`: a different row from the one on top before the attach
  // and, when its date shows, not uploaded before the attach (2 minutes'
  // grace for the two clocks). Without `sent` nothing is this app's upload.
  function uploadRowIsNew(top, sent) {
    if (!top || !sent || top.key === sent.key) return false;
    return top.at == null || top.at >= sent.at - 2 * 60 * 1000;
  }

  // "Refresh errors" mode. Same portal page as Upload, but instead of sending
  // a JSON we go to the Download tab and read the (by now hopefully-ready)
  // per-invoice Error Report. GSTN generates it asynchronously up to 20 min
  // after the original "Processed with Error" upload — this handler is what
  // the operator clicks when they come back to check.
  async function handleGstr1RefreshErrors(job, cur, progress) {
    banner('Checking the portal for the upload status and error report…' + progress);
    // 0.8.6: first the Upload History's latest row. Refresh used to write
    // 'partial' whatever the portal said, so an upload that timed out here
    // (6 min) but that the portal then Processed could never become accepted,
    // and the database never recorded its push. Processed with no error is
    // now 'accepted' (the gstr1_data trigger records Pushed); Error Occurred
    // is 'failed' with the portal's reason. Both only for a row this app's
    // upload put there (uploadRowIsNew): an older upload, or one made by hand,
    // must never be recorded as this push. Processed with errors goes on to
    // the error report below, as before.
    const NO_UPLOAD_SINCE_PUSH = 'The portal shows no upload from GST Keeper since this push. Upload the JSON again to record it.';
    const rowId = job.gstr1.rowId;
    const sent = await readPretop(rowId);
    const top = await readUploadHistoryTop(10000);
    const ours = uploadRowIsNew(top, sent);
    // Nothing to record yet: the page hears so, and neither gstr1_data nor
    // the version history is touched.
    const nothingYet = async (summary) => {
      banner(summary, '#f59e0b');
      await chrome.storage.local.set({ gstk_gstr1_upload_result: {
        ok: false, status: 'pending', summary, error: summary, errors: [], ...pushTarget(job), at: Date.now(),
      } });
      await clearJob();
    };
    if (top && top.status === null) {
      await nothingYet('The portal is still processing the latest upload (' + top.statusText + '). Nothing was changed here; click Refresh errors again in a few minutes.');
      return;
    }
    if (top && (top.status === 'accepted' || top.status === 'failed')) {
      if (!ours) { await nothingYet(NO_UPLOAD_SINCE_PUSH); return; }
      const reason = top.reason && !isPortalPlaceholder(top.reason) ? top.reason : '';
      const accepted = top.status === 'accepted';
      const summary = accepted
        ? 'The portal shows the upload as Processed, with no errors: all records accepted.'
        : 'The portal shows the upload as rejected (' + top.statusText + ')' + (reason ? ': ' + reason.slice(0, 300) : '.');
      const errors = !accepted && reason ? [{ invoiceNo: '', gstin: '', reason }] : [];
      banner(summary, accepted ? '#16a34a' : '#dc2626');
      await clearPretop(rowId);
      try {
        chrome.runtime.sendMessage({ gstk: true, fn: 'saveGstr1UploadResult', args: [{
          rowId: job.gstr1.rowId, status: top.status, summary, errors, actorId: job.actorId, actionType: 'REFRESH_ERRORS',
        }] });
      } catch (e) { /* the app still hears the result below */ }
      await chrome.storage.local.set({ gstk_gstr1_upload_result: {
        ok: accepted, status: top.status, summary, ...(accepted ? {} : { error: summary }), errors, ...pushTarget(job), at: Date.now(),
      } });
      await clearJob();
      return;
    }
    // An upload of this app's whose outcome is not recorded yet, with no row
    // newer than its attach on top (none at all, or an older Processed with
    // Error): that older row's error report is not this upload's.
    if (sent && !ours) { await nothingYet(NO_UPLOAD_SINCE_PUSH); return; }
    // Click the Download tab (adjacent to Upload). Both tabs live on the same
    // /offlineupload route in an AngularJS SPA — no navigation, just tab
    // switch — so we don't need to wait for a URL change.
    const downloadTab = $$('a, button, li, span').find((el) => {
      const t = (el.textContent || '').trim();
      return /^download$/i.test(t) && el.offsetParent !== null;
    });
    if (downloadTab) { try { downloadTab.click(); } catch (e) {} }
    await sleep(1500);

    // The Download tab shows a list of previously-generated error reports for
    // this return period, with columns like Date / Reference id / Type /
    // Status / Download link. Look for a row whose Status looks ready
    // ("Generated"/"Ready") and grab the link.
    const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
    let downloadUrl = null;
    let statusText = '';
    // Visible rows only (0.8.6): the Upload tab's history, read above, can
    // stay in the page hidden, and its "Generate error report" button is not
    // a report.
    const rows = $$('table tr').filter((r) => r.querySelector('td') && r.offsetParent !== null);
    for (const row of rows) {
      const cells = [...row.querySelectorAll('td')].map((td) => norm(td.textContent));
      const st = cells.find((c) => /generated|ready|error|in[\s-]*progress|processed|available/i.test(c));
      const link = row.querySelector('a[href], button');
      if (st && link && !/in[\s-]*progress|generating|pending|requested/i.test(st)) {
        statusText = st;
        downloadUrl = link.getAttribute('href') || '';
        break;
      }
    }

    if (!downloadUrl) {
      // No ready report yet — surface a specific message so the operator
      // knows to come back in a few more minutes. 0.8.6: nothing is written,
      // so a 'failed' upload is not turned into 'partial' on no evidence.
      await nothingYet('No error report is ready on the portal yet. GSTN can take up to 20 minutes to generate it after an upload. Try Refresh again in a few minutes.');
      return;
    }

    // Try to fetch the error-report JSON directly using the logged-in session.
    // host_permissions covers *.gst.gov.in so credentials go along.
    let errors = [];
    try {
      const fullUrl = downloadUrl.startsWith('http') ? downloadUrl : (location.origin + downloadUrl);
      const resp = await fetch(fullUrl, { credentials: 'include' });
      const txt = await resp.text();
      // The error report is JSON; be defensive about wrappers.
      let obj = null;
      try { obj = JSON.parse(txt); } catch (e) { /* not JSON, fall through to click */ }
      if (obj) errors = extractErrorsFromReport(obj);
    } catch (e) { /* fall through to click-based download */ }

    if (!errors.length) {
      // Fallback: click the link and let chrome.downloads capture — same
      // mechanism already used for GSTR-2B. We can't await the download
      // result here, so just report best-effort.
      const link = rows.map((r) => r.querySelector('a[href], button')).find(Boolean);
      if (link) { try { link.click(); } catch (e) {} }
    }

    const summary = errors.length
      ? `Fetched ${errors.length} per-invoice validation error(s) from the portal error report.`
      : 'Error report link found on the portal but no per-invoice rows could be parsed. Download it manually from the Download tab.';
    banner(summary, errors.length ? '#dc2626' : '#f59e0b');

    await clearPretop(rowId);
    try {
      chrome.runtime.sendMessage({ gstk: true, fn: 'saveGstr1UploadResult', args: [{
        rowId: job.gstr1.rowId, status: 'partial', summary, errors, actorId: job.actorId, actionType: 'REFRESH_ERRORS',
      }] });
    } catch (e) {}
    await chrome.storage.local.set({ gstk_gstr1_upload_result: {
      ok: false, status: 'partial', summary, errors, ...pushTarget(job), at: Date.now(),
    } });
    await clearJob();
  }

  // GSTN's actual error-report JSON shape (verified against a real download):
  //   {
  //     form_typ: "R1", fp: "072026", gstin: "...",
  //     error_report: {
  //       b2b: [ { ctin, error_cd, error_msg, inv: [ { inum, idt, val, ... } ] }, ... ],
  //       b2cl: [...], cdnr: [...], cdnur: [...], ...
  //     }
  //   }
  // error_msg + error_cd live at the PARTY level; the party's inv[] lists
  // every invoice affected by that error. One party-level error → one output
  // row per affected invoice, all sharing the same reason string.
  function extractErrorsFromReport(obj) {
    const out = [];
    const root = obj && obj.error_report ? obj.error_report : obj;
    if (!root || typeof root !== 'object') return out;

    const pushInvoice = (inv, reason, partyGstin) => {
      const invoiceNo = String(inv?.inum || inv?.nt_num || inv?.doc_num || '');
      if (!invoiceNo) return;
      out.push({ invoiceNo, gstin: partyGstin || '', reason });
    };

    for (const sectionKey of Object.keys(root)) {
      const section = root[sectionKey];
      if (!Array.isArray(section)) continue;
      for (const party of section) {
        const partyGstin = party?.ctin || party?.gstin || '';
        const errMsgRaw = party?.error_msg || party?.err_msg || party?.error || party?.errors;
        const errCd = party?.error_cd ? ' [' + party.error_cd + ']' : '';
        const errText = errMsgRaw ? (Array.isArray(errMsgRaw) ? errMsgRaw.join('; ') : String(errMsgRaw)) : '';
        // 0.8.6: a portal label or 'NA' is not a reason (isPortalPlaceholder).
        const partyReason = errText && !isPortalPlaceholder(errText) ? errText + errCd : '';

        // Party has an inv[] or nt[] (notes) array — attribute the party
        // reason to each entry.
        const list = Array.isArray(party?.inv) ? party.inv
                   : Array.isArray(party?.nt) ? party.nt
                   : [];
        if (list.length && partyReason) {
          for (const inv of list) pushInvoice(inv, partyReason, partyGstin);
          continue;
        }

        // Some sections (b2cs, hsn, at, nil, doc_issue) don't have inv[] —
        // they carry a per-row error directly. Include as a single row.
        if (partyReason) {
          out.push({
            invoiceNo: `[${sectionKey}] ${party?.pos ? 'POS ' + party.pos : ''}`.trim(),
            gstin: partyGstin,
            reason: partyReason,
          });
        }
      }
    }
    return out;
  }

  // The upload page. This handler runs to completion (attaches the file,
  // waits for the portal to finish processing, reads the result, reports back)
  // without another page navigation, so we can poll inside it with sleep().
  // The wrong-page guard below, shared with a Refresh errors that reloads onto
  // step gstr1_upload: it reads whatever page it lands on, so it needs the
  // same check before trusting that page's Upload History. Returns false when
  // it has sent the job back to the dashboard (or given up).
  async function onOfflineUploadPageOrRetry(job, progress) {
    if (/return\.gst\.gov\.in/i.test(location.href) && /offlineupload/i.test(location.href)) return true;
    job.wrongPageRetries = (job.wrongPageRetries || 0) + 1;
    if (job.wrongPageRetries > 3) {
      await failUpload(job, `Kept landing on the wrong page instead of the GSTR-1 offline-upload page (currently: ${location.hostname}${location.pathname}). The dashboard tile click is picking the wrong element — needs a look at the actual dashboard markup.`);
      return false;
    }
    job.step = 'gstr1_dash';
    await setJob(job);
    banner('Landed on the wrong page — retrying from the dashboard…' + progress, '#f59e0b');
    location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
    return false;
  }

  async function handleGstr1Upload(job, cur, progress) {
    // handleGstr1UploadDashboard marks job.step = 'gstr1_upload' and persists
    // it BEFORE confirming the tile click it just fired actually landed on
    // the offline-upload page — it can't do that check first because the
    // click itself causes the navigation. When that click hits the wrong
    // element (confirmed live: it landed on GSTR-2B's download page instead
    // of GSTR-1's offline-upload page — the two share the gst.gov.in domain
    // family, so the tile-matching regex picked the wrong tile/button), the
    // cross-origin navigation kills the dashboard script's own verification
    // loop before it can catch the mistake, and a fresh script starts on the
    // wrong page already believing it's on the right one. Verify the URL
    // here too, and self-correct by going back to the dashboard to retry
    // rather than searching for a file input on whatever page this is.
    // MUST read location.href live here, not the frozen `url` const (captured
    // once at script injection, line ~15) — handleGstr1UploadDashboard calls
    // this function via a plain await in the SAME script execution, straight
    // after an in-place Angular SPA route change (no fresh page load, so no
    // fresh script injection, so `url` never updates). Checking the stale
    // `url` here made this guard see "not on offlineupload yet" on literally
    // every real invocation — even ones that had already landed correctly —
    // which is what was actually causing "kept landing on the wrong page"
    // even when the live URL shown in that same failure message was right.
    if (!(await onOfflineUploadPageOrRetry(job, progress))) return;
    // 0.18.6: the JSON goes up once per push. Back on this page after the
    // attach (the page reloaded, the portal logged the tab out and it logged
    // in again, or the watch below opened the page again to refresh the
    // Upload History), the upload's status is read, never the file sent again.
    if (gstr1Attached(job)) { await watchGstr1Upload(job, cur, progress); return; }
    banner('Looking for the JSON upload control…' + progress);

    // The Prepare Offline page has tabs like "Upload" / "Initiate Filing" /
    // "Generate Summary" / "Download Error Report". The file input lives under
    // "Upload". Click it explicitly if we can find it — some tenants land on a
    // different default tab.
    for (let i = 0; i < 3; i++) {
      const uploadTab = $$('a, button, li, span').find((el) => {
        const t = (el.textContent || '').trim();
        return /^upload$/i.test(t) && el.offsetParent !== null;
      });
      if (uploadTab) { try { uploadTab.click(); } catch (e) {} await sleep(500); }
      if ($('input[type=file]')) break;
      await sleep(600);
    }

    let fileInput = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 25000 && !fileInput) {
      await sleep(500);
      // Prefer inputs that explicitly accept .json or all files. Some portal
      // pages have both an Excel and a JSON input in the DOM at once.
      const inputs = $$('input[type=file]');
      fileInput = inputs.find((el) => {
        const acc = (el.accept || '').toLowerCase();
        return !acc || /json/.test(acc) || /\*/.test(acc);
      }) || inputs[0];
      if (!fileInput) {
        // Not visible yet — try any "Upload" / "Import" / "Choose File" action.
        const upBtn = $$('button, a, label').find((el) => /^(upload|import\s*(excel|json)?|choose\s*file|select\s*file)$/i.test((el.textContent || '').trim()));
        if (upBtn) { try { upBtn.click(); } catch (e) {} }
      }
    }
    if (!fileInput) { await failUpload(job, 'JSON upload input not found on the GSTR-1 offline page. If you see an "Upload" tab, click it once and re-run.'); return; }

    const rowKey = uploadRowKey;
    // Snapshot the Upload History table's current top row BEFORE this file is
    // attached. The poll loop below waits for that key to change — otherwise,
    // if the portal hasn't rendered the new row yet at the first poll tick,
    // rows[0] would still be an OLDER, already-terminal row (e.g. "Processed
    // with Error" from a prior attempt) and get misreported as THIS upload's
    // result.
    const prevTopRowKey = rowKey($$('table tr').filter((r) => r.querySelector('td'))[0]);
    // 0.8.6: and keep it for Refresh errors (pretopKey), from just before the
    // file can reach the portal until this upload's outcome is recorded.
    const rowId = job.gstr1.rowId;
    const attachAt = Date.now();
    if (rowId) { try { await store.set({ [pretopKey(rowId)]: { key: prevTopRowKey, at: attachAt } }); } catch (e) { /* Refresh then records nothing */ } }
    // 0.18.6: and on the job, saved before the file can reach the portal, so
    // whatever page this tab lands on next reads the status instead of
    // uploading again (gstr1Attached, watchGstr1Upload).
    job.gstr1.attached = { at: attachAt, key: prevTopRowKey };
    await setJob(job);

    const file = buildGstr1File(job);
    if (!setFileOn(fileInput, file)) { delete job.gstr1.attached; await setJob(job); await clearPretop(rowId); await failUpload(job, 'Could not attach the JSON to the portal file input'); return; }
    banner('Uploading the GSTR-1 JSON…', '#2563eb');

    // Some portal pages want an explicit "Upload" / "Proceed" click AFTER the
    // file is attached. Fire it if we can find one — harmless otherwise.
    await sleep(500);
    const proceedBtn = $$('button').find((b) => /^(upload|proceed|initiate\s+file|submit)$/i.test((b.textContent || '').trim()));
    if (proceedBtn) proceedBtn.click();

    // Immediate synchronous rejection: red toast / error banner on the same page.
    await sleep(1200);
    const errBanner = $$('.alert-danger, .toast-error, .error-msg')
      .map((el) => (el.textContent || '').trim()).filter(Boolean)[0];
    if (errBanner && /invalid|reject|error/i.test(errBanner)) {
      await clearPretop(rowId); // the portal's answer: nothing left to refresh
      delete job.gstr1.attached; // refused outright: a plain failure, not an unknown outcome
      await failUpload(job, errBanner);
      return;
    }

    await watchGstr1Upload(job, cur, progress);
  }

  // 0.18.6: is this GSTR-1 upload's JSON already on its way to the portal?
  function gstr1Attached(j) {
    return !!(j && j.mode === 'gstr1_upload' && j.gstr1 && !j.gstr1.nil && j.gstr1.attached && j.gstr1.attached.at);
  }
  // 0.18.6: a time as the portal shows it (IST), for the banner and messages.
  function istTime(ms) {
    const d = new Date(Number(ms) + 330 * 60 * 1000);
    return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0') + ' IST';
  }

  // The upload's status, once its JSON is attached (0.18.6: its own step, so
  // every way back to the upload page lands here, never on a second attach).
  // It reads the Upload History's top row until the portal gives this
  // upload's final status, for up to GSTR1_WATCH_MS from the attach. The
  // portal does not always update the history in place, so after
  // GSTR1_LOOK_MS with no final status the upload page is opened again from
  // the dashboard (the same way the push reached it) and read afresh.
  async function watchGstr1Upload(job, cur, progress) {
    const att = job.gstr1.attached;
    const rowId = job.gstr1.rowId;
    const prevTopRowKey = att.key;
    const watchEnd = att.at + GSTR1_WATCH_MS;
    const stopHeartbeat = startHeartbeat(); // a long wait is not an idle tab
    try {
      await watchGstr1UploadInner(job, cur, progress, att, rowId, prevTopRowKey, watchEnd);
    } finally {
      stopHeartbeat();
    }
  }
  async function watchGstr1UploadInner(job, cur, progress, att, rowId, prevTopRowKey, watchEnd) {
    // Normalize whitespace — portal often wraps "Error Occurred" onto two
    // lines inside a narrow Status column, which comes back with a newline.
    const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
    // Angular Material often renders the same message twice in one cell (a
    // visible label plus a hidden tooltip/ARIA-live copy) — .textContent
    // picks up both, giving "message message" (or x3). Collapse an exact
    // whitespace-separated repeat back to a single copy.
    const dedupeRepeated = (s) => {
      const t = norm(s);
      const m = t.match(/^(.{6,}?)(?: \1)+$/);
      return m ? m[1] : t;
    };
    const rowKey = uploadRowKey;
    // The Upload tab holds the history (a reopened page may show another tab).
    const uploadTab = $$('a, button, li, span').find((el) => /^upload$/i.test((el.textContent || '').trim()) && el.offsetParent !== null);
    const firstLook = !job.gstr1.looks;
    if (uploadTab && !firstLook) { try { uploadTab.click(); } catch (e) { /* read whatever shows */ } }
    job.gstr1.looks = (job.gstr1.looks || 0) + 1;
    banner('JSON uploaded at ' + istTime(att.at) + '. Waiting for the portal to process it (the status is read from the Upload History; the JSON is not sent again)…' + progress);
    // Poll for one of the terminal states in the Upload History table on the
    // Offline Upload page. Each attempt appears as a row with a Status column
    // — "Error Occurred", "Processed", "Processed with Error", or "In
    // Progress"/"Pending" (transient). If the table isn't present yet, fall
    // back to body-text pattern matching (some flows land on a different
    // response page). Also scrape the row's Error Report cell so the app can
    // show the portal's own reason string verbatim.
    // Confirmed live (Sarkhej Motor Transport, 47 invoices): 2 consecutive
    // timeouts at the old 3-min cap before a 3rd attempt got a real terminal
    // status ~13-19 min after the first was started. Schema-level rejection
    // is still effectively instant, but per-invoice validation on a
    // real-sized file genuinely runs longer than 3 min sometimes — GSTN's
    // own note says up to 15 min. Widened to 6 min as a middle ground: cuts
    // spurious timeouts on moderate files without holding the tab the full
    // 15 — a return that's still slower than that falls back to "Refresh
    // errors" (fetched later, doesn't need the tab held open at all).
    // 0.18.6: the first look, on the page that took the file, waits as long
    // as two later ones (the history usually updates in place); then the
    // page is opened again until GSTR1_WATCH_MS from the attach.
    const pollDeadline = Math.min(Date.now() + (firstLook ? 2 : 1) * GSTR1_LOOK_MS, watchEnd);
    let terminal = null;
    let portalReason = '';
    const classifyStatus = classifyUploadStatus;
    while (Date.now() < pollDeadline && !terminal) {
      // Only ever look at the CURRENT top row of the Upload History table,
      // and only once it differs from the pre-upload snapshot. Scanning every
      // row for the first status match (the old approach) meant that once the
      // real new row was in place but still "In-Progress" (correctly
      // non-terminal), the loop fell through to the NEXT row down — an OLDER,
      // already-resolved attempt from a prior upload — and reported ITS
      // status/reason as this attempt's result. Confirmed against a live
      // upload: the portal showed the new row as "In-Progress" while our
      // extension reported "partial" with a stale prior attempt's text.
      const rows = $$('table tr').filter((r) => r.querySelector('td'));
      const topRow = rows[0];
      const topKey = rowKey(topRow);
      const topCells = topRow ? [...topRow.querySelectorAll('td')].map((td) => norm(td.textContent)) : [];
      // 0.18.6: and, when the row shows its date, not one uploaded before
      // the attach (a reopened page may list an older row whose text changed).
      if (topRow && uploadRowIsNew({ key: topKey, at: uploadRowTime(topCells) }, { key: prevTopRowKey, at: att.at })) {
        const cells = topCells;
        const statusCell = cells.find((c) => /error\s*occurred|processed|failed|in[\s-]*progress|pending|received/i.test(c));
        if (statusCell) {
          const t = classifyStatus(statusCell);
          if (t) {
            terminal = t;
            // Error Report cell is usually the last non-empty cell after the status.
            portalReason = cells[cells.length - 1] && cells[cells.length - 1] !== statusCell
              ? dedupeRepeated(cells[cells.length - 1])
              : '';
          }
        }
      }
      // Fallback text scan — ONLY when there's no Upload History table at all
      // (some flows land on a different response page). This must not run
      // just because the row-based check above hasn't found a NEW row yet:
      // scanning document.body.innerText is unscoped to any particular row,
      // and this page always has several OLDER "Processed with Error" rows
      // sitting in the table — so with the table present, this fallback was
      // matching on stale historical text and declaring "partial" on the
      // very first poll tick, before the real new row (which turned out to
      // be plain "Processed" — fully accepted) had even rendered yet.
      // 0.18.6: only on the page that took the file; a reopened page is read
      // from its history table alone.
      if (!terminal && rows.length === 0 && firstLook) {
        const text = norm(document.body.innerText);
        if (/processed\s+with\s+error/i.test(text)) terminal = 'partial';
        else if (/\berror\s*occurred\b/i.test(text)) terminal = 'failed';
        else if (/file\s+could\s+not\s+be\s+uploaded/i.test(text)) terminal = 'failed';
        else if (/\bfailed\b/i.test(text) && !/processed/i.test(text)) terminal = 'failed';
        else if (/\bprocessed\b/i.test(text) && !/validation\s+process/i.test(text)) terminal = 'accepted';
      }
      if (!terminal) await sleep(3000);
    }
    // 0.8.6: the page offers "Refresh errors" for a timed-out upload, and
    // Refresh now records a file the portal Processed as accepted (Pushed):
    // the snapshot stays, so Refresh can tell this upload's row.
    if (!terminal && Date.now() < watchEnd) {
      // 0.18.6: no final status yet: open the upload page again (dashboard,
      // period, Prepare Offline), which lands back here with a fresh history.
      job.step = 'gstr1_dash';
      delete job.wrongPageRetries;
      await setJob(job);
      banner('The portal is still processing the JSON uploaded at ' + istTime(att.at) + '. Opening the upload page again to read its status; the JSON is not sent again…' + progress, '#2563eb');
      location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      return;
    }
    if (!terminal) { await failUpload(job, 'Timed out waiting for the portal to finish processing (' + Math.round(GSTR1_WATCH_MS / 60000) + ' min). The portal may still take the file: click "Refresh errors" on the GSTR-1 page in a few minutes. A file the portal shows as Processed is then recorded as accepted; otherwise its error report is fetched.'); return; }

    // Try to lift a summary count out of the page ("Total records: X | Errored: Y").
    const bodyText = document.body.innerText || '';
    const totalMatch = bodyText.match(/total\s+records?\s*[:\-]?\s*(\d+)/i);
    const errMatch = bodyText.match(/(?:errored|error\s+records?|failed\s+records?)\s*[:\-]?\s*(\d+)/i);
    const total = totalMatch ? parseInt(totalMatch[1], 10) : null;
    const errored = errMatch ? parseInt(errMatch[1], 10) : (terminal === 'accepted' ? 0 : null);

    // Capture per-invoice errors when the portal exposes them.
    //
    // Neither terminal state has a genuine per-invoice error table available
    // inline on this page. 'failed' (schema-level "Error Occurred") rejects
    // the whole file with a single reason string in the Error Report cell —
    // there is no per-invoice breakdown to show. 'partial' (Processed with
    // Error) DOES eventually get one, but only via the portal's async error
    // report (generated after the fact, fetched by handleGstr1RefreshErrors
    // from the Download tab's actual error-report JSON) — not anything
    // present on the upload page right after the file lands.
    //
    // We used to blindly scrape $$('table tr') here for both states, which
    // — since no real per-invoice table exists yet — kept re-reading the
    // Upload History table itself: its Date column as "invoice number", its
    // Status/Error-Report column (sometimes just an action link like
    // "Generate error report" or "Download error report", sometimes the
    // literal text "NA") as "reason". Confirmed against two real uploads
    // (Vishvas Polypack, State Examination Board - NO ITC): every row it
    // produced was one of those UI artifacts, not a GSTN validation message.
    // Report just the single deduped portalReason instead — real per-invoice
    // detail comes from "Refresh errors", which reads the portal's actual
    // error-report JSON via extractErrorsFromReport().
    //
    // Confirmed AGAIN live (Sarkhej Motor Transport): even that single
    // portalReason isn't always a real message — for a fresh 'partial' row,
    // the last cell (the "Error Report" column) is frequently just the
    // ACTION LINK'S OWN LABEL, "Generate error report" or "Download error
    // report" — the real report hasn't been generated yet at the moment we
    // read it. Reporting that label as if it were the portal's reason is
    // exactly the same class of bug as the earlier table-scrape one, just
    // one level more subtle. Treat those labels as "no real reason yet"
    // (same as reportPending below), not a genuine error entry.
    const isActionLinkLabel = /^(generate|download)\s+error\s+report$/i.test((portalReason || '').trim());
    // 0.8.6: 'Error report generation requested' (and 'NA') was still stored
    // as an invoice error; no portal label is one (isPortalPlaceholder).
    const errors = (portalReason && !isPortalPlaceholder(portalReason)) ? [{ invoiceNo: '', gstin: '', reason: portalReason }] : [];

    // The portal's "File could not be uploaded! Download the latest offline
    // tool…" is a catch-all message it uses for at least three distinct causes.
    // Surface a useful hint in the app's summary line so the operator doesn't
    // chase the (misleading) "download offline tool" instruction.
    const looksGeneric = /file\s+could\s+not\s+be\s+uploaded.*offline\s+tool/i.test(portalReason || '');
    const genericHint = looksGeneric
      ? ' (usually means: the return for this period is already filed on the portal, or the return period selected on the dashboard doesn\'t match the JSON\'s fp. Less commonly: the JSON schema is outdated.)'
      : '';
    // "Processed with Error" flows through Error Report generation, which the
    // portal does asynchronously (its own note says up to 20 min). We can't
    // hold the tab that long — report the deferral clearly instead of the
    // vague "Review the error list" that leaves the operator wondering where.
    const reportPending = isActionLinkLabel || /error\s+report\s+generation\s+requested|request\s+for\s+error\s+report\s+has\s+been\s+acknowledged/i
      .test(portalReason || norm(bodyText));
    const summary =
      terminal === 'accepted'
        ? `Uploaded${total != null ? ' ' + total : ''} record(s) — all accepted.`
        : terminal === 'partial'
          ? (reportPending
              ? `Uploaded — some records failed portal validation. GSTN is generating the detailed error report (may take up to 20 min). Come back later and click "Refresh errors" to view per-invoice reasons.`
              : `Uploaded${total != null ? ' ' + total : ''} record(s) — ${errored != null ? errored : 'some'} rejected. Review the error list.`)
          : `Portal rejected the upload${portalReason ? ': ' + portalReason.slice(0, 300) : '.'}${genericHint}`;

    banner(summary, terminal === 'accepted' ? '#16a34a' : '#dc2626');

    // Persist to Supabase, then post the result back to the app for its dialog.
    // 0.8.6: the snapshot goes first, so a tab closed from here on is never
    // recorded as an upload with an unknown outcome.
    // 0.8.7: the version row says how many e-invoices this upload left out
    // (einvoice_kept) and the result tells the page (einvoiceKept, and
    // einvoiceKeepUnmatched for keep entries that named no document).
    await clearPretop(rowId);
    try {
      chrome.runtime.sendMessage({ gstk: true, fn: 'saveGstr1UploadResult', args: [{
        rowId: job.gstr1.rowId, status: terminal, summary, errors, actorId: job.actorId, einvoiceKept: job.gstr1.einvoiceKept,
      }] });
    } catch (e) { /* the app still hears the message below */ }

    await chrome.storage.local.set({ gstk_gstr1_upload_result: {
      ok: terminal !== 'failed', status: terminal, summary, errors, ...einvoiceTally(job), ...pushTarget(job), at: Date.now(),
    } });
    await clearJob();
  }

  // The Upload History's status, as the poll above and Refresh errors read it.
  // 0.8.6: the portal also writes "In-Progress".
  function classifyUploadStatus(raw) {
    const s = (raw || '').toLowerCase();
    if (/error\s*occurred/.test(s)) return 'failed';
    if (/processed\s+with\s+error/.test(s)) return 'partial';
    if (/^processed$/.test(s.trim()) || /processed(?!\s+with)/.test(s)) return 'accepted';
    if (/\bfailed\b/.test(s)) return 'failed';
    if (/in[\s-]*progress|pending|received/.test(s)) return null; // keep polling
    return null;
  }
  // 0.8.6: an Upload History row's key, the same one the upload's poll waits
  // to change and Refresh errors compares with the snapshot: its cells, each
  // on one line, joined with '|'.
  function uploadRowKey(row) {
    return row ? [...row.querySelectorAll('td')].map((td) => oneLine(td.textContent)).join('|') : '';
  }
  // 0.8.6: when an Upload History row says its file was uploaded, in ms since
  // the epoch: its date (dd/mm/yyyy or dd-mm-yyyy) and time (hh:mm[:ss], 24
  // hour or AM/PM) as the portal shows them, in IST. A date with no time is
  // the end of that day; null when no date shows.
  function uploadRowTime(cells) {
    const text = (cells || []).join(' | ');
    const d = text.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/);
    if (!d) return null;
    const [dd, mo, yyyy] = [Number(d[1]), Number(d[2]), Number(d[3])];
    const day = new Date(Date.UTC(yyyy, mo - 1, dd));
    if (day.getUTCFullYear() !== yyyy || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== dd) return null;
    let [hh, mi, ss] = [23, 59, 59];
    const t = text.match(/\b(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([ap])\.?\s*m\b\.?)?/i);
    if (t) {
      [hh, mi, ss] = [Number(t[1]), Number(t[2]), Number(t[3] || 0)];
      if (t[4]) hh = (hh % 12) + (/p/i.test(t[4]) ? 12 : 0);
      if (hh > 23 || mi > 59 || ss > 59) return null;
    }
    return Date.UTC(yyyy, mo - 1, dd, hh, mi, ss) - 330 * 60 * 1000;
  }
  // 0.8.6: what the portal shows in the Error Report column that is a button
  // or a note, not a reason: 'Generate error report', 'Download error
  // report', 'Error report generation requested', 'NA'. Never an invoice
  // error row (the app's isPlaceholderReason drops the same).
  function isPortalPlaceholder(s) {
    const t = oneLine(s);
    return !t || /^(generate|download)\s+error\s+report$/i.test(t) || /^(n\/?a\s*)+$/i.test(t)
      || /error\s+report\s+generation\s+requested|request\s+for\s+error\s+report\s+has\s+been\s+acknowledged/i.test(t);
  }
  // 0.8.6, for Refresh errors: the Upload tab's latest Upload History row —
  // { status: 'accepted' | 'partial' | 'failed' | null, statusText, reason,
  // key (uploadRowKey), at (uploadRowTime) } — or null when no row with a
  // status shows within `ms`.
  async function readUploadHistoryTop(ms) {
    const uploadTab = $$('a, button, li, span').find((el) => /^upload$/i.test((el.textContent || '').trim()) && el.offsetParent !== null);
    if (uploadTab) { try { uploadTab.click(); } catch (e) { /* read whatever shows */ } }
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      await sleep(500);
      const top = $$('table tr').filter((r) => r.querySelector('td') && r.offsetParent !== null)[0];
      if (!top) continue;
      const cells = [...top.querySelectorAll('td')].map((td) => oneLine(td.textContent));
      const statusText = cells.find((c) => /error\s*occurred|processed|failed|in[\s-]*progress|pending|received/i.test(c));
      if (!statusText) continue;
      // The Error Report cell is the last one (see the poll above); a cell
      // that says the same thing twice is one Angular renders twice.
      const last = cells[cells.length - 1] !== statusText ? cells[cells.length - 1] : '';
      const twice = last.match(/^(.{6,}?)(?: \1)+$/);
      return { status: classifyUploadStatus(statusText), statusText, reason: twice ? twice[1] : last,
        key: uploadRowKey(top), at: uploadRowTime(cells) };
    }
    return null;
  }

  // Common failure exit: broadcast a structured error back to the app so the
  // UI doesn't sit spinning forever, then clear the job.
  async function failUpload(job, error) {
    // 0.18.6: once the JSON is attached, a push that cannot read the portal's
    // answer did upload, and must not read as a failed upload: it says so,
    // keeps the Upload History snapshot, and the GSTR-1 page offers Refresh
    // errors for it (its summary starts "The JSON was uploaded to the portal at").
    if (gstr1Attached(job) && !/^Timed out waiting for the portal/.test(String(error || ''))) {
      error = 'The JSON was uploaded to the portal at ' + istTime(job.gstr1.attached.at) + ', but its status could not be read: '
        + String(error || 'no answer from the portal').replace(/[.\s]+$/, '')
        + '. Click "Refresh errors" on the GSTR-1 page to read the status from the portal. Do not upload again until then.';
    }
    banner((gstr1Attached(job) ? '' : 'Upload failed: ') + error, '#dc2626');
    try {
      // 0.8.6: a Refresh errors that could not reach the portal says nothing
      // about the upload, so the upload's own status is left as it was.
      if (job && job.gstr1 && job.gstr1.rowId && job.mode !== 'gstr1_refresh') {
        chrome.runtime.sendMessage({ gstk: true, fn: 'saveGstr1UploadResult', args: [{
          rowId: job.gstr1.rowId, status: 'failed', summary: error, errors: null, actorId: job.actorId, einvoiceKept: job.gstr1.einvoiceKept,
        }] });
      }
    } catch (e) { /* ignore */ }
    await chrome.storage.local.set({ gstk_gstr1_upload_result: {
      ok: false, status: 'failed', summary: error, error, errors: [], ...einvoiceTally(job), ...pushTarget(job), at: Date.now(),
    } });
    await clearJob();
  }

  // 0.8.7: what a JSON upload's result says about the e-invoices it left out
  // so the portal keeps their IRN (background.js keepEinvoices): how many, and
  // how many of the page's keep entries named no document in the stored JSON.
  // Nothing for a NIL push or a Refresh errors, which upload no JSON. The
  // result no longer carries irnAttached: no IRN is ever attached.
  function einvoiceTally(j) {
    const g = (j && j.gstr1) || {};
    if (!j || j.mode !== 'gstr1_upload' || g.nil) return {};
    return { einvoiceKept: Number(g.einvoiceKept) || 0, einvoiceKeepUnmatched: Number(g.einvoiceKeepUnmatched) || 0 };
  }

  // ── 0.8.4: NIL GSTR-1 ───────────────────────────────────────────────────
  // A NIL push (job.gstr1.nil): the dashboard step above has picked the
  // period; open the GSTR-1 tile's "Prepare Online", tick "File Nil GSTR-1"
  // and confirm. Filing / signing stays manual. The result goes to the same
  // gstk_gstr1_upload_result key as an upload, with status 'nil_marked'.
  //
  // UNVERIFIED against the live portal: every selector here is text-based
  // (the tile button by "Prepare Online", the option by /nil/i near a
  // checkbox or switch, the dialog button by Yes / OK / Proceed / Confirm),
  // the same way the tile-matching helpers above work. Refine once seen live.
  async function openGstr1NilPage(job, cur, progress) {
    const excludeOthers = [/gstr[\s-]*1a/i, /gstr[\s-]*2/i, /gstr[\s-]*3/i, /gstr[\s-]*6/i, /gstr[\s-]*7/i];
    let btn = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 15000 && !btn) {
      await sleep(400);
      btn = findTileButton(/gstr[\s-]*1\b/i, /prepare\s*online/i, excludeOthers);
    }
    if (!btn) { await failUpload(job, 'GSTR-1 "Prepare Online" button not found — the return may already be filed or the tile changed'); return; }
    banner('Opening GSTR-1 (Prepare Online) to mark it NIL…' + progress);
    job.step = 'gstr1_nil';
    await setJob(job);
    const before = location.href;
    btn.click();
    // Same AngularJS in-place route change as Prepare Offline above: wait for
    // the address to move off the dashboard, then carry on in this execution.
    const navDeadline = Date.now() + 15000;
    while (Date.now() < navDeadline && (location.href === before || /returns\/auth\/dashboard/.test(location.href))) {
      await sleep(300);
    }
    await handleGstr1Nil(job, cur, progress);
  }

  // The checkbox / switch that belongs to a label matching `re` — its own
  // <label>, a wrapping label, or the nearest container (up to 4 levels) whose
  // text matches and which holds exactly one such control.
  function findNilToggle(re) {
    const isControl = (el) => el && (el.matches('input[type=checkbox]') || el.getAttribute('role') === 'switch' || el.getAttribute('role') === 'checkbox');
    const controls = $$('input[type=checkbox], [role=switch], [role=checkbox]');
    for (const el of controls) {
      const own = [...(el.labels || [])].map((l) => l.textContent || '').join(' ')
        + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '');
      if (re.test(own)) return el;
      const wrap = el.closest('label');
      if (wrap && re.test(wrap.textContent || '')) return el;
    }
    const texts = $$('label, span, p, div, td, strong, b').filter((n) => {
      const t = (n.textContent || '').replace(/\s+/g, ' ').trim();
      return t.length < 200 && re.test(t) && n.offsetParent !== null;
    });
    texts.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
    for (const n of texts) {
      let box = n;
      for (let i = 0; i < 4 && box; i++, box = box.parentElement) {
        const inside = [...box.querySelectorAll('input[type=checkbox], [role=switch], [role=checkbox]')].filter(isControl);
        if (inside.length === 1) return inside[0];
        if (inside.length > 1) break;
      }
    }
    return null;
  }
  // NIL_LOOSE and nilToggleOn are declared with the other constants at the
  // top (0.8.6): down here they were not yet initialised when the dispatcher
  // reached this handler, so every NIL push stopped at the toggle.

  async function handleGstr1Nil(job, cur, progress) {
    if (!/return\.gst\.gov\.in/i.test(location.href) || /returns\/auth\/dashboard/.test(location.href)) {
      // A full reload landed back on the dashboard (or elsewhere): start over
      // from the period selection, at most three times.
      job.wrongPageRetries = (job.wrongPageRetries || 0) + 1;
      if (job.wrongPageRetries > 3) { await failUpload(job, 'Could not open the GSTR-1 Prepare Online page to mark it NIL (currently: ' + location.hostname + location.pathname + ').'); return; }
      job.step = 'gstr1_dash';
      await setJob(job);
      location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      return;
    }
    banner('Looking for the "File Nil GSTR-1" option…' + progress);
    let toggle = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 20000 && !toggle) {
      await sleep(500);
      toggle = findNilToggle(/file\s*nil\s*gstr[\s-]*1/i) || findNilToggle(NIL_LOOSE);
    }
    if (!toggle) { await failUpload(job, 'The "File Nil GSTR-1" option was not found on the GSTR-1 page — the return may already be filed, or the page changed. Mark it NIL on the portal by hand.'); return; }
    if (toggle.disabled || toggle.getAttribute('aria-disabled') === 'true') {
      await failUpload(job, 'The "File Nil GSTR-1" option is disabled on the portal — the return probably already has saved or auto-populated data (e.g. e-invoices). Clear it there, or push the JSON instead.');
      return;
    }
    if (await headerShowsOther(job, cur, progress)) return;
    if (!nilToggleOn(toggle)) { try { toggle.click(); } catch (e) { /* checked below */ } }

    // Confirm whatever dialog the portal raises (Yes / OK / Proceed / Confirm).
    for (let i = 0; i < 4; i++) {
      await sleep(800);
      const dialogBtn = $$('.modal button, [role=dialog] button, .modal-footer button, .swal2-confirm, button')
        .find((b) => b.offsetParent !== null && /^(yes|ok|proceed|confirm)$/i.test((b.textContent || '').trim())
          && !!b.closest('.modal, [role=dialog], .swal2-popup, .modal-dialog'));
      if (!dialogBtn) break;
      try { dialogBtn.click(); } catch (e) { /* ignore */ }
    }
    await sleep(600);
    const after = findNilToggle(/file\s*nil\s*gstr[\s-]*1/i) || findNilToggle(NIL_LOOSE) || toggle;
    if (!nilToggleOn(after)) { await failUpload(job, 'Clicked "File Nil GSTR-1" but the portal did not keep it ticked. Mark it NIL on the portal by hand.'); return; }

    const message = '"File Nil GSTR-1" is ticked on the portal for ' + job.period + '. Review it there, then file with DSC / EVC by hand.';
    // 0.8.6: the result is stored and the job cleared before the banner and
    // the round trip below, so a tab closed on seeing the banner can no longer
    // turn a ticked NIL into a failure (the page records NIL itself too).
    await chrome.storage.local.set({ gstk_gstr1_upload_result: {
      ok: true, status: 'nil_marked', message, summary: message, errors: [], ...pushTarget(job), at: Date.now(),
    } });
    await clearJob(); // stop acting — the human reviews and files.
    banner(message, '#16a34a');
    // 0.8.5: record the push in GST Keeper even if the app page is closed.
    try { await GSTKdb.markGstr1NilPushed({ clientId: cur.clientId, period_month: job.period, actorId: job.actorId || null }); }
    catch (e) { banner(message + ' (Could not mark it Pushed in GST Keeper: ' + ((e && e.message) || e) + ')', '#f59e0b'); }
  }

  // "Pull GSTR-2B" mode — triggered by the app's Import 2B "Pull from portal"
  // button. On the Returns Dashboard: pick FY + quarter + month, Search, then
  // click the GSTR-2B tile's Download (which navigates to the GSTR-2B download
  // page). The actual file is captured on the next page (handleTwobDownload).
  async function handleTwob(job, cur, progress) {
    if (!/returns\/auth\/dashboard/.test(url)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    if (!(await waitFor('select', 20000))) { banner('Returns dashboard did not load.', '#dc2626'); await clearJob(); return; }
    const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const [mm, yyyy] = String(job.period || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) { banner('Bad 2B period.', '#dc2626'); await clearJob(); return; }
    const fyStart = mm >= 4 ? yyyy : yyyy - 1;
    const fyShort = fyStart + '-' + String((fyStart + 1) % 100).padStart(2, '0');
    const monthName = MONTHS_FULL[mm - 1];
    const q = mm >= 4 ? Math.ceil((mm - 3) / 3) : 4; // FY quarters: Q1 Apr-Jun … Q4 Jan-Mar

    banner('Selecting ' + monthName + ' ' + yyyy + ' on the dashboard…' + progress);
    if (!(await selectWhereOption(fyShort))) { banner('Could not set the financial year on the dashboard.', '#dc2626'); await clearJob(); return; }
    await sleep(700);
    await selectWhereOption('Quarter ' + q, { startsWith: true, timeout: 8000 });
    await sleep(700); // quarter cascades the month options
    if (!(await selectWhereOption(monthName, { timeout: 12000 }))) { banner('Could not set the month on the dashboard.', '#dc2626'); await clearJob(); return; }
    await sleep(300);
    const search = $('button.srchbtn') || $$('button').find((b) => /^search$/i.test((b.textContent || '').trim()));
    if (!search) { banner('Could not find the dashboard Search button.', '#dc2626'); await clearJob(); return; }
    search.click();

    // Wait for the tiles to render, then find the GSTR-2B tile's OWN Download
    // button (never a wrapper's — that was clicking GSTR-1 by mistake). The
    // excludes reject any element that also names another return (= a wrapper).
    let dlBtn = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 15000 && !dlBtn) {
      await sleep(400);
      dlBtn = findTileButton(/gstr[\s-]*2b/i, /^download$/i, [/gstr[\s-]*1\b/i, /gstr[\s-]*2a/i, /gstr[\s-]*3b/i]);
    }
    if (!dlBtn) { banner('Could not find the GSTR-2B tile / Download after Search — is GSTR-2B generated for ' + monthName + ' ' + yyyy + '?', '#dc2626'); await clearJob(); return; }
    job.step = 'twobdwld';
    await setJob(job);
    banner('Opening the GSTR-2B download page…' + progress);
    dlBtn.click();
    // Navigates to gstr2b.gst.gov.in/gstr2b/auth/gstr2bdwld — handled on next load.
  }

  // On the GSTR-2B download page: click "GENERATE EXCEL FILE TO DOWNLOAD"; when the
  // portal builds the .xlsx blob, inject.js (MAIN world) captures it and posts it
  // here. We stash the file in chrome.storage for the app tab to import via its
  // own parser (appbridge picks it up through chrome.storage.onChanged).
  async function handleTwobDownload(job, cur, progress) {
    const pageText = (document.body && document.body.innerText) || '';
    // Wrong-tile safety: the GSTR-1 offline page reads "Offline Download for GSTR-1".
    if (/offline download for gstr-?1\b/i.test(pageText)) {
      banner('Landed on the GSTR-1 download page (wrong tile). Reload the extension and retry.', '#dc2626'); await clearJob(); return;
    }
    if (!(/gstr2b/.test(url) || /gstr-?2b/i.test(pageText))) { banner('Did not reach the GSTR-2B download page (at ' + location.pathname + ').', '#f59e0b'); await clearJob(); return; }

    banner('Generating the GSTR-2B Excel…' + progress);
    let genBtn = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 15000 && !genBtn) {
      genBtn = $$('button, a').find((x) => /generate\s+excel/i.test(x.textContent || ''));
      if (!genBtn) await sleep(400);
    }
    if (!genBtn) { banner('No "Generate Excel" button on the GSTR-2B download page — tell me what buttons you see.', '#dc2626'); await clearJob(); return; }

    // Two capture paths BOTH write chrome.storage 'gstk_twob_result':
    //  (A) if the portal builds a blob (createObjectURL), inject.js posts __gstkPdf → we store it;
    //  (B) the usual case — the Excel downloads to disk via a direct URL — the
    //      background re-fetches it with the logged-in session and stores it
    //      (see the chrome.downloads hook in background.js).
    // Wait for whichever writes the result first (up to 90s; generation is slow).
    const resultWritten = new Promise((resolve) => {
      const onChg = (changes, area) => {
        if (area === 'local' && changes.gstk_twob_result && changes.gstk_twob_result.newValue) {
          chrome.storage.onChanged.removeListener(onChg);
          resolve(true);
        }
      };
      chrome.storage.onChanged.addListener(onChg);
      setTimeout(() => { chrome.storage.onChanged.removeListener(onChg); resolve(false); }, 90000);
    });
    const onPdf = (e) => { if (ownPageMsg(e) && e.data && e.data.__gstkPdf) { window.removeEventListener('message', onPdf); storeTwobResult(cur, job.period, e.data.__gstkPdf); } };
    window.addEventListener('message', onPdf);

    genBtn.click();
    banner('Waiting for the GSTR-2B file (generation can take a moment)…' + progress);
    // Some flows reveal a "click here to download" link once the file is ready.
    let done = false;
    const clicked = new Set();
    (async () => {
      while (!done) {
        await sleep(2000);
        const link = $$('a, button').filter((x) => x.offsetParent !== null &&
          !x.closest('nav, header, .navbar, .nav, .dropdown-menu')).find((x) => /click here/i.test((x.textContent || '').trim()) && !clicked.has(x));
        if (link) { clicked.add(link); try { link.click(); } catch (e) { /* noop */ } }
      }
    })();

    const ok = await resultWritten;
    done = true;
    window.removeEventListener('message', onPdf);
    if (!ok) { banner('GSTR-2B downloaded but I could not capture its data to import — tell me and I\'ll adjust.', '#dc2626'); await clearJob(); return; }
    banner('GSTR-2B captured ✓ — importing into GST Keeper. Your downloaded file is untouched — save it to the client folder if you like. You can close this tab.', '#16a34a');
    await clearJob();
  }

  // Stash a captured GSTR-2B file (blob path) for the app to import via its parser.
  async function storeTwobResult(cur, period, dataUrl) {
    const fileName = 'GSTR2B_' + cur.clientId + '_' + String(period).replace('/', '-') + '.xlsx';
    await store.set({ gstk_twob_result: {
      ok: true, clientId: cur.clientId, gstin: (cur.creds && cur.creds.gstin) || '', period,
      fileB64: dataUrl, fileName, at: Date.now(),
    } });
  }

  // GSTR-2A pull — same returns-dashboard tile pattern as handleTwob, adjacent
  // tile. UNVERIFIED: the tile-finding + cascading-dropdown steps reuse code
  // already proven working for the GSTR-2B tile on this exact dashboard, so
  // those are high-confidence; the download page itself (handleTwoADownload)
  // has NOT been tested against a real GSTR-2A download — it mirrors
  // handleTwobDownload's structure on the assumption GSTR-2A offers the same
  // "Generate Excel" flow. If the button text or page shape differs, this
  // will fail loudly (a clear banner + no import) rather than silently
  // importing the wrong file — see the guard at the top of
  // handleTwoADownload. Confirm against a real pull and adjust the selectors
  // below if needed.
  async function handleTwoA(job, cur, progress) {
    if (!/returns\/auth\/dashboard/.test(url)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    if (!(await waitFor('select', 20000))) { banner('Returns dashboard did not load.', '#dc2626'); await clearJob(); return; }
    const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const [mm, yyyy] = String(job.period || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) { banner('Bad 2A period.', '#dc2626'); await clearJob(); return; }
    const fyStart = mm >= 4 ? yyyy : yyyy - 1;
    const fyShort = fyStart + '-' + String((fyStart + 1) % 100).padStart(2, '0');
    const monthName = MONTHS_FULL[mm - 1];
    const q = mm >= 4 ? Math.ceil((mm - 3) / 3) : 4;

    banner('Selecting ' + monthName + ' ' + yyyy + ' on the dashboard…' + progress);
    if (!(await selectWhereOption(fyShort))) { banner('Could not set the financial year on the dashboard.', '#dc2626'); await clearJob(); return; }
    await sleep(700);
    await selectWhereOption('Quarter ' + q, { startsWith: true, timeout: 8000 });
    await sleep(700);
    if (!(await selectWhereOption(monthName, { timeout: 12000 }))) { banner('Could not set the month on the dashboard.', '#dc2626'); await clearJob(); return; }
    await sleep(300);
    const search = $('button.srchbtn') || $$('button').find((b) => /^search$/i.test((b.textContent || '').trim()));
    if (!search) { banner('Could not find the dashboard Search button.', '#dc2626'); await clearJob(); return; }
    search.click();

    // GSTR-2A tile's OWN View/Download button — never a wrapper's. Excludes
    // reject any element that also names another return (a wrapper), same
    // guard as the GSTR-2B tile-finder.
    let dlBtn = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 15000 && !dlBtn) {
      await sleep(400);
      dlBtn = findTileButton(/gstr[\s-]*2a/i, /^(view|download)$/i, [/gstr[\s-]*1\b/i, /gstr[\s-]*2b/i, /gstr[\s-]*3b/i]);
    }
    if (!dlBtn) { banner('Could not find the GSTR-2A tile / View-Download after Search — is GSTR-2A available for ' + monthName + ' ' + yyyy + '?', '#dc2626'); await clearJob(); return; }
    job.step = 'twoadwld';
    await setJob(job);
    banner('Opening the GSTR-2A page…' + progress);
    dlBtn.click();
  }

  async function handleTwoADownload(job, cur, progress) {
    const pageText = (document.body && document.body.innerText) || '';
    if (!(/gstr2a/.test(url) || /gstr-?2a/i.test(pageText))) { banner('Did not reach the GSTR-2A page (at ' + location.pathname + '). This page/flow is unverified — tell me what you see and I\'ll adjust the selectors.', '#dc2626'); await clearJob(); return; }

    banner('Generating the GSTR-2A Excel…' + progress);
    let genBtn = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 15000 && !genBtn) {
      genBtn = $$('button, a').find((x) => /generate\s+excel/i.test(x.textContent || ''));
      if (!genBtn) await sleep(400);
    }
    if (!genBtn) { banner('No "Generate Excel" button on the GSTR-2A page — this flow is unverified against the real portal; tell me what buttons you see and I\'ll adjust.', '#dc2626'); await clearJob(); return; }

    const resultWritten = new Promise((resolve) => {
      const onChg = (changes, area) => {
        if (area === 'local' && changes.gstk_twoa_result && changes.gstk_twoa_result.newValue) {
          chrome.storage.onChanged.removeListener(onChg);
          resolve(true);
        }
      };
      chrome.storage.onChanged.addListener(onChg);
      setTimeout(() => { chrome.storage.onChanged.removeListener(onChg); resolve(false); }, 90000);
    });
    const onPdf = (e) => { if (ownPageMsg(e) && e.data && e.data.__gstkPdf) { window.removeEventListener('message', onPdf); storeTwoAResult(cur, job.period, e.data.__gstkPdf); } };
    window.addEventListener('message', onPdf);

    genBtn.click();
    banner('Waiting for the GSTR-2A file (generation can take a moment)…' + progress);
    let done = false;
    const clicked = new Set();
    (async () => {
      while (!done) {
        await sleep(2000);
        const link = $$('a, button').filter((x) => x.offsetParent !== null &&
          !x.closest('nav, header, .navbar, .nav, .dropdown-menu')).find((x) => /click here/i.test((x.textContent || '').trim()) && !clicked.has(x));
        if (link) { clicked.add(link); try { link.click(); } catch (e) { /* noop */ } }
      }
    })();

    const ok = await resultWritten;
    done = true;
    window.removeEventListener('message', onPdf);
    if (!ok) { banner('GSTR-2A downloaded but I could not capture its data to import — tell me and I\'ll adjust.', '#dc2626'); await clearJob(); return; }
    banner('GSTR-2A captured ✓ — importing into GST Keeper. Your downloaded file is untouched. You can close this tab.', '#16a34a');
    await clearJob();
  }

  async function storeTwoAResult(cur, period, dataUrl) {
    const fileName = 'GSTR2A_' + cur.clientId + '_' + String(period).replace('/', '-') + '.xlsx';
    await store.set({ gstk_twoa_result: {
      ok: true, clientId: cur.clientId, gstin: (cur.creds && cur.creds.gstin) || '', period,
      fileB64: dataUrl, fileName, at: Date.now(),
    } });
  }

  // Read the "Opening Balance" row from whichever ledger table actually has it.
  //
  // The balance figures are the TRAILING run of numeric cells: [IGST, CGST, SGST, Cess],
  // and some ledgers append a Total column after it. We DETECT that total (last value
  // ~= sum of the previous four) instead of assuming a fixed column count — assuming it
  // silently shifted every figure by one column when the portal rendered differently.
  // Polls, so a slow grid isn't read stale/empty.
  // Returns { igst, cgst, sgst, cess } or null.
  // A persistent, selectable diagnostic box. The normal banner is one line and is
  // easy to miss, so ledger pulls also dump exactly what they saw here.
  function debugPanel(lines) {
    let el = document.getElementById('gstk-debug');
    if (!el) {
      el = document.createElement('div');
      el.id = 'gstk-debug';
      el.style.cssText = 'position:fixed;top:36px;left:0;right:0;z-index:2147483647;background:#0b0b0b;color:#7CFC7C;' +
        'font:12px/1.55 ui-monospace,Consolas,monospace;padding:10px 14px;max-height:46vh;overflow:auto;' +
        'white-space:pre-wrap;word-break:break-word;user-select:text;border-bottom:2px solid #7CFC7C';
      document.documentElement.appendChild(el);
    }
    el.textContent = '⬇ GST Keeper diagnostic — please screenshot this whole box ⬇\n' + lines.join('\n');
  }

  // The "…details from DD/MM/YYYY To DD/MM/YYYY" line the portal prints.
  function shownPeriod() {
    const m = (document.body.innerText || '').replace(/\s+/g, ' ').match(/from\s+(\d{2}\/\d{2}\/\d{4})\s+to\s+(\d{2}\/\d{2}\/\d{4})/i);
    return m ? m[1] + ' – ' + m[2] : null;
  }

  // The ledger date inputs. Prefer the known ids; fall back to any visible input
  // already holding a dd/mm/yyyy value (the reversal ledger can differ).
  function findDateInputs() {
    const f = $('#sumlg_frdt');
    const t = $('#sumlg_todt');
    if (f && t) return [f, t];
    const dated = $$('input').filter((i) => i.offsetParent !== null && /^\d{2}\/\d{2}\/\d{4}$/.test((i.value || '').trim()));
    return [f || dated[0] || null, t || dated[1] || null];
  }

  // Set From/To, hit GO, and WAIT until the page confirms it is showing that exact
  // range ("Viewing ... details from 01/06/2026 To 30/06/2026").
  //
  // This is the fix for opening balances coming from the WRONG MONTH: AngularJS was
  // reverting the programmatic date set, the portal kept its default period, and we
  // happily parsed that period's opening balance. Now we verify the dates stuck AND
  // that the grid reloaded for them — otherwise we refuse to save anything.
  async function loadLedgerPeriod(period, toOverride, fromOverride) {
    const [mm, yyyy] = String(period).split('/').map((n) => parseInt(n, 10));
    const lastDay = new Date(yyyy, mm, 0).getDate();
    const p2 = (n) => String(n).padStart(2, '0');
    const from = fromOverride || ('01/' + p2(mm) + '/' + yyyy);
    const to = toOverride || (p2(lastDay) + '/' + p2(mm) + '/' + yyyy);

    const [fEl, tEl] = findDateInputs();
    if (!fEl || !tEl) return { ok: false, from, to, why: 'date fields not found' };

    const stuck = (el, v) => (el.value || '').trim() === v;
    for (let i = 0; i < 5 && !(stuck(fEl, from) && stuck(tEl, to)); i++) {
      setDateInput(fEl, from);
      setDateInput(tEl, to);
      await sleep(350);
    }
    if (!(stuck(fEl, from) && stuck(tEl, to))) {
      return { ok: false, from, to, why: 'dates would not take (From now reads "' + (fEl.value || '') + '", To "' + (tEl.value || '') + '")' };
    }

    const go = $('button.btn-primary.mar-0') || $$('button').find((b) => /^go$/i.test((b.textContent || '').trim()));
    if (!go) return { ok: false, from, to, why: 'GO button not found' };
    // 0.21.10: an empty range prints "No Data found for the selected period"
    // instead of the period line (Sitaram, Nov 2026). Only words that came up
    // after this GO count, so a message left from an earlier range does not.
    const emptyBefore = ledgerSaysNoRecords(document.body && document.body.innerText);
    go.click();

    // The page prints "…details from DD/MM/YYYY To DD/MM/YYYY" — wait for OUR range.
    const shown = () => {
      const m = (document.body.innerText || '').replace(/\s+/g, ' ').match(/from\s+(\d{2}\/\d{2}\/\d{4})\s+to\s+(\d{2}\/\d{2}\/\d{4})/i);
      return m ? { from: m[1], to: m[2] } : null;
    };
    const t0 = Date.now();
    while (Date.now() - t0 < 20000) {
      const s = shown();
      if (s && s.from === from && s.to === to) return { ok: true, from, to };
      if (!emptyBefore && Date.now() - t0 > 1500 && ledgerSaysNoRecords(document.body && document.body.innerText)) {
        return { ok: true, empty: true, from, to };
      }
      await sleep(400);
    }
    const s = shown();
    // 0.21.10: the words were there before this GO (an empty range read just
    // before) and, 20 seconds on, are still the page's only answer: this range
    // is empty too.
    if (!s && emptyBefore && ledgerSaysNoRecords(document.body && document.body.innerText)) return { ok: true, empty: true, from, to };
    return { ok: false, from, to, why: s ? ('page is still showing ' + s.from + ' – ' + s.to) : 'the page never confirmed the period' };
  }

  // GST date fields are datepicker inputs and are often readonly, so a plain value
  // assignment is ignored by AngularJS. Drop readonly, use the NATIVE value setter
  // (bypasses the framework's cached value), and fire the full event set including
  // keyup, which the portal's datepicker listens to.
  function setDateInput(el, value) {
    const wasReadonly = el.hasAttribute('readonly');
    if (wasReadonly) el.removeAttribute('readonly');
    try { el.focus(); } catch (e) { /* noop */ }
    const desc = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
    if (desc && desc.set) desc.set.call(el, value); else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    try { el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: '0' })); } catch (e) { /* noop */ }
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    if (wasReadonly) el.setAttribute('readonly', 'readonly');
  }

  // Read the ledger's "Opening Balance" or "Closing Balance" row for the loaded period.
  //
  // CRITICAL: only DATA rows are considered. The reversal ledger's HEADER cell reads
  // "Closing Balance (₹) (Opening Balance + Reversal (4B(2)) - Reclaimed (4D(1)))", so a
  // naive text match hit the header — which has no numbers — and silently returned all
  // zeros. That was the "everything comes through as 0" bug.
  async function readLedgerBalance(which, timeout = 25000) {
    const re = which === 'closing' ? /closing\s*balance/i : /opening\s*balance/i;
    const clean = (el) => (el.textContent || '').replace(/[,\s₹]/g, '');
    // The portal prints "-" for a nil figure, so a dash is NOT a number.
    const isNum = (raw) => raw !== '' && raw !== '-' && Number.isFinite(Number(raw));
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      for (const table of $$('table')) {
        const dataRows = [...table.querySelectorAll('tr')].filter(
          (tr) => !tr.closest('thead') && tr.querySelectorAll('th').length === 0 && tr.querySelectorAll('td').length > 0
        );
        const row = dataRows.find((tr) => re.test(tr.textContent || ''));
        if (!row) continue;

        const tds = [...row.children];
        const vals = [];
        for (let i = tds.length - 1; i >= 0 && vals.length < 6; i--) {
          const raw = clean(tds[i]);
          if (!isNum(raw)) { if (vals.length) break; else continue; } // skip trailing blanks
          vals.unshift(Number(raw));
        }

        if (vals.length < 4) {
          // Row rendered but every figure is "-"/blank => a genuine NIL opening balance
          // (common, e.g. a client with no carried-forward credit). Record zeros rather
          // than reporting a failure.
          if (!tds.some((td) => isNum(clean(td)))) return { igst: 0, cgst: 0, sgst: 0, cess: 0, raw: tds.map((td) => (td.textContent || '').trim()) };
          continue;
        }

        let group = vals.slice(-4);
        if (vals.length >= 5) {
          const last = vals[vals.length - 1];
          const four = vals.slice(-5, -1);
          const sum = four.reduce((a, b) => a + b, 0);
          if (Math.abs(sum - last) < 1) group = four; // trailing Total column detected
        }
        return { igst: group[0], cgst: group[1], sgst: group[2], cess: group[3], raw: tds.map((td) => (td.textContent || '').trim()) };
      }
      await sleep(500);
    }
    return null;
  }

  // NOTE: a function declaration (hoisted) — as a `const` arrow it sat in the temporal
  // dead zone and threw "Cannot access 'inr' before initialization" when a handler ran.
  function inr(n) {
    return Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  }

  // Read EVERY data row of the loaded credit-ledger table (not just the Opening
  // Balance row), so a Pull can capture the ITC utilised and DRC-03 / other
  // debits the same way the manual CSV upload does. A month's return set-off is
  // DATED in the following month (e.g. the May return debits post on 20-Jun), so
  // the reco month's date range already contains M-1's Debit rows. Returns
  // [{ isDebit, text, igst, cgst, sgst }] for each Credit/Debit data row.
  function readLedgerRows() {
    const clean = (el) => (el.textContent || '').replace(/[,\s₹]/g, '');
    const isNum = (raw) => raw !== '' && raw !== '-' && /^-?\d+(\.\d+)?$/.test(raw);
    for (const table of $$('table')) {
      const dataRows = [...table.querySelectorAll('tr')].filter(
        (tr) => !tr.closest('thead') && tr.querySelectorAll('th').length === 0 && tr.querySelectorAll('td').length > 0
      );
      // The ledger grid is the one whose rows carry a Debit/Credit transaction type.
      if (!dataRows.some((tr) => /\b(debit|credit)\b/i.test(tr.textContent || ''))) continue;
      const out = [];
      out.unread = 0; // 0.21.13: entry rows whose figures could not be read
      for (const tr of dataRows) {
        const text = tr.textContent || '';
        if (/opening\s*balance|closing\s*balance/i.test(text)) continue;
        const isDebit = /\bdebit\b/i.test(text);
        if (!isDebit && !/\bcredit\b/i.test(text)) continue;
        // The transaction amounts and running balance are the TRAILING contiguous
        // run of numeric cells: [amount block | balance block]. The leading S.No is
        // a separate numeric run and is cut off by the non-numeric gap before it.
        const tds = [...tr.children];
        const run = [];
        for (let i = tds.length - 1; i >= 0; i--) {
          const raw = clean(tds[i]);
          if (isNum(raw)) run.unshift(Number(raw));
          else if (raw === '-') run.unshift(0); // 0.21.13: a dash is a nil head, not the end of the figures
          else if (run.length) break;
        }
        while (run.length && run.length % 2 !== 0 && clean(tds[tds.length - 1]) === '-') run.pop(); // a dash after the figures
        if (run.length < 6 || run.length % 2 !== 0) { out.unread += 1; continue; } // need equal amount + balance blocks
        const amt = run.slice(0, run.length / 2); // [IGST, CGST, SGST, Cess, (Total)]
        const balBlock = run.slice(run.length / 2);
        const balance = balBlock.length >= 5 ? balBlock[4] : balBlock.reduce((a, x) => a + x, 0);
        // 0.18.7: the row's own date and Tax Period ("Sep-26"), so a return's
        // set-off is found by the period it pays, not by the day it was filed.
        const cells = tds.map((td) => (td.textContent || '').trim());
        const date = cells.find((c) => /^\d{2}\/\d{2}\/\d{4}$/.test(c)) || null;
        const taxPeriod = cells.find((c) => /^[A-Za-z]{3}-\d{2}$/.test(c)) || null;
        const ref = cells.find((c) => /^[A-Z]{2}\d{6,}[A-Z0-9]*$/.test(c)) || null;
        out.push({ isDebit, text, igst: amt[0] || 0, cgst: amt[1] || 0, sgst: amt[2] || 0, cess: amt[3] || 0, balance, date, taxPeriod, ref });
      }
      return out;
    }
    return [];
  }

  // Classify the scraped rows into ITC utilised (the "Other than reverse charge"
  // return set-off Debit) and DRC-03 / other debits (any other Debit that isn't a
  // reverse-charge set-off) — mirrors the app's CSV-upload detection. 0.16.0:
  // with ledger rows read and no return set-off Debit among them, `utilised`
  // is 0 (the portal's figure: nothing was set off from the credit ledger);
  // it is null only when no ledger row was read at all.
  function classifyLedgerRows(rows, period) {
    // 0.18.7: with the reco's month known, ITC utilised is the set-off debit
    // of the PREVIOUS month's return, found by its Tax Period whatever its date
    // (a return filed late, or in the same month, posts its set-off in another
    // month: Sunrise Rental's Aug-26 set-off dated 30/10, Sep-26's 04/11), and
    // DRC-03 / other debits are the ones dated in the reco's own month. A row
    // without a Tax Period or date falls back to the old rule (in the range).
    const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    let prevLabel = null, inMonth = () => true;
    if (period) {
      const [mm, yyyy] = String(period).split('/').map((n) => parseInt(n, 10));
      const pm = mm === 1 ? 12 : mm - 1, py = mm === 1 ? yyyy - 1 : yyyy;
      prevLabel = (M[pm - 1] + '-' + String(py).slice(-2)).toLowerCase();
      const tail = '/' + String(mm).padStart(2, '0') + '/' + yyyy;
      inMonth = (r) => !r.date || r.date.endsWith(tail);
    }
    let utilised = { igst: 0, cgst: 0, sgst: 0 }, sawReturnDebit = false;
    const drc = { igst: 0, cgst: 0, sgst: 0 };
    for (const r of rows) {
      if (!r.isDebit) continue;
      if (/other than reverse charge/i.test(r.text)) {
        const forPrev = prevLabel && r.taxPeriod ? r.taxPeriod.toLowerCase() === prevLabel : inMonth(r);
        if (!forPrev) continue;
        sawReturnDebit = true;
        utilised.igst += r.igst; utilised.cgst += r.cgst; utilised.sgst += r.sgst;
      } else if (!/reverse charge/i.test(r.text)) {
        if (!inMonth(r)) continue;
        drc.igst += r.igst; drc.cgst += r.cgst; drc.sgst += r.sgst;
      }
    }
    if (!sawReturnDebit && !(rows && rows.length)) utilised = null;
    return { utilised, drc };
  }

  // 0.18.7: every page of the ledger grid, not only the first (the portal
  // pages it; a month with more entries lost the rest). Next pages are opened
  // by the pager's numbered links; each row is kept once.
  async function readAllLedgerRows() {
    const seen = new Set();
    const all = [];
    const keyOf = (r) => [r.date, r.ref, r.taxPeriod, r.text.replace(/\s+/g, ' ').trim(), r.igst, r.cgst, r.sgst, r.cess, r.balance].join('|');
    let unread = 0;
    const take = (rows) => { unread += rows.unread || 0; for (const r of rows) { const k = keyOf(r); if (!seen.has(k)) { seen.add(k); all.push(r); } } };
    const pagerLink = (n) => $$('ul.pagination a, .pagination a').find((a) => (a.textContent || '').trim() === String(n));
    take(readLedgerRows());
    for (let page = 2; page <= 40; page++) {
      const link = pagerLink(page);
      if (!link) break;
      const before = JSON.stringify(readLedgerRows().slice(0, 2));
      link.click();
      const t0 = Date.now();
      while (Date.now() - t0 < 10000 && JSON.stringify(readLedgerRows().slice(0, 2)) === before) await sleep(250);
      if (JSON.stringify(readLedgerRows().slice(0, 2)) === before) break; // the page did not turn
      take(readLedgerRows());
    }
    const first = pagerLink(1);
    if (first) { first.click(); await sleep(400); }
    all.unread = unread;
    return all;
  }

  // 0.21.13: the credit ledger's rows as they are saved, and the save itself.
  // Returns '' or why nothing was saved (the rows held then stay).
  async function saveCreditLedgerRows(job, cur, rows, unread) {
    if (unread) {
      const why = unread + ' ledger row(s) could not be read (their figures were not in the usual columns)';
      await notePullFailure(job, cur, 'credit_ledger', job.period, why);
      return why;
    }
    return savePullRows(job, cur, 'credit_ledger', job.period, () => GSTKdb.replaceCreditLedgerTxns(cur.clientId, job.period, rows.map((r) => ({
      client_id: cur.clientId, period_month: job.period,
      is_debit: r.isDebit, description: r.text, igst: r.igst, cgst: r.cgst, sgst: r.sgst, cess: r.cess || 0,
      entry_date: r.date ? ddmmyyyyToIso(r.date) : null, reference_no: r.ref || null, balance: r.balance == null ? null : r.balance,
    }))));
  }

  // 0.21.13: a pull that brought nothing, or could not be saved, is written to
  // gst_pull_status and fails the job; the rows held are never touched. A
  // database without that table keeps its rows all the same.
  async function notePullFailure(job, cur, area, period, reason) {
    const why = String(reason || 'unknown error').slice(0, 500);
    if (job) job.pqFail = area.replace(/_/g, ' ') + (period && period !== 'all' ? ' ' + period : '') + ': ' + why;
    try { await GSTKdb.recordPullFailure(area, cur.clientId, period, why); } catch (e) { /* a note only: nothing was overwritten */ }
  }
  // ── 0.21.13: whose login is it now? ──
  // The portal keeps one login per browser. Another client logged in, in this
  // browser, while a pull runs makes the portal answer with that client's
  // figures (18, 21 and 25 Dec 2026: four clients were saved with another's
  // returns). So the login is read from the portal at the moment of each save.
  // The GSTIN inside figures is proof by itself; a GSTR-2A, a ledger or a file
  // read in sections names none, and is asked for by a call that does.
  function gstinInside(patchObj) {
    for (const o of [patchObj && patchObj.summary, patchObj && patchObj.full_json]) {
      const g = String((o && (o.gstin || (o.data && o.data.gstin))) || '').trim().toUpperCase();
      if (/^[0-9]{2}[0-9A-Z]{13}$/.test(g)) return g;
    }
    return '';
  }
  async function sessionGstinNow() {
    if (/(^|\.)services\.gst\.gov\.in$/.test(location.hostname)) return readSessionGstin();
    if (/(^|\.)return\.gst\.gov\.in$/.test(location.hostname)) {
      // The GSTR-3B summary carries the GSTIN of the login: the last months, until one answers.
      const d = new Date();
      for (let back = 1; back <= 4; back++) {
        const m = new Date(d.getFullYear(), d.getMonth() - back, 1);
        try {
          const r = await withTimeout(fetch('https://return.gst.gov.in/returns/auth/api/gstr3b/summary?rtn_prd=' + String(m.getMonth() + 1).padStart(2, '0') + m.getFullYear(), { credentials: 'include' }), 10000, 'gstr3b/summary');
          const j = r && r.ok ? await r.json() : null;
          const g = String((j && j.data && j.data.gstin) || '').trim().toUpperCase();
          if (/^[0-9]{2}[0-9A-Z]{13}$/.test(g)) return g;
        } catch (e) { /* the next month */ }
      }
    }
    return headerGstin();
  }
  // '' when the login is this client's (or cannot be told), else why nothing
  // may be saved; the job then ends for this client (advance).
  async function otherLogin(job, cur, patchObj, ask) {
    const expected = String((cur.creds && cur.creds.gstin) || '').trim().toUpperCase();
    if (!/^[0-9]{2}[0-9A-Z]{13}$/.test(expected)) return '';
    const inside = patchObj ? gstinInside(patchObj) : '';
    const found = inside && inside !== expected ? inside : ask ? await sessionGstinNow() : inside;
    if (!found || found === expected) return '';
    const why = 'the GST portal is logged in as ' + found + ', not ' + expected + ': another client was logged in, in this browser, while the pull ran. Nothing of it was saved for this client; pull again.';
    if (job) { job.otherLogin = why; job.pqFail = why; }
    return why;
  }
  // Runs a save. '' when saved, else what the database said (noted as above).
  async function savePullRows(job, cur, area, period, save) {
    const other = await otherLogin(job, cur, null, true);
    if (other) { await notePullFailure(job, cur, area, period, other); return other; }
    try { await save(); return ''; } catch (e) {
      const why = 'read, but not saved: ' + ((e && e.message) || 'unknown error');
      await notePullFailure(job, cur, area, period, why);
      return why;
    }
  }
  // The same for a gst_filed_returns row: '' when saved, else the reason, and the job fails.
  async function saveFiledReturn(job, cur, returnType, patchObj) {
    const figures = patchObj && (patchObj.summary || patchObj.full_json);
    const other = figures ? await otherLogin(job, cur, patchObj, returnType === 'GSTR2A' || returnType === 'GSTR1') : '';
    if (other) {
      try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, returnType, { status: ('PULL FAILED: ' + other).slice(0, 500), updated_at: new Date().toISOString() }); } catch (e) { /* the job says it */ }
      return other;
    }
    try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, returnType, patchObj); return ''; } catch (e) {
      const why = (e && e.message) || 'unknown error';
      if (job) job.pqFail = returnType + ' ' + job.period + ': read, but not saved: ' + why;
      return why;
    }
  }
  // What the portal's JSON answer says went wrong, in its own words ('' when it says nothing).
  function portalWords(j) {
    if (!j || typeof j !== 'object') return '';
    const e = j.error || j.errors || null;
    const parts = [e && typeof e === 'object' ? [e.errorCode || e.error_cd || e.code, e.detailMessage || e.detail_message || e.message || e.desc].filter(Boolean).join(' ') : e,
      j.message, j.msg, j.errorMessage, j.errorMsg, j.status_desc].filter((x) => typeof x === 'string' && x.trim());
    const t = parts[0] || (e ? JSON.stringify(e) : '');
    return String(t).replace(/\s+/g, ' ').trim().slice(0, 200);
  }
  function saysNoData(words) {
    return ledgerSaysNoRecords(words) || /\bno\s+(?:\w+\s+)?(?:records?|data|transactions?|invoices?|documents?|details?|challans?)\b|\bnot\s+found\b/i.test(String(words || ''));
  }
  // The transaction list of a ledger / statement answer. An answer without one
  // is an empty list only when the portal says there is nothing; anything else
  // (an error in a 200 answer, a shape not known) throws, so it is never saved
  // as an empty ledger.
  function transactionsOf(json, api) {
    const root = json && Array.isArray(json.tr) ? json : json && json.data && typeof json.data === 'object' ? json.data : json;
    if (root && Array.isArray(root.tr)) return root.tr;
    const words = portalWords(json);
    if (words && saysNoData(words)) return [];
    const keys = json && typeof json === 'object' ? Object.keys(json).slice(0, 12).join(', ') : typeof json;
    throw new Error(words ? 'the portal answered: ' + words : 'no transaction list in the answer of ' + api + ' (it holds: ' + (keys || 'nothing') + ')');
  }

  // 0.16.0: whether the ledger page says the range has nothing in it ("No
  // records found" and the like). Asked only after the month loaded and no
  // balance row came in 25 seconds, so a page that is still drawing is not
  // read as empty; without such words nothing is saved.
  function ledgerSaysNoRecords(text) {
    const t = String(text || '');
    // 0.21.8: also "Record(s) not found" / "Data not available", the portal's
    // other wording for an empty range.
    return /\bno\s+(?:records?|data|transactions?|entries|entry|details?)(?:\s+(?:found|available|to\s+display))?\b/i.test(t)
      || /\b(?:records?(?:\(s\))?|data|transactions?|entries)\s+(?:(?:is|are)\s+)?(?:not\s+found|not\s+available|unavailable)\b/i.test(t);
  }

  // 0.21.8: what the portal page says, for a reco pull that saved nothing: its
  // visible alerts / error lines first, else the start of the page body (at
  // most 600 characters), so the reason reaches the app.
  function ledgerPageMessage() {
    const seen = new Set();
    const msgs = [];
    for (const el of $$('.alert, .err, .error, .text-danger, .help-block, [role="alert"], .modal-body')) {
      if (el.offsetParent === null && !(el.closest && el.closest('.modal.in, .modal.show'))) continue;
      const t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && !seen.has(t)) { seen.add(t); msgs.push(t); }
    }
    const body = ((document.body && document.body.innerText) || '').replace(/\s+/g, ' ').trim();
    const k = body.search(/credit\s+reversal|reversal\s+and\s+re-?claim/i);
    const text = msgs.length ? msgs.join(' | ') : (k >= 0 ? body.slice(k) : body);
    return text.slice(0, 600);
  }

  // 0.21.8: a Suspended Reco pull that saved nothing writes why (the banner's
  // words and the page's) through reco_pull_failed, so the reco page shows it
  // instead of a bare "Not pulled". Only for a pull an app user asked for.
  async function reportRecoPullFailed(job, cur, reco, reason) {
    if (!job || !job.actorId || !cur || !cur.clientId) return;
    try {
      await GSTKdb.recordRecoPullFailed({ reco, clientId: cur.clientId, period: job.period, actorId: job.actorId, reason, page: ledgerPageMessage() });
    } catch (e) { /* a note only: the pull already saved nothing */ }
  }

  async function handleLedger(job, cur, progress) {
    if (!/detailedledger/.test(url)) { location.href = 'https://return.gst.gov.in/returns/auth/ledger/detailedledger'; return; }
    banner('Reading credit-ledger opening balance…' + progress);
    if (!(await waitFor('#sumlg_frdt', 20000))) {
      banner('Ledger form did not load — moving on.' + progress, '#f59e0b');
      await reportRecoPullFailed(job, cur, 'receivable', 'The credit ledger form did not load.');
      await notePullFailure(job, cur, 'credit_ledger', job.period, 'the credit ledger form did not load');
      job.step = 'reversal';
      await setJob(job);
      location.href = 'https://return.gst.gov.in/returns/auth/ledger/revreclaimdetledger';
      return;
    }
    // 0.18.7: from the month's first day to today (at most a year on), so the
    // previous month's return set-off is in range however late it was filed;
    // the opening is still the first day's. If the portal will not take the
    // longer range, the month alone, as before.
    let per;
    {
      const [mm0, yy0] = String(job.period).split('/').map((n) => parseInt(n, 10));
      const monthEnd = new Date(yy0, mm0, 0);
      const cap = new Date(yy0, mm0 - 1 + 12, 0);
      const now = new Date();
      const end = now > monthEnd ? (now < cap ? now : cap) : null;
      const p2 = (n) => String(n).padStart(2, '0');
      per = end ? await loadLedgerPeriod(job.period, p2(end.getDate()) + '/' + p2(end.getMonth() + 1) + '/' + end.getFullYear()) : { ok: false };
      if (!per.ok) per = await loadLedgerPeriod(job.period);
    }
    if (!per.ok) {
      banner('Credit ledger: could not load ' + per.from + ' – ' + per.to + ' (' + per.why + '). Skipped so a wrong period is not saved.', '#dc2626');
      await reportRecoPullFailed(job, cur, 'receivable', 'Could not load ' + per.from + ' to ' + per.to + ': ' + per.why + '.');
      await notePullFailure(job, cur, 'credit_ledger', job.period, 'could not load ' + per.from + ' to ' + per.to + ' (' + per.why + ')');
      await sleep(2000);
      job.step = 'reversal';
      await setJob(job);
      location.href = 'https://return.gst.gov.in/returns/auth/ledger/revreclaimdetledger';
      return;
    }
    // 0.16.0: the GSTR-3B push gate trusts this pull, so the page must be this
    // client's before anything is read or saved: the header's GSTIN, as the
    // push checks it. Another client's: the job stops, nothing saved.
    if (await headerShowsOther(job, cur, progress, true)) return;
    // GST Receivable Reco keeps the OPENING balance: its own closing is computed as
    // Opening + Net ITC available - ITC utilised, so this must be the start-of-period
    // figure or that formula double-counts.
    const bal = await readLedgerBalance('opening');
    // Also scrape the Debit rows to capture ITC utilised + DRC-03 (the month's
    // return set-off posts in the following month, so it's already in this range).
    const ledgerRows = await readAllLedgerRows();
    const { utilised, drc } = classifyLedgerRows(ledgerRows, job.period);
    // The Credit Ledger report keeps the month's own rows.
    const monthTail = '/' + String(job.period).split('/')[0].padStart(2, '0') + '/' + String(job.period).split('/')[1];
    const monthRows = ledgerRows.filter((r) => !r.date || r.date.endsWith(monthTail));
    // Persist every row (not just the utilised/DRC-03 totals above) for the
    // "Credit Ledger" full-detail report. A failure here must not block the
    // GST Receivable Reco write below, but it is said (0.21.13).
    const txnProblem = await saveCreditLedgerRows(job, cur, monthRows, ledgerRows.unread);
    debugPanel([
      'STEP: Electronic Credit ledger  (' + location.pathname + ')',
      'requested period : ' + per.from + ' – ' + per.to,
      'page is showing  : ' + (shownPeriod() || '(none)'),
      'OPENING row cells: ' + (bal && bal.raw ? JSON.stringify(bal.raw) : '(NO Opening Balance data row found)'),
      'parsed opening   : IGST=' + (bal ? bal.igst : '?') + '  CGST=' + (bal ? bal.cgst : '?') + '  SGST=' + (bal ? bal.sgst : '?') + '  Cess=' + (bal ? bal.cess : '?'),
      'ledger rows read : ' + ledgerRows.length + ' (all pages; ' + monthRows.length + ' dated in the month)',
      'ledger rows saved: ' + (txnProblem ? 'NO: ' + txnProblem : monthRows.length),
      'ITC utilised     : ' + (utilised ? ('IGST=' + utilised.igst + '  CGST=' + utilised.cgst + '  SGST=' + utilised.sgst) : '(no ledger rows read: ITC utilised not saved)'),
      'DRC-03 / other   : IGST=' + drc.igst + '  CGST=' + drc.cgst + '  SGST=' + drc.sgst,
      '-> GST Receivable Reco gets Opening + ITC utilised + DRC-03 above.',
    ]);
    if (bal && !job.actorId) {
      // 0.16.0: a pull is saved only under the app user who asked for it
      // (the reco pages' Pull). The popup's full sync has none: it reads but
      // does not save the recos.
      banner('Credit ledger read, but not saved: this sync has no app user. Use Pull on the GST Receivable Reco page. Now the reversal ledger…' + progress, '#f59e0b');
      await sleep(2500);
    } else if (bal) {
      // 0.16.0: saved through reco_record_pull (the database stamps when and
      // who asked; a direct table write is refused from 06/2026).
      try {
        await GSTKdb.recordRecoPull({
          reco: 'receivable', clientId: cur.clientId, period: job.period, actorId: job.actorId,
          opening: { igst: bal.igst, cgst: bal.cgst, sgst: bal.sgst },
          utilised: utilised ? { igst: utilised.igst, cgst: utilised.cgst, sgst: utilised.sgst } : null,
          drc: { igst: drc.igst, cgst: drc.cgst, sgst: drc.sgst },
        });
        // Echo the figures so they can be checked against the portal at a glance.
        const utilNote = utilised ? (' · utilised CGST ' + inr(utilised.cgst)) : '';
        const drcNote = (drc.cgst || drc.sgst || drc.igst) ? (' · DRC-03 CGST ' + inr(drc.cgst)) : '';
        banner('Credit ledger → opening CGST ' + inr(bal.cgst) + utilNote + drcNote + ' — saved. Now the reversal ledger…' + progress, '#16a34a');
      } catch (e) {
        banner('Credit ledger read, but NOT saved: ' + ((e && e.message) || 'unknown error') + '. Now the reversal ledger…' + progress, '#dc2626');
        await reportRecoPullFailed(job, cur, 'receivable', 'Read, but the save was refused: ' + ((e && e.message) || 'unknown error') + '.');
        await sleep(2500);
      }
      await sleep(1200);
    } else {
      banner('No credit-ledger opening row — now the reversal ledger…' + progress, '#f59e0b');
      await reportRecoPullFailed(job, cur, 'receivable', 'No Opening Balance row on the credit ledger for ' + per.from + ' to ' + per.to + '.');
    }
    job.step = 'reversal';
    await setJob(job);
    location.href = 'https://return.gst.gov.in/returns/auth/ledger/revreclaimdetledger';
  }

  // ITC-reversal (Electronic Credit Reversal & Re-claimed Statement) opening ->
  // Suspended Reco. Same date form as the credit ledger; the "Opening Balance" row's
  // last 4 cells are the balance group [IGST, CGST, SGST, Cess] (no Total column).
  async function handleReversal(job, cur, progress) {
    if (!/revreclaimdetledger/.test(url)) { location.href = 'https://return.gst.gov.in/returns/auth/ledger/revreclaimdetledger'; return; }
    banner('Reading ITC-reversal ledger opening…' + progress);
    if (!(await waitFor('input', 20000))) {
      banner('Reversal ledger form did not load — moving on.' + progress, '#f59e0b');
      await reportRecoPullFailed(job, cur, 'suspended', 'The reversal ledger form did not load.');
      await chainOrStop(job, 'ledgers', proceedToLiabilityLedger);
      return;
    }
    const per = await loadLedgerPeriod(job.period);
    if (!per.ok) {
      debugPanel([
        'STEP: ITC-Reversal ledger  (' + location.pathname + ')',
        'requested period : ' + per.from + ' – ' + per.to,
        'page is showing  : ' + (shownPeriod() || '(no "from … To …" text found)'),
        'FAILED because   : ' + per.why,
        'Nothing was saved (so a wrong period cannot overwrite your figures).',
      ]);
      banner('Reversal ledger: could not load ' + per.from + ' – ' + per.to + ' (' + per.why + '). Nothing saved — see the diagnostic box.', '#dc2626');
      await reportRecoPullFailed(job, cur, 'suspended', 'Could not load ' + per.from + ' to ' + per.to + ': ' + per.why + '.');
      await sleep(4000);
      await chainOrStop(job, 'ledgers', proceedToLiabilityLedger);
      return;
    }
    // 0.16.0: this client's page only (see handleLedger).
    if (await headerShowsOther(job, cur, progress, true)) return;
    // Suspended Reco takes the CLOSING balance of the month's range (the balance
    // after the previous month's return was filed) — confirmed by the user.
    // 0.21.10: the month said "No Data found" (no movement in it). A balance
    // carried from before would not show, so the 12 months up to this month's
    // end are read: their closing is this month's closing. Only when they are
    // empty too is the month saved as nil.
    let bal = null;
    let wide = null;
    if (per.empty) {
      const [mmW, yyW] = String(job.period).split('/').map((n) => parseInt(n, 10));
      const startW = new Date(yyW, mmW - 12, 1);
      const fromW = '01/' + String(startW.getMonth() + 1).padStart(2, '0') + '/' + startW.getFullYear();
      banner('Reversal ledger: no data for the month — checking the 12 months before for a carried balance…' + progress);
      wide = await loadLedgerPeriod(job.period, null, fromW);
      if (wide.ok && !wide.empty) bal = await readLedgerBalance('closing');
    } else {
      bal = await readLedgerBalance('closing');
    }
    // 0.16.0: the month loaded (per.ok) but has no balance row. When the page
    // says there is nothing for the range, that is the portal's answer for a
    // client with no reversals (Nil returns): saved as a pull of 0, marked so.
    // 0.21.10: with a "No Data found" month, only when the 12 months up to it
    // are empty too (a wider range that did not load saves nothing).
    const noRows = !bal && (per.empty
      ? !!(wide && wide.ok && (wide.empty || ledgerSaysNoRecords(document.body && document.body.innerText)))
      : ledgerSaysNoRecords(document.body && document.body.innerText));
    debugPanel([
      'STEP: ITC-Reversal ledger  (' + location.pathname + ')',
      'requested period : ' + per.from + ' – ' + per.to + (per.empty ? '  (portal: no data for the month)' : ''),
      'wider range      : ' + (wide ? (wide.from + ' – ' + wide.to + (wide.ok ? (wide.empty ? '  (no data either)' : '  (loaded)') : '  (did not load: ' + wide.why + ')')) : '(not needed)'),
      'page is showing  : ' + (shownPeriod() || '(none)'),
      'CLOSING row cells: ' + (bal && bal.raw ? JSON.stringify(bal.raw) : noRows ? '(no balance row: the portal says there are no records for the month)' : '(NO Closing Balance data row found)'),
      'parsed           : IGST=' + (bal ? bal.igst : '?') + '  CGST=' + (bal ? bal.cgst : '?') + '  SGST=' + (bal ? bal.sgst : '?') + '  Cess=' + (bal ? bal.cess : '?'),
      '-> Suspended Reco gets CGST/SGST/IGST above.',
    ]);
    if ((bal || noRows) && !job.actorId) {
      // 0.16.0: saved only under the app user who asked (see handleLedger).
      banner('Reversal ledger read, but not saved: this sync has no app user. Use Pull on the Suspended Reco page.' + progress, '#f59e0b');
      await sleep(2500);
    } else if (bal || noRows) {
      // 0.16.0: saved through reco_record_pull, as the credit ledger above.
      try {
        await GSTKdb.recordRecoPull({
          reco: 'suspended', clientId: cur.clientId, period: job.period, actorId: job.actorId,
          opening: bal ? { igst: bal.igst, cgst: bal.cgst, sgst: bal.sgst } : null, noRows: !bal,
        });
        banner(bal
          ? 'Reversal ledger → IGST ' + inr(bal.igst) + ' · CGST ' + inr(bal.cgst) + ' · SGST ' + inr(bal.sgst) + ' — saved.' + progress
          : 'Reversal ledger → no balance on the portal for the month — saved as 0.' + progress, '#16a34a');
      } catch (e) {
        banner('Reversal ledger read, but NOT saved: ' + ((e && e.message) || 'unknown error') + '.' + progress, '#dc2626');
        await reportRecoPullFailed(job, cur, 'suspended', 'Read, but the save was refused: ' + ((e && e.message) || 'unknown error') + '.');
        await sleep(2500);
      }
      await sleep(1500);
    } else {
      banner('No reversal balance row found, and the portal did not say the month is empty: nothing saved.' + progress, '#f59e0b');
      await reportRecoPullFailed(job, cur, 'suspended', per.empty
        ? 'The portal has no data for ' + per.from + ' to ' + per.to + ', and the 12 months before could not be checked for a carried balance' + (wide && !wide.ok ? ' (' + wide.why + ')' : '') + '.'
        : 'No Closing Balance row on the reversal ledger for ' + per.from + ' to ' + per.to + ', and the page did not say the month is empty.');
      await sleep(2500);
    }
    // mode 'ledgers' (the reco pages' own Pull button) stops right here —
    // credit ledger + reversal ledger is exactly what it's for. No mode
    // (the true comprehensive sync) falls through to Liability/Cash Ledger,
    // Notices, Refunds, DRC-03, ... as before.
    await chainOrStop(job, 'ledgers', proceedToLiabilityLedger);
  }

  // A standalone Reports Hub "Pull" (job.mode one of the 7 section modes
  // below) must stop right after its own section instead of continuing the
  // full ledger->reversal->...->challans chain that GST Receivable Reco's
  // "Pull" runs. Every handler below calls this instead of calling its
  // proceedToNext function directly (on every exit path — success, skip, AND
  // failure — since a standalone DRC-03 pull that hit a portal error still
  // has no business going on to pull Taxpayer Profile). When job.mode isn't
  // this step's own mode (the full-chain case, where job.mode is undefined),
  // it behaves exactly as before: call proceedFn to continue the chain.
  // myMode may also be an array of modes that should all stop here — used by
  // the Notices/Refunds/DRC-03 bundle ('notices_bundle'), which needs to
  // fall through notices->refunds normally but then stop after DRC-03
  // instead of continuing into Taxpayer Profile and the rest of the full
  // chain.
  async function chainOrStop(job, myMode, proceedFn) {
    const stopModes = Array.isArray(myMode) ? myMode : [myMode];
    if (stopModes.includes(job.mode)) { await advance(job); return; }
    await proceedFn(job);
  }

  async function proceedToLiabilityLedger(job) {
    job.step = 'liabilityledger';
    await setJob(job);
    location.href = 'https://return.gst.gov.in/returns/auth/ledger/taxdetailedledger';
  }

  // Electronic Liability Register (Part-I, return-related liabilities) -> the
  // "Liability Ledger" report. The page (taxdetailedledger) is Angular over a
  // plain JSON API (retdtl) — confirmed live via DevTools network tab — so this
  // reads that API directly rather than scraping the rendered table, the way
  // the credit/reversal ledgers above have to (those pages have no such API).
  async function handleLiabilityLedger(job, cur, progress) {
    if (!/taxdetailedledger/.test(url)) { location.href = 'https://return.gst.gov.in/returns/auth/ledger/taxdetailedledger'; return; }
    banner('Reading Electronic Liability Register…' + progress);
    const [mm, yyyy] = String(job.period).split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) { banner('Bad period for Liability Register — skipped.' + progress, '#f59e0b'); await chainOrStop(job, 'liabilityledger', proceedToCashLedger); return; }
    const mmyyyy = String(mm).padStart(2, '0') + yyyy;
    let rows = [];
    try {
      const r = await fetch('https://return.gst.gov.in/returns/auth/api/retdtl?fdate=' + mmyyyy + '&to_dt=' + mmyyyy + '&gstin=' + encodeURIComponent(cur.creds.gstin || ''), { credentials: 'include' });
      if (!r.ok) throw new Error('HTTP ' + r.status + ' from retdtl');
      const j = await r.json();
      rows = parseLedgerTxns(j, 'dt', 'retdtl').map((row) => Object.assign({ client_id: cur.clientId, period_month: job.period }, row));
    } catch (e) {
      debugPanel(['STEP: Electronic Liability Register  (' + location.pathname + ')', 'fetch failed: ' + (e && e.message)]);
      banner('Liability Register: could not read the portal API (' + (e && e.message) + ') — skipped.' + progress, '#dc2626');
      await notePullFailure(job, cur, 'liability_ledger', job.period, (e && e.message) || 'unknown error');
      await sleep(1500);
      await chainOrStop(job, 'liabilityledger', proceedToCashLedger);
      return;
    }
    const unsaved = await savePullRows(job, cur, 'liability_ledger', job.period, () => GSTKdb.replaceLiabilityLedgerEntries(cur.clientId, job.period, rows));
    debugPanel([
      'STEP: Electronic Liability Register  (' + location.pathname + ')',
      'period            : ' + job.period + '  (fdate=to_dt=' + mmyyyy + ')',
      'rows read         : ' + rows.length,
    ]);
    banner(unsaved ? 'Liability Register: ' + unsaved + '. The entries held earlier stay. Now the cash ledger…' + progress : 'Liability Register → ' + rows.length + ' entries saved. Now the cash ledger…' + progress, unsaved ? '#dc2626' : '#16a34a');
    await sleep(1000);
    await chainOrStop(job, 'liabilityledger', proceedToCashLedger);
  }

  async function proceedToCashLedger(job) {
    job.step = 'cashledger';
    await setJob(job);
    location.href = 'https://payment.gst.gov.in/payment/auth/ledger/detailedledger';
  }

  // Electronic Cash Ledger -> the "Cash Ledger" report. Same JSON-API approach
  // as the Liability Register, on payment.gst.gov.in's own API (cashdetls). A
  // NEW domain crossing for this extension's automation (everything else stays
  // on return.gst.gov.in) — the shared *.gst.gov.in session cookie carries
  // over, matching how the portal's own "Check Cash Balance" quick link works.
  async function handleCashLedger(job, cur, progress) {
    if (!/payment\.gst\.gov\.in/.test(location.hostname) || !/detailedledger/.test(url)) {
      location.href = 'https://payment.gst.gov.in/payment/auth/ledger/detailedledger';
      return;
    }
    banner('Reading Electronic Cash Ledger…' + progress);
    const [mm, yyyy] = String(job.period).split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) { banner('Bad period for Cash Ledger — skipped.' + progress, '#f59e0b'); await chainOrStop(job, 'cashledger', proceedToNotices); return; }
    const lastDay = new Date(yyyy, mm, 0).getDate();
    const p2 = (n) => String(n).padStart(2, '0');
    const from = '01/' + p2(mm) + '/' + yyyy;
    const to = p2(lastDay) + '/' + p2(mm) + '/' + yyyy;
    let rows = [];
    try {
      const r = await fetch('https://payment.gst.gov.in/payment/auth/api/cashdetls?fdate=' + from + '&tdate=' + to, { credentials: 'include' });
      if (!r.ok) throw new Error('HTTP ' + r.status + ' from cashdetls');
      const j = await r.json();
      rows = parseLedgerTxns(j, 'dpt_dt', 'cashdetls').map((row) => Object.assign({ client_id: cur.clientId, period_month: job.period }, row));
    } catch (e) {
      debugPanel(['STEP: Electronic Cash Ledger  (' + location.pathname + ')', 'fetch failed: ' + (e && e.message)]);
      banner('Cash Ledger: could not read the portal API (' + (e && e.message) + ') — skipped.' + progress, '#dc2626');
      await notePullFailure(job, cur, 'cash_ledger', job.period, (e && e.message) || 'unknown error');
      await sleep(1500);
      await chainOrStop(job, 'cashledger', proceedToNotices);
      return;
    }
    const unsaved = await savePullRows(job, cur, 'cash_ledger', job.period, () => GSTKdb.replaceCashLedgerEntries(cur.clientId, job.period, rows));
    debugPanel([
      'STEP: Electronic Cash Ledger  (' + location.pathname + ')',
      'period            : ' + from + ' – ' + to,
      'rows read         : ' + rows.length,
    ]);
    banner(unsaved ? 'Cash Ledger: ' + unsaved + '. The entries held earlier stay. Now Notices & Orders…' + progress : 'Cash Ledger → ' + rows.length + ' entries saved. Now Notices & Orders…' + progress, unsaved ? '#dc2626' : '#16a34a');
    await sleep(1000);
    await chainOrStop(job, 'cashledger', proceedToNotices);
  }

  // Standalone Credit Ledger (Transaction Detail) pull — same detailedledger
  // page and readLedgerRows() scrape handleLedger already uses for GST
  // Receivable Reco, but stops after saving instead of chaining into the
  // reversal/reco chain. Carved out so the Reports Hub can offer a one-click
  // Pull on this report directly, the way Liability/Cash Ledger already do,
  // instead of only being reachable via GST Receivable Reco's full pull.
  async function handleCreditLedgerTxnOnly(job, cur, progress) {
    if (!/return\.gst\.gov\.in/.test(location.hostname) || !/detailedledger/.test(url)) {
      location.href = 'https://return.gst.gov.in/returns/auth/ledger/detailedledger';
      return;
    }
    banner('Reading Credit Ledger (transaction detail)…' + progress);
    if (!(await waitFor('#sumlg_frdt', 20000))) { banner('Ledger form did not load — skipped.' + progress, '#dc2626'); await notePullFailure(job, cur, 'credit_ledger', job.period, 'the ledger form did not load'); await advance(job); return; }
    const per = await loadLedgerPeriod(job.period);
    if (!per.ok) {
      banner('Credit Ledger: could not load ' + per.from + ' – ' + per.to + ' (' + per.why + ') — skipped.' + progress, '#dc2626');
      await notePullFailure(job, cur, 'credit_ledger', job.period, 'could not load ' + per.from + ' to ' + per.to + ' (' + per.why + ')');
      await advance(job);
      return;
    }
    const ledgerRows = await readAllLedgerRows(); // 0.18.7: every page
    const unsaved = await saveCreditLedgerRows(job, cur, ledgerRows, ledgerRows.unread);
    debugPanel([
      'STEP: Credit Ledger (Transaction Detail)  (' + location.pathname + ')',
      'period            : ' + per.from + ' – ' + per.to,
      'rows read         : ' + ledgerRows.length,
    ]);
    banner('Credit Ledger (Transaction Detail) → ' + (unsaved ? unsaved + '. The entries held earlier stay.' : ledgerRows.length + ' entries saved.') + progress, unsaved ? '#dc2626' : '#16a34a');
    await sleep(800);
    await advance(job);
  }

  async function proceedToNotices(job) {
    job.step = 'notices';
    await setJob(job);
    location.href = 'https://services.gst.gov.in/services/auth/notices';
  }

  // View Notices and Orders. Not period-scoped — pulls FULL history every
  // time (the portal itself merged "Additional Notices and Orders" into this
  // single feed: confirmed live, the page shows a banner saying so — so
  // that second report in the Hub has no separate data source anymore).
  // services.gst.gov.in's own JSON API (get/notices), confirmed live via
  // DevTools network tab, same story as the ledger APIs above.
  // Never save one client's portal data under another client's id. The portal
  // session is shared by the whole Chrome profile, so a second tab logged into
  // a different GSTIN would otherwise be read and saved as this client's.
  // Returns a message when the session clearly belongs to someone else;
  // null when it matches or cannot be checked (never blocks on uncertainty).
  async function sessionGstinMismatch(cur) {
    const expected = String((cur.creds && cur.creds.gstin) || '').trim().toUpperCase();
    if (!expected) return null;
    const found = await readSessionGstin();
    if (found && found !== expected) {
      return 'Portal session belongs to ' + found + ', not ' + expected + ' — nothing was saved for this client.';
    }
    return null;
  }
  // The GSTIN of the taxpayer this Chrome's portal session belongs to, from
  // the portal's own profile API (services.gst.gov.in pages only: the call is
  // same-origin there). Null when it cannot be read.
  async function readSessionGstin() {
    try {
      const r = await withTimeout(fetch('https://services.gst.gov.in/services/auth/profile/detail', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}',
      }), 10000, 'profile/detail');
      if (!r.ok) return null;
      const j = await r.json();
      const found = String((j && (j.gstin || j.gstIn || j.gstinId)) || '').trim().toUpperCase();
      return /^[0-9A-Z]{15}$/.test(found) ? found : null;
    } catch (e) { return null; }
  }
  // The GSTIN the portal's page header shows next to the taxpayer's name (every
  // logged-in page, any portal host). Null unless exactly one is shown there.
  function headerGstin() {
    const seen = new Set();
    for (const el of $$('header *, nav *, .navbar *, [class*="header"] *, [class*="Header"] *')) {
      if (el.children && el.children.length) continue;
      const t = String(el.textContent || '').trim().toUpperCase();
      if (/^[0-9]{2}[0-9A-Z]{13}$/.test(t)) seen.add(t);
    }
    return seen.size === 1 ? [...seen][0] : null;
  }

  // ── 0.8.8: never act inside another taxpayer's portal session ────────────
  // The portal keeps one session per Chrome profile. A tab opened for one
  // client could land in another's: a session left open by an earlier job, or
  // a person who picked another client's login saved in Chrome on the form
  // (10 Oct 2026: a MAHIL INFRA push ran in BAPA SITARAM's session). Before
  // anything is done for cur, the session's GSTIN must be cur's.
  //   'ok'      the session is cur's (or a pull whose session cannot be read:
  //             pulls check what they save, as before);
  //   'moving'  this page is leaving (to be checked on services.gst.gov.in, or
  //             logged out so cur logs in afresh);
  //   'stopped' the job ended for this client, with a message.
  // A different GSTIN is logged out and cur logged in again, twice at most. A
  // push whose session cannot be read is stopped: nothing is sent to a return
  // without knowing whose it is.
  async function confirmSessionIdentity(job, cur, progress) {
    const expected = String((cur.creds && cur.creds.gstin) || '').trim().toUpperCase();
    if (!expected) return 'ok';
    const push = !!pushFailer(job);
    let found = null;
    if (/(^|\.)services\.gst\.gov\.in$/.test(location.hostname)) {
      for (let i = 0; i < 3 && !found; i++) {
        found = await readSessionGstin();
        if (!found && i < 2) await sleep(1500);
      }
    } else {
      found = headerGstin();
      if (!found && !job.idCheckHop) {
        job.idCheckHop = true;
        await setJob(job);
        location.href = 'https://services.gst.gov.in/services/auth/fowelcome';
        return 'moving';
      }
    }
    delete job.idCheckHop;
    if (found === expected) { delete job.identityLogouts; return 'ok'; }
    if (!found) {
      if (!push) return 'ok';
      return stopForIdentity(job, cur, progress, 'Could not confirm that the GST portal is logged in as ' + cur.creds.name + ' (' + expected
        + '), so nothing was pushed. Log out of the GST portal in this Chrome and push again.');
    }
    job.identityLogouts = (job.identityLogouts || 0) + 1;
    if (job.identityLogouts > 2) {
      return stopForIdentity(job, cur, progress, 'The GST portal keeps logging in as ' + found + ', not ' + cur.creds.name + ' (' + expected
        + '), so nothing was done for this client. Check the user ID on the portal login form: Chrome may be filling another client\'s saved login. Remove GST logins saved in Chrome (chrome://password-manager) and try again.');
    }
    banner('The GST portal is logged in as ' + found + ', not ' + cur.creds.name + ' (' + expected + '): logging out and logging in as ' + cur.creds.name + '…' + progress, '#d97706');
    try { await GSTKdb.logClientSync(cur.clientId, 'login', 'failed', 'Portal session was ' + found + ', not ' + expected + ': logged out and logged in again.'); } catch (e) { /* diagnostic only */ }
    job.step = 'logout';
    await setJob(job);
    await sleep(1500);
    location.href = 'https://services.gst.gov.in/services/logout';
    return 'moving';
  }
  // 0.8.8: on a returns page, just before a push acts: the header's GSTIN, when
  // it shows one, must be the job's client's (a session can change under a job
  // if someone logs another client in elsewhere in this Chrome). True when the
  // push was stopped. 0.16.0: the reco pulls ask it too (saving true) before
  // they save, because the GSTR-3B push gate trusts what they save.
  async function headerShowsOther(job, cur, progress, saving) {
    const expected = String((cur.creds && cur.creds.gstin) || '').trim().toUpperCase();
    const shown = headerGstin();
    if (!expected || !shown || shown === expected) return false;
    await stopForIdentity(job, cur, progress, 'The GST portal is logged in as ' + shown + ', not ' + cur.creds.name + ' (' + expected
      + (saving
        ? '), so nothing was saved for this client. Someone may have logged another client in, in this Chrome: pull again.'
        : '), so nothing was pushed. Someone may have logged another client in, in this Chrome: push again.'));
    return true;
  }
  async function stopForIdentity(job, cur, progress, message) {
    banner(message + progress, '#dc2626');
    delete job.identityLogouts;
    delete job.idCheckHop;
    // 0.19.5: a year of e-invoice details ends with what it did.
    if (job.mode === 'einvoice_year_pull') { await logLoginFailure(job, cur, message, 'session_mismatch'); await einvYearEnd(job, message); return 'stopped'; }
    await logLoginFailure(job, cur, message, 'session_mismatch');
    const failPush = pushFailer(job);
    if (failPush) { await failPush(job, message); return 'stopped'; }
    // A one-client pull a person started: the banner stays and the job ends.
    if (!job.runner && !job.agent && !bulkJob(job)) { await clearJob(); return 'stopped'; }
    await sleep(2500);
    await skipClient(job);
    return 'stopped';
  }

  // Skip the rest of this client's steps (all periods) and move to the next.
  async function skipClient(job) {
    if (Array.isArray(job.periods) && job.periods.length) job.periodIdx = job.periods.length - 1;
    await advance(job);
  }

  async function handleNotices(job, cur, progress) {
    if (!/\/services\/auth\/notices/.test(url)) { location.href = 'https://services.gst.gov.in/services/auth/notices'; return; }
    const stopHeartbeat = startHeartbeat();
    try {
      await pullNotices(job, cur, progress);
    } finally {
      stopHeartbeat();
    }
    await sleep(1000);
    await chainOrStop(job, 'notices', proceedToRefunds);
  }

  async function pullNotices(job, cur, progress) {
    banner('Checking the portal session…' + progress);
    const mismatch = await sessionGstinMismatch(cur);
    if (mismatch) {
      banner(mismatch + progress, '#dc2626');
      await logSyncAttempt(job, cur, 'failed', mismatch);
      try { await GSTKdb.logStep(job.runId, cur.clientId, 'notices', 'failed', 'session_mismatch', mismatch); } catch (e) { /* ledger is diagnostic */ }
      await sleep(2500);
      await skipClient(job);
      return;
    }
    banner('Reading Notices & Orders…' + progress);
    const pullTs = new Date().toISOString();
    let list = [];
    try {
      const r = await withTimeout(fetch('https://services.gst.gov.in/services/auth/api/get/notices', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ onLoad: true, type: '', from: '01/01/2017', to: shownTodayDdMmYyyy() }),
      }), 45000, 'get/notices');
      if (!r.ok) throw new Error('HTTP ' + r.status + ' from get/notices');
      const j = await r.json();
      list = Array.isArray(j) ? j : Object.keys(j || {}).filter((k) => /^\d+$/.test(k)).map((k) => j[k]);
      // An error envelope ({status: 0, error: …}) is a failed read, never an empty list.
      if (!Array.isArray(j) && list.length === 0 && j && typeof j === 'object' && (j.status === 0 || j.error || j.errorCode || j.errCd)) {
        throw new Error('portal returned an error instead of a notice list: ' + JSON.stringify(j).slice(0, 160));
      }
    } catch (e) {
      const msg = (e && e.message) || 'unknown error';
      debugPanel(['STEP: View Notices and Orders  (' + location.pathname + ')', 'fetch failed: ' + msg]);
      banner('Notices & Orders: could not read the portal API (' + msg + ') — skipped.' + progress, '#dc2626');
      await logSyncAttempt(job, cur, 'failed', 'Could not read the portal API: ' + msg);
      try { await GSTKdb.logStep(job.runId, cur.clientId, 'notices', 'failed', /timed out/.test(msg) ? 'timeout' : 'portal_error', msg); } catch (e2) { /* diagnostic */ }
      await sleep(1500);
      return;
    }

    // The portal's own page merges get/notices with litserv's case/task/get
    // (LUT and DRC-03 acknowledgements, case summaries). Best-effort: a failure
    // here keeps the get/notices rows and marks the pull partial.
    let taskList = [];
    let tasksComplete = false;
    try {
      const tr = await withTimeout(fetch('https://services.gst.gov.in/litserv/auth/api/case/task/get', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gstIn: cur.creds.gstin || '', type: '', fmdt: '01/01/2017', todt: shownTodayDdMmYyyy(), onLoad: true }),
      }), 45000, 'case/task/get');
      if (tr.ok) {
        const tj = await tr.json();
        taskList = Array.isArray(tj) ? tj : Object.keys(tj || {}).filter((k) => /^\d+$/.test(k)).map((k) => tj[k]);
        tasksComplete = Array.isArray(tj) || taskList.length > 0 || !(tj && typeof tj === 'object' && (tj.status === 0 || tj.error || tj.errorCode || tj.errCd));
      }
    } catch (e) { /* non-fatal — get/notices rows above still get saved */ }

    // What is already stored: skip those downloads.
    let known = null;
    try { known = await GSTKdb.knownDocs(cur.clientId); } catch (e) { known = null; }
    const knownCases = new Set((known && known.knownCases) || []);
    const openCases = new Set((known && known.openCases) || []);
    const fullKey = 'gstk_folder_full_' + cur.clientId;
    const lastFull = ((await store.get(fullKey))[fullKey]) || 0;
    const fullFolderPass = !known || Date.now() - lastFull > FULL_FOLDER_PASS_MS;

    // 0.8.0 — the link pass. A notice read from get/notices arrives with no
    // PDF of its own (the portal only gives docId/applnId for some forms), no
    // officer and, for a DRC-01 / RFD-03 / RFD-08, often no reply date. All of
    // it is in the matching case-folder item, which this run already reads —
    // and before 0.8.0 the notice's own PDF was the one document in that
    // folder nothing ever linked, so the app showed "PDF not captured yet"
    // beside a notice whose PDF was in fact already in storage.
    //
    // Folder items are keyed (client, case_id, '<SECTION>:<refId>'), so a
    // notice's reference number finds its item by that key's suffix —
    // including a refund notice, whose folder the refunds step saves under the
    // refund ARN. This maps every attachment list already stored, so a notice
    // synced before 0.8.0 gets its PDF linked on the next run with no
    // download at all.
    const storedAttachByRef = new Map();
    for (const key of Object.keys((known && known.itemDocs) || {})) {
      const ref = key.slice(key.lastIndexOf(':') + 1);
      const list = known.itemDocs[key];
      if (ref && Array.isArray(list) && list.length && !storedAttachByRef.has(ref)) storedAttachByRef.set(ref, list);
    }
    // This run's folder items, by reference number: attachments to link and
    // the parsed itemJson to read the officer, DIN and reply date out of.
    const detailByRef = new Map();
    // A case whose notice still has no PDF, date or officer is opened even when
    // the case is closed and its folder would otherwise wait for the weekly
    // pass. Bounded: a reference that yields nothing is not forced again for a
    // week, so a notice the portal simply has no folder detail for cannot turn
    // into an extra folder fetch on every run, for ever.
    const triedKey = 'gstk_fill_tried_' + cur.clientId;
    const fillTried = ((await store.get(triedKey))[triedKey]) || {};
    const needsFill = (row) => !!row && (!row.pdf_url || !row.due_date || !row.issued_by);
    const mayForceFill = (ref) => !!ref && !(fillTried[ref] && Date.now() - fillTried[ref] < GAP_FILL_MS);
    // 0.10.0: what is fresh. With no record of the stored notices (the database
    // could not be read) every notice counts as fresh: the old, full behaviour.
    const seen = (known && known.seen) || null;
    const isFresh = (key, status) => !seen || !Object.prototype.hasOwnProperty.call(seen, key) || (seen[key] || '') !== (status || '');
    const freshRefs = new Set();
    let freshNotices = 0, oldNoticesSkipped = 0, foldersOpenRecheck = 0;
    const caseSeenKey = 'gstk_case_checked_' + cur.clientId;
    const caseChecked = ((await store.get(caseSeenKey))[caseSeenKey]) || {};

    let pdfOk = 0, pdfFail = 0, pdfSkipped = 0, foldersFetched = 0, foldersSkipped = 0, attachSkipped = 0;
    let foldersForFill = 0, linkedPdf = 0, linkedDue = 0, linkedOfficer = 0, linkedDin = 0;
    let folderPassOk = true;
    const gstr3aErrors = [];
    const gstr3aDetails = [];
    const rows = [];
    for (const n of list) {
      const refNo = n.noticeOrderId || null;
      const row = {
        client_id: cur.clientId, source: 'notices',
        portal_key: refNo || ('hash:' + simpleHash((n.descr || '') + '|' + (n.dtOfIssue || ''))),
        reference_number: refNo, notice_type: n.type || null,
        description: n.descr || null, issue_date: ddmmyyyyToIso(n.dtOfIssue || ''),
        due_date: /^\d{2}\/\d{2}\/\d{4}$/.test(n.dueDate || '') ? ddmmyyyyToIso(n.dueDate) : null,
        status: n.status || null, issued_by: n.issuedBy || null, case_id: null, pdf_url: null,
      };
      const havePdf = !!(known && known.noticePdf && known.noticePdf[row.portal_key]);
      const fresh = isFresh(row.portal_key, row.status);
      if (fresh) { freshNotices++; if (refNo) freshRefs.add(refNo); }
      // An old notice with no PDF yet: only the weekly gap fill tries it again.
      const tryPdf = !havePdf && (!seen || !Object.prototype.hasOwnProperty.call(seen, row.portal_key) || mayForceFill(refNo));
      // 0.8.0: carry the stored URL on the row rather than leaving it null.
      // The row is upserted, so a null here is written over a PDF that is
      // already in storage whenever the ingest RPC is unavailable and the
      // legacy REST path runs (background.js's LEGACY_REPLACE). It also lets
      // the link pass below tell "has a PDF" from "needs one".
      if (havePdf) row.pdf_url = known.noticePdf[row.portal_key];
      if (havePdf && (n.docId || n.pdfDownloadURL)) {
        pdfSkipped++;
      } else if (!tryPdf && (n.docId || n.pdfDownloadURL)) {
        oldNoticesSkipped++;
      } else if (n.docId && n.applnId) {
        try {
          const pdfR = await withTimeout(fetch('https://services.gst.gov.in/document/' + n.docId + '/' + n.applnId, { credentials: 'include' }), 30000, 'notice pdf');
          if (pdfR.ok) {
            const buf = await withTimeout(pdfR.arrayBuffer(), 30000, 'pdf arrayBuffer');
            const dataUrl = 'data:application/pdf;base64,' + arrayBufferToBase64(buf);
            const path = 'notices/' + cur.clientId + '/' + (row.reference_number || n.docId) + '.pdf';
            row.pdf_url = await withTimeout(GSTKdb.uploadPdf(path, dataUrl), 30000, 'uploadPdf');
            pdfOk++;
          } else pdfFail++;
        } catch (e) { pdfFail++; }
      } else if (n.pdfDownloadURL && n.noticeOrderId && n.appDefId) {
        // GSTR-3A: the portal builds this PDF client-side from a small summary
        // JSON; fetch that summary and rebuild the same template (no Save-As dialog).
        try {
          const summaryUrl = 'https://return.gst.gov.in/returns/auth/api/gstr3a/summary?defaulter_id=' +
            encodeURIComponent(n.appDefId) + '&order_id=' + encodeURIComponent(n.noticeOrderId);
          // 0.8.0: one retry. A client with hundreds of GSTR-3A notices (326
          // open on this firm's own books) makes this call hundreds of times
          // in a row and the portal drops some of them — the "no PDF captured"
          // rows in All notices. A single failure used to be final for that
          // notice until the portal changed something, because a notice with
          // no PDF was never retried. Two seconds between tries, and a notice
          // that still fails is retried by the gap-fill pass on a later run.
          // The portal answers this one with a 200 "Access Denied" HTML page
          // when it dislikes the request, so a failed read is not only a
          // failed fetch — an HTML body counts too, and both are worth one
          // retry. Parsing therefore sits inside the loop.
          let summary = null;
          let lastErr = null;
          for (let attempt = 0; attempt < 2 && summary == null; attempt++) {
            if (attempt) await sleep(2000);
            try {
              const { base64 } = await withTimeout(GSTKdb.fetchCrossOriginAsBase64(summaryUrl), 15000, 'gstr3a summary');
              let raw;
              try { raw = atob(base64); } catch (e) { throw new Error('base64 decode failed: ' + (e && e.message)); }
              if (/^\s*</.test(raw)) throw new Error('portal answered with an HTML page, not JSON (' + raw.length + ' chars)');
              try { summary = JSON.parse(raw); } catch (e) { throw new Error('not JSON (' + raw.length + ' chars): ' + raw.slice(0, 120)); }
            } catch (e) { lastErr = e; summary = null; }
          }
          if (summary == null) throw (lastErr || new Error('gstr3a summary did not answer'));
          if (summary && summary.data) {
            gstr3aDetails.push({ portal_key: row.portal_key, detail: { gstr3a: {
              retTyp: summary.data.retTyp || null, ret_period: summary.data.ret_period || null,
              orderId: summary.data.orderId || n.noticeOrderId } } });
            const pdfDataUrl = buildGstr3aNoticePdf(summary.data, n.dtOfIssue, n.noticeOrderId);
            const path = 'notices/' + cur.clientId + '/' + n.noticeOrderId + '.pdf';
            row.pdf_url = await withTimeout(GSTKdb.uploadPdf(path, pdfDataUrl), 20000, 'uploadPdf');
            pdfOk++;
          } else {
            pdfFail++;
            gstr3aErrors.push(n.noticeOrderId + ': no .data in response — ' + JSON.stringify(summary).slice(0, 150));
          }
        } catch (e) {
          pdfFail++;
          gstr3aErrors.push(n.noticeOrderId + ': ' + ((e && e.message) || String(e)));
        }
      }
      rows.push(row);
    }

    // Fold in the case/task rows. A task whose refId get/notices already
    // returned is the same notice: link its case (so its folder shows on the
    // notice) instead of dropping the link with the duplicate.
    const rowByRef = new Map(rows.filter((r) => r.reference_number).map((r) => [r.reference_number, r]));
    const titleCase = (s) => (s || '').toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
    const epochMsToIsoDate = (ms) => {
      if (!ms) return null;
      const d = new Date(ms);
      return isNaN(d.getTime()) ? null : d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    };
    let taskRows = 0;
    const folderBatches = [];
    for (const t of taskList) {
      const refId = t.refId || null;
      let row = refId ? rowByRef.get(refId) : null;
      const isDuplicate = !!row;
      if (isDuplicate) {
        if (t.arn && !row.case_id) row.case_id = t.arn;
      } else {
        row = {
          client_id: cur.clientId, source: 'notices',
          portal_key: refId || ('case:' + (t.arn || simpleHash((t.taskDesc || '') + '|' + (t.assignmentDt || '')))),
          reference_number: refId, notice_type: titleCase(t.caseTypeName),
          description: t.taskDesc || null, issue_date: epochMsToIsoDate(t.assignmentDt),
          due_date: null, status: null, issued_by: null, case_id: t.arn || null, pdf_url: null,
        };
        if (refId) rowByRef.set(refId, row);
        rows.push(row);
        taskRows++;
      }
      if (!t.caseId || !t.arn) continue;

      // Folders: new or open cases every run; every case on the weekly full
      // pass; and (0.8.0) a case whose notice still has no PDF, reply date or
      // officer, so the gap is closed on the next run instead of waiting for
      // that weekly pass — once, then not again for a week (mayForceFill).
      const fillThis = needsFill(row) && mayForceFill(refId);
      const caseFresh = (refId && freshRefs.has(refId)) || (!isDuplicate && isFresh(row.portal_key, row.status)) || !seen;
      const openDue = openCases.has(t.arn) && !(caseChecked[t.arn] && Date.now() - caseChecked[t.arn] < OPEN_CASE_RECHECK_MS);
      const needFolders = fullFolderPass || !knownCases.has(t.arn) || caseFresh || fillThis || openDue;
      if (!needFolders) { foldersSkipped++; continue; }
      if (fillThis) foldersForFill++;
      if (openDue && !caseFresh && !fullFolderPass && knownCases.has(t.arn)) foldersOpenRecheck++;
      let folders = [];
      try {
        const fr = await withTimeout(fetch('https://services.gst.gov.in/litserv/auth/api/case/folder', {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ caseId: t.caseId, gstid: cur.creds.gstin || '', caseTypeCd: t.caseTpeCd || '' }),
        }), 20000, 'case/folder');
        folders = fr.ok ? await fr.json() : [];
        if (!fr.ok) folderPassOk = false;
      } catch (e) { folders = []; folderPassOk = false; }
      if (!Array.isArray(folders) || !folders.length) continue;
      foldersFetched++;
      caseChecked[t.arn] = Date.now();

      // The task row's own PDF (e.g. an LUT's RFD-11A order) — only when not stored yet.
      const haveTaskPdf = isDuplicate || !!(known && known.noticePdf && known.noticePdf[row.portal_key]);
      const ordersFolder = folders.find((f) => f.caseFolderTypeCd === 'ORDRS');
      if (!haveTaskPdf && ordersFolder) {
        try {
          const ir = await withTimeout(fetch('https://services.gst.gov.in/litserv/auth/api/case/folder/items', {
            method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ caseFolderId: ordersFolder.caseFolderId }),
          }), 15000, 'case/folder/items');
          const items = ir.ok ? await ir.json() : [];
          const item = Array.isArray(items) ? (items.find((it) => it.refId === refId) || items[0]) : null;
          const parsed = item && item.itemJson ? JSON.parse(item.itemJson) : null;
          const docId = parsed && parsed.docupdtl && parsed.docupdtl[0] ? parsed.docupdtl[0].id : null;
          const docArn = (parsed && parsed.crn) || t.arn;
          if (docId) {
            const eh = await withTimeout(fetchEncrypDocEh(docId, docArn), 15000, 'getEncrypDocIds');
            if (eh) {
              const pdfR = await withTimeout(fetch('https://services.gst.gov.in/downloadhb/download/new?docId=' + encodeURIComponent(docId) + '&arn=' + encodeURIComponent(docArn) + '&eh=' + encodeURIComponent(eh), { credentials: 'include' }), 20000, 'downloadhb');
              const buf = pdfR.ok ? await withTimeout(pdfR.arrayBuffer(), 15000, 'pdf arrayBuffer') : null;
              if (buf && buf.byteLength > 200) {
                const dataUrl = 'data:application/pdf;base64,' + arrayBufferToBase64(buf);
                const path = 'notices/' + cur.clientId + '/' + (refId || docId) + '.pdf';
                row.pdf_url = await withTimeout(GSTKdb.uploadPdf(path, dataUrl), 20000, 'uploadPdf');
                pdfOk++;
              } else pdfFail++;
            } else pdfFail++;
          } else pdfFail++;
        } catch (e) { pdfFail++; }
      } else if (haveTaskPdf && ordersFolder) {
        pdfSkipped++;
      }

      // Every folder's items, with attachments not stored yet.
      const folderItems = [];
      let folderFailures = 0;
      for (const folder of folders) {
        try {
          const fir = await withTimeout(fetch('https://services.gst.gov.in/litserv/auth/api/case/folder/items', {
            method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ caseFolderId: folder.caseFolderId }),
          }), 15000, 'case/folder/items');
          if (!fir.ok) { folderFailures++; continue; }
          const fItems = await fir.json();
          if (!Array.isArray(fItems)) { folderFailures++; continue; }
          for (const fi of fItems) {
            let fParsed = null;
            try { fParsed = fi.itemJson ? JSON.parse(fi.itemJson) : null; } catch (e) { /* keep raw_json as the unparsed string below */ }
            const fiRef = fi.refId || (fParsed && fParsed.crn) || null;
            const itemKey = (folder.caseFolderTypeCd || '_') + ':' + (fiRef || simpleHash(JSON.stringify(fParsed || fi.itemJson || '')));
            const stored = (known && known.itemDocs && known.itemDocs[t.arn + '|' + itemKey]) || [];
            const rawDocs = [];
            findDocDescriptors(fParsed, new Set(), rawDocs);
            const seenDocIds = new Set();
            const attachments = [];
            for (const doc of rawDocs) {
              if (seenDocIds.has(doc.id)) continue;
              seenDocIds.add(doc.id);
              const already = stored.find((a) => a && typeof a.url === 'string' && a.url.indexOf('/' + doc.id + '.pdf') !== -1);
              if (already) { attachments.push(already); attachSkipped++; continue; }
              try {
                const docArn = (fParsed && fParsed.crn) || t.arn;
                const eh = await withTimeout(fetchEncrypDocEh(doc.id, docArn), 15000, 'getEncrypDocIds');
                if (!eh) continue;
                const pdfR = await withTimeout(fetch('https://services.gst.gov.in/downloadhb/download/new?docId=' + encodeURIComponent(doc.id) + '&arn=' + encodeURIComponent(docArn) + '&eh=' + encodeURIComponent(eh), { credentials: 'include' }), 20000, 'downloadhb');
                if (!pdfR.ok) continue;
                const buf = await withTimeout(pdfR.arrayBuffer(), 15000, 'pdf arrayBuffer');
                if (!buf || buf.byteLength <= 200) continue;
                const dataUrl = 'data:application/pdf;base64,' + arrayBufferToBase64(buf);
                const path = 'notices/' + cur.clientId + '/case-folder/' + t.arn + '/' + doc.id + '.pdf';
                const urlOut = await withTimeout(GSTKdb.uploadPdf(path, dataUrl), 20000, 'uploadPdf');
                attachments.push({ label: doc.docName || doc.docttl || (doc.id + '.pdf'), url: urlOut });
              } catch (e) { /* best-effort per attachment */ }
            }
            folderItems.push({
              portal_key: itemKey,
              folder_section: folder.caseFolderTypeCd || null,
              reference_number: fiRef,
              attachments,
              raw_json: fParsed !== null ? fParsed : (fi.itemJson || null),
            });
            // 0.8.0: this item, for the link pass below. Keep the first one a
            // reference has — the portal lists an item once per case, and a
            // reply or order filed against the same reference must not take
            // the notice's own place.
            if (fiRef && !detailByRef.has(fiRef)) detailByRef.set(fiRef, { attachments, raw: fParsed, section: folder.caseFolderTypeCd || null });
          }
        } catch (e) { folderFailures++; }
      }
      if (folderFailures) folderPassOk = false;
      if (folderItems.length) folderBatches.push({ caseId: t.arn, items: folderItems, complete: folderFailures === 0 });
    }

    // ── The link pass (0.8.0) ───────────────────────────────────────────
    // Every notice row now takes from its case-folder item what get/notices
    // did not give it: the notice's own PDF, the reply date, the officer and
    // the DIN. Nothing already on the row is overwritten — a date the portal
    // put in the notice list stays the authority — and a reference with no
    // folder item is left exactly as it was.
    const dinByKey = [];
    for (const row of rows) {
      const ref = row.reference_number;
      if (!ref) continue;
      const detail = detailByRef.get(ref);
      const attachments = (detail && detail.attachments && detail.attachments.length)
        ? detail.attachments : storedAttachByRef.get(ref);
      if (!row.pdf_url) {
        const url = pickNoticeAttachment(attachments, ref);
        if (url) { row.pdf_url = url; linkedPdf++; }
      }
      const f = noticeFieldsFromItem(detail && detail.raw);
      if (!row.due_date && f.due_date) { row.due_date = f.due_date; linkedDue++; }
      if (!row.issued_by && f.issued_by) { row.issued_by = f.issued_by; linkedOfficer++; }
      // The DIN goes in its own small PATCH after the save, never on the row:
      // this extension cannot migrate the database, and one unknown column in
      // the upsert body would fail the whole notices save for the client. The
      // same reasoning background.js's patchRefundDocument is built on.
      if (f.din) { dinByKey.push({ portal_key: row.portal_key, din: f.din }); linkedDin++; }
      // Remember a reference that yielded nothing, so forcing its folder open
      // is not repeated on every run (mayForceFill above).
      if (needsFill(row)) fillTried[ref] = Date.now(); else if (fillTried[ref]) delete fillTried[ref];
    }
    try { await store.set({ [triedKey]: fillTried }); } catch (e) { /* only costs a repeat folder fetch */ }
    try { await store.set({ [caseSeenKey]: caseChecked }); } catch (e) { /* only costs an earlier recheck */ }

    // Folder items first (a new reply / order on a known case is logged
    // against its notice), then the notice list, then the server-side sweep.
    let foldersSaved = 0;
    for (const b of folderBatches) {
      try { await GSTKdb.ingest(cur.clientId, job.runId, 'case_folder', b.items, { complete: b.complete }, b.caseId); foldersSaved++; } catch (e) { /* diagnostic: the notice list below still saves */ }
    }
    try {
      const saved = await GSTKdb.ingest(cur.clientId, job.runId, 'notices', rows, { complete: tasksComplete });
      if (saved && saved.status === 'held') {
        try { await GSTKdb.logClientSync(cur.clientId, 'notices_guard', 'success', 'Soft-delete held back: ' + (saved.held_reason || 'held')); } catch (e) { /* diagnostic only */ }
      }
      if (fullFolderPass && folderPassOk) { try { await store.set({ [fullKey]: Date.now() }); } catch (e) { /* next run retries the full pass */ } }
      // GSTR-3A return type and period: the notice closes itself once that return is filed.
      if (gstr3aDetails.length) { try { await GSTKdb.noticeDetails(cur.clientId, gstr3aDetails); } catch (e) { /* the notices are saved; detail retries next run */ } }
      // DINs, one best-effort PATCH per notice, after the save and never part
      // of it (see the link pass above). A database without the column fails
      // these harmlessly and the notices stay saved.
      // Three failures with nothing saved means the column is not there, not
      // that three notices were unlucky: stop, rather than spend a client with
      // 326 notices on 326 writes the database will refuse one at a time.
      let dinSaved = 0, dinFailed = 0, dinGaveUp = false;
      for (const d of dinByKey) {
        try { await GSTKdb.patchNoticeFields(cur.clientId, d.portal_key, { din: d.din }); dinSaved++; }
        catch (e) { dinFailed++; if (dinFailed >= 3 && !dinSaved) { dinGaveUp = true; break; } }
      }
      const counts = saved && !saved.legacy
        ? ' — ' + saved.new + ' new, ' + saved.changed + ' changed, ' + saved.removed + ' removed' + (saved.status === 'held' ? ' (removal held back)' : '')
        : '';
      debugPanel([
        'STEP: View Notices and Orders  (' + location.pathname + ')',
        'rows read         : ' + rows.length + ' (' + (rows.length - taskRows) + ' notices, ' + taskRows + ' case/task)' + counts,
        'PDFs              : ' + pdfOk + ' downloaded, ' + pdfSkipped + ' already stored, ' + pdfFail + ' failed/not applicable',
        'fresh only        : ' + freshNotices + ' new or changed notice(s); ' + oldNoticesSkipped + ' old notice PDF(s) not fetched again',
        'case folders      : ' + foldersFetched + ' fetched (' + (fullFolderPass ? 'monthly full pass' : 'new or changed cases' + (foldersOpenRecheck ? ', ' + foldersOpenRecheck + ' open case(s) on the weekly check' : '')) + (foldersForFill ? ', ' + foldersForFill + ' to fill a gap' : '') + '), ' + foldersSkipped + ' skipped, ' + foldersSaved + ' saved',
        'attachments       : ' + attachSkipped + ' already stored',
        'linked from folder: ' + linkedPdf + ' notice PDFs, ' + linkedDue + ' reply dates, ' + linkedOfficer + ' officers, ' + linkedDin + ' DINs'
          + (dinFailed ? ' (' + dinFailed + ' DIN writes failed' + (dinGaveUp ? ', gave up — no din column in this database?' : '') + ')' : ''),
        ...(gstr3aErrors.length ? ['GSTR-3A errors    :', ...gstr3aErrors.map((m) => '  - ' + m)] : []),
      ]);
      banner('Notices & Orders → ' + rows.length + ' entries' + counts + ' (' + pdfOk + ' new PDFs, ' + pdfSkipped + ' already stored). Now Refund applications…' + progress, '#16a34a');
      await logSyncAttempt(job, cur, 'success', rows.length + ' entries found' + counts + ' (' + pdfOk + ' PDFs captured, ' + pdfSkipped + ' already stored' + (pdfFail ? ', ' + pdfFail + ' failed' : '')
        + (linkedPdf || linkedDue || linkedOfficer || linkedDin ? '; linked from the case folder: ' + linkedPdf + ' PDFs, ' + linkedDue + ' reply dates, ' + linkedOfficer + ' officers, ' + dinSaved + ' DINs' : '') + ').');
      if (gstr3aErrors.length) {
        const realFailures = gstr3aErrors.some((m) => !m.startsWith('DNR rules') && !m.startsWith('DNR debug call failed'));
        try { await GSTKdb.logClientSync(cur.clientId, 'notices_gstr3a_debug', realFailures ? 'failed' : 'success', gstr3aErrors.join(' | ').slice(0, 2000)); } catch (e) { /* diagnostic only */ }
      }
    } catch (e) {
      const msg = (e && e.message) || 'unknown error';
      debugPanel(['STEP: View Notices and Orders  (' + location.pathname + ')', 'DB write failed: ' + msg]);
      banner('Notices & Orders: read ' + rows.length + ' rows but the save failed (' + msg + ') — skipped.' + progress, '#dc2626');
      await logSyncAttempt(job, cur, 'failed', 'Read ' + rows.length + ' rows but the save failed: ' + msg);
      try { await GSTKdb.logStep(job.runId, cur.clientId, 'notices', 'failed', 'save_failed', msg); } catch (e2) { /* diagnostic */ }
    }
  }

  // Rebuilds the exact GSTR-3A "Notice to return defaulter" PDF the portal's
  // own gstr3actrl.js generates client-side via pdfMake — reverse engineered
  // live 2026-08-29 from returnstatic.gst.gov.in/uiassets/js/returns/gstr3actrl.js
  // (a public, unauthenticated static file). `details` is the summary API's
  // response.data (gstin/name/address/ret_period/orderId/retTyp/and, for a
  // cancellation notice, canellationOrderId/cancellationDate/cancelArn/
  // arnDate). All three notice variants (normal / annual retTyp '9' /
  // cancellation retTyp '10') use their ORIGINAL legal wording verbatim —
  // this only reflows it with jsPDF instead of pdfMake, so the sentence text
  // itself must never be edited here independent of the source controller.
  function buildGstr3aNoticePdf(details, dtOfIssue, noticeOrderId) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 40;
    let y = 56;

    doc.setFont('helvetica', 'bold'); doc.setFontSize(18);
    doc.text('Form GSTR-3A', pageWidth / 2, y, { align: 'center' }); y += 22;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(11);
    doc.text('[See rule 68]', pageWidth / 2, y, { align: 'center' }); y += 28;

    doc.setFontSize(10);
    doc.text('Reference No: ' + (details.orderId || noticeOrderId || '-'), margin, y);
    doc.text('Date: ' + (dtOfIssue || '-'), pageWidth - margin, y, { align: 'right' });
    y += 24;

    doc.text('To', margin, y); y += 14;
    doc.text(details.gstin || '-', margin, y); y += 14;
    doc.text(details.name || '-', margin, y); y += 14;
    const addrLines = doc.splitTextToSize(details.address || '-', pageWidth - margin * 2);
    doc.text(addrLines, margin, y); y += addrLines.length * 14 + 12;

    const retTyp = details.retTyp;
    const heading = retTyp === '10'
      ? 'Notice to return defaulter u/s 46 for not filing final return upon cancellation of registration'
      : retTyp === '9'
      ? 'Notice to return defaulter u/s 46 for not filing annual return'
      : 'Notice to return defaulter u/s 46 for not filing return';
    doc.setFont('helvetica', 'bold'); doc.setFontSize(13);
    const headingLines = doc.splitTextToSize(heading, pageWidth - margin * 2);
    doc.text(headingLines, pageWidth / 2, y, { align: 'center' }); y += headingLines.length * 16 + 12;

    doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
    if (retTyp === '10') {
      doc.text('Cancellation order No.: ' + (details.canellationOrderId || '-'), margin, y);
      doc.text('Date: ' + (details.cancellationDate || '-'), pageWidth - margin, y, { align: 'right' });
      y += 16;
      doc.text('Application Reference Number, if any: ' + (details.cancelArn || '-'), margin, y);
      doc.text('Date: ' + (details.arnDate || '-'), pageWidth - margin, y, { align: 'right' });
      y += 16;
    } else {
      const isAnnual = retTyp === '4X' || retTyp === '9';
      const periodLabel = isAnnual ? 'Financial Year: ' : 'Tax Period: ';
      const periodValue = isAnnual ? (details.ret_period || '-').split(', ')[1] || '-' : (details.ret_period || '-');
      doc.text(periodLabel + periodValue, margin, y);
      doc.text('Type of Return: GSTR-' + (retTyp === '4X' ? '4 (Annual)' : (retTyp || '-')), pageWidth - margin, y, { align: 'right' });
      y += 16;
    }
    y += 16;

    const paragraphs = retTyp === '9' ? [
      'Being a registered taxpayer, you are required to furnish annual return for the supplies made or received and/or to include self-certified reconciliation statement for the aforesaid financial year by due date. The due date specified for filing annual return for the said financial year is over and it has been noticed that you have not filed the said return till date.',
      'You are, therefore, requested to furnish the said return within 15 days failing which appropriate action including imposition of penalty as per law will be taken.',
      'This notice shall be deemed to have been withdrawn in case the return referred above, is filed by you before issue of the show cause notice of penalty proceeding.',
      'This is a system generated notice and does not require signature.',
    ] : retTyp === '10' ? [
      'Consequent upon applying for surrender of registration or cancellation of your registration for the reasons specified in the order, you were required to submit a final return in form GSTR-10 as required under section 45 of the Act.',
      'It has been noticed that you have not filed the final return by the due date.',
      'You are, therefore, requested to furnish the final return as specified under section 45 of the Act within 15 days failing which your tax liability for the aforesaid tax period may be determined in accordance with the provisions of the Act based on the relevant material available with or gathered by this office. Please note that in addition to tax so assessed, you will also be liable to pay interest as per provisions of the Act.',
      'This notice shall be deemed to be withdrawn in case the return is filed by you before issue of the assessment order.',
      'This is a system generated notice and does not require signature.',
    ] : [
      'Being a registered taxpayer, you are required to furnish return for the supplies made or received and to discharge resultant tax liability for the aforesaid tax period by due date. It has been noticed that you have not filed the said return till date.',
      'You are, therefore, requested to furnish the said return within 15 days failing which the tax liability may be assessed u/s 62 of the Act, based on the relevant material available with this office. Please note that in addition to tax so assessed, you will also be liable to pay interest and penalty as per provisions of the Act.',
      'Please note that no further communication will be issued for assessing the liability.',
      'The notice shall be deemed to have been withdrawn in case the return referred above, is filed by you before issue of the assessment order.',
      'This is a system generated notice and will not require signature.',
    ];
    // Said on the PDF itself (audit S-31): this is the portal's text, rebuilt.
    paragraphs.push('Rebuilt by GST Keeper from the GST portal\u2019s GSTR-3A data for ' + (noticeOrderId || 'this notice') + '; the wording is the portal\u2019s own.');
    paragraphs.forEach((p, i) => {
      const lines = doc.splitTextToSize((i + 1) + '. ' + p, pageWidth - margin * 2);
      if (y + lines.length * 14 > pageHeight - margin) { doc.addPage(); y = margin; }
      doc.text(lines, margin, y);
      y += lines.length * 14 + 8;
    });

    return doc.output('datauristring');
  }

  // DD/MM/YYYY for "today" — the notices API wants an explicit upper bound,
  // not an open-ended range.
  function shownTodayDdMmYyyy() {
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    return p2(d.getDate()) + '/' + p2(d.getMonth() + 1) + '/' + d.getFullYear();
  }

  async function proceedToRefunds(job) {
    // No registration-date lookup needed here anymore — that only ever
    // existed to work around the old Filing-Year DOM form's empty-list bug,
    // which is moot now that Refunds reads straight from the same JSON API
    // DRC-03 already uses (see handleRefunds). Matches proceedToDrc03's own
    // equally direct routing just below.
    job.step = 'refunds';
    await setJob(job);
    location.href = 'https://services.gst.gov.in/litserv/auth/case/search';
  }

  // Refund applications -> the 3 Refund reports. Every prior approach here
  // (a "Filing Year" DOM form on Track Application Status, scraped various
  // ways over 2026-09-03 through 09-07) was reliably reading the newest
  // financial year as 0 rows even when real data was confirmed present on
  // the portal by hand — never fully explained despite extensive live
  // instrumentation (radio state, settle timing, retries, per-year fresh
  // page loads all ruled out as the cause in turn). Replaced entirely
  // 2026-09-07 with the same JSON API DRC-03 already reads its own case
  // list from (litserv/auth/api/case/search), which has never shown any of
  // that flakiness — confirmed directly from the portal's own public
  // casesearchctrl.js (static.gst.gov.in/uiassets/js/litigation/
  // casesearchctrl.js, no auth needed to fetch): its own "REFUNDS"
  // Application Type branch calls
  //   POST auth/api/case/search {"caseTypeCd": "RFUND", "startDate": fromDate, "endDate": toDate}
  // — the exact same endpoint and shape as DRC-03's 'ADJVP', just a
  // different code. Each result row's actual fields (ARN, amount, refund
  // reason, filing date) sit inside two JSON-encoded strings on the row
  // (appItem.itemJson and caseJson), per that same controller's response
  // handling — not flat top-level fields.
  // 0.21.13: which ledger the refund is claimed from, by the portal's own type
  // code: excess cash balance is the cash ledger; accumulated ITC (inverted
  // duty, exports or SEZ without payment) the credit ledger. The other types
  // are left to the debit entry on the RFD-01, which the database reads.
  function refundLedger(code) {
    return { EXBCL: 'Cash', INVITC: 'ITC', EXPWOP: 'ITC' }[String(code || '').toUpperCase()] || null;
  }
  // Saves a refunds / DRC-03 list through the ingest door, once more if the
  // database was slow, and records the try. '' when saved, else why not.
  async function ingestSection(job, cur, step, rows) {
    let why = '';
    for (let i = 0; i < 2; i++) {
      try {
        await GSTKdb.ingest(cur.clientId, job.runId, step, rows, { complete: true });
        try { await GSTKdb.recordPullDone(step, cur.clientId, 'all', rows.length); } catch (e) { /* a note only: the rows are saved */ }
        return '';
      } catch (e) { why = (e && e.message) || 'save failed'; }
      if (i === 0) await sleep(4000);
    }
    try { await GSTKdb.logStep(job.runId, cur.clientId, step, 'failed', 'save_failed', why); } catch (e2) { /* diagnostic */ }
    await notePullFailure(job, cur, step, 'all', 'read, but not saved: ' + why);
    return 'read, but not saved: ' + why;
  }
  async function handleRefunds(job, cur, progress) {
    if (!/litserv\/auth\/case\/search/.test(url)) { location.href = 'https://services.gst.gov.in/litserv/auth/case/search'; return; }
    banner('Reading Refund applications…' + progress);
    const pullTs = new Date().toISOString();
    let cases = [];
    try {
      const r = await withTimeout(fetch('https://services.gst.gov.in/litserv/auth/api/case/search', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caseTypeCd: 'RFUND', startDate: '01/07/2017', endDate: shownTodayDdMmYyyy() }),
      }), 45000, 'case/search RFUND');
      if (!r.ok) throw new Error('HTTP ' + r.status + ' from case/search');
      cases = await r.json();
      // An error envelope is not "no refunds": the portal answers those with an
      // empty list. 0.21.13: said as the failure it is, not as 0 entries saved.
      if (!Array.isArray(cases)) throw new Error(portalWords(cases) ? 'the portal answered: ' + portalWords(cases) : 'no list of applications in the answer');
    } catch (e) {
      try { await GSTKdb.logStep(job.runId, cur.clientId, 'refunds', 'failed', /timed out/.test(String(e && e.message)) ? 'timeout' : 'portal_error', (e && e.message) || 'unknown error'); } catch (e2) { /* diagnostic */ }
      debugPanel(['STEP: Refund Applications  (' + location.pathname + ')', 'fetch failed: ' + (e && e.message)]);
      banner('Refund applications: could not read the portal API (' + (e && e.message) + ') — skipped.' + progress, '#dc2626');
      try { await GSTKdb.logClientSync(cur.clientId, 'refunds', 'failed', 'PULL FAILED: ' + ((e && e.message) || 'unknown error')); } catch (e2) { /* diagnostic only */ }
      await notePullFailure(job, cur, 'refunds', 'all', (e && e.message) || 'unknown error');
      await chainOrStop(job, 'refunds', proceedToDrc03);
      return;
    }

    const allRows = [];
    for (const c of cases) {
      let itemJson = {};
      try { itemJson = JSON.parse((c.appItem && c.appItem.itemJson) || '{}'); } catch (e) { /* leave empty */ }
      // caseJson is parsed by the portal's own controller too (for
      // caseJson.autoFiling) but nothing we save needs it.
      const category = itemJson.refundRsn || null;
      allRows.push({
        client_id: cur.clientId,
        portal_key: c.arn || ('legacy:' + simpleHash(JSON.stringify(c))),
        arn: c.arn || null,
        refund_type: category,
        source_ledger: refundLedger(category),
        filed_date: ddmmyyyyToIso(String(c.caseCreationDate || '').split(' ')[0]),
        claimed_amount: Number(itemJson.ttlRfdAmt) || 0,
        sanctioned_amount: null,
        status: c.statusDesc || null,
        pulled_at: pullTs, last_seen_at: pullTs, deleted_at: null,
      });
    }

    const unsaved = await ingestSection(job, cur, 'refunds', allRows);
    debugPanel([
      'STEP: Refund Applications  (' + location.pathname + ')',
      'rows read         : ' + allRows.length,
    ]);
    // Same durable-logging pattern as before (see git history for why) —
    // keeps a queryable trail in client_sync_log even though this step no
    // longer has a fragile multi-stage DOM flow to diagnose.
    try { await GSTKdb.logClientSync(cur.clientId, 'refunds_debug', unsaved ? 'failed' : 'success', 'build=0.2.0 (JSON API) | rows: ' + allRows.length + ' | arns: ' + allRows.map((r) => r.arn).filter(Boolean).join(',')); } catch (e) { /* diagnostic only */ }
    banner(unsaved ? 'Refund applications: ' + unsaved + '. The entries held earlier stay. Now Refund documents…' + progress : 'Refund applications → ' + allRows.length + ' entries saved. Now Refund documents…' + progress, unsaved ? '#dc2626' : '#16a34a');
    await sleep(500);
    // Document capture (My Applications — ARN-by-ARN, a full page reload
    // per application) used to always run right after this, chained
    // automatically. That made every Refund pull take as long as the
    // slowest, least-verified part of the whole feature even when all
    // that was wanted was an updated application list — confirmed by the
    // user as "going and going and going" with no way to just get the fast
    // part. It's a separate, explicitly-triggered pull now (job.mode
    // 'refund_docs', wired from the Documents page) — this just proceeds
    // straight to DRC-03 (full chain) or stops (standalone pull), the same
    // as every other section pull. The notices bundle (0.7.1) goes on to the
    // documents of new or changed refunds only, then DRC-03.
    if (job.mode === 'notices_bundle') { await proceedToRefundDocs(job); return; }
    await chainOrStop(job, 'refunds', proceedToDrc03);
  }

  async function proceedToRefundDocs(job) {
    job.step = 'refund_docs';
    await setJob(job);
    location.href = 'https://services.gst.gov.in/litserv/auth/case/search';
  }

  // Friendly label per folder-tab code, for the UI's "documents[].tab"
  // column — falls back to the raw code for any section not seen yet rather
  // than silently dropping documents from an unrecognized folder.
  // Confirmed live 2026-09-07 against a real Refund case (see handleRefunds'
  // caseId): the portal's own caseFolderTypeName is already a perfectly
  // good display label ("APPLICATIONS", "NOTICE/ ACKNOWLEDGEMENT", "ORDERS",
  // etc.) — no need to guess codes and maintain a translation table, unlike
  // the Notices capture above (which only had caseFolderTypeCd to go on,
  // hence its own hardcoded map). Kept as a thin fallback only for the rare
  // folder whose typeName the API omits.

  // Document harvest for every refund case the portal has for this client —
  // rewritten 2026-09-07 the same way handleRefunds above was: no DOM
  // interaction at all (no My Applications form, no ARN links, no sidebar
  // tab clicks, no PDF-icon scraping). Every prior version of this function
  // (never confirmed working against a live account) walked "My
  // Applications" by hand; this instead reuses the exact case/folder ->
  // case/folder/items -> getEncrypDocIds -> downloadhb API chain the
  // Notices step's LUT/Additional-Notice-Folder capture already uses
  // successfully (confirmed live 2026-08-24/08-27, see handleNotices above)
  // — that flow already proved every one of these calls works for a
  // litserv/auth/case-family case (LUT is the same "case" concept as Refund
  // and DRC-03, just a different caseTypeCd), so applying it to RFUND here
  // is a much smaller leap than the original from-screenshots DOM approach
  // ever was.
  //
  // For each RFUND case (from case/search, the same call handleRefunds
  // makes):
  //   1. POST case/folder {caseId, gstid, caseTypeCd: 'RFUND'} -> every
  //      folder tab this case has (Applications/Notice/Replies/Orders/…).
  //   2. Per folder: POST case/folder/items {caseFolderId} -> that folder's
  //      items, each carrying an itemJson STRING to parse.
  //   3. Recursively find every doc descriptor ({id, docName}, with or
  //      without a dcupdtls wrapper) anywhere in the parsed JSON — the exact
  //      same findDocDescriptors approach the Notices capture uses, since
  //      where a doc sits inside itemJson varies by section there too.
  //   4. fetchEncrypDocEh(docId, arn) + downloadhb/download/new turns each
  //      into a real PDF; GSTKdb.patchRefundDocument saves the per-ARN list.
  //
  // All within ONE page load — no per-ARN or per-window page reload needed,
  // since none of this touches the DOM. A single case's own folder/document
  // fetches failing never drops another case's documents (best-effort, same
  // contract as the old version); the debug panel reports exactly what was
  // found so a partial run is diagnosable, not silent.
  async function handleRefundDocs(job, cur, progress) {
    if (!/litserv\/auth\/case\/search/.test(url)) { location.href = 'https://services.gst.gov.in/litserv/auth/case/search'; return; }
    banner('Reading Refund documents…' + progress);
    // The Refund Notice Folder rows below carry this run's time (0.7.1: it was
    // never declared here, so those rows were never saved).
    const pullTs = new Date().toISOString();
    let cases = [];
    try {
      const r = await withTimeout(fetch('https://services.gst.gov.in/litserv/auth/api/case/search', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caseTypeCd: 'RFUND', startDate: '01/07/2017', endDate: shownTodayDdMmYyyy() }),
      }), 45000, 'case/search RFUND');
      if (!r.ok) throw new Error('HTTP ' + r.status + ' from case/search');
      cases = await r.json();
      if (!Array.isArray(cases)) cases = [];
    } catch (e) {
      if (ledgerJob(job)) { try { await GSTKdb.logStep(job.runId, cur.clientId, 'refund_docs', 'failed', /timed out/.test(String(e && e.message)) ? 'timeout' : 'portal_error', (e && e.message) || 'unknown error'); } catch (e2) { /* diagnostic */ } }
      debugPanel(['STEP: Refund Application Documents  (' + location.pathname + ')', 'fetch failed: ' + (e && e.message)]);
      banner('Refund documents: could not read the portal API (' + (e && e.message) + ') — skipped.' + progress, '#dc2626');
      try { await GSTKdb.logClientSync(cur.clientId, 'refund_docs_debug', 'failed', 'build=' + chrome.runtime.getManifest().version + ' | fetch failed: ' + ((e && e.message) || 'unknown error')); } catch (e2) { /* diagnostic only */ }
      await chainOrStop(job, 'refund_docs', proceedToDrc03);
      return;
    }

    // What is stored already (0.7.1): a document saved once is not downloaded
    // again. In the notices bundle (the scheduled sync) a refund is opened
    // only when this Chrome has not read it in full yet or its status changed
    // since, plus every refund once a week; the Refunds page's own "fetch
    // documents" still opens every refund.
    let known = null;
    try { known = await GSTKdb.knownDocs(cur.clientId); } catch (e) { known = null; }
    const storedByArn = (known && known.refundDocs) || {};
    const storedItems = (known && known.itemDocs) || {};
    const inBundle = job.mode === 'notices_bundle';
    const statusKey = 'gstk_refund_status_' + cur.clientId;
    const fullKey = 'gstk_refund_full_' + cur.clientId;
    const readStatus = ((await store.get(statusKey))[statusKey]) || {};
    const lastFull = ((await store.get(fullKey))[fullKey]) || 0;
    const everyRefund = !inBundle || !known || Date.now() - lastFull > FULL_FOLDER_PASS_MS;
    const stopHeartbeat = startHeartbeat();
    // 0.8.0: refund folder items by reference number, for the link pass that
    // closes this step (refund notices in View Notices and Orders).
    const refundItemByRef = new Map();
    let arnsWithDocs = 0, docsOk = 0, docsFail = 0, casesFailed = 0, casesWithFolderItems = 0, casesSkipped = 0, docsSkipped = 0, casesNoArn = 0;
    for (const c of cases) {
      const arn = c.arn;
      if (!c.caseId || !arn) { casesNoArn++; continue; }
      const stored = Array.isArray(storedByArn[arn]) ? storedByArn[arn] : [];
      const status = c.statusDesc || '';
      if (!everyRefund && readStatus[arn] === status) { casesSkipped++; continue; }
      const arnDocs = [];
      let caseComplete = true;  // every folder and item list read
      let docsMissing = 0;       // documents that failed to download
      // One row per case/folder/items entry, mirroring exactly what the
      // Additional Notice Folder capture (handleNotices above) already
      // writes for LUT/DRC-03 case tasks — this is the ONLY thing feeding
      // AdditionalNoticeFolderPage.tsx's "Refund Notice Folder" view (case
      // header + Applications/Notice-Acknowledgement/Replies/Orders/Audit
      // History sections), which was built and live-verified 2026-09-03 but
      // had no writer for cases outside that separate case/task/get task
      // list. arnDocs above (the flat {tab,label,url} list) stays for
      // gst_refund_applications.documents — AllClientsRefundsPage's own
      // "Documents" column reads that shape specifically, so both writes
      // are needed, not a replacement of one by the other.
      const folderItems = [];
      try {
        const fr = await withTimeout(fetch('https://services.gst.gov.in/litserv/auth/api/case/folder', {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ caseId: c.caseId, gstid: (cur.creds && cur.creds.gstin) || '', caseTypeCd: 'RFUND' }),
        }), 15000, 'case/folder');
        const folders = fr.ok ? await fr.json() : [];
        if (!Array.isArray(folders) || !folders.length) { casesFailed++; continue; }

        const seenDocIds = new Set();
        for (const folder of folders) {
          try {
            const ir = await withTimeout(fetch('https://services.gst.gov.in/litserv/auth/api/case/folder/items', {
              method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ caseFolderId: folder.caseFolderId }),
            }), 15000, 'case/folder/items');
            const items = ir.ok ? await ir.json() : [];
            if (!Array.isArray(items)) { caseComplete = false; continue; }
            const folderLabel = folder.caseFolderTypeName || REFUND_FOLDER_LABELS[folder.caseFolderTypeCd] || folder.caseFolderTypeCd || 'Documents';
            for (const item of items) {
              let parsed = null;
              try { parsed = item.itemJson ? JSON.parse(item.itemJson) : null; } catch (e) { /* skip unparseable item */ }
              const rawDocs = [];
              findDocDescriptors(parsed, new Set(), rawDocs);
              const docArn = (parsed && parsed.crn) || arn;
              const itemRef = item.refId || (parsed && parsed.crn) || null;
              const itemKey = (folder.caseFolderTypeCd || '_') + ':' + (itemRef || simpleHash(JSON.stringify(parsed || item.itemJson || '')));
              const storedAttachments = storedItems[arn + '|' + itemKey] || [];
              const itemAttachments = [];
              for (const doc of rawDocs) {
                if (seenDocIds.has(doc.id)) continue;
                seenDocIds.add(doc.id);
                const mark = '/' + doc.id + '.pdf';
                const had = stored.find((a) => a && typeof a.url === 'string' && a.url.indexOf(mark) !== -1)
                  || storedAttachments.find((a) => a && typeof a.url === 'string' && a.url.indexOf(mark) !== -1);
                if (had) {
                  const label = had.label || doc.docName || doc.docttl || (doc.id + '.pdf');
                  arnDocs.push({ tab: folderLabel, label, url: had.url });
                  itemAttachments.push({ label, url: had.url });
                  docsSkipped++;
                  continue;
                }
                try {
                  const eh = await withTimeout(fetchEncrypDocEh(doc.id, docArn), 15000, 'getEncrypDocIds');
                  if (!eh) { docsFail++; docsMissing++; continue; }
                  const pdfR = await withTimeout(fetch('https://services.gst.gov.in/downloadhb/download/new?docId=' + encodeURIComponent(doc.id) + '&arn=' + encodeURIComponent(docArn) + '&eh=' + encodeURIComponent(eh), { credentials: 'include' }), 20000, 'downloadhb');
                  if (!pdfR.ok) { docsFail++; docsMissing++; continue; }
                  const buf = await withTimeout(pdfR.arrayBuffer(), 15000, 'pdf arrayBuffer');
                  if (!buf || buf.byteLength <= 200) { docsFail++; docsMissing++; continue; } // guard against an HTML error page, not a real PDF
                  const dataUrl = 'data:application/pdf;base64,' + arrayBufferToBase64(buf);
                  const path = 'refund/' + cur.clientId + '/' + arn.replace(/[^A-Za-z0-9]/g, '_') + '/' + doc.id + '.pdf';
                  const url = await withTimeout(GSTKdb.uploadPdf(path, dataUrl), 20000, 'uploadPdf');
                  const label = doc.docName || doc.docttl || (doc.id + '.pdf');
                  arnDocs.push({ tab: folderLabel, label, url });
                  itemAttachments.push({ label, url });
                  docsOk++;
                } catch (e) { docsFail++; docsMissing++; }
              }
              folderItems.push({
                client_id: cur.clientId,
                case_id: arn,
                portal_key: itemKey,
                folder_section: folder.caseFolderTypeCd || null,
                reference_number: itemRef,
                attachments: itemAttachments,
                raw_json: parsed !== null ? parsed : (item.itemJson || null),
                pulled_at: pullTs, last_seen_at: pullTs, deleted_at: null,
              });
              // 0.8.0: an RFD-03 deficiency memo or an RFD-08 show cause
              // notice is listed in View Notices and Orders too, but its PDF
              // and its reply date are here, in the refund case's folder —
              // and the notices step ran before this one, so it had nothing
              // to link. Kept for the link pass at the end of this step.
              if (itemRef && !refundItemByRef.has(itemRef)) {
                refundItemByRef.set(itemRef, { attachments: itemAttachments, raw: parsed });
              }
            }
          } catch (e) { caseComplete = false; /* best-effort per folder */ }
        }
      } catch (e) { casesFailed++; continue; }

      if (arnDocs.length) {
        try { await GSTKdb.patchRefundDocument(cur.clientId, arn, { documents: arnDocs }); arnsWithDocs++; } catch (e) { caseComplete = false; /* read again next run */ }
      }
      if (folderItems.length) {
        // A folder that failed to read removes nothing (the same guard as the notices folders).
        try { await GSTKdb.replaceCaseFolderItems(cur.clientId, arn, folderItems, pullTs, { complete: caseComplete }); casesWithFolderItems++; } catch (e) { caseComplete = false; /* 0.21.13: not saved, so read again next run */ }
      }
      // Read again next run unless every list and document came through.
      if (caseComplete && !docsMissing) readStatus[arn] = status;
    }
    stopHeartbeat();
    try {
      await store.set({ [statusKey]: readStatus });
      if (inBundle && everyRefund && !casesFailed) await store.set({ [fullKey]: Date.now() });
    } catch (e) { /* the next run reads these refunds again */ }
    if (inBundle && casesFailed && ledgerJob(job)) {
      try { await GSTKdb.logStep(job.runId, cur.clientId, 'refund_docs', 'failed', 'partial', casesFailed + ' refund case folder(s) could not be read.'); } catch (e) { /* diagnostic */ }
    }

    // ── The refund link pass (0.8.0) ────────────────────────────────────
    // RFD-03 and RFD-08 are notices in View Notices and Orders, but their PDF
    // and reply date only exist in the refund case's folder, which this step
    // reads after the notices are already saved. So each one is patched on its
    // own notice row here. Only what is missing is written: the fields a
    // notice already carries are left alone, which is why every patch is read
    // back against the notice list first.
    let refundNoticesLinked = 0, refundLinkFailed = 0, dinWrites = 0, dinRefused = 0, dinGaveUp = false;
    if (refundItemByRef.size) {
      let openNotices = [];
      try { openNotices = await GSTKdb.noticesNeedingDetail(cur.clientId); } catch (e) { openNotices = []; }
      for (const nrow of openNotices) {
        const ref = nrow.reference_number;
        const item = ref ? refundItemByRef.get(ref) : null;
        if (!item) continue;
        const f = noticeFieldsFromItem(item.raw);
        const p = {};
        if (!nrow.pdf_url) { const u = pickNoticeAttachment(item.attachments, ref); if (u) p.pdf_url = u; }
        if (!nrow.due_date && f.due_date) p.due_date = f.due_date;
        if (!nrow.issued_by && f.issued_by) p.issued_by = f.issued_by;
        if (Object.keys(p).length) {
          try { await GSTKdb.patchNoticeFields(cur.clientId, nrow.portal_key, p); refundNoticesLinked++; }
          catch (e) { refundLinkFailed++; }
        }
        // The DIN on its own, as in the notices step: an unknown column must
        // not cost this notice its PDF and date. Three refusals in a row and
        // this run stops offering it.
        if (f.din && !dinGaveUp) {
          try { await GSTKdb.patchNoticeFields(cur.clientId, nrow.portal_key, { din: f.din }); dinWrites++; }
          catch (e) { dinRefused++; if (dinRefused >= 3 && !dinWrites) dinGaveUp = true; }
        }
      }
    }

    debugPanel([
      'STEP: Refund Application Documents  (' + location.pathname + ')',
      'cases read        : ' + cases.length + ' (' + casesFailed + ' folder-fetch failed, ' + casesSkipped + ' unchanged and skipped' + (casesNoArn ? ', ' + casesNoArn + ' without an ARN' : '') + ')',
      'documents captured: ' + docsOk + ' ok, ' + docsSkipped + ' already stored, ' + docsFail + ' failed',
      'applications w/docs: ' + arnsWithDocs,
      'cases w/folder items: ' + casesWithFolderItems + ' (feeds the Refund Notice Folder page)',
      'refund notices linked: ' + refundNoticesLinked + ' (RFD-03 / RFD-08 PDF, reply date, officer)' + (refundLinkFailed ? ', ' + refundLinkFailed + ' failed' : '')
        + (dinWrites ? ', ' + dinWrites + ' DINs' : '') + (dinGaveUp ? ' (DIN writes refused — no din column in this database?)' : ''),
    ]);
    // Same durable-logging gap handleRefunds already learned from (the
    // in-page debug panel above navigates away with the page, leaving no
    // trace to diagnose a failed run from afterward) — this was missed on
    // the first pass of this rewrite, confirmed live 2026-09-07 when a
    // stale-build run left literally no record anywhere that anything had
    // even attempted to run.
    try { await GSTKdb.logClientSync(cur.clientId, 'refund_docs_debug', 'success', 'build=' + chrome.runtime.getManifest().version + ' | cases: ' + cases.length + ' (' + casesFailed + ' folder-fetch failed) | docs: ' + docsOk + ' ok, ' + docsFail + ' failed | applications w/docs: ' + arnsWithDocs + ' | cases w/folder items: ' + casesWithFolderItems); } catch (e) { /* diagnostic only */ }
    banner('Refund documents → ' + docsOk + ' captured, ' + docsSkipped + ' already stored, across ' + arnsWithDocs + ' application(s).' + progress, '#16a34a');
    await sleep(1000);
    await chainOrStop(job, 'refund_docs', proceedToDrc03);
  }

  async function proceedToDrc03(job) {
    job.step = 'drc03';
    await setJob(job);
    location.href = 'https://services.gst.gov.in/litserv/auth/case/search';
  }

  // DRC-03 voluntary payments -> the 3 DRC-03 reports, with full per-head
  // detail and a saved copy of each filing's PDF. services.gst.gov.in's own
  // JSON APIs — case/search (caseTypeCd=ADJVP), usr/getEncrypDocIds, and the
  // downloadhb/download/new PDF endpoint — all same-origin, all confirmed
  // live (the eh token in the PDF url was found by walking the live
  // AngularJS $rootScope tree for a scope exposing getEncrypDocIdMap, since
  // this app disables Angular's DOM debug info — element.scope() doesn't
  // work here, but the $$childHead/$$nextSibling scope-tree pointers aren't
  // disabled by that setting). The portal UI limits a search to a 3-month
  // window, but that's a FRONTEND validation only; case/search itself
  // accepts the full history in one call, confirmed live back to 2022.
  //
  // Per case (filing), the liability-detail lines (one per head x period)
  // are SUMMED into filing-level totals: igst/cgst/sgst/cess_amount,
  // taxable_value, interest_amount, late_fee_amount (portal's "fees"),
  // penalty_amount. cash_amount/credit_amount: a line's ldgrut is "Cash",
  // "Credit", or "Cash/Credit" for a split payment with NO further
  // breakdown available in this data — a "Cash/Credit" line's full amount
  // is attributed to cash_amount (its debit-number field lists the Cash
  // debit first) so the portal's own total keeps reconciling. This means
  // the "Voluntary Payment of Credit Ledger" report can UNDERSTATE
  // credit-ledger DRC-03s that were part of a split payment — a real data
  // limitation, not a bug.
  async function handleDrc03(job, cur, progress) {
    if (!/litserv\/auth\/case\/search/.test(url)) { location.href = 'https://services.gst.gov.in/litserv/auth/case/search'; return; }
    banner('Reading DRC-03 filings…' + progress);
    const pullTs = new Date().toISOString();
    let cases = [];
    try {
      const r = await withTimeout(fetch('https://services.gst.gov.in/litserv/auth/api/case/search', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ caseTypeCd: 'ADJVP', startDate: '01/07/2017', endDate: shownTodayDdMmYyyy() }),
      }), 45000, 'case/search ADJVP');
      if (!r.ok) throw new Error('HTTP ' + r.status + ' from case/search');
      cases = await r.json();
      if (!Array.isArray(cases)) throw new Error(portalWords(cases) ? 'the portal answered: ' + portalWords(cases) : 'no list of filings in the answer');
    } catch (e) {
      try { await GSTKdb.logStep(job.runId, cur.clientId, 'drc03', 'failed', /timed out/.test(String(e && e.message)) ? 'timeout' : 'portal_error', (e && e.message) || 'unknown error'); } catch (e2) { /* diagnostic */ }
      debugPanel(['STEP: DRC-03 Filings  (' + location.pathname + ')', 'fetch failed: ' + (e && e.message)]);
      banner('DRC-03: could not read the portal API (' + (e && e.message) + ') — skipped.' + progress, '#dc2626');
      try { await GSTKdb.logClientSync(cur.clientId, 'drc03', 'failed', 'PULL FAILED: ' + ((e && e.message) || 'unknown error')); } catch (e2) { /* diagnostic only */ }
      await notePullFailure(job, cur, 'drc03', 'all', (e && e.message) || 'unknown error');
      await sleep(1500);
      if (job.mode === 'notices_bundle') { await proceedToApplications(job); return; }
      await chainOrStop(job, 'drc03', proceedToTaxpayerProfile);
      return;
    }

    const rows = [];
    let pdfOk = 0, pdfFail = 0, pdfSkipped = 0;
    let knownDrc = {};
    try { knownDrc = ((await GSTKdb.knownDocs(cur.clientId)) || {}).drc03Pdf || {}; } catch (e) { knownDrc = {}; }
    const stopHeartbeat = startHeartbeat();
    for (const c of cases) {
      const row = parseDrc03Case(c, cur.clientId);
      if (!row) continue;
      row.portal_key = row.arn || ('legacy:' + simpleHash(JSON.stringify(c)));
      row.pulled_at = pullTs; row.last_seen_at = pullTs; row.deleted_at = null;
      // Best-effort PDF capture — one document per filing (the DRC-03 form
      // itself), skipped when that PDF is already stored. A failure here
      // must not drop the filing's own figures.
      try {
        const docId = row.__docId;
        if (docId && row.arn && knownDrc[row.arn]) {
          pdfSkipped++;
        } else if (docId) {
          const eh = await fetchEncrypDocEh(docId, row.arn);
          if (eh) {
            const pdfR = await fetch('https://services.gst.gov.in/downloadhb/download/new?docId=' + encodeURIComponent(docId) + '&arn=' + encodeURIComponent(row.arn) + '&eh=' + encodeURIComponent(eh), { credentials: 'include' });
            if (pdfR.ok) {
              const buf = await pdfR.arrayBuffer();
              const dataUrl = 'data:application/pdf;base64,' + arrayBufferToBase64(buf);
              const path = 'drc03/' + cur.clientId + '/' + (row.arn || docId) + '.pdf';
              row.pdf_url = await GSTKdb.uploadPdf(path, dataUrl);
              pdfOk++;
            } else pdfFail++;
          } else pdfFail++;
        }
      } catch (e) { pdfFail++; }
      delete row.__docId;
      rows.push(row);
    }

    stopHeartbeat();
    // The ingest also runs the closing sweep (acknowledged DRC-03 payments
    // close their voluntary-payment case rows).
    const unsaved = await ingestSection(job, cur, 'drc03', rows);
    debugPanel([
      'STEP: DRC-03 Filings  (' + location.pathname + ')',
      'cases read        : ' + cases.length,
      'rows saved        : ' + rows.length,
      'PDFs              : ' + pdfOk + ' downloaded, ' + pdfSkipped + ' already stored, ' + pdfFail + ' failed',
    ]);
    banner(unsaved ? 'DRC-03: ' + unsaved + '. The entries held earlier stay.' + progress : 'DRC-03 filings → ' + rows.length + ' entries saved (' + pdfOk + ' new PDFs, ' + pdfSkipped + ' already stored).' + progress, unsaved ? '#dc2626' : '#16a34a');
    await sleep(1000);
    if (job.mode === 'notices_bundle') { await proceedToApplications(job); return; }
    await chainOrStop(job, 'drc03', proceedToTaxpayerProfile);
  }

  // Applications on the portal (0.6.0, audit S-22): the portal's own "My
  // Applications" types read with the same case search refunds and DRC-03
  // use (codes from the portal's public casesearchctrl.js): appeals (APL-01),
  // rectification, objection to a provisional attachment, the s.128A waiver,
  // compounding and provisional assessment. A type that fails or comes back
  // empty removes nothing (sync_ingest_applications).
  async function proceedToApplications(job) {
    job.step = 'applications';
    await setJob(job);
    location.href = 'https://services.gst.gov.in/litserv/auth/case/search';
  }
  function parseApplication(c, code) {
    let cj = c && c.caseJson;
    if (typeof cj === 'string') { try { cj = JSON.parse(cj); } catch (e) { cj = null; } }
    const arn = (c && c.arn) || (cj && cj.arn) || null;
    const caseId = (c && c.caseId) || null;
    const key = arn || caseId;
    if (!key) return null;
    const t = APPLICATION_TYPES[code];
    return {
      case_type_cd: code, portal_key: String(key), arn, case_id: caseId,
      form_number: (cj && (cj.formNo || cj.formNumber)) || t.form,
      form_description: (cj && (cj.formDesc || cj.formDescription)) || c.caseName || t.label,
      status: c.statusDesc || (cj && cj.status) || c.status || null,
      filed_date: ddmmyyyyToIso(String(c.caseCreationDate || '').slice(0, 10)) || null,
      raw_json: Object.assign({}, c, { caseJson: cj }),
    };
  }
  async function handleApplications(job, cur, progress) {
    if (!/litserv\/auth\/case\/search/.test(url)) { location.href = 'https://services.gst.gov.in/litserv/auth/case/search'; return; }
    banner('Reading applications on the portal (appeals, rectification…)' + progress);
    const rows = [];
    const typesRead = [];
    const failed = [];
    for (const code of Object.keys(APPLICATION_TYPES)) {
      try {
        const r = await withTimeout(fetch('https://services.gst.gov.in/litserv/auth/api/case/search', {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ caseTypeCd: code, startDate: '01/07/2017', endDate: shownTodayDdMmYyyy() }),
        }), 30000, 'case/search ' + code);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const list = await r.json();
        if (!Array.isArray(list)) throw new Error('not a list');
        typesRead.push(code);
        for (const c of list) { const row = parseApplication(c, code); if (row) rows.push(row); }
      } catch (e) { failed.push(code + ': ' + ((e && e.message) || 'failed')); }
      await sleep(300);
    }
    let saved = null;
    if (typesRead.length) {
      try { saved = await GSTKdb.ingestApplications(cur.clientId, job.runId, rows, typesRead, true); }
      catch (e) { failed.push('save: ' + ((e && e.message) || 'failed')); }
    }
    if (failed.length && ledgerJob(job)) {
      try { await GSTKdb.logStep(job.runId, cur.clientId, 'applications', 'failed', 'portal_error', failed.join(' | ').slice(0, 500)); } catch (e) { /* diagnostic */ }
    }
    debugPanel([
      'STEP: Applications on the portal  (' + location.pathname + ')',
      'types read        : ' + (typesRead.join(', ') || 'none'),
      'applications      : ' + rows.length + (saved && saved.status === 'ok' ? ' (' + saved.new + ' new, ' + saved.changed + ' changed)' : ''),
      ...(failed.length ? ['failed            : ' + failed.join(' | ')] : []),
    ]);
    // 0.18.5: an appeal the appellate authority has not taken up has no
    // notice, so the notices step never opens its case folder and its own
    // files (the APL-01, the grounds, the annexures) were never downloaded.
    // Open each appeal's folder here: new appeals, appeals whose status moved,
    // and every appeal once a week. Best-effort: a failure costs only the files.
    let appealFolders = 0, appealFiles = 0;
    try {
      const r2 = await appealFolderPass(cur, rows, job);
      appealFolders = r2.folders; appealFiles = r2.files;
    } catch (e) { /* the applications are saved; the files wait for the next run */ }
    if (appealFolders) {
      debugPanel(['STEP: Appeal case folders', 'folders read      : ' + appealFolders, 'files downloaded  : ' + appealFiles]);
    }
    banner('Applications → ' + rows.length + ' read' + (appealFolders ? ', ' + appealFolders + ' appeal folder(s) read' : '') + '. Now the taxpayer profile…' + progress, '#16a34a');
    await sleep(800);
    await proceedToTaxpayerProfile(job);
  }

  // One appeal's case folder, its items and the files not stored yet, saved
  // under the appeal's ARN like any case folder (gst_case_folder_items), the
  // same download and storage path the notices step uses.
  async function appealFolderPass(cur, rows, job) {
    const appeals = rows.filter((r) => r.case_type_cd === 'APPEL' && r.arn && r.case_id);
    if (!appeals.length) return { folders: 0, files: 0 };
    let known = null;
    try { known = await GSTKdb.knownDocs(cur.clientId); } catch (e) { known = null; }
    const itemDocs = (known && known.itemDocs) || {};
    const haveItems = (arn) => Object.keys(itemDocs).some((k) => k.indexOf(arn + '|') === 0);
    const checkedKey = 'gstk_appeal_checked_' + cur.clientId;
    const checked = ((await store.get(checkedKey))[checkedKey]) || {};
    let folders = 0, files = 0;
    for (const app of appeals) {
      const last = checked[app.arn];
      const due = !haveItems(app.arn) || !last || last.status !== (app.status || '') || Date.now() - (last.at || 0) > OPEN_CASE_RECHECK_MS;
      if (!due) continue;
      let list = [];
      try {
        const fr = await withTimeout(fetch('https://services.gst.gov.in/litserv/auth/api/case/folder', {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ caseId: app.case_id, gstid: cur.creds.gstin || '', caseTypeCd: 'APPEL' }),
        }), 20000, 'case/folder');
        list = fr.ok ? await fr.json() : [];
      } catch (e) { list = []; }
      if (!Array.isArray(list) || !list.length) continue;
      folders++;
      const items = [];
      let failures = 0;
      for (const folder of list) {
        try {
          const fir = await withTimeout(fetch('https://services.gst.gov.in/litserv/auth/api/case/folder/items', {
            method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ caseFolderId: folder.caseFolderId }),
          }), 15000, 'case/folder/items');
          if (!fir.ok) { failures++; continue; }
          const fItems = await fir.json();
          if (!Array.isArray(fItems)) { failures++; continue; }
          for (const fi of fItems) {
            let fParsed = null;
            try { fParsed = fi.itemJson ? JSON.parse(fi.itemJson) : null; } catch (e) { /* keep the raw string */ }
            const fiRef = fi.refId || (fParsed && fParsed.crn) || null;
            const itemKey = (folder.caseFolderTypeCd || '_') + ':' + (fiRef || simpleHash(JSON.stringify(fParsed || fi.itemJson || '')));
            const stored = itemDocs[app.arn + '|' + itemKey] || [];
            const rawDocs = [];
            findDocDescriptors(fParsed, new Set(), rawDocs);
            const seenIds = new Set();
            const attachments = [];
            for (const doc of rawDocs) {
              if (seenIds.has(doc.id)) continue;
              seenIds.add(doc.id);
              const already = stored.find((x) => x && typeof x.url === 'string' && x.url.indexOf('/' + doc.id + '.pdf') !== -1);
              if (already) { attachments.push(already); continue; }
              try {
                const docArn = (fParsed && fParsed.crn) || (fParsed && fParsed.arn) || app.arn;
                const eh = await withTimeout(fetchEncrypDocEh(doc.id, docArn), 15000, 'getEncrypDocIds');
                if (!eh) continue;
                const pdfR = await withTimeout(fetch('https://services.gst.gov.in/downloadhb/download/new?docId=' + encodeURIComponent(doc.id) + '&arn=' + encodeURIComponent(docArn) + '&eh=' + encodeURIComponent(eh), { credentials: 'include' }), 20000, 'downloadhb');
                if (!pdfR.ok) continue;
                const buf = await withTimeout(pdfR.arrayBuffer(), 15000, 'pdf arrayBuffer');
                if (!buf || buf.byteLength <= 200) continue;
                const dataUrl = 'data:application/pdf;base64,' + arrayBufferToBase64(buf);
                const path = 'notices/' + cur.clientId + '/case-folder/' + app.arn + '/' + doc.id + '.pdf';
                const urlOut = await withTimeout(GSTKdb.uploadPdf(path, dataUrl), 20000, 'uploadPdf');
                attachments.push({ label: doc.docName || doc.docttl || (doc.id + '.pdf'), url: urlOut });
                files++;
              } catch (e) { /* best-effort per file */ }
            }
            items.push({
              portal_key: itemKey,
              folder_section: folder.caseFolderTypeCd || null,
              reference_number: fiRef,
              attachments,
              raw_json: fParsed !== null ? fParsed : (fi.itemJson || null),
            });
          }
        } catch (e) { failures++; }
      }
      if (items.length) {
        try { await GSTKdb.ingest(cur.clientId, job.runId, 'case_folder', items, { complete: failures === 0 }, app.arn); } catch (e) { continue; }
      }
      if (!failures) checked[app.arn] = { at: Date.now(), status: app.status || '' };
    }
    try { await store.set({ [checkedKey]: checked }); } catch (e) { /* only costs an earlier recheck */ }
    return { folders, files };
  }

  async function proceedToTaxpayerProfile(job) {
    job.step = 'taxpayerprofile';
    await setJob(job);
    location.href = 'https://services.gst.gov.in/services/auth/myprofile';
  }

  // Taxpayer Information + Registration Certificate. services.gst.gov.in's
  // own JSON API (profile/detail), confirmed live — exact match against the
  // rendered "My Profile" page. The Registration Certificate PDF is a much
  // simpler flow than DRC-03's: GET api/get/regcert returns {docid,
  // applnId}, then GET /document/{docid}/{applnId} serves the PDF directly —
  // no hash token needed, confirmed live with real PDF bytes.
  async function handleTaxpayerProfile(job, cur, progress) {
    if (!/\/services\/auth\/myprofile/.test(url)) { location.href = 'https://services.gst.gov.in/services/auth/myprofile'; return; }
    banner('Reading Taxpayer Profile…' + progress);
    let patchObj = null;
    try {
      const r = await fetch('https://services.gst.gov.in/services/auth/profile/detail', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      if (!r.ok) throw new Error('HTTP ' + r.status + ' from profile/detail');
      const j = await r.json();
      patchObj = {
        // 0.6.0: registration status (Active / Cancelled / Suspended) and the raw profile.
        gstin_status: j.sts || j.gstinStatus || j.status || null,
        cancellation_date: ddmmyyyyToIso(j.cxdt || ''),
        profile_json: j,
        legal_name: j.lgnm || null, trade_name: j.tradeNam || null, constitution_of_business: j.ctb || null,
        registration_date: ddmmyyyyToIso(j.rgdt || ''), jurisdiction_state: j.stj || null, jurisdiction_centre: j.ctj || null,
        principal_place_address: (j.pradr && j.pradr.adr) || null, aadhaar_authentication_status: j.adhrVFlag || null,
        updated_at: new Date().toISOString(),
      };
    } catch (e) {
      debugPanel(['STEP: Taxpayer Profile  (' + location.pathname + ')', 'fetch failed: ' + (e && e.message)]);
      banner('Taxpayer Profile: could not read the portal API (' + (e && e.message) + ') — skipped.' + progress, '#dc2626');
      await sleep(1500);
      await chainOrStop(job, ['taxpayerprofile', 'notices_bundle'], proceedToChallans);
      return;
    }

    // Registration certificate PDF — best-effort, must not drop the profile
    // fields above if it fails. The notices bundle reads only the profile.
    if (job.mode !== 'notices_bundle') try {
      const cr = await fetch('https://services.gst.gov.in/services/auth/api/get/regcert', { credentials: 'include' });
      if (cr.ok) {
        const cj = await cr.json();
        if (cj && cj.docid && cj.applnId) {
          const pdfR = await fetch('https://services.gst.gov.in/document/' + cj.docid + '/' + cj.applnId, { credentials: 'include' });
          if (pdfR.ok) {
            const buf = await pdfR.arrayBuffer();
            const dataUrl = 'data:application/pdf;base64,' + arrayBufferToBase64(buf);
            const path = 'regcert/' + cur.clientId + '.pdf';
            patchObj.registration_certificate_url = await GSTKdb.uploadPdf(path, dataUrl);
          }
        }
      }
    } catch (e) { /* non-fatal */ }

    let unsaved = '';
    try { await GSTKdb.upsertTaxpayerProfile(cur.clientId, patchObj); } catch (e) { unsaved = (e && e.message) || 'unknown error'; job.pqFail = 'Taxpayer Profile: read, but not saved: ' + unsaved; }
    debugPanel([
      'STEP: Taxpayer Profile  (' + location.pathname + ')',
      'legal name        : ' + (patchObj.legal_name || '(none)'),
      'registration cert : ' + (patchObj.registration_certificate_url ? 'saved' : 'not captured'),
    ]);
    banner(unsaved ? 'Taxpayer Profile read, but NOT saved: ' + unsaved + '.' + progress : 'Taxpayer Profile → saved.' + progress, unsaved ? '#dc2626' : '#16a34a');
    await sleep(1000);
    await chainOrStop(job, ['taxpayerprofile', 'notices_bundle'], proceedToChallans);
  }

  async function proceedToChallans(job) {
    job.step = 'challans';
    await setJob(job);
    location.href = 'https://payment.gst.gov.in/payment/auth/challanhistory';
  }

  // 0.21.13: S and F are confirmed live (paid, failed). C, X, N and U come too
  // and the portal's own words for them were never seen next to the code, so
  // the code is kept, as text a reader can tell from a status we know.
  function challanStatus(code) {
    const c = String(code == null ? '' : code).trim();
    if (!c) return null;
    return c === 'S' ? 'PAID' : c === 'F' ? 'FAILED' : c;
  }

  // Challan Summary. payment.gst.gov.in's own JSON API
  // (payment/auth/challan/getlist?fm_dt=..&to_dt=..&gstin=..), confirmed
  // live — already includes the full CGST/SGST/IGST/Cess breakdown, no need
  // to open each challan individually. The portal enforces a real
  // server-side date-range cap per call (confirmed live: ~5.5 months works,
  // 6 months fails with error PMT9071 "Invalid Search Limit"), so this walks
  // history in fixed 150-day windows back to GST inception (01/07/2017).
  async function handleChallans(job, cur, progress) {
    if (!/payment\.gst\.gov\.in/.test(location.hostname) || !/challanhistory/.test(url)) {
      location.href = 'https://payment.gst.gov.in/payment/auth/challanhistory';
      return;
    }
    banner('Reading Challan Summary…' + progress);
    const gstin = cur.creds && cur.creds.gstin;
    if (!gstin) { banner('No GSTIN on record for Challan Summary — skipped.' + progress, '#f59e0b'); await advance(job); return; }

    const p2 = (n) => String(n).padStart(2, '0');
    const fmt = (d) => p2(d.getDate()) + '/' + p2(d.getMonth() + 1) + '/' + d.getFullYear();
    const windows = [];
    let winStart = new Date(2017, 6, 1); // 01 Jul 2017 — GST inception
    const today = new Date();
    while (winStart <= today) {
      const winEnd = new Date(winStart.getTime() + 149 * 24 * 60 * 60 * 1000);
      windows.push([fmt(winStart), fmt(winEnd > today ? today : winEnd)]);
      winStart = new Date(winEnd.getTime() + 24 * 60 * 60 * 1000);
    }

    const seen = new Map();
    // 0.21.13: a window that fails is tried again, twice, after the others; if
    // one still fails nothing is replaced (a list short of some months would
    // take the challans held for them off).
    let lastProblem = '';
    const readWindow = async ([fm, to]) => {
      try {
        const r = await fetch('https://payment.gst.gov.in/payment/auth/challan/getlist?fm_dt=' + fm + '&to_dt=' + to + '&gstin=' + encodeURIComponent(gstin), { credentials: 'include' });
        if (!r.ok) { lastProblem = 'HTTP ' + r.status; return false; }
        const list = await r.json();
        if (!Array.isArray(list)) {
          const words = portalWords(list);
          if (words && saysNoData(words)) return true;
          lastProblem = words || 'no challan list in the answer';
          return false;
        }
        for (const c of list) {
          if (!c.cpin || seen.has(c.cpin)) continue;
          seen.set(c.cpin, {
            client_id: cur.clientId, cpin: c.cpin,
            challan_date: ddmmyyyyToIso((c.chln_cre_dt || '').split(' ')[0]),
            payment_mode: c.payment_mod || null,
            total_amount: Number(c.total_amt) || 0,
            cgst_amount: Number(c.cgst_tot_amt) || 0, sgst_amount: Number(c.sgst_tot_amt) || 0,
            igst_amount: Number(c.igst_tot_amt) || 0, cess_amount: Number(c.cess_tot_amt) || 0,
            status: challanStatus(c.status),
          });
        }
        return true;
      } catch (e) { lastProblem = (e && e.message) || 'network error'; return false; }
    };
    let left = [];
    for (const w of windows) if (!(await readWindow(w))) left.push(w);
    for (let round = 1; round <= 2 && left.length; round++) {
      banner('Challan Summary: ' + left.length + ' of ' + windows.length + ' date windows did not answer; trying them again (' + round + ' of 2)…' + progress, '#f59e0b');
      await sleep(3000 * round);
      const again = left;
      left = [];
      for (const w of again) if (!(await readWindow(w))) left.push(w);
    }
    const windowsFailed = left.length;

    const rows = [...seen.values()];
    let unsaved = '';
    if (windowsFailed) {
      unsaved = windowsFailed + ' of ' + windows.length + ' date windows could not be read (' + left.slice(0, 3).map((w) => w[0] + ' to ' + w[1]).join('; ') + '; ' + lastProblem + ')';
      await notePullFailure(job, cur, 'challans', 'all', unsaved);
    } else unsaved = await savePullRows(job, cur, 'challans', 'all', () => GSTKdb.replaceChallans(cur.clientId, rows));
    debugPanel([
      'STEP: Challan Summary  (' + location.pathname + ')',
      'windows checked   : ' + windows.length + ' (150-day steps back to 01/07/2017)',
      'windows failed    : ' + windowsFailed,
      'rows saved        : ' + (unsaved ? '0 (' + rows.length + ' read)' : rows.length),
    ]);
    banner(unsaved ? 'Challan Summary: ' + unsaved + '. The challans held earlier stay.' + progress : 'Challan Summary → ' + rows.length + ' entries saved.' + progress, unsaved ? '#dc2626' : '#16a34a');
    await sleep(1000);
    await advance(job);
  }

  // 0.21.13: one portal answer for a filed-return pull: { json } or { problem }
  // (g1Get's three tries; a lost session is a problem here, never "not filed").
  async function portalJson(u) {
    try { return await g1Get(u); } catch (e) { return { problem: (e && e.message) || 'network error' }; }
  }
  // What the portal's form details say of a return: { data } or { problem }.
  async function formDetailsOf(rtnPrd, rtnTyp) {
    const a = await portalJson('https://return.gst.gov.in/returns/auth/api/formdetails?rtn_prd=' + rtnPrd + '&rtn_typ=' + rtnTyp);
    if (a.problem) return { problem: a.problem };
    if (a.json && a.json.status === 1 && a.json.data && typeof a.json.data === 'object') return { data: a.json.data };
    const words = portalWords(a.json);
    return { problem: words || 'form details without data', noData: saysNoData(words) };
  }
  // The filing as the form details prove it. A GSTR-1 whose filing the portal
  // did not confirm is never called Filed: its figures are saved as such, and
  // an ARN or date is sent only when there is one.
  function filingOf(form, unproven) {
    const out = { status: form && form.status === 'FIL' ? 'Filed' : ((form && form.status) || unproven) };
    if (form && form.arn) out.arn = form.arn;
    if (form && form.fil_dt) out.filed_date = ddmmyyyyToIso(String(form.fil_dt).replace(/-/g, '/'));
    return out;
  }
  function unprovenFiling() { return 'Figures pulled (filing not confirmed)'; }
  // No figures came: what the row says. Not filed only when the portal says so;
  // everything else is a failed pull, in the portal's words.
  function noFiguresPatch(what, sum, form) {
    const f = form.data;
    const now = { updated_at: new Date().toISOString() };
    const words = sum.problem || portalWords(sum.json) || 'the portal gave no figures';
    if (f && f.status === 'FIL') {
      const filed = filingOf(f);
      return { ...now, ...(filed.arn ? { arn: filed.arn } : {}), ...(filed.filed_date ? { filed_date: filed.filed_date } : {}),
        status: ('PULL FAILED: ' + what + ' is filed' + (f.arn ? ' (ARN ' + f.arn + ')' : '') + ' but its figures did not come (' + words + ')').slice(0, 500) };
    }
    if (f && f.status) return { ...now, status: 'NOT FILED / NOT FOUND (portal status ' + f.status + ')' };
    if (!sum.problem && saysNoData(words)) return { ...now, status: 'NOT FILED / NOT FOUND' };
    return { ...now, status: ('PULL FAILED: ' + what + ' could not be read (' + words + (form.problem ? '; form details: ' + form.problem : '') + ')').slice(0, 500) };
  }

  // GSTR-3B (filed) — as-filed figures pulled directly from the portal's own
  // JSON API instead of the app's computed/manual draft. Confirmed live
  // (2026-08-21, real filed July 2026-27 return): return.gst.gov.in's
  // api/gstr3b/summary?rtn_prd=MMYYYY returns every table (3.1, 3.1.1, 3.2, 4,
  // 5, 5.1, 6.1) as clean numeric JSON, and api/formdetails?rtn_prd=MMYYYY&
  // rtn_typ=GSTR3B gives the ARN/filed date/status — both same-origin GETs,
  // no dashboard tile clicks or Excel download needed. Confirmed working from
  // the GSTR-3B page itself (reached via View e-Filed Returns); calling it
  // straight from the Returns Dashboard is inferred (session cookies are
  // origin-scoped and rtn_prd is explicit in the query, so no reason it
  // shouldn't), not separately re-confirmed — if it ever 403s/returns empty
  // from here, fall back to searching View e-Filed Returns and clicking
  // through to the gstr3b page first, the way handleReturnPdf already does.
  // Single period per pull (job.period), not a full-history walk like
  // Challans/DRC-03 — this is what the Reports Hub / Documents "Pull" button
  // asks for.
  async function handleGstr3bPull(job, cur, progress) {
    if (!/return\.gst\.gov\.in/.test(location.hostname)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    const [mm, yyyy] = String(job.period || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) { banner('Bad GSTR-3B period.', '#dc2626'); await clearJob(); return; }
    const rtnPrd = String(mm).padStart(2, '0') + yyyy;
    banner('Reading filed GSTR-3B for ' + job.period + '…' + progress);

    const [sum, form] = await Promise.all([
      portalJson('https://return.gst.gov.in/returns/auth/api/gstr3b/summary?rtn_prd=' + rtnPrd),
      formDetailsOf(rtnPrd, 'GSTR3B'),
    ]);
    const summary = sum.json && sum.json.status === 1 && sum.json.data && typeof sum.json.data === 'object' ? sum.json.data : null;

    // 0.21.13: figures whose filing could not be read are not saved as a filed
    // return; a return not filed keeps the portal's own status (NF) as before.
    let patchObj;
    if (summary && form.data) {
      patchObj = {
        ...{ arn: null, filed_date: null }, ...filingOf(form.data, null),
        summary,
        updated_at: new Date().toISOString(),
        // 0.20.0: a pull that wrote figures says when (gst_filed_returns.pulled_at); failures never set it.
        pulled_at: new Date().toISOString(),
      };
    } else if (summary) {
      patchObj = { status: ('PULL FAILED: GSTR-3B figures came, but not whether it is filed (form details: ' + form.problem + ')').slice(0, 500), updated_at: new Date().toISOString() };
    } else if (form.data && form.data.status && form.data.status !== 'FIL' && !sum.problem) {
      patchObj = { ...filingOf(form.data, null), summary: {}, updated_at: new Date().toISOString() };
    } else patchObj = noFiguresPatch('GSTR-3B', sum, form);
    const unsaved = await saveFiledReturn(job, cur, 'GSTR3B', patchObj);
    const failed = /^PULL FAILED/.test(patchObj.status || '');
    if (failed) job.pqFail = 'GSTR-3B ' + job.period + ': ' + patchObj.status;
    debugPanel([
      'STEP: GSTR-3B (filed)  (' + location.pathname + ')',
      'ARN               : ' + (patchObj.arn || '(none)'),
      'status            : ' + (patchObj.status || '(unknown)'),
    ]);
    if (unsaved) banner('GSTR-3B ' + job.period + ' read, but NOT saved: ' + unsaved + '.' + progress, '#dc2626');
    else if (failed) banner('GSTR-3B ' + job.period + ': ' + patchObj.status + '. Figures held earlier stay.' + progress, '#dc2626');
    else if (!summary || patchObj.status !== 'Filed') banner('GSTR-3B ' + job.period + ' is not filed on the portal (' + (patchObj.status || 'no status') + ').' + progress, '#f59e0b');
    else banner('GSTR-3B ' + job.period + ' → saved ✓.' + progress, '#16a34a');
    await sleep(800);
    await advance(job);
  }

  // GSTR-9 system-computed (annual) — for the Annual Return workspace's
  // 0.11.0 — GSTR-9, read the way the portal's own pages read it.
  //   1. Straight to the Annual Return page (never the Returns dashboard,
  //      which opens on the current FY's return filing).
  //   2. The system-computed figures from details/calc (the page's own GET).
  //   3. When the year is filed, or calc came back without Tables 4–6 (the
  //      portal has not computed an unfiled year yet), the extension selects
  //      the FY on the Annual Return page, presses SEARCH and opens the
  //      GSTR-9: VIEW for a filed return, the system-computed summary for an
  //      unfiled one. inject.js keeps a copy of every GSTR-9 JSON the page
  //      loads; the filed return's Tables 6 and 7 come from there. The
  //      address the extension used to guess for the filed return
  //      (api/gstr9/details) is refused by the portal ("Request Rejected").
  // No save / submit / compute / file is pressed. The NIL question Prepare
  // Online asks is answered No and NEXT pressed (the firm's decision,
  // 14 Oct 2026), which only opens the form.
  // Function declarations, not consts: the job runs from the top of this
  // script before these lines are reached (a const here is not initialised yet).
  function G9_KEY() { return '__gstkG9'; }
  function G9_PAGE() { return 'https://return.gst.gov.in/returns2/auth/annualreturn'; }
  function G9_UI_MS() { return 90000; }
  function g9Captured(since) {
    let list = [];
    try { list = JSON.parse(sessionStorage.getItem(G9_KEY()) || '[]'); } catch (e) { list = []; }
    return list.filter((x) => x && x.at >= since);
  }
  // The tables of a captured answer: {status, data: {...}} or the data itself;
  // a single-table answer (rule42 … at the top) is taken as Table 7.
  function g9Tables(body) {
    // Anywhere in the answer (getDetails nests them): tableN objects, and the
    // rows of Table 6 / Table 7 wherever they sit.
    const out = {};
    const walk = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 6) return;
      if (Array.isArray(o)) { o.forEach((x) => walk(x, depth + 1)); return; }
      if (g9Detail7(o)) g9Merge(out, { table7: o });
      if (g9Detail6(o)) g9Merge(out, { table6: o });
      for (const k of Object.keys(o)) {
        const v = o[k];
        if (/^table\d+[A-Z]?$/i.test(k) && v && typeof v === 'object') g9Merge(out, { [k]: v });
        walk(v, depth + 1);
      }
    };
    walk(body, 0);
    return out;
  }
  function g9ForPeriod(item, retPeriod) {
    const d = item.body && item.body.data && typeof item.body.data === 'object' ? item.body.data : item.body;
    const fp = d && (d.fp || d.ret_period || d.rtn_prd);
    if (fp) return String(fp) === retPeriod;
    // getDetails answers carry no period: taken when loaded during this year's visit.
    return item.url.indexOf(retPeriod) >= 0 || !/ret_period=|rtn_prd=/.test(item.url);
  }
  // A table with figures, not the portal's placeholder ({procRecord5: …} or
  // a bare checksum) that an unopened form answers with (Amber Gum, 15 Oct).
  function g9Real(t) { return !!t && typeof t === 'object' && Object.keys(t).some((k) => !/^(chksum|procRecord\d*|editable)$/i.test(k)); }
  // 0.11.6: figures fetched = Table 4 or Table 6 with content; Table 5 alone
  // (or a placeholder) is not, so the pull goes on to open the form.
  function g9HasCalc(c) { return !!(c && (g9Real(c.table4) || g9Real(c.table6))); }
  // The filed return's summary page carries each table's total only
  // ({camt, iamt, …}); its Table 6 / Table 7 tiles carry the rows.
  // 0.21.15: never Table 6 (it has a row named `other` too), and a Table 7 that came as totals only with 7J equal to
  // 6O is whole: nothing was reversed, so the portal leaves rows 7A to 7H out (seen live 30 Dec 2026).
  function g9Detail7(o) { return !!(o && typeof o === 'object' && !g9Detail6(o)) && (g9Nil7(o) || ['rule37', 'rule39', 'rule42', 'rule43', 'sec17', 'revsl_tran1', 'revsl_trans1', 'other'].some((k) => k in o)); }
  // An answer worth asking for again: the portal's own failure or the network, never "no records".
  function g9TryAgain(state) { return /^error: /.test(state || '') && /EXEC|HTTP 5\d\d|network|fetch|timed? ?out/i.test(state); }
  function g9Nil7(o) {
    const a = o.tab6o; const b = o.net_itc_aval;
    return !!a && !!b && typeof a === 'object' && typeof b === 'object'
      && ['iamt', 'camt', 'samt', 'csamt'].every((h) => Math.abs((Number(a[h]) || 0) - (Number(b[h]) || 0)) < 0.005);
  }
  function g9Detail6(o) { return !!(o && typeof o === 'object' && ['supp_non_rchrg', 'supp_rchrg_unreg', 'supp_rchrg_reg', 'iog', 'ios', 'isd', 'itc_clmd'].some((k) => k in o)); }
  // Put one answer's tables into `into`: a detailed Table 6 / 7 is never
  // replaced by a total, and a total is kept as table6Total / table7Total.
  function g9Merge(into, t) {
    for (const k of Object.keys(t)) {
      const detail = k === 'table7' ? g9Detail7 : k === 'table6' ? g9Detail6 : null;
      if (!detail) { into[k] = t[k]; continue; }
      if (detail(t[k])) into[k] = t[k];
      else into[k + 'Total'] = t[k];
    }
  }
  // 0.11.4: the question Prepare Online asks first ("Do you want to file NIL
  // return for the financial year?"): answered No and NEXT pressed, as the
  // firm decided (14 Oct: its clients' returns are never NIL). No shows the
  // GSTR-9 with its figures, which is what makes the portal compute Tables 4
  // to 6; NEXT only opens the form, nothing is filed.
  // 0.12.0: written against the portal's own pages (saved by the firm,
  // 15 Oct 2026).
  //  - Questions page (form name="questionPage"): "Do you want to file a Nil
  //    return?" is the radio pair #nilyes / #nilno (name="nil", value Y / N,
  //    ng-model questions.q1). NEXT is the form's submit button, disabled
  //    until questions.q1 is set.
  //  - After NEXT: /returns2/auth/gstr9/dashboard, whose tiles read "₹-" until
  //    the portal has computed the year, and whose button "Download GSTR-9
  //    System computed summary (PDF)" (ng-click getPdfData_gstr9_System())
  //    makes the page load the system-computed figures.
  // Returns 'answered' (No set, NEXT pressed), 'pending' (No set, NEXT still
  // disabled) or false (not the questions page). What it saw goes on
  // g9AnswerNilNo.seen for the row's diagnosis.
  function g9QuestionsPage() { return !!(document.querySelector('form[name="questionPage"]') || document.getElementById('nilno')); }
  function g9AnswerNilNo() {
    const no = document.getElementById('nilno') || document.querySelector('input[type="radio"][name="nil"][value="N"]');
    if (!no) return false;
    if (!no.checked) no.click();
    if (!no.checked) { const lab = document.querySelector('label[for="nilno"]'); if (lab) lab.click(); }
    const next = document.querySelector('form[name="questionPage"] button[type="submit"]')
      || $$('button').find((b) => /^NEXT$/.test(btnText(b)));
    const off = !next || next.disabled || next.getAttribute('disabled') !== null;
    g9AnswerNilNo.seen = '#nilno checked=' + no.checked + ' · NEXT ' + (next ? (off ? 'disabled' : 'active') : 'not found');
    if (next && !off) { next.click(); return 'answered'; }
    return 'pending';
  }
  function g9OnDashboard() { return /\/gstr9\/dashboard/.test(location.pathname) || !!g9SystemSummaryButton(); }
  function g9SystemSummaryButton() {
    return document.querySelector('button[data-ng-click="getPdfData_gstr9_System()"], button[ng-click="getPdfData_gstr9_System()"]')
      || $$('button').find((b) => /SYSTEM\s+COMPUTED\s+SUMMARY/i.test(oneLine(b.textContent || '')));
  }

  // The Table 7 tile ("7. Details of ITC reversed and ineligible ITC …").
  function g9Table7Tile() {
    const c = $$('a, button, li, div, span, p, h4, h5, td, label').filter((e) => {
      if (e.offsetParent === null) return false;
      const t = oneLine(e.textContent || '');
      return t.length < 220 && /revers/i.test(t) && /(^|[^0-9.])7[\s.)]/.test(' ' + t) && !/\b(9C|9A)\b/.test(t);
    });
    c.sort((a, b) => oneLine(a.textContent).length - oneLine(b.textContent).length);
    const e = c[0];
    if (!e) return null;
    return e.closest('a, button, [ng-click], [data-ng-click], .tile, .card, .panel') || e;
  }
  function visibleButtons() {
    return $$('button, a.btn, input[type=button], a').filter((b) => b.offsetParent !== null && !b.disabled);
  }
  function btnText(b) { return oneLine(b.value || b.textContent || '').toUpperCase(); }
  // The GSTR-9 tile's buttons (not 9A / 9C): the smallest box whose heading says GSTR-9.
  function g9TileButtons() {
    const heads = $$('h1,h2,h3,h4,h5,p,span,div,strong,b').filter((e) => e.offsetParent !== null && /^\s*GSTR[\s-]*9\s*$/i.test(e.textContent || ''));
    for (const h of heads) {
      let box = h.parentElement;
      for (let i = 0; box && i < 6; i++, box = box.parentElement) {
        const btns = [...box.querySelectorAll('button, a.btn, input[type=button]')].filter((b) => b.offsetParent !== null && !b.disabled);
        if (btns.length) return btns;
      }
    }
    return visibleButtons();
  }

  async function handleGstr9Pull(job, cur, progress) {
    if (!/return\.gst\.gov\.in/.test(location.hostname)) { location.href = G9_PAGE(); return; }
    const failGstr9 = async (reason) => {
      job.pqFail = 'GSTR-9 ' + job.period + ': ' + reason;
      // 0.21.17: last year's filed-only read says so on the filed row, never on the system-computed one.
      if (job.want && job.want.filedOnly) {
        try {
          const at = new Date().toISOString();
          const held = await GSTKdb.getFiledReturnHead(cur.clientId, job.period, 'GSTR9_FILED');
          await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR9_FILED', held && /^Filed/.test(held.status || '')
            ? { last_error: 'PULL FAILED: ' + reason, last_error_at: at, updated_at: at } : { status: 'PULL FAILED: ' + reason, updated_at: at });
        } catch (e2) { /* diagnostic only */ }
        return;
      }
      try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR9_CALC', { status: 'PULL FAILED: ' + reason, updated_at: new Date().toISOString() }); } catch (e2) { /* diagnostic only */ }
    };
    const [mm, yyyy] = String(job.period || '').split('/').map((n) => parseInt(n, 10));
    if (mm !== 3 || !yyyy) {
      banner('Bad GSTR-9 period "' + job.period + '" (expected 03/YYYY).', '#dc2626');
      await sleep(1500);
      await advance(job);
      return;
    }
    const retPeriod = '03' + yyyy;
    const fyLabel = (yyyy - 1) + '-' + String(yyyy).slice(-2);
    const gstin = cur.creds && cur.creds.gstin;
    if (!gstin) {
      banner('No GSTIN on record for ' + cur.creds.name + ' — GSTR-9 skipped.' + progress, '#dc2626');
      await failGstr9('no GSTIN on record for this client');
      await sleep(1500);
      await advance(job);
      return;
    }
    if (!/returns2\/auth\/annualreturn/.test(location.pathname) && !(job.g9 && job.g9.period === job.period && job.g9.opened)) {
      location.href = G9_PAGE();
      return;
    }
    if (!job.g9 || job.g9.period !== job.period) {
      job.g9 = { period: job.period, since: Date.now() };
      await setJob(job);
    }
    const g9 = job.g9;
    await sleep(2500); // let the page's own scripts set the session up

    const getJson = async (u) => {
      try {
        const r = await fetch(u, { credentials: 'include', headers: { Accept: 'application/json' } });
        const text = await r.text();
        let j = null;
        try { j = JSON.parse(text); } catch (e) { /* HTML */ }
        if (r.ok && j && j.status === 1 && j.data && typeof j.data === 'object') return { data: j.data };
        if (j && j.error) return { err: String(j.error.message || j.error.errorCode || JSON.stringify(j.error)).slice(0, 200) };
        return { err: 'HTTP ' + r.status + (j ? ' (status ' + j.status + ')' : ', not JSON') };
      } catch (e) { return { err: (e && e.message) || 'network error' }; }
    };
    const calcUrl = 'https://return.gst.gov.in/returns2/auth/api/gstr9/details/calc?ret_period=' + retPeriod + '&gstin=' + encodeURIComponent(gstin);
    let form = null;
    try {
      const fr = await fetch('https://return.gst.gov.in/returns/auth/api/formdetails?rtn_prd=' + retPeriod + '&rtn_typ=GSTR9', { credentials: 'include' });
      if (fr.ok) { const fj = await fr.json(); if (fj && fj.status === 1) form = fj.data; }
    } catch (e) { /* only ARN / filed date / status come from here */ }
    const isFiled = !!(form && form.status === 'FIL');

    // 0.21.17: last year's filed return (want.filedOnly): a year not filed is
    // never opened with Prepare Online. Its filed status is saved and the Pull
    // goes on; a status that could not be read is a failure, never "not filed".
    const filedOnly = !!(job.want && job.want.filedOnly);
    if (filedOnly && !isFiled) {
      const answer = await annualFormDetails(retPeriod, 'GSTR9');
      const patch = annualStatusPatch('GSTR9', answer, new Date().toISOString(), EXT_VERSION);
      if (patch.status !== 'Filed') {
        delete job.g9;
        const unsaved = await otherLogin(job, cur, null, true) || await saveFiledReturn(job, cur, 'GSTR9_STATUS', patch);
        if (!answer.data) job.pqFail = 'GSTR-9 FY ' + fyLabel + ': ' + patch.status;
        banner('GSTR-9 FY ' + fyLabel + ': ' + (answer.data ? 'not filed on the portal (' + patch.status + '), so there is nothing to read' : patch.status)
          + (unsaved ? ' · not saved: ' + unsaved : '') + '.' + progress, answer.data && !unsaved ? '#f59e0b' : '#dc2626');
        await sleep(1200);
        await advance(job);
        return;
      }
      // Filed after all: the first answer did not come. Read again from the top.
      job.g9FormTries = (job.g9FormTries || 0) + 1;
      if (job.g9FormTries <= 2) { await setJob(job); await sleep(1500); location.href = G9_PAGE(); return; }
      delete job.g9;
      delete job.g9FormTries;
      job.pqFail = 'GSTR-9 FY ' + fyLabel + ': filed, but its form details did not come twice';
      banner(job.pqFail + '.' + progress, '#dc2626');
      await advance(job);
      return;
    }

    // What the page has loaded for this year so far (this visit and any before).
    const merged = () => {
      const calc = {};
      const filed = {};
      const urls = [];
      const raw = [];
      for (const it of g9Captured(g9.since)) {
        if (!g9ForPeriod(it, retPeriod)) continue;
        urls.push(it.url.replace(/^https:\/\/[^/]+/, '').split('?')[0]);
        // The page's own answers, kept as they came (not the summary or calc,
        // which are saved anyway), so a new shape can be read without a new pull.
        if (!/summary|calc|formdetails|questions/i.test(it.url)) raw.push({ url: it.url.replace(/^https:\/\/[^/]+/, ''), body: it.body });
        const t = g9Tables(it.body);
        if (/calc/i.test(it.url)) Object.assign(calc, t);
        else g9Merge(filed, t);
      }
      return { calc, filed, urls: [...new Set(urls)], raw };
    };

    let calcRes = await getJson(calcUrl);
    let calc = calcRes.data || null;
    // 0.11.5: the GSTR-9 form loads each table from
    //   api/gstr9/getDetails?gstin=…&ret_period=…&sec_name=TABLE7
    // (seen on the portal's own view, 14 Oct), in the same layout as
    // details/calc. Asked directly: Tables 6 and 7 of a filed return, and
    // Tables 4, 5, 6, 8 and 9 of a year whose system-computed calc came back
    // without them (an unfiled year). Answers also go into the page store,
    // so they are kept in _captures and read like the page's own.
    const g9Sections = async (secs) => {
      const got = {};
      for (const sec of secs) {
        const u = 'https://return.gst.gov.in/returns2/auth/api/gstr9/getDetails?gstin=' + encodeURIComponent(gstin) + '&ret_period=' + retPeriod + '&sec_name=' + sec;
        try {
          const r = await fetch(u, { credentials: 'include', headers: { Accept: 'application/json' } });
          const t = await r.text();
          let j = null;
          try { j = JSON.parse(t); } catch (e) { /* HTML */ }
          if (!j || typeof j !== 'object') continue;
          let list = [];
          try { list = JSON.parse(sessionStorage.getItem(G9_KEY()) || '[]'); } catch (e) { list = []; }
          list.push({ url: u + '&_gstk=direct', at: Date.now(), body: j });
          sessionStorage.setItem(G9_KEY(), JSON.stringify(list.slice(-40)));
          if (j.status !== 1 || !j.data || typeof j.data !== 'object') continue;
          const key = 'table' + sec.replace(/^TABLE/i, '');
          const t2 = g9Tables(j.data);
          got[key] = t2[key] || j.data[key] || j.data;
        } catch (e) { /* the page's own call is the fallback */ }
      }
      return got;
    };
    const fromSections = async () => {
      const got = await g9Sections(['TABLE4', 'TABLE5', 'TABLE6', 'TABLE8', 'TABLE9']);
      const c = { table4: got.table4, table5: got.table5, table6: got.table6, table8: got.table8, table9: got.table9 };
      Object.keys(c).forEach((k) => { if (!c[k]) delete c[k]; });
      return g9HasCalc(c) ? Object.assign({ fp: retPeriod, gstin }, calc || {}, c, { _from: 'getDetails' }) : null;
    };
    if (isFiled) await g9Sections(['TABLE6', 'TABLE7']);
    // 0.21.2: the tables GSTR-9C checks against the filed GSTR-9 (5Q = 5N + 10 − 11,
    // 7F = 4N − 4G − 4G1 + 10 − 11, 9Q = Table 9 + Table 14 paid, 12E / 14S = 7J), read
    // from the filed return's own sections. Each answer is kept as it came (procRecordN
    // peeled), with how it went: 'ok', 'none' (the portal's "No Records found", a nil
    // table) or the error. The section names of Tables 10 and 14 are not confirmed live,
    // so the likely spellings are each asked once until one answers.
    let g9cSecs = null;
    if (isFiled) {
      g9cSecs = { _ext: EXT_VERSION, _read: {} };
      const askSec = async (sec) => {
        const u = 'https://return.gst.gov.in/returns2/auth/api/gstr9/getDetails?gstin=' + encodeURIComponent(gstin) + '&ret_period=' + retPeriod + '&sec_name=' + sec;
        try {
          const r = await fetch(u, { credentials: 'include', headers: { Accept: 'application/json' } });
          const t = await r.text();
          let j = null;
          try { j = JSON.parse(t); } catch (e) { /* HTML */ }
          if (!j || typeof j !== 'object') return { state: 'error: HTTP ' + r.status + ', not JSON' };
          if (j.status === 1 && j.data && typeof j.data === 'object') {
            let d = j.data;
            const keys = Object.keys(d);
            if (keys.length === 1 && /^procRecord/i.test(keys[0]) && d[keys[0]] && typeof d[keys[0]] === 'object') d = d[keys[0]];
            return { state: 'ok', data: d };
          }
          const code = j.error && (j.error.errorCode || '');
          const msg = j.error && (j.error.message || '');
          if (/RT-9AS-1002/.test(code) || /no records found/i.test(msg)) return { state: 'none' };
          return { state: 'error: ' + String(code || msg || 'status ' + j.status).slice(0, 120) };
        } catch (e) { return { state: 'error: ' + ((e && e.message) || 'network error') }; }
      };
      // 0.21.18: Table 8 too (8C of last year's return is this year's Annexure-4 clause 8).
      const plan = [['table4', ['TABLE4']], ['table5', ['TABLE5']], ['table8', ['TABLE8']], ['table9', ['TABLE9']], ['table10', ['TABLE10', 'TABLE10TO13', 'TABLE10_13']], ['table14', ['TABLE14']]];
      for (const [key, names] of plan) {
        let last = null;
        for (const sec of names) {
          let a = await askSec(sec);
          if (g9TryAgain(a.state)) { await sleep(2000); a = await askSec(sec); }
          last = { sec, state: a.state };
          if (a.state === 'ok') { g9cSecs[key] = a.data; break; }
          if (a.state === 'none') break;
        }
        g9cSecs._read[key] = last;
      }
      g9cSecs._at = new Date().toISOString();
    }
    if (!g9HasCalc(calc)) { const c = await fromSections(); if (c) calc = c; }
    let seen = merged();
    const needFiled = () => isFiled && !g9Detail7(seen.filed.table7);
    const needCalc = () => !filedOnly && !g9HasCalc(calc) && !g9HasCalc(seen.calc);

    // Open the GSTR-9 on the Annual Return page and let the page load it.
    if (needFiled() || needCalc()) {
      if (!g9.opened) {
        banner('GSTR-9 FY ' + fyLabel + ': opening it on the Annual Return page…' + progress);
        const sel = await selectWhereOption(fyLabel, { timeout: 15000 })
          || await selectWhereOption((yyyy - 1) + '-' + yyyy, { timeout: 3000 });
        if (sel) {
          await sleep(500);
          const search = visibleButtons().find((b) => /^SEARCH$/.test(btnText(b)));
          if (search) search.click();
          await sleep(3500);
        }
        const btns = g9TileButtons();
        const pick = isFiled
          ? (btns.find((b) => /^VIEW( GSTR[\s-]*9)?$/.test(btnText(b))) || btns.find((b) => /VIEW/.test(btnText(b)) && !/9C|9A/.test(btnText(b))))
          : btns.find((b) => /PREPARE[\s-]*ONLINE/.test(btnText(b)));
        if (!isFiled) { g9.prepTried = !!pick; g9.prepState = pick ? 'pressed' : 'not found on the Annual Return page'; }
        g9.opened = true;
        g9.openedAt = Date.now();
        g9.clicked = pick ? btnText(pick) : null;
        g9.buttons = btns.map(btnText).filter(Boolean).slice(0, 14).join(' | ');
        await setJob(job);
        if (pick) pick.click();
      }
      // Wait for the page to load what we need (it may navigate; the job resumes here).
      const until = () => (g9.openedAt || Date.now()) + G9_UI_MS() + (isFiled ? 0 : 150000);
      let tileTries = g9.tileTries || 0;
      let ticks = 0;
      while (Date.now() < until() && (needFiled() || needCalc())) {
        await sleep(1500);
        ticks += 1;
        seen = merged();
        // An unfiled year: PREPARE-ONLINE (pressed above) opens the questions
        // page; No + NEXT opens the dashboard; there the system-computed
        // summary button makes the page load the figures. The page navigates
        // between these, and the job resumes here on each.
        if (!isFiled && needCalc()) {
          if (!g9.prepTried && Date.now() - g9.openedAt > 6000) {
            const prep = g9TileButtons().find((b) => /PREPARE[\s-]*ONLINE/.test(btnText(b)));
            g9.prepTried = true;
            g9.prepState = prep ? 'pressed' : 'not found';
            await setJob(job);
            if (prep) { banner('GSTR-9 FY ' + fyLabel + ': opening Prepare Online…' + progress, '#f59e0b'); prep.click(); }
          } else if (g9QuestionsPage() && (g9.nilAnswered || 0) < 20) {
            const r = g9AnswerNilNo();
            g9.nilAnswered = (g9.nilAnswered || 0) + 1;
            g9.nilState = r || g9.nilState;
            g9.nilSeen = g9AnswerNilNo.seen || g9.nilSeen || '';
            await setJob(job);
            banner('GSTR-9 FY ' + fyLabel + (r === 'answered'
              ? ': answered "No" to "Do you want to file a Nil return?" and pressed NEXT…'
              : ': chose "No"; waiting for NEXT to become active…') + progress);
          } else if (g9OnDashboard() && !g9.sysClicked) {
            const sys = g9SystemSummaryButton();
            g9.sysClicked = sys ? 'pressed' : 'not found';
            g9.dashboardAt = Date.now();
            await setJob(job);
            if (sys) { banner('GSTR-9 FY ' + fyLabel + ': reading the system-computed summary…' + progress); sys.click(); }
          }
          if (ticks % 3 === 0) {
            const again = await getJson(calcUrl);
            if (again.data && g9HasCalc(again.data)) { calc = again.data; break; }
            if (g9.sysClicked) { const c = await fromSections(); if (c) { calc = c; break; } }
          }
        }
        // A filed GSTR-9 shows its tables as tiles; the summary carries only
        // Table 7's total, so open the Table 7 tile for its rows (7A to 7H).
        if (needFiled() && tileTries < 3 && Date.now() - g9.openedAt > 8000 + tileTries * 12000) {
          const t7 = g9Table7Tile();
          tileTries += 1;
          g9.tileTries = tileTries;
          g9.tile = t7 ? oneLine(t7.textContent || '').slice(0, 80) : 'not found';
          await setJob(job);
          if (t7) { banner('GSTR-9 FY ' + fyLabel + ': opening Table 7 for its rows…' + progress); t7.click(); }
        }
      }
      if (needCalc()) {
        // Opening the GSTR-9 makes the portal compute an unfiled year; ask again.
        calcRes = await getJson(calcUrl);
        if (calcRes.data && g9HasCalc(calcRes.data)) calc = calcRes.data;
      }
    }

    if (!g9HasCalc(calc) && g9HasCalc(seen.calc)) calc = Object.assign({ fp: retPeriod, gstin }, calc || {}, seen.calc);
    // 0.21.11: the HSN summary the portal auto-populates in GSTR-9 Tables 17 (outward,
    // from GSTR-1 / 1A Table 12) and 18 (inward), saved with the system-computed figures so
    // the working's Tables 17 / 18 fill from it (the app keeps them editable). Taken from the
    // calc or the page's own answers when they carry it, else asked by getDetails
    // (sec_name TABLE17 / TABLE18, the spelling of Tables 4 to 9; not yet confirmed live).
    // How each went is kept on calc._hsnRead: 'ok', 'none' (nil table) or the error.
    if (calc) {
      const hsnRead = {};
      for (const [key, sec] of [['table17', 'TABLE17'], ['table18', 'TABLE18']]) {
        if (g9Real(calc[key])) { hsnRead[key] = 'ok (system computed)'; continue; }
        if (g9Real(seen.calc[key]) || g9Real(seen.filed[key])) { calc[key] = seen.calc[key] || seen.filed[key]; hsnRead[key] = 'ok (page)'; continue; }
        const u = 'https://return.gst.gov.in/returns2/auth/api/gstr9/getDetails?gstin=' + encodeURIComponent(gstin) + '&ret_period=' + retPeriod + '&sec_name=' + sec;
        // 0.21.15: asked again when the portal answers with its own error (GSTN-EXEC1003 on one pull, the table on
        // the next, 30 Dec 2026): the save replaces the row, so one bad answer took the HSN summary held away.
        for (let go = 0; go < 3; go += 1) {
          if (go) await sleep(2000);
          try {
            const r = await fetch(u, { credentials: 'include', headers: { Accept: 'application/json' } });
            const t = await r.text();
            let j = null;
            try { j = JSON.parse(t); } catch (e) { /* HTML */ }
            if (!j || typeof j !== 'object') { hsnRead[key] = 'error: HTTP ' + r.status + ', not JSON'; if (g9TryAgain(hsnRead[key])) continue; break; }
            if (j.status === 1 && j.data && typeof j.data === 'object') {
              const found = g9Tables(j.data)[key];
              let d = found || j.data;
              const ks = Object.keys(d);
              if (ks.length === 1 && /^procRecord/i.test(ks[0]) && d[ks[0]] && typeof d[ks[0]] === 'object') d = d[ks[0]];
              calc[key] = d;
              hsnRead[key] = 'ok (getDetails ' + sec + ')';
              break;
            }
            const code = j.error && (j.error.errorCode || '');
            const msg = j.error && (j.error.message || '');
            hsnRead[key] = (/RT-9AS-1002/.test(code) || /no records found/i.test(msg)) ? 'none' : 'error: ' + String(code || msg || 'status ' + j.status).slice(0, 120);
          } catch (e) { hsnRead[key] = 'error: ' + ((e && e.message) || 'network error'); }
          if (!g9TryAgain(hsnRead[key])) break;
        }
      }
      calc._hsnRead = Object.assign(hsnRead, { _ext: EXT_VERSION, _at: new Date().toISOString() });
    }
    const how = 'pressed ' + (g9.clicked || 'nothing (buttons seen: ' + (g9.buttons || 'none') + ')')
      + (isFiled ? ' · Table 7 tile: ' + (g9.tile || 'not tried') : '')
      + (isFiled ? '' : ' · Prepare Online ' + (g9.prepState || 'not tried')
        + ' · NIL question: ' + (g9.nilState === 'answered' ? 'No + NEXT pressed' : g9.nilState === 'pending' ? 'No chosen, NEXT stayed disabled' : 'questions page not reached')
        + (g9.nilSeen ? ' (' + g9.nilSeen + ')' : '')
        + ' · dashboard: ' + (g9.sysClicked ? 'system-computed summary ' + g9.sysClicked : 'not reached'))
      + ' · page loaded: ' + (seen.urls.join(', ') || 'nothing');
    const hasFiled = ['table6', 'table7', 'table6Total', 'table7Total'].some((k) => seen.filed[k]);
    const rawKept = JSON.stringify(seen.raw).length < 400000 ? seen.raw : seen.raw.map((r) => ({ url: r.url, body: '(too large)' }));
    // 0.21.2: the GSTR-9C sections alone are worth keeping too (Table 7's tile may not have loaded).
    const g9cHas = !!(g9cSecs && ['table4', 'table5', 'table9'].some((k) => g9cSecs[k]));
    const filed = isFiled && (hasFiled || g9cHas) ? Object.assign({ fp: retPeriod, gstin }, seen.filed, { _read: how, _captures: rawKept }, g9cSecs ? { g9cSections: g9cSecs } : {}) : null;

    const arn = (form && form.arn) || null;
    const filedOn = (form && form.fil_dt) || null;
    const status = form ? (form.status === 'FIL' ? 'Filed' : (form.status ? String(form.status) : 'Not filed')) : (arn ? 'Filed' : 'Not filed');
    delete job.g9;
    await setJob(job);
    if (filedOnly ? !filed : (!calc && !filed)) {
      banner('GSTR-9 FY ' + fyLabel + ': the portal gave no figures (' + (calcRes.err || 'empty') + '). ' + how + progress, '#dc2626');
      await failGstr9((calcRes.err || 'no figures') + ' · ' + how);
      await sleep(2500);
      await advance(job);
      return;
    }
    const other9 = await otherLogin(job, cur, null, true);
    if (other9) { banner(other9 + progress, '#dc2626'); await failGstr9(other9); await sleep(2500); await advance(job); return; }
    const base = { arn, filed_date: filedOn ? ddmmyyyyToIso(String(filedOn).replace(/-/g, '/')) : null, status, updated_at: new Date().toISOString(), pulled_at: new Date().toISOString() };
    try {
      if (calc && !filedOnly) {
        await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR9_CALC', {
          ...base, summary: g9HasCalc(calc) ? calc : Object.assign({}, calc, { _captures: seen.raw.slice(0, 20) }),
          status: g9HasCalc(calc) ? status : status + ' · system-computed Tables 4 to 6 not yet available on the portal · ' + how,
        });
      }
      if (filed) {
        await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR9_FILED', {
          ...base, summary: filed,
          status: g9Detail7(filed.table7) ? status : status + ' · Table 7 ' + (hasFiled ? 'total only (its rows did not load)' : 'not loaded') + ' · ' + how,
        });
      }
      else if (isFiled) await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR9_FILED', { status: 'PULL FAILED: Table 7 not loaded · ' + how, updated_at: new Date().toISOString() });
    } catch (e) {
      job.pqFail = 'GSTR-9 FY ' + fyLabel + ': read, but not saved: ' + ((e && e.message) || 'unknown error');
      banner('GSTR-9: read from the portal but could not be saved (' + ((e && e.message) || 'unknown error') + ').' + progress, '#dc2626');
      await sleep(2000);
      await advance(job);
      return;
    }
    debugPanel([
      'STEP: GSTR-9  (' + location.pathname + ')',
      'ret_period        : ' + retPeriod + ' · ' + status,
      'system computed   : ' + (calc ? ['table4', 'table5', 'table6', 'table8', 'table9'].filter((k) => calc[k]).join(', ') : '(not read)'),
      'filed return      : ' + (filed ? Object.keys(filed).filter((k) => /^table/.test(k)).join(', ') : '(not read)'),
      'HSN 17 / 18       : ' + (calc && calc._hsnRead ? (calc._hsnRead.table17 || '-') + ' / ' + (calc._hsnRead.table18 || '-') : '(not read)'),
      'page loaded       : ' + (seen.urls.join(', ') || '(nothing)'),
    ]);
    banner('GSTR-9 FY ' + fyLabel + ' → saved ✓' + (filed && g9Detail7(filed.table7) ? ' (with Table 7 rows of the filed return)' : filed ? ' (filed return: table totals only)' : '') + '. Review it in GST Keeper.' + progress, '#16a34a');
    await sleep(800);
    await advance(job);
  }

  // ── 0.20.2: GSTR-9 / GSTR-9C filed status (mode annual_status_pull) ─────────
  // For the Annual Return dashboard: per client and FY (job.period = the FY's
  // closing March, 03/YYYY) the portal's formdetails for GSTR9 and GSTR9C, one
  // row each in gst_filed_returns (GSTR9_STATUS, GSTR9C_STATUS). GET only:
  // nothing on the portal is pressed, saved or filed. GSTR9 formdetails is
  // confirmed live (FIL with arn / fil_dt, or NF); rtn_typ=GSTR9C is not, so the
  // portal's answer (or the error) is kept in summary.raw as it came.
  // Pure: what to write for one answer. answer = { data } (a status:1 answer)
  // or { err, raw } (anything else). The test reads this from the source.
  function annualStatusPatch(rtnTyp, answer, nowIso, extVersion) {
    const dateIso = (s) => {
      const m = String(s || '').trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
      return m ? m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0') : null;
    };
    const base = { source: 'formdetails', rtn_typ: rtnTyp, ext_version: extVersion || null, read_at: nowIso };
    if (!answer || !answer.data || typeof answer.data !== 'object') {
      const err = String((answer && answer.err) || 'no answer from the portal').replace(/\s+/g, ' ').trim().slice(0, 300);
      // A failure carries no arn / filed_date, so an earlier read's stay as they were.
      return { status: 'PULL FAILED: ' + err, updated_at: nowIso,
        summary: Object.assign(base, { portal_status: null, error: err, raw: answer && answer.raw !== undefined ? answer.raw : null }) };
    }
    const d = answer.data;
    const code = d.status == null || d.status === '' ? null : String(d.status).trim();
    const arn = d.arn ? String(d.arn).trim().toUpperCase() : null;
    let status;
    if (code === 'FIL' || (!code && arn)) status = 'Filed';
    else if (code === 'NF') status = 'Not filed';
    else if (code) status = 'Portal status ' + code;
    else status = 'Not filed';
    return { status, arn, filed_date: dateIso(d.fil_dt), updated_at: nowIso, pulled_at: nowIso,
      summary: Object.assign(base, { portal_status: d.status == null ? null : d.status, raw: d }) };
  }

  async function annualFormDetails(retPeriod, rtnTyp) {
    const u = 'https://return.gst.gov.in/returns/auth/api/formdetails?rtn_prd=' + retPeriod + '&rtn_typ=' + rtnTyp;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 20000);
    try {
      const r = await fetch(u, { credentials: 'include', headers: { Accept: 'application/json' }, signal: ctl.signal });
      const text = await r.text();
      let j = null;
      try { j = JSON.parse(text); } catch (e) { /* HTML or empty */ }
      if (!j || typeof j !== 'object') {
        const snip = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
        if (/request rejected/i.test(text)) return { err: 'the portal refused the request (Request Rejected page, HTTP ' + r.status + ')', raw: { http: r.status, text: snip } };
        return { err: 'HTTP ' + r.status + ', not JSON' + (/<html|<!doctype/i.test(text) ? ' (an HTML page: the session may have ended)' : ''), raw: { http: r.status, text: snip } };
      }
      if (r.ok && j.status === 1 && j.data && typeof j.data === 'object') return { data: j.data };
      const why = j.error ? String(j.error.message || j.error.errorCode || JSON.stringify(j.error)) : (j.status === 1 ? 'status 1 without data' : 'status ' + j.status);
      return { err: 'HTTP ' + r.status + ': ' + why, raw: j };
    } catch (e) {
      return { err: e && e.name === 'AbortError' ? 'no answer in 20 s' : ((e && e.message) || 'network error'), raw: null };
    } finally { clearTimeout(t); }
  }

  async function handleAnnualStatus(job, cur, progress) {
    if (!/return\.gst\.gov\.in/.test(location.hostname)) { location.href = G9_PAGE(); return; }
    const period = String(job.period || '');
    if (!/^03\/\d{4}$/.test(period)) {
      banner('Bad annual return period "' + period + '" (expected 03/YYYY) — skipped.' + progress, '#dc2626');
      await sleep(1500);
      await advance(job);
      return;
    }
    const yyyy = parseInt(period.slice(3), 10);
    const retPeriod = '03' + yyyy;
    const fyLabel = (yyyy - 1) + '-' + String(yyyy).slice(-2);
    banner('FY ' + fyLabel + ': reading the GSTR-9 / 9C filed status…' + progress);
    await sleep(2500); // let the page's own scripts set the session up
    const lines = ['STEP: GSTR-9 / 9C filed status  (' + location.pathname + ')', 'rtn_prd           : ' + retPeriod];
    const said = [];
    let failed = 0;
    // 0.21.17: a status names no GSTIN, so the login is asked before it is saved.
    const other = await otherLogin(job, cur, null, true);
    if (other) { banner('FY ' + fyLabel + ' filed status: ' + other + progress, '#dc2626'); await sleep(2000); await advance(job); return; }
    for (const [rtnTyp, rowType, label] of [['GSTR9', 'GSTR9_STATUS', 'GSTR-9'], ['GSTR9C', 'GSTR9C_STATUS', 'GSTR-9C']]) {
      const answer = await annualFormDetails(retPeriod, rtnTyp);
      const now = new Date().toISOString();
      const patch = annualStatusPatch(rtnTyp, answer, now, EXT_VERSION);
      if (!answer.data) failed++;
      let saved = true;
      try { await GSTKdb.upsertFiledReturn(cur.clientId, period, rowType, patch); }
      catch (e) { saved = false; failed++; lines.push(rowType + ' NOT SAVED: ' + ((e && e.message) || 'unknown error')); }
      const shown = patch.status + (patch.arn ? ' · ARN ' + patch.arn : '') + (patch.filed_date ? ' · ' + patch.filed_date : '');
      said.push(label + ': ' + shown + (saved ? '' : ' (not saved)'));
      lines.push((rtnTyp + '            ').slice(0, 18) + ': ' + shown);
      lines.push('  portal answered  : ' + JSON.stringify(answer.data || { err: answer.err, raw: answer.raw }).slice(0, 400));
    }
    debugPanel(lines);
    if (failed) job.pqFail = 'FY ' + fyLabel + ' filed status: ' + said.join(' · ');
    banner('FY ' + fyLabel + ' → ' + said.join(' · ') + progress, failed ? '#d97706' : '#16a34a');
    await sleep(1200);
    await advance(job);
  }

  // ── 0.20.3: one client's filed GSTR-9 / GSTR-9C PDF (mode annual_pdf_pull) ─
  // The Annual Return home's per-client Pull (a row's button, or a client's
  // working). For the year ending job.period (03/YYYY) it first reads the
  // filed status as annual_status_pull does (formdetails, rows GSTR9_STATUS /
  // GSTR9C_STATUS), then for each return the portal shows filed: on the Annual
  // Return page it picks the FY, presses SEARCH, then the return's VIEW, and
  // on the return's page presses its "Download … (PDF)" button. The PDF the
  // page builds (inject.js's Blob hook) is kept only when it shows the
  // return's ARN (filedpdf.js) and is stored at return-pdfs/<client>/03-YYYY/
  // with a new name each pull (never over an earlier file), on the rows
  // GSTR9_PDF / GSTR9C_PDF (summary.pdf_url). Nothing on the portal is saved,
  // submitted or filed. Not seen live when written: what the page showed
  // (its buttons, the PDF's first words) goes on the row, so a miss says why.
  function apdfForms() { return [
    { rtnTyp: 'GSTR9', returnType: 'GSTR-9', pdfRow: 'GSTR9_PDF', head: /^\s*GSTR[\s-]*9\s*$/i },
    { rtnTyp: 'GSTR9C', returnType: 'GSTR-9C', pdfRow: 'GSTR9C_PDF', head: /^\s*GSTR[\s-]*9C\s*$/i },
  ]; }
  // The buttons of one return's tile on the Annual Return page: the smallest
  // box whose heading names that return (GSTR-9 is never the 9A / 9C tile).
  function apdfTileButtons(head) {
    const heads = $$('h1,h2,h3,h4,h5,p,span,div,strong,b,label').filter((e) => e.offsetParent !== null && head.test(e.textContent || ''));
    for (const h of heads) {
      let box = h.parentElement;
      for (let i = 0; box && i < 6; i++, box = box.parentElement) {
        const btns = [...box.querySelectorAll('button, a.btn, input[type=button]')].filter((b) => b.offsetParent !== null && !b.disabled);
        if (btns.length) return btns;
      }
    }
    return [];
  }
  // The return page's own PDF download: "DOWNLOAD FILED GSTR-9 (PDF)" and the
  // like; never the system-computed summary, Table 8A, an Excel or a JSON.
  function apdfPdfButton(form) {
    const other = form.rtnTyp === 'GSTR9' ? /9C|9A/ : /\b9A\b/;
    const c = visibleButtons().filter((b) => {
      const t = btnText(b);
      return t.length < 90 && /PDF/.test(t) && /DOWNLOAD|PREVIEW|VIEW|PRINT/.test(t)
        && !/SYSTEM|COMPUTED|8A|EXCEL|JSON|DRAFT/.test(t) && !other.test(t.replace(/GSTR[\s-]*9(?![A-Z0-9])/g, ''));
    });
    c.sort((a, b) => (/FILED/.test(btnText(b)) ? 1 : 0) - (/FILED/.test(btnText(a)) ? 1 : 0));
    return c[0] || null;
  }
  // Pure: the PDF row for one return. outcome = { url, arn, filedDate, note, form, seen }.
  function annualPdfPatch(form, outcome, nowIso, extVersion) {
    const base = { source: 'annual_pdf_pull', rtn_typ: form.rtnTyp, ext_version: extVersion || null, read_at: nowIso,
      pdf_url: outcome.url || null, pdf_form: outcome.form || null, seen: outcome.seen || null };
    if (outcome.url) {
      return { status: 'PDF stored', arn: outcome.arn || null, filed_date: outcome.filedDate || null, updated_at: nowIso, pulled_at: nowIso,
        summary: Object.assign(base, { note: null }) };
    }
    const why = String(outcome.note || 'no PDF came from the portal').replace(/\s+/g, ' ').trim().slice(0, 300);
    return { status: (outcome.notFiled ? 'NOT FILED: ' : 'PDF FAILED: ') + why, arn: outcome.arn || null, filed_date: outcome.filedDate || null,
      updated_at: nowIso, summary: Object.assign(base, { note: why }) };
  }

  async function handleAnnualPdf(job, cur, progress) {
    const APDF_FORMS = apdfForms();
    if (!/return\.gst\.gov\.in/.test(location.hostname)) { location.href = G9_PAGE(); return; }
    const period = String(job.period || '');
    if (!/^03\/\d{4}$/.test(period)) {
      banner('Bad annual return period "' + period + '" (expected 03/YYYY) — skipped.' + progress, '#dc2626');
      await sleep(1500);
      await advance(job);
      return;
    }
    const yyyy = parseInt(period.slice(3), 10);
    const retPeriod = '03' + yyyy;
    const fyLabel = (yyyy - 1) + '-' + String(yyyy).slice(-2);
    if (!job.apdf || job.apdf.period !== period || job.apdf.clientId !== cur.clientId) {
      job.apdf = { period, clientId: cur.clientId, idx: 0, phase: 'status', forms: {} };
      await setJob(job);
    }
    const st = job.apdf;
    const record = async (form, outcome) => {
      const patch = annualPdfPatch(form, outcome, new Date().toISOString(), EXT_VERSION);
      try { await GSTKdb.upsertFiledReturn(cur.clientId, period, form.pdfRow, patch); }
      catch (e) { banner(form.returnType + ' PDF row not saved: ' + ((e && e.message) || e) + progress, '#dc2626'); await sleep(1500); }
      st.forms[form.rtnTyp] = Object.assign({}, st.forms[form.rtnTyp], { done: true, said: patch.status });
    };
    const next = async () => {
      st.idx++;
      st.phase = 'open';
      st.viewAt = null;
      await setJob(job);
      if (st.idx < APDF_FORMS.length) { location.href = G9_PAGE(); return; }
      const said = APDF_FORMS.map((f) => f.returnType + ': ' + ((st.forms[f.rtnTyp] && st.forms[f.rtnTyp].said) || '—')).join(' · ');
      banner('FY ' + fyLabel + ' → ' + said + progress, /FAILED/.test(said) ? '#d97706' : '#16a34a');
      if (/FAILED/.test(said)) job.pqFail = 'FY ' + fyLabel + ': ' + said;
      delete job.apdf;
      await setJob(job);
      await sleep(1500);
      await advance(job);
    };

    // 1. The filed status of both returns (as annual_status_pull), once.
    if (st.phase === 'status') {
      banner('FY ' + fyLabel + ': reading the GSTR-9 / 9C filed status…' + progress);
      await sleep(2500);
      const other = await otherLogin(job, cur, null, true); // 0.21.17: as in handleAnnualStatus
      if (other) { delete job.apdf; banner('FY ' + fyLabel + ' filed PDF: ' + other + progress, '#dc2626'); await sleep(2000); await advance(job); return; }
      for (const form of APDF_FORMS) {
        const answer = await annualFormDetails(retPeriod, form.rtnTyp);
        const patch = annualStatusPatch(form.rtnTyp, answer, new Date().toISOString(), EXT_VERSION);
        try { await GSTKdb.upsertFiledReturn(cur.clientId, period, form.rtnTyp === 'GSTR9' ? 'GSTR9_STATUS' : 'GSTR9C_STATUS', patch); } catch (e) { /* the PDF row still says what happened */ }
        st.forms[form.rtnTyp] = { status: patch.status, arn: patch.arn || null, filedDate: patch.filed_date || null };
      }
      st.phase = 'open';
      await setJob(job);
    }

    const form = APDF_FORMS[st.idx];
    if (!form) { await next(); return; }
    const info = st.forms[form.rtnTyp] || {};
    if (info.status !== 'Filed' || !info.arn) {
      await record(form, { notFiled: info.status === 'Not filed', note: info.status === 'Not filed' ? 'the portal shows it not filed' : 'its filed status could not be read (' + (info.status || 'no answer') + ')' });
      await next();
      return;
    }

    // 2. On the Annual Return page: FY, SEARCH, the return's VIEW.
    if (st.phase === 'open') {
      if (!/returns2\/auth\/annualreturn/.test(location.pathname)) { location.href = G9_PAGE(); return; }
      banner(form.returnType + ' FY ' + fyLabel + ': opening the filed return…' + progress);
      await sleep(2500);
      const sel = await selectWhereOption(fyLabel, { timeout: 15000 }) || await selectWhereOption((yyyy - 1) + '-' + yyyy, { timeout: 3000 });
      if (!sel) { await record(form, { arn: info.arn, filedDate: info.filedDate, note: 'could not choose FY ' + fyLabel + ' on the Annual Return page' }); await next(); return; }
      await sleep(500);
      const search = visibleButtons().find((b) => /^SEARCH$/.test(btnText(b)));
      if (search) search.click();
      let view = null;
      let btns = [];
      for (let i = 0; i < 20 && !view; i++) {
        await sleep(750);
        btns = apdfTileButtons(form.head);
        view = btns.find((b) => /^VIEW( GSTR[\s-]*9C?)?$/.test(btnText(b))) || btns.find((b) => /VIEW/.test(btnText(b)) && !/PDF|EXCEL|JSON/.test(btnText(b)));
      }
      if (!view) {
        await record(form, { arn: info.arn, filedDate: info.filedDate, note: 'no VIEW button on the ' + form.returnType + ' tile',
          seen: btns.map(btnText).slice(0, 12).join(' | ') || visibleButtons().map(btnText).filter((t) => t.length < 60).slice(0, 20).join(' | ') });
        await next();
        return;
      }
      st.phase = 'view';
      st.viewAt = Date.now();
      await setJob(job);
      view.click();
    }

    // 3. On the return's page: its PDF download, kept only when it shows the ARN.
    if (st.phase === 'view') {
      if (st.pdfClicked) {
        await record(form, { arn: info.arn, filedDate: info.filedDate, note: 'the download opened a page instead of a file, so no PDF was stored' });
        st.pdfClicked = false;
        await next();
        return;
      }
      banner(form.returnType + ' FY ' + fyLabel + ': downloading the filed PDF…' + progress);
      let btn = null;
      for (let i = 0; i < 40 && !btn; i++) { await sleep(750); btn = apdfPdfButton(form); }
      if (!btn) {
        await record(form, { arn: info.arn, filedDate: info.filedDate, note: 'no PDF download button on ' + location.pathname,
          seen: visibleButtons().map(btnText).filter((t) => t.length < 70).slice(0, 25).join(' | ') });
        await next();
        return;
      }
      st.pdfClicked = true;
      await setJob(job);
      const captured = await captureFiledPdf(btn, { arn: info.arn, returnType: form.returnType }, 30000);
      st.pdfClicked = false;
      await setJob(job);
      let url = null;
      let note = captured.reason || null;
      if (captured.dataUrl) {
        const path = cur.clientId + '/' + period.replace('/', '-') + '/' + form.returnType + '-' + info.arn + '-' + Date.now() + '.pdf';
        try { url = await GSTKdb.uploadPdf(path, captured.dataUrl, { upsert: false }); note = null; }
        catch (e) { note = 'the checked PDF could not be uploaded (' + ((e && e.message) || e) + ')'; }
      }
      await record(form, { url, arn: info.arn, filedDate: info.filedDate || (captured.check && captured.check.arnDate) || null, note,
        form: captured.check && captured.check.form, seen: btnText(btn) });
      await next();
    }
  }

  // ── 0.18.0: GSTR-9 Table 8A document details (mode gstr9_8a_pull) ──────────
  // A job of its own, beside the GSTR-9 pull above, which it leaves as it is
  // (it only reads that pull's page helpers). For the year ending job.period
  // (03/YYYY) it opens the GSTR-9 on the Annual Return page the same way (FY →
  // SEARCH → PREPARE-ONLINE, or VIEW for a filed year; the NIL question
  // answered No + NEXT, the firm's 14 Oct decision; nothing is saved, computed
  // or filed), presses "Download Table 8A document details" on the GSTR-9
  // dashboard and keeps what the portal hands back, as it came:
  //   - the file (an Excel, or a ZIP of them) from the page's own Blob
  //     (inject.js) or from the browser's download (background.js);
  //   - any GSTR-9 JSON the page loads after the press (inject.js);
  //   - the portal's words when it answers instead of giving a file
  //     ("request accepted … download later", "no records").
  // Saved as GSTR9_8A for 03/YYYY (summary format gstk-8a-pull-v1). GST
  // Keeper reads the file with the reader of its Upload 8A (src/lib/itcReco/
  // eightA.ts). Not seen live when written: what the page showed and did is
  // written on the row's status, so a miss says why.
  function G8A_RESULT_KEY() { return 'gstk_g8a_result'; }
  function g8aButton() {
    return visibleButtons().find((b) => btnText(b).length < 80 && /\b8\s*A\b/.test(btnText(b)) && /DOWNLOAD|DOCUMENT|DETAIL/.test(btnText(b))) || null;
  }
  // A file the press may produce: an Excel or ZIP ("PK", base64 "UEsDB"), or JSON.
  function g8aIsFile(d) {
    if (typeof d !== 'string') return false;
    if (/^data:[^,]*;base64,UEsDB/.test(d)) return true;
    const m = d.match(/^data:[^,]*;base64,([A-Za-z0-9+/]{4,16})/);
    try { return !!m && /^\s*[{[]/.test(atob(m[1].slice(0, m[1].length - (m[1].length % 4)))); } catch (e) { return false; }
  }
  // A captured JSON that holds documents (b2b / cdnr lists with invoices or notes).
  function g8aHasDocs(body) {
    let found = false;
    const walk = (o, depth) => {
      if (found || !o || typeof o !== 'object' || depth > 6) return;
      for (const [k, v] of Object.entries(o)) {
        if (/^(b2b|b2ba|cdnr|cdnra|cdn|cdna)$/i.test(k) && Array.isArray(v) && v.length) { found = true; return; }
        if (v && typeof v === 'object') walk(v, depth + 1);
      }
    };
    walk(body, 0);
    return found;
  }
  // The portal's words about the 8A; `before` holds what the page already said
  // before the press (the standing "please re-download the Table 8A" note), left out.
  function g8aPortalTexts() {
    return $$('.alert, .modal-body, [role=alert], .swal2-html-container, .swal2-content, .err, .error, .text-danger, .text-success, .toast, .growl')
      .filter((n) => n.offsetParent !== null).map((n) => oneLine(n.textContent))
      .filter((t) => /8\s*A|request|record|download|generat|no data|not available|try (again|after)|progress|minutes/i.test(t) && t.length < 400);
  }
  function g8aPortalWords(before) {
    const old = new Set(before || []);
    return g8aPortalTexts().find((t) => !old.has(t)) || '';
  }
  // 0.18.1: the portal prepares a large 8A in the background ("request accepted,
  // download after some time"). The job then stays on this client and year:
  // it waits on the page (a link or the file may still come), opens the GSTR-9
  // again and presses the button again, every minute, until the file
  // comes or an hour has passed; only then does it move on.
  function G8A_RETRY_MS() { return 60 * 1000; }
  // 0.18.3: what the browser did with the press's download (background.js),
  // and how long a seen download may take to be saved and read back (Chrome
  // may ask where to save it) before the job stops waiting for it.
  function G8A_SEEN_KEY() { return 'gstk_g8a_seen'; }
  function G8A_DL_MS() { return 10 * 60 * 1000; }
  async function g8aSeen(g8, clientId, period) {
    try {
      const o = await chrome.storage.local.get(G8A_SEEN_KEY());
      const d = o && o[G8A_SEEN_KEY()];
      return d && g8.pressedAt && d.at >= g8.pressedAt && d.clientId === clientId && d.period === period ? d : null;
    } catch (e) { return null; }
  }
  // A seen download still on its way: not read yet, not failed, not too old.
  function g8aDlPending(d) {
    return !!d && !(d.disk && !/^not needed/.test(d.disk)) && Date.now() - d.at < G8A_DL_MS();
  }
  function g8aDlFailed(d) { return !!d && /^(not read|read, but|the download stopped|saved, but)/.test(String(d.disk || '')); }
  function G8A_MAX_MS() { return 60 * 60 * 1000; }
  function G8A_IDLE_MS() { return 45000; }
  async function handleGstr9EightAPull(job, cur, progress) {
    if (!/return\.gst\.gov\.in/.test(location.hostname)) { location.href = G9_PAGE(); return; }
    const [mm, yyyy] = String(job.period || '').split('/').map((n) => parseInt(n, 10));
    const fail8a = async (status) => {
      // Only the status: an 8A saved earlier (pulled or uploaded) still counts.
      try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR9_8A', { status, updated_at: new Date().toISOString() }); } catch (e2) { /* diagnostic only */ }
    };
    if (mm !== 3 || !yyyy) {
      banner('Bad Table 8A period "' + job.period + '" (expected 03/YYYY).', '#dc2626');
      await sleep(1500);
      await advance(job);
      return;
    }
    const retPeriod = '03' + yyyy;
    const fyLabel = (yyyy - 1) + '-' + String(yyyy).slice(-2);
    const gstin = cur.creds && cur.creds.gstin;
    if (!/returns2\/auth\/(annualreturn|gstr9)/.test(location.pathname) && !(job.g8 && job.g8.period === job.period && job.g8.opened)) {
      location.href = G9_PAGE();
      return;
    }
    if (!job.g8 || job.g8.period !== job.period) {
      job.g8 = { period: job.period, since: Date.now() };
      await setJob(job);
    }
    const g8 = job.g8;
    await sleep(2500); // let the page's own scripts set the session up

    let isFiled = false;
    try {
      const fr = await fetch('https://return.gst.gov.in/returns/auth/api/formdetails?rtn_prd=' + retPeriod + '&rtn_typ=GSTR9', { credentials: 'include' });
      if (fr.ok) { const fj = await fr.json(); isFiled = !!(fj && fj.status === 1 && fj.data && fj.data.status === 'FIL'); }
    } catch (e) { /* read as not filed: PREPARE-ONLINE, then VIEW is tried */ }

    // Files the press produces on this page (the page's own Blob).
    const files = [];
    const seenFiles = new Set();
    const keepFile = (dataUrl, name, via) => {
      if (!g8aIsFile(dataUrl) || seenFiles.has(dataUrl.length + ':' + dataUrl.slice(-64))) return;
      seenFiles.add(dataUrl.length + ':' + dataUrl.slice(-64));
      files.push({ name: name || null, dataUrl, via, at: new Date().toISOString() });
    };
    const onBlob = (e) => { if (!ownPageMsg(e)) return; const d = e.data && e.data.__gstkPdf; if (d && g8.pressedAt) keepFile(d, null, 'page'); };
    window.addEventListener('message', onBlob);

    if (!g8.opened) {
      banner('Table 8A, FY ' + fyLabel + ': opening the GSTR-9 on the Annual Return page…' + progress);
      const sel = await selectWhereOption(fyLabel, { timeout: 15000 })
        || await selectWhereOption((yyyy - 1) + '-' + yyyy, { timeout: 3000 });
      if (sel) {
        await sleep(500);
        const search = visibleButtons().find((b) => /^SEARCH$/.test(btnText(b)));
        if (search) search.click();
        await sleep(3500);
      }
      const btns = g9TileButtons();
      const pick = isFiled
        ? (btns.find((b) => /^VIEW( GSTR[\s-]*9)?$/.test(btnText(b))) || btns.find((b) => /VIEW/.test(btnText(b)) && !/9C|9A/.test(btnText(b))))
        : btns.find((b) => /PREPARE[\s-]*ONLINE/.test(btnText(b)));
      g8.opened = true;
      g8.openedAt = Date.now();
      g8.clicked = pick ? btnText(pick) : null;
      g8.buttons = btns.map(btnText).filter(Boolean).slice(0, 14).join(' | ');
      await setJob(job);
      if (pick) pick.click();
    }

    // Wait for the dashboard, press the 8A button, then wait for what it gives.
    const until = (g8.openedAt || Date.now()) + G9_UI_MS() + 150000;
    let nilTries = g8.nilTries || 0;
    let fromStore = null;
    while (Date.now() < until) {
      await sleep(1500);
      if (!g8.pressedAt) {
        if (g9QuestionsPage() && nilTries < 20) {
          const r = g9AnswerNilNo();
          nilTries += 1;
          g8.nilTries = nilTries;
          g8.nilState = r || g8.nilState;
          await setJob(job);
          banner('Table 8A, FY ' + fyLabel + (r === 'answered' ? ': answered "No" to the Nil question and pressed NEXT…' : ': chose "No"; waiting for NEXT…') + progress);
          continue;
        }
        const btn = g8aButton();
        if (!btn) continue;
        g8.pressedAt = Date.now();
        g8.pressed = btnText(btn);
        g8.page = location.pathname;
        g8.before = g8aPortalTexts();
        await setJob(job);
        banner('Table 8A, FY ' + fyLabel + ': pressing "' + oneLine(btn.textContent || btn.value || '') + '"…' + progress);
        btn.click();
        continue;
      }
      // A confirm the portal may ask; the links of a prepared file ("File 1", "Click here to download").
      const dialogBtn = $$('.modal button, [role=dialog] button, .modal-footer button, .swal2-confirm')
        .find((b) => b.offsetParent !== null && /^(yes|ok|proceed|confirm|download)$/i.test(oneLine(b.textContent))
          && !!b.closest('.modal, [role=dialog], .swal2-popup, .modal-dialog'));
      if (dialogBtn && !(g8.dialogs >= 3)) { g8.dialogs = (g8.dialogs || 0) + 1; await setJob(job); try { dialogBtn.click(); } catch (e) { /* ignore */ } }
      g8.links = g8.links || [];
      const link = $$('a').find((a) => a.offsetParent !== null && /file\s*\d+|click here to download|download\s*(excel|file|zip)/i.test(oneLine(a.textContent))
        && !g8.links.includes(oneLine(a.textContent)));
      if (link && g8.links.length < 10) { g8.links.push(oneLine(link.textContent)); await setJob(job); try { link.click(); } catch (e) { /* ignore */ } }
      const said = g8aPortalWords(g8.before);
      if (said) g8.said = said;
      try {
        const o = await chrome.storage.local.get(G8A_RESULT_KEY());
        const r = o && o[G8A_RESULT_KEY()];
        if (r && r.at >= g8.pressedAt && r.clientId === cur.clientId && r.period === job.period) fromStore = r;
      } catch (e) { /* the page's Blob is the other road */ }
      if (fromStore) keepFile(fromStore.fileB64, fromStore.fileName, fromStore.via || 'download');
      const dl = await g8aSeen(g8, cur.clientId, job.period);
      if (dl) { g8.dl = dl; if (!files.length && g8aDlPending(dl)) banner('Table 8A, FY ' + fyLabel + ': the portal gave the file' + (dl.name ? ' (' + dl.name + ')' : '') + '; waiting for Chrome to save it (if Chrome asks where to save, press Save)…' + progress, '#f59e0b'); }
      if (dl && g8aDlFailed(dl)) break;
      const json = g9Captured(g8.pressedAt).filter((it) => g8aHasDocs(it.body));
      const quiet = files.length && Date.now() - Date.parse(files[files.length - 1].at) > 8000 && (!g8.links.length || g8.links.length >= 10 || !link);
      if (quiet || (json.length && Date.now() - g8.pressedAt > 8000)) break;
      if (!files.length && !json.length && /request|accepted|generat|no (record|data|document)|not available|progress/i.test(g8.said || '') && Date.now() - g8.pressedAt > 15000) break;
      // Nothing at all since the press (no file, no link, no words): the portal is preparing it.
      if (!files.length && !json.length && !g8.links.length && !g8.dl && Date.now() - g8.pressedAt > G8A_IDLE_MS()) break;
    }
    // 0.18.1: no file yet, and the portal did not say there is none: wait, then ask again.
    if (g8.pressedAt && !files.length && !g9Captured(g8.pressedAt).some((it) => g8aHasDocs(it.body)) && !/no (record|data|document)/i.test(String(g8.said || '')) && !g8aDlFailed(g8.dl)) {
      g8.firstAskedAt = g8.firstAskedAt || g8.pressedAt;
      g8.asks = (g8.asks || 0) + 1;
      await setJob(job);
      if (Date.now() - g8.firstAskedAt < (job.want && job.want.waitMinutes > 0 ? Math.min(60, job.want.waitMinutes) * 60000 : G8A_MAX_MS())) {
        const next = Date.now() + G8A_RETRY_MS();
        let beat = 0;
        while ((Date.now() < next || g8aDlPending(g8.dl)) && !files.length) {
          const d2 = await g8aSeen(g8, cur.clientId, job.period);
          if (d2) g8.dl = d2;
          if (g8aDlFailed(g8.dl)) break;
          const left = Math.max(0, Math.round((next - Date.now()) / 1000));
          const waited = Math.round((Date.now() - g8.firstAskedAt) / 60000);
          if (g8aDlPending(g8.dl)) banner('Table 8A, FY ' + fyLabel + ': the portal gave the file' + (g8.dl.name ? ' (' + g8.dl.name + ')' : '') + '; waiting for Chrome to save it (if Chrome asks where to save, press Save)…' + progress, '#f59e0b');
          else banner('Table 8A, FY ' + fyLabel + ': the portal is preparing the file' + (g8.said ? ' ("' + String(g8.said).slice(0, 90) + '")' : '')
            + '. Asked ' + g8.asks + ' time' + (g8.asks === 1 ? '' : 's') + ', ' + waited + ' min so far; asking again in ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0')
            + '. This client stays open until the file comes (up to an hour).' + progress, '#f59e0b');
          // A link or the file may come while waiting.
          const link2 = $$('a').find((a) => a.offsetParent !== null && /file\s*\d+|click here to download|download\s*(excel|file|zip)/i.test(oneLine(a.textContent))
            && !(g8.links || []).includes(oneLine(a.textContent)));
          if (link2 && (g8.links || []).length < 10) { g8.links = [...(g8.links || []), oneLine(link2.textContent)]; try { link2.click(); } catch (e) { /* ignore */ } }
          try {
            const o = await chrome.storage.local.get(G8A_RESULT_KEY());
            const r = o && o[G8A_RESULT_KEY()];
            if (r && r.at >= g8.pressedAt && r.clientId === cur.clientId && r.period === job.period) keepFile(r.fileB64, r.fileName, r.via || 'download');
          } catch (e) { /* the page's Blob is the other road */ }
          if (++beat % 12 === 0) await setJob(job); // keeps the job alive for the watchdog (10 minutes idle)
          await sleep(5000);
        }
        if (files.length) await sleep(8000); // the other parts of a file, if any
        else if (!g8aDlFailed(g8.dl)) {
          window.removeEventListener('message', onBlob);
          job.g8 = { period: job.period, since: Date.now(), firstAskedAt: g8.firstAskedAt, asks: g8.asks, said: g8.said || null };
          await setJob(job);
          banner('Table 8A, FY ' + fyLabel + ': opening the GSTR-9 again to download the prepared file…' + progress, '#f59e0b');
          location.href = G9_PAGE();
          return;
        }
      }
    }
    window.removeEventListener('message', onBlob);
    const json = g8.pressedAt ? g9Captured(g8.pressedAt).filter((it) => g8aHasDocs(it.body)).map((it) => ({ url: it.url.replace(/^https:\/\/[^/]+/, ''), body: it.body })) : [];
    const how = 'opened with ' + (g8.clicked || 'nothing (buttons seen: ' + (g8.buttons || 'none') + ')')
      + (isFiled ? '' : ' · NIL question: ' + (g8.nilState === 'answered' ? 'No + NEXT pressed' : g8.nilState === 'pending' ? 'NEXT stayed disabled' : 'not reached'))
      + ' · 8A button: ' + (g8.pressed ? '"' + g8.pressed + '" pressed on ' + g8.page : 'not found on ' + location.pathname + ' (buttons: ' + visibleButtons().map(btnText).filter(Boolean).slice(0, 14).join(' | ') + ')')
      + (g8.links && g8.links.length ? ' · links pressed: ' + g8.links.join(', ') : '')
      + (g8.said ? ' · the portal said: "' + String(g8.said).slice(0, 200) + '"' : '')
      + (g8.dl ? ' · download: ' + (g8.dl.name || 'a file') + ' from ' + g8.dl.from + (g8.dl.fetch ? ', fetched again: ' + g8.dl.fetch : '') + (g8.dl.disk ? ', from the disk: ' + g8.dl.disk : g8aDlPending(g8.dl) ? '' : ', never saved by Chrome') : '')
      + (g8.asks ? ' · asked ' + g8.asks + ' time(s) over ' + Math.round((Date.now() - g8.firstAskedAt) / 60000) + ' min' : '')
      + ' · got: ' + files.length + ' file(s), ' + json.length + ' JSON';
    delete job.g8;
    await setJob(job);
    try { await chrome.storage.local.remove([G8A_RESULT_KEY(), G8A_SEEN_KEY()]); } catch (e) { /* ignore */ }

    if (!files.length && !json.length) {
      const words = String(g8.said || '');
      const status = /no (record|data|document)/i.test(words) ? 'NO DATA: ' + how
        : g8aDlFailed(g8.dl) ? 'PULL FAILED: ' + how
        : g8.asks || /request|accepted|generat|try (again|after)/i.test(words) ? 'REQUESTED: ' + how
          : 'PULL FAILED: ' + how;
      // 0.21.17: still being prepared (or failed) is not done: the one Pull asks once more at the end.
      if (!/^NO DATA/.test(status)) job.pqFail = 'Table 8A, FY ' + fyLabel + ': ' + (/^REQUESTED/.test(status) ? 'the portal is still preparing it' : status);
      banner('Table 8A, FY ' + fyLabel + ': no file came from the portal. ' + how + progress, /^NO DATA|^REQUESTED/.test(status) ? '#f59e0b' : '#dc2626');
      if (/^NO DATA/.test(status)) {
        // The portal says the year has no 8A documents: an empty 8A, saved as such.
        try {
          await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR9_8A', {
            status, updated_at: new Date().toISOString(), pulled_at: new Date().toISOString(),
            summary: { _format: 'gstk-8a-pull-v1', fp: retPeriod, gstin: gstin || null, fy: fyLabel, pulledAt: new Date().toISOString(), files: [], json: [], empty: true, read: how },
          });
        } catch (e) { await fail8a(status); }
      } else await fail8a(status);
      await sleep(2500);
      await advance(job);
      return;
    }
    const other8a = await otherLogin(job, cur, null, true);
    if (other8a) { banner(other8a + progress, '#dc2626'); await fail8a('PULL FAILED: ' + other8a); await sleep(2000); await advance(job); return; }
    const kb = Math.max(1, Math.round(files.reduce((n, f) => n + f.dataUrl.length, 0) * 3 / 4 / 1024));
    try {
      await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR9_8A', {
        status: 'Pulled', updated_at: new Date().toISOString(), pulled_at: new Date().toISOString(),
        summary: { _format: 'gstk-8a-pull-v1', fp: retPeriod, gstin: gstin || null, fy: fyLabel, pulledAt: new Date().toISOString(), files, json, read: how },
      });
    } catch (e) {
      banner('Table 8A: read from the portal but could not be saved (' + ((e && e.message) || 'unknown error') + ').' + progress, '#dc2626');
      await fail8a('PULL FAILED: read (' + kb + ' KB) but not saved: ' + ((e && e.message) || 'unknown error'));
      await sleep(2000);
      await advance(job);
      return;
    }
    debugPanel([
      'STEP: GSTR-9 Table 8A  (' + location.pathname + ')',
      'ret_period        : ' + retPeriod + (isFiled ? ' · filed' : ' · not filed'),
      'files             : ' + (files.map((f) => (f.name || 'file') + ' via ' + f.via).join(', ') || '(none)') + ' · ' + kb + ' KB',
      'JSON with docs    : ' + (json.map((j) => j.url.split('?')[0]).join(', ') || '(none)'),
      'how               : ' + how,
    ]);
    banner('Table 8A, FY ' + fyLabel + ' → saved ✓ (' + kb + ' KB). GST Keeper reads it in the 8A reports.' + progress, '#16a34a');
    await sleep(800);
    await advance(job);
  }

  // GSTR-1 (filed) — same idea as GSTR-3B above. api/gstr1/summary?
  // rtn_prd=MMYYYY returns the full section-wise breakdown (B2B, B2CL, B2CS,
  // EXP, CDNR, HSN, NIL, DOC_ISSUE, TTL_LIAB…) with tax values per section,
  // confirmed live matching GSTR-3B's own outward-supply figures exactly.
  // formdetails?rtn_typ=GSTR1 gives the ARN and filed date (it answers live).
  // 0.21.13: when it does not answer the figures are saved, but the return is
  // not called Filed.
  async function handleGstr1Pull(job, cur, progress) {
    if (!/return\.gst\.gov\.in/.test(location.hostname)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    const [mm, yyyy] = String(job.period || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) { banner('Bad GSTR-1 period.', '#dc2626'); await clearJob(); return; }
    const rtnPrd = String(mm).padStart(2, '0') + yyyy;
    banner('Reading filed GSTR-1 for ' + job.period + '…' + progress);

    const sum = await portalJson('https://return.gst.gov.in/returns/auth/api/gstr1/summary?rtn_prd=' + rtnPrd);
    const form = await formDetailsOf(rtnPrd, 'GSTR1');
    const summary = sum.json && sum.json.status === 1 && sum.json.data && typeof sum.json.data === 'object' ? sum.json.data : null;

    if (!summary) {
      const none = noFiguresPatch('GSTR-1', sum, form);
      const bad = /^PULL FAILED/.test(none.status);
      if (bad) job.pqFail = 'GSTR-1 ' + job.period + ': ' + none.status;
      banner('GSTR-1 ' + job.period + ': ' + (bad ? none.status + '. Figures held earlier stay.' : 'not filed / not found on the portal.') + progress, bad ? '#dc2626' : '#f59e0b');
      await saveFiledReturn(job, cur, 'GSTR1', none);
      await sleep(1200);
      await advance(job);
      return;
    }

    const patchObj = {
      ...filingOf(form.data, unprovenFiling()),
      summary,
      updated_at: new Date().toISOString(),
      pulled_at: new Date().toISOString(),
    };
    const unsaved = await saveFiledReturn(job, cur, 'GSTR1', patchObj);
    debugPanel([
      'STEP: GSTR-1 (filed)  (' + location.pathname + ')',
      'ARN               : ' + (patchObj.arn || '(none' + (form.problem ? ': ' + form.problem : '') + ')'),
      'status            : ' + (patchObj.status || '(unknown)'),
    ]);
    if (unsaved) banner('GSTR-1 ' + job.period + ' read, but NOT saved: ' + unsaved + '.' + progress, '#dc2626');
    else if (patchObj.status !== 'Filed') banner('GSTR-1 ' + job.period + ' → figures saved; filing not confirmed (' + (form.problem || patchObj.status) + ').' + progress, '#f59e0b');
    else banner('GSTR-1 ' + job.period + ' → saved ✓.' + progress, '#16a34a');
    await sleep(800);
    await advance(job);
  }

  // GSTR-2A — same return.gst.gov.in origin as GSTR-3B/1, no tile click
  // needed. Confirmed live: api/gstr2a/ctin?rtn_prd=MMYYYY&section_name=B2B
  // returns the counterparty list (stin/cname/filing status), then
  // api/gstr2a/b2b?rtn_prd=MMYYYY&ctin=<gstin> per counterparty returns its
  // invoices with item-level tax split + IRN. This is a real N+1 fetch loop
  // (one call per counterparty) run synchronously in-page — no navigation
  // between them, so no job-state chaining needed, but a real client with
  // many suppliers means many sequential GETs; the small sleep between them
  // is deliberate, not a bug. 0.14.0 also reads the credit and debit notes
  // the same way (readGstr2aNotes below), best effort: those endpoints were
  // NOT confirmed live. ISD/TDS/TCS are not read.

  // One section's supplier list (api/gstr2a/ctin): { list } (empty, with
  // noData, when the portal says the month has none) or { problem }. A fetch
  // that throws is left to the caller.
  // 0.21.13: a passing fault (5xx, 429, a web page) is asked again, twice.
  async function gstr2aSupplierList(rtnPrd, section) {
    for (let i = 0; ; i++) {
      let ans, err = null;
      try { ans = await gstr2aSupplierListOnce(rtnPrd, section); } catch (e) { err = e; ans = { problem: 'HTTP 5xx' }; }
      if (!ans.problem || i >= 2 || !/HTTP (5|429)|not JSON/.test(ans.problem)) { if (err) throw err; return ans; }
      await sleep(1500 * (i + 1));
    }
  }
  // The suppliers that did not answer, asked again at the end: two rounds, with
  // a pause before each. readOne(i) reads the i-th supplier and says whether it
  // answered. Returns the places still failing.
  async function retrySuppliers(failedAt, readOne, what) {
    let left = failedAt;
    for (let round = 1; round <= 2 && left.length; round++) {
      banner('Reading ' + what + ': ' + left.length + ' supplier(s) did not answer; asking them again (' + round + ' of 2)…', '#f59e0b');
      await sleep(4000 * round);
      const again = left;
      left = [];
      for (const i of again) { if (!(await readOne(i))) left.push(i); await sleep(400); }
    }
    return left;
  }
  async function gstr2aSupplierListOnce(rtnPrd, section) {
    const cr = await fetch('https://return.gst.gov.in/returns/auth/api/gstr2a/ctin?rtn_prd=' + rtnPrd + '&section_name=' + section, { credentials: 'include' });
    if (!cr.ok) return { problem: 'HTTP ' + cr.status };
    const cj = await cr.json().catch(() => null);
    if (cj && Array.isArray(cj.cpty)) return { list: cj.cpty };
    if (!cj || typeof cj !== 'object') return { problem: 'HTTP ' + cr.status + ', not JSON' };
    // 0.13.0: an answer without a supplier list is NO DATA when the portal
    // says there is nothing for the month ("No Data Found", "No Invoices
    // found for the provided Inputs", "No document found ..." : the live
    // wording for an empty 2A month has not been seen yet) or is a plain
    // success without a list ({} or {status: 1}). Any other error answer is
    // a failure, recorded with the portal's own code and words so the live
    // wording can be read off the status.
    const err = cj.error || cj.errors || null;
    const words = JSON.stringify(cj);
    const noData = /\bno(?:\s+\w+)?\s+(?:data|records?|invoices?|documents?|details?|suppliers?|counter\s*part(?:y|ies))\b|\bnodata\b|\bnot\s*found\b/i.test(words);
    const plainSuccess = !err && String(cj.status) !== '0';
    if (!noData && !plainSuccess) return { problem: 'HTTP ' + cr.status + ', no supplier list: ' + words.slice(0, 160) };
    return { list: [], noData: true };
  }

  // 0.14.0: the 2A's credit and debit notes. NOT confirmed live: the portal's
  // 2A web API is taken to follow the GSTN 2A JSON (section CDN; per supplier
  // { ctin, cfs, cfs3b, fldtr1, flprdr1, dtcancel, nt: [{ ntty, nt_num, nt_dt,
  // val, pos, rchrg, inv_typ, irn, itms }] }), so every name is tried in turn:
  // the supplier list under section_name=CDN, then CDNR when CDN gave no list;
  // the notes from api/gstr2a/cdn, or api/gstr2a/cdnr once the first
  // supplier's cdn call answers 400/404. Returns { docs, suppliers, notes,
  // failedCtins, list, api }, or { problem } when the notes could not be read
  // at all (no list under either name, or every supplier's notes failed): the
  // caller then saves no notes, so the app keeps the 2B's notes "Not compared"
  // rather than calling them "Only in 2B".
  async function readGstr2aNotes(rtnPrd, period, progress) {
    banner('Reading GSTR-2A credit/debit notes for ' + period + '…' + progress);
    const short = (s) => String(s || '').slice(0, 100);
    let list = null, listName = null, noDataName = null;
    const tried = [];
    for (const name of ['CDN', 'CDNR']) {
      let ans;
      try { ans = await gstr2aSupplierList(rtnPrd, name); } catch (e) { ans = { problem: (e && e.message) || 'network error' }; }
      if (ans.list && !ans.noData) { list = ans.list; listName = name; break; }
      if (ans.noData) noDataName = noDataName || name;
      else tried.push(name + ' ' + short(ans.problem));
      await sleep(150);
    }
    // A "no data" answer under either name is a month without notes.
    if (!list) {
      if (!noDataName) return { problem: 'no supplier list: ' + tried.join('; ') };
      list = []; listName = noDataName;
    }

    const base = 'https://return.gst.gov.in/returns/auth/api/gstr2a/';
    const nameByCtin = new Map(list.map((c) => [c.stin, c.cname]));
    const byPlace = [];
    let api = 'cdn';
    let firstError = null;
    let count = 0;
    const readOne = async (i) => {
      const c = list[i];
      const url = (a) => base + a + '?rtn_prd=' + rtnPrd + '&ctin=' + encodeURIComponent(c.stin);
      let ok = false;
      try {
        let r = await fetch(url(api), { credentials: 'include' });
        if (i === 0 && (r.status === 400 || r.status === 404)) {
          await sleep(150);
          const r2 = await fetch(url('cdnr'), { credentials: 'include' });
          if (r2.ok) { api = 'cdnr'; r = r2; } else firstError = 'cdn HTTP ' + r.status + ', cdnr HTTP ' + r2.status;
        }
        if (r.ok) {
          const j = await r.json();
          const got = j && Array.isArray(j.cdn) ? j.cdn : j && Array.isArray(j.cdnr) ? j.cdnr : null;
          const wrappers = got ? got.filter((d) => d && typeof d === 'object') : null;
          // A supplier wrapper without its nt list is a shape not understood: a failure, not "no notes".
          if (wrappers && wrappers.every((d) => Array.isArray(d.nt))) {
            ok = true;
            byPlace[i] = [];
            for (const d of wrappers) {
              const ctin = d.ctin || c.stin;
              byPlace[i].push({ ...d, ctin, trdnm: nameByCtin.get(ctin) || c.cname || null, supfildt: d.fldtr1 || null, nt: d.nt });
              count += d.nt.length;
            }
          } else firstError = firstError || api + ': no notes in the answer';
        } else firstError = firstError || api + ' HTTP ' + r.status;
      } catch (e) { firstError = firstError || short(e && e.message) || 'network error'; }
      return ok;
    };
    let failedAt = [];
    for (let i = 0; i < list.length; i++) {
      if (!(await readOne(i))) failedAt.push(i);
      await sleep(150); // same throttle as the invoices
    }
    failedAt = await retrySuppliers(failedAt, readOne, 'GSTR-2A credit/debit notes for ' + period);
    const failedCtins = failedAt.map((i) => list[i].stin);
    const docs = byPlace.flat();
    if (list.length && failedCtins.length === list.length) return { problem: 'the notes of every supplier failed (' + firstError + ')' };
    return { docs, suppliers: list.length, notes: count, failedCtins, list: listName, api: list.length ? api : null };
  }

  // 0.21.12: the 2A's amendments (Kunal, 26 Dec 2026: a supplier's amended
  // invoices never showed in our 2A). Read like the notes above, one section at
  // a time: amended invoices (B2BA) and amended notes (CDNA, else CDNRA), the
  // supplier list first and then each supplier. The section names follow the
  // GSTN 2A JSON and CDN, which answers live; these were NOT confirmed live.
  // Returns { docs, suppliers, count, failedCtins }, { noData: true } when the
  // portal only says it has nothing (it could also mean a name it does not
  // know, so the app keeps the section "not compared"), or { problem }.
  async function readGstr2aAmendments(spec, rtnPrd, period, progress) {
    banner('Reading GSTR-2A ' + spec.what + ' for ' + period + '…' + progress);
    const short = (s) => String(s || '').slice(0, 100);
    const tried = [];
    let list = null, api = null, noData = false;
    for (const name of spec.names) {
      let ans;
      try { ans = await gstr2aSupplierList(rtnPrd, name); } catch (e) { ans = { problem: (e && e.message) || 'network error' }; }
      if (ans.list && !ans.noData) { list = ans.list; api = name.toLowerCase(); break; }
      if (ans.noData) noData = true;
      else tried.push(name + ' ' + short(ans.problem));
      await sleep(150);
    }
    if (!list) return noData ? { noData: true } : { problem: 'no supplier list: ' + tried.join('; ') };
    const byPlace = [];
    let firstError = null;
    let count = 0;
    const readOne = async (i) => {
      const c = list[i];
      let ok = false;
      try {
        const r = await fetch('https://return.gst.gov.in/returns/auth/api/gstr2a/' + api + '?rtn_prd=' + rtnPrd + '&ctin=' + encodeURIComponent(c.stin), { credentials: 'include' });
        if (r.ok) {
          const j = await r.json();
          const got = j && Array.isArray(j[api]) ? j[api].filter((d) => d && typeof d === 'object') : null;
          if (got && got.every((d) => Array.isArray(d[spec.field]))) {
            ok = true;
            byPlace[i] = [];
            for (const d of got) {
              byPlace[i].push({ ...d, ctin: d.ctin || c.stin, trdnm: c.cname || null, supfildt: d.fldtr1 || null });
              count += d[spec.field].length;
            }
          } else firstError = firstError || api + ': no documents in the answer';
        } else firstError = firstError || api + ' HTTP ' + r.status;
      } catch (e) { firstError = firstError || short(e && e.message) || 'network error'; }
      return ok;
    };
    let failedAt = [];
    for (let i = 0; i < list.length; i++) {
      if (!(await readOne(i))) failedAt.push(i);
      await sleep(150); // same throttle as the invoices
    }
    failedAt = await retrySuppliers(failedAt, readOne, 'GSTR-2A ' + spec.what + ' for ' + period);
    const failedCtins = failedAt.map((i) => list[i].stin);
    const docs = byPlace.flat();
    if (list.length && failedCtins.length === list.length) return { problem: 'every supplier failed (' + firstError + ')' };
    return { docs, suppliers: list.length, count, failedCtins };
  }

  async function handleGstr2aPull(job, cur, progress) {
    if (!/return\.gst\.gov\.in/.test(location.hostname)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    const [mm, yyyy] = String(job.period || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) { banner('Bad GSTR-2A period.', '#dc2626'); await clearJob(); return; }
    const rtnPrd = String(mm).padStart(2, '0') + yyyy;
    banner('Reading GSTR-2A (B2B) for ' + job.period + '…' + progress);

    let ctinList = [];
    let listProblem = null;
    try {
      const ans = await gstr2aSupplierList(rtnPrd, 'B2B');
      if (ans.problem) listProblem = ans.problem;
      else ctinList = ans.list;
    } catch (e) {
      banner('GSTR-2A: could not read the portal API (' + (e && e.message) + ') — skipped.' + progress, '#dc2626');
      try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR2A', { status: 'PULL FAILED: ' + ((e && e.message) || 'unknown error'), updated_at: new Date().toISOString() }); } catch (e2) { /* diagnostic only */ }
      await sleep(1200);
      await afterGstr2a(job);
      return;
    }

    // 0.13.0: a supplier list the portal did not give is recorded as a failure,
    // status only, so the 2A saved earlier is kept. Before, it was saved as an
    // empty 2A, which made every 2B document look "only in 2B".
    if (listProblem) {
      banner('GSTR-2A ' + job.period + ': the supplier list was not available (' + listProblem + '); skipped, the earlier 2A is kept.' + progress, '#dc2626');
      try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR2A', { status: 'PULL FAILED: GSTR-2A supplier list unavailable (' + listProblem + ')', updated_at: new Date().toISOString() }); } catch (e2) { /* diagnostic only */ }
      await sleep(1200);
      await afterGstr2a(job);
      return;
    }

    // No B2B suppliers (the portal said so) no longer ends the 2A here: the
    // month can still have credit or debit notes (0.14.0).
    const nameByCtin = new Map(ctinList.map((c) => [c.stin, c.cname]));
    const docs = [];
    const failedCtins = [];
    // 0.20.1: a large client has hundreds of suppliers a month and the portal
    // answers one supplier per call. Three calls at a time (each still
    // throttled), in the list's order, and the banner counts them, so a long
    // month reads as progress, not as a stuck tab (PBW, 30 Nov 2026).
    const readOne = async (c) => {
      let ok = false;
      try {
        const r = await fetch('https://return.gst.gov.in/returns/auth/api/gstr2a/b2b?rtn_prd=' + rtnPrd + '&ctin=' + encodeURIComponent(c.stin), { credentials: 'include' });
        if (r.ok) {
          const j = await r.json();
          if (Array.isArray(j.b2b)) {
            ok = true;
            // 0.13.0: every field the portal sends on the supplier is kept (cfs,
            // cfs3b, flprdr1, dtcancel: the 2A vs 2B report's reasons read them).
            return { ok, docs: j.b2b.map((d) => ({ ...d, ctin: d.ctin, trdnm: nameByCtin.get(d.ctin) || null, supfildt: d.fldtr1 || null, inv: d.inv })) };
          }
        }
      } catch (e) { ok = false; }
      return { ok, docs: [] };
    };
    const results = new Array(ctinList.length);
    let next = 0;
    let doneCount = 0;
    const startedAt = Date.now();
    const worker = async () => {
      while (next < ctinList.length) {
        const i = next++;
        results[i] = await readOne(ctinList[i]);
        doneCount += 1;
        if (doneCount % 10 === 0 || doneCount === ctinList.length) {
          const perSec = doneCount / Math.max(1, (Date.now() - startedAt) / 1000);
          const leftMin = Math.ceil((ctinList.length - doneCount) / Math.max(0.1, perSec) / 60);
          banner('Reading GSTR-2A (B2B) for ' + job.period + ': supplier ' + doneCount + ' of ' + ctinList.length + (doneCount < ctinList.length ? ', about ' + leftMin + ' min left in this month' : '') + '…' + progress);
        }
        await sleep(150); // deliberate throttle per call
      }
    };
    // A month can take longer than the 10-minute idle rule: keep the job fresh meanwhile.
    const stopBeat = startHeartbeat();
    try {
      await Promise.all([worker(), worker(), worker()]);
      // 0.21.13: the suppliers that did not answer, once more, one at a time.
      await retrySuppliers(ctinList.map((c, i) => i).filter((i) => !results[i] || !results[i].ok), async (i) => {
        results[i] = await readOne(ctinList[i]);
        return results[i].ok;
      }, 'GSTR-2A (B2B) for ' + job.period);
    } finally { stopBeat(); }
    for (let i = 0; i < ctinList.length; i++) {
      const res = results[i] || { ok: false, docs: [] };
      if (res.ok) for (const d of res.docs) docs.push(d);
      else failedCtins.push(ctinList[i].stin);
    }
    const failed = failedCtins.length;

    // 0.14.0: the notes, after the invoices. Whatever goes wrong there, the
    // invoices are saved as before; one save holds both.
    let notes;
    try { notes = await readGstr2aNotes(rtnPrd, job.period, progress); } catch (e) { notes = { problem: 'error: ' + ((e && e.message) || 'unknown') }; }
    const meta = { counterparties: ctinList.length, failed, failedCtins };
    const summary = { b2b: docs, _meta: meta };
    if (notes && !notes.problem) {
      // An empty list is a read too (no notes that month): the 2B's notes are then compared.
      summary.cdn = notes.docs;
      Object.assign(meta, { sections: ['b2b', 'cdn'], noteCounterparties: notes.suppliers, cdnFailed: notes.failedCtins.length, cdnFailedCtins: notes.failedCtins, cdnList: notes.list, cdnApi: notes.api });
    } else {
      // Not saved at all, so the app says "not compared" rather than "only in 2B".
      Object.assign(meta, { sections: ['b2b'], cdnProblem: (notes && notes.problem) || 'not read' });
    }
    // 0.21.12: the amendments, after both. Whatever goes wrong there, the
    // invoices and notes are saved as before, and the section is not declared
    // read, so the app says "not compared" rather than "only in 2B".
    const AMENDMENTS = [
      { key: 'b2ba', names: ['B2BA'], field: 'inv', what: 'amended invoices' },
      { key: 'cdna', names: ['CDNA', 'CDNRA'], field: 'nt', what: 'amended notes' },
      // 0.21.13: ISD credits, by the published 2A layout; not confirmed live, so a failed read stays "not compared".
      { key: 'isd', names: ['ISD'], field: 'doclist', what: 'ISD credits' },
      { key: 'isda', names: ['ISDA'], field: 'doclist', what: 'amended ISD credits' },
    ];
    const amendedWords = [];
    let amendedCount = 0;
    for (const spec of AMENDMENTS) {
      let a;
      try { a = await readGstr2aAmendments(spec, rtnPrd, job.period, progress); } catch (e) { a = { problem: 'error: ' + ((e && e.message) || 'unknown') }; }
      if (a.docs) {
        summary[spec.key] = a.docs;
        meta.sections.push(spec.key);
        meta[spec.key + 'Failed'] = a.failedCtins.length;
        meta[spec.key + 'FailedCtins'] = a.failedCtins;
        amendedCount += a.count;
        amendedWords.push(spec.what + ': ' + a.count + (a.failedCtins.length ? ' (' + a.failedCtins.length + ' suppliers failed)' : ''));
      } else if (a.noData) { meta[spec.key + 'NoData'] = true; amendedWords.push(spec.what + ': no data'); }
      else { meta[spec.key + 'Problem'] = a.problem; amendedWords.push(spec.what + ' not read: ' + a.problem); }
    }
    const noteSuppliers = summary.cdn ? notes.suppliers : 0;
    const cdnFailed = summary.cdn ? notes.failedCtins.length : 0;
    const patchObj = {
      status: ctinList.length === 0 && noteSuppliers === 0 && amendedCount === 0 ? 'NO DATA / NOT FOUND' : 'Pulled',
      summary,
      updated_at: new Date().toISOString(),
      pulled_at: new Date().toISOString(),
    };
    const unsaved = await saveFiledReturn(job, cur, 'GSTR2A', patchObj);
    const shortOf = [failed ? failed + ' supplier(s)' : '', cdnFailed ? cdnFailed + ' supplier(s) of the notes' : '', meta.cdnProblem ? 'the notes (' + meta.cdnProblem + ')' : ''].filter(Boolean);
    if (shortOf.length) job.pqFail = 'GSTR-2A ' + job.period + ': not read after three tries: ' + shortOf.join(', ');
    const notesWords = summary.cdn
      ? notes.notes + ' note' + (notes.notes === 1 ? '' : 's') + ' from ' + noteSuppliers + ' supplier' + (noteSuppliers === 1 ? '' : 's') + (cdnFailed ? ', ' + cdnFailed + ' failed' : '')
      : 'notes not read: ' + meta.cdnProblem;
    debugPanel([
      'STEP: GSTR-2A (B2B + notes)  (' + location.pathname + ')',
      'counterparties     : ' + ctinList.length + ' (' + failed + ' failed)',
      'notes (CDN)        : ' + (summary.cdn ? noteSuppliers + ' suppliers (' + cdnFailed + ' failed), list ' + notes.list + ', api ' + (notes.api || '-') : meta.cdnProblem),
      'amendments         : ' + amendedWords.join('; '),
    ]);
    if (unsaved) banner('GSTR-2A ' + job.period + ' read, but NOT saved: ' + unsaved + '.' + progress, '#dc2626');
    else if (patchObj.status !== 'Pulled') banner('No GSTR-2A B2B counterparties' + (summary.cdn ? ' or notes for ' + job.period : ' for ' + job.period + '; ' + notesWords) + '.' + progress, '#f59e0b');
    else banner('GSTR-2A ' + job.period + ' → saved ✓ (' + ctinList.length + ' counterparties' + (failed ? ', ' + failed + ' failed' : '') + '; ' + notesWords + (amendedCount ? '; ' + amendedCount + ' amended' : '') + ').' + progress, failed || cdnFailed || !summary.cdn ? '#d97706' : '#16a34a');
    await sleep(800);
    await afterGstr2a(job);
  }

  // 0.13.0: the combined 2A + 2B pull (mode gstr2a2b_pull, from the 2A vs 2B
  // report's Pull). job.want lists what to fetch per period, e.g.
  // { '07/2026': ['2A', '2B'], '08/2026': ['2B'] }; a period it does not list
  // gets both. Function declarations, not top-level constants: they are used
  // before this point of the script is reached (test 13).
  function wants(job, kind) {
    const w = job && job.want && typeof job.want === 'object' ? job.want[job.period] : null;
    return !Array.isArray(w) || w.indexOf(kind) !== -1;
  }
  function stepFor2a2b(job) {
    return wants(job, '2A') ? 'gstr2a_pull' : 'gstr2b_pull_dash';
  }
  // After a month's 2A (saved, no data or failed): its 2B next when wanted,
  // otherwise the next period.
  async function afterGstr2a(job) {
    if (job.mode === 'gstr2a2b_pull' && wants(job, '2B')) {
      job.step = 'gstr2b_pull_dash';
      await setJob(job);
      banner('GSTR-2A ' + job.period + ' done; opening the returns dashboard for GSTR-2B…', '#2563eb');
      location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      return;
    }
    await advance(job);
  }

  // Shared by the two statement pulls below: given the job's period, the
  // financial-year key ('2026-2027') and the DD/MM/YYYY date-range bounds to
  // fetch (Apr 1 of the FY through today, or FY-end if the FY has already
  // closed) — both portal APIs accept an arbitrary range in one call, so
  // there's no need to loop month-by-month the way Liability/Cash Ledger do.
  function fyRangeForPull(period) {
    const [mm, yyyy] = String(period || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) return null;
    const startYear = mm >= 4 ? yyyy : yyyy - 1;
    const fy = startYear + '-' + (startYear + 1);
    const p2 = (n) => String(n).padStart(2, '0');
    const fyEnd = new Date(startYear + 1, 2, 31);
    const today = new Date();
    const tdateObj = today < fyEnd ? today : fyEnd;
    return {
      fy,
      fdate: '01/04/' + startYear,
      tdate: p2(tdateObj.getDate()) + '/' + p2(tdateObj.getMonth() + 1) + '/' + tdateObj.getFullYear(),
    };
  }


  // 0.21.13: a year's statement: an opening balance, a transaction list, or the
  // portal's word that there is nothing. Anything else throws (never saved as empty).
  function statementOf(json, api) {
    const root = json && !json.opnbal && !Array.isArray(json.tr) && json.data && typeof json.data === 'object' ? json.data : json;
    if (root && root.opnbal && typeof root.opnbal === 'object') return root;
    return { ...(root && typeof root === 'object' ? root : {}), tr: transactionsOf(json, api) };
  }

  // Electronic Credit Reversal and Re-claimed Statement — a REAL Dashboard
  // Quick Link (Services > Ledger > "Electronic Credit Reversal and
  // Re-claimed Statement"), confirmed live 2026-08-22:
  // internalapi/getRevRclmDetls?fdate=&tdate= returns every GSTR-3B filing's
  // Table 4A(5)/4B(2)/4D(1) ITC movement plus a running closing balance, for
  // the WHOLE requested date range in one call. Replaces this app's earlier
  // reconciliation-derived estimate — see gst_credit_reversal_reclaim_entries.
  async function handleRevRclmPull(job, cur, progress) {
    if (!/return\.gst\.gov\.in/.test(location.hostname)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    const range = fyRangeForPull(job.period);
    if (!range) { banner('Bad period for Credit Reversal and Re-claimed Statement.', '#dc2626'); await clearJob(); return; }
    banner('Reading Electronic Credit Reversal and Re-claimed Statement for FY ' + range.fy + '…' + progress);

    let data = null;
    try {
      const r = await fetch('https://return.gst.gov.in/returns/auth/internalapi/getRevRclmDetls?fdate=' + range.fdate + '&tdate=' + range.tdate, { credentials: 'include' });
      if (!r.ok) throw new Error('HTTP ' + r.status + ' from getRevRclmDetls');
      data = statementOf(await r.json(), 'getRevRclmDetls');
    } catch (e) {
      banner('Credit Reversal and Re-claimed Statement: could not read the portal API (' + (e && e.message) + ') — skipped.' + progress, '#dc2626');
      await notePullFailure(job, cur, 'credit_reversal', range.fy, (e && e.message) || 'unknown error');
      await sleep(1200);
      await advance(job);
      return;
    }

    const rows = [];
    if (data && data.opnbal) {
      const ob = data.opnbal;
      rows.push({
        client_id: cur.clientId, financial_year: range.fy, is_opening_balance: true,
        closing_balance_igst: numOr0(ob.igst), closing_balance_cgst: numOr0(ob.cgst),
        closing_balance_sgst: numOr0(ob.sgst), closing_balance_cess: numOr0(ob.cess),
      });
    }
    (data && Array.isArray(data.tr) ? data.tr : []).forEach((t) => {
      const a5 = t.itc4a5 || {}, b2 = t.itc4b2 || {}, d1 = t.itc4d1 || {}, cb = t.clsbal || {};
      rows.push({
        client_id: cur.clientId, financial_year: range.fy, is_opening_balance: false,
        return_period: rtnPrdToPeriod(t.rtnprd),
        transaction_date: t.trandt || null, reference_no: t.refno || null, description: t.desc || null,
        itc_claimed_igst: numOr0(a5.igst), itc_claimed_cgst: numOr0(a5.cgst), itc_claimed_sgst: numOr0(a5.sgst), itc_claimed_cess: numOr0(a5.cess),
        itc_reversed_igst: numOr0(b2.igst), itc_reversed_cgst: numOr0(b2.cgst), itc_reversed_sgst: numOr0(b2.sgst), itc_reversed_cess: numOr0(b2.cess),
        itc_reclaimed_igst: numOr0(d1.igst), itc_reclaimed_cgst: numOr0(d1.cgst), itc_reclaimed_sgst: numOr0(d1.sgst), itc_reclaimed_cess: numOr0(d1.cess),
        closing_balance_igst: numOr0(cb.igst), closing_balance_cgst: numOr0(cb.cgst), closing_balance_sgst: numOr0(cb.sgst), closing_balance_cess: numOr0(cb.cess),
      });
    });

    const unsaved = await savePullRows(job, cur, 'credit_reversal', range.fy, () => GSTKdb.replaceCreditReversalReclaimEntries(cur.clientId, range.fy, rows));
    debugPanel([
      'STEP: Electronic Credit Reversal and Re-claimed Statement  (' + location.pathname + ')',
      'FY                : ' + range.fy + '  (' + range.fdate + ' – ' + range.tdate + ')',
      'rows read         : ' + rows.length,
    ]);
    banner('Credit Reversal and Re-claimed Statement (FY ' + range.fy + ') → ' + (unsaved ? unsaved + '. The rows held earlier stay.' : rows.length + ' rows saved.') + progress, unsaved ? '#dc2626' : '#16a34a');
    await sleep(800);
    await advance(job);
  }

  // RCM Liability/ITC Statement — same story, another REAL Dashboard Quick
  // Link, confirmed live 2026-08-22: internalapi/getRcmDetls returns every
  // GSTR-3B filing's Table 3.1(d) RCM liability paid vs Table 4A(2)/4A(3) RCM
  // ITC claimed, plus a running closing balance. Table 4A(2) (import of
  // services) legally carries only IGST/Cess — RCM on imports is always
  // IGST under the IGST Act — and the portal's own response reflects that:
  // itc4a2 has no cgst/sgst keys at all, not zeros.
  async function handleRcmLiabPull(job, cur, progress) {
    if (!/return\.gst\.gov\.in/.test(location.hostname)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    const range = fyRangeForPull(job.period);
    if (!range) { banner('Bad period for RCM Liability/ITC Statement.', '#dc2626'); await clearJob(); return; }
    banner('Reading RCM Liability/ITC Statement for FY ' + range.fy + '…' + progress);

    let data = null;
    try {
      const r = await fetch('https://return.gst.gov.in/returns/auth/internalapi/getRcmDetls?fdate=' + range.fdate + '&tdate=' + range.tdate, { credentials: 'include' });
      if (!r.ok) throw new Error('HTTP ' + r.status + ' from getRcmDetls');
      data = statementOf(await r.json(), 'getRcmDetls');
    } catch (e) {
      banner('RCM Liability/ITC Statement: could not read the portal API (' + (e && e.message) + ') — skipped.' + progress, '#dc2626');
      await notePullFailure(job, cur, 'rcm_statement', range.fy, (e && e.message) || 'unknown error');
      await sleep(1200);
      await advance(job);
      return;
    }

    const rows = [];
    if (data && data.opnbal) {
      const ob = data.opnbal;
      rows.push({
        client_id: cur.clientId, financial_year: range.fy, is_opening_balance: true,
        closing_balance_igst: numOr0(ob.igst), closing_balance_cgst: numOr0(ob.cgst),
        closing_balance_sgst: numOr0(ob.sgst), closing_balance_cess: numOr0(ob.cess),
      });
    }
    (data && Array.isArray(data.tr) ? data.tr : []).forEach((t) => {
      const l31d = t.inwardsup_3_1d || {}, a2 = t.itc4a2 || {}, a3 = t.itc4a3 || {}, cb = t.clsbal || {};
      rows.push({
        client_id: cur.clientId, financial_year: range.fy, is_opening_balance: false,
        return_period: rtnPrdToPeriod(t.rtnprd),
        transaction_date: t.trandt || null, reference_no: t.refno || null, description: t.desc || null,
        liability_3_1d_igst: numOr0(l31d.igst), liability_3_1d_cgst: numOr0(l31d.cgst), liability_3_1d_sgst: numOr0(l31d.sgst), liability_3_1d_cess: numOr0(l31d.cess),
        itc_4a2_igst: numOr0(a2.igst), itc_4a2_cess: numOr0(a2.cess),
        itc_4a3_igst: numOr0(a3.igst), itc_4a3_cgst: numOr0(a3.cgst), itc_4a3_sgst: numOr0(a3.sgst), itc_4a3_cess: numOr0(a3.cess),
        closing_balance_igst: numOr0(cb.igst), closing_balance_cgst: numOr0(cb.cgst), closing_balance_sgst: numOr0(cb.sgst), closing_balance_cess: numOr0(cb.cess),
      });
    });

    const unsaved = await savePullRows(job, cur, 'rcm_statement', range.fy, () => GSTKdb.replaceRcmLiabilityItcEntries(cur.clientId, range.fy, rows));
    debugPanel([
      'STEP: RCM Liability/ITC Statement  (' + location.pathname + ')',
      'FY                : ' + range.fy + '  (' + range.fdate + ' – ' + range.tdate + ')',
      'rows read         : ' + rows.length,
    ]);
    banner('RCM Liability/ITC Statement (FY ' + range.fy + ') → ' + (unsaved ? unsaved + '. The rows held earlier stay.' : rows.length + ' rows saved.') + progress, unsaved ? '#dc2626' : '#16a34a');
    await sleep(800);
    await advance(job);
  }

  // GSTR-2B — full document-level pull. gstr2b.gst.gov.in is a SEPARATE
  // domain from return.gst.gov.in; a cold direct location.href to it 403s
  // (confirmed live — same "Access Denied" pattern as every other authenticated
  // deep-link in this app) — the SSO hand-off only happens via the returns
  // dashboard tile's own click, so this reuses handleTwob's cascading FY/
  // quarter/month select + Search + tile-find, clicking the tile's View
  // (not Download — that triggers the slow Excel-generation flow this
  // replaces) to land on gstr2b/auth/gstr2b/summary with a valid session.
  // getdata?rtnprd=MMYYYY there returns the FULL document-level 2B — every
  // counterparty invoice with item-level tax split, ITC eligibility (Y/N)
  // and IMS status — confirmed live against a real invoice (Google India,
  // July 2026-27). This is everything the Import 2B tab currently needs a
  // manual Excel import for, in one JSON call.
  async function handleGstr2bPullDash(job, cur, progress) {
    if (!/returns\/auth\/dashboard/.test(url)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    // 0.21.13: a dashboard that did not answer is this month's failure, not the
    // end of the queue and never "not generated".
    const fail2b = (why) => gstr2bFailed(job, cur, why, progress);
    if (!(await waitFor('select', 20000))) { await fail2b('the returns dashboard did not load'); return; }
    const MONTHS_FULL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const [mm, yyyy] = String(job.period || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) { banner('Bad GSTR-2B period.', '#dc2626'); await clearJob(); return; }
    const fyStart = mm >= 4 ? yyyy : yyyy - 1;
    const fyShort = fyStart + '-' + String((fyStart + 1) % 100).padStart(2, '0');
    const monthName = MONTHS_FULL[mm - 1];
    const q = mm >= 4 ? Math.ceil((mm - 3) / 3) : 4;

    banner('Selecting ' + monthName + ' ' + yyyy + ' on the dashboard…' + progress);
    if (!(await selectWhereOption(fyShort))) { await fail2b('the financial year could not be chosen on the returns dashboard'); return; }
    await sleep(700);
    await selectWhereOption('Quarter ' + q, { startsWith: true, timeout: 8000 });
    await sleep(700);
    if (!(await selectWhereOption(monthName, { timeout: 12000 }))) { await fail2b('the month could not be chosen on the returns dashboard'); return; }
    await sleep(300);
    const search = $('button.srchbtn') || $$('button').find((b) => /^search$/i.test((b.textContent || '').trim()));
    if (!search) { await fail2b('the Search button was not found on the returns dashboard'); return; }
    search.click();

    let viewBtn = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 15000 && !viewBtn) {
      await sleep(400);
      viewBtn = findTileButton(/gstr[\s-]*2b/i, /^view$/i, [/gstr[\s-]*1\b/i, /gstr[\s-]*2a/i, /gstr[\s-]*3b/i]);
    }
    if (!viewBtn && !$$('button, a').some((b) => /^(view|download|prepare online|prepare offline)$/i.test((b.textContent || '').trim()))) {
      await fail2b('the returns dashboard showed no return at all for ' + monthName + ' ' + yyyy);
      return;
    }
    if (!viewBtn) {
      // 0.13.0: a month without a GSTR-2B (not generated: a quarterly taxpayer's
      // first two months, or the previous GSTR-3B not filed) is recorded, status
      // only so an earlier 2B is kept, and the queue moves on. Before, it ended
      // the whole job.
      banner('No GSTR-2B tile with View for ' + monthName + ' ' + yyyy + ' (not generated?); moving on.' + progress, '#f59e0b');
      try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR2B', { status: 'NOT GENERATED / NOT FOUND (no GSTR-2B tile)', updated_at: new Date().toISOString() }); } catch (e2) { /* diagnostic only */ }
      await sleep(1200);
      await advance(job);
      return;
    }
    job.step = 'gstr2b_pull';
    await setJob(job);
    banner('Opening the GSTR-2B summary page…' + progress);
    viewBtn.click();
  }

  // 0.21.13: a month whose GSTR-2B was not read: recorded in the portal's words
  // (the 2B held earlier stays), the job reports it, and the queue moves on.
  async function gstr2bFailed(job, cur, why, progress) {
    const text = String(why || 'unknown error').slice(0, 400);
    job.pqFail = 'GSTR-2B ' + job.period + ': ' + text;
    banner('GSTR-2B ' + job.period + ': ' + text + '. The GSTR-2B held earlier stays.' + progress, '#dc2626');
    try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR2B', { status: 'PULL FAILED: ' + text, updated_at: new Date().toISOString() }); } catch (e) { /* the job already reports it */ }
    await sleep(1500);
    await advance(job);
  }

  // ── 2B parts (0.19.8) ──
  // A large GSTR-2B: getdata answers with the summary, a file count `fc` and no
  // docdata (seen live 26 Nov 2026: PBW BEARINGS, 2B of Jun 2025, Dec 2025,
  // Jan 2026 and Mar 2026, about 1.3 crore of ITC a month with no documents).
  // GSTN's API takes each part as file_number=1..fc; the portal's own getdata
  // is not confirmed to, so file_number, then file_num, then fn are tried on
  // part 1 and the first that brings documents is used for every part. Each
  // part's docdata is merged into one (arrays joined, nested sections too).
  // Returns { docdata, parts, param } or { problem }.
  function merge2bDocdata(into, part) {
    for (const [k, v] of Object.entries(part || {})) {
      if (Array.isArray(v)) into[k] = (Array.isArray(into[k]) ? into[k] : []).concat(v);
      else if (v && typeof v === 'object') into[k] = merge2bDocdata(into[k] && typeof into[k] === 'object' && !Array.isArray(into[k]) ? into[k] : {}, v);
    }
    return into;
  }
  // 0.21.13: first the way the portal's own page asks (`learned`: requests
  // inject.js saw on this host, then the names its scripts use), then the
  // guesses. A learned request is { method, url, body, param }: the value of
  // `param` (in the query, or in a JSON body) is the part number. Every part
  // must bring documents and differ from the first, or nothing is kept.
  // Refused documents (docRejdata) are merged beside docdata.
  function part2bRequests(rtnPrd, learned) {
    const base = 'https://gstr2b.gst.gov.in/gstr2b/auth/api/gstr2b/getdata?rtnprd=' + rtnPrd;
    const out = [];
    const seen = new Set();
    const add = (t) => { const k = t.param + '|' + (t.url || '').split('?')[0]; if (!seen.has(k)) { seen.add(k); out.push(t); } };
    for (const t of learned || []) add(t);
    for (const p of ['file_number', 'file_num', 'fn', 'fileNum', 'filenum', 'file_no', 'fileno']) add({ param: p, url: base });
    return out;
  }
  function part2bAsk(t, i) {
    const set = (u) => {
      const re = new RegExp('([?&]' + t.param + '=)[^&]*');
      return re.test(u) ? u.replace(re, '$1' + i) : u + (u.indexOf('?') < 0 ? '?' : '&') + t.param + '=' + i;
    };
    if (t.method === 'POST') return [t.url, { method: 'POST', body: JSON.stringify({ ...(t.body || {}), [t.param]: i }) }];
    return [set(t.url), undefined];
  }
  async function fetch2bParts(rtnPrd, fc, fetchJson, learned) {
    const n = Math.floor(Number(fc) || 0);
    if (n < 1) return { problem: 'no file count' };
    const partOf = (j) => {
      const root = j && j.data && typeof j.data === 'object' ? j.data : j;
      const d = root && root.docdata && typeof root.docdata === 'object' && Object.keys(root.docdata).length ? root.docdata : null;
      return d ? { docdata: d, docRejdata: root.docRejdata && typeof root.docRejdata === 'object' ? root.docRejdata : null } : null;
    };
    const tried = [];
    let worst = null;
    for (const t of part2bRequests(rtnPrd, learned)) {
      let first = null;
      try { first = partOf(await fetchJson(...part2bAsk(t, 1))); } catch (e) { tried.push(t.param + ': ' + ((e && e.message) || e)); continue; }
      if (!first) { tried.push(t.param + ': no documents'); continue; }
      const docdata = merge2bDocdata({}, first.docdata);
      const docRejdata = first.docRejdata ? merge2bDocdata({}, first.docRejdata) : {};
      const firstText = n > 1 ? JSON.stringify(first.docdata) : '';
      let problem = null;
      for (let i = 2; i <= n && !problem; i++) {
        let d = null;
        try { d = partOf(await fetchJson(...part2bAsk(t, i))); } catch (e) { problem = 'part ' + i + ' of ' + n + ' failed: ' + ((e && e.message) || e); break; }
        if (!d) problem = 'part ' + i + ' of ' + n + ' came back without documents';
        else if (JSON.stringify(d.docdata) === firstText) problem = 'part ' + i + ' of ' + n + ' was part 1 again (the portal does not take ' + t.param + ')';
        else { merge2bDocdata(docdata, d.docdata); if (d.docRejdata) merge2bDocdata(docRejdata, d.docRejdata); }
      }
      if (!problem) return { docdata, ...(Object.keys(docRejdata).length ? { docRejdata } : {}), parts: n, param: t.param, tried };
      tried.push(t.param + ': ' + problem);
      worst = worst || problem;
    }
    if (worst) return { problem: worst, tried };
    return { problem: 'the portal gave no documents for part 1 of ' + n + ' (' + tried.join('; ') + ')', tried };
  }
  // A request the page made, as a pattern to ask the other parts by: the one
  // parameter (query or JSON body) that holds a part number (1 to fc).
  function learned2bRequests(seen, rtnPrd, fc) {
    const out = [];
    const isPart = (k, v) => !/rtn|prd|period|fy|year|gstin|_$/i.test(k) && /^\d{1,4}$/.test(String(v)) && Number(v) >= 1 && Number(v) <= Math.max(1, Number(fc) || 1);
    for (const r of seen || []) {
      let u = null;
      try { u = new URL(r.url, 'https://gstr2b.gst.gov.in/'); } catch (e) { continue; }
      if (u.host !== 'gstr2b.gst.gov.in' || !/\/api\//.test(u.pathname) || /summary|download|generate|save/i.test(u.pathname)) continue;
      if (String(r.url).indexOf(rtnPrd) < 0 && String(r.body || '').indexOf(rtnPrd) < 0) continue;
      if ((r.method || 'GET') === 'GET') {
        for (const [k, v] of u.searchParams) if (isPart(k, v)) out.push({ method: 'GET', url: u.origin + u.pathname + u.search, param: k });
      } else {
        let b = null;
        try { b = JSON.parse(r.body); } catch (e) { b = null; }
        if (b && typeof b === 'object') for (const [k, v] of Object.entries(b)) if (isPart(k, v)) out.push({ method: 'POST', url: u.origin + u.pathname + u.search, body: b, param: k });
      }
    }
    return out;
  }
  // The names the page's own scripts put after getdata?…rtnprd=.
  function hinted2bParams(scriptText) {
    const names = [];
    const calls = [];
    for (const m of String(scriptText || '').matchAll(/getdata\b[^;]{0,220}/g)) {
      calls.push(m[0].slice(0, 160));
      for (const p of m[0].matchAll(/[?&]([A-Za-z_]{1,24})=/g)) if (!/^(rtnprd|rtn_prd|gstin)$/i.test(p[1]) && !names.includes(p[1])) names.push(p[1]);
    }
    return { names, calls: calls.slice(0, 5) };
  }
  // A request's address without its values: what is kept in _gstk for a person to read.
  function shapeOf2b(r) {
    let u = null;
    try { u = new URL(r.url, 'https://gstr2b.gst.gov.in/'); } catch (e) { return ''; }
    const mask = (v) => (/^\d+$/.test(v) ? '<' + v.length + ' digits>' : v ? '<text>' : '');
    let body = '';
    try { const b = JSON.parse(r.body); body = b && typeof b === 'object' ? ' {' + Object.keys(b).slice(0, 10).join(', ') + '}' : ''; } catch (e) { body = ''; }
    return ((r.method || 'GET') + ' ' + u.pathname.replace(/\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]{3}/g, '<gstin>') + (u.search ? '?' + [...u.searchParams].map(([k, v]) => k + '=' + mask(v)).join('&') : '') + body
      + ' -> ' + (r.status || '?') + (r.dd ? ' documents' : '') + (r.keys ? ' [' + r.keys + ']' : '')).slice(0, 300);
  }
  // ── end 2B parts ──

  async function handleGstr2bPull(job, cur, progress) {
    if (!/gstr2b\.gst\.gov\.in/.test(location.hostname)) { banner('Did not reach the GSTR-2B summary page (at ' + location.hostname + location.pathname + ').', '#f59e0b'); await clearJob(); return; }
    const [mm, yyyy] = String(job.period || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) { banner('Bad GSTR-2B period.', '#dc2626'); await clearJob(); return; }
    const rtnPrd = String(mm).padStart(2, '0') + yyyy;
    banner('Reading GSTR-2B for ' + job.period + '…' + progress);

    const ans = await portalJson('https://gstr2b.gst.gov.in/gstr2b/auth/api/gstr2b/getdata?rtnprd=' + rtnPrd);
    const data = ans.json && ans.json.data && typeof ans.json.data === 'object' && Object.keys(ans.json.data).length ? ans.json.data : null;

    if (!data) {
      // 0.21.13: not generated only when the portal says so (or answers with
      // nothing at all); an error is a failed pull, in its own words.
      const words = portalWords(ans.json);
      const plain = !ans.problem && !words && String(ans.json && ans.json.status) !== '0';
      if (ans.problem || !(plain || saysNoData(words) || /\bnot\s+(?:yet\s+)?(?:been\s+)?(?:generated|available)\b|\bwill\s+be\s+(?:generated|available)\b/i.test(words))) {
        await gstr2bFailed(job, cur, ans.problem || 'the portal answered: ' + (words || JSON.stringify(ans.json).slice(0, 160)), progress);
        return;
      }
      banner('GSTR-2B not generated on the portal for ' + job.period + '.' + progress, '#f59e0b');
      await saveFiledReturn(job, cur, 'GSTR2B', { status: 'NOT GENERATED / NOT FOUND', updated_at: new Date().toISOString() });
      await sleep(1200);
      await advance(job);
      return;
    }

    // 0.19.8: a large 2B comes as its summary and a file count; read every part.
    let partsNote = '';
    if (data.fc && (!data.docdata || !Object.keys(data.docdata).length)) {
      banner('GSTR-2B ' + job.period + ' is large (' + data.fc + ' file(s)); reading each part…' + progress);
      const stopBeat = startHeartbeat();
      let got;
      try { got = await read2bParts(rtnPrd, data.fc, progress); } finally { stopBeat(); }
      if (got.docdata) {
        data.docdata = got.docdata;
        if (got.docRejdata && !(data.docRejdata && Object.keys(data.docRejdata).length)) data.docRejdata = got.docRejdata;
        data._gstk = { parts: got.parts, param: got.param };
        partsNote = ' (' + got.parts + ' part(s))';
      } else {
        data._gstk = { parts: 0, problem: got.problem, ...(got.tried && got.tried.length ? { tried: got.tried.slice(0, 20) } : {}), ...(got.seen && got.seen.length ? { seen: got.seen } : {}), ...(got.hints && got.hints.length ? { hints: got.hints } : {}), v: EXT_VERSION };
        partsNote = ' — SUMMARY ONLY: ' + got.problem;
        job.pqFail = 'GSTR-2B ' + job.period + ': summary only, ' + got.problem;
      }
    }
    const patchObj = { status: 'Generated', summary: data, updated_at: new Date().toISOString(), pulled_at: new Date().toISOString() };
    const unsaved = await saveFiledReturn(job, cur, 'GSTR2B', patchObj);
    const docCount = (data.docdata && data.docdata.b2b && data.docdata.b2b.length) || 0;
    debugPanel([
      'STEP: GSTR-2B  (' + location.pathname + ')',
      'B2B counterparties: ' + docCount,
      ...(data._gstk && data._gstk.problem ? ['large 2B not read : ' + data._gstk.problem, ...(data._gstk.seen || []).map((x) => '  page asked      : ' + x)] : []),
    ]);
    if (unsaved) banner('GSTR-2B ' + job.period + ' read, but NOT saved: ' + unsaved + '.' + progress, '#dc2626');
    else banner('GSTR-2B ' + job.period + ' → saved' + (partsNote.indexOf('SUMMARY ONLY') >= 0 ? '' : ' ✓') + ' (' + docCount + ' B2B counterparties)' + partsNote + '.' + progress, partsNote.indexOf('SUMMARY ONLY') >= 0 ? '#f59e0b' : '#16a34a');
    await sleep(800);
    await advance(job);
  }

  // 0.21.13: the parts of a large 2B. In order: the requests this page made by
  // itself, the names its scripts use, the guesses; and when none brings the
  // documents, the page's own button for the details is pressed once and what
  // it then asks is learned from. What was tried and seen goes with the result.
  function captured2b() {
    try { const l = JSON.parse(sessionStorage.getItem('__gstk2B') || '[]'); return Array.isArray(l) ? l : []; } catch (e) { return []; }
  }
  async function scripts2b() {
    const names = [], calls = [];
    const srcs = $$('script[src]').map((x) => x.src).filter((u) => /^https:\/\/[\w.-]*gst\.gov\.in\//.test(u) && !/jquery|angular(?!.*app)|bootstrap|analytics/i.test(u)).slice(0, 15);
    for (const u of srcs) {
      let text = '';
      try {
        if (new URL(u).origin === location.origin) { const r = await fetch(u, { credentials: 'include' }); text = r.ok ? await r.text() : ''; }
        else text = new TextDecoder().decode(base64ToArrayBuffer((await GSTKdb.fetchCrossOriginAsBase64(u)).base64));
      } catch (e) { continue; }
      const h = hinted2bParams(text);
      for (const n of h.names) if (!names.includes(n)) names.push(n);
      calls.push(...h.calls);
    }
    return { names, calls: calls.slice(0, 5) };
  }
  async function read2bParts(rtnPrd, fc, progress) {
    const fetchJson = async (u, init) => {
      let last = null;
      for (let i = 0; i < 3; i++) {
        try {
          const r = await fetch(u, { credentials: 'include', ...(init ? { ...init, headers: { 'Content-Type': 'application/json' } } : {}) });
          if (r.ok) return await r.json();
          last = new Error('HTTP ' + r.status);
          if (r.status < 500 && r.status !== 429) throw Object.assign(last, { final: true });
        } catch (e) { last = e; if (e && e.final) throw e; }
        await sleep(1200 * (i + 1));
      }
      throw last;
    };
    const base = 'https://gstr2b.gst.gov.in/gstr2b/auth/api/gstr2b/getdata?rtnprd=' + rtnPrd;
    let hints = { names: [], calls: [] };
    try { hints = await scripts2b(); } catch (e) { /* hints only */ }
    const learned = learned2bRequests(captured2b(), rtnPrd, fc).concat(hints.names.map((param) => ({ method: 'GET', url: base, param })));
    let got = await fetch2bParts(rtnPrd, fc, fetchJson, learned);
    if (!got.docdata) {
      const before = captured2b().length;
      const btn = $$('button, a').find((b) => /download/i.test(b.textContent || '') && /details/i.test(b.textContent || '') && /2b/i.test(b.textContent || '') && !/advisory|manual|help/i.test(b.textContent || ''));
      if (btn) {
        banner('GSTR-2B is large; asking for its details the way the portal\'s page does…' + progress);
        btn.click();
        const t0 = Date.now();
        while (Date.now() - t0 < 20000 && captured2b().length <= before) await sleep(500);
        await sleep(2000);
        const more = learned2bRequests(captured2b().slice(before), rtnPrd, fc);
        if (more.length) {
          const again = await fetch2bParts(rtnPrd, fc, fetchJson, more);
          if (again.docdata) got = again;
        }
      }
    }
    return { ...got, seen: [...new Set(captured2b().map(shapeOf2b).filter(Boolean))].slice(-15), hints: hints.calls };
  }

  // GSTR-1 filed JSON — the SAME invoice-level JSON schema this app already
  // uses for its own pre-filing draft (gstr1_data.raw_json), but pulled
  // straight from the portal's "Offline Download for GSTR-1" feature
  // instead. Confirmed live (2026-08-21): GET api/offline/download/generate?
  // flag=0&rtn_prd=MMYYYY&rtn_typ=GSTR1 (no page navigation/button-click
  // needed — the API takes rtn_prd directly) returns {status:1,
  // data:{url}} once ready, pointing to a ZIP on files.gst.gov.in containing
  // exactly one .json file. Generation is async and can take up to 20
  // minutes for a period never generated before (confirmed via the portal's
  // own banner text) — this polls a bounded number of times within one page
  // load and saves a PENDING status (not a failure) if it's still cooking,
  // rather than blocking indefinitely; re-running Pull later picks up the
  // now-cached file (confirmed: a previously-generated period returns
  // status:1 near-instantly on a later call).
  // 0.21.3: rebuilt after KV Infocom's HSN Pull (12 Dec 2026; also Tisha
  // International, Sarkhej Motor Transport and SBL-GJ on 11 Dec). Up to 0.21.2
  // each month asked the portal for its file and waited ~90 seconds; a file
  // the portal had not prepared before takes up to 20 minutes, so a 12-month
  // Pull walked through all twelve and saved 1 to 3 of them ("PENDING") and
  // every new Pull started the clock again. Now a Pull asks for every month's
  // file at once (the portal prepares them side by side), then goes round the
  // months still being prepared every 30 seconds, saving each the moment it
  // is ready, for as long as files keep arriving: it gives up only after 25
  // minutes with no new file (or 2 hours in all). Each month's state is
  // written as it changes (status PENDING / PULL FAILED / the JSON itself), so
  // the app shows month by month what is saved, preparing or failed. A
  // dropped session logs in again and carries on with the months not yet
  // saved (job.g1j keeps them); a month already saved is never asked again.
  // Declared as a function (hoisted): the dispatcher runs before a const this far down is initialised.
  function g1jC() { return { POLL_MS: 30000, STALL_MS: 25 * 60 * 1000, MAX_MS: 2 * 60 * 60 * 1000, GAP_MS: 1500, MAX_RELOGINS: 3 }; }
  function g1jRtnPrd(p) { const [mm, yyyy] = String(p || '').split('/').map((n) => parseInt(n, 10)); return mm && yyyy ? String(mm).padStart(2, '0') + yyyy : null; }
  function g1jShort(p) { const [mm, yyyy] = String(p || '').split('/'); const n = ['', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar']; const i = ((parseInt(mm, 10) + 8) % 12) + 1; return (n[i] || mm) + ' ' + String(yyyy || '').slice(-2); }
  // An answer that says the return is not there (not a file being prepared).
  function g1jNotThere(j) {
    const t = JSON.stringify(j || {}).toLowerCase();
    return /not\s*filed|no\s*record|no\s*data|not\s*found|does not exist|not available for the selected/.test(t) && !(j && j.status === 1);
  }
  async function g1jStatus(cur, period, status) {
    try { await GSTKdb.upsertFiledReturn(cur.clientId, period, 'GSTR1', { status, updated_at: new Date().toISOString() }); return true; } catch (e) { return false; }
  }
  // 0.21.13: a large GSTR-1 comes as several files. Their lists are joined, the
  // lists inside a section too (hsn.data / hsn_b2b / hsn_b2c, nil.inv,
  // doc_issue.doc_det, supeco.*): before, only the first file's HSN, nil and
  // documents issued were kept. The documents issued and the nil rows are
  // whole-return tables, so a row a second file repeats exactly is kept once.
  function joinReturnParts(into, part, inside) {
    const out = { ...(into || {}) };
    for (const [k, v] of Object.entries(part || {})) {
      const held = out[k];
      if (held === undefined || held === null) out[k] = v;
      else if (Array.isArray(held) && Array.isArray(v)) {
        const seen = inside ? new Set(held.map((x) => JSON.stringify(x))) : null;
        out[k] = held.concat(seen ? v.filter((x) => !seen.has(JSON.stringify(x))) : v);
      } else if (typeof held === 'object' && !Array.isArray(held) && v && typeof v === 'object' && !Array.isArray(v)) out[k] = joinReturnParts(held, v, true);
    }
    return out;
  }
  // One month, one call: { saved } | { preparing } | { failed, why } | { gone, why }; a lost session throws.
  async function g1jAsk(cur, period, m) {
    const rtnPrd = g1jRtnPrd(period);
    const a = await g1Get(g1Base() + 'offline/download/generate?flag=0&rtn_prd=' + rtnPrd + '&rtn_typ=GSTR1');
    if (a.problem) return { failed: true, why: a.problem };
    const j = a.json;
    if (!(j && j.status === 1 && j.data && j.data.url)) {
      // The same "not there" answer three times running is an answer, not a file in the making.
      if (g1jNotThere(j)) { m.notThere = (m.notThere || 0) + 1; if (m.notThere >= 3) return { gone: true, why: JSON.stringify(j).slice(0, 160) }; } else m.notThere = 0;
      m.last = JSON.stringify(j || {}).slice(0, 160);
      return { preparing: true };
    }
    let json = null;
    try {
      const urls = Array.isArray(j.data.url) ? j.data.url : [j.data.url];
      for (const u of urls) {
        const { base64 } = await GSTKdb.fetchCrossOriginAsBase64(u);
        const part = (await extractJsonFromZip(base64ToArrayBuffer(base64))).json;
        json = json ? joinReturnParts(json, part) : part;
      }
    } catch (e) { return { failed: true, why: 'the file could not be downloaded or opened (' + ((e && e.message) || 'unknown') + ')' }; }
    if (!json) return { failed: true, why: 'the portal gave an empty file' };
    if (json.fp && String(json.fp) !== rtnPrd) return { failed: true, why: 'the portal gave the file of ' + json.fp + ', not ' + rtnPrd };
    const other = await otherLogin(null, cur, { full_json: json }, false);
    if (other) return { failed: true, why: other };
    // 0.21.13: Filed, the ARN and the date come from the form details, never from the file alone.
    const form = await formDetailsOf(rtnPrd, 'GSTR1');
    const now = new Date().toISOString();
    try {
      await GSTKdb.upsertFiledReturn(cur.clientId, period, 'GSTR1', { full_json: json, full_json_pulled_at: now, updated_at: now, pulled_at: now, ...filingOf(form.data, unprovenFiling()) });
    } catch (e) { return { failed: true, why: 'downloaded, but GST Keeper could not save it (' + ((e && e.message) || 'unknown') + ')' }; }
    return { saved: true };
  }
  function g1jLine(g) {
    const by = (s) => g.order.filter((p) => g.months[p].state === s);
    const saved = by('saved'), prep = by('preparing').concat(by('todo')), bad = by('failed').concat(by('gone'));
    return saved.length + ' of ' + g.order.length + ' saved'
      + (prep.length ? ' · preparing on the portal: ' + prep.map(g1jShort).join(', ') : '')
      + (bad.length ? ' · not pulled: ' + bad.map(g1jShort).join(', ') : '');
  }
  // The Pull is over for this client: say what each month came to, then the usual advance (next client / next job / done).
  async function g1jFinish(job, cur, g, why) {
    const open = g.order.filter((p) => ['todo', 'preparing'].includes(g.months[p].state));
    const mins = Math.round((Date.now() - g.startedAt) / 60000);
    for (const p of open) {
      g.months[p].state = 'failed';
      await g1jStatus(cur, p, why === 'session'
        ? 'PULL FAILED: the portal session kept dropping before this month\'s file was ready (' + istTime(Date.now()) + '); Pull again (Fetch missing)'
        : 'PENDING: the portal had not prepared this month\'s file after ' + mins + ' min (' + istTime(Date.now()) + '); Pull again (Fetch missing) to collect it');
    }
    const saved = g.order.filter((p) => g.months[p].state === 'saved').length;
    const all = saved === g.order.length;
    banner('GSTR-1 filed JSON: ' + g1jLine(g) + (all ? ' ✓' : '. Pull again with Fetch missing for the rest; months saved are not asked again.'), all ? '#16a34a' : '#f59e0b');
    if (!all && job.pullQueue) job.pqFail = 'GSTR-1 filed JSON: ' + g1jLine(g) + '.';
    delete job.g1j;
    job.periodIdx = Math.max(job.periods.length - 1, 0);
    job.period = job.periods[job.periodIdx];
    await setJob(job);
    await sleep(2500);
    await advance(job);
  }
  async function handleGstr1JsonPull(job, cur, progress) {
    if (!/return\.gst\.gov\.in/.test(location.hostname)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    const months = [...new Set(job.periods.slice(job.periodIdx || 0).filter((p) => g1jRtnPrd(p)))];
    if (!months.length) { banner('Bad GSTR-1 JSON period.', '#dc2626'); await clearJob(); return; }
    let g = job.g1j;
    if (!g || g.clientId !== cur.clientId) {
      g = job.g1j = { clientId: cur.clientId, order: months, months: {}, startedAt: Date.now(), progressAt: Date.now(), relogins: 0 };
    }
    for (const p of g.order) if (!g.months[p]) g.months[p] = { state: 'todo', errs: 0 };
    // No heartbeat: every ask saves the job (setJob stamps lastActivityAt), at least every 30 seconds,
    // and a heartbeat's write of an older copy could undo a month just marked saved.
    await setJob(job);
    let end = 'time';
    try {
      for (let round = 0; ; round++) {
        if (!(await stillMine(job))) return; // stopped from the popup or the app: nothing more is written
        const open = g.order.filter((p) => ['todo', 'preparing'].includes(g.months[p].state));
        if (!open.length) break;
        const waited = Date.now() - g.progressAt;
        if (waited > g1jC().STALL_MS || Date.now() - g.startedAt > g1jC().MAX_MS) break;
        const roundStart = Date.now();
        for (const p of open) {
          const m = g.months[p];
          banner('GSTR-1 filed JSON: asking the portal for ' + g1jShort(p) + '… ' + g1jLine(g) + progress);
          const r = await g1jAsk(cur, p, m);
          if (r.saved) { m.state = 'saved'; g.progressAt = Date.now(); }
          else if (r.gone) { m.state = 'gone'; await g1jStatus(cur, p, 'NOT FILED / NOT FOUND: the portal has no filed GSTR-1 file for this month (' + pqClipC(r.why, 120) + ')'); }
          else if (r.failed) {
            m.errs++;
            m.why = r.why;
            // A passing fault (the portal busy, the network) is tried again next round; five in a row is the month's answer.
            if (m.errs >= 5) { m.state = 'failed'; await g1jStatus(cur, p, 'PULL FAILED: ' + pqClipC(r.why, 200)); }
          } else {
            m.errs = 0;
            if (m.state === 'todo') { m.state = 'preparing'; m.askedAt = Date.now(); await g1jStatus(cur, p, 'PENDING: the portal is preparing the file (asked ' + istTime(Date.now()) + '); the Pull is waiting for it'); }
          }
          await setJob(job);
          await sleep(g1jC().GAP_MS);
        }
        const still = g.order.filter((p) => ['todo', 'preparing'].includes(g.months[p].state));
        if (!still.length) break;
        const minsSince = Math.floor((Date.now() - g.startedAt) / 60000);
        const left = Math.max(0, Math.ceil((g1jC().STALL_MS - (Date.now() - g.progressAt)) / 60000));
        banner('GSTR-1 filed JSON: ' + g1jLine(g) + '. The portal prepares a month\'s file in up to 20 minutes; checking again every 30 seconds'
          + (minsSince ? ' (' + minsSince + ' min so far; gives up after ' + left + ' more min without a new file)' : '') + '. Keep this tab open.' + progress, '#f59e0b');
        const rest = g1jC().POLL_MS - (Date.now() - roundStart);
        if (rest > 0) await sleep(rest);
      }
    } catch (e) {
      if (e && e.g1Session && (g.relogins = (g.relogins || 0) + 1) <= g1jC().MAX_RELOGINS) {
        banner('GSTR-1 filed JSON: the portal session dropped (' + e.message + '). Logging in again (' + g.relogins + ' of ' + g1jC().MAX_RELOGINS + '); the Pull carries on with the months not yet saved. ' + g1jLine(g) + progress, '#f59e0b');
        await setJob(job);
        await sleep(800);
        location.href = 'https://services.gst.gov.in/services/login';
        return;
      }
      if (e && e.g1Session) end = 'session';
      else {
        banner('GSTR-1 filed JSON: ' + ((e && e.message) || 'unknown error') + '. ' + g1jLine(g) + progress, '#dc2626');
        for (const p of g.order) if (['todo', 'preparing'].includes(g.months[p].state)) { g.months[p].state = 'failed'; await g1jStatus(cur, p, 'PULL FAILED: ' + pqClipC((e && e.message) || 'unknown error', 200)); }
        end = 'error';
      }
    }
    await g1jFinish(job, cur, g, end);
  }
  function pqClipC(s, n) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n || 200); }

  // ── 0.19.1: full GSTR-1 pull, every section of every month (mode gstr1_full_pull) ──
  // The full-year GSTR-1 documents report's Pull. 0.18.7's gstr1_json_pull
  // waits up to 90 s a month for the portal's offline file and, when the file
  // is still being prepared (as it is for most months the first time: up to
  // 20 minutes), saves nothing for that month, so a year took many Pulls. This
  // mode never waits on the file alone. For each month:
  //   1. the GSTR-1 summary (api/gstr1/summary, confirmed live): which sections
  //      hold records, how many, and the counterparties of each;
  //   2. the offline file once (offline/download/generate): taken if ready,
  //      otherwise requested so the portal starts preparing it;
  //   3. without the file, every section read from the portal's GSTR-1 view,
  //      section by section and, where the summary lists counterparties (B2B,
  //      CDNR, their amendments) or states (B2CL), one by one; each read is
  //      tried up to three times, and the address that answers is kept for the
  //      rest of the job;
  //   4. what was read is checked against the summary's counts, section by
  //      section, and saved with that record (full_json._gstk).
  // A month left incomplete is tried again once at the end of the run, when
  // its offline file has had time to be prepared (waiting up to 3 minutes for
  // it then). A dropped session sends the tab to the dashboard without moving
  // on, so the usual re-login (three at most) resumes the same month.
  // NOT confirmed live: the section addresses of step 3 (api/gstr1/<section>,
  // with ctin / state_cd / pos) are the likely ones by analogy with GSTR-2A's
  // confirmed api/gstr2a/b2b?ctin=; full_json._gstk records which answered.
  // Declared as functions (hoisted): content.js runs its job before reaching later const lines.
  function g1Base() { return 'https://return.gst.gov.in/returns/auth/api/'; }
  // Summary section name → JSON key, the portal's names for its view, and how it is split.
  function g1Sections() { return [
    { sec: 'B2B', key: 'b2b', names: ['b2b'], by: 'ctin', docs: (v) => sumLen(v, 'inv') },
    { sec: 'B2BA', key: 'b2ba', names: ['b2ba'], by: 'ctin', docs: (v) => sumLen(v, 'inv') },
    { sec: 'B2CL', key: 'b2cl', names: ['b2cl'], by: 'state', docs: (v) => sumLen(v, 'inv') },
    { sec: 'B2CLA', key: 'b2cla', names: ['b2cla'], by: 'state', docs: (v) => sumLen(v, 'inv') },
    { sec: 'B2CS', key: 'b2cs', names: ['b2cs'] },
    { sec: 'B2CSA', key: 'b2csa', names: ['b2csa'] },
    { sec: 'CDNR', key: 'cdnr', names: ['cdnr', 'cdn'], by: 'ctin', docs: (v) => sumLen(v, 'nt') },
    { sec: 'CDNRA', key: 'cdnra', names: ['cdnra', 'cdna'], by: 'ctin', docs: (v) => sumLen(v, 'nt') },
    { sec: 'CDNUR', key: 'cdnur', names: ['cdnur'], docs: (v) => (Array.isArray(v) ? v.length : 0) },
    { sec: 'CDNURA', key: 'cdnura', names: ['cdnura'], docs: (v) => (Array.isArray(v) ? v.length : 0) },
    { sec: 'EXP', key: 'exp', names: ['exp'], docs: (v) => sumLen(v, 'inv') },
    { sec: 'EXPA', key: 'expa', names: ['expa'], docs: (v) => sumLen(v, 'inv') },
    { sec: 'AT', key: 'at', names: ['at'] },
    { sec: 'ATA', key: 'ata', names: ['ata'] },
    { sec: 'TXPD', key: 'txpd', names: ['txp', 'txpd'], alt: ['txp'] },
    { sec: 'TXPDA', key: 'txpda', names: ['txpa', 'txpda'], alt: ['txpa'] },
    { sec: 'NIL', key: 'nil', names: ['nil'] },
    { sec: 'HSN', key: 'hsn', names: ['hsnsum', 'hsn'], alt: ['hsnsum'] },
    { sec: 'DOC_ISSUE', key: 'doc_issue', names: ['docissue', 'doc_issue', 'docs'], alt: ['docissue', 'doc_det'] },
    { sec: 'SUPECO', key: 'supeco', names: ['supeco'] },
    { sec: 'SUPECOA', key: 'supecoa', names: ['supecoa'] },
    { sec: 'ECOM', key: 'ecom', names: ['ecom'] },
    { sec: 'ECOMA', key: 'ecoma', names: ['ecoma'] },
  ]; }
  function sumLen(v, k) { return Array.isArray(v) ? v.reduce((a, x) => a + (x && Array.isArray(x[k]) ? x[k].length : 0), 0) : 0; }
  function g1SessionLost(msg) { const e = new Error(msg); e.g1Session = true; return e; }

  // One GET to the portal, three tries. { json } or { problem }; a lost session throws G1SessionLost.
  async function g1Get(url) {
    let problem = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await fetch(url, { credentials: 'include' });
        if (r.status === 401 || r.status === 403) throw g1SessionLost('HTTP ' + r.status);
        const text = await r.text();
        if (/<html|<!doctype/i.test(text.slice(0, 200))) {
          if (/services\/login|accessdenied|session/i.test(text) || /login/i.test(r.url || '')) throw g1SessionLost('the portal answered with its login page');
          problem = 'HTTP ' + r.status + ', a web page instead of data';
        } else {
          let j = null;
          try { j = JSON.parse(text); } catch (e) { j = null; }
          // A refusal (5xx, 429…) is tried again; an answer that there is no data is an answer.
          if (j && typeof j === 'object' && (r.ok || r.status === 404 || g1NoData(j))) return { json: j, status: r.status };
          problem = 'HTTP ' + r.status + (j ? ': ' + JSON.stringify(j).slice(0, 120) : ', not JSON');
        }
        if (r.status === 404) return { problem };
      } catch (e) {
        if ((e && e.g1Session)) throw e;
        problem = (e && e.message) || 'network error';
      }
      await sleep(800 * (attempt + 1));
    }
    return { problem };
  }

  // A section's data in an answer: under its key (or one of its other names), else under data.
  function g1Pick(j, s) {
    const roots = [j, j && j.data].filter((x) => x && typeof x === 'object');
    for (const root of roots) {
      for (const k of [s.key, ...s.names, ...(s.alt || [])]) {
        if (root[k] !== undefined && root[k] !== null && (Array.isArray(root[k]) || typeof root[k] === 'object')) return root[k];
      }
    }
    return undefined;
  }
  function g1NoData(j) {
    const msg = JSON.stringify((j && (j.error || j.message || j.msg)) || '').toLowerCase();
    return /no (data|record|invoice|document)|not found|no details/.test(msg);
  }
  function g1TooLarge(j) { return !!(j && (j.token || j.est || (j.data && (j.data.token || j.data.est)))); }

  // The summary's sections: { B2B: { expected, cpty: [ctin…], states: [code…] } }.
  function g1SummarySections(summary) {
    const out = {};
    const list = (summary && (summary.sec_sum || summary.secSum)) || [];
    for (const x of Array.isArray(list) ? list : []) {
      const name = String(x.sec_nm || x.secNm || '').toUpperCase();
      if (!name) continue;
      const cps = Array.isArray(x.cpty_sum) ? x.cpty_sum : [];
      out[name] = {
        expected: Number(x.ttl_rec || x.ttlRec || 0) || 0,
        cpty: [...new Set(cps.map((c) => c && c.ctin).filter(Boolean))],
        states: [...new Set(cps.map((c) => c && (c.state_cd || c.pos)).filter(Boolean))],
      };
    }
    // A section the summary gives only in parts (B2B_4A, B2B_SEZWP…): its parts added up.
    for (const s of g1Sections()) {
      if (out[s.sec]) continue;
      const parts = Object.keys(out).filter((k) => k.startsWith(s.sec + '_'));
      if (!parts.length) continue;
      out[s.sec] = {
        expected: parts.reduce((a, k) => a + out[k].expected, 0),
        cpty: [...new Set(parts.flatMap((k) => out[k].cpty))],
        states: [...new Set(parts.flatMap((k) => out[k].states))],
      };
    }
    return out;
  }

  // Read one section of the month; job.g1Api keeps the address form that answered.
  // 0.21.4: rt names the return (GSTR-1 by default; g1aRet() for GSTR-1A, its
  // own path and its own remembered addresses).
  async function g1ReadSection(job, rtnPrd, s, info, rt) {
    const path = (rt && rt.path) || 'gstr1';
    const apiField = (rt && rt.apiField) || 'g1Api';
    job[apiField] = job[apiField] || {};
    const api = job[apiField];
    const remembered = api[s.sec];
    const names = remembered ? [remembered] : s.names;
    const tried = [];
    const parts = s.by === 'ctin' && info && info.cpty.length ? info.cpty.map((c) => ['ctin', c])
      : s.by === 'state' && info && info.states.length ? info.states.map((c) => ['state_cd', c]) : [null];
    let merged = s.by || ['b2cs', 'b2csa', 'cdnur', 'cdnura', 'exp', 'expa', 'at', 'ata', 'txpd', 'txpda'].includes(s.key) ? [] : null;
    const failedParts = [];
    let answered = false;
    for (const part of parts) {
      let got = false;
      for (const name of names) {
        const qs = 'rtn_prd=' + rtnPrd + (part ? '&' + part[0] + '=' + encodeURIComponent(part[1]) : '');
        const urls = [g1Base() + path + '/' + name + '?' + qs];
        if (part && part[0] === 'state_cd') urls.push(g1Base() + path + '/' + name + '?rtn_prd=' + rtnPrd + '&pos=' + encodeURIComponent(part[1]));
        for (const url of urls) {
          const a = await g1Get(url);
          await sleep(150); // deliberate throttle, as for GSTR-2A's suppliers
          if (a.problem) { tried.push(name + ': ' + a.problem); continue; }
          if (g1TooLarge(a.json)) { tried.push(name + ': the portal offers this section only as a file'); continue; }
          const v = g1Pick(a.json, s);
          if (v === undefined) {
            if (g1NoData(a.json)) { got = true; answered = true; api[s.sec] = name; break; }
            tried.push(name + ': answered without ' + s.key + ' (' + JSON.stringify(a.json).slice(0, 120) + ')');
            continue;
          }
          got = true; answered = true; api[s.sec] = name;
          if (Array.isArray(v)) { merged = (merged || []).concat(v); } else if (Array.isArray(merged) && v && typeof v === 'object') { merged.push(v); } else { merged = v; }
          break;
        }
        if (got) break;
      }
      if (!got && part) failedParts.push(part[1]);
      if (!got && !part) break;
    }
    return { data: answered ? merged : undefined, failedParts, problem: answered ? '' : (tried.slice(-3).join('; ') || 'no answer') };
  }

  // The offline file: { json } when ready, { pending } when the portal is preparing it, { problem }.
  // 0.21.4: rtnTyp 'GSTR1A' for GSTR-1A's file (GSTR1 by default).
  async function g1OfflineFile(rtnPrd, waitMs, rtnTyp) {
    const until = Date.now() + (waitMs || 0);
    for (;;) {
      const a = await g1Get(g1Base() + 'offline/download/generate?flag=0&rtn_prd=' + rtnPrd + '&rtn_typ=' + (rtnTyp || 'GSTR1'));
      if (a.problem) return { problem: a.problem };
      const j = a.json;
      if (j && j.status === 1 && j.data && j.data.url) {
        try {
          const urls = Array.isArray(j.data.url) ? j.data.url : [j.data.url];
          let out = null;
          for (const u of urls) {
            const { base64 } = await GSTKdb.fetchCrossOriginAsBase64(u);
            const part = (await extractJsonFromZip(base64ToArrayBuffer(base64))).json;
            out = out ? joinReturnParts(out, part) : part;
          }
          if (!out) return { problem: 'the file was empty' };
          // Never another period's file.
          if (out.fp && String(out.fp) !== rtnPrd) return { problem: 'the portal gave the file of ' + out.fp + ', not ' + rtnPrd };
          return { json: out };
        } catch (e) { return { problem: 'the file could not be opened (' + ((e && e.message) || 'unknown') + ')' }; }
      }
      if (Date.now() >= until) return { pending: true };
      await sleep(20000);
    }
  }

  // Documents a section holds (null when the section has no document count).
  function g1Count(s, v) { return s.docs ? s.docs(v) : null; }

  // The record kept with the month: per section what the summary says and what was read.
  function g1Check(json, sumSecs, sectionNotes) {
    const sections = {};
    let complete = true;
    for (const s of g1Sections()) {
      const info = sumSecs[s.sec];
      const v = json ? json[s.key] : undefined;
      const read = v === undefined ? null : g1Count(s, v);
      const expected = info ? info.expected : 0;
      const note = sectionNotes[s.sec] || {};
      const hasRows = v !== undefined && (Array.isArray(v) ? v.length > 0 : !!v && Object.keys(v).length > 0);
      if (!info && !hasRows && !note.problem) continue;
      let ok;
      if (!info || expected === 0) ok = true;
      else if (read !== null) ok = read >= expected;
      else ok = hasRows;
      if (note.failedParts && note.failedParts.length) ok = false;
      if (!ok) complete = false;
      sections[s.sec] = { expected, read, ok, ...(note.api ? { api: note.api } : {}), ...(note.problem ? { problem: note.problem } : {}), ...(note.failedParts && note.failedParts.length ? { failed: note.failedParts.slice(0, 50) } : {}) };
    }
    return { sections, complete };
  }

  async function handleGstr1FullPull(job, cur, progress) {
    if (!/return\.gst\.gov\.in/.test(location.hostname)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    const [mm, yyyy] = String(job.period || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) { banner('Bad GSTR-1 period.', '#dc2626'); await clearJob(); return; }
    const rtnPrd = String(mm).padStart(2, '0') + yyyy;
    const sweep = !!(job.g1Sweep && job.g1Sweep.includes(job.periodIdx));
    const stopBeat = startHeartbeat();
    try {
      banner('GSTR-1 ' + job.period + ': reading the summary…' + progress);
      const sa = await g1Get(g1Base() + 'gstr1/summary?rtn_prd=' + rtnPrd);
      const summary = sa.json && sa.json.status === 1 ? sa.json.data : null;
      if (!summary) {
        const none = noFiguresPatch('GSTR-1', sa, sa.problem ? {} : await formDetailsOf(rtnPrd, 'GSTR1'));
        const bad = /^PULL FAILED/.test(none.status);
        if (bad) job.pqFail = 'GSTR-1 ' + job.period + ': ' + none.status;
        banner('GSTR-1 ' + job.period + ': ' + (bad ? none.status : 'not filed / not found on the portal') + ' — next month.' + progress, '#f59e0b');
        await saveFiledReturn(job, cur, 'GSTR1', none);
        await sleep(1000);
        await g1Next(job);
        return;
      }
      let form = null;
      try { const fa = await g1Get(g1Base() + 'formdetails?rtn_prd=' + rtnPrd + '&rtn_typ=GSTR1'); if (fa.json && fa.json.status === 1) form = fa.json.data; } catch (e) { if ((e && e.g1Session)) throw e; }
      const sumSecs = g1SummarySections(summary);

      // The portal's file first: ready → the whole return in one go.
      banner('GSTR-1 ' + job.period + ': asking the portal for its file' + (sweep ? ' (second try, waiting up to 3 minutes)' : '') + '…' + progress);
      const file = await g1OfflineFile(rtnPrd, sweep ? 180000 : 0);
      let json = null, source = '';
      const sectionNotes = {};
      if (file.json) { json = file.json; source = 'file'; }
      if (!json) {
        // Every section the summary lists (and those it may leave out), read from the portal's view.
        json = { gstin: cur.creds && cur.creds.gstin, fp: rtnPrd };
        source = 'sections';
        // The sections the summary lists with records; every section when the summary lists none
        // (its shape not recognised); nil, HSN and documents issued always (their counts are not documents).
        const listed = Object.keys(sumSecs).length > 0;
        const wanted = g1Sections().filter((s) => !listed || (sumSecs[s.sec] && sumSecs[s.sec].expected > 0) || ['NIL', 'HSN', 'DOC_ISSUE'].includes(s.sec));
        let i = 0;
        for (const s of wanted) {
          i++;
          const info = sumSecs[s.sec];
          const n = info && info.expected ? ' (' + info.expected + ' records' + (s.by === 'ctin' && info.cpty.length ? ', ' + info.cpty.length + ' parties' : '') + ')' : '';
          banner('GSTR-1 ' + job.period + ': reading ' + s.sec + n + ', section ' + i + ' of ' + wanted.length + '…' + progress);
          const r = await g1ReadSection(job, rtnPrd, s, info);
          if (r.data !== undefined) json[s.key] = r.data;
          sectionNotes[s.sec] = { api: job.g1Api && job.g1Api[s.sec], problem: r.problem, failedParts: r.failedParts };
          await setJob(job);
        }
      }
      // 0.21.3: no section answered (live since 4 Dec 2026 every one gives a web page): nothing is
      // saved as the month's return (a hollow record read as "pulled" with no HSN, no documents);
      // the month waits for its file, tried again at the end of the run.
      if (source === 'sections' && !Object.values(sectionNotes).some((n) => n && !n.problem)) {
        try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR1', { status: 'PENDING: the portal is preparing the file and its section view did not answer (' + istTime(Date.now()) + '); Pull again (Fetch missing)', updated_at: new Date().toISOString() }); } catch (e) { /* diagnostic only */ }
        if (!sweep) job.g1Later = [...new Set([...(job.g1Later || []), job.period])];
        banner('GSTR-1 ' + job.period + ': the portal\'s file is still being prepared and its section view did not answer, so nothing was saved' + (sweep ? '.' : '; tried again at the end of the run.') + progress, '#f59e0b');
        await sleep(900);
        await g1Next(job);
        return;
      }
      const check = g1Check(json, sumSecs, sectionNotes);
      json._gstk = {
        v: EXT_VERSION, mode: 'gstr1_full_pull', source, complete: check.complete, at: new Date().toISOString(),
        fileRequested: source !== 'file', ...(file.problem ? { fileProblem: file.problem } : {}),
        sections: check.sections,
      };
      const patch = {
        ...filingOf(form, unprovenFiling()),
        summary,
        full_json: json,
        full_json_pulled_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        pulled_at: new Date().toISOString(),
      };
      const saved = !(await saveFiledReturn(job, cur, 'GSTR1', patch));
      const short = Object.entries(check.sections).filter(([, x]) => !x.ok).map(([k, x]) => k + (x.read !== null && x.expected ? ' ' + x.read + '/' + x.expected : ''));
      if (!check.complete && !sweep) {
        job.g1Later = [...new Set([...(job.g1Later || []), job.period])];
      }
      debugPanel([
        'STEP: GSTR-1 full pull  (' + location.pathname + ')',
        'source            : ' + (source === 'file' ? "the portal's offline file" : 'read section by section'),
        'complete          : ' + (check.complete ? 'yes' : 'no — ' + short.join(', ')),
      ]);
      banner('GSTR-1 ' + job.period + (saved ? ' → saved ✓ ' : ' → could not be saved ') + (check.complete ? '(complete' + (source === 'file' ? ', portal file)' : ', read section by section)') : '(incomplete: ' + short.join(', ') + (sweep ? ')' : '; tried again at the end of the run)')) + progress, saved && check.complete ? '#16a34a' : '#f59e0b');
      await sleep(900);
      await g1Next(job);
    } catch (e) {
      if ((e && e.g1Session)) {
        // The session dropped: the usual bounce (re-login, three at most) brings the tab back to this month.
        banner('GSTR-1 ' + job.period + ': the portal session dropped (' + e.message + ') — logging in again to carry on…' + progress, '#f59e0b');
        await setJob(job);
        await sleep(800);
        location.href = 'https://services.gst.gov.in/services/login';
        return;
      }
      banner('GSTR-1 ' + job.period + ': ' + ((e && e.message) || 'unknown error') + ' — next month.' + progress, '#dc2626');
      try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR1', { status: 'PULL FAILED: ' + ((e && e.message) || 'unknown error'), updated_at: new Date().toISOString() }); } catch (e2) { /* diagnostic only */ }
      await sleep(1200);
      await g1Next(job);
    } finally {
      stopBeat();
    }
  }

  // After the last month: the months left incomplete once more (their file has had time), then the usual advance.
  async function g1Next(job, label) {
    const last = job.periodIdx + 1 >= job.periods.length;
    if (last && Array.isArray(job.g1Later) && job.g1Later.length && !job.g1Swept) {
      job.g1Swept = true;
      job.g1Sweep = [];
      for (const p of job.g1Later) { job.g1Sweep.push(job.periods.length); job.periods.push(p); }
      banner((label || 'GSTR-1') + ': ' + job.g1Later.length + ' month(s) incomplete — trying them once more, with the portal\'s file…', '#2563eb');
      await setJob(job);
    }
    await advance(job);
  }

  // ── 0.21.4: GSTR-1A figures, every section of every month (mode gstr1a_pull) ──
  // The GSTR-9 Annual Return module needs them: from FY 2024-25 the portal's
  // system-computed GSTR-9 Tables 4 and 5 include GSTR-1A. Before 0.21.4 the
  // extension only recorded that a GSTR-1A was filed (its ARN, seen next to the
  // GSTR-1 on e-Filed Returns, outcome gstr1a_seen). Per month, as the 0.19.1
  // GSTR-1 full pull does (and with its helpers):
  //   1. the form details (formdetails?rtn_typ=GSTR1A): filed or not, ARN, date;
  //   2. the GSTR-1A summary (api/gstr1a/summary): which sections hold records;
  //   3. the portal's offline file (rtn_typ=GSTR1A) once: taken if ready,
  //      otherwise requested so the portal starts preparing it;
  //   4. without the file, each section the summary lists, read from
  //      api/gstr1a/<section> (B2B / CDNR and their amendments by counterparty,
  //      B2CL by state), the address that answers kept for the rest of the job;
  //   5. checked against the summary's counts and saved on the GSTR1A row with
  //      that record (full_json._gstk, the GSTR-1 offline JSON's own shape, so
  //      the app's GSTR-1 flattener reads it).
  // NOT confirmed live: every GSTR-1A address here (formdetails with
  // rtn_typ=GSTR1A, api/gstr1a/summary, api/gstr1a/<section>, the offline
  // file with rtn_typ=GSTR1A) is the likely one by analogy with GSTR-1's;
  // full_json._gstk records which answered (sections[..].api, fileProblem,
  // formProblem, summaryProblem).
  // The row's ARN, filing date and a Filed status are never blanked or
  // overwritten: a month with no GSTR-1A writes 'No GSTR-1A filed' only on a
  // row holding no ARN, and a failure writes 'PULL FAILED: …' only there too
  // (and is logged through reportFiledPull as a GSTR-1A pull that failed).
  // Every outcome sets summary { source: 'gstr1a_pull', outcome, … } and
  // updated_at, so a page waiting on the row hears how it ended.
  function g1aRet() { return { path: 'gstr1a', apiField: 'g1aApi', typ: 'GSTR1A' }; }
  // The portal's words for "there is no GSTR-1A" (by analogy; not confirmed live).
  function g1aNotFiled(j) {
    if (g1NoData(j)) return true;
    const msg = JSON.stringify((j && (j.error || j.message || j.msg)) || '').toLowerCase();
    return /not (been )?filed|no return|not opted|not applicable|not available|does not exist/.test(msg);
  }
  // GSTR-1A began with the tax period July 2024.
  function g1aBeforeStart(mm, yyyy) { return yyyy < 2024 || (yyyy === 2024 && mm < 7); }
  // A summary that lists no section with records.
  function g1aSummaryEmpty(sumSecs) { return !Object.values(sumSecs).some((x) => x && x.expected > 0); }
  // The row as it stands: { arn, status }, null when there is none, undefined when it could not be read.
  async function g1aHead(cur, period) {
    try { return (await GSTKdb.getFiledReturnHead(cur.clientId, period, 'GSTR1A')) || null; } catch (e) { return undefined; }
  }
  // A row whose status and full_json must stay as they are (an ARN, Filed, or not readable).
  function g1aProtected(head) { return head === undefined || !!(head && (head.arn || head.status === 'Filed')); }
  // A failure: logged, and on the row only where it holds no filed GSTR-1A.
  async function g1aRecordFailure(job, cur, message) {
    const now = new Date().toISOString();
    const head = await g1aHead(cur, job.period);
    const p = { updated_at: now, summary: { source: 'gstr1a_pull', outcome: 'failed', message: String(message).slice(0, 500), ext_version: EXT_VERSION, at: now } };
    if (!g1aProtected(head)) p.status = ('PULL FAILED: ' + message).slice(0, 500);
    try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR1A', p); } catch (e) { /* diagnostic only */ }
    try {
      await GSTKdb.reportFiledPull({ clientId: cur.clientId, returnType: 'GSTR-1A', periodMonth: job.period, outcome: 'failed',
        message: 'GSTR-1A figures for ' + job.period + ' not pulled: ' + message, actorId: job.actorId || null,
        detail: { mode: 'gstr1a_pull', ext_version: EXT_VERSION } });
    } catch (e) { /* diagnostic only */ }
  }
  // No GSTR-1A for the month: recorded only on a row holding no ARN (never over a filed one).
  async function g1aRecordNone(job, cur, reason, extra) {
    const now = new Date().toISOString();
    const head = await g1aHead(cur, job.period);
    if (g1aProtected(head)) {
      // The row says a GSTR-1A was filed: nothing on it changes but the record of this read.
      const msg = 'The portal shows no GSTR-1A for ' + job.period + ' (' + reason + '), but the row holds ' + (head && head.arn ? 'ARN ' + head.arn : head ? 'a Filed status' : 'what could not be read') + '. Nothing was changed.';
      try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR1A', { updated_at: now, summary: { source: 'gstr1a_pull', outcome: 'conflict', message: msg, ext_version: EXT_VERSION, at: now } }); } catch (e) { /* diagnostic only */ }
      try {
        await GSTKdb.reportFiledPull({ clientId: cur.clientId, returnType: 'GSTR-1A', periodMonth: job.period, outcome: 'failed', message: msg,
          actorId: job.actorId || null, detail: { mode: 'gstr1a_pull', ext_version: EXT_VERSION } });
      } catch (e) { /* diagnostic only */ }
      return false;
    }
    const gstk = { v: EXT_VERSION, mode: 'gstr1a_pull', source: 'none', complete: true, sections: {}, reason, at: now, ...(extra || {}) };
    try {
      await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR1A', {
        status: 'No GSTR-1A filed', full_json: { _gstk: gstk }, full_json_pulled_at: now, pulled_at: now, updated_at: now,
        summary: { source: 'gstr1a_pull', outcome: 'none', message: reason, ext_version: EXT_VERSION, at: now },
      });
    } catch (e) { /* diagnostic only */ }
    return true;
  }

  async function handleGstr1aPull(job, cur, progress) {
    if (!/return\.gst\.gov\.in/.test(location.hostname)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    const [mm, yyyy] = String(job.period || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) { banner('Bad GSTR-1A period.', '#dc2626'); await clearJob(); return; }
    const rtnPrd = String(mm).padStart(2, '0') + yyyy;
    const rt = g1aRet();
    if (g1aBeforeStart(mm, yyyy)) {
      await g1aRecordNone(job, cur, 'GSTR-1A began with the tax period July 2024', { portal: false });
      banner('GSTR-1A ' + job.period + ': no GSTR-1A before July 2024 — next month.' + progress, '#64748b');
      await sleep(600);
      await g1Next(job, 'GSTR-1A');
      return;
    }
    const sweep = !!(job.g1Sweep && job.g1Sweep.includes(job.periodIdx));
    const stopBeat = startHeartbeat();
    try {
      // 1. Filed or not (rtn_typ=GSTR1A not confirmed live).
      banner('GSTR-1A ' + job.period + ': reading the form details…' + progress);
      let form = null, formProblem = '';
      const fa = await g1Get(g1Base() + 'formdetails?rtn_prd=' + rtnPrd + '&rtn_typ=GSTR1A');
      if (fa.json && fa.json.status === 1 && fa.json.data) form = fa.json.data;
      else formProblem = fa.problem || JSON.stringify(fa.json || {}).slice(0, 160);
      // An answer naming another return (the GSTR-1's, were rtn_typ ignored) is not taken.
      const formTyp = form && String(form.rtn_typ || form.rtnTyp || form.return_type || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (formTyp && formTyp !== 'GSTR1A') { formProblem = 'the form details answered for ' + formTyp; form = null; }
      const formFiled = !!(form && (form.status === 'FIL' || form.arn));
      const formNotFiled = !!(form && !formFiled && form.status);
      // 2. The summary.
      banner('GSTR-1A ' + job.period + ': reading the summary…' + progress);
      const sa = await g1Get(g1Base() + 'gstr1a/summary?rtn_prd=' + rtnPrd);
      const summary = sa.json && sa.json.status === 1 && sa.json.data && typeof sa.json.data === 'object' ? sa.json.data : null;
      const sumSecs = summary ? g1SummarySections(summary) : {};
      const summaryProblem = summary ? '' : (sa.problem || JSON.stringify(sa.json || {}).slice(0, 160));
      // No GSTR-1A: the form details say so, the summary is refused as "no data /
      // not filed", or (filing not confirmed) the summary lists no records.
      const summaryNone = !summary && !sa.problem && !!sa.json && g1aNotFiled(sa.json);
      const summaryEmpty = !!summary && g1aSummaryEmpty(sumSecs);
      if (formNotFiled || (!formFiled && (summaryNone || summaryEmpty))) {
        const reason = formNotFiled ? 'the portal\'s form details say ' + form.status + ' (not filed)'
          : summaryEmpty ? 'the GSTR-1A summary lists no records' : 'the portal has no GSTR-1A for the month';
        const wrote = await g1aRecordNone(job, cur, reason, { portal_status: (form && form.status) || null, ...(summary ? { summary } : {}), ...(formProblem ? { formProblem } : {}), ...(summaryProblem ? { summaryProblem } : {}) });
        banner('GSTR-1A ' + job.period + ': no GSTR-1A filed' + (wrote ? '' : ' (the row says otherwise; left as it was)') + ' — next month.' + progress, wrote ? '#64748b' : '#f59e0b');
        await sleep(800);
        await g1Next(job, 'GSTR-1A');
        return;
      }
      if (!summary && !formFiled) {
        const why = 'GSTR-1A summary unavailable (' + (summaryProblem || 'no answer') + ')';
        await g1aRecordFailure(job, cur, why);
        banner('GSTR-1A ' + job.period + ': ' + why + ' — next month.' + progress, '#f59e0b');
        await sleep(1000);
        await g1Next(job, 'GSTR-1A');
        return;
      }
      // 3. The portal's file first: ready → the whole return in one go.
      banner('GSTR-1A ' + job.period + ': asking the portal for its file' + (sweep ? ' (second try, waiting up to 3 minutes)' : '') + '…' + progress);
      const file = await g1OfflineFile(rtnPrd, sweep ? 180000 : 0, rt.typ);
      let json = null, source = '';
      const sectionNotes = {};
      if (file.json) { json = file.json; source = 'file'; }
      if (!json) {
        // 4. Section by section: those the summary lists with records (every
        // section when it lists none or could not be read).
        json = { gstin: cur.creds && cur.creds.gstin, fp: rtnPrd };
        source = 'sections';
        const listed = Object.keys(sumSecs).length > 0;
        const wanted = g1Sections().filter((s) => !listed || (sumSecs[s.sec] && sumSecs[s.sec].expected > 0) || ['NIL', 'HSN', 'DOC_ISSUE'].includes(s.sec));
        let i = 0;
        for (const s of wanted) {
          i++;
          const info = sumSecs[s.sec];
          const n = info && info.expected ? ' (' + info.expected + ' records' + (s.by === 'ctin' && info.cpty.length ? ', ' + info.cpty.length + ' parties' : '') + ')' : '';
          banner('GSTR-1A ' + job.period + ': reading ' + s.sec + n + ', section ' + i + ' of ' + wanted.length + '…' + progress);
          const r = await g1ReadSection(job, rtnPrd, s, info, rt);
          if (r.data !== undefined) json[s.key] = r.data;
          sectionNotes[s.sec] = { api: job.g1aApi && job.g1aApi[s.sec] ? 'gstr1a/' + job.g1aApi[s.sec] : undefined, problem: r.problem, failedParts: r.failedParts };
          await setJob(job);
        }
      }
      // 5. Checked and saved.
      const check = g1Check(json, sumSecs, sectionNotes);
      if (!summary) check.complete = false; // nothing to check the read against
      const now = new Date().toISOString();
      json._gstk = {
        v: EXT_VERSION, mode: 'gstr1a_pull', source, complete: check.complete, at: now,
        filed: formFiled ? true : null, portal_status: (form && form.status) || null,
        fileRequested: source !== 'file', ...(file.problem ? { fileProblem: file.problem } : {}),
        ...(formProblem ? { formProblem } : {}), ...(summaryProblem ? { summaryProblem } : {}),
        summary: summary || null,
        sections: check.sections,
      };
      const other1a = await otherLogin(job, cur, { full_json: json }, true);
      if (other1a) throw new Error(other1a);
      const head = await g1aHead(cur, job.period);
      const patch = {
        full_json: json, full_json_pulled_at: now, updated_at: now, pulled_at: now,
        summary: { source: 'gstr1a_pull', outcome: 'ok', complete: check.complete, data_source: source, portal_status: (form && form.status) || null, ext_version: EXT_VERSION, at: now },
      };
      // The ARN and date are left to the filed-return pull (e-Filed Returns,
      // confirmed live): this mode's form details address is not confirmed, so
      // what it said is kept in _gstk.form only, and an ARN or date on the row
      // is never touched here.
      if (form) json._gstk.form = { status: form.status || null, arn: form.arn || null, fil_dt: form.fil_dt || null };
      if (formFiled) { if (!(head && head.status === 'Filed')) patch.status = 'Filed'; }
      else if (!g1aProtected(head)) patch.status = 'Figures pulled (filing not confirmed)';
      let saved = true;
      try { await GSTKdb.upsertFiledReturn(cur.clientId, job.period, 'GSTR1A', patch); } catch (e) { saved = false; }
      if (!saved) await g1aRecordFailure(job, cur, 'the figures were read but could not be saved');
      const short = Object.entries(check.sections).filter(([, x]) => !x.ok).map(([k, x]) => k + (x.read !== null && x.expected ? ' ' + x.read + '/' + x.expected : ''));
      if (!check.complete && !sweep) job.g1Later = [...new Set([...(job.g1Later || []), job.period])];
      debugPanel([
        'STEP: GSTR-1A pull  (' + location.pathname + ')',
        'filed (form)      : ' + (formFiled ? 'yes' : form ? 'portal status ' + form.status : 'not read (' + formProblem + ')'),
        'source            : ' + (source === 'file' ? "the portal's offline file" : 'read section by section'),
        'complete          : ' + (check.complete ? 'yes' : 'no — ' + (short.join(', ') || 'no summary to check against')),
      ]);
      banner('GSTR-1A ' + job.period + (saved ? ' → saved ✓ ' : ' → could not be saved ') + (check.complete ? '(complete' + (source === 'file' ? ', portal file)' : ', read section by section)') : '(incomplete: ' + (short.join(', ') || 'no summary') + (sweep ? ')' : '; tried again at the end of the run)')) + progress, saved && check.complete ? '#16a34a' : '#f59e0b');
      await sleep(900);
      await g1Next(job, 'GSTR-1A');
    } catch (e) {
      if ((e && e.g1Session)) {
        // The session dropped: the usual bounce (re-login, three at most) brings the tab back to this month.
        banner('GSTR-1A ' + job.period + ': the portal session dropped (' + e.message + ') — logging in again to carry on…' + progress, '#f59e0b');
        await setJob(job);
        await sleep(800);
        location.href = 'https://services.gst.gov.in/services/login';
        return;
      }
      banner('GSTR-1A ' + job.period + ': ' + ((e && e.message) || 'unknown error') + ' — next month.' + progress, '#dc2626');
      await g1aRecordFailure(job, cur, (e && e.message) || 'unknown error');
      await sleep(1200);
      await g1Next(job, 'GSTR-1A');
    } finally {
      stopBeat();
    }
  }

  // ── 0.8.4: e-invoice pull ────────────────────────────────────────────────
  // The portal's own GSTR-1 JSON carries irn / irngendate on every document
  // auto-populated from an e-invoice. Same API, polling and unzip as
  // handleGstr1JsonPull above; background.js (saveEinvoicePull) keeps the
  // IRN-bearing documents in einvoice_docs and records the attempt in
  // einvoice_pulls. The app hears the outcome via gstk_einvoice_pull_result.
  // 0.8.7: saveEinvoicePull refuses a JSON that is not this client's GSTIN
  // and period (fp), or one the portal generated before today (status
  // 'stale', with the steps to generate a fresh one), and saves nothing from
  // it; an ok / none pull marks the period's e-invoices the portal no longer
  // holds as gone (goneMarked; never deleted). The result always names the
  // job's client and period.
  // 0.8.7: the background worker saves the pull, writes the page's result and
  // clears the job in one step of its job slot (finishEinvoicePull), so a
  // portal tab closed meanwhile either finds the pull unfinished (and says
  // nothing was saved) or finds no job (and writes nothing). This tab writes
  // neither the result nor the job itself, except when the worker does not
  // answer at all, and then only while the job is still this pull's.
  // ── 0.9.0: the month's GSTR-1, and its e-invoice details ────────────────
  // 10 Oct 2026: staff could not take the pull's word for "no document carries
  // an IRN" without the month's GSTR-1 opened, and had to download the
  // e-invoice details (Excel) from it by hand. The pull now opens GSTR-1 for
  // job.period (returns dashboard → FY, quarter, month → Search → GSTR-1
  // Prepare Online), presses the portal's own "Download details from
  // e-invoices (Excel)" there, and hands the file to GST Keeper, which imports
  // it as if it had been chosen by hand. Then it reads the GSTR-1 file as
  // before (handleEinvoicePull). Nothing here may stop the pull: whatever
  // fails is noted (job.einvExcel) and said in the pull's message.
  function einvMonthLabel(period) {
    const [mm, yyyy] = String(period || '').split('/').map((n) => parseInt(n, 10));
    const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    return mm && yyyy ? names[mm - 1] + ' ' + yyyy : String(period || '');
  }
  async function einvoiceGoPull(job, cur, progress, step) {
    job.einvExcel = step;
    delete job.einvExcelRetry;
    job.step = 'einvoice_pull';
    await setJob(job);
    await handleEinvoicePull(job, cur, progress);
  }
  async function handleEinvoiceDashboard(job, cur, progress) {
    if (!/returns\/auth\/dashboard/.test(location.href)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    const label = einvMonthLabel(job.period);
    const skip = (note) => einvoiceGoPull(job, cur, progress, { ok: false, note });
    if (!(await waitFor('select', 20000))) return skip('the returns dashboard did not load');
    if (await headerShowsOther(job, cur, progress)) return;
    const [mm, yyyy] = String(job.period || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) return skip('bad period ' + job.period);
    const fyStart = mm >= 4 ? yyyy : yyyy - 1;
    const fyShort = fyStart + '-' + String((fyStart + 1) % 100).padStart(2, '0');
    const monthName = label.split(' ')[0];
    const q = mm >= 4 ? Math.ceil((mm - 3) / 3) : 4;
    banner('Selecting ' + label + ' on the returns dashboard…' + progress);
    if (!(await selectWhereOption(fyShort))) return skip('could not choose the financial year ' + fyShort + ' on the returns dashboard');
    await sleep(700);
    await selectWhereOption('Quarter ' + q, { startsWith: true, timeout: 8000 });
    await sleep(700);
    if (!(await selectWhereOption(monthName, { timeout: 12000 }))) return skip('could not choose ' + label + ' on the returns dashboard');
    await sleep(300);
    const search = $('button.srchbtn') || $$('button').find((b) => /^search$/i.test((b.textContent || '').trim()));
    if (!search) return skip('the returns dashboard has no Search button');
    search.click();
    const excludeOthers = [/gstr[\s-]*1a/i, /gstr[\s-]*2/i, /gstr[\s-]*3/i, /gstr[\s-]*6/i, /gstr[\s-]*7/i];
    let btn = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 15000 && !btn) {
      await sleep(400);
      btn = findTileButton(/gstr[\s-]*1\b/i, /prepare\s*online/i, excludeOthers)
         || findTileButton(/\bIFF\b|invoice\s+furnishing\s+facility/i, /prepare\s*online/i, excludeOthers)
         || findTileButton(/gstr[\s-]*1\b/i, /^view$/i, excludeOthers);
    }
    if (!btn) return skip('GSTR-1 for ' + label + ' has no "Prepare Online" (or View) button on the returns dashboard');
    banner('Opening GSTR-1 for ' + label + ' to download its e-invoice details…' + progress);
    job.step = 'einvoice_excel';
    await setJob(job);
    const before = location.href;
    btn.click();
    const navDeadline = Date.now() + 15000;
    while (Date.now() < navDeadline && (location.href === before || /returns\/auth\/dashboard/.test(location.href))) await sleep(300);
    await handleEinvoiceExcel(job, cur, progress);
  }
  async function handleEinvoiceExcel(job, cur, progress) {
    const label = einvMonthLabel(job.period);
    if (!/return\.gst\.gov\.in/i.test(location.href) || /returns\/auth\/dashboard/.test(location.href)) {
      // A reload landed back on the dashboard (or elsewhere): once more from
      // the period selection, then on with the pull without the Excel.
      if (!job.einvExcelRetry) {
        job.einvExcelRetry = 1;
        job.step = 'einvoice_dash';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
        return;
      }
      return einvoiceGoPull(job, cur, progress, { ok: false, note: 'GSTR-1 for ' + label + ' did not open' });
    }
    banner('GSTR-1 for ' + label + ' is open on the portal: downloading its e-invoice details…' + progress);
    // Local, not a module-level const: the dispatcher reaches this handler
    // before a const declared down here is initialised (see NIL_LOOSE, 0.8.6).
    const EINV_EXCEL_BTN = /download\s*details\s*from\s*e[\s-]*invoices?/i;
    let btn = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 20000 && !btn) {
      btn = $$('button, a').find((x) => x.offsetParent !== null && EINV_EXCEL_BTN.test(oneLine(x.textContent)));
      if (!btn) await sleep(500);
    }
    if (!btn) return einvoiceGoPull(job, cur, progress, { ok: false, note: 'GSTR-1 for ' + label + ' shows no "Download details from e-invoices (Excel)" button' });
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') {
      return einvoiceGoPull(job, cur, progress, { ok: false, note: 'the "Download details from e-invoices (Excel)" button is disabled on GSTR-1 for ' + label });
    }
    // 0.9.1: the month's Excel import as it stands before the press (database
    // time); the page's import of this file is a row that is not this one.
    let baseline = null;
    let baselineKnown = true;
    try { const b = await GSTKdb.einvoiceExcelLatest(cur.clientId, job.period); baseline = b ? b.pulled_at : null; } catch (e) { baselineKnown = false; }
    const captureAt = Date.now();
    // Two ways the file arrives, both writing gstk_einvoice_excel_result (as
    // the GSTR-2B pull does): a Blob the page builds (inject.js posts it), or
    // a direct download the background re-fetches (chrome.downloads hook).
    const written = new Promise((resolve) => {
      const onChg = (changes, area) => {
        const v = area === 'local' && changes.gstk_einvoice_excel_result && changes.gstk_einvoice_excel_result.newValue;
        if (v && v.at >= captureAt) { chrome.storage.onChanged.removeListener(onChg); resolve(v); }
      };
      chrome.storage.onChanged.addListener(onChg);
      setTimeout(() => { chrome.storage.onChanged.removeListener(onChg); resolve(null); }, 60000);
    });
    const onBlob = (e) => {
      if (!ownPageMsg(e)) return;
      const d = e.data && e.data.__gstkPdf;
      // An Excel workbook or a ZIP: both start with "PK" (base64 "UEsDB").
      if (!d || !/^data:[^,]*;base64,UEsDB/.test(d)) return;
      window.removeEventListener('message', onBlob);
      store.set({ gstk_einvoice_excel_result: {
        clientId: cur.clientId, gstin: (cur.creds && cur.creds.gstin) || '', period_month: job.period, fileB64: d,
        fileName: 'EINV_' + ((cur.creds && cur.creds.gstin) || cur.clientId) + '_' + String(job.period).replace('/', '') + '.xlsx',
        at: Date.now(), via: 'page',
      } }).catch(() => {});
    };
    window.addEventListener('message', onBlob);
    btn.click();
    // The portal may ask to confirm, or answer in words instead of a file (no
    // e-invoices, or more than 500: prepared under "E-invoice download history").
    let portalSaid = '';
    let done = false;
    (async () => {
      for (let i = 0; i < 40 && !done; i++) {
        await sleep(1500);
        const dialogBtn = $$('.modal button, [role=dialog] button, .modal-footer button, .swal2-confirm')
          .find((b) => b.offsetParent !== null && /^(yes|ok|proceed|confirm|download)$/i.test((b.textContent || '').trim())
            && !!b.closest('.modal, [role=dialog], .swal2-popup, .modal-dialog'));
        const said = $$('.alert, .modal-body, [role=alert], .swal2-html-container, .swal2-content')
          .filter((n) => n.offsetParent !== null).map((n) => oneLine(n.textContent)).find((t) => /e[\s-]*invoice|download|request|record/i.test(t) && t.length < 400);
        if (said) portalSaid = said;
        if (dialogBtn) { try { dialogBtn.click(); } catch (e) { /* ignore */ } }
      }
    })();
    const got = await written;
    done = true;
    window.removeEventListener('message', onBlob);
    if (!got) {
      return einvoiceGoPull(job, cur, progress, { ok: false, note: 'no file came from "Download details from e-invoices (Excel)" on GSTR-1 for ' + label + ' within a minute'
        + (portalSaid ? ' (the portal said: "' + portalSaid.slice(0, 200) + '")' : '') });
    }
    const kb = Math.max(1, Math.round((got.fileB64.length * 3) / 4 / 1024));
    banner('E-invoice details downloaded from GSTR-1 for ' + label + ' (' + kb + ' KB): GST Keeper is importing them…' + progress);
    // GST Keeper's GSTR-1 page imports it (appbridge → the page) and records
    // the import in einvoice_pulls (source einvoice_excel): wait for that row
    // to change. The background looks once more when the pull ends.
    let imported = null;
    for (let i = 0; i < 15 && !imported && baselineKnown; i++) {
      await sleep(3000);
      let row = null;
      try { row = await GSTKdb.einvoiceExcelLatest(cur.clientId, job.period); } catch (e) { row = null; }
      if (row && row.status === 'ok' && row.pulled_at !== baseline) imported = row;
    }
    return einvoiceGoPull(job, cur, progress, {
      ok: true, kb, at: new Date(captureAt).toISOString(),
      imported: imported ? { docs: imported.docs_found, at: imported.pulled_at, message: imported.message || '' } : null,
      ...(baselineKnown ? { baseline } : {}),
    });
  }

  // ── 0.19.5: e-invoice details (Excel) for a whole year (mode einvoice_year_pull) ──
  // For the Reports Hub's e-invoice report: ONE client, the FY's months
  // (job.periods), one login. For each month in turn: the returns dashboard
  // (FY, quarter, month, Search), GSTR-1's tile (Prepare Online, else View),
  // and the portal's own "Download details from e-invoices (Excel)", exactly as
  // the per-month e-invoice pull does (handleEinvoiceDashboard /
  // handleEinvoiceExcel above; the dashboard selectors and the button wording
  // are that pull's). The file goes to GST Keeper the same way
  // (gstk_einvoice_excel_result → appbridge → __gstkEinvoiceExcel), and the app
  // records the import in einvoice_pulls (source einvoice_excel). Unlike
  // einvoice_pull it never goes on to the GSTR-1 JSON (handleEinvoicePull):
  // each month's outcome is kept on the job (job.einvYear.outcomes) and the
  // next month is opened; the last month writes gstk_einvoice_year_result and
  // ends the job. Separate steps (einvyr_dash, einvyr_excel) so einvoice_pull
  // runs exactly as before.
  // not confirmed live: a FILED month's GSTR-1 (opened by its View tile)
  // showing the "Download details from e-invoices (Excel)" button.
  function einvYearState(job) {
    if (!job.einvYear || typeof job.einvYear !== 'object') job.einvYear = { outcomes: [] };
    if (!Array.isArray(job.einvYear.outcomes)) job.einvYear.outcomes = [];
    return job.einvYear;
  }
  function einvYearLeftNote() {
    return 'Nothing more was downloaded; click Pull again on the report to fetch the remaining months.';
  }
  // One month's outcome: { period, status, note, docs }; status is one of
  // imported | downloaded_not_imported | no_file | no_button | disabled |
  // portal_said | failed. A month done twice (an error, then a retry) keeps the last.
  function einvYearRecord(job, status, note, docs) {
    const y = einvYearState(job);
    y.outcomes = y.outcomes.filter((o) => o.period !== job.period);
    y.outcomes.push({ period: job.period, status, note: note || '', docs: docs == null ? null : Number(docs) || 0 });
  }
  // The month is done: on to the next one (back to the dashboard), or the end.
  async function einvYearNext(job, progress) {
    delete job.einvYearRetry;
    if (job.periodIdx + 1 < job.periods.length) {
      job.periodIdx++;
      job.period = job.periods[job.periodIdx];
      job.step = 'einvyr_dash';
      await setJob(job);
      banner('E-invoice details: moving to ' + einvMonthLabel(job.period) + '…', '#2563eb');
      location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
      return;
    }
    await einvYearEnd(job, null);
  }
  // The end of the run. `stopped` (a reason) marks every month not reached as
  // failed with that reason. The app's report hears it as __gstkEinvoiceYearDone.
  async function einvYearEnd(job, stopped) {
    const y = einvYearState(job);
    const clientId = ((job.clients && job.clients[job.idx || 0]) || {}).clientId || job.clientId || null;
    const periods = Array.isArray(job.periods) && job.periods.length ? job.periods : [job.period];
    if (stopped) {
      const from = Math.max(0, job.periodIdx || 0);
      for (let i = from; i < periods.length; i++) {
        if (y.outcomes.some((o) => o.period === periods[i])) continue;
        y.outcomes.push({ period: periods[i], status: 'failed', note: stopped + ' ' + einvYearLeftNote(), docs: null });
      }
    }
    const order = (p) => { const i = periods.indexOf(p); return i < 0 ? periods.length : i; };
    const outcomes = y.outcomes.slice().sort((a, b) => order(a.period) - order(b.period));
    try {
      await chrome.storage.local.set({ gstk_einvoice_year_result: {
        ok: !stopped, clientId, periods: outcomes, ...(stopped ? { stopped } : {}), at: Date.now(),
      } });
    } catch (e) { /* the report's Pull stays as it was; staff pull again */ }
    const n = {};
    for (const o of outcomes) n[o.status] = (n[o.status] || 0) + 1;
    const clean = !stopped && outcomes.every((o) => o.status === 'imported');
    banner('E-invoice details: ' + (n.imported || 0) + ' of ' + outcomes.length + ' month(s) imported'
      + (stopped ? '. Stopped: ' + stopped + ' ' + einvYearLeftNote() : clean ? ' ✓' : '. See the report for each month.')
      + ' You can close this tab.', clean ? '#16a34a' : stopped ? '#dc2626' : '#d97706');
    await clearJob();
  }
  // An unexpected error on a month: that month failed, the run goes on.
  async function einvYearAfterError(job, reason, progress) {
    einvYearRecord(job, 'failed', 'Unexpected error on GSTR-1 for ' + einvMonthLabel(job.period) + ': ' + reason);
    await einvYearNext(job, progress);
  }
  async function handleEinvYearDashboard(job, cur, progress) {
    if (!/returns\/auth\/dashboard/.test(location.href)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    const label = einvMonthLabel(job.period);
    const skip = async (note) => { einvYearRecord(job, 'failed', note); await einvYearNext(job, progress); };
    if (!(await waitFor('select', 20000))) return skip('the returns dashboard did not load');
    if (await headerShowsOther(job, cur, progress, true)) return; // stopForIdentity ends the run (einvYearEnd)
    const [mm, yyyy] = String(job.period || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) return skip('bad period ' + job.period);
    const fyStart = mm >= 4 ? yyyy : yyyy - 1;
    const fyShort = fyStart + '-' + String((fyStart + 1) % 100).padStart(2, '0');
    const monthName = label.split(' ')[0];
    const q = mm >= 4 ? Math.ceil((mm - 3) / 3) : 4;
    banner('Selecting ' + label + ' on the returns dashboard…' + progress);
    if (!(await selectWhereOption(fyShort))) return skip('could not choose the financial year ' + fyShort + ' on the returns dashboard');
    await sleep(700);
    await selectWhereOption('Quarter ' + q, { startsWith: true, timeout: 8000 });
    await sleep(700);
    if (!(await selectWhereOption(monthName, { timeout: 12000 }))) return skip('could not choose ' + label + ' on the returns dashboard');
    await sleep(300);
    const search = $('button.srchbtn') || $$('button').find((b) => /^search$/i.test((b.textContent || '').trim()));
    if (!search) return skip('the returns dashboard has no Search button');
    search.click();
    const excludeOthers = [/gstr[\s-]*1a/i, /gstr[\s-]*2/i, /gstr[\s-]*3/i, /gstr[\s-]*6/i, /gstr[\s-]*7/i];
    let btn = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 15000 && !btn) {
      await sleep(400);
      btn = findTileButton(/gstr[\s-]*1\b/i, /prepare\s*online/i, excludeOthers)
         || findTileButton(/\bIFF\b|invoice\s+furnishing\s+facility/i, /prepare\s*online/i, excludeOthers)
         || findTileButton(/gstr[\s-]*1\b/i, /^view$/i, excludeOthers); // a filed month (not confirmed live)
    }
    if (!btn) return skip('GSTR-1 for ' + label + ' has no "Prepare Online" (or View) button on the returns dashboard');
    banner('Opening GSTR-1 for ' + label + ' to download its e-invoice details…' + progress);
    job.step = 'einvyr_excel';
    await setJob(job);
    const before = location.href;
    btn.click();
    const navDeadline = Date.now() + 15000;
    while (Date.now() < navDeadline && (location.href === before || /returns\/auth\/dashboard/.test(location.href))) await sleep(300);
    await handleEinvYearExcel(job, cur, progress);
  }
  async function handleEinvYearExcel(job, cur, progress) {
    const label = einvMonthLabel(job.period);
    const done = async (status, note, docs) => { einvYearRecord(job, status, note, docs); await einvYearNext(job, progress); };
    if (!/return\.gst\.gov\.in/i.test(location.href) || /returns\/auth\/dashboard/.test(location.href)) {
      // A reload landed back on the dashboard (or elsewhere): once more from
      // the period selection, then the month is noted and the run goes on.
      if (!job.einvYearRetry) {
        job.einvYearRetry = 1;
        job.step = 'einvyr_dash';
        await setJob(job);
        location.href = 'https://return.gst.gov.in/returns/auth/dashboard';
        return;
      }
      return done('failed', 'GSTR-1 for ' + label + ' did not open');
    }
    banner('GSTR-1 for ' + label + ' is open on the portal: downloading its e-invoice details…' + progress);
    // The per-month pull's button wording (local, see handleEinvoiceExcel).
    const EINV_EXCEL_BTN = /download\s*details\s*from\s*e[\s-]*invoices?/i;
    let btn = null;
    const t0 = Date.now();
    while (Date.now() - t0 < 20000 && !btn) {
      btn = $$('button, a').find((x) => x.offsetParent !== null && EINV_EXCEL_BTN.test(oneLine(x.textContent)));
      if (!btn) await sleep(500);
    }
    if (!btn) return done('no_button', 'GSTR-1 for ' + label + ' shows no "Download details from e-invoices (Excel)" button');
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') {
      return done('disabled', 'the "Download details from e-invoices (Excel)" button is disabled on GSTR-1 for ' + label);
    }
    // The month's import as it stands before the press (database time).
    let baseline = null;
    let baselineKnown = true;
    try { const b = await GSTKdb.einvoiceExcelLatest(cur.clientId, job.period); baseline = b ? b.pulled_at : null; } catch (e) { baselineKnown = false; }
    const captureAt = Date.now();
    // The file arrives as for the per-month pull: a Blob the page builds
    // (inject.js posts it), or a download background.js fetches again (its
    // chrome.downloads hook, for step einvyr_excel).
    let settle = null;
    const written = new Promise((resolve) => {
      const onChg = (changes, area) => {
        const v = area === 'local' && changes.gstk_einvoice_excel_result && changes.gstk_einvoice_excel_result.newValue;
        if (v && v.at >= captureAt) { chrome.storage.onChanged.removeListener(onChg); resolve(v); }
      };
      chrome.storage.onChanged.addListener(onChg);
      settle = () => { chrome.storage.onChanged.removeListener(onChg); resolve(null); };
      setTimeout(settle, 60000);
    });
    const onBlob = (e) => {
      if (!ownPageMsg(e)) return;
      const d = e.data && e.data.__gstkPdf;
      if (!d || !/^data:[^,]*;base64,UEsDB/.test(d)) return; // an .xlsx or a ZIP ("PK")
      window.removeEventListener('message', onBlob);
      store.set({ gstk_einvoice_excel_result: {
        clientId: cur.clientId, gstin: (cur.creds && cur.creds.gstin) || '', period_month: job.period, fileB64: d,
        fileName: 'EINV_' + ((cur.creds && cur.creds.gstin) || cur.clientId) + '_' + String(job.period).replace('/', '') + '.xlsx',
        at: Date.now(), via: 'page',
      } }).catch(() => {});
    };
    window.addEventListener('message', onBlob);
    btn.click();
    // The portal may ask to confirm, or answer in words instead of a file: no
    // e-invoices, or more than 500, prepared under "E-invoice download history"
    // (then the month is portal_said, and staff upload that ZIP on the report).
    let portalSaid = '';
    let watching = true;
    (async () => {
      for (let i = 0; i < 40 && watching; i++) {
        await sleep(1500);
        const dialogBtn = $$('.modal button, [role=dialog] button, .modal-footer button, .swal2-confirm')
          .find((b) => b.offsetParent !== null && /^(yes|ok|proceed|confirm|download)$/i.test((b.textContent || '').trim())
            && !!b.closest('.modal, [role=dialog], .swal2-popup, .modal-dialog'));
        const said = $$('.alert, .modal-body, [role=alert], .swal2-html-container, .swal2-content')
          .filter((n) => n.offsetParent !== null).map((n) => oneLine(n.textContent)).find((t) => /e[\s-]*invoice|download|request|record/i.test(t) && t.length < 400);
        if (said) portalSaid = said;
        if (dialogBtn) { try { dialogBtn.click(); } catch (e) { /* ignore */ } }
        // The file will be prepared later: no need to wait the whole minute.
        if (portalSaid && /download\s*history|500/i.test(portalSaid) && i >= 6 && settle) settle();
      }
    })();
    const got = await written;
    watching = false;
    window.removeEventListener('message', onBlob);
    if (!got) {
      if (portalSaid) {
        return done('portal_said', 'The portal said: "' + portalSaid.slice(0, 300) + '"'
          + (/download\s*history|500/i.test(portalSaid) ? ' Download the file from "E-invoice download history" on the portal and upload the ZIP for ' + label + ' on the report.' : ''));
      }
      return done('no_file', 'no file came from "Download details from e-invoices (Excel)" on GSTR-1 for ' + label + ' within a minute');
    }
    const kb = Math.max(1, Math.round((got.fileB64.length * 3) / 4 / 1024));
    banner('E-invoice details downloaded from GSTR-1 for ' + label + ' (' + kb + ' KB): GST Keeper is importing them…' + progress);
    // GST Keeper's report page imports it and records the import in
    // einvoice_pulls (source einvoice_excel): wait up to ~45 s for that row.
    let imported = null;
    for (let i = 0; i < 15 && !imported && baselineKnown; i++) {
      await sleep(3000);
      let row = null;
      try { row = await GSTKdb.einvoiceExcelLatest(cur.clientId, job.period); } catch (e) { row = null; }
      if (row && row.status === 'ok' && row.pulled_at !== baseline) imported = row;
    }
    if (imported) return done('imported', 'Imported ' + (imported.docs_found || 0) + ' e-invoice(s)' + (imported.message ? ': ' + imported.message : ''), imported.docs_found);
    return done('downloaded_not_imported', 'The file (' + kb + ' KB) was downloaded but GST Keeper did not record its import within 45 seconds'
      + (baselineKnown ? '' : ' (GST Keeper\'s import record could not be read)')
      + '. Keep the report open while the Pull runs, or upload the file on the report.');
  }

  async function reportEinvoicePull(job, cur, info) {
    const target = { clientId: (cur && cur.clientId) || null, period_month: (job && job.period) || null };
    const tabId = job && job.tabId != null ? job.tabId : null;
    const resp = await askBackground('finishEinvoicePull', [{
      ...target, tabId, actorId: (job && job.actorId) || null,
      json: info.json || null, fileName: info.fileName || null, status: info.status, message: info.message || null,
      excelStep: (job && job.einvExcel) || null,
    }], 180000);
    if (resp && resp.data) return resp.data;
    const res = {
      status: 'failed', docsFound: 0, goneMarked: 0, staleRemoved: 0, generatedOn: null,
      message: info.json
        ? 'GST Keeper\'s background worker did not answer while saving the e-invoice documents. Check the GSTR-1 page, then pull e-invoices again.'
        : (info.message || 'The e-invoice pull failed.'),
    };
    const held = await getJob();
    if (!held || held.mode !== 'einvoice_pull' || (tabId != null && held.tabId !== tabId)) return res;
    await chrome.storage.local.set({ gstk_einvoice_pull_result: { ok: false, ...res, ...target, at: Date.now() } });
    await clearJob();
    return res;
  }

  // 0.8.7: an e-invoice pull that went idle, kept bouncing or broke tells its
  // page so (a failed pull, recorded in einvoice_pulls) instead of leaving
  // the Pull button spinning; no document is saved or marked. The worker
  // clears the job (finishEinvoicePull).
  async function failEinvoicePull(j, error) {
    banner('E-invoices: ' + error, '#dc2626');
    const c = (j && j.clients && j.clients[j.idx || 0]) || {};
    await reportEinvoicePull(j, c, { status: 'failed', message: error });
  }

  async function handleEinvoicePull(job, cur, progress) {
    if (!/return\.gst\.gov\.in/.test(location.hostname)) { location.href = 'https://return.gst.gov.in/returns/auth/dashboard'; return; }
    const [mm, yyyy] = String(job.period || '').split('/').map((n) => parseInt(n, 10));
    if (!mm || !yyyy) { banner('Bad e-invoice period.', '#dc2626'); await reportEinvoicePull(job, cur, { status: 'failed', message: 'Bad period ' + job.period }); return; }
    const rtnPrd = String(mm).padStart(2, '0') + yyyy;
    banner('Requesting the portal\'s GSTR-1 JSON for ' + job.period + ' (e-invoices)…' + progress);

    // 0.8.8: the portal builds the file of a period it has not generated
    // before in up to 20 minutes, and 0.8.7 gave up after ~90 seconds, so the
    // first pull of a month usually ended "still generating" and staff had to
    // come back and pull again. The pull now waits for the file itself:
    // every 30 seconds for up to EINVOICE_WAIT_MS, with the heartbeat keeping
    // the job's lastActivityAt fresh so the 10-minute idle rule (and the
    // watchdog) never takes the wait for a stalled tab. The page's own
    // watchdog (GSTR1DataPage EINVOICE_PULL_WATCHDOG_MS) is longer still.
    let downloadUrl = null;
    const EINVOICE_WAIT_MS = 22 * 60 * 1000;
    const EINVOICE_POLL_MS = 30000;
    const waitStart = Date.now();
    const stopHeartbeat = startHeartbeat();
    try {
      for (;;) {
        const r = await fetch('https://return.gst.gov.in/returns/auth/api/offline/download/generate?flag=0&rtn_prd=' + rtnPrd + '&rtn_typ=GSTR1', { credentials: 'include' });
        if (!r.ok) throw new Error('HTTP ' + r.status + ' from offline/download/generate');
        const j = await r.json();
        if (j && j.status === 1 && j.data && j.data.url) { downloadUrl = j.data.url; break; }
        const waited = Date.now() - waitStart;
        if (waited + EINVOICE_POLL_MS > EINVOICE_WAIT_MS) break;
        const mins = Math.floor(waited / 60000);
        banner('The portal is building the GSTR-1 file for ' + job.period + ' (it can take up to 20 minutes). Waiting'
          + (mins ? ', ' + mins + ' min so far' : '') + ': keep this tab open.' + progress, '#f59e0b');
        await sleep(EINVOICE_POLL_MS);
      }
    } catch (e) {
      stopHeartbeat();
      const message = 'Could not read the portal API (' + ((e && e.message) || 'unknown error') + ').';
      banner('E-invoices: ' + message, '#dc2626');
      await reportEinvoicePull(job, cur, { status: 'failed', message });
      return;
    }
    stopHeartbeat();

    if (!downloadUrl) {
      const message = 'The portal had not finished the GSTR-1 file after ' + Math.round(EINVOICE_WAIT_MS / 60000)
        + ' minutes of waiting. Nothing was saved; pull e-invoices again in a few minutes.';
      banner('E-invoices: ' + message, '#f59e0b');
      await reportEinvoicePull(job, cur, { status: 'pending', message });
      return;
    }

    // 0.8.7: the JSON and the name of its file inside the ZIP, whose date
    // (returns_<ddmmyyyy>_...) tells the worker whether the portal generated
    // it today; an older file is recorded 'stale' and nothing is saved.
    let fullJson = null;
    let fileName = null;
    try {
      const { base64 } = await GSTKdb.fetchCrossOriginAsBase64(downloadUrl);
      const file = await extractJsonFromZip(base64ToArrayBuffer(base64));
      fullJson = file.json;
      fileName = file.name;
    } catch (e) {
      const message = 'Downloaded the GSTR-1 JSON but could not unzip/parse it (' + ((e && e.message) || 'unknown error') + ').';
      banner('E-invoices: ' + message, '#dc2626');
      await reportEinvoicePull(job, cur, { status: 'failed', message });
      return;
    }

    banner('E-invoices: saving the documents with an IRN…' + progress);
    const res = await reportEinvoicePull(job, cur, { status: 'ok', json: fullJson, fileName });
    const colour = res.status === 'failed' ? '#dc2626' : res.status === 'stale' ? '#f59e0b' : '#16a34a';
    banner('E-invoices: ' + (res.message || res.status) + ' You can close this tab.', colour);
  }

  // Minimal ZIP reader — extracts and parses the first entry whose name ends
  // in .json, using only built-in browser APIs (DecompressionStream for the
  // 'deflate' method almost all zips use) — no external library, since a
  // content script has no bundler to pull one in. The GST portal's own
  // "Offline Download" ZIPs contain exactly one JSON file, so this doesn't
  // need to handle multi-entry archives or nested folders.
  // 0.8.7: answers { json, name }: the entry's name too, which the portal
  // stamps with the day it generated the file (returns_<ddmmyyyy>_R1_...),
  // so the e-invoice pull can tell an old file from today's.
  async function extractJsonFromZip(arrayBuffer) {
    const view = new DataView(arrayBuffer);
    const bytes = new Uint8Array(arrayBuffer);
    let eocdOffset = -1;
    const maxScan = Math.min(bytes.length, 65557); // EOCD record + max comment length
    for (let i = bytes.length - 22; i >= bytes.length - maxScan && i >= 0; i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocdOffset = i; break; }
    }
    if (eocdOffset < 0) throw new Error('not a valid ZIP (no End Of Central Directory record found)');
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    const cdEntryCount = view.getUint16(eocdOffset + 10, true);

    let ptr = cdOffset;
    for (let i = 0; i < cdEntryCount; i++) {
      if (view.getUint32(ptr, true) !== 0x02014b50) break;
      const compressionMethod = view.getUint16(ptr + 10, true);
      const compressedSize = view.getUint32(ptr + 20, true);
      const fileNameLen = view.getUint16(ptr + 28, true);
      const extraLen = view.getUint16(ptr + 30, true);
      const commentLen = view.getUint16(ptr + 32, true);
      const localHeaderOffset = view.getUint32(ptr + 42, true);
      const fileName = new TextDecoder().decode(bytes.subarray(ptr + 46, ptr + 46 + fileNameLen));
      if (/\.json$/i.test(fileName)) {
        const lh = localHeaderOffset;
        if (view.getUint32(lh, true) !== 0x04034b50) throw new Error('bad local file header for ' + fileName);
        const lNameLen = view.getUint16(lh + 26, true);
        const lExtraLen = view.getUint16(lh + 28, true);
        const dataStart = lh + 30 + lNameLen + lExtraLen;
        const compressedBytes = bytes.subarray(dataStart, dataStart + compressedSize);
        let jsonText;
        if (compressionMethod === 0) {
          jsonText = new TextDecoder().decode(compressedBytes);
        } else if (compressionMethod === 8) {
          const decompressedStream = new Blob([compressedBytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
          jsonText = await new Response(decompressedStream).text();
        } else {
          throw new Error('unsupported ZIP compression method ' + compressionMethod + ' for ' + fileName);
        }
        return { json: JSON.parse(jsonText), name: fileName };
      }
      ptr += 46 + fileNameLen + extraLen + commentLen;
    }
    throw new Error('no .json entry found inside the ZIP');
  }

  function base64ToArrayBuffer(base64) {
    const bin = atob(base64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }

  // Best-effort scan for a docId hiding in an element's attributes — common
  // data-attribute names first, then falling back to pulling a quoted
  // token out of an onclick/ng-click handler's literal attribute text
  // (AngularJS directives like ng-click="dl('abc123')" stay in the DOM as
  // plain strings even though this app disables Angular's DOM debug info).
  // Document descriptors are nested differently by section — confirmed
  // live: sdtls.<srscn|remnd|dtscn|dtorder>.maindocs[]/.suppdocs[] wrap each
  // doc under a `dcupdtls` key, but INTIM's own `docModel[]` entries are the
  // bare descriptor with no wrapper, and REPLY/DRC7A nest under different
  // top-level keys (reply./draftdrc7.) entirely — Refund's own APLCN folder
  // nests supporting docs under `suppdocs[].dcupdtls` too. Rather than
  // hardcode a path per section (fragile — a new one would silently capture
  // nothing), this recursively finds every object shaped like a doc
  // descriptor ({id, docName}, with or without a dcupdtls wrapper) anywhere
  // in the parsed JSON. Shared by handleNotices' Additional Notice Folder
  // capture and handleRefundDocs' case/folder document harvest.
  //
  // 0.18.4: an appeal's own application (APLCN, the APL-01) spells it
  // `docname` (docappeal, docannexure, docothers[] with a `name` such as
  // "EXHIBIT A"), so its form, grounds and exhibits were never downloaded.
  // Such a descriptor is passed on as a copy carrying `docName`, so every
  // caller's label (doc.docName || doc.docttl) reads it unchanged.
  function findDocDescriptors(node, seen, out) {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { node.forEach((n) => findDocDescriptors(n, seen, out)); return; }
    const candidate = (node.dcupdtls && typeof node.dcupdtls === 'object') ? node.dcupdtls : node;
    if (candidate.id && candidate.docName) out.push(candidate);
    else if (candidate.id && typeof candidate.docname === 'string' && candidate.docname.trim()) {
      const named = typeof candidate.name === 'string' && candidate.name.trim() && candidate.name.trim() !== candidate.docname.trim();
      out.push(Object.assign({}, candidate, { docName: named ? candidate.name.trim() + ' · ' + candidate.docname.trim() : candidate.docname.trim() }));
    }
    Object.keys(node).forEach((k) => { if (k !== 'dcupdtls') findDocDescriptors(node[k], seen, out); });
  }

  // ── 0.8.0: what a case-folder item says about its notice ────────────────
  // The notice list (get/notices) carries a reference number, a type and an
  // issue date and little else: no officer, no DIN, and — for a DRC-01, an
  // RFD-03 or an RFD-08 — often no reply date either, which is why 31 open
  // notices had no date to run on. All of it sits in the matching case-folder
  // item's itemJson, which this extension already reads and saves whole
  // (gst_case_folder_items.raw_json). These helpers lift the few fields the
  // notice row itself needs out of that JSON, so the notice carries them too.
  //
  // The portal spells the same thing differently from one folder section to
  // the next (dueDt / replyDueDt / dtOfReply …, and the officer sits under
  // issuedBy, officerName or a nested jurisdiction object), and a section not
  // seen yet would silently yield nothing if a single path were hardcoded —
  // the same reasoning findDocDescriptors() above is built on. So each field
  // is found by walking the parsed JSON for any key in its candidate list,
  // depth-first, taking the first usable value. Keys are compared
  // case-insensitively with separators stripped, so dueDt, due_dt and DUEDT
  // all match one candidate.
  // First scalar value under any of `keys`, anywhere in `node`. `accept`
  // decides whether a value counts, so a date search skips an empty string or
  // a placeholder like 'NA' instead of stopping at it.
  function findByKeys(node, keys, accept, seen) {
    if (!node || typeof node !== 'object') return null;
    seen = seen || new Set();
    if (seen.has(node)) return null;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const n of node) { const v = findByKeys(n, keys, accept, seen); if (v != null) return v; }
      return null;
    }
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (v != null && typeof v !== 'object' && keys.indexOf(normKey(k)) !== -1) {
        const s = String(v).trim();
        if (s && accept(s)) return s;
      }
    }
    for (const k of Object.keys(node)) {
      const v = findByKeys(node[k], keys, accept, seen); if (v != null) return v;
    }
    return null;
  }
  // dd/mm/yyyy (the portal's own format everywhere else in this file), plus
  // the ISO and dd-mm-yyyy spellings a few folder sections use.
  function anyDateToIso(s) {
    const t = String(s || '').trim().slice(0, 10);
    const m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/) ? [t, t.slice(8, 10), t.slice(5, 7), t.slice(0, 4)]
      : t.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/);
    if (!m) return null;
    const [dd, mm, yyyy] = [Number(m[1]), Number(m[2]), Number(m[3])];
    // An impossible day (31/02, 00/00, month 13) must not reach the row:
    // Postgres rejects it and the whole notices upsert fails with it, so the
    // run would lose every notice over one bad folder field. Date() alone is
    // no guard — V8 rolls 2024-02-31 over into March rather than failing —
    // so the parts are checked back against what Date() made of them.
    if (!(yyyy >= 2017 && yyyy <= 2100) || mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
    const d = new Date(Date.UTC(yyyy, mm - 1, dd));
    if (d.getUTCFullYear() !== yyyy || d.getUTCMonth() !== mm - 1 || d.getUTCDate() !== dd) return null;
    return yyyy + '-' + String(mm).padStart(2, '0') + '-' + String(dd).padStart(2, '0');
  }
  // What the notice row can take from its folder item. `raw` is the parsed
  // itemJson; everything here is best-effort and null when the item has no
  // such field — a notice never loses a value it already has (see the link
  // pass in pullNotices).
  function noticeFieldsFromItem(raw) {
    if (!raw || typeof raw !== 'object') return {};
    const due = findByKeys(raw, NOTICE_FIELD_KEYS.due, (s) => !!anyDateToIso(s));
    const officer = findByKeys(raw, NOTICE_FIELD_KEYS.officer, isRealText);
    const desig = findByKeys(raw, NOTICE_FIELD_KEYS.designation, isRealText);
    const din = findByKeys(raw, NOTICE_FIELD_KEYS.din, (s) => /^[A-Za-z0-9/-]{8,}$/.test(s));
    return {
      due_date: due ? anyDateToIso(due) : null,
      issued_by: officer ? (desig ? officer + ', ' + desig : officer) : null,
      din: din || null,
    };
  }
  // Which of a folder item's attachments IS the notice (rather than a
  // supporting document the officer attached). The portal names the generated
  // form after the reference number — DOT_NOTICE_<ref>_<ts>.pdf,
  // ADJDT_DRPRC_<ref>_<ts>.pdf, DOT_INTIMATION_SEC74_<ref>_<ts>.pdf — so a
  // label or URL carrying the reference wins; failing that, one whose name
  // looks like the portal's own generated form; failing that, the first.
  function pickNoticeAttachment(attachments, refNo) {
    const list = (attachments || []).filter((a) => a && typeof a.url === 'string' && a.url);
    if (!list.length) return null;
    const ref = String(refNo || '').trim().toUpperCase();
    if (ref) {
      const byRef = list.find((a) => ((a.label || '') + ' ' + a.url).toUpperCase().indexOf(ref) !== -1);
      if (byRef) return byRef.url;
    }
    const generated = list.find((a) => /^(DOT|ADJDT|ADJ|REG|RFD|ASMT|DRC)_/i.test(String(a.label || '')));
    return (generated || list[0]).url;
  }

  function extractDocId(el) {
    if (!el) return null;
    const direct = el.getAttribute('data-doc-id') || el.getAttribute('data-docid')
      || el.getAttribute('data-id') || el.getAttribute('docid') || el.id;
    if (direct) return direct;
    const scripty = (el.getAttribute('onclick') || '') + ' ' + (el.getAttribute('ng-click') || '');
    const m = scripty.match(/['"]([\w-]{6,})['"]/);
    return m ? m[1] : null;
  }

  // A hung fetch (no response ever arrives) neither resolves nor rejects,
  // so `await` blocks forever and no surrounding try/catch ever fires —
  // confirmed live 2026-08-27: the Additional Notice Folder capture's
  // per-attachment loop (potentially dozens of calls per case, across many
  // cases) stalled a real sync indefinitely with no error, no timeout, and
  // no visible sign it wasn't just "still working." Every fetch in that
  // capture is now wrapped in this so one bad request can't hang everything
  // downstream of it — it just fails that one attachment and moves on.
  function withTimeout(promise, ms, label) {
    return Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new Error((label || 'request') + ' timed out after ' + ms + 'ms')), ms)),
    ]);
  }

  async function fetchEncrypDocEh(docId, arn) {
    try {
      const r = await fetch('https://services.gst.gov.in/litserv/auth/api/usr/getEncrypDocIds', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docIdList: [docId], arn: arn }),
      });
      if (!r.ok) return null;
      const j = await r.json();
      return (j && j[docId]) || null;
    } catch (e) { return null; }
  }

  function arrayBufferToBase64(buf) {
    let binary = '';
    const bytes = new Uint8Array(buf);
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function parseDrc03Case(c, clientId) {
    let item;
    try { item = JSON.parse(c.appItem && c.appItem.itemJson); } catch (e) { return null; }
    const pysum = item && item.vp && item.vp.pysum;
    if (!pysum) return null;
    const acts = (pysum.lbltydtls && pysum.lbltydtls.act) || [];
    let cash = 0, credit = 0, taxable = 0, igst = 0, cgst = 0, sgst = 0, cess = 0, interest = 0, lateFee = 0, penalty = 0;
    let minFrom = null, maxTo = null;
    for (const a of acts) {
      const total = Number(a.total) || 0;
      const tx = Number(a.tx) || 0;
      const intr = Number(a.intr) || 0;
      const fees = Number(a.fees) || 0;
      const pnlty = Number(a.pnlty) || 0;
      if (a.ldgrut === 'Credit') credit += total; else cash += total; // 'Cash' or unsplittable 'Cash/Credit'
      taxable += tx; interest += intr; lateFee += fees; penalty += pnlty;
      const head = (a.acttyp || '').toUpperCase();
      if (head === 'IGST') igst += tx;
      else if (head === 'CGST') cgst += tx;
      else if (head === 'SGST' || head === 'UTGST') sgst += tx;
      else if (head === 'CESS') cess += tx;
      const fm = MONTH_ABBR[((a.tp && a.tp.fromm) || '').toUpperCase()];
      const fy2 = parseInt((a.tp && a.tp.fromy) || '', 10);
      const tm = MONTH_ABBR[((a.tp && a.tp.tom) || '').toUpperCase()];
      const ty = parseInt((a.tp && a.tp.toy) || '', 10);
      if (fm && fy2) { const d = fy2 + '-' + String(fm).padStart(2, '0') + '-01'; if (!minFrom || d < minFrom) minFrom = d; }
      if (tm && ty) { const d = ty + '-' + String(tm).padStart(2, '0') + '-01'; if (!maxTo || d > maxTo) maxTo = d; }
    }
    const sections = Array.isArray(pysum.sec) ? pysum.sec.filter(Boolean).join(', ') : (pysum.sec || null);
    const doc = (pysum.dcupdtls || [])[0];
    return {
      client_id: clientId, arn: c.arn || null,
      cause_of_payment: pysum.rsn || pysum.cs || null,
      filed_date: ddmmyyyyToIso(pysum.paymentdate || c.caseCreationDate || ''),
      period_from: minFrom, period_to: maxTo,
      cash_amount: cash, credit_amount: credit,
      status: c.statusDesc || c.status || null,
      financial_year: pysum.fy || c.finYear || null,
      section: sections || null,
      taxable_value: taxable,
      igst_amount: igst, cgst_amount: cgst, sgst_amount: sgst, cess_amount: cess,
      interest_amount: interest, late_fee_amount: lateFee, penalty_amount: penalty,
      pdf_url: null,
      __docId: doc ? doc.id : null,
    };
  }

  // Shared parser for the retdtl / cashdetls portal JSON APIs — both return
  // { tr: [...] } with an identical per-transaction shape apart from the date
  // field name (dt for Liability, dpt_dt for Cash): desc/tr_typ/ref_no, plus
  // igst/cgst/sgst/cess sub-objects whose .tx is this transaction's figure,
  // and tot_rng_bal as the running balance after the row. The lead "Opening
  // Balance" row carries no tr_typ — kept (is_debit: null) rather than
  // dropped, so the report shows the same starting point the portal does.
  // 0.21.13: also interest, late fee, penalty and other per head (`heads`) and
  // in total, the reference and the return period. Those keys were not seen
  // live beside the tax (tx); every name the portal uses elsewhere is read, and
  // a head without them reads 0. An answer without the list throws.
  function parseLedgerTxns(json, dateField, api) {
    const pick = (o, names) => { for (const n of names) if (o && o[n] !== undefined && o[n] !== null && o[n] !== '') return o[n]; return null; };
    const num = (v) => { const n = Number(String(v == null ? 0 : v).replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };
    const PARTS = { tx: ['tx', 'tax'], intr: ['intr', 'int', 'interest'], fee: ['fee', 'fees', 'lfee', 'latefee', 'late_fee'], pen: ['pen', 'pnlty', 'penalty'], oth: ['oth', 'othr', 'other', 'others'] };
    return transactionsOf(json, api || 'the ledger').map((r) => {
      const heads = {};
      const total = { tx: 0, intr: 0, fee: 0, pen: 0, oth: 0 };
      for (const h of ['igst', 'cgst', 'sgst', 'cess']) {
        const o = r[h] && typeof r[h] === 'object' ? r[h] : { tx: r[h] };
        heads[h] = {};
        for (const [k, names] of Object.entries(PARTS)) { heads[h][k] = num(pick(o, names)); total[k] += heads[h][k]; }
      }
      const two = (n) => Math.round(n * 100) / 100;
      const prd = pick(r, ['rtn_prd', 'ret_prd', 'ret_period', 'rtnprd', 'tax_prd', 'taxprd', 'tx_prd']);
      return {
        entry_date: ddmmyyyyToIso(r[dateField] || ''),
        description: r.desc || '',
        is_debit: r.tr_typ === 'Dr' ? true : r.tr_typ === 'Cr' ? false : null,
        igst: heads.igst.tx, cgst: heads.cgst.tx, sgst: heads.sgst.tx, cess: heads.cess.tx,
        interest: two(total.intr), late_fee: two(total.fee), penalty: two(total.pen), other_amount: two(total.oth),
        heads,
        reference_no: pick(r, ['ref_no', 'refno', 'refNo', 'arn']) == null ? null : String(pick(r, ['ref_no', 'refno', 'refNo', 'arn'])),
        return_period: prd == null ? null : String(prd).trim().replace(/^(0[1-9]|1[0-2])(20\d\d)$/, '$1/$2').replace(/^(20\d\d)(0[1-9]|1[0-2])$/, '$2/$1'),
        balance: num(r.tot_rng_bal),
      };
    });
  }

  // ── 0.19.0 / 0.19.2: Search Taxpayer for vendor GSTINs (mode gstin_search) ──
  // The Vendor GSTIN Risk report's Pull. After the usual login for the client
  // picked (whose session only carries the lookups), each GSTIN of job.gstins
  // is looked up on the portal's OWN logged-in Search Taxpayer page, the way a
  // person does it, and each answer is saved as one row of vendor_gstin_lookups:
  // ok (the taxpayer), not_found (the portal says no such GSTIN) or error.
  //
  // 0.19.2 (seen live on 27 Nov 2026 with 0.19.1): 0.19.0 asked guessed API
  // addresses from fowelcome. The portal's firewall answered the first with an
  // HTML "Request Rejected" page and the second with HTTP 403, which 0.19.0
  // took for a dropped session: the run stopped after one GSTIN (0 found,
  // 1 failed, 149 not looked up) with the person still logged in. Now:
  //  - the page is the portal's Search Taxpayer > Search by GSTIN/UIN, found by
  //    the dashboard menu's own link, else the addresses of gsSearchPages();
  //  - the GSTIN is typed into the page's input (input / change / keyup / blur,
  //    as setVal does for every portal form), Search is pressed, the result
  //    panel is read, then Show Filing Table is pressed and the table read, for
  //    each FY of the job the page's FY dropdown offers;
  //  - two sources, merged: the JSON the page's own requests got back (copied by
  //    inject.js into sessionStorage '__gstkGS', with the address, method and
  //    request body) and the rendered page (label -> value). The row's payload
  //    records which source gave each column, the page's address, every request
  //    seen and the labels read, so a wrong mapping can be fixed from the row;
  //  - once the page's own request has been seen to answer JSON, it is sent again
  //    for the next GSTINs (faster); any answer that is not that JSON (the
  //    firewall's page, a 403, ...) turns this off for the run and the GSTIN is
  //    looked up on the page instead. Never the public CAPTCHA search API
  //    (services/api/search/taxpayerDetails): GST Keeper never calls it.
  // Guardrails (gsConf):
  //  - an answer refused ("Request Rejected", HTTP 403 / 404 / 405, an HTML page)
  //    is "endpoint refused", never "session ended";
  //  - the session counts as ended only on evidence: the tab is on the login or
  //    error page, or the page shows the login form, or fowelcome, opened to
  //    check, does. Then the client's usual login runs again (twice a run at
  //    most) and the lookups go on after the last saved GSTIN;
  //  - a CAPTCHA on the search page is never solved: the banner asks a person
  //    (or the firm's own CAPTCHA extension) to type it, up to 3 minutes, then
  //    the GSTIN gets an error row and the run goes on;
  //  - 45 s a GSTIN, one retry after reloading the page, then an error row and
  //    the next GSTIN. The run stops only after 5 failed lookups in a row, two
  //    saves GST Keeper did not take, or a third session loss;
  //  - 2 to 3 s between GSTINs; the banner shows n of N, found / not found / failed.
  // NOT CONFIRMED LIVE (27 Nov 2026): the selectors (#for_gstin, #lotsearch, the
  // result labels, "Show Filing Table", the FY dropdown, the "no records"
  // wording) follow the portal's public Search Taxpayer page; the logged-in page
  // is believed to share them. The rows' payload shows what the page held.
  // 0.21.14 (29 Dec 2026): Show Filing Table opens a Financial Year dropdown with
  // its own SEARCH (the portal's manual); each FY of the job is chosen and
  // searched there (gsFilingsByFy). Not confirmed live.
  // Everything here is new and used only by this mode: no other job reaches it.
  // Functions, not consts: the dispatcher above runs before a const declared
  // down here is initialised (see the note at the top of this file).
  function gsConf() {
    return {
      paceMs: 2000,          // between two GSTINs, plus up to paceJitterMs
      paceJitterMs: 1000,
      maxGstins: 500,        // per job; the app asks for fewer
      maxFailsInRow: 5,      // failed lookups in a row that stop the run
      lookupMs: 45000,       // one GSTIN on the page (a CAPTCHA wait not counted)
      captchaMs: 180000,     // a CAPTCHA on the page, waited for a person
      filingsMs: 15000,      // the filing table, after Show Filing Table / an FY
      pageMs: 20000,         // the search form to show on its page
      sessionCheckMs: 15000, // fowelcome, opened to check the session
      maxRelogins: 2,        // per run
      maxLoadsPerGstin: 4,   // page loads one GSTIN may take (clean + retry + spare)
      pollMs: 300,
      capKey: '__gstkGS',    // inject.js's copy of the page's own requests
      gstinRe: /^[0-9]{2}[0-9A-Z]{13}$/,
      uuidRe: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    };
  }
  // The Search by GSTIN/UIN page when the dashboard's menu gives no link,
  // in order (both not confirmed live as the logged-in page).
  function gsSearchPages() {
    return [
      'https://services.gst.gov.in/services/auth/searchtp', // believed: the logged-in Search by GSTIN/UIN
      'https://services.gst.gov.in/services/searchtp',      // the public page (it asks a CAPTCHA, typed by a person)
    ];
  }
  function gsWelcome() { return 'https://services.gst.gov.in/services/auth/fowelcome'; }
  // 0.19.3: the public Search Taxpayer page, the fallback for a GSTIN the
  // logged-in page did not answer (it asks a CAPTCHA: a person's, or the firm's
  // own CAPTCHA extension's; GST Keeper never fills it).
  function gsPublicPage() { return 'https://services.gst.gov.in/services/searchtp'; }
  function gsIsPublic(href) { return /^https:\/\/services\.gst\.gov\.in\/services\/searchtp\b/i.test(String(href || '')); }

  // ── 0.19.3: the run ledger (vendor_lookup_runs) ──
  // The app writes the run when Pull is clicked and sends its id (job.vendorRunId);
  // the extension updates it as it goes: status, stage, counts and a heartbeat at
  // least once a GSTIN (and every ~30 s of a wait), and at the end the outcome,
  // the stop reason and, when a page could not be read, the page's address and a
  // snapshot of it. Best effort: the ledger is a record, never a reason to stop.
  async function gsRun(job, patch) {
    if (!job || !job.vendorRunId) return;
    try { await GSTKdb.updateVendorLookupRun(job.vendorRunId, { ...patch, heartbeat_at: new Date().toISOString() }); } catch (e) { /* a record only */ }
  }
  async function gsRunEnd(job, status, reason, extra) {
    if (!job || !job.vendorRunId || job.gsRunEnded) return;
    job.gsRunEnded = true;
    const gs = job.gs || {};
    await gsRun(job, {
      status, stop_reason: reason || null, finished_at: new Date().toISOString(),
      found: gs.ok || 0, not_found: gs.not_found || 0, failed: gs.error || 0, ...(extra || {}),
    });
  }
  // What the page held when it could not be read: its address, its text
  // (20 000 characters at most) and the HTML of the search form and the result
  // area (20 000 at most), so a selector can be fixed from the run row alone.
  function gsSnapshot() {
    const text = gsBodyText().slice(0, 20000);
    let html = '';
    try {
      const f = gsForm();
      const areas = [f && f.input && f.input.closest ? f.input.closest('form') : null, $('#result'), $('form'), $('main'), $('.container')].filter(Boolean);
      const uniq = areas.filter((x, i) => areas.indexOf(x) === i && !areas.slice(0, i).some((y) => y.contains && y.contains(x)));
      html = uniq.map((e) => String(e.outerHTML || '')).filter(Boolean).join('\n').slice(0, 20000);
      if (!html && document.body) html = String(document.body.outerHTML || '').slice(0, 20000);
    } catch (e) { /* the text alone */ }
    return { url: location.href, text, html };
  }
  function gsSnapshotText(snap) {
    return 'PAGE TEXT\n' + snap.text + (snap.html ? '\n\nHTML (search form / result area)\n' + snap.html : '');
  }
  function gsSnapPatch(snap) { return { page_url: snap.url, page_snapshot: gsSnapshotText(snap) }; }
  function gsLoginPage(href) { return /services\/login|services\/error|accessdenied|sessionexpired/i.test(String(href || '')); }
  // Polls test() every step ms for up to ms. Time is counted by the polls,
  // not the clock, so a wait is as long as its sleeps.
  async function gsUntil(test, ms, step) {
    const st = step || gsConf().pollMs;
    for (let t = 0; ; t += st) {
      const v = await test(t);
      if (v) return v;
      if (t >= ms) return null;
      await sleep(st);
    }
  }
  function gsVisible(el) { return !!el && el.offsetParent !== null; }
  function gsAttrs(el) {
    if (!el) return '';
    const g = (a) => { try { return el.getAttribute(a) || ''; } catch (e) { return ''; } };
    return [el.id, el.name, g('name'), g('placeholder'), g('aria-label'), g('ng-model'), g('data-ng-model'), g('formcontrolname'), g('title')].join(' ');
  }
  function gsText(el) { return oneLine(el ? (el.textContent || el.value || '') : ''); }
  function gsBodyText() { return oneLine(document.body ? document.body.textContent : ''); }
  // in: the page shows Logout; out: the login / error page, or a login form;
  // unknown: neither (the caller looks for more evidence before deciding).
  function gsSessionState() {
    if (gsLoginPage(location.href)) return 'out';
    if ($$('a,button').some((a) => /\blog\s*out\b|\blogout\b|\bsign\s*out\b/i.test(a.textContent || ''))) return 'in';
    if ($$('input').some((i) => String(i.type || '').toLowerCase() === 'password' && gsVisible(i))) return 'out';
    return 'unknown';
  }
  // The search form: the GSTIN box, the Search button and a CAPTCHA box if any.
  function gsForm() {
    const boxes = $$('input').filter((i) => gsVisible(i) && !/^(hidden|checkbox|radio|submit|button|password|image|file)$/i.test(String(i.type || 'text')));
    const byId = $('#for_gstin');
    const input = (byId && gsVisible(byId)) ? byId
      : boxes.find((i) => /gstin|uin/i.test(gsAttrs(i)) && !/captcha/i.test(gsAttrs(i)));
    if (!input) return null;
    const captcha = boxes.find((i) => i !== input && /captcha/i.test(gsAttrs(i))) || null;
    const lot = $('#lotsearch');
    const btn = (lot && gsVisible(lot)) ? lot
      : [...$$('button'), ...$$('input')].find((b) => gsVisible(b) && (b.tagName === 'BUTTON' || /^(submit|button)$/i.test(String(b.type || '')))
        && /^\s*search\s*$/i.test(b.tagName === 'BUTTON' ? (b.textContent || '') : (b.value || '')));
    return btn ? { input, captcha, btn } : null;
  }
  function gsMsgSel() {
    return '.err, .error, .error-msg, .alert-danger, .alert-warning, .text-danger, .help-block, .invalid-feedback, [role="alert"], .modal-body, .toast-message';
  }
  function gsMessages() {
    return $$(gsMsgSel()).filter(gsVisible).map((e) => oneLine(e.textContent).slice(0, 300)).filter(Boolean);
  }
  // The portal's words for an unknown or invalid GSTIN (not confirmed live:
  // the codes the public search is known to use, and the usual wording).
  function gsNfRe() {
    return /invalid gstin|gstin\s*\/?\s*(uin)?.{0,60}\bis invalid|not a valid gstin|enter a valid gstin|no (such )?(record|data|taxpayer|details?)s?( (is |are )?found)?\b|records? not found|does not exist|not registered|SWEB_9035|SWEB_9022|FO8000/i;
  }
  function gsCaptchaWrongRe() { return /captcha|letters shown|characters shown|enter (the )?(valid )?(characters|letters)/i; }
  function gsWords(j) {
    if (!j || typeof j !== 'object') return '';
    return oneLine([j.errorCode, j.error_cd, j.errCode, j.message, j.msg, j.error && (j.error.message || j.error.error_cd || j.error), j.errorMessage]
      .filter((x) => x != null && typeof x !== 'object').join(' '));
  }
  function gsWaf(text) {
    const t = String(text || '');
    if (!/request rejected|requested url was rejected/i.test(t)) return null;
    const m = t.match(/support id is:?\s*([0-9]+)/i);
    return { supportId: m ? m[1] : null };
  }
  function gsShortUrl(u) { return String(u || '').replace(/^https:\/\/services\.gst\.gov\.in/, ''); }
  // inject.js's copies of the page's own requests since a moment:
  // { at, method, url, status, reqBody, reqHeaders, json | text }.
  function gsCaptured(since) {
    let list = [];
    try { list = JSON.parse(sessionStorage.getItem(gsConf().capKey) || '[]'); } catch (e) { list = []; }
    return Array.isArray(list) ? list.filter((x) => x && typeof x === 'object' && x.at >= since) : [];
  }
  // What the page's own requests said about one GSTIN.
  function gsFromCaptures(list, gstin) {
    const out = { tp: null, tpCap: null, filings: null, filingCaps: [], notFound: null, refused: [], seen: [] };
    for (const c of list) {
      const shown = { url: gsShortUrl(c.url), method: c.method || null, status: c.status || null };
      out.seen.push(shown);
      const j = c.json && typeof c.json === 'object' ? c.json : null;
      const waf = j ? null : gsWaf(c.text);
      if (waf || (c.status >= 400) || (!j && /<html/i.test(String(c.text || '')))) {
        out.refused.push({ ...shown, kind: waf ? 'request_rejected' : 'http', supportId: (waf && waf.supportId) || null, text: j ? undefined : String(c.text || '').slice(0, 400) });
        if (!j) continue;
      }
      if (!j) continue;
      const tp = gsTaxpayer(j);
      if (tp && (!tp.gstin || String(tp.gstin).toUpperCase() === gstin)) { out.tp = tp; out.tpCap = c; continue; }
      if (tp) continue; // a late answer about another GSTIN
      const f = gsFilings(j);
      if (f) { out.filings = gsMergeFilings(out.filings, f); out.filingCaps.push(c); continue; }
      if (gsNamesOther(c, gstin)) continue; // 0.21.14: a late filing answer about another GSTIN is never this one's "no records"
      const words = gsWords(j);
      if ((c.status < 400 || /gstin|taxpayer|record|detail|uin/i.test(words)) && gsNfRe().test(words)) out.notFound = { cap: c, words };
    }
    return out;
  }
  function gsRefusedWords(refused) {
    if (!refused || !refused.length) return '';
    const r = refused[refused.length - 1];
    return r.kind === 'request_rejected'
      ? 'the portal\'s firewall answered "Request Rejected"' + (r.supportId ? ' (support ID ' + r.supportId + ')' : '') + ' to ' + r.url
      : 'the portal refused ' + r.url + ' (HTTP ' + r.status + ')';
  }
  // ── The rendered result (label -> value) ──
  function gsLabelMap() {
    return [
      ['legal_name', /^legal name( of (the )?business)?$/i],
      ['trade_name', /^trade name$/i],
      ['reg_date', /^(effective )?date of registration$/i],
      ['constitution', /^constitution( of (the )?business)?$/i],
      ['reg_status', /^gstin\s*\/?\s*(uin)?\s*status$|^status of gstin$/i],
      ['taxpayer_type', /^(taxpayer type|type of taxpayer)$/i],
      ['jur_admin', /^administrative office$/i],
      ['jur_other', /^other office$/i],
      ['state_jurisdiction', /^state jurisdiction$/i],
      ['centre_jurisdiction', /^cent(re|er|ral) jurisdiction$/i],
      ['address', /^principal place of business( address)?$/i],
      ['core_activity', /^nature of core business activity$/i],
      ['nature_of_business', /^nature of business activit(y|ies)$/i],
      ['cancel_date', /^date of cancell?ation$/i],
      ['cancel_reason', /^reason (of|for) cancell?ation$/i],
      ['ato', /^aggregate turn ?over\b/i],
      ['einvoice_status', /^e-?invoic(e|ing)\b/i],
      ['aadhaar', /^whether aadhaar authenticated/i],
      ['ekyc', /^whether e-?kyc verified/i],
    ];
  }
  // The value shown after a label element: its next sibling (a list's items
  // when it holds one), climbing out of wrappers that hold the label only;
  // a "(JURISDICTION - STATE)" between them is kept as the qualifier.
  function gsValueAfter(el, labelText) {
    let node = el;
    let qual = '';
    for (let depth = 0; depth < 4 && node && node !== document.body; depth++) {
      let sib = node.nextElementSibling;
      while (sib && (!gsText(sib) || /^\(.*\)$/.test(gsText(sib)))) { if (gsText(sib)) qual = oneLine(qual + ' ' + gsText(sib)); sib = sib.nextElementSibling; }
      if (sib) {
        const items = [...sib.querySelectorAll('li')].map(gsText).filter(Boolean);
        return { value: items.length ? items.join(', ') : gsText(sib), items, qual };
      }
      const p = node.parentElement;
      if (!p) break;
      const pt = oneLine(p.textContent);
      if (pt.length > labelText.length + qual.length + 4) {
        // Label and value in one element ("Legal Name of Business: X").
        const rest = oneLine(pt.replace(labelText, '').replace(qual, '')).replace(/^[\s:\-–]+/, '');
        return rest ? { value: rest, items: [], qual } : null;
      }
      node = p;
    }
    return null;
  }
  function gsDomTaxpayer() {
    const map = gsLabelMap();
    const found = {};
    const labels = {};
    const all = document.body ? [...document.body.querySelectorAll('*')] : [];
    for (const el of all) {
      if (el.children && el.children.length) continue;
      if (/^(TH|OPTION|SCRIPT|STYLE|INPUT|SELECT|BUTTON|TEXTAREA)$/.test(el.tagName || '')) continue;
      const raw = oneLine(el.textContent);
      if (raw.length < 3 || raw.length > 90) continue;
      const qm = raw.match(/^(.*?)\s*(\([^)]*\))\s*[:?*]*$/);
      const base = (qm ? qm[1] : raw).replace(/[\s:?*]+$/, '');
      const hit = map.find(([, rx]) => rx.test(base));
      if (!hit || found[hit[0]]) continue;
      const v = gsValueAfter(el, raw);
      if (!v || !v.value || map.some(([, rx]) => rx.test(v.value.replace(/[\s:?*]+$/, '')))) continue;
      const qual = oneLine(((qm && qm[2]) || '') + ' ' + v.qual);
      found[hit[0]] = { ...v, qual, label: raw };
      labels[raw + (v.qual ? ' ' + v.qual : '')] = v.items.length ? v.items : v.value;
    }
    const s = (k) => (found[k] ? gsStr(found[k].value) : null);
    const cols = {};
    const put = (k, v) => { if (v != null && v !== '' && !(Array.isArray(v) && !v.length)) cols[k] = v; };
    put('legal_name', s('legal_name'));
    put('trade_name', s('trade_name'));
    put('reg_status', s('reg_status'));
    put('reg_date', found.reg_date ? gsDate(found.reg_date.value) : null);
    put('cancel_date', found.cancel_date ? gsDate(found.cancel_date.value) : null);
    put('cancel_reason', s('cancel_reason'));
    put('constitution', s('constitution'));
    put('taxpayer_type', s('taxpayer_type'));
    put('address', s('address'));
    put('state_jurisdiction', s('state_jurisdiction'));
    put('centre_jurisdiction', s('centre_jurisdiction'));
    // "Administrative Office (JURISDICTION - STATE)" / "Other Office (JURISDICTION - CENTER)":
    // the qualifier says which; without one, administrative is taken as the state's.
    for (const k of ['jur_admin', 'jur_other']) {
      const f = found[k];
      if (!f) continue;
      const col = /cent/i.test(f.qual) ? 'centre_jurisdiction' : /state/i.test(f.qual) ? 'state_jurisdiction' : (k === 'jur_admin' ? 'state_jurisdiction' : 'centre_jurisdiction');
      if (cols[col] == null) put(col, gsStr(f.value));
    }
    if (found.nature_of_business) {
      const f = found.nature_of_business;
      put('nature_of_business', (f.items.length ? f.items : [f.value]).map(gsStr).filter(Boolean));
    }
    if (found.ato) {
      const fy = (found.ato.label + ' ' + found.ato.qual).match(/(20\d{2}\s*-\s*\d{2,4})/);
      const v = gsStr(found.ato.value);
      put('ato_slab', v ? v + (fy && !v.includes(fy[1]) ? ' (FY ' + fy[1].replace(/\s+/g, '') + ')' : '') : null);
    }
    put('einvoice_status', s('einvoice_status'));
    return { cols, labels };
  }
  // ── The rendered filing table ──
  function gsDomFilings(fyHint) {
    const out = [];
    let found = false;
    for (const t of $$('table')) {
      if (!gsVisible(t)) continue;
      let idx = null;
      for (const tr of [...t.querySelectorAll('tr')]) {
        const cells = [...tr.children].filter((c) => /^(TH|TD)$/.test(c.tagName || '')).map((c) => oneLine(c.textContent));
        if (!idx) {
          if (cells.some((c) => /return\s*type/i.test(c))) {
            const at = (rx) => { const i = cells.findIndex((c) => rx.test(c)); return i < 0 ? null : i; };
            idx = { rtntype: at(/return\s*type/i), fy: at(/financial\s*year|^fy$/i), taxp: at(/tax\s*period|^period$|return\s*period/i),
              dof: at(/date\s*of\s*filing|filing\s*date|filed\s*on/i), status: at(/^status$/i), mof: at(/mode/i) };
            found = true;
          }
          continue;
        }
        if (cells.length < 3) continue;
        const g = (k) => (idx[k] != null ? gsStr(cells[idx[k]]) : null);
        const rt = g('rtntype');
        if (!rt || /return\s*type/i.test(rt)) continue;
        const dof = g('dof');
        out.push({ rtntype: gsRtnName(rt), fy: g('fy') || fyHint || null, taxp: g('taxp'), dof: gsDate(dof) || dof, status: g('status'), mof: g('mof') });
      }
    }
    return found ? out : null;
  }
  function gsMergeFilings(a, b) {
    if (!a && !b) return null;
    const out = [];
    const seen = new Set();
    for (const f of [...(a || []), ...(b || [])]) {
      const k = [String(f.rtntype || '').toUpperCase().replace(/[\s-]/g, ''), String(f.fy || '').replace(/\s/g, ''), String(f.taxp || '').toUpperCase(), f.dof || ''].join('|');
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(f);
    }
    return out;
  }
  function gsFilingButton() {
    const byId = $('#filingTable');
    if (byId && /^(BUTTON|A|INPUT)$/.test(byId.tagName) && gsVisible(byId) && !/hide/i.test(gsText(byId))) return byId;
    return [...$$('button'), ...$$('a'), ...$$('input')].find((b) => gsVisible(b) && !/hide/i.test(gsText(b))
      && /show\s*filing\s*table|view\s*filing\s*table|filing\s*table|return\s*filing/i.test(b.tagName === 'INPUT' ? (b.value || '') : gsText(b))) || null;
  }
  function gsFyMatch(txt, fy) {
    const m = String(fy || '').match(/^(\d{4})-(\d{2})$/);
    if (!m) return false;
    const next = String(+m[1] + 1);
    return new RegExp('^\\s*(fy\\s*)?' + m[1] + '\\s*[-–/]\\s*(' + next + '|' + m[2] + ')\\s*$', 'i').test(String(txt || ''));
  }
  function gsFySelect(fy) {
    for (const s of $$('select')) {
      if (!gsVisible(s) || s.disabled) continue;
      const opt = [...(s.options || [])].find((o) => gsFyMatch(oneLine(o.textContent), fy));
      if (opt) return { select: s, option: opt };
    }
    return null;
  }
  // ── Sending the page's own request again (the faster path) ──
  function gsTemplate(cap, gstin) {
    if (!cap || !cap.url || /\/services\/api\/search\/taxpayerDetails/i.test(cap.url)) return null;
    let u;
    try { u = new URL(cap.url, location.href); } catch (e) { return null; }
    if (u.hostname !== 'services.gst.gov.in' || !/^\/services\/auth\//.test(u.pathname)) return null;
    const url = u.href.split(gstin).join('{{GSTIN}}');
    const body = cap.reqBody == null ? null : String(cap.reqBody).split(gstin).join('{{GSTIN}}');
    if (url.indexOf('{{GSTIN}}') < 0 && (body == null || body.indexOf('{{GSTIN}}') < 0)) return null;
    const headers = {};
    for (const [k, v] of Object.entries(cap.reqHeaders || {})) {
      if (typeof v === 'string' && !/^(cookie|host|content-length|origin|referer|connection|user-agent)$/i.test(k)) headers[k] = v;
    }
    return { method: String(cap.method || 'GET').toUpperCase(), url, body, headers };
  }
  async function gsReplay(tpl, gstin) {
    const target = tpl.url.split('{{GSTIN}}').join(gstin);
    const init = { method: tpl.method, credentials: 'include', headers: { Accept: 'application/json, text/plain, */*', ...tpl.headers } };
    if (tpl.body != null && tpl.method !== 'GET' && tpl.method !== 'HEAD') init.body = tpl.body.split('{{GSTIN}}').join(gstin);
    const shown = { url: gsShortUrl(target), method: tpl.method };
    let r;
    try { r = await withTimeout(fetch(target, init), 20000, 'search taxpayer'); } catch (e) { return { ok: false, ...shown, status: null, reason: 'no answer (' + ((e && e.message) || 'network') + ')' }; }
    let text = '';
    try { text = await r.text(); } catch (e) { text = ''; }
    let j = null;
    try { j = text ? JSON.parse(text) : null; } catch (e) { j = null; }
    if (!j || typeof j !== 'object') {
      const waf = gsWaf(text);
      return { ok: false, ...shown, status: r.status, reason: waf ? '"Request Rejected"' + (waf.supportId ? ' (support ID ' + waf.supportId + ')' : '') : 'HTTP ' + r.status + ', not JSON', text: text.slice(0, 400) };
    }
    if (r.status >= 400) return { ok: false, ...shown, status: r.status, reason: 'HTTP ' + r.status, body: j };
    return { ok: true, ...shown, status: r.status, json: j };
  }
  async function gsFastLookup(fast, gstin) {
    const d = await gsReplay(fast.details, gstin);
    const tried = [{ url: d.url, method: d.method, status: d.status, reason: d.reason || null, body: d.json || d.body || d.text || null }];
    if (!d.ok) return { ok: false, reason: d.reason, tried };
    const tp = gsTaxpayer(d.json);
    if (!tp) {
      const words = gsWords(d.json);
      if (gsNfRe().test(words)) return { ok: true, kind: 'not_found', message: words.slice(0, 300), tried };
      return { ok: false, reason: 'an answer not understood', tried };
    }
    if (tp.gstin && String(tp.gstin).toUpperCase() !== gstin) return { ok: false, reason: 'an answer about another GSTIN', tried };
    let filings = null;
    for (const t of fast.returns || []) {
      await sleep(800);
      const r = await gsReplay(t, gstin);
      tried.push({ url: r.url, method: r.method, status: r.status, reason: r.reason || null, body: r.json || r.body || r.text || null });
      if (!r.ok) return { ok: false, reason: 'filing table: ' + r.reason, tried };
      const f = gsFilings(r.json);
      if (f) filings = gsMergeFilings(filings, f);
    }
    return { ok: true, kind: 'ok', tp, filings: filings || [], tried };
  }
  // The replay is set up only from a lookup whose details AND filing table came
  // as JSON from the page's own logged-in requests carrying the GSTIN.
  function gsFastFrom(res, gstin) {
    const details = gsTemplate(res.tpCap, gstin);
    const returns = (res.filingCaps || []).map((c) => gsTemplate(c, gstin)).filter(Boolean);
    const uniq = [];
    for (const r of returns) if (!uniq.some((x) => x.url === r.url && x.body === r.body)) uniq.push(r);
    if (res.noFast) return null; // 0.21.14: an FY was not read from the page's own JSON: a replay would leave it out for every GSTIN
    const fys = (res.fyTried || []).filter((x) => x.note === 'read' || x.note === 'shown').map((x) => ({ fy: x.fy, note: 'read (the page\'s request sent again)' }));
    return details && uniq.length ? { details, returns: uniq.slice(0, 3), fys } : null;
  }

  // The taxpayer object in a Search Taxpayer answer: the answer itself, or its
  // data / taxpayerInfo / result wrapper (a JSON string there is read too).
  function gsTaxpayer(j) {
    const looks = (o) => o && typeof o === 'object' && !Array.isArray(o) && (o.lgnm != null || o.tradeNam != null || (o.sts != null && (o.gstin != null || o.rgdt != null)));
    const seen = [j];
    for (let i = 0; i < seen.length && i < 30; i++) {
      let o = seen[i];
      if (typeof o === 'string' && /^\s*\{/.test(o)) { try { o = JSON.parse(o); } catch (e) { continue; } }
      if (looks(o)) return o;
      if (o && typeof o === 'object' && !Array.isArray(o)) {
        for (const k of ['data', 'taxpayerInfo', 'taxpayerDetails', 'result', 'tpDetails', 'details']) if (o[k] != null) seen.push(o[k]);
      }
    }
    return null;
  }
  // A return's name as saved: "GSTR-3B" is GSTR3B; "GSTR-1/IFF", "GSTR1 (IFF)" and
  // "IFF" are GSTR1 (the portal's own words stay in the payload).
  function gsRtnName(v) {
    const s = gsStr(v);
    if (!s) return null;
    const t = s.toUpperCase().replace(/[\s\-_/().]/g, '');
    if (/^(GSTR1)?(IFF)$|^IFFGSTR1$|^GSTR1$/.test(t)) return 'GSTR1';
    return /^GSTR\d/.test(t) ? t : s;
  }
  // The filing table: every object carrying rtntype, from filingStatus ([[...]]
  // per return type) or any array the answer holds. Null when none is there.
  function gsFilings(j) {
    const out = [];
    const walk = (n, depth) => {
      if (!n || depth > 6) return;
      if (typeof n === 'string' && /^\s*[[{]/.test(n)) { try { walk(JSON.parse(n), depth + 1); } catch (e) { /* not JSON */ } return; }
      if (Array.isArray(n)) { for (const x of n) walk(x, depth + 1); return; }
      if (typeof n !== 'object') return;
      if (n.rtntype != null || n.rtnType != null) {
        out.push({
          rtntype: gsRtnName(n.rtntype != null ? n.rtntype : n.rtnType),
          fy: gsStr(n.fy),
          taxp: gsStr(n.taxp),
          dof: gsDate(n.dof) || gsStr(n.dof),
          status: gsStr(n.status),
          mof: gsStr(n.mof),
        });
        return;
      }
      for (const k of Object.keys(n)) walk(n[k], depth + 1);
    };
    walk(j, 0);
    if (out.length) return out;
    // An answer that holds a filing list, empty (a GSTIN that filed nothing yet).
    const holder = j && typeof j === 'object' && (j.filingStatus || (j.data && j.data.filingStatus));
    return Array.isArray(holder) ? [] : null;
  }
  function gsStr(v) {
    if (v == null) return null;
    const s = oneLine(String(v));
    return s && !/^(na|n\/a|null|undefined|-+)$/i.test(s) ? s : null;
  }
  // dd/mm/yyyy (or dd-mm-yyyy, or ISO) to an ISO date; an impossible day is null.
  function gsDate(v) {
    const t = String(v == null ? '' : v).trim().slice(0, 10);
    let m = t.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    let dd, mm, yyyy;
    if (m) { dd = +m[1]; mm = +m[2]; yyyy = +m[3]; }
    else if ((m = t.match(/^(\d{4})-(\d{2})-(\d{2})$/))) { dd = +m[3]; mm = +m[2]; yyyy = +m[1]; }
    else return null;
    if (yyyy < 1900 || yyyy > 2100) return null;
    const d = new Date(Date.UTC(yyyy, mm - 1, dd));
    if (d.getUTCFullYear() !== yyyy || d.getUTCMonth() !== mm - 1 || d.getUTCDate() !== dd) return null;
    return yyyy + '-' + String(mm).padStart(2, '0') + '-' + String(dd).padStart(2, '0');
  }
  function gsAddress(p) {
    if (!p) return null;
    if (typeof p === 'string') return gsStr(p);
    if (typeof p !== 'object') return null;
    if (gsStr(p.adr)) return gsStr(p.adr);
    const a = p.addr && typeof p.addr === 'object' ? p.addr : p;
    const parts = ['bno', 'bnm', 'flno', 'st', 'loc', 'city', 'dst', 'stcd', 'pncd'].map((k) => gsStr(a[k])).filter(Boolean);
    return parts.length ? parts.join(', ') : null;
  }
  // The row of vendor_gstin_lookups for one answer.
  function gsRow(job, cur, gstin, status, error, tp, filings, payload) {
    const actor = typeof job.actorId === 'string' && gsConf().uuidRe.test(job.actorId) ? job.actorId : null;
    const row = {
      gstin, status, error: error || null, extension_version: EXT_VERSION,
      looked_up_by: actor, via_client_id: (cur && cur.clientId) || null,
      filings: filings || null, payload: payload || null,
    };
    // 0.19.3: the run it belongs to (only when the app recorded one: an older database has no run_id).
    if (job.vendorRunId) row.run_id = job.vendorRunId;
    if (tp) {
      const nba = Array.isArray(tp.nba) ? tp.nba.map(gsStr).filter(Boolean) : (gsStr(tp.nba) ? [gsStr(tp.nba)] : null);
      const slab = gsStr(tp.aggreTurnOver != null ? tp.aggreTurnOver : tp.aggreTurnover);
      const slabFy = gsStr(tp.aggreTurnOverFY != null ? tp.aggreTurnOverFY : tp.aggreTurnoverFY);
      const einv = tp.einvoiceStatus != null ? tp.einvoiceStatus : tp.einvStatus;
      Object.assign(row, {
        legal_name: gsStr(tp.lgnm),
        trade_name: gsStr(tp.tradeNam != null ? tp.tradeNam : tp.tradeName),
        reg_status: gsStr(tp.sts),
        reg_date: gsDate(tp.rgdt),
        cancel_date: gsDate(tp.cxdt),
        // not confirmed live: the key the portal names the cancellation reason by
        cancel_reason: gsStr(tp.cxRsn != null ? tp.cxRsn : tp.cancelReason != null ? tp.cancelReason : tp.cnclRsn),
        taxpayer_type: gsStr(tp.dty),
        constitution: gsStr(tp.ctb),
        state_jurisdiction: gsStr(tp.stj),
        centre_jurisdiction: gsStr(tp.ctj),
        address: gsAddress(tp.pradr),
        nature_of_business: nba && nba.length ? nba : null,
        ato_slab: slab ? slab + (slabFy ? ' (FY ' + slabFy + ')' : '') : null,
        einvoice_status: einv == null ? null : gsStr(typeof einv === 'boolean' ? (einv ? 'Yes' : 'No') : einv),
      });
    }
    return row;
  }
  // The FYs of the job's periods, newest first, as the portal's filing table
  // may want them ("2025-26"; not confirmed live). Two at most.
  function gsFys(job) {
    const out = [];
    for (const p of job.periods || []) {
      const m = String(p || '').match(/^(\d{2})\/(\d{4})$/);
      if (!m) continue;
      const start = +m[1] >= 4 ? +m[2] : +m[2] - 1;
      const fy = start + '-' + String((start + 1) % 100).padStart(2, '0');
      if (!out.includes(fy)) out.push(fy);
    }
    return out.sort().reverse().slice(0, 2);
  }

  // One GSTIN on the Search Taxpayer page: type it, press Search (after a
  // CAPTCHA a person types, if the page asks one), wait for the result or the
  // page's "no records" words, then the filing table. Returns
  //   { kind: 'ok' | 'not_found' | 'retry' | 'reload' | 'out' | 'captcha_timeout', ... }.
  async function gsUiLookup(job, gs, gstin, fys, where) {
    const C = gsConf();
    const form = await gsUntil(() => gsForm(), 10000);
    if (!form) return { kind: 'retry', reason: 'the Search Taxpayer form did not show', page: location.href, snap: gsSnapshot() };
    // A "no records" left on the page by the last GSTIN would read as this
    // one's answer: start from a freshly loaded page instead (once).
    const pre = gsMessages();
    if (!gs.cur.cleaned && pre.some((m) => gsNfRe().test(m) || gsCaptchaWrongRe().test(m))) return { kind: 'reload', reason: 'clearing the last GSTIN\'s message' };
    const before = JSON.stringify(gsDomTaxpayer().cols);
    const since = Date.now();
    const type = (f) => {
      try { f.input.focus(); } catch (e) { /* noop */ }
      setVal(f.input, gstin);
      try { f.input.dispatchEvent(new Event('keyup', { bubbles: true })); } catch (e) { /* noop */ }
      try { f.input.dispatchEvent(new Event('blur', { bubbles: true })); } catch (e) { /* noop */ }
    };
    type(form);
    let pressedWith = null; // the CAPTCHA box's value Search was pressed with ('' when none)
    let lastCap = null;
    let waited = 0;
    let captchaWaited = 0;
    let askedBanner = false;
    let dom = { cols: {}, labels: {} };
    let refusedSeen = false;
    for (let n = 0; ; n++) {
      const f = gsForm() || form;
      const capBox = f.captcha && gsVisible(f.captcha) ? f.captcha : null;
      const capVal = capBox ? String(capBox.value || '').trim() : '';
      const needCaptcha = !!capBox && capVal.length < 4;
      // Search again once every 15 s with no answer and no CAPTCHA (a press the
      // page missed), never after the portal refused the page's request.
      const again = !capBox && !refusedSeen && pressedWith !== null && waited > 0 && waited % 15000 === 0;
      if (!needCaptcha && (again || (pressedWith !== capVal && (!capBox || capVal === lastCap)))) {
        if (f.input.value !== gstin) type(f);
        try { f.btn.click(); } catch (e) { /* the next poll tries again */ }
        pressedWith = capVal;
      }
      lastCap = capVal;
      // 0.19.3: a heartbeat every ~30 s of a long wait (a CAPTCHA, a slow page), so the run is not taken for stalled.
      if (n > 0 && n % 100 === 0) await gsRun(job, { status: 'running', stage: needCaptcha ? 'captcha_wait' : 'looking_up' });
      if (n > 0) {
        const caps = gsFromCaptures(gsCaptured(since), gstin);
        if (caps.refused.length) refusedSeen = true;
        if (n % 2 === 1 || caps.tp) dom = gsDomTaxpayer();
        const fresh = !!dom.cols.legal_name && (gsBodyText().toUpperCase().includes(gstin) || JSON.stringify(dom.cols) !== before);
        if (caps.tp || fresh) return gsAfterResult(job, gstin, fys, f, since, caps);
        const msgs = gsMessages().filter((m) => !pre.includes(m));
        const nf = msgs.find((m) => gsNfRe().test(m));
        if (caps.notFound || nf) {
          return { kind: 'not_found', message: (nf || caps.notFound.words || '').slice(0, 300) || 'no such GSTIN', caps, msgs, page: location.href };
        }
        if (n % 10 === 0 && gsSessionState() === 'out') return { kind: 'out', reason: 'the portal showed its login form during the search' };
        if (needCaptcha) {
          if (!askedBanner) {
            banner('Type the CAPTCHA on the portal page to continue (vendor GSTIN ' + where + ', ' + gstin + '). GST Keeper never fills it.', '#f59e0b');
            askedBanner = true;
          }
          captchaWaited += C.pollMs;
          if (captchaWaited >= C.captchaMs) return { kind: 'captcha_timeout', reason: 'the page asked for a CAPTCHA and it was not typed within ' + Math.round(C.captchaMs / 60000) + ' minutes', caps, msgs, page: location.href };
        } else {
          if (askedBanner) { banner('Looking up vendor GSTIN ' + where + ' (' + gstin + ') on Search Taxpayer…'); askedBanner = false; }
          waited += C.pollMs;
          if (waited >= C.lookupMs) {
            const why = caps.refused.length ? gsRefusedWords(caps.refused) + '; the session was still open'
              : msgs.length ? 'the page said "' + msgs[msgs.length - 1].slice(0, 160) + '"'
                : 'no result within ' + Math.round(C.lookupMs / 1000) + ' s';
            return { kind: 'retry', reason: why, caps, msgs, page: location.href, snapshot: gsBodyText().slice(0, 3000), snap: gsSnapshot() };
          }
        }
      }
      await sleep(C.pollMs);
    }
  }
  // ── 0.21.14: the filing table asked by financial year ──
  // The portal's manual (Search Taxpayer, 2.2.5 to 2.2.7): Show Filing Table only
  // opens a Financial Year dropdown; the table comes after its own SEARCH button,
  // one table a return type under its heading. Not confirmed live on the
  // logged-in page. A page that shows its table at once is read as before.
  function gsFyAnySelect() {
    return $$('select').find((s) => gsVisible(s) && !s.disabled && [...(s.options || [])].some((o) => /^\s*(fy\s*)?20\d{2}\s*[-–/]\s*(20)?\d{2}\s*$/i.test(oneLine(o.textContent)))) || null;
  }
  // The SEARCH beside that dropdown: after it on the page, the nearest above it
  // in the tree, never the GSTIN's own.
  function gsFySearchButton(select, form) {
    if (!select) return null;
    const own = [form && form.btn, $('#lotsearch'), $('#filingTable')];
    const order = $$('select, button, input');
    const from = order.indexOf(select);
    for (let box = select.parentElement, d = 0; box && d < 8; box = box.parentElement, d++) {
      const hit = [...box.querySelectorAll('button, input')].find((b) => !own.includes(b) && gsVisible(b) && order.indexOf(b) > from
        && (b.tagName === 'BUTTON' || /^(submit|button)$/i.test(String(b.type || ''))) && /^\s*(search|go)\s*$/i.test(b.tagName === 'INPUT' ? (b.value || '') : (b.textContent || '')));
      if (hit) return hit;
    }
    return null;
  }
  // One table a return type, named by the heading above it ("GSTR3B", "GSTR-1/IFF"),
  // with no Return Type column: Financial Year, Tax Period, Date of filing, Status.
  function gsDomFilingsTitled(fyHint) {
    const out = [];
    let found = false;
    let title = '';
    for (const el of $$('h1, h2, h3, h4, h5, h6, table')) {
      if (el.tagName !== 'TABLE') { if (gsVisible(el)) title = gsText(el); continue; }
      const m = title.toUpperCase().match(/\b(GSTR|CMP|ITC)[\s-]*(\d{1,2}[A-Z]?)\b|\bIFF\b/);
      title = ''; // a heading names only the table right after it
      if (!m || !gsVisible(el)) continue;
      let idx = null;
      for (const tr of [...el.querySelectorAll('tr')]) {
        const cells = [...tr.children].filter((c) => /^(TH|TD)$/.test(c.tagName || '')).map((c) => oneLine(c.textContent));
        if (!idx) {
          const at = (rx) => { const i = cells.findIndex((c) => rx.test(c)); return i < 0 ? null : i; };
          const x = { fy: at(/financial\s*year|^fy$/i), taxp: at(/tax\s*period|^period$|return\s*period/i), dof: at(/date\s*of\s*filing|filing\s*date|filed\s*on/i), status: at(/^status$/i), mof: at(/mode/i) };
          if (x.taxp != null && x.dof != null) { idx = x; found = true; }
          continue;
        }
        const g = (k) => (idx[k] != null ? gsStr(cells[idx[k]]) : null);
        if (cells.length < 3 || !g('taxp')) continue;
        const dof = g('dof');
        out.push({ rtntype: gsRtnName(m[1] ? m[1] + m[2] : 'IFF'), fy: g('fy') || fyHint || null, taxp: g('taxp'), dof: gsDate(dof) || dof, status: g('status'), mof: g('mof') });
      }
    }
    return found ? out : null;
  }
  function gsReadFilings(fyHint) { return gsDomFilings(fyHint) || gsDomFilingsTitled(fyHint); }
  // A copied request that names a GSTIN / UIN, and not this one.
  function gsRequestIds(c) {
    return (String(c.url || '') + ' ' + String(c.reqBody || '')).toUpperCase().split(/[^0-9A-Z]+/).filter((x) => /^\d{2}[0-9A-Z]{13}$/.test(x) && /[A-Z]{3}/.test(x));
  }
  function gsNamesOther(c, gstin) { const ids = gsRequestIds(c); return ids.length > 0 && !ids.includes(gstin); }
  // A filing answer that never came (this page load): it may still land and be
  // drawn during the next GSTIN, so for a minute only an answer to a request
  // naming the GSTIN is taken. On the function: no const is set yet when this runs.
  function gsFilingLate(gstin) {
    const l = gsFilingLate.last;
    return !!l && l.gstin !== gstin && Date.now() - l.at < 60000;
  }
  function gsFilingTimedOut(gstin) { gsFilingLate.last = { gstin, at: Date.now() }; }
  // The copies made since a moment, less any whose request names another GSTIN.
  function gsFilingCaptures(since, gstin) {
    const late = gsFilingLate(gstin);
    return gsFromCaptures(gsCaptured(since).filter((c) => !gsNamesOther(c, gstin) && (!late || gsRequestIds(c).includes(gstin))), gstin);
  }
  // Whether a table drawn since a moment can only be this GSTIN's.
  function gsDomTrusted(since, gstin) { return !gsFilingLate(gstin) && !gsCaptured(since).some((c) => gsNamesOther(c, gstin)); }
  function gsAddCaptures(res, c) {
    const same = (x, y) => x.at === y.at && x.url === y.url && x.reqBody === y.reqBody;
    for (const x of c.filingCaps) if (!res.filingCaps.some((y) => same(x, y))) res.filingCaps.push(x);
    for (const x of c.refused) if (!res.refused.some((y) => y.url === x.url && y.status === x.status && y.kind === x.kind)) res.refused.push(x);
  }
  // Each FY of the job: chosen, SEARCH pressed, read. `stale`: the tables seen
  // before this GSTIN's were asked, which are never taken for its own.
  async function gsFilingsByFy(res, gstin, fys, form, stale) {
    const C = gsConf();
    const secs = Math.round(C.filingsMs / 1000);
    const sigOf = (d) => JSON.stringify(d);
    const seen = [stale, sigOf(gsReadFilings(null))];
    let missed = false; // an earlier FY of this GSTIN is unanswered: it may land under this one
    for (const fy of fys) {
      const pick = await gsUntil(() => gsFySelect(fy), 900);
      if (!pick) { res.fyTried.push({ fy, note: 'not offered' }); continue; }
      res.noFast = true; // until read from the page's own JSON
      const since = Date.now();
      const words = gsMessages();
      const chosen = await selectWhereOption(fy, { accept: (txt) => gsFyMatch(txt, fy), timeout: 3000 });
      if (!chosen) { res.fyTried.push({ fy, note: 'could not be chosen' }); continue; }
      await sleep(800);
      const isFy = (f) => !!f.fy && gsFyMatch(f.fy, fy);
      const json = () => {
        const c = gsFilingCaptures(since, gstin);
        // Rows of another FY only: the answer to an earlier choice.
        return { ...c, hit: !!c.filings && (!c.filings.length ? !missed : c.filings.some((f) => isFy(f) || (!f.fy && !missed))) };
      };
      const drawn = () => {
        const d = gsReadFilings(null);
        return d && d.length && !seen.includes(sigOf(d)) && d.every((f) => (f.fy ? isFy(f) : !missed)) ? d : null;
      };
      const said = () => gsMessages().find((m) => !words.includes(m) && gsNfRe().test(m));
      const go = gsFySearchButton(pick.select, form);
      if (go && !json().hit) { try { go.click(); } catch (e) { /* read what shows */ } }
      const answered = await gsUntil(() => { const c = json(); return c.hit || c.refused.length || drawn() || said(); }, C.filingsMs);
      if (answered) await sleep(300); // the JSON and the drawing land a moment apart
      const c = json();
      const d = drawn();
      const trusted = gsDomTrusted(since, gstin);
      let note;
      if (c.hit) {
        res.filingsJson = gsMergeFilings(res.filingsJson, c.filings.filter((f) => f.fy || !missed).map((f) => (f.fy ? f : { ...f, fy })));
        res.noFast = false;
        note = 'read';
      } else if (d && trusted) {
        res.filingsDom = gsMergeFilings(res.filingsDom, d.map((f) => (f.fy ? f : { ...f, fy })));
        note = 'read from the page';
      } else if (d) note = 'a table showed, but it may be another GSTIN\'s: not stored';
      else if (c.refused.length) note = 'refused';
      else if (said()) note = 'the page said "' + String(said()).slice(0, 120) + '"';
      else {
        const now = gsReadFilings(null);
        note = (go ? 'no table within ' + secs + ' s of SEARCH' : 'no SEARCH button beside the dropdown, and no table')
          + (now && now.length ? ' (a table on the page did not change, or is another year\'s: not stored)' : now ? ' (an empty table)' : '');
        missed = true;
        gsFilingTimedOut(gstin);
      }
      gsAddCaptures(res, c);
      seen.push(sigOf(gsReadFilings(null)));
      res.fyTried.push(c.hit ? { fy, note } : { fy, note, seen: c.seen.slice(-5) });
      if (!c.hit && c.refused.length) break; // never press on after a refusal
    }
    if (res.fyTried.some((x) => !/^(read|not offered)$/.test(x.note))) res.noFast = true;
    if (!res.filingsJson && !res.filingsDom) res.filingsNote = 'Financial Year dropdown shown; ' + (res.fyTried.map((x) => x.fy + ': ' + x.note).join('; ') || 'no FY on the job');
  }
  // What the filing part of the page held when no table was read (short; the
  // rows of any table are left out, they may be another GSTIN's).
  function gsFilingSnap(btn) {
    try {
      const s = gsFyAnySelect();
      const box = (s && s.closest && s.closest('form, .row')) || (s && s.parentElement) || (btn && btn.parentElement);
      const html = box ? String(box.outerHTML || '').replace(/<table[\s\S]*?(<\/table>|$)/gi, '<table>…</table>').slice(0, 2500) : null;
      return { button: btn ? { id: btn.id || null, tag: btn.tagName, text: gsText(btn).slice(0, 60) } : null, html };
    } catch (e) { return null; }
  }
  // The result is on the page: read it, then the filing table (per FY).
  async function gsAfterResult(job, gstin, fys, form, since, caps0) {
    // Let the page finish drawing (its JSON may land a moment before the panel).
    await gsUntil(() => gsDomTaxpayer().cols.legal_name, 3000);
    const dom = gsDomTaxpayer();
    let caps = gsFromCaptures(gsCaptured(since), gstin);
    if (!caps.tp && caps0.tp) caps = { ...caps, tp: caps0.tp, tpCap: caps0.tpCap };
    const res = { kind: 'ok', flow: 'page', page: location.href, tp: caps.tp, tpCap: caps.tpCap, dom, filingsJson: null, filingsDom: null, filingCaps: [], refused: caps.refused, fyTried: [] };
    // Only an addition: whatever goes wrong here, the registration details are kept.
    try { await gsFilingPart(job, res, gstin, fys, form); }
    catch (e) {
      if (e && e.message === 'cancelled') throw e;
      res.noFast = true;
      res.filingsNote = 'filing table: ' + String((e && e.message) || e).slice(0, 200);
    }
    return res;
  }
  async function gsFilingPart(job, res, gstin, fys, form) {
    const C = gsConf();
    const btn = gsFilingButton();
    // Left open by the last GSTIN: a press might close it.
    const openAlready = !!gsFySearchButton(gsFyAnySelect(), form);
    if (!btn && !openAlready) { res.filingsNote = 'no Show Filing Table button on the page'; return; }
    // A press that takes the tab away ends this script before the row is saved:
    // the next load looks the GSTIN up again and leaves the filing table alone.
    const cur = job && job.gs && job.gs.cur && job.gs.cur.gstin === gstin ? job.gs.cur : null;
    if (cur && cur.filingAsked) { res.noFast = true; res.filingsNote = 'the page was loaded again while the filing table was asked for: not asked again'; return; }
    if (cur) { cur.filingAsked = true; await setJob(job); }
    const stale = JSON.stringify(gsReadFilings(null)); // drawn before this GSTIN's was asked for
    if (openAlready) {
      await gsFilingsByFy(res, gstin, fys, form, stale);
      if (!res.filingsJson && !res.filingsDom) res.filingsSnap = gsFilingSnap(btn);
      return;
    }
    const before = gsFyAnySelect();
    // The dropdown the press opened (one there already, with no SEARCH beside it, is not that).
    const opened = () => { const s = gsFyAnySelect(); return !!s && (s !== before || !!gsFySearchButton(s, form)); };
    const sinceF = Date.now();
    try { btn.click(); } catch (e) { /* read what shows */ }
    // The table drawn since: not the last GSTIN's, and not the empty frame above a SEARCH not yet pressed.
    const fresh = (fyHint) => {
      const now = gsReadFilings(null);
      if (!now || JSON.stringify(now) === stale || !gsDomTrusted(sinceF, gstin)) return null;
      if (!now.length && gsFySearchButton(gsFyAnySelect(), form)) return null;
      return gsReadFilings(fyHint);
    };
    const table = () => fresh(null) || gsFilingCaptures(sinceF, gstin).filings;
    let shown = await gsUntil(() => table() || opened(), C.filingsMs);
    if (shown && !table()) shown = await gsUntil(table, 1500); // a page that asks by itself
    if (!shown && opened()) {
      await gsFilingsByFy(res, gstin, fys, form, stale);
      if (!res.filingsJson && !res.filingsDom) res.filingsSnap = gsFilingSnap(btn);
      return;
    }
    const collect = (from, fyHint) => {
      const c = gsFilingCaptures(from, gstin);
      if (c.filings) res.filingsJson = gsMergeFilings(res.filingsJson, c.filings);
      gsAddCaptures(res, c);
      const d = fresh(fyHint);
      if (d) res.filingsDom = gsMergeFilings(res.filingsDom, d);
    };
    if (!shown) {
      gsFilingTimedOut(gstin);
      res.filingsNote = 'Show Filing Table pressed; no table within ' + Math.round(C.filingsMs / 1000) + ' s' + (gsReadFilings(null) ? ' (the table on the page may be another GSTIN\'s: not stored)' : '');
      res.filingsSnap = gsFilingSnap(btn);
      collect(sinceF, null);
      return;
    }
    collect(sinceF, null);
    // Each FY of the job that the page's FY dropdown offers.
    for (const fy of fys) {
      const pick = gsFySelect(fy);
      if (!pick) { res.fyTried.push({ fy, note: 'not offered' }); continue; }
      if (pick.select.selectedIndex === pick.option.index) { res.fyTried.push({ fy, note: 'shown' }); collect(sinceF, fy); continue; }
      const sig = JSON.stringify(gsReadFilings());
      const sinceY = Date.now();
      await selectWhereOption(fy, { accept: (txt) => gsFyMatch(txt, fy), timeout: 3000 });
      // A Search / Go for the table, when the page has one (never the GSTIN's own Search).
      await sleep(600);
      const go = gsFySearchButton(pick.select, form) || [...$$('button'), ...$$('input')].find((b) => b !== form.btn && b !== btn && gsVisible(b)
        && /^\s*(search|go|view|show|submit)\s*$/i.test(b.tagName === 'INPUT' ? (b.value || '') : (b.textContent || '')));
      if (go && JSON.stringify(gsReadFilings()) === sig) { try { go.click(); } catch (e) { /* noop */ } }
      const changed = await gsUntil(() => JSON.stringify(gsReadFilings()) !== sig || gsFilingCaptures(sinceY, gstin).filings, C.filingsMs);
      res.fyTried.push({ fy, note: changed ? 'read' : 'no change within ' + Math.round(C.filingsMs / 1000) + ' s' });
      if (!changed) { gsFilingTimedOut(gstin); gsAddCaptures(res, gsFilingCaptures(sinceY, gstin)); continue; } // the table is still the other year's
      collect(sinceY, fy);
    }
  }
  // An ok row: the JSON's columns first, the page's where the JSON has none.
  function gsOkRow(job, cur, gstin, res) {
    const dom = res.dom || { cols: {}, labels: {} };
    const fj = res.filingsJson;
    const fd = res.filingsDom;
    const filings = (fj && fj.length) || (fd && fd.length) ? gsMergeFilings(fj, fd) : (fj || fd || null);
    const payload = {
      flow: res.flow,
      page: res.page || location.href,
      sources: {},
      json: {
        details: res.tpCap ? { url: gsShortUrl(res.tpCap.url), method: res.tpCap.method, status: res.tpCap.status, body: res.tpCap.json } : null,
        returns: (res.filingCaps || []).map((c) => ({ url: gsShortUrl(c.url), method: c.method, status: c.status, body: c.json })),
      },
      dom: { labels: dom.labels, filings: fd || null },
      refused: res.refused && res.refused.length ? res.refused : undefined,
      replay: res.tried || undefined,
      replayOff: res.replayOff || undefined,
      fys: res.fyTried && res.fyTried.length ? res.fyTried : undefined,
      note: res.filingsNote || undefined,
      filing_snap: res.filingsSnap || undefined,
    };
    const row = gsRow(job, cur, gstin, 'ok', null, res.tp || null, filings, payload);
    for (const k of ['legal_name', 'trade_name', 'reg_status', 'reg_date', 'cancel_date', 'cancel_reason', 'taxpayer_type', 'constitution',
      'state_jurisdiction', 'centre_jurisdiction', 'address', 'nature_of_business', 'ato_slab', 'einvoice_status']) {
      if (row[k] != null) payload.sources[k] = res.flow === 'replay' ? 'replay' : 'json';
      else if (dom.cols[k] != null) { row[k] = dom.cols[k]; payload.sources[k] = 'page'; }
    }
    payload.sources.filings = fj && fj.length ? (fd && fd.length ? 'json+page' : (res.flow === 'replay' ? 'replay' : 'json')) : fd && fd.length ? 'page' : filings ? 'json (empty)' : 'none';
    return row;
  }
  // The dashboard's own link to Search by GSTIN/UIN, if the menu has one.
  function gsMenuLink() {
    const as = $$('a');
    return as.find((a) => /search\s*by\s*gstin/i.test(oneLine(a.textContent))) || as.find((a) => /searchtp/i.test(a.getAttribute('href') || '')) || null;
  }
  function gsHref(a) {
    const h = String((a && a.getAttribute('href')) || '').trim();
    if (!h || /^(#|javascript:)/i.test(h)) return null;
    try { const u = new URL(h, location.href); return /(^|\.)gst\.gov\.in$/.test(u.hostname) ? u.href : null; } catch (e) { return null; }
  }
  // Goes to the next Search by GSTIN/UIN page to try: the one that worked this
  // run, the menu's link, then gsSearchPages(). 'moving', 'here' (the menu
  // opened it in place) or null (nothing left to try).
  async function gsOpenSearchPage(job, gs) {
    gs.pagesTried = gs.pagesTried || [];
    const link = await gsUntil(() => gsMenuLink(), /fowelcome|dashboard/i.test(location.href) ? 10000 : 1500);
    const cands = [];
    if (gs.pageOk) cands.push(gs.pageOk);
    if (link) {
      const h = gsHref(link);
      if (h) cands.push(h);
      else if (!gs.menuClicked) {
        gs.menuClicked = true;
        await setJob(job);
        try { link.click(); } catch (e) { /* the addresses below */ }
        if (await gsUntil(() => gsForm(), gsConf().pageMs)) return 'here';
      }
    }
    for (const u of gsSearchPages()) cands.push(u);
    const next = cands.find((u) => !gs.pagesTried.includes(u));
    if (!next) return null;
    gs.pagesTried.push(next);
    await setJob(job);
    location.href = next;
    return 'moving';
  }

  // 0.19.3: every way the handler can end leaves the run row an outcome; an
  // error thrown anywhere in it marks the run failed with the message, the
  // stack and a snapshot of the page, and ends the job (never a silent hang).
  async function handleGstinSearch(job, cur, progress) {
    try {
      await gsHandle(job, cur, progress);
    } catch (e) {
      const msg = (e && e.message) || String(e || 'unknown error');
      if (msg === 'cancelled') { await gsRunEnd(job, 'stopped', 'cancelled in the portal tab'); throw e; }
      let snap = null;
      try { snap = gsSnapshot(); } catch (_) { snap = null; }
      await gsRunEnd(job, 'failed', 'GST Keeper error in the vendor lookup: ' + msg.slice(0, 300), {
        stage: 'error', ...(snap ? gsSnapPatch(snap) : {}),
        detail: { error: msg.slice(0, 1000), stack: String((e && e.stack) || '').slice(0, 4000), gstin_index: job.gs ? job.gs.idx : null, page: location.href },
      });
      banner('Vendor GSTIN lookup failed: ' + msg.slice(0, 200) + '. The run is recorded in GST Keeper; Pull again to go on. You can close this tab.', '#dc2626');
      try { await GSTKdb.logClientSync(cur.clientId, 'gstin_search', 'failed', 'Vendor GSTIN lookup error: ' + msg.slice(0, 300) + ' [ext ' + EXT_VERSION + ']'); } catch (_) { /* diagnostic only */ }
      await clearJob();
    }
  }

  async function gsHandle(job, cur, progress) {
    const C = gsConf();
    const gs = job.gs || (job.gs = { idx: 0, ok: 0, not_found: 0, error: 0, errorsInRow: 0, saveFails: 0, relogins: 0, stopped: null });
    for (const k of ['idx', 'ok', 'not_found', 'error', 'errorsInRow', 'saveFails', 'relogins']) if (typeof gs[k] !== 'number') gs[k] = 0;
    const list = (Array.isArray(job.gstins) ? job.gstins : [])
      .map((g) => String(g || '').trim().toUpperCase()).filter((g) => C.gstinRe.test(g));
    const gstins = [...new Set(list)].slice(0, C.maxGstins);
    const counts = () => gs.ok + ' found, ' + gs.not_found + ' not found, ' + gs.error + ' failed';
    const runCounts = () => ({ found: gs.ok, not_found: gs.not_found, failed: gs.error });
    // `snap`: the page that could not be read, kept on the run row.
    const finish = async (why, color, snap) => {
      const left = Math.max(0, gstins.length - gs.idx);
      gs.stopped = why || null;
      banner('Vendor GSTIN lookup ' + (why ? 'stopped: ' + why + '. ' : 'done: ') + counts()
        + (left && why ? '; ' + left + ' not looked up (Pull again for them)' : '')
        + '. You can close this tab.', color || (why ? '#d97706' : '#16a34a'));
      try { await GSTKdb.logClientSync(cur.clientId, 'gstin_search', why ? 'failed' : 'success', 'Vendor GSTIN lookup: ' + counts() + (why ? '; stopped: ' + why : '') + ' [ext ' + EXT_VERSION + ']'); } catch (e) { /* diagnostic only */ }
      await gsRunEnd(job, why ? 'stopped' : 'done', why || null, {
        stage: why ? 'stopped' : 'done', ...(snap ? gsSnapPatch(snap) : {}),
        detail: { left, pages: gs.pagesSeen || [], served: gs.served || {}, replay_off: gs.fastOff || null },
      });
      await clearJob();
    };
    // A session that really ended: the client's usual login again (twice a run
    // at most), then on from the GSTIN not yet saved.
    const relogin = async (why) => {
      gs.relogins++;
      if (gs.relogins > C.maxRelogins) { await finish('the portal session ended again (' + why + ') after ' + C.maxRelogins + ' logins again this run', '#dc2626'); return; }
      delete gs.verify;
      if (gs.cur) { gs.cur.loads = 0; gs.cur.cleaned = true; }
      job.step = 'login';
      job.retries = 0;
      delete job.captchaWaitSince;
      await setJob(job);
      await gsRun(job, { status: 'running', stage: 'login', ...runCounts() });
      banner('The portal session ended (' + why + '). Logging in again (' + gs.relogins + ' of ' + C.maxRelogins + '); the lookups go on from vendor GSTIN '
        + (gs.idx + 1) + ' of ' + gstins.length + '…' + progress, '#f59e0b');
      location.href = 'https://services.gst.gov.in/services/login';
    };
    const save = async (row) => {
      try { await GSTKdb.saveVendorGstinLookup(row); gs.saveFails = 0; return true; }
      catch (e) { gs.saveFails++; gs.lastSaveError = (e && e.message) || 'save failed'; return false; }
    };
    if (!gstins.length) { await finish('no valid GSTIN was given to look up', '#dc2626'); return; }
    // Evidence that the session ended: the portal sent the tab to its login or error page.
    if (gsLoginPage(location.href)) { await relogin('the portal sent the tab to ' + location.pathname); return; }
    if (gs.idx >= gstins.length) { await finish(null); return; }
    if (!/(^|\.)services\.gst\.gov\.in$/.test(location.hostname)) {
      await setJob(job);
      location.href = gsWelcome();
      return;
    }
    // A failure left the session in doubt: fowelcome must still be a logged-in
    // page (Logout shown, or at least no login form and no move to the login page).
    if (gs.verify) {
      if (!/\/auth\/fowelcome/i.test(location.href)) { await setJob(job); location.href = gsWelcome(); return; }
      banner('Checking that the portal session is still logged in…' + progress);
      await gsRun(job, { status: 'running', stage: 'session_check', ...runCounts() });
      const st = await gsUntil(() => (gsSessionState() !== 'unknown' ? gsSessionState() : null), C.sessionCheckMs);
      if (st === 'out' || gsLoginPage(location.href)) { await relogin('the portal no longer shows the logged-in user'); return; }
      delete gs.verify;
      await setJob(job);
    }
    // 0.19.3: this page serves the GSTIN being retried on the public page (the logged-in one failed it).
    const fallbackHere = !!(gs.cur && gs.cur.publicTried && gsIsPublic(location.href));
    // The Search by GSTIN/UIN page.
    const onSearch = /searchtp/i.test(location.href) || (gs.pageOk && location.href === gs.pageOk) || (gs.pagesTried || []).includes(location.href);
    await gsRun(job, { status: 'running', stage: 'search_page', ...runCounts() });
    let form = await gsUntil(() => gsForm(), onSearch ? C.pageMs : 1500);
    if (!form) {
      if (gsSessionState() === 'out') { await relogin('the portal shows its login form'); return; }
      if (fallbackHere) {
        // The public page showed no form: that GSTIN is failed there; back to the logged-in page for its last try.
        gs.cur.publicFail = 'the public Search Taxpayer page showed no search form';
        gs.cur.publicSnap = gsSnapshot();
        await gsRun(job, { status: 'running', stage: 'search_page', ...runCounts(), ...gsSnapPatch(gs.cur.publicSnap) });
        await setJob(job);
        location.href = gs.pageOk || gsWelcome();
        return;
      }
      const opened = await gsOpenSearchPage(job, gs);
      if (opened === 'moving') return;
      form = opened === 'here' ? gsForm() : null;
      if (!form) {
        await finish('could not open the portal\'s Search Taxpayer page (tried ' + ((gs.pagesTried || []).map(gsShortUrl).join(', ') || 'none') + ')', '#dc2626', gsSnapshot());
        return;
      }
    }
    if (!fallbackHere) gs.pageOk = location.href;
    gs.pagesSeen = gs.pagesSeen || [];
    if (!gs.pagesSeen.includes(gsShortUrl(location.href))) gs.pagesSeen.push(gsShortUrl(location.href));
    gs.pagesTried = [];
    const fys = gsFys(job);

    while (gs.idx < gstins.length) {
      const gstin = gstins[gs.idx];
      if (!gs.cur || gs.cur.gstin !== gstin) gs.cur = { gstin, tries: 0, loads: 0, cleaned: false, paced: false };
      gs.cur.loads++;
      const where = (gs.idx + 1) + ' of ' + gstins.length;
      const onPublic = gsIsPublic(location.href);
      banner('Looking up vendor GSTIN ' + where + ' (' + gstin + ') on ' + (onPublic ? 'the public' : '') + ' Search Taxpayer: ' + counts() + '…' + progress);
      await gsRun(job, { status: 'running', stage: 'looking_up', ...runCounts() });
      if (gs.idx > 0 && !gs.cur.paced) { gs.cur.paced = true; await sleep(C.paceMs + Math.floor(Math.random() * C.paceJitterMs)); }
      await setJob(job);
      let res = null;
      let replayOff = null;
      if (gs.cur.loads > C.maxLoadsPerGstin) {
        res = { kind: 'error', reason: 'the page was loaded ' + (gs.cur.loads - 1) + ' times for this GSTIN without an answer' + (gs.cur.lastReason ? ' (last: ' + gs.cur.lastReason + ')' : ''), page: location.href, snap: gsSnapshot() };
      } else if (gs.cur.publicFail && !onPublic) {
        // Back from a public page that showed no form: the logged-in page's last try is already spent.
        res = { kind: 'error', reason: gs.cur.firstTry ? gs.cur.firstTry.reason : (gs.cur.lastReason || 'the lookup failed'), page: location.href, snap: gs.cur.publicSnap || gsSnapshot() };
      } else if (gs.fast && !gs.fastOff && !onPublic) {
        const f = await gsFastLookup(gs.fast, gstin);
        if (f.ok) res = f.kind === 'ok' ? { kind: 'ok', flow: 'replay', tp: f.tp, filingsJson: f.filings, fyTried: gs.fast.fys, tried: f.tried, page: location.href } : { kind: 'not_found', flow: 'replay', message: f.message, tried: f.tried };
        else { gs.fastOff = f.reason; replayOff = { reason: f.reason, tried: f.tried }; }
      }
      if (!res) res = await gsUiLookup(job, gs, gstin, fys, where);
      if (res.kind === 'out') { await relogin(res.reason); return; }
      if (res.kind === 'reload') { gs.cur.cleaned = true; gs.cur.loads--; await setJob(job); location.reload(); return; }
      if (res.kind === 'retry') {
        gs.cur.lastReason = res.reason;
        if (gs.cur.tries < 1) {
          gs.cur.tries++;
          gs.cur.cleaned = true;
          await setJob(job);
          banner('Vendor GSTIN ' + where + ' (' + gstin + '): ' + res.reason + '. Reloading the page and trying once more…' + progress, '#f59e0b');
          location.reload();
          return;
        }
      }
      // 0.19.3: the logged-in page failed this GSTIN after its retry: the public
      // page next, once a GSTIN (never for a CAPTCHA left untyped: the public page asks one too).
      if ((res.kind === 'retry' || res.kind === 'error') && !onPublic && !gs.cur.publicTried) {
        const snap = res.snap || gsSnapshot();
        gs.cur.publicTried = true;
        gs.cur.firstTry = { page: gsShortUrl(location.href), reason: res.reason || 'the lookup failed', snapshot: (res.snapshot || snap.text).slice(0, 3000) };
        gs.cur.tries = 0;
        gs.cur.loads = 0;
        gs.cur.cleaned = true;
        await gsRun(job, { status: 'running', stage: 'public_page', ...runCounts(), ...gsSnapPatch(snap) });
        await setJob(job);
        banner('Vendor GSTIN ' + where + ' (' + gstin + '): the logged-in Search Taxpayer page did not answer (' + res.reason + '). Trying the public Search Taxpayer page; type its CAPTCHA if it asks (GST Keeper never fills it)…' + progress, '#f59e0b');
        location.href = gsPublicPage();
        return;
      }
      if (replayOff) res.replayOff = replayOff;
      const servedBy = res.flow === 'replay' ? 'logged_in_replay' : onPublic ? 'public' : 'logged_in';
      const firstTry = gs.cur.firstTry || undefined;
      let row;
      if (res.kind === 'ok') {
        row = gsOkRow(job, cur, gstin, res);
        row.payload.served_by = servedBy;
        if (firstTry) row.payload.first_try = firstTry;
      } else if (res.kind === 'not_found') {
        row = gsRow(job, cur, gstin, 'not_found', res.message || 'no such GSTIN', null, null, {
          flow: res.flow || 'page', page: res.page || location.href, served_by: servedBy, first_try: firstTry, messages: res.msgs, replay: res.tried, replayOff: res.replayOff,
          json: res.caps && res.caps.notFound ? { url: gsShortUrl(res.caps.notFound.cap.url), status: res.caps.notFound.cap.status, body: res.caps.notFound.cap.json } : undefined,
        });
      } else {
        let reason = res.reason || 'the lookup failed';
        if (firstTry) reason = 'logged-in page ' + firstTry.page + ': ' + firstTry.reason + '; ' + (gs.cur.publicFail ? gs.cur.publicFail : 'public page ' + gsShortUrl(location.href) + ': ' + reason);
        row = gsRow(job, cur, gstin, 'error', reason, null, null, {
          flow: 'page', page: res.page || location.href, served_by: servedBy, first_try: firstTry, kind: res.kind, tries: gs.cur.tries + 1, messages: res.msgs,
          refused: res.caps ? res.caps.refused : undefined, seen: res.caps ? res.caps.seen : undefined, replayOff: res.replayOff,
          snapshot: res.snapshot || gsBodyText().slice(0, 3000),
        });
      }
      if (res.kind === 'ok' && res.flow === 'page' && !onPublic && !gs.fast && !gs.fastOff) gs.fast = gsFastFrom(res, gstin);
      const saved = await save(row);
      const curWas = gs.cur;
      const idxWas = gs.idx;
      if (row.status === 'error') { gs.error++; gs.errorsInRow++; gs.lastError = row.error; }
      else { gs[row.status]++; gs.errorsInRow = 0; }
      gs.served = gs.served || {};
      if (row.status !== 'error') gs.served[servedBy] = (gs.served[servedBy] || 0) + 1;
      gs.idx++;
      gs.cur = null;
      gs.results = (gs.results || []).concat([{ gstin, status: row.status }]).slice(-C.maxGstins);
      await setJob(job);
      const snap = row.status === 'error' ? (res.snap || gsSnapshot()) : null;
      await gsRun(job, { status: 'running', stage: 'looking_up', ...runCounts(), ...(snap ? gsSnapPatch(snap) : {}) });
      if (!saved && gs.saveFails >= 2) { await finish('GST Keeper did not take the lookups (' + gs.lastSaveError + ')', '#dc2626'); return; }
      // 0.19.3: the first GSTIN failed on every page there is (the logged-in
      // page and the public one): stop now with the pages named and the
      // snapshot kept, rather than spend 45 s a page on each of the others.
      const everyPage = row.status === 'error' && res.kind !== 'captcha_timeout' && (onPublic || curWas.publicTried);
      if (everyPage && idxWas === 0 && gstins.length > 1) {
        const pages = [firstTry ? firstTry.page : null, curWas.publicFail ? gsShortUrl(gsPublicPage()) + ' (no search form)' : gsShortUrl(location.href)].filter((x, i, a) => x && a.indexOf(x) === i);
        await finish('the first vendor GSTIN (' + gstin + ') could not be looked up on any page (' + pages.join(', ') + '): ' + row.error
          + '. Stopped early so the other ' + (gstins.length - 1) + ' are not tried at ' + Math.round(C.lookupMs / 1000) + ' s a page; the page snapshot is on the run', '#dc2626', snap);
        return;
      }
      if (gs.errorsInRow >= C.maxFailsInRow) { await finish(C.maxFailsInRow + ' lookups failed in a row (last: ' + (row.error || 'error') + ')', '#dc2626', snap); return; }
      // A failure (not a CAPTCHA left untyped) with no sign of the session on
      // this page: look at fowelcome before going on; never stop for it.
      if (row.status === 'error' && res.kind !== 'captcha_timeout' && gs.idx < gstins.length) {
        const st = gsSessionState();
        if (st === 'out') { await relogin('the portal shows its login form'); return; }
        if (st === 'unknown') { gs.verify = true; await setJob(job); location.href = gsWelcome(); return; }
      }
      // 0.19.3: after a GSTIN the public page served (or failed) in place of the
      // logged-in page: back to the logged-in page for the next, unless the public
      // page has served the last two the logged-in page failed (then it stays).
      if (onPublic && curWas.publicTried && gs.idx < gstins.length) {
        gs.publicWins = row.status === 'error' ? 0 : (gs.publicWins || 0) + 1;
        if (gs.publicWins >= 2) { gs.pageOk = location.href; await setJob(job); }
        else if (gs.pageOk && gs.pageOk !== location.href) { await setJob(job); location.href = gs.pageOk; return; }
      }
      // The page itself may have moved on (a result page): back to the search form.
      if (gs.idx < gstins.length && !(await gsUntil(() => gsForm(), 5000))) {
        await setJob(job);
        location.href = gs.pageOk || gsWelcome();
        return;
      }
    }
    await finish(null);
  }

  // ── 0.19.6: e-invoice status of vendor GSTINs on the IRP (mode einvoice_status) ──
  // For each GSTIN of job.gstins, the IRP's public "Search > e-Invoice Status of
  // Taxpayer" (https://einvoice1.gst.gov.in, before any login) is asked whether
  // the taxpayer is enabled for e-invoicing, the way a person asks it: the
  // GSTIN typed into the page's box, the CAPTCHA left to the firm's own CAPTCHA
  // extension or a person, then Go. One vendor_einvoice_lookups row per GSTIN
  // (ok / not_found / error), source 'irp_einvoice_status'.
  //  - No GST portal login: services.gst.gov.in is never opened by this mode,
  //    and nothing is recorded on the client (no password issue, no sync log).
  //  - The CAPTCHA is never filled, read or solved here. GST Keeper types only
  //    the GSTIN and waits up to 120 s for the CAPTCHA box to hold a value
  //    (shown in the tab's banner); nobody filling it in time stops the run:
  //    "CAPTCHA not filled on the IRP search within 120 s".
  //  - One GSTIN a page load (a fresh CAPTCHA each time), 3 to 4 s apart.
  //  - A page it cannot read (no search form, or an answer it does not know)
  //    ends the run with the page's address and a snapshot on the run row, so
  //    the selectors can be fixed from it (as gstin_search 0.19.3 does).
  // NOT CONFIRMED LIVE (29 Nov 2026, the IRP was not reachable from where this
  // was written): the menu wording, the page address /Others/EinvEnabled, the
  // form's fields and button, the result's labels and the "not found" and
  // CAPTCHA wording are all guesses, read tolerantly by label text; each row's
  // payload keeps the label / value pairs the page showed. An error the IRP
  // shows in a native alert() box is not seen here (the tab waits on it).
  // Everything here is new and used only by this mode: no other job reaches it.
  // Functions, not consts: the dispatcher above runs before a const declared
  // down here is initialised (see the note at the top of this file).
  function eisConf() {
    return {
      home: 'https://einvoice1.gst.gov.in/',                    // not confirmed live
      statusPage: 'https://einvoice1.gst.gov.in/Others/EinvEnabled', // not confirmed live
      paceMs: 3000,          // between two GSTINs, plus up to paceJitterMs
      paceJitterMs: 1000,
      maxGstins: 500,
      maxFailsInRow: 5,
      captchaMs: 120000,     // the CAPTCHA box to hold a value (never filled here)
      captchaSteadyMs: 1500, // the value unchanged this long before Go (a person typing)
      lookupMs: 30000,       // an answer after Go, on the same page
      resultMs: 10000,       // an answer on the page loaded after Go
      pageMs: 20000,         // the search form on its page
      maxLoadsPerGstin: 4,
      maxCaptchaRefused: 3,
      pollMs: 300,
      gstinRe: /^[0-9]{2}[0-9A-Z]{13}$/,
      uuidRe: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    };
  }
  function eisOnIrp() { return /(^|\.)einvoice1\.gst\.gov\.in$/i.test(String(location.hostname || '')); }
  function eisShortUrl(u) { return String(u || '').replace(/^https:\/\/einvoice1\.gst\.gov\.in/i, ''); }

  // The run ledger (vendor_lookup_runs, kind 'einvoice_status'): the same columns as gstin_search's.
  async function eisRun(job, patch) {
    if (!job || !job.vendorRunId) return;
    try { await GSTKdb.updateVendorLookupRun(job.vendorRunId, { ...patch, heartbeat_at: new Date().toISOString() }); } catch (e) { /* a record only */ }
  }
  async function eisRunEnd(job, status, reason, extra) {
    if (!job || !job.vendorRunId || job.eisRunEnded) return;
    job.eisRunEnded = true;
    const s = job.eis || {};
    await eisRun(job, {
      status, stop_reason: reason || null, finished_at: new Date().toISOString(),
      found: s.ok || 0, not_found: s.not_found || 0, failed: s.error || 0, ...(extra || {}),
    });
  }
  function eisSnapshot() {
    const text = gsBodyText().slice(0, 20000);
    let html = '';
    try {
      const f = eisForm();
      const areas = [f && f.input && f.input.closest ? f.input.closest('form') : null, $('form'), $('main'), $('.container'), $('#content')].filter(Boolean);
      const uniq = areas.filter((x, i) => areas.indexOf(x) === i && !areas.slice(0, i).some((y) => y.contains && y.contains(x)));
      html = uniq.map((e) => String(e.outerHTML || '')).filter(Boolean).join('\n').slice(0, 20000);
      if (!html && document.body) html = String(document.body.outerHTML || '').slice(0, 20000);
    } catch (e) { /* the text alone */ }
    return { url: location.href, text, html };
  }

  // The search form (not confirmed live): the GSTIN box (label / placeholder /
  // name / id naming GSTIN), the CAPTCHA box (/captcha/i) and the Go / Search /
  // Submit button, preferably in the GSTIN box's own form.
  function eisForm() {
    const boxes = $$('input').filter((i) => gsVisible(i) && !/^(hidden|checkbox|radio|submit|button|password|image|file)$/i.test(String(i.type || 'text')));
    const labelOf = (i) => {
      let t = '';
      try {
        if (i.id) { const l = $$('label').find((x) => x.getAttribute('for') === i.id); if (l) t += ' ' + (l.textContent || ''); }
        const own = i.closest ? i.closest('label') : null;
        if (own) t += ' ' + (own.textContent || '');
      } catch (e) { /* attributes alone */ }
      return t;
    };
    // The words just before the box too: the live page's "GSTIN:* :" sits in its own cell beside the box.
    const before = (i) => {
      try {
        for (let e = i, k = 0; e && k < 3; e = e.parentElement, k += 1) {
          const prev = e.previousElementSibling;
          if (prev && !(prev.querySelector && prev.querySelector('input'))) { const t = oneLine(prev.textContent || ''); if (t && t.length <= 40) return ' ' + t; }
        }
      } catch (e) { /* none */ }
      return '';
    };
    const named = (i) => gsAttrs(i) + ' ' + labelOf(i) + before(i);
    const input = boxes.find((i) => /gstin/i.test(named(i)) && !/captcha/i.test(named(i)));
    if (!input) return null;
    const form = input.closest ? input.closest('form') : null;
    // The CAPTCHA box by its own words, else (the live box may carry none) the one text box after the GSTIN box in its form.
    const others = boxes.filter((i) => i !== input && (!form || form.contains(i)));
    const captcha = boxes.find((i) => i !== input && /captcha/i.test(named(i)))
      || (form && others.length === 1 && boxes.indexOf(others[0]) > boxes.indexOf(input) ? others[0] : null);
    const words = (b) => oneLine(b.tagName === 'BUTTON' || b.tagName === 'A' ? (b.textContent || '') : (b.value || b.textContent || ''));
    const isBtn = (b) => gsVisible(b) && (b.tagName === 'BUTTON' || (b.tagName === 'INPUT' && /^(submit|button)$/i.test(String(b.type || ''))));
    const good = (b) => /\b(go|search|submit)\b/i.test(words(b)) && !/log\s*(in|out)|sign\s*(in|out)|reset|clear|refresh|cancel/i.test(words(b));
    const all = [...$$('button'), ...$$('input')].filter(isBtn);
    const btn = all.find((b) => good(b) && form && form.contains(b)) || all.find(good) || null;
    return btn ? { input, captcha, btn } : null;
  }
  // The menu's own link to the page (not confirmed live).
  function eisMenuLink() {
    return $$('a').find((a) => /e-?\s*invoice\s+status\s+of\s+taxpayer|status\s+of\s+taxpayer/i.test(oneLine(a.textContent || ''))) || null;
  }
  function eisHref(a) {
    const raw = String((a && a.getAttribute && a.getAttribute('href')) || '').trim();
    if (!raw || raw === '#' || /^javascript:/i.test(raw)) return null;
    try { const u = new URL(a.href || raw, location.href); return /(^|\.)gst\.gov\.in$/i.test(u.hostname) ? u.href : null; } catch (e) { return null; }
  }

  // ── Reading the answer (not confirmed live) ──
  // Every label / value pair the page shows: two-cell table rows, a header row
  // over one data row, dt / dd, and a short label (label, strong, b, th, dt,
  // span) followed by its value. The banner and the search form's own field
  // labels are left out.
  function eisPairs() {
    const pairs = [];
    const seen = new Set();
    const add = (l, v) => {
      l = oneLine(l).replace(/\s*:\s*$/, '');
      v = oneLine(v).replace(/^:\s*/, '');
      if (!l || !v || l.length > 80 || v.length > 400 || l === v) return;
      const k = l + '\u0001' + v;
      if (seen.has(k)) return;
      seen.add(k);
      pairs.push({ label: l, value: v });
    };
    const skip = (e) => !!(e.closest && (e.closest('#gstk-banner') || e.closest('nav') || e.closest('.navbar') || e.closest('header') || e.closest('footer')));
    const holdsInput = (e) => !!(e && e.querySelector && (e.querySelector('input') || e.querySelector('select') || e.querySelector('button')));
    for (const tr of $$('tr')) {
      if (skip(tr)) continue;
      const cells = Array.from(tr.children).filter((c) => /^(TD|TH)$/.test(c.tagName));
      if (cells.length === 2 && !holdsInput(tr)) add(cells[0].textContent, cells[1].textContent);
    }
    for (const t of $$('table')) {
      if (skip(t)) continue;
      const rows = Array.from(t.querySelectorAll('tr'));
      if (rows.length < 2) continue;
      // The header row: all TH, or (as on the live IRP, 30 Nov 2026: a "GSTIN Details" title
      // row, then GSTIN | Trade Name | Type | Status, then the data row) a row naming GSTIN or Status.
      const cellsOf = (r) => Array.from(r.children).filter((c) => /^(TD|TH)$/.test(c.tagName));
      const hi = rows.slice(0, 3).findIndex((r) => {
        const c = cellsOf(r);
        return c.length >= 3 && (c.every((x) => x.tagName === 'TH') || c.some((x) => /^\s*(gstin|status)\s*:?\s*$/i.test(oneLine(x.textContent))));
      });
      if (hi < 0) continue;
      const head = cellsOf(rows[hi]);
      for (const r of rows.slice(hi + 1, hi + 3)) {
        const cells = Array.from(r.children).filter((c) => /^(TD|TH)$/.test(c.tagName));
        if (cells.length !== head.length || holdsInput(r)) continue;
        head.forEach((hc, i) => add(hc.textContent, cells[i].textContent));
      }
    }
    for (const dt of $$('dt')) {
      if (skip(dt)) continue;
      const dd = dt.nextElementSibling;
      if (dd && dd.tagName === 'DD') add(dt.textContent, dd.textContent);
    }
    for (const el of $$('label, strong, b, span, th, p')) {
      if (skip(el) || holdsInput(el)) continue;
      const l = oneLine(el.textContent);
      if (!l || l.length > 80) continue;
      const nx = el.nextElementSibling;
      if (nx && !holdsInput(nx) && !/^(INPUT|SELECT|BUTTON|TEXTAREA)$/.test(nx.tagName)) { add(l, nx.textContent); continue; }
      const par = el.parentElement;
      if (par && !holdsInput(par) && par.children.length <= 3) {
        const rest = oneLine(par.textContent).slice(oneLine(par.textContent).indexOf(l) + l.length);
        if (/^\s*:/.test(rest) || (/:\s*$/.test(l) && rest)) add(l, rest);
      }
    }
    return pairs.slice(0, 80);
  }
  // Yes / No and their kin to true / false; anything else null.
  function eisYesNo(v) {
    const s = oneLine(v).toLowerCase();
    if (/^(no|n|not\s+enabled|disabled|not\s+applicable|not\s+eligible|inactive|false)\b/.test(s)) return false;
    if (/^(yes|y|enabled|active|applicable|eligible|true)\b/.test(s)) return true;
    return null;
  }
  // A date in the value (dd/mm/yyyy, dd-mm-yyyy, dd.mm.yyyy, yyyy-mm-dd, dd-Mon-yyyy, dd Mon yyyy) to ISO.
  function eisDate(v) {
    const s = String(v == null ? '' : v);
    let m = s.match(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/);
    if (m) return gsDate(m[1] + '/' + m[2] + '/' + m[3]);
    if ((m = s.match(/\b(\d{4})-(\d{2})-(\d{2})\b/))) return gsDate(m[0]);
    if ((m = s.match(/\b(\d{1,2})[\s/-]+([A-Za-z]{3})[A-Za-z]*[\s/,-]+(\d{4})\b/))) {
      const mo = MONTH_ABBR[m[2].toUpperCase()];
      if (mo) return gsDate(m[1] + '/' + mo + '/' + m[3]);
    }
    return null;
  }
  function eisNfRe() {
    return /invalid\s+gstin|gstin\s*(\/\s*uin)?.{0,40}\b(is\s+)?(invalid|not\s+found|does\s+not\s+exist|not\s+registered|not\s+available)|not\s+a\s+valid\s+gstin|no\s+(such\s+)?(record|data|details?|taxpayer)s?\s+(is\s+|are\s+)?(found|available)|records?\s+not\s+found/i;
  }
  function eisCaptchaBadRe() {
    return /(invalid|incorrect|wrong|mismatch(ed)?)\s+(the\s+)?captcha|captcha\s+(code\s+)?(is\s+)?(invalid|incorrect|wrong|not\s+(valid|match(ed)?)|mismatch(ed)?|expired)|enter\s+(the\s+)?(valid|correct)\s+captcha/i;
  }
  function eisMessages() {
    return $$(gsMsgSel() + ', .alert, .validation-summary-errors, .field-validation-error, .text-warning')
      .filter((e) => gsVisible(e) && !(e.closest && e.closest('#gstk-banner')))
      .map((e) => oneLine(e.textContent).slice(0, 300)).filter(Boolean);
  }
  // What the page says about one GSTIN: { kind: 'ok' | 'not_found' | 'captcha' | null, ... }.
  function eisRead(gstin) {
    const pairs = eisPairs();
    const msgs = eisMessages();
    const out = { pairs, msgs, enabled: null, enabled_on: null, status_text: null, legal_name: null, exemption_note: null, sentence: null, taxpayer_type: null, aato: [] };
    const capMsg = msgs.find((m) => eisCaptchaBadRe().test(m));
    const nfMsg = msgs.find((m) => eisNfRe().test(m) && !eisCaptchaBadRe().test(m));
    const enRx = /e\s*-?\s*invoic(e|ing)|enabl|applicab|eligib|^status$/i;
    for (const p of pairs) {
      if (out.enabled !== null) break;
      if (!enRx.test(p.label) || /gstin\b.*status|registration|taxpayer\s+status|reg(n|d)?\.?\s*status/i.test(p.label)) continue;
      let yn = eisYesNo(p.value);
      // The live IRP's Status column (30 Nov 2026): "This Taxpayer is NOT ENABLED for E-Invoice" / "... is ENABLED ...".
      if (yn === null && /\benabled\b/i.test(p.value) && p.value.length <= 300) {
        if (/\bnot\s+(been\s+)?enabled\b|\bdisabled\b/i.test(p.value)) yn = false;
        else if (/\b(is|has\s+been|been|was)\s+enabled\b/i.test(p.value)) yn = true;
      }
      if (yn !== null) {
        out.enabled = yn;
        out.status_text = (/^status$/i.test(p.label) ? p.value : p.label + ': ' + p.value).slice(0, 500);
        if (yn && !out.enabled_on) out.enabled_on = eisDate(p.value);
      }
    }
    // The taxpayer type the IRP shows beside the status (Regular, SEZ Unit, ...), kept in the payload.
    const ty = pairs.find((p) => /^(taxpayer\s+)?type$/i.test(p.label));
    if (ty) out.taxpayer_type = ty.value.slice(0, 100);
    // The IRP's own "Notified AATO with dates" table, kept so a new notification shows.
    out.aato = eisAatoTable();
    for (const p of pairs) {
      if (out.enabled_on) break;
      if (/enabl|effective|from|w\.?\s*e\.?\s*f|since|date/i.test(p.label) && !/cancel|registration|filing|request|generat/i.test(p.label)) {
        const d = eisDate(p.value);
        if (d) out.enabled_on = d;
      }
    }
    const nm = pairs.find((p) => /legal\s*name/i.test(p.label)) || pairs.find((p) => /trade\s*name|name\s+of\s+(the\s+)?(taxpayer|business)|^(taxpayer\s+)?name$/i.test(p.label));
    if (nm) out.legal_name = nm.value.slice(0, 300);
    const text = gsBodyText();
    const ex = pairs.filter((p) => /exempt|declaration/i.test(p.label + ' ' + p.value)).map((p) => p.label + ': ' + p.value);
    const sentences = eisSentences();
    for (const s of sentences) if (/exempt/i.test(s) && s.length <= 400 && s.toUpperCase().includes(gstin) && !ex.some((x) => x.includes(s))) ex.push(s);
    if (ex.length) out.exemption_note = ex.join(' | ').slice(0, 2000);
    // A sentence naming this GSTIN ("GSTIN … is enabled for e-invoicing from …").
    if (out.enabled === null) {
      const s = sentences.find((x) => x.toUpperCase().includes(gstin) && /e\s*-?\s*invoic|enabl/i.test(x) && x.length <= 400);
      if (s) {
        if (/\bnot\s+(been\s+)?(enabled|eligible|applicable|required)|\bdisabled\b/i.test(s)) out.enabled = false;
        else if (/\b(is|has\s+been|been|are|was)\s+enabled\b|\benabled\s+(for|from|w\.?e\.?f)|\beligible\s+(for|to)\b/i.test(s)) out.enabled = true;
        if (out.enabled !== null) { out.sentence = s; out.status_text = s.slice(0, 500); if (!out.enabled_on) out.enabled_on = eisDate(s); }
      }
    }
    if (out.enabled === false) out.enabled_on = null;
    if (capMsg) return { ...out, kind: 'captcha', message: capMsg };
    if (out.enabled !== null) return { ...out, kind: 'ok' };
    if (nfMsg) return { ...out, kind: 'not_found', message: nfMsg };
    const nfText = sentences.find((x) => eisNfRe().test(x) && x.length <= 300);
    if (nfText && (pairs.length || msgs.length || text.toUpperCase().includes(gstin))) return { ...out, kind: 'not_found', message: nfText };
    return { ...out, kind: null };
  }
  // The rows of the IRP's "Notified AATO with dates" table: [{ aato, date }] (the date as shown, or OPTIONAL).
  function eisAatoTable() {
    for (const t of $$('table')) {
      if (!/aato/i.test(oneLine(t.textContent).slice(0, 200))) continue;
      const out = [];
      for (const r of Array.from(t.querySelectorAll('tr'))) {
        const c = Array.from(r.children).filter((x) => /^(TD|TH)$/.test(x.tagName)).map((x) => oneLine(x.textContent));
        if (c.length === 2 && /\bcr\b|crore/i.test(c[0])) out.push({ aato: c[0].slice(0, 60), date: c[1].slice(0, 30) });
      }
      if (out.length) return out.slice(0, 20);
    }
    return [];
  }
  // The page's short texts, element by element (textContent runs block
  // elements together), each split into sentences, shortest first.
  function eisSentences() {
    const out = [];
    for (const e of $$('p, div, span, td, li, label, strong, b, h1, h2, h3, h4, h5, h6, font, small')) {
      if (e.closest && (e.closest('#gstk-banner') || e.closest('script') || e.closest('style'))) continue;
      const t = oneLine(e.textContent);
      if (t.length < 3 || t.length > 600) continue;
      for (const x of t.split(/(?<=[.!])\s+/)) { const y = oneLine(x); if (y && !out.includes(y)) out.push(y); }
    }
    return out.sort((a, b) => a.length - b.length);
  }
  function eisType(input, gstin) {
    try { input.focus(); } catch (e) { /* noop */ }
    input.value = gstin;
    for (const t of ['input', 'change', 'keyup', 'blur']) input.dispatchEvent(new Event(t, { bubbles: true }));
  }
  // The row of vendor_einvoice_lookups (background.js keeps only its columns).
  function eisRow(job, cur, gstin, status, error, r, extra) {
    const C = eisConf();
    const row = {
      gstin, status, error: error || null, extension_version: EXT_VERSION,
      looked_up_by: typeof job.actorId === 'string' && C.uuidRe.test(job.actorId) ? job.actorId : null,
      via_client_id: cur && typeof cur.clientId === 'string' && C.uuidRe.test(cur.clientId) ? cur.clientId : null,
      enabled: r && typeof r.enabled === 'boolean' ? r.enabled : null,
      enabled_on: (r && r.enabled_on) || null,
      status_text: (r && r.status_text) || null,
      legal_name: (r && r.legal_name) || null,
      exemption_note: (r && r.exemption_note) || null,
      payload: {
        page: location.href, read: r ? { pairs: r.pairs, messages: r.msgs, sentence: r.sentence || undefined } : undefined,
        taxpayer_type: (r && r.taxpayer_type) || undefined,
        aato_table: r && r.aato && r.aato.length ? r.aato : undefined,
        not_confirmed_live: true, ...(extra || {}),
      },
    };
    if (job.vendorRunId) row.run_id = job.vendorRunId;
    return row;
  }

  async function handleEinvoiceStatus(job, cur, progress) {
    try {
      await eisHandle(job, cur, progress);
    } catch (e) {
      const msg = (e && e.message) || String(e || 'unknown error');
      if (msg === 'cancelled') { await eisRunEnd(job, 'stopped', 'cancelled in the IRP tab'); throw e; }
      let snap = null;
      try { snap = eisSnapshot(); } catch (_) { snap = null; }
      await eisRunEnd(job, 'failed', 'GST Keeper error in the IRP e-invoice status lookup: ' + msg.slice(0, 300), {
        stage: 'error', ...(snap ? gsSnapPatch(snap) : {}),
        detail: { error: msg.slice(0, 1000), stack: String((e && e.stack) || '').slice(0, 4000), gstin_index: job.eis ? job.eis.idx : null, page: location.href },
      });
      banner('Vendor e-invoice status lookup failed: ' + msg.slice(0, 200) + '. The run is recorded in GST Keeper; Pull again to go on. You can close this tab.', '#dc2626');
      await clearJob();
    }
  }

  async function eisHandle(job, cur, progress) {
    const C = eisConf();
    const s = job.eis || (job.eis = { idx: 0, ok: 0, not_found: 0, error: 0, errorsInRow: 0, saveFails: 0, pagesTried: [] });
    for (const k of ['idx', 'ok', 'not_found', 'error', 'errorsInRow', 'saveFails']) if (typeof s[k] !== 'number') s[k] = 0;
    if (!Array.isArray(s.pagesTried)) s.pagesTried = [];
    const list = (Array.isArray(job.gstins) ? job.gstins : []).map((g) => String(g || '').trim().toUpperCase()).filter((g) => C.gstinRe.test(g));
    const gstins = [...new Set(list)].slice(0, C.maxGstins);
    const counts = () => s.ok + ' found, ' + s.not_found + ' not found, ' + s.error + ' failed';
    const runCounts = () => ({ found: s.ok, not_found: s.not_found, failed: s.error });
    const finish = async (why, color, snap) => {
      const left = Math.max(0, gstins.length - s.idx);
      banner('Vendor e-invoice status ' + (why ? 'stopped: ' + why + '. ' : 'done: ') + counts()
        + (left && why ? '; ' + left + ' not looked up (Pull again for them)' : '')
        + '. You can close this tab.', color || (why ? '#d97706' : '#16a34a'));
      await eisRunEnd(job, why ? 'stopped' : 'done', why || null, {
        stage: why ? 'stopped' : 'done', ...(snap ? gsSnapPatch(snap) : {}),
        detail: { left, page_ok: s.pageOk || null, pages_tried: s.pagesTried.map(eisShortUrl) },
      });
      await clearJob();
    };
    const go = async (href) => { await setJob(job); location.href = href; };
    if (!gstins.length) { await finish('no valid GSTIN was given to look up', '#dc2626'); return; }
    if (s.idx >= gstins.length) { await finish(null); return; }
    // Only the IRP: never the GST portal's login (this mode needs none).
    if (!eisOnIrp()) { await go(s.pageOk || C.home); return; }

    // The e-Invoice Status of Taxpayer page.
    await eisRun(job, { status: 'running', stage: 'irp_search_page', ...runCounts() });
    const onPage = !!s.pageOk && location.href === s.pageOk || s.pagesTried.includes(location.href) || /einvenabled|status/i.test(location.pathname);
    let form = await gsUntil(() => eisForm(), onPage ? C.pageMs : 1500);
    if (!form) {
      const link = await gsUntil(() => eisMenuLink(), 5000);
      const h = link ? eisHref(link) : null;
      if (h && !s.pagesTried.includes(h)) { s.pagesTried.push(h); banner('Opening the IRP\'s e-Invoice Status of Taxpayer page…' + progress); await go(h); return; }
      if (link && !h && !s.menuClicked) {
        s.menuClicked = true;
        await setJob(job);
        try { link.click(); } catch (e) { /* the address below */ }
        form = await gsUntil(() => eisForm(), C.pageMs);
      }
      if (!form) {
        if (!s.pagesTried.includes(C.statusPage)) { s.pagesTried.push(C.statusPage); banner('Opening the IRP\'s e-Invoice Status of Taxpayer page…' + progress); await go(C.statusPage); return; }
        await finish('could not find the e-Invoice Status of Taxpayer search on the IRP (tried ' + (s.pagesTried.map(eisShortUrl).join(', ') || 'none')
          + '); the page snapshot is on the run', '#dc2626', eisSnapshot());
        return;
      }
    }
    s.pageOk = location.href.split('#')[0];

    const gstin = gstins[s.idx];
    if (!s.cur || s.cur.gstin !== gstin) s.cur = { gstin, loads: 0, tries: 0, captchaRefused: 0, submitted: false, lastCaptcha: null };
    const c = s.cur;
    c.loads++;
    const where = (s.idx + 1) + ' of ' + gstins.length;
    let res = null;
    if (c.loads > C.maxLoadsPerGstin) {
      res = { kind: 'error', reason: 'the IRP page was loaded ' + (c.loads - 1) + ' times for this GSTIN without an answer' + (c.lastReason ? ' (last: ' + c.lastReason + ')' : '') };
    }
    // The page loaded after Go: its answer.
    if (!res && c.submitted) {
      banner('Reading the IRP\'s answer for vendor GSTIN ' + where + ' (' + gstin + ')…' + progress);
      const r = await gsUntil(() => { const x = eisRead(gstin); return x.kind ? x : null; }, C.resultMs);
      res = r || { kind: 'unread', read: eisRead(gstin) };
      if (res.kind === 'captcha' || res.kind === 'unread') c.submitted = false;
    }
    // Type the GSTIN, wait for the CAPTCHA, Go; then the answer on this page
    // (or on the next one, when Go sends the form).
    while (!res || res.kind === 'captcha' || res.kind === 'unread') {
      if (res && res.kind === 'captcha') {
        c.captchaRefused++;
        if (c.captchaRefused >= C.maxCaptchaRefused) { res = { kind: 'error', reason: 'the IRP refused the CAPTCHA ' + c.captchaRefused + ' times (' + res.message + ')', read: res }; break; }
        banner('The IRP refused the CAPTCHA (' + res.message + '). Type it again on the page (vendor GSTIN ' + where + '); GST Keeper never fills it.' + progress, '#f59e0b');
      } else if (res && res.kind === 'unread') {
        c.lastReason = 'no answer the extension could read';
        if (c.tries >= 1) break;
        c.tries++;
        await eisRun(job, { status: 'running', stage: 'looking_up', ...runCounts() });
        await go(s.pageOk);
        return;
      }
      res = null;
      const f = eisForm() || form;
      banner('Checking e-invoice status of vendor GSTIN ' + where + ' (' + gstin + ') on the IRP: ' + counts() + '…' + progress);
      await eisRun(job, { status: 'running', stage: 'looking_up', ...runCounts() });
      eisType(f.input, gstin);
      let capVal = '';
      if (f.captcha) {
        let waited = 0, steady = 0, last = null, asked = false;
        for (let n = 0; ; n++) {
          const box = (eisForm() || f).captcha || f.captcha;
          const v = String((box && box.value) || '').trim();
          const fresh = v.length >= 4 && v !== c.lastCaptcha;
          steady = fresh && v === last ? steady + C.pollMs : 0;
          last = v;
          if (fresh && steady >= C.captchaSteadyMs) { capVal = v; break; }
          if (!asked) {
            asked = true;
            banner('Fill the CAPTCHA on the IRP page to continue (vendor GSTIN ' + where + ', ' + gstin + '; up to ' + Math.round(C.captchaMs / 1000)
              + ' s). GST Keeper never fills it: the firm\'s CAPTCHA extension or a person does.' + progress, '#f59e0b');
            await eisRun(job, { status: 'running', stage: 'captcha_wait', ...runCounts() });
          }
          if (n > 0 && n % 100 === 0) await eisRun(job, { status: 'running', stage: 'captcha_wait', ...runCounts() });
          if ((eisForm() || f).input.value !== gstin) eisType((eisForm() || f).input, gstin);
          waited += C.pollMs;
          if (waited >= C.captchaMs) {
            const snap = eisSnapshot();
            await finish('CAPTCHA not filled on the IRP search within ' + Math.round(C.captchaMs / 1000) + ' s', '#dc2626', snap);
            return;
          }
          await sleep(C.pollMs);
        }
      }
      if (s.idx > 0 && !c.paced) { c.paced = true; await sleep(C.paceMs + Math.floor(Math.random() * C.paceJitterMs)); }
      c.lastCaptcha = capVal || null;
      c.submitted = true;
      c.pressedAt = Date.now();
      const pre = eisMessages();
      await setJob(job);
      try { f.btn.click(); } catch (e) { /* the wait below decides */ }
      let r = null;
      for (let waited = 0, n = 0; waited < C.lookupMs; waited += C.pollMs, n++) {
        await sleep(C.pollMs);
        const x = eisRead(gstin);
        if (x.kind === 'captcha' && pre.includes(x.message)) continue;
        if (x.kind === 'not_found' && pre.includes(x.message)) continue;
        if (x.kind) { r = x; break; }
        if (n > 0 && n % 100 === 0) await eisRun(job, { status: 'running', stage: 'looking_up', ...runCounts() });
      }
      res = r || { kind: 'unread', read: eisRead(gstin) };
      if (res.kind === 'captcha' || res.kind === 'unread') c.submitted = false;
    }

    // One row for this GSTIN.
    const extra = { flow: 'irp_page', served_by: 'irp_public', loads: c.loads, tries: c.tries + 1, captcha_refused: c.captchaRefused || 0 };
    let row;
    let unreadable = false;
    if (res.kind === 'ok') row = eisRow(job, cur, gstin, 'ok', null, res, extra);
    else if (res.kind === 'not_found') row = eisRow(job, cur, gstin, 'not_found', res.message || 'the IRP has no such GSTIN', res, extra);
    else {
      unreadable = res.kind === 'unread';
      const reason = unreadable ? 'the IRP\'s answer could not be read (no e-invoice status, "not found" or CAPTCHA message found on the page, tried ' + (c.tries + 1) + ' times)' : (res.reason || 'the lookup failed');
      row = eisRow(job, cur, gstin, 'error', reason, res.read || null, { ...extra, snapshot: gsBodyText().slice(0, 3000) });
    }
    let saved = true;
    try { await GSTKdb.saveVendorEinvoiceLookup(row); s.saveFails = 0; }
    catch (e) { saved = false; s.saveFails++; s.lastSaveError = (e && e.message) || 'save failed'; }
    if (row.status === 'error') { s.error++; s.errorsInRow++; }
    else { s[row.status]++; s.errorsInRow = 0; }
    s.idx++;
    s.cur = null;
    await setJob(job);
    const snap = row.status === 'error' ? eisSnapshot() : null;
    await eisRun(job, { status: 'running', stage: 'looking_up', ...runCounts(), ...(snap ? gsSnapPatch(snap) : {}) });
    if (!saved && s.saveFails >= 2) { await finish('GST Keeper did not take the lookups (' + s.lastSaveError + ')', '#dc2626'); return; }
    if (unreadable) {
      await finish('the IRP page\'s answer for ' + gstin + ' could not be read (' + eisShortUrl(location.href) + '); the page snapshot is on the run', '#dc2626', snap);
      return;
    }
    if (s.errorsInRow >= C.maxFailsInRow) { await finish(C.maxFailsInRow + ' lookups failed in a row (last: ' + row.error + ')', '#dc2626', snap); return; }
    if (s.idx >= gstins.length) { await finish(null); return; }
    // The next GSTIN on a fresh page (a fresh CAPTCHA), after a polite pause.
    banner('Vendor GSTIN ' + where + ' done: ' + counts() + '. Next in a few seconds…' + progress);
    await sleep(C.paceMs + Math.floor(Math.random() * C.paceJitterMs));
    if (s.cur === null) s.cur = { gstin: gstins[s.idx], loads: 0, tries: 0, captchaRefused: 0, submitted: false, lastCaptcha: null, paced: true };
    await go(s.pageOk);
  }

  // ── IMS, TDS / TCS credit received, Liability Register Part II, blocked
  //    credit (modes ims_pull, tdstcs_pull, liability2_pull, blockedcredit_pull;
  //    one step, newportal) ─────────────────────────────────────────────────
  // NOT confirmed live (26 Dec 2026): written from the portal's public user
  // manuals, without a login. So nothing here guesses an API address: the
  // extension opens each page by the portal's own menu words (Services >
  // Returns > Invoice Management System (IMS) Dashboard; Services > Returns >
  // TDS and TCS credit received; Services > Ledgers > Electronic Liability
  // Register > Part-II; Services > Ledgers > Electronic Credit Ledger > Blocked
  // Credit Balance), lets the page load its own data, and reads the JSON the
  // page got (inject.js, '__gstkNP') with the table on screen as the second
  // source. A page it does not understand is a failure that says what it saw,
  // never "nothing there".
  // READ ONLY: every press goes through npPress, which refuses any control that
  // could accept, reject, save, reset, generate, submit, sign or file.
  // Function declarations only (test 13).
  function npKinds() {
    return {
      ims_pull: {
        rt: 'IMS', label: 'Invoice Management System (IMS)', period: 'now',
        menu: /^(invoice\s+management\s+system|ims\b)/i,
        tabs: [/^all\s+other\s+itc/i, /^(inward\s+supplies\s+from\s+)?isd\b|^inward\s+supplies\s+from\s+isd/i, /^import\s+of\s+goods/i],
        cats: [
          ['b2ba', /b2b.*invoices?.*amend|amend.*b2b.*invoices?/i], ['dna', /debit\s+notes?.*amend|amend.*debit\s+notes?/i],
          ['cna', /credit\s+notes?.*amend|amend.*credit\s+notes?/i], ['ecoa', /(eco|9\s*\(5\)).*amend|amend.*(eco|9\s*\(5\))/i],
          ['isda', /isd.*amend|amend.*isd/i], ['impga', /(impga|bill\s+of\s+entry|import).*amend|impga/i],
          ['b2b', /b2b.*invoices?/i], ['dn', /debit\s+notes?/i], ['cn', /credit\s+notes?/i], ['eco', /\beco\b|9\s*\(5\)/i],
          ['isd', /\bisd\b/i], ['impg', /impg|bill\s+of\s+entry/i],
        ],
      },
      tdstcs_pull: {
        rt: 'TDS_TCS_CREDIT', label: 'TDS and TCS credit received', period: 'month',
        menu: /^tds\s*(and|&|\/)\s*tcs\s+credit/i, tile: /tds\s*(and|&|\/)\s*tcs\s+credit/i, tabs: [],
        cats: [['tdsa', /amend.*tds/i], ['tcsa', /amend.*tcs/i], ['tds', /^tds\s+credit\s+received/i], ['tcs', /^tcs\s+credit\s+received/i]],
      },
      liability2_pull: {
        rt: 'LIABILITY_REG_2', label: 'Electronic Liability Register Part II', period: 'fy',
        menu: /^electronic\s+liability\s+register/i, link: /part\s*[-–:]?\s*(ii|2)\b|other\s+than\s+return/i,
      },
      blockedcredit_pull: {
        rt: 'BLOCKED_CREDIT', label: 'Blocked credit balance', period: 'fy',
        menu: /^electronic\s+credit\s+ledger/i, link: /blocked\s+credit/i,
      },
    };
  }
  function npRefuses(el) {
    if (!el) return true;
    const g = (a) => String((el.getAttribute && el.getAttribute(a)) || '');
    const type = String(el.type || '').toLowerCase();
    if (el.tagName === 'INPUT' && !/^(button|submit)$/.test(type)) return true;
    if (el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') return true;
    const words = oneLine([el.tagName === 'INPUT' ? el.value : '', String(el.textContent || '').length < 200 ? el.textContent : '', el.title, g('aria-label')].join(' '));
    const code = [el.id, g('ng-click'), g('data-ng-click'), g('onclick'), g('(click)')].join(' ');
    // "Accepted 12" on a tile is a count; "Accept" is a press.
    return /\b(accept|reject|save|submit|file|sign|reset|generate|re-?compute|compute|delete|proceed|pay|confirm|declar\w*|offset|set\s*off|apply|update)\b/i.test(words)
      || /accept|reject|save|submit|filereturn|fileret|\bfile[A-Z_(]|sign[A-Z_(]|reset|generate|compute|delete|proceed|payment|offset/i.test(code);
  }
  function npPress(el) {
    if (npRefuses(el)) throw new Error('GST Keeper only reads here and refused to press "' + oneLine(el && (el.textContent || el.value)).slice(0, 60) + '"');
    try { if (el.tagName === 'A') el.removeAttribute('target'); } catch (e) { /* noop */ }
    const h = el.tagName === 'A' ? gsHref(el) : null;
    if (h && h.split('#')[0] !== location.href.split('#')[0]) location.href = h;
    else el.click();
  }
  // The FY's closing March for a year register, this month for the IMS (a list
  // as it stands now, not of a month), the month asked for otherwise.
  function npPeriod(kind, period) {
    if (kind.period === 'now') { const d = new Date(Date.now() + 330 * 60000); return String(d.getUTCMonth() + 1).padStart(2, '0') + '/' + d.getUTCFullYear(); }
    if (kind.period === 'fy') { const r = fyRangeForPull(period); return r ? '03/' + r.fy.slice(5) : null; }
    return /^(0[1-9]|1[0-2])\/\d{4}$/.test(String(period || '')) ? period : null;
  }

  // ── Reading ──
  function npAlias() {
    return {
      gstin: ['ctin', 'stin', 'sgstin', 'suppliergstin', 'gstinofsupplier', 'gstinofdeductor', 'gstinofcollector', 'gstinded', 'dedgstin', 'etin', 'gstin'],
      name: ['trdnm', 'tradename', 'tradelegalname', 'legalname', 'lglnm', 'cname', 'suppliername', 'nameofdeductor', 'nameofcollector'],
      docNo: ['inum', 'invnum', 'invno', 'invoicenumber', 'invoiceno', 'ntnum', 'notenumber', 'docnum', 'docno', 'documentnumber', 'boenum', 'billofentrynumber'],
      docDate: ['idt', 'invdt', 'invoicedate', 'ntdt', 'notedate', 'docdt', 'documentdate', 'boedt', 'billofentrydate'],
      docType: ['invtyp', 'invoicetype', 'inptyp', 'ntty', 'notetype', 'doctyp', 'documenttype', 'typ'],
      action: ['action', 'act', 'actiontaken', 'imsaction', 'imsstatus', 'status', 'sts', 'flag'],
      form: ['srcform', 'sourceform', 'srcfrm', 'form'],
      srcPeriod: ['rtnprd', 'retperiod', 'returnperiod', 'gstr1prd', 'supprd', 'taxperiod', 'month', 'retprd'],
      pos: ['pos', 'placeofsupply'],
      value: ['val', 'invval', 'invoicevalue', 'docval', 'totalvalue', 'totval', 'documentvalue', 'notevalue'],
      taxable: ['txval', 'taxablevalue', 'totaltaxablevalue', 'taxval', 'amtded', 'amountded', 'netval', 'amountonwhichtdsdeducted', 'netamountliablefortcs', 'grossvalue'],
      igst: ['iamt', 'igst', 'integratedtax', 'integratedtaxamount'], cgst: ['camt', 'cgst', 'centraltax', 'centraltaxamount'],
      sgst: ['samt', 'sgst', 'stateuttax', 'statetax', 'stateuttaxamount', 'sgstutgst'], cess: ['csamt', 'cess', 'cessamount', 'cesstax'],
      remarks: ['remarks', 'remark', 'rmk', 'rmks', 'reason', 'rsn'],
      date: ['dt', 'trandt', 'transactiondate', 'trdt', 'date', 'entrydate', 'blkdt', 'blockeddate', 'dateofblocking', 'orderdate'],
      refNo: ['refno', 'referenceno', 'referencenumber', 'refid', 'arn', 'orderno', 'ordno'],
      demandId: ['demid', 'demandid', 'dmdid', 'dmndid'],
      desc: ['desc', 'description', 'trandesc', 'particulars'],
      side: ['trtyp', 'trantyp', 'trantype', 'transactiontype', 'typeoftransaction', 'drcr', 'debitcredit'],
      balance: ['totrngbal', 'bal', 'balance', 'totbal', 'closingbalance', 'totalbalance'],
      stay: ['stay', 'staysts', 'staystatus', 'stayed'],
      officer: ['officername', 'offnm', 'blockedby', 'issuedby', 'empname', 'officer'],
      total: ['tot', 'total', 'totamt', 'totalamount', 'amount', 'amt'],
    };
  }
  function npNum(v) {
    if (v && typeof v === 'object') return null;
    const s = String(v == null ? '' : v).replace(/[,₹\s]/g, '').replace(/^\((.*)\)$/, '-$1');
    return s !== '' && /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
  }
  function npText(v) { return v == null || typeof v === 'object' ? '' : oneLine(v); }
  // A head as the ledger APIs give it: a number, or { tx, intr, pen, fee, oth, tot }.
  function npHead(v) {
    if (!v || typeof v !== 'object') return npNum(v) === null ? null : { tax: npNum(v) };
    const o = {}; for (const k of Object.keys(v)) o[normKey(k)] = v[k];
    const pick = (ks) => { for (const k of ks) { const n = npNum(o[k]); if (n !== null) return n; } return null; };
    const h = { tax: pick(['tx', 'tax']), interest: pick(['intr', 'interest', 'int']), penalty: pick(['pen', 'penalty']), fee: pick(['fee', 'latefee', 'lfee']), other: pick(['oth', 'others', 'other']) };
    if (Object.values(h).every((x) => x === null)) { const t = pick(['tot', 'total']); return t === null ? null : { tax: t }; }
    return h;
  }
  // One object read by the names above: { field: value } with only what it holds.
  function npFields(obj) {
    const A = npAlias();
    const o = {}; for (const k of Object.keys(obj)) o[normKey(k)] = obj[k];
    const out = {};
    for (const f of Object.keys(A)) {
      for (const a of A[f]) {
        if (!(a in o)) continue;
        if (/^(igst|cgst|sgst|cess)$/.test(f)) { const h = npHead(o[a]); if (h) { out[f] = h; break; } }
        else if (/^(value|taxable|balance|total)$/.test(f)) { const n = npNum(o[a]); if (n !== null) { out[f] = n; break; } }
        else { const t = npText(o[a]); if (t) { out[f] = t; break; } }
      }
    }
    return out;
  }
  function npHasTax(f) { return ['igst', 'cgst', 'sgst', 'cess'].some((k) => f[k]); }
  function npIsGstin(s) { return /^\d{2}[0-9A-Z]{13}$/i.test(String(s || '').trim()); }
  function npAction(s) {
    const t = String(s || '').trim();
    if (/^(a|accept(ed)?|deemed\s*accept(ed)?)$/i.test(t)) return 'Accepted';
    if (/^(r|reject(ed)?)$/i.test(t)) return 'Rejected';
    if (/^(p|pending|kept?\s*pending)$/i.test(t)) return 'Pending';
    if (/^(n|na|no\s*action(\s*taken)?)$/i.test(t)) return 'No action';
    return '';
  }
  // Is this set of fields a record of the kind? Returns the row to keep, or null.
  function npRecord(rt, f, section) {
    const heads = {};
    let minor = false;
    for (const h of ['igst', 'cgst', 'sgst', 'cess']) {
      const x = f[h];
      heads[h] = x ? x.tax || 0 : 0;
      if (x && rt !== 'IMS' && rt !== 'TDS_TCS_CREDIT') for (const m of ['interest', 'penalty', 'fee', 'other']) if (x[m]) { heads[m] = (heads[m] || 0) + x[m]; minor = true; }
    }
    if (rt === 'IMS') {
      const imp = /^impg/.test(section || '');
      if (!f.docNo || !(npIsGstin(f.gstin) || imp) || !(npHasTax(f) || f.taxable !== undefined || f.value !== undefined)) return null;
      return { section: section || 'other', gstin: npIsGstin(f.gstin) ? f.gstin.toUpperCase() : '', name: f.name || '', docNo: f.docNo, docDate: f.docDate || '', docType: f.docType || '', action: npAction(f.action), actionRaw: f.action || '',
        form: f.form || '', srcPeriod: f.srcPeriod || '', pos: f.pos || '', value: f.value === undefined ? null : f.value, taxable: f.taxable === undefined ? null : f.taxable, igst: heads.igst, cgst: heads.cgst, sgst: heads.sgst, cess: heads.cess, remarks: f.remarks || '' };
    }
    if (rt === 'TDS_TCS_CREDIT') {
      if (!npIsGstin(f.gstin) || !npHasTax(f)) return null;
      return { section: section || 'other', gstin: f.gstin.toUpperCase(), name: f.name || '', action: npAction(f.action), actionRaw: f.action || '', srcPeriod: f.srcPeriod || '', docNo: f.docNo || '', docDate: f.docDate || '', pos: f.pos || '',
        value: f.value === undefined ? null : f.value, taxable: f.taxable === undefined ? null : f.taxable, igst: heads.igst, cgst: heads.cgst, sgst: heads.sgst, remarks: f.remarks || '' };
    }
    const amounts = npHasTax(f) || f.total !== undefined;
    if (!amounts || !(f.date || f.refNo || f.demandId || (f.desc && /balance/i.test(f.desc)))) return null;
    const row = { date: f.date || '', refNo: f.refNo || '', demandId: f.demandId || '', desc: f.desc || '', side: f.side || '', igst: heads.igst, cgst: heads.cgst, sgst: heads.sgst, cess: heads.cess,
      total: f.total === undefined ? null : f.total, balance: f.balance === undefined ? null : f.balance };
    if (rt === 'LIABILITY_REG_2') {
      if (minor) for (const m of ['interest', 'penalty', 'fee', 'other']) row[m] = heads[m] || 0;
      row.stay = f.stay || '';
    } else {
      row.officer = f.officer || ''; row.remarks = f.remarks || '';
      const w = [f.side, f.desc, f.action].join(' ');
      row.action = /un-?\s*block/i.test(w) ? 'Unblocked' : /block/i.test(w) ? 'Blocked' : '';
    }
    return row;
  }
  // The section a JSON key names.
  function npSectionOf(rt, key) {
    const k = normKey(key);
    if (rt === 'IMS') {
      const m = { b2b: 'b2b', b2ba: 'b2ba', b2bdn: 'dn', dn: 'dn', b2bdna: 'dna', dna: 'dna', b2bcn: 'cn', cn: 'cn', b2bcna: 'cna', cna: 'cna', ecom: 'eco', eco: 'eco', ecoma: 'ecoa', ecoa: 'ecoa', isd: 'isd', isda: 'isda', impg: 'impg', impgsez: 'impg', impga: 'impga', impgsez_a: 'impga', impgseza: 'impga' };
      return m[k] || null;
    }
    if (rt === 'TDS_TCS_CREDIT') return /^(tds|tdsa|tcs|tcsa)$/.test(k) ? k : null;
    return null;
  }
  // Every record in an answer. A supplier's own fields are carried down to its
  // documents ({ ctin, trdnm, inv: [...] }); a document's lines are added up
  // when it has no totals of its own.
  function npRowsFromJson(rt, json, category) {
    const out = [];
    const walk = (o, inherit, section, depth) => {
      if (!o || typeof o !== 'object' || depth > 9) return;
      if (Array.isArray(o)) { for (const x of o) walk(x, inherit, section, depth + 1); return; }
      const own = npFields(o);
      const f = { ...inherit, ...own };
      if (!npHasTax(own) && rt !== 'LIABILITY_REG_2' && rt !== 'BLOCKED_CREDIT') {
        const items = Object.keys(o).filter((k) => /^(itms|items|itmdet)$/.test(normKey(k)) && Array.isArray(o[k])).flatMap((k) => o[k]);
        if (items.length) {
          const sum = {};
          let tx = 0; let any = false;
          for (const it of items) {
            const d = npFields((it && (it.itm_det || it.itmdet)) || it || {});
            if (d.taxable !== undefined) { tx += d.taxable; any = true; }
            for (const h of ['igst', 'cgst', 'sgst', 'cess']) if (d[h]) { sum[h] = { tax: ((sum[h] && sum[h].tax) || 0) + (d[h].tax || 0) }; any = true; }
          }
          if (any) { Object.assign(f, sum); Object.assign(own, sum); if (own.taxable === undefined) { f.taxable = tx; own.taxable = tx; } }
        }
      }
      // A record needs its own amounts: a supplier's block of totals is not one.
      const ownAmounts = npHasTax(own) || own.taxable !== undefined || own.value !== undefined || own.total !== undefined;
      const row = ownAmounts && (rt !== 'IMS' || own.docNo) ? npRecord(rt, f, category || section) : null;
      if (row) { out.push(row); return; }
      const down = {};
      for (const k of ['gstin', 'name', 'srcPeriod', 'form', 'pos']) if (f[k] !== undefined) down[k] = f[k];
      for (const k of Object.keys(o)) if (o[k] && typeof o[k] === 'object') walk(o[k], down, npSectionOf(rt, k) || section, depth + 1);
    };
    walk(json, {}, null, 0);
    return out;
  }
  // The visible tables of the page, their headings (grouped ones joined, e.g.
  // "Invoice details - No.") read by the same names.
  function npRowsFromPage(rt, category) {
    const out = [];
    const nice = (h) => {
      const t = oneLine(h).replace(/\((?:₹|rs\.?|inr)\)/ig, '').replace(/[₹*]/g, '');
      if (/(invoice|document|note).*\b(no\.?|number)/i.test(t)) return 'docno';
      if (/(invoice|document|note).*\bdate/i.test(t)) return 'docdt';
      if (/(invoice|document|note).*\bvalue/i.test(t)) return 'docval';
      if (/bill\s+of\s+entry.*(no\.?|number)/i.test(t)) return 'boenum';
      if (/bill\s+of\s+entry.*date/i.test(t)) return 'boedt';
      if (/gstin/i.test(t)) return 'gstin';
      if (/demand\s*id/i.test(t)) return 'demandid';
      if (/reference/i.test(t)) return 'refno';
      if (/trade|legal/i.test(t)) return 'tradename';
      if (/taxable|liable\s+for\s+tcs|tds\s+deducted/i.test(t)) return 'txval';
      if (/integrated/i.test(t)) return 'igst';
      if (/central/i.test(t)) return 'cgst';
      if (/state|\but\b/i.test(t)) return 'sgst';
      if (/\bcess\b/i.test(t)) return 'cess';
      if (/debit.*credit|type\s+of\s+transaction|transaction\s+type/i.test(t)) return 'trtyp';
      if (/stay/i.test(t)) return 'staysts';
      if (/date/i.test(t)) return 'dt';
      if (/balance/i.test(t)) return 'bal';
      return t;
    };
    for (const table of $$('table').filter((t) => gsVisible(t) && !t.querySelector('table'))) {
      const trs = [...table.querySelectorAll('tr')];
      const headRows = trs.filter((tr) => tr.querySelector('th') && !tr.querySelector('td'));
      if (!headRows.length) continue;
      const grid = [];
      headRows.forEach((tr, ri) => {
        grid[ri] = grid[ri] || [];
        let c = 0;
        for (const th of tr.children) {
          while (grid[ri][c] !== undefined) c++;
          const cs = th.colSpan || 1; const rs = th.rowSpan || 1;
          for (let r = 0; r < rs; r++) for (let k = 0; k < cs; k++) { grid[ri + r] = grid[ri + r] || []; grid[ri + r][c + k] = r === 0 ? oneLine(th.textContent) : ''; }
          c += cs;
        }
      });
      const width = Math.max(...grid.map((g) => g.length));
      const heads = Array.from({ length: width }, (_, i) => nice(grid.map((g) => g[i]).filter(Boolean).join(' - ')));
      for (const tr of trs) {
        const tds = [...tr.children].filter((x) => x.tagName === 'TD');
        if (tds.length < 3) continue;
        const o = {};
        tds.forEach((td, i) => { const k = heads[i]; if (k && !(k in o)) o[k] = oneLine(td.textContent); });
        const row = npRecord(rt, npFields(o), category);
        if (row) out.push(row);
      }
    }
    return out;
  }
  function npKey(r) { return [r.section, r.gstin, r.docNo, r.docDate, r.docType, r.srcPeriod, r.date, r.refNo, r.demandId, r.desc, r.side, r.igst, r.cgst, r.sgst, r.cess, r.interest, r.penalty, r.balance].map((x) => (x == null ? '' : String(x))).join('|'); }
  // The names an answer holds, never its figures: enough to correct the reading.
  function npShape(o, depth) {
    if (o === null || typeof o !== 'object') return typeof o === 'number' ? 'n' : typeof o === 'string' ? 's' : '-';
    if ((depth || 0) > 5) return '…';
    if (Array.isArray(o)) return '[' + (o.length ? npShape(o[0], (depth || 0) + 1) : '') + ']';
    return '{' + Object.keys(o).slice(0, 40).map((k) => k + ':' + npShape(o[k], (depth || 0) + 1)).join(',') + '}';
  }
  function npSaysNone(text) {
    return ledgerSaysNoRecords(text) || /\bno\s+(invoices?|documents?|demands?|liabilit(y|ies)|blocked\s+credit)\b[^.]{0,60}\b(found|available|exists?|pending)\b/i.test(String(text || ''));
  }

  // ── The walk ──
  function npDrain() {
    let list = [];
    try { list = JSON.parse(sessionStorage.getItem('__gstkNP') || '[]'); sessionStorage.removeItem('__gstkNP'); } catch (e) { list = []; }
    return Array.isArray(list) ? list : [];
  }
  async function npLoad() { const k = 'gstk_np_rows'; return (await store.get(k))[k] || { rows: [], urls: [], notUnderstood: [], pageUsed: false, saysNone: false, lost: 0 }; }
  async function npKeep(acc) { await store.set({ gstk_np_rows: acc }); }
  function npArm(on) {
    try {
      if (on) { sessionStorage.setItem('__gstkNPon', '1'); if (!window.name || /^gstknp:/.test(window.name)) window.name = 'gstknp:1'; }
      else { for (const k of ['__gstkNPon', '__gstkNP', '__gstkNPlost']) sessionStorage.removeItem(k); if (/^gstknp:/.test(window.name)) window.name = ''; }
    } catch (e) { /* the table on screen is still read */ }
  }
  // Waits until the page is quiet: no spinner, and its text unchanged for a while.
  async function npSettle(ms) {
    let last = null; let same = 0;
    for (let t = 0; t < (ms || 15000); t += 400) {
      await sleep(400);
      const now = String((document.body && document.body.innerText) || '').length + '|' + String(sessionStorage.getItem('__gstkNP') || '').length;
      const busy = $$('.loader, .loading, .spinner, .dimmer-holder, [class*="spinner"]').some(gsVisible);
      same = now === last && !busy ? same + 1 : 0;
      last = now;
      if (same >= 4) return true;
    }
    return false;
  }
  // Reads what the page holds now into the store; returns how many new rows.
  async function npCollect(rt, category) {
    const acc = await npLoad();
    const have = new Set(acc.rows.map(npKey));
    const before = acc.rows.length;
    let fromJson = 0;
    for (const x of npDrain()) {
      const rows = npRowsFromJson(rt, x.body, category);
      const path = String(x.url).split('?')[0];
      if (!acc.urls.includes(path) && acc.urls.length < 40) acc.urls.push(path);
      if (rows.length) fromJson += rows.length;
      else if (acc.notUnderstood.length < 12 && !acc.notUnderstood.some((n) => n.url === path)) acc.notUnderstood.push({ url: path, status: x.status, shape: npShape(x.body).slice(0, 700) });
      for (const r of rows) { const k = npKey(r); if (!have.has(k)) { have.add(k); acc.rows.push(r); } }
    }
    acc.jsonFor = acc.jsonFor || {};
    if (fromJson) acc.jsonFor[category || '-'] = true;
    // The table on screen stands in only where the page's own answers gave no
    // record of this list (the two never add up into one).
    if (!acc.jsonFor[category || '-']) {
      const rows = npRowsFromPage(rt, category);
      for (const r of rows) { const k = npKey(r); if (!have.has(k)) { have.add(k); acc.rows.push(r); acc.pageUsed = true; } }
    }
    acc.lost = Number(sessionStorage.getItem('__gstkNPlost') || 0) || acc.lost;
    await npKeep(acc);
    return acc.rows.length - before;
  }
  // Every page of the list on screen: Next is pressed until it stops bringing anything new.
  async function npCollectAll(rt, category) {
    let n = await npCollect(rt, category);
    for (let i = 0; i < 300; i++) {
      const next = $$('a, button').find((b) => gsVisible(b) && /^(next|›|»|>)$/i.test(oneLine(b.textContent)) && !b.disabled && !/disabled/.test(b.className + ' ' + ((b.closest('li') || {}).className || '')));
      if (!next) break;
      npPress(next);
      await npSettle(12000);
      const got = await npCollect(rt, category);
      if (!got) break;
      n += got;
    }
    return n;
  }
  // The smallest clickable thing on the page whose words match.
  function npFind(re, not) {
    const c = $$('a, button, [ng-click], [data-ng-click], [role="button"], [role="tab"]')
      .filter((e) => gsVisible(e) && !e.closest('#gstk-banner') && !npRefuses(e) && re.test(oneLine(e.textContent)) && oneLine(e.textContent).length < 160 && !(not && not.test(oneLine(e.textContent))));
    c.sort((a, b) => oneLine(a.textContent).length - oneLine(b.textContent).length);
    return c[0] || null;
  }
  // A category of the summary: its row or tile, how many records it says it
  // has (null when it does not say), and what to press to open it.
  function npCategory(kind, i) {
    const re = kind.cats[i][1];
    const earlier = kind.cats.slice(0, i).map((c) => c[1]); // the amendment of a name is listed before the name
    const is = (t) => re.test(t) && !earlier.some((x) => x.test(t));
    for (const tr of $$('table tr').filter(gsVisible)) {
      const cells = [...tr.children];
      if (cells.length < 2 || !is(oneLine(cells[0].textContent) || oneLine(cells[1].textContent))) continue;
      const nums = cells.slice(1).map((c) => npNum(oneLine(c.textContent))).filter((n) => n !== null && Number.isInteger(n));
      const count = nums.length ? nums.reduce((a, b) => a + b, 0) : null;
      const press = [...tr.querySelectorAll('a, button, [ng-click], [data-ng-click]')].filter((e) => gsVisible(e) && !npRefuses(e));
      return { count, press: press.find((e) => is(oneLine(e.textContent))) || press[0] || (tr.getAttribute('ng-click') && !npRefuses(tr) ? tr : null) };
    }
    const tiles = $$('a, button, [ng-click], [data-ng-click]').filter((e) => gsVisible(e) && !npRefuses(e) && oneLine(e.textContent).length < 400 && is(oneLine(e.textContent).slice(0, 60)));
    if (!tiles.length) return null;
    tiles.sort((a, b) => a.textContent.length - b.textContent.length);
    const m = /(?:total\s+)?(?:no\.?|number)\s+of\s+records?\D{0,5}(\d+)/i.exec(oneLine(tiles[0].textContent));
    return { count: m ? Number(m[1]) : null, press: tiles[0] };
  }
  async function npBack(kind, i) {
    if (npCategory(kind, i)) return; // the list opened under the summary
    const b = npFind(/^(<\s*|«\s*)?(go\s+)?back$/i);
    if (b) npPress(b); else history.back();
    await gsUntil(() => npCategory(kind, i), 12000, 400);
    await npSettle(8000);
  }
  // The message box the IMS shows on the way in ("OKAY"): only a box that asks nothing.
  async function npDismissNotice() {
    const box = $$('.modal, [role="dialog"], .swal2-popup').find((m) => gsVisible(m) && !m.querySelector('input:not([type=hidden]), textarea, select'));
    const ok = box && [...box.querySelectorAll('button, a')].find((b) => gsVisible(b) && /^(ok|okay|close|×)$/i.test(oneLine(b.textContent)));
    if (ok) { ok.click(); await sleep(600); }
  }

  function npErr(msg) { const e = new Error(msg); e.np = true; return e; }
  async function npHangIfLeaving(flag) { if (flag.leaving) { await sleep(60000); } }

  async function handleNewPortalPull(job, cur, progress) {
    const kind = npKinds()[job.mode];
    const period = kind && npPeriod(kind, job.period);
    if (!kind || !period) { banner('Bad month for this pull.', '#dc2626'); await advance(job); return; }
    const key = job.mode + '|' + cur.clientId + '|' + job.period;
    let np = job.np;
    if (!np || np.key !== key) {
      np = job.np = { key, at: 0, done: [], counts: {}, tab: 0, opening: null, homes: 0, reloads: 0 };
      await store.remove('gstk_np_rows');
      npArm(false);
      await setJob(job);
    }
    npArm(true);
    // The page is leaving: this run of the script stops there, the next page goes on.
    const flag = { leaving: false };
    window.addEventListener('beforeunload', () => { flag.leaving = true; });
    const stopBeat = startHeartbeat();
    try {
      banner('Reading ' + kind.label + '…' + progress);
      const walk = await npSteps(job, cur, kind, period, np, flag, progress);
      if (flag.leaving) { await npHangIfLeaving(flag); return; }
      await npFinish(job, cur, kind, period, np, walk, progress);
    } catch (e) {
      if (flag.leaving) { await npHangIfLeaving(flag); return; }
      if (!e || !e.np) await npNote(cur, kind, 'error: ' + ((e && e.message) || e));
      await npFail(job, cur, kind, period, (e && e.message) || 'unknown error', progress);
    } finally { stopBeat(); }
    if (flag.leaving) return;
    npArm(false);
    await store.remove('gstk_np_rows');
    delete job.np;
    await sleep(1000);
    await advance(job);
  }

  // One step at a time; `np.at` is moved on BEFORE a press, so a page that
  // loads afresh goes on from the next step.
  async function npSteps(job, cur, kind, period, np, flag, progress) {
    // What the page before loaded (Part I, the ordinary credit ledger) is not what is asked for.
    const go = async (el) => { np.at++; await setJob(job); npDrain(); npPress(el); await sleep(1200); await npHangIfLeaving(flag); await npSettle(); await npHangIfLeaving(flag); };
    const seen = () => 'the page was ' + location.hostname + location.pathname;
    if (np.at === 0) {
      // The copying is on in this page from here, before anything is pressed.
      document.documentElement.setAttribute('data-gstknp', '1');
      const link = await gsUntil(() => $$('a').find((a) => kind.menu.test(oneLine(a.textContent)) && !npRefuses(a)), 12000, 400);
      if (!link) {
        const homes = ['https://services.gst.gov.in/services/auth/fowelcome', 'https://return.gst.gov.in/returns/auth/dashboard'];
        if (np.homes >= homes.length) throw npErr('the portal\'s menu showed no link to ' + kind.label + ' (' + seen() + ')');
        np.homes++; await setJob(job);
        location.href = homes[np.homes - 1];
        await sleep(60000);
        return null;
      }
      await go(link);
    }
    // The page began loading before the copying was on (a first visit to this
    // host): once more, so its answers are read from the start.
    if (document.documentElement.getAttribute('data-gstknp') !== '1' && np.reloads < 3) {
      np.reloads++; await setJob(job);
      location.reload();
      await sleep(60000);
      return null;
    }
    await npSettle();
    await npDismissNotice();

    if (kind.rt === 'IMS') {
      if (np.at === 1) {
        const view = await gsUntil(() => npTile(/inward\s+supplies/i, /^view$/i, /outward/i) || (npCategory(kind, 6) ? { already: true } : null), 15000, 500);
        if (!view) throw npErr('the IMS dashboard showed no View for inward supplies (' + seen() + ')');
        if (view.already) { np.at++; await setJob(job); } else await go(view);
        await npDismissNotice();
        await npSettle();
      }
      return npWalkCategories(job, kind, np, flag, progress);
    }
    if (kind.rt === 'TDS_TCS_CREDIT') {
      if (np.at === 1) {
        await npPickMonth(period);
        const b = await gsUntil(() => npTile(kind.tile, /^(view|prepare\s+online)$/i), 15000, 500);
        if (!b) throw npErr('the portal showed no TDS and TCS credit tile with View or Prepare online for ' + period);
        await go(b);
      }
      if (np.at === 2) {
        // Since the return of 09/2025 an information page comes first, with its own PREPARE ONLINE.
        if (!npAnyCategory(kind)) {
          const again = npFind(/^prepare\s+online$/i);
          if (again) await go(again); else { np.at++; await setJob(job); }
        } else { np.at++; await setJob(job); }
      }
      return npWalkCategories(job, kind, np, flag, progress);
    }
    // The two registers: their own link, the year's dates, GO.
    if (np.at === 1) {
      const link = await gsUntil(() => npFind(kind.link), 15000, 500);
      if (!link) throw npErr('the page showed no "' + (kind.rt === 'BLOCKED_CREDIT' ? 'Blocked Credit Balance' : 'Part-II: Other than return related liabilities') + '" link (' + seen() + ')');
      await go(link);
    }
    const range = fyRangeForPull(period);
    const boxes = await gsUntil(() => { const d = npDateInputs(); return d[0] && d[1] ? d : null; }, 8000, 400);
    if (boxes) {
      npDrain(); // what the page showed for its own dates is not this year's
      for (let i = 0; i < 5 && !(boxes[0].value === range.fdate && boxes[1].value === range.tdate); i++) { setDateInput(boxes[0], range.fdate); setDateInput(boxes[1], range.tdate); await sleep(350); }
      if (boxes[0].value !== range.fdate || boxes[1].value !== range.tdate) throw npErr('the page would not take the dates ' + range.fdate + ' to ' + range.tdate);
      const btn = $$('button, input[type=submit], input[type=button]').find((b) => gsVisible(b) && /^(go|search|view)$/i.test(oneLine(b.textContent || b.value)));
      if (!btn) throw npErr('the page showed no GO button for its dates');
      btn.click();
      await sleep(800);
      await npSettle(20000);
      np.asked = { from: range.fdate, to: range.tdate };
    }
    await npCollectAll(kind.rt, null);
    const acc = await npLoad();
    acc.saysNone = npSaysNone(npPageWords());
    await npKeep(acc);
    const bad = boxes ? [] : ['the page showed no dates to choose, so the period it covers is not known'];
    // Rows that could as well be the ordinary ledger's are not passed off as this register's.
    if (kind.rt === 'LIABILITY_REG_2' && acc.rows.length && !acc.rows.some((r) => r.demandId)) bad.push('no row carries a demand ID, so Part II could not be told from Part I');
    if (kind.rt === 'BLOCKED_CREDIT' && acc.rows.length && !acc.rows.some((r) => r.action) && !acc.urls.some((u) => /bl(oc)?k/i.test(u))) bad.push('no row says Blocked or Unblocked, so it could not be told from the ordinary credit ledger');
    return { bad };
  }
  function npPageWords() { return $$('p, td, div, span, h3, h4, label, li').filter((e) => gsVisible(e) && !e.closest('#gstk-banner') && !e.closest('nav, header, footer') && e.children.length < 3 && oneLine(e.textContent).length < 300).map((e) => oneLine(e.textContent)).join(' \n '); }
  function npDateInputs() {
    const [f, t] = findDateInputs();
    if (f && t) return [f, t];
    const d = $$('input').filter((i) => gsVisible(i) && /date|\bfrom\b|\bto\b|frdt|todt|dd\/mm\/yyyy/i.test(gsAttrs(i)) && !/radio|checkbox|hidden/.test(i.type));
    return [d[0] || null, d[1] || null];
  }
  // The button of the smallest box that holds the words.
  function npTile(re, btnRe, not) {
    const boxes = $$('div, section, li, tr').filter((d) => gsVisible(d) && re.test(d.textContent || '') && !(not && not.test(d.textContent || '')) && [...d.querySelectorAll('a, button')].some((b) => gsVisible(b) && btnRe.test(oneLine(b.textContent)) && !npRefuses(b)));
    boxes.sort((a, b) => a.textContent.length - b.textContent.length);
    return boxes[0] ? [...boxes[0].querySelectorAll('a, button')].find((b) => gsVisible(b) && btnRe.test(oneLine(b.textContent)) && !npRefuses(b)) : null;
  }
  async function npPickMonth(period) {
    const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const [mm, yyyy] = period.split('/').map(Number);
    const y0 = mm >= 4 ? yyyy : yyyy - 1;
    if (!(await waitFor('select', 15000))) throw npErr('the page to choose the month did not load');
    if (!(await selectWhereOption(y0 + '-' + String((y0 + 1) % 100).padStart(2, '0')))) throw npErr('the financial year of ' + period + ' could not be chosen');
    await sleep(600);
    await selectWhereOption('Quarter ' + (mm >= 4 ? Math.ceil((mm - 3) / 3) : 4), { startsWith: true, timeout: 5000 });
    await sleep(600);
    if (!(await selectWhereOption(names[mm - 1]))) throw npErr('the month ' + period + ' could not be chosen');
    await sleep(300);
    const s = $('button.srchbtn') || $$('button').find((b) => gsVisible(b) && /^search$/i.test(oneLine(b.textContent)));
    if (!s) throw npErr('the page showed no SEARCH button');
    s.click();
    await npSettle(10000);
  }
  function npAnyCategory(kind) { return kind.cats.some((c, i) => npCategory(kind, i)); }

  // A list that gave no count and no record: the page must say it is empty.
  async function npOpened(np, name) {
    if (name in np.counts) return;
    const acc = await npLoad();
    if (acc.rows.some((r) => r.section === name)) return;
    if (npSaysNone(npPageWords())) np.counts[name] = 0;
    else (np.bad = np.bad || []).push(name + ': opened, no record understood');
  }
  async function npWalkCategories(job, kind, np, flag, progress) {
    const tabs = kind.tabs.length ? kind.tabs : [null];
    // A category opened on a page of its own: read it, then back to the summary.
    if (np.opening !== null) {
      const i = np.opening;
      await npSettle();
      await npCollectAll(kind.rt, kind.cats[i][0]);
      await npOpened(np, kind.cats[i][0]);
      np.done.push(kind.cats[i][0]); np.opening = null; await setJob(job);
      await npBack(kind, i);
      await npHangIfLeaving(flag);
    } else if (!np.done.length) await npCollect(kind.rt, null);
    const bad = np.bad = np.bad || []; // kept on the job: a list opened on its own page loads this script afresh
    for (; np.tab < tabs.length; np.tab++) {
      if (tabs[np.tab]) {
        const t = npFind(tabs[np.tab]);
        if (t) { npPress(t); await npSettle(); await npHangIfLeaving(flag); }
        else if (np.tab > 0) continue; // a taxpayer with no ISD or import tab
      }
      for (let i = 0; i < kind.cats.length; i++) {
        const name = kind.cats[i][0];
        if (np.done.includes(name)) continue;
        const c = npCategory(kind, i);
        if (!c) continue;
        if (c.count !== null) np.counts[name] = c.count;
        if (c.count === 0) { np.done.push(name); continue; }
        if (!c.press) { bad.push(name + ': nothing to open'); np.done.push(name); continue; }
        banner('Reading ' + kind.label + ': ' + name.toUpperCase() + (c.count === null ? '' : ' (' + c.count + ')') + '…' + progress);
        npDrain();
        np.opening = i; await setJob(job);
        npPress(c.press);
        await sleep(1000);
        await npHangIfLeaving(flag);
        await npSettle();
        await npHangIfLeaving(flag);
        await npCollectAll(kind.rt, name);
        await npOpened(np, name);
        np.done.push(name); np.opening = null; await setJob(job);
        await npBack(kind, i);
        await npHangIfLeaving(flag);
        if (tabs[np.tab] && !npAnyCategory(kind)) { const t = npFind(tabs[np.tab]); if (t) { npPress(t); await npSettle(); } }
      }
    }
    if (!np.done.length) throw npErr('the page showed none of the lists GST Keeper knows (' + location.hostname + location.pathname + ')');
    return { bad };
  }

  // What the pull amounts to: complete, or what is short.
  function npVerdict(kind, np, acc, walk) {
    const short = [...((walk && walk.bad) || [])];
    for (const [name, n] of Object.entries(np.counts || {})) {
      const got = acc.rows.filter((r) => r.section === name).length;
      if (got !== n) short.push(name + ': ' + got + ' of ' + n + ' read');
    }
    if (acc.lost) short.push(acc.lost + ' answer(s) of the page were too large to copy');
    const zero = Object.keys(np.counts || {}).length > 0 && Object.values(np.counts).every((n) => n === 0);
    const none = !acc.rows.length && !short.length && (zero || acc.saysNone);
    return { short, none, ok: !short.length && (acc.rows.length > 0 || none) };
  }
  async function npEarlierGood(cur, rt, period) {
    try {
      const h = await GSTKdb.getFiledReturnHead(cur.clientId, period, rt);
      return !!h && /^(Pulled|PARTLY READ)|earlier figures kept/i.test(h.status || '');
    } catch (e) { return true; } // not known: never write over it
  }
  async function npFinish(job, cur, kind, period, np, walk, progress) {
    await npDrainInto(kind);
    const acc = await npLoad();
    const v = npVerdict(kind, np, acc, walk);
    if (!v.ok && !acc.rows.length) {
      await npNote(cur, kind, 'nothing understood. ' + acc.notUnderstood.map((n) => n.url + ' ' + n.shape).join(' | '));
      throw npErr(v.short.length ? v.short.join('; ') : 'the page opened, but GST Keeper did not understand what it showed (' + location.hostname + location.pathname + '; ' + acc.urls.length + ' answers seen)');
    }
    if (acc.notUnderstood.length) await npNote(cur, kind, 'read ' + acc.rows.length + ' rows; not understood: ' + acc.notUnderstood.map((n) => n.url + ' ' + n.shape).join(' | '));
    if (!v.ok && (await npEarlierGood(cur, kind.rt, period))) throw npErr('only partly read: ' + v.short.join('; '));
    const other = await otherLogin(job, cur, null, true);
    if (other) throw npErr(other);
    const now = new Date().toISOString();
    const summary = {
      rows: acc.rows,
      _meta: {
        kind: kind.rt, asOn: now, range: np.asked || null, complete: v.ok, short: v.short, counts: np.counts, noRecords: v.none,
        source: acc.pageUsed ? (Object.keys(acc.jsonFor || {}).length ? 'json+page' : 'page') : 'json', page: location.origin + location.pathname, addresses: acc.urls, notUnderstood: acc.notUnderstood, ext_version: EXT_VERSION,
      },
    };
    const status = v.ok ? (v.none ? 'Pulled (the portal shows no records)' : 'Pulled') : 'PARTLY READ: ' + v.short.join('; ').slice(0, 300);
    try { await GSTKdb.upsertFiledReturn(cur.clientId, period, kind.rt, { status, summary, updated_at: now, pulled_at: now }); }
    catch (e) {
      job.pqFail = kind.label + ' was read but could not be saved: ' + ((e && e.message) || 'unknown error');
      banner(job.pqFail + progress, '#dc2626');
      return;
    }
    banner(kind.label + ': ' + (v.none ? 'the portal shows no records' : acc.rows.length + ' record(s) saved' + (v.ok ? '' : ', but not all: ' + v.short.join('; '))) + '.' + progress, v.ok ? '#16a34a' : '#d97706');
  }
  async function npDrainInto(kind) { if (sessionStorage.getItem('__gstkNP')) await npCollect(kind.rt, null); }
  // The names of what was seen (never figures), kept in the sync log so the reading can be corrected.
  async function npNote(cur, kind, words) {
    try { await GSTKdb.logClientSync(cur.clientId, 'newportal', 'failed', kind.rt + ': ' + String(words).slice(0, 3500) + ' [ext ' + EXT_VERSION + ']'); } catch (e) { /* diagnostic only */ }
  }
  // Status only: figures of an earlier pull stay as they are.
  async function npFail(job, cur, kind, period, why, progress) {
    const kept = await npEarlierGood(cur, kind.rt, period);
    job.pqFail = kind.label + ': ' + why;
    banner(kind.label + ' not read: ' + why + (kept ? '. The earlier figures are kept.' : '.') + (progress || ''), '#dc2626');
    try { await GSTKdb.upsertFiledReturn(cur.clientId, period, kind.rt, { status: ('PULL FAILED: ' + why).slice(0, 400) + (kept ? ' (earlier figures kept)' : ''), updated_at: new Date().toISOString() }); } catch (e) { /* the banner says it */ }
  }
  // ── end new portal pulls ──

  // --- mapping helpers (mirror the agent) ---
  function resolveReturnType(portalLabel, selectedReturns) {
    const has = (t) => selectedReturns.includes(t);
    const L = (portalLabel || '').toUpperCase().replace(/\s/g, '');
    if (L.includes('IFF') || L.includes('GSTR-1') || L.includes('GSTR1')) return has('GSTR-1 (IFF)') ? 'GSTR-1 (IFF)' : 'GSTR-1';
    if (L.includes('GSTR-3B') || L.includes('GSTR3B')) return has('GSTR-3B (Q)') ? 'GSTR-3B (Q)' : 'GSTR-3B';
    if (L.includes('GSTR-7') || L.includes('GSTR7')) return 'GSTR-7';
    if (L.includes('GSTR-6') || L.includes('GSTR6')) return 'GSTR-6';
    if (L.includes('CMP-08') || L.includes('CMP08')) return 'CMP-08';
    if (L.includes('ITC-04') || L.includes('ITC04')) return 'ITC-04';
    return null;
  }
  function resolvePeriodMonth(fyText, taxPeriod) {
    const M = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const mi = M.findIndex((m) => (taxPeriod || '').trim().toLowerCase().startsWith(m));
    const fy = (fyText || '').match(/(\d{4})/);
    if (mi < 0 || !fy) return null;
    const fyStart = parseInt(fy[1], 10);
    const monthNum = mi + 1;
    const year = monthNum >= 4 ? fyStart : fyStart + 1;
    return String(monthNum).padStart(2, '0') + '/' + year;
  }
  function ddmmyyyyToIso(s) {
    const m = (s || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    return m ? m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0') : null;
  }
})();
