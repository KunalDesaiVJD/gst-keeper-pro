// 0.19.6: vendor e-invoice status on the IRP's public "Search > e-Invoice
// Status of Taxpayer" (https://einvoice1.gst.gov.in, mode einvoice_status), the
// Vendor GSTIN Risk report's e-invoice Pull. No GST portal login: the tab opens
// the IRP, follows the menu's link (else /Others/EinvEnabled), types each GSTIN,
// waits up to 120 s for the CAPTCHA box to hold a value (filled by the firm's
// own CAPTCHA extension or a person, never by GST Keeper), presses Go, reads the
// answer by its labels and saves one vendor_einvoice_lookups row per GSTIN.
// The IRP page is NOT confirmed live: the fake IRP below is a plausible layout.
// The REAL background.js and content.js in Node VM contexts, a stubbed
// chrome.* API, a fake database and a fake IRP with a small DOM.
//   node test/24-einvoice-status.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const extDir = new URL('../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, extDir), 'utf8');
const DB = 'https://db.test';
const ANON = 'anon-key';
const GITA = '10000000-0000-0000-0000-000000000002';
const RUN = '20000000-0000-0000-0000-000000000004';
const CLIENT = '30000000-0000-0000-0000-000000000001';
const ORIGIN = 'https://einvoice1.gst.gov.in';
const HOME = ORIGIN + '/';
const STATUS = ORIGIN + '/Others/EinvEnabled';
const VERSION = JSON.parse(read('manifest.json')).version;

// ── The fake database (background.js) ─────────────────────────────────────
const calls = [];
let lookupsDown = false;
async function dbFetch(url, init = {}) {
  const u = String(url);
  const method = init.method || 'GET';
  const body = init.body ? JSON.parse(init.body) : null;
  calls.push({ method, url: u, body, headers: { ...(init.headers || {}) } });
  if (u.startsWith(DB + '/rest/v1/clients?id=eq.') && method === 'GET') {
    // No saved GST portal credentials: this mode needs none.
    return new Response(JSON.stringify([{ id: CLIENT, name: 'FICTIONAL FABRICS', gstin: '24ABCDE1234F1Z5', gst_user_id: null, selected_returns: [] }]), { status: 200 });
  }
  if (u.startsWith(DB + '/rest/v1/vendor_einvoice_lookups') && method === 'POST') {
    return lookupsDown ? new Response('{"message":"down"}', { status: 503 }) : new Response(null, { status: 201 });
  }
  if (u.startsWith(DB + '/rest/v1/vendor_lookup_runs?id=eq.') && method === 'PATCH') return new Response(null, { status: 204 });
  if (u.startsWith(DB + '/rest/v1/vendor_lookup_runs?id=eq.') && method === 'GET') return new Response(JSON.stringify([{ detail: { action: 'pull', kind: 'einvoice_status' } }]), { status: 200 });
  throw new Error('fake database has no route for ' + method + ' ' + u);
}

// ── chrome.* shared by the background worker and the page ──────────────────
const storage = {};
let bgListener = null;
const tabsOpened = [];
const clone = (v) => JSON.parse(JSON.stringify(v));
const local = {
  get: async (k) => {
    if (k == null) return clone(storage);
    const out = {};
    for (const key of (Array.isArray(k) ? k : [k])) if (key in storage) out[key] = clone(storage[key]);
    return out;
  },
  set: async (o) => { for (const [k, v] of Object.entries(o)) storage[k] = clone(v); },
  remove: async (k) => { for (const key of (Array.isArray(k) ? k : [k])) delete storage[key]; },
};
const chromeFor = (tabId) => ({
  storage: { local, onChanged: { addListener() {}, removeListener() {} } },
  runtime: {
    getManifest: () => JSON.parse(read('manifest.json')),
    sendMessage: (msg, cb) => { bgListener(msg, { tab: { id: tabId }, url: tabId === 1 ? 'https://services.gst.gov.in/services/auth/' : 'https://gst.vjdesai.com/' }, (resp) => cb && cb(resp)); },
    onMessage: { addListener: (fn) => { bgListener = fn; } },
    getContexts: async () => [],
    lastError: null,
  },
  alarms: { create() {}, clear() {}, onAlarm: { addListener() {} } },
  downloads: { onCreated: { addListener() {} }, onChanged: { addListener() {} }, search: async () => [] },
  notifications: { create() {}, onClicked: { addListener() {} } },
  tabs: { create: async (o) => { tabsOpened.push(o && o.url); return { id: 1 }; }, update: async () => ({ id: 1, windowId: 1 }), onRemoved: { addListener() {} } },
  windows: { update: async () => ({}) },
  declarativeNetRequest: { updateDynamicRules: async () => {} },
});
const bg = vm.createContext({
  chrome: chromeFor(null), fetch: dbFetch, console, URL, Response, setTimeout, clearTimeout, setInterval, clearInterval,
  atob, btoa, TextEncoder, Uint8Array, ArrayBuffer, Date, Math, JSON, Promise, Error, Map, Set,
});
bg.globalThis = bg;
bg.importScripts = () => { bg.GSTK_CONFIG = { SUPABASE_URL: DB, SUPABASE_ANON_KEY: ANON, APP_ORIGINS: ['https://gst.vjdesai.com'] }; };
vm.runInContext(read('background.js'), bg, { filename: 'background.js' });
const bgCall = (fn, ...args) => new Promise((resolve) => bgListener({ gstk: true, fn, args }, {}, resolve));

