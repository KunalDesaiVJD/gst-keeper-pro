// 0.21.16: GSTR-9 / 9C is not filed before its working is locked in GST Keeper
// (Kunal, 30 Dec 2026; docs/GSTR9_9C_WORKINGS.md §61).
//
// On the portal's annual return pages alone, a press of PROCEED TO FILE, FILE
// GSTR-9, FILE GSTR-9C, FILE WITH DSC or FILE WITH EVC is held until GST Keeper
// (annual_filing_lock_state) says how far the working is.
//
// It stops a press only on positive proof: the year read from this page, the
// GSTIN answered by the portal for this login, and GST Keeper saying
// "not_locked". Anything else (the year or the GSTIN not readable, no answer
// in time, a client with no working, an earlier year, an exception given, the
// rule switched off) lets the press go on: this must never be the reason a
// return misses its last day. It never files, saves or types anything itself.
// It shares nothing with content.js, so a fault here cannot touch a pull.
(() => {
  try {
    if (window.top !== window || !/(^|\.)return\.gst\.gov\.in$/.test(location.hostname)) return;
    if (window.__gstkAnnualGuard) return;
    window.__gstkAnnualGuard = true;
  } catch (e) { return; }

  const HELD = new Set(['PROCEEDTOFILE', 'FILEGSTR9', 'FILEGSTR9C', 'FILEWITHDSC', 'FILEWITHEVC']);
  const STAGE = { preparing: 'Preparing', sent_back: 'Returned for changes', prepared: 'Prepared, not verified', verified: 'Verified, not locked' };
  const PORTAL_MS = 4000;
  const APP_MS = 4000;
  const FRESH_MS = 60000; // how long an answer that lets a press go on stands
  const GSTIN = /^[0-9]{2}[0-9A-Z]{13}$/;

  // Not GSTR-9A, not any monthly return: the path names the annual return, GSTR-9 or GSTR-9C.
  const annualPage = () => /^\/returns\d?\/auth\/(annualreturn|gstr-?9c?)(\/|$)/i.test(location.pathname);
  const wait = (ms) => new Promise((r) => { setTimeout(() => r(undefined), ms); });
  const within = (p, ms) => Promise.race([Promise.resolve(p).catch(() => undefined), wait(ms)]);

  // ── the year ──
  const fyOf = (retPeriod) => { const y = Number(String(retPeriod).slice(2)); return (y - 1) + '-' + String(y).slice(-2); };
  // The years the page names as its financial year; a drop-down's choices are not one.
  function yearsOnPage() {
    const parts = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const p = n.parentElement;
      if (!p || !n.data.trim() || p.closest('select,script,style,noscript') || !p.getClientRects().length) continue;
      parts.push(n.data);
    }
    const out = new Set();
    const text = parts.join(' ').replace(/\s+/g, ' ');
    for (const m of text.matchAll(/\b(?:FY|F\.Y\.|Financial Year)\s*[-:–]*\s*(20\d\d)\s*[-–]\s*(?:20)?(\d\d)\b/gi)) {
      if ((Number(m[1]) + 1) % 100 === Number(m[2])) out.add(m[1] + '-' + m[2]);
    }
    return out;
  }
  // The years this page itself asked the portal for (inject.js keeps them), since it was opened.
  function yearsAsked() {
    const out = new Set();
    let list = [];
    try { list = JSON.parse(sessionStorage.getItem('__gstkG9') || '[]'); } catch (e) { list = []; }
    for (const x of Array.isArray(list) ? list : []) {
      if (!x || !(x.at >= performance.timeOrigin)) continue;
      const m = String(x.url || '').match(/[?&](?:ret_period|rtn_prd|fp)=(0320\d\d)\b/);
      if (m) out.add(fyOf(m[1]));
    }
    return out;
  }
  // One year, or null when the page names none or more than one.
  function pageYear() {
    const seen = yearsOnPage();
    const asked = yearsAsked();
    if (asked.size === 1) {
      const y = [...asked][0];
      return !seen.size || seen.has(y) ? y : null;
    }
    return !asked.size && seen.size === 1 ? [...seen][0] : null;
  }

  // ── the GSTIN of this login, as the portal answers it now ──
  async function loginGstin(fy) {
    const prd = '03' + (Number(fy.slice(0, 4)) + 1);
    const r = await fetch('https://return.gst.gov.in/returns/auth/api/formdetails?rtn_prd=' + prd + '&rtn_typ=GSTR9', { credentials: 'include', headers: { Accept: 'application/json' } });
    const j = await r.json();
    const g = String((j && j.data && j.data.gstin) || '').trim().toUpperCase();
    return GSTIN.test(g) ? g : null;
  }
  const db = (fn, ...args) => new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ gstk: true, fn, args }, (resp) => {
      const err = chrome.runtime.lastError;
      if (err || !resp || resp.error) reject(new Error((err && err.message) || (resp && resp.error) || 'no answer'));
      else resolve(resp.data);
    });
  });

  // { state, ... , fy, gstin, at }; state 'unknown' (why) when anything is not proven.
  async function ask() {
    const fy = pageYear();
    const at = Date.now();
    if (!fy) return { state: 'unknown', why: 'the financial year could not be read from this page', at };
    const gstin = await within(loginGstin(fy), PORTAL_MS);
    if (!gstin) return { state: 'unknown', why: 'the portal did not say whose return this is', fy, at };
    const a = await within(db('annualFilingLockState', gstin, fy), APP_MS);
    if (!a || !a.state) return { state: 'unknown', why: 'GST Keeper did not answer', fy, gstin, at };
    return Object.assign({}, a, { fy, gstin, at });
  }

  // ── what is shown ──
  let host = null;
  const close = () => { if (host) { host.remove(); host = null; } };
  const el = (tag, css, text) => { const e = document.createElement(tag); e.style.cssText = css; if (text != null) e.textContent = text; return e; };
  function open(css) {
    close();
    host = document.createElement('div');
    host.id = 'gstk-annual-guard';
    host.style.cssText = 'position:fixed;z-index:2147483647;' + css;
    const box = host.attachShadow({ mode: 'open' });
    document.documentElement.appendChild(host);
    return box;
  }
  function note(text, ms) {
    const box = open('right:16px;bottom:16px;max-width:380px');
    box.appendChild(el('div', 'background:#1e3a5f;color:#fff;font:13px/1.5 system-ui,sans-serif;padding:10px 14px;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.3)', text));
    const mine = host;
    if (ms) setTimeout(() => { if (host === mine) close(); }, ms);
  }
  const BTN = 'font:600 13px system-ui,sans-serif;border-radius:6px;padding:8px 14px;cursor:pointer;';
  function stop(a, goOn) {
    const box = open('inset:0;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center');
    const card = el('div', 'background:#fff;color:#0f172a;font:14px/1.5 system-ui,sans-serif;width:min(480px,92vw);border-radius:10px;padding:20px 22px;box-shadow:0 12px 40px rgba(0,0,0,.4)');
    card.setAttribute('role', 'alertdialog');
    card.appendChild(el('div', 'font-weight:700;font-size:16px;color:#b91c1c;margin-bottom:8px', 'Not locked in GST Keeper'));
    card.appendChild(el('div', 'margin-bottom:10px', 'GSTR-9 and GSTR-9C are filed only after the working is reviewed and locked.'));
    for (const [k, v] of [['Client', a.client], ['GSTIN', a.gstin], ['Financial year', a.fy], ['Stage now', STAGE[a.stage] || 'Not locked'], ['Waiting on', a.waiting_on]]) {
      if (!v) continue;
      const row = el('div', 'display:flex;gap:10px;font-size:13px');
      row.appendChild(el('span', 'width:110px;color:#64748b;flex:none', k));
      row.appendChild(el('span', 'font-weight:600', String(v)));
      card.appendChild(row);
    }
    const foot = el('div', 'display:flex;gap:8px;justify-content:flex-end;margin-top:16px');
    const shut = el('button', BTN + 'background:#fff;color:#0f172a;border:1px solid #cbd5e1', 'Close');
    shut.addEventListener('click', close);
    if (a.mode === 'warn') {
      card.appendChild(el('div', 'margin:12px 0 4px;font-size:13px', 'To file it before the lock, say why. The reason is recorded with your name.'));
      const why = el('textarea', 'width:100%;box-sizing:border-box;height:64px;font:13px system-ui,sans-serif;border:1px solid #cbd5e1;border-radius:6px;padding:6px 8px');
      why.setAttribute('aria-label', 'Reason');
      const go = el('button', BTN + 'background:#1e3a5f;color:#fff;border:1px solid #1e3a5f', 'Go on with this reason');
      const said = el('div', 'color:#b91c1c;font-size:12px;min-height:18px');
      go.addEventListener('click', async () => {
        const reason = why.value.trim();
        if (reason.length < 10) { said.textContent = 'Type at least 10 characters.'; return; }
        go.disabled = true;
        // Recorded or not, the reason is given: a database that does not answer stops nobody.
        await within(db('annualFilingWarningPassed', a.gstin, a.fy, reason), APP_MS);
        close();
        goOn();
      });
      card.append(why, said);
      foot.append(shut, go);
    } else {
      card.appendChild(el('div', 'margin-top:12px;font-size:13px', 'Lock it in GST Keeper (Annual Return, Review, Sign-off & lock), then press the button again. If it must be filed before the lock, a person with that permission can allow it there with a reason.'));
      foot.append(shut);
    }
    card.appendChild(foot);
    box.appendChild(card);
    shut.focus();
  }

  // ── the press ──
  const label = (e) => String((e.tagName === 'INPUT' ? e.value : e.textContent) || '').toUpperCase().replace(/[\s-]+/g, '');
  function heldButton(target) {
    let e = target && target.nodeType === 1 ? target : target && target.parentElement;
    for (let i = 0; e && i < 4; i += 1, e = e.parentElement) {
      if (/^(BUTTON|A|INPUT)$/.test(e.tagName) || e.hasAttribute('ng-click') || e.hasAttribute('data-ng-click')) {
        if (HELD.has(label(e))) return e;
      }
    }
    return null;
  }

  let known = null; // the last answer
  let busy = false;
  let replaying = false;
  let passUntil = 0; // after a press was let go on without an answer, or with a reason
  const letsGo = (a) => !!a && a.state !== 'not_locked' && a.state !== 'unknown';

  function press(btn) {
    if (!btn.isConnected) { note('Press the button again.', 6000); return; }
    replaying = true;
    try { btn.click(); } finally { replaying = false; }
  }

  window.addEventListener('click', (ev) => {
    let btn = null;
    try {
      if (replaying || !annualPage()) return;
      if (host && ev.composedPath().includes(host)) return;
      btn = heldButton(ev.target);
      if (!btn || btn.disabled) return;
      const now = Date.now();
      if (now < passUntil) return;
      if (letsGo(known) && now - known.at < FRESH_MS && known.fy === pageYear() && known.path === location.pathname) return;
    } catch (e) { return; }
    ev.preventDefault();
    ev.stopImmediatePropagation();
    if (busy) return;
    busy = true;
    note('Checking the lock in GST Keeper…');
    within(ask(), PORTAL_MS + APP_MS + 1000).then((a) => {
      busy = false;
      known = a ? Object.assign(a, { path: location.pathname }) : null;
      if (a && a.state === 'not_locked') {
        stop(a, () => { passUntil = Date.now() + 15 * 60000; press(btn); });
        return;
      }
      close();
      if (!letsGo(a)) {
        passUntil = Date.now() + FRESH_MS;
        note('GST Keeper could not check the lock: ' + ((a && a.why) || 'no answer in time') + '. The portal goes on. See that the working is locked.', 12000);
      }
      press(btn);
    }).catch(() => { busy = false; passUntil = Date.now() + FRESH_MS; try { close(); } catch (e) { /* nothing shown */ } press(btn); });
  }, true);

  // The portal's own pop-up pulls the cursor back to itself: not while the reason is typed.
  window.addEventListener('focusin', (ev) => { if (host && ev.target === host) ev.stopImmediatePropagation(); }, true);
})();