// ── A small DOM ────────────────────────────────────────────────────────────
const banners = [];
class TextNode { constructor(t) { this.t = String(t); this.parentElement = null; } get textContent() { return this.t; } }
function parseSel(sel) {
  return sel.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = s.match(/^([a-zA-Z0-9*]+)?(.*)$/);
    const parts = { tag: m[1] && m[1] !== '*' ? m[1].toUpperCase() : null, ids: [], cls: [], attrs: [] };
    const rx = /#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]/g;
    let t;
    while ((t = rx.exec(m[2]))) {
      if (t[1]) parts.ids.push(t[1]); else if (t[2]) parts.cls.push(t[2]); else parts.attrs.push([t[3], t[4]]);
    }
    return parts;
  });
}
const matchOne = (el, p) => (!p.tag || el.tagName === p.tag) && p.ids.every((i) => el.id === i)
  && p.cls.every((c) => String(el.className || '').split(/\s+/).includes(c))
  && p.attrs.every(([k, v]) => { const a = el.getAttribute(k); return v === undefined ? a != null : String(a) === v; });
class El {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.id = attrs.id || '';
    this.className = attrs.class || '';
    this.name = attrs.name || '';
    this.type = attrs.type || (this.tagName === 'INPUT' ? 'text' : undefined);
    this._value = attrs.value || '';
    this.hidden = !!attrs.hidden;
    this.disabled = false;
    this.childNodes = [];
    this.parentElement = null;
    this.listeners = {};
    this.style = {};
  }
  get value() { return this._value; }
  set value(v) { this._value = String(v); if (this.onValue) this.onValue(this._value); }
  get children() { return this.childNodes.filter((n) => n instanceof El); }
  get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
  set textContent(v) {
    this.childNodes = [new TextNode(v)];
    if (this.id === 'gstk-banner') banners.push(String(v));
  }
  get innerText() { return this.textContent; }
  get outerHTML() {
    const at = [this.id ? ` id="${this.id}"` : '', this.className ? ` class="${this.className}"` : '', this.name ? ` name="${this.name}"` : ''].join('');
    return `<${this.tagName.toLowerCase()}${at}>${this.childNodes.map((n) => (n instanceof El ? n.outerHTML : n.textContent)).join('')}</${this.tagName.toLowerCase()}>`;
  }
  contains(o) { for (let e = o; e; e = e.parentElement) if (e === this) return true; return false; }
  set innerHTML(v) { this.childNodes = [new TextNode(String(v).replace(/<[^>]*>/g, ' '))]; }
  get connected() { let e = this; while (e.parentElement) e = e.parentElement; return e.tagName === 'HTML'; }
  get offsetParent() { for (let e = this; e; e = e.parentElement) if (e.hidden) return null; return this.connected ? {} : null; }
  getClientRects() { return this.offsetParent ? [{}] : []; }
  get previousElementSibling() { const p = this.parentElement; if (!p) return null; const ch = p.children; return ch[ch.indexOf(this) - 1] || null; }
  get nextElementSibling() { const p = this.parentElement; if (!p) return null; const ch = p.children; return ch[ch.indexOf(this) + 1] || null; }
  get href() { return this.attrs.href ? new URL(this.attrs.href, ORIGIN).href : ''; }
  getAttribute(k) { if (k === 'id') return this.id || null; if (k === 'class') return this.className || null; if (k === 'name') return this.name || null; if (k === 'type') return this.type || null; return k in this.attrs ? this.attrs[k] : null; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); }
  appendChild(k) { if (typeof k === 'string') k = new TextNode(k); if (k.parentElement) k.parentElement.removeChild(k); k.parentElement = this; this.childNodes.push(k); return k; }
  append(...ks) { for (const k of ks) this.appendChild(k); }
  removeChild(k) { this.childNodes = this.childNodes.filter((n) => n !== k); k.parentElement = null; }
  remove() { if (this.parentElement) this.parentElement.removeChild(this); }
  clear() { for (const c of [...this.childNodes]) { if (c instanceof El) c.parentElement = null; } this.childNodes = []; }
  descendants() { const out = []; const walk = (e) => { for (const c of e.children) { out.push(c); walk(c); } }; walk(this); return out; }
  querySelectorAll(sel) { const ps = parseSel(sel); return this.descendants().filter((e) => ps.some((p) => matchOne(e, p))); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  closest(sel) { const ps = parseSel(sel); for (let e = this; e; e = e.parentElement) if (ps.some((p) => matchOne(e, p))) return e; return null; }
  addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
  removeEventListener() {}
  dispatchEvent(e) { for (const f of this.listeners[e.type] || []) f(e); return true; }
  click() { this.dispatchEvent({ type: 'click' }); }
  focus() {}
  blur() {}
}
const h = (tag, attrs = {}, ...kids) => { const e = new El(tag, attrs); for (const k of kids.flat()) if (k != null) e.appendChild(k); return e; };
function makeDocument() {
  const html = new El('html');
  const body = new El('body');
  html.appendChild(body);
  return {
    documentElement: html, body,
    querySelector: (s) => html.querySelector(s),
    querySelectorAll: (s) => html.querySelectorAll(s),
    getElementById: (id) => html.descendants().find((e) => e.id === id) || null,
    createElement: (t) => new El(t),
    addEventListener() {},
    banner: () => { const b = html.descendants().find((e) => e.id === 'gstk-banner'); return b ? b.textContent : ''; },
  };
}

// ── The fake IRP (a plausible layout, not confirmed live) ──────────────────
const V1 = '27AAACR5055K1Z7'; // enabled, Yes, from 01/10/2020
const V2 = '24BBBBB1111B1Z1'; // not enabled, an exemption declaration
const V3 = '29AAAAA0000A1Z0'; // the IRP has no such GSTIN
const V4 = '27CCCCC3333C1Z3'; // enabled, said in a sentence (dd-Mon-yyyy)
const V5 = '27DDDDD4444D1Z4'; // an answer the extension does not know
let P;
const resetIrp = (over = {}) => { P = { flow: 'post', noLink: false, noForm: false, kind: {}, pending: null, presses: [], ...over }; };
const kindOf = (g) => P.kind[g] || (g === V1 ? 'yes' : g === V2 ? 'no' : g === V3 ? 'nf' : g === V4 ? 'sentence' : g === V5 ? 'odd' : 'yes');
function resultFor(g, cap) {
  if (cap === 'WRONG') return [h('span', { class: 'text-danger' }, 'Invalid Captcha. Please try again.')];
  const k = kindOf(g);
  const row = (l, v) => h('tr', {}, h('td', {}, l), h('td', {}, v));
  if (k === 'yes') {
    return [h('table', { class: 'table', id: 'resultTable' }, h('tbody', {}, row('GSTIN', g), row('Legal Name', 'FICTIONAL STEEL PRIVATE LIMITED'),
      row('Trade Name', 'FICTIONAL STEEL'), row('e-Invoice Enabled', 'Yes'), row('Enabled From', '01/10/2020')))];
  }
  if (k === 'no') {
    return [h('table', { class: 'table', id: 'resultTable' }, h('tbody', {}, row('GSTIN', g), row('Legal Name', 'FICTIONAL TRADERS'),
      row('e-Invoice Enabled', 'No'), row('Exemption Declaration', 'Declaration of exemption filed on 05/04/2023')))];
  }
  if (k === 'nf') return [h('div', { class: 'alert alert-danger' }, 'Invalid GSTIN. The GSTIN is not found.')];
  if (k === 'liveNo' || k === 'liveYes') {
    // The live IRP of 30 Nov 2026 (Kunal's screenshot): a "GSTIN Details" title row, a header row of
    // TD cells, the data row; then the "Notified AATO with dates" table.
    const td = (t) => h('td', {}, t);
    const status = k === 'liveNo' ? 'This Taxpayer is NOT ENABLED for E-Invoice' : 'This Taxpayer is ENABLED for E-Invoice';
    const aato = [['Above Rs 500 Cr', '01-10-2020'], ['Rs 100 Cr to Rs 500 Cr', '01-01-2021'], ['Rs 50 Cr to Rs 100 Cr', '01-04-2021'], ['Rs 20 Cr to Rs 50 Cr', '01-04-2022'],
      ['Rs 10 Cr to Rs 20 Cr', '01-10-2022'], ['Rs 5 Cr to Rs 10 Cr', '01-08-2023'], ['Less than 5 Cr', 'OPTIONAL']];
    return [
      h('table', { class: 'table' }, h('tbody', {}, h('tr', {}, h('th', { colspan: '4' }, 'GSTIN Details')),
        h('tr', {}, td('GSTIN'), td('Trade Name'), td('Type'), td('Status')),
        h('tr', {}, td(g), td('V J DESAI & CO. LLP'), td('Regular'), td(status)))),
      h('table', { class: 'table' }, h('tbody', {}, h('tr', {}, h('th', { colspan: '2' }, 'NOTIFIED AATO WITH DATES')),
        h('tr', {}, td('AATO'), td('Date of E-Invoicing')), ...aato.map(([a, dt]) => h('tr', {}, td(a), td(dt))))),
    ];
  }
  if (k === 'sentence') return [h('div', { class: 'result' }, h('p', {}, 'The GSTIN ' + g + ' is enabled for e-invoicing from 01-Oct-2022.'))];
  return [h('div', { class: 'result' }, h('p', {}, 'Service is temporarily busy. Please try after some time.'))];
}
function buildPage(href, W, nav) {
  const doc = W.document;
  const u = new URL(href);
  const menu = () => h('nav', { class: 'navbar' }, h('ul', {}, h('li', {}, h('a', { href: '#' }, 'Search'),
    P.noLink ? null : h('ul', { class: 'dropdown-menu', hidden: true },
      h('li', {}, h('a', { href: '/Others/GSTINSearch' }, 'GSTIN Details')),
      h('li', {}, h('a', { href: '/Others/EinvEnabled' }, 'e-Invoice Status of Taxpayer'))))));
  if (u.pathname === '/') {
    // The IRP's own login form: GST Keeper never touches it.
    doc.body.append(menu(), h('form', { id: 'loginForm' }, h('label', {}, 'Username'), h('input', { id: 'txtUserName', name: 'UserName' }),
      h('label', {}, 'Password'), h('input', { id: 'txtPassword', type: 'password', name: 'Password' }),
      h('input', { id: 'captcha', name: 'CaptchaCode', placeholder: 'Enter Captcha' }), h('button', { type: 'submit' }, 'Login')));
    return;
  }
  if (u.pathname !== '/Others/EinvEnabled' || P.noForm) { doc.body.append(menu(), h('div', { class: 'container' }, h('p', {}, 'The page you are looking for is not available.'))); return; }
  // P.live: the boxes carry no words of their own; "GSTIN:* :" sits in the cell beside the box.
  const input = P.live ? h('input', { id: 'txt1', name: 'f1' }) : h('input', { id: 'Gstin', name: 'Gstin', placeholder: 'Enter GSTIN' });
  const cap = P.live ? h('input', { id: 'txt2', name: 'f2' }) : h('input', { id: 'CaptchaCode', name: 'CaptchaCode', placeholder: 'Enter Captcha' });
  const btn = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Go');
  const result = h('div', { id: 'resultArea' });
  W.captchaBox = cap; W.gstinBox = input;
  if (P.live) {
    doc.body.append(menu(), h('div', { class: 'container' }, h('h4', {}, 'Status of E-Invoice enablement of Taxpayer'),
      h('form', { id: 'f' }, h('div', { class: 'row' }, h('div', { class: 'col' }, 'GSTIN:* :'), h('div', { class: 'col' }, input)),
        h('div', { class: 'row' }, h('div', { class: 'col' }, h('img', { id: 'img1' })), h('div', { class: 'col' }, cap)),
        btn, h('button', { type: 'button', class: 'btn btn-danger' }, 'Exit')), result));
  } else doc.body.append(menu(), h('div', { class: 'container' }, h('h4', {}, 'e-Invoice Status of Taxpayer'),
    h('form', { id: 'einvForm' }, h('label', { for: 'Gstin' }, 'GSTIN'), input, h('label', { for: 'CaptchaCode' }, 'Captcha'), h('img', { id: 'captchaImg' }), cap, btn), result));
  if (P.pending) {
    // The page the IRP sends back after Go (a form post): the answer under the form.
    input._value = P.pending.g;
    result.append(...resultFor(P.pending.g, P.pending.cap));
    P.pending = null;
  }
  btn.addEventListener('click', () => {
    const g = String(input.value || '').trim().toUpperCase();
    const c = String(cap.value || '').trim();
    P.presses.push({ g, cap: c });
    if (!c) { result.clear(); result.append(h('span', { class: 'field-validation-error' }, 'Please enter captcha')); return; }
    if (P.flow === 'post') { P.pending = { g, cap: c }; nav(STATUS); return; }
    setTimeout(() => { result.clear(); result.append(...resultFor(g, c)); cap._value = ''; }, 2);
  });
}

// ── One page load of the tab: content.js (the page's timers die on navigation) ──
const contentSrc = read('content.js');
let curPage = null;
const sleeps = [];
const gstkCalls = [];
async function runPage(href) {
  const document = makeDocument();
  let nav = null;
  let resolveNav;
  const navP = new Promise((r) => { resolveNav = r; });
  const setNav = (v) => { if (!nav) { nav = new URL(v, href).href; resolveNav(); } };
  const location = {
    get href() { return href; }, set href(v) { setNav(v); }, assign: setNav, replace: setNav,
    get hostname() { return new URL(href).hostname; }, get pathname() { return new URL(href).pathname; }, get origin() { return new URL(href).origin; },
    reload() { setNav(href); },
  };
  const W = { location, document };
  buildPage(href, W, setNav);
  curPage = { document, W, href };
  // A navigation unloads the page: its timers never fire again.
  const pageTimeout = (fn, ms, ...a) => { if (nav) return 0; if (ms >= 1000) sleeps.push(ms); return setTimeout(() => { if (!nav) fn(...a); }, ms > 50 ? 1 : ms); };
  const ss = new Map();
  const stub = (name, v = null) => async (...args) => { gstkCalls.push({ name, args }); return v; };
  const sandbox = {
    console, setTimeout: pageTimeout, clearTimeout, setInterval, clearInterval,
    Promise, JSON, Math, Date, Number, String, Object, Array, Response,
    fetch: async (u) => { gstkCalls.push({ name: 'fetch', args: [String(u)] }); throw new Error('no page fetch in this mode'); },
    Map, Set, RegExp, Error, isFinite, parseInt, parseFloat, URL, encodeURIComponent, Blob: class {}, File: class {},
    Event: class { constructor(t) { this.type = t; } },
    getComputedStyle: () => ({ visibility: 'visible', display: 'block' }),
    sessionStorage: { getItem: (k) => (ss.has(k) ? ss.get(k) : null), setItem: (k, v) => ss.set(k, String(v)), removeItem: (k) => ss.delete(k) },
    chrome: chromeFor(1), document, location,
    GSTKdb: {
      whoami: async () => ({ tabId: 1 }), logClientSync: stub('logClientSync'), logStep: stub('logStep'),
      getPortalPassword: stub('getPortalPassword'), focusTab: async () => true, backgroundTab: async () => true,
      pwRefusalClear: stub('pwRefusalClear'), pwRefusalSet: stub('pwRefusalSet'), loginIssueSet: stub('loginIssueSet'), clearCaptchaNotice: stub('clearCaptchaNotice'),
      saveVendorEinvoiceLookup: (row) => new Promise((resolve, reject) => bgListener({ gstk: true, fn: 'saveVendorEinvoiceLookup', args: [row] }, { tab: { id: 1 }, url: 'https://services.gst.gov.in/services/auth/' },
        (resp) => (resp && resp.error ? reject(new Error(resp.error)) : resolve(resp && resp.data)))),
      updateVendorLookupRun: (id, p) => new Promise((resolve, reject) => bgListener({ gstk: true, fn: 'updateVendorLookupRun', args: [id, p] }, { tab: { id: 1 }, url: 'https://services.gst.gov.in/services/auth/' },
        (resp) => (resp && resp.error ? reject(new Error(resp.error)) : resolve(resp && resp.data)))),
    },
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox; sandbox.self = sandbox;
  sandbox.addEventListener = () => {}; sandbox.removeEventListener = () => {}; sandbox.postMessage = () => {};
  sandbox.atob = atob; sandbox.btoa = btoa;
  const done = vm.runInNewContext(contentSrc, vm.createContext(sandbox), { filename: 'content.js' });
  await Promise.race([done, navP]);
  await new Promise((r) => setTimeout(r, 10));
  return { document, nav };
}
async function drive(href, max = 40) {
  const visits = [];
  let r = null;
  for (let i = 0; i < max; i++) {
    visits.push(href);
    r = await runPage(href);
    if (!storage.gstk_active_job) return { visits, doc: r.document, end: 'done' };
    if (r.nav) href = r.nav;
    else return { visits, doc: r.document, end: 'stuck' };
  }
  return { visits, doc: r && r.document, end: 'overflow' };
}
// The firm's CAPTCHA extension (or a person): fills the box once the GSTIN is typed.
let capN = 0;
function captchaFiller(first) {
  let used = false;
  return setInterval(() => {
    const cp = curPage;
    if (!cp || !cp.W.captchaBox || !cp.W.gstinBox) return;
    if (cp.W.gstinBox.value && !cp.W.captchaBox.value) {
      cp.W.captchaBox._value = (!used && first) ? first : 'K' + (++capN) + 'XYZ';
      used = true;
    }
  }, 5);
}

let fail = 0;
const ok = (cond, name, info) => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (cond || info === undefined ? '' : '\n     ' + JSON.stringify(info, null, 1).slice(0, 2500))); if (!cond) fail++; };
const reset = (over) => {
  calls.length = 0; sleeps.length = 0; banners.length = 0; gstkCalls.length = 0; tabsOpened.length = 0; lookupsDown = false;
  for (const k of Object.keys(storage)) delete storage[k];
  resetIrp(over);
};
const rows = () => calls.filter((c) => c.method === 'POST' && c.url.startsWith(DB + '/rest/v1/vendor_einvoice_lookups')).map((c) => c.body[0]);
const runPatches = () => calls.filter((c) => c.method === 'PATCH' && c.url.startsWith(DB + '/rest/v1/vendor_lookup_runs?id=eq.')).map((c) => ({ url: c.url, ...c.body, headers: c.headers }));
const lastRun = () => runPatches().reduce((acc, p) => ({ ...acc, ...p }), {});
const now = Date.now();
const job = (extra) => ({ mode: 'einvoice_status', step: 'einvoice_status', idx: 0, startedAt: now, lastActivityAt: now, tabId: 1, actorId: GITA,
  clients: [{ clientId: CLIENT, creds: { name: 'FICTIONAL FABRICS', gstin: '24ABCDE1234F1Z5' } }], period: '', periods: [''], periodIdx: 0, vendorRunId: RUN, ...extra });
const noPortal = () => !gstkCalls.some((c) => ['logClientSync', 'logStep', 'getPortalPassword', 'pwRefusalSet', 'pwRefusalClear', 'loginIssueSet', 'fetch'].includes(c.name));
const COLS = ['gstin', 'status', 'error', 'source', 'extension_version', 'looked_up_by', 'via_client_id', 'run_id', 'enabled', 'enabled_on', 'status_text', 'legal_name', 'exemption_note', 'payload'];

// 1. Background: the Pull opens the IRP (no portal login, no saved credentials needed).
reset();
let resp = await bgCall('startSectionPull', { clientId: CLIENT, mode: 'einvoice_status', gstins: [V1, ' ' + V2.toLowerCase() + ' ', 'NOT-A-GSTIN', V3], actorId: GITA, run_id: RUN });
const started = storage.gstk_active_job;
ok(resp && resp.ok && started && started.mode === 'einvoice_status' && started.step === 'einvoice_status' && started.actorId === GITA && started.vendorRunId === RUN && !started.runId,
  'start: an einvoice_status job, straight at its step (no login), naming the app user and the run', { resp, started });
ok(JSON.stringify(started.gstins) === JSON.stringify([V1, V2, V3]) && started.clients[0].clientId === CLIENT && !started.clients[0].creds.user,
  'start: the GSTINs upper-cased, the malformed one left out; the client named, no portal user', started);
ok(tabsOpened.length === 1 && /^https:\/\/einvoice1\.gst\.gov\.in\//.test(tabsOpened[0]), 'start: the tab opens the IRP, never services.gst.gov.in', tabsOpened);
const pick = runPatches()[0] || {};
ok(pick.status === 'started' && pick.stage === 'irp_search_page' && pick.extension_version === VERSION && !!pick.heartbeat_at && pick.headers['x-gst-actor'] === GITA,
  'start: the run is started (stage irp_search_page, this version), naming the app user', pick);
reset();
await bgCall('startSectionPull', { clientId: CLIENT, mode: 'einvoice_status', gstins: Array.from({ length: 600 }, (_, i) => '27AAAAA' + String(i).padStart(4, '0') + 'A1Z5'), run_id: 'nope' });
ok(storage.gstk_active_job.gstins.length === 500 && !('vendorRunId' in storage.gstk_active_job) && runPatches().length === 0, 'start: at most 500 GSTINs; a run id that is not a UUID is ignored', storage.gstk_active_job.gstins.length);
// gstin_search's start is as before (still the portal login).
reset();
await bgCall('startSectionPull', { clientId: CLIENT, mode: 'gstin_search', gstins: [V1] }).catch(() => null);
ok(!storage.gstk_active_job || (storage.gstk_active_job.mode === 'gstin_search' && storage.gstk_active_job.step === 'login'), 'start: gstin_search is unchanged (no credentials: refused as before)', storage.gstk_active_job);

// 2. saveVendorEinvoiceLookup: only the table's columns, the source fixed, bad values nulled.
reset();
storage.gstk_active_job = job();
resp = await bgCall('saveVendorEinvoiceLookup', {
  gstin: V1.toLowerCase(), status: 'ok', enabled: true, enabled_on: '2020-10-01', status_text: 'e-Invoice Enabled: Yes', legal_name: 'X', exemption_note: null,
  looked_up_by: GITA, via_client_id: CLIENT, run_id: RUN, payload: { a: 1 }, error: null,
  source: 'something_else', trade_name: 'no such column', filings: [], looked_up_at: '2026-01-01', id: 'x', reg_status: 'Active',
});
let posted = rows()[0] || {};
const post0 = calls.find((c) => c.url.startsWith(DB + '/rest/v1/vendor_einvoice_lookups')) || { headers: {} };
ok(resp && resp.ok && Object.keys(posted).every((k) => COLS.includes(k)) && posted.source === 'irp_einvoice_status' && posted.gstin === V1 && posted.extension_version === VERSION
  && posted.enabled === true && posted.enabled_on === '2020-10-01' && posted.run_id === RUN && posted.via_client_id === CLIENT,
  'save: only the whitelisted columns, source irp_einvoice_status, the version filled in', posted);
ok(post0.headers['x-gst-source'] === 'extension' && post0.headers['x-gst-actor'] === GITA && post0.headers.apikey === ANON, 'save: x-gst-source / x-gst-actor on the insert', post0.headers);
calls.length = 0;
await bgCall('saveVendorEinvoiceLookup', { gstin: V2, status: 'ok', enabled: 'Yes', enabled_on: '01/10/2020', via_client_id: 'c1', looked_up_by: 'someone', run_id: 'bad' });
posted = rows()[0] || {};
ok(posted.enabled === null && posted.enabled_on === null && posted.via_client_id === null && posted.looked_up_by === null && !('run_id' in posted),
  'save: a non-boolean enabled, a non-ISO date, non-UUID ids are nulled (run_id left out)', posted);
calls.length = 0;
const bad1 = await bgCall('saveVendorEinvoiceLookup', { gstin: 'ABC', status: 'ok' });
const bad2 = await bgCall('saveVendorEinvoiceLookup', { gstin: V1, status: 'maybe' });
ok(bad1.error && bad2.error && rows().length === 0, 'save: a bad GSTIN or status is refused', [bad1, bad2]);

// 3. The flow (the IRP posts the form back): home, the menu's link, then each GSTIN on a fresh page.
reset();
storage.gstk_active_job = job({ gstins: [V1, V2, V3] });
let filler = captchaFiller();
let d = await drive(HOME);
clearInterval(filler);
let r = rows();
ok(d.end === 'done' && d.visits[0] === HOME && d.visits[1] === STATUS, 'flow: from the IRP home to the menu\'s e-Invoice Status of Taxpayer page', d.visits);
ok(r.length === 3 && r.map((x) => x.gstin + ':' + x.status).join() === [V1 + ':ok', V2 + ':ok', V3 + ':not_found'].join(), 'flow: one row per GSTIN, in order', r.map((x) => [x.gstin, x.status, x.error]));
const a = r[0] || {};
ok(a.enabled === true && a.enabled_on === '2020-10-01' && a.status_text === 'e-Invoice Enabled: Yes' && a.legal_name === 'FICTIONAL STEEL PRIVATE LIMITED' && a.exemption_note === null,
  'enabled Yes: enabled, the date as ISO, the page\'s own words, the legal name', a);
ok(a.payload && a.payload.page === STATUS && a.payload.not_confirmed_live === true && a.payload.read.pairs.some((p) => p.label === 'e-Invoice Enabled' && p.value === 'Yes')
  && a.payload.read.pairs.some((p) => p.label === 'Enabled From' && p.value === '01/10/2020') && a.payload.served_by === 'irp_public',
  'enabled Yes: payload keeps the raw label / value pairs and the page', a.payload);
ok(a.looked_up_by === GITA && a.via_client_id === CLIENT && a.run_id === RUN && a.extension_version === VERSION && a.source === 'irp_einvoice_status' && Object.keys(a).every((k) => COLS.includes(k)),
  'rows: who asked, the client, the run, the version; only the table\'s columns', a);
const b = r[1] || {};
ok(b.enabled === false && b.enabled_on === null && /No/.test(b.status_text) && b.legal_name === 'FICTIONAL TRADERS' && /Exemption Declaration: Declaration of exemption filed on 05\/04\/2023/.test(b.exemption_note || ''),
  'enabled No: not enabled, no date, the exemption declaration kept', b);
const c3 = r[2] || {};
ok(c3.status === 'not_found' && /Invalid GSTIN/.test(c3.error) && c3.enabled === null, 'not found: status not_found, the IRP\'s words', c3);
let fin = lastRun();
ok(fin.status === 'done' && fin.found === 2 && fin.not_found === 1 && fin.failed === 0 && !!fin.finished_at && fin.stop_reason === null && fin.detail.kind === 'einvoice_status',
  'run: done with the counts; the app\'s detail kept', fin);
ok(runPatches().some((x) => x.stage === 'captcha_wait') && runPatches().some((x) => x.stage === 'looking_up') && runPatches().some((x) => x.stage === 'irp_search_page'),
  'run: the stages irp_search_page, looking_up, captcha_wait', [...new Set(runPatches().map((x) => x.stage))]);
ok(P.presses.length === 3 && P.presses.every((x) => /^K\d+XYZ$/.test(x.cap)) , 'Go is pressed only once the CAPTCHA box holds a value (never filled by GST Keeper)', P.presses);
ok(banners.some((t) => /Fill the CAPTCHA on the IRP page to continue.*up to 120 s.*never fills it/.test(t)), 'banner: the CAPTCHA wait is shown in the tab', banners.filter((t) => /CAPTCHA/.test(t)).slice(0, 1));
ok(/done: 2 found, 1 not found, 0 failed/.test(d.doc.banner()), 'banner: the counts at the end', d.doc.banner());
ok(sleeps.filter((ms) => ms >= 3000 && ms < 4000).length >= 2, 'GSTINs are paced 3 to 4 s apart', sleeps);
ok(noPortal() && !d.visits.some((v) => /services\.gst\.gov\.in/.test(v)), 'no GST portal: no login, no sync log, no password or client marking, no page fetch', gstkCalls.map((x) => x.name));

// 4. The answer drawn in place (no form post), one said in a sentence; and no menu link: the known address.
reset({ flow: 'ajax', noLink: true });
storage.gstk_active_job = job({ gstins: [V4, V1] });
filler = captchaFiller();
d = await drive(HOME);
clearInterval(filler);
r = rows();
ok(d.end === 'done' && d.visits[1] === STATUS, 'no menu link: the address /Others/EinvEnabled', d.visits);
ok(r.length === 2 && r[0].status === 'ok' && r[0].enabled === true && r[0].enabled_on === '2022-10-01' && /is enabled for e-invoicing/.test(r[0].status_text) && r[0].payload.read.sentence,
  'in place: a sentence naming the GSTIN read as enabled, dd-Mon-yyyy as ISO', r[0]);
ok(r[1] && r[1].enabled === true && r[1].enabled_on === '2020-10-01' && lastRun().status === 'done', 'in place: the next GSTIN on a fresh page', r[1]);

// 5. Nobody fills the CAPTCHA: the run stops after 120 s with the reason; nothing pressed, nothing filled.
reset();
storage.gstk_active_job = job({ gstins: [V1, V2] });
let capWrites = 0;
d = await (async () => {
  const t = setInterval(() => { if (curPage && curPage.W.captchaBox && !curPage.W.captchaBox.onValue) curPage.W.captchaBox.onValue = () => { capWrites++; }; }, 1);
  try { return await drive(HOME); } finally { clearInterval(t); }
})();
fin = lastRun();
ok(d.end === 'done' && rows().length === 0 && P.presses.length === 0, 'CAPTCHA not filled: no row, Go never pressed', { rows: rows(), presses: P.presses });
ok(capWrites === 0 && curPage.W.captchaBox.value === '', 'CAPTCHA not filled: GST Keeper never wrote the CAPTCHA box', capWrites);
ok(fin.status === 'stopped' && fin.stop_reason === 'CAPTCHA not filled on the IRP search within 120 s' && fin.page_url === STATUS && /^PAGE TEXT\n/.test(fin.page_snapshot),
  'CAPTCHA not filled: the run stopped with the reason and the page', fin);
ok(/stopped: CAPTCHA not filled on the IRP search within 120 s.*2 not looked up/.test(d.doc.banner()) && noPortal(), 'CAPTCHA not filled: the banner says so; nothing on the client', d.doc.banner());

// 6. A CAPTCHA the IRP refuses: typed again (a new value), then the answer.
reset();
storage.gstk_active_job = job({ gstins: [V1] });
filler = captchaFiller('WRONG');
d = await drive(HOME);
clearInterval(filler);
r = rows();
ok(d.end === 'done' && r.length === 1 && r[0].status === 'ok' && r[0].enabled === true && r[0].payload.captcha_refused === 1
  && P.presses.length === 2 && P.presses[0].cap === 'WRONG' && P.presses[1].cap !== 'WRONG',
  'CAPTCHA refused: pressed again only with a new value, then read', { rows: r, presses: P.presses });

// 7. A page it cannot read: tried twice, an error row, the run stopped with the page snapshot.
reset();
storage.gstk_active_job = job({ gstins: [V5, V1] });
filler = captchaFiller();
d = await drive(HOME);
clearInterval(filler);
r = rows();
fin = lastRun();
ok(d.end === 'done' && r.length === 1 && r[0].status === 'error' && /could not be read/.test(r[0].error) && P.presses.filter((x) => x.g === V5).length === 2 && !P.presses.some((x) => x.g === V1),
  'unreadable: tried twice, one error row, the next GSTIN not tried', { rows: r.map((x) => [x.status, x.error]), presses: P.presses });
ok(fin.status === 'stopped' && /could not be read/.test(fin.stop_reason) && fin.page_url === STATUS && /temporarily busy/.test(fin.page_snapshot)
  && /HTML \(search form \/ result area\)/.test(fin.page_snapshot) && fin.failed === 1,
  'unreadable: the run stopped with the page address and a snapshot (text and HTML)', fin);

// 8. No search form anywhere: each address tried once, then stop with the snapshot.
reset({ noForm: true, noLink: true });
storage.gstk_active_job = job({ gstins: [V1] });
d = await drive(HOME);
fin = lastRun();
ok(d.end === 'done' && rows().length === 0 && d.visits.join() === [HOME, STATUS].join() && fin.status === 'stopped'
  && /could not find the e-Invoice Status of Taxpayer search/.test(fin.stop_reason) && /not available/.test(fin.page_snapshot),
  'no search page: the known address tried once, then stopped with the page kept', { visits: d.visits, fin });

// 9. GST Keeper does not take the rows: stop after two failed saves.
reset();
lookupsDown = true;
storage.gstk_active_job = job({ gstins: [V1, V2, V3] });
filler = captchaFiller();
d = await drive(HOME);
clearInterval(filler);
ok(rows().length === 2 && !storage.gstk_active_job && /did not take the lookups/.test(d.doc.banner()) && lastRun().status === 'stopped', 'database down: two tries, then stop', d.doc.banner());

// 10. A reload midway resumes after the last saved GSTIN.
reset();
storage.gstk_active_job = job({ gstins: [V1, V2, V3], eis: { idx: 2, ok: 2, not_found: 0, error: 0, errorsInRow: 0, saveFails: 0, pagesTried: [STATUS], pageOk: STATUS } });
filler = captchaFiller();
d = await drive(STATUS);
clearInterval(filler);
ok(rows().length === 1 && rows()[0].gstin === V3 && /done: 2 found, 1 not found/.test(d.doc.banner()), 'resume: only the GSTIN not yet done', { rows: rows().map((x) => x.gstin), b: d.doc.banner() });

// 10b. The live IRP's layout (30 Nov 2026): boxes found by the words beside them, the Status column's sentence,
// Trade Name and Type, and the Notified AATO table kept.
reset({ live: true, kind: { [V1]: 'liveNo', [V4]: 'liveYes' } });
storage.gstk_active_job = job({ gstins: [V1, V4] });
filler = captchaFiller();
d = await drive(STATUS);
clearInterval(filler);
r = rows();
const ln = r[0] || {};
ok(d.end === 'done' && r.length === 2 && ln.status === 'ok' && ln.enabled === false && ln.status_text === 'This Taxpayer is NOT ENABLED for E-Invoice'
  && ln.legal_name === 'V J DESAI & CO. LLP' && ln.enabled_on === null && ln.payload.taxpayer_type === 'Regular',
  'live page: NOT ENABLED read as not enabled, with the trade name and type', ln);
ok(Array.isArray(ln.payload.aato_table) && ln.payload.aato_table.length === 7 && ln.payload.aato_table[0].aato === 'Above Rs 500 Cr' && ln.payload.aato_table[5].date === '01-08-2023'
  && ln.payload.aato_table[6].date === 'OPTIONAL', 'live page: the Notified AATO with dates table kept', ln.payload.aato_table);
ok(r[1] && r[1].enabled === true && r[1].status_text === 'This Taxpayer is ENABLED for E-Invoice', 'live page: ENABLED read as enabled', r[1]);
ok(P.presses.length === 2 && P.presses.every((x) => /^K\d+XYZ$/.test(x.cap)), 'live page: the CAPTCHA box found without its own words, Go pressed once it holds a value', P.presses);

// 11. The manifest still reaches the IRP (host permission and the content script).
const man = JSON.parse(read('manifest.json'));
ok(man.host_permissions.includes('https://*.gst.gov.in/*') && man.content_scripts.some((cs) => cs.matches.includes('https://*.gst.gov.in/*') && cs.js.includes('content.js')),
  'manifest: einvoice1.gst.gov.in is covered by https://*.gst.gov.in/*', man.content_scripts.map((x) => x.matches));

console.log(fail ? '\n' + fail + ' FAILED' : '\nall passed');
process.exit(fail ? 1 : 0);
