// Runs in the PAGE's own JS world (world: MAIN). The portal downloads a filed
// return by building a Blob and calling URL.createObjectURL(blob) + a hidden
// click. We hook createObjectURL to capture that Blob as a base64 data URL and
// hand it to our content script via postMessage (0.21.6: to this page's own
// origin only, never '*'). (Read-only capture; we still
// return the real object URL so the portal's own download proceeds normally.)
(() => {
  const orig = URL.createObjectURL.bind(URL);
  URL.createObjectURL = function (obj) {
    try {
      if (obj instanceof Blob && obj.size > 0) {
        const fr = new FileReader();
        fr.onload = () => window.postMessage({ __gstkPdf: fr.result, size: obj.size, type: obj.type }, location.origin);
        fr.readAsDataURL(obj);
      }
    } catch (e) { /* ignore */ }
    return orig(obj);
  };
})();

// 0.11.0: GSTR-9 — keep a copy of the JSON the portal's own Annual Return /
// GSTR-9 pages load (the system-computed figures, the filed return with
// Table 7), so the extension reads exactly what the page shows instead of
// guessing API addresses (the filed-return address it guessed is refused).
// Read-only: the requests are the page's own; we only copy their answers.
// Kept in sessionStorage (same origin, survives the page's navigations; the
// content script reads it) under '__gstkG9', newest last, capped.
(() => {
  const KEY = '__gstkG9';
  const WANT = /gstr9|annualreturn|annual_return/i;
  const keep = (url, text) => {
    try {
      if (!WANT.test(String(url || ''))) return;
      let j = null;
      try { j = JSON.parse(text); } catch (e) { return; }
      if (!j || typeof j !== 'object') return;
      let list = [];
      try { list = JSON.parse(sessionStorage.getItem(KEY) || '[]'); } catch (e) { list = []; }
      list.push({ url: String(url), at: Date.now(), body: j });
      while (list.length > 40) list.shift();
      let s = JSON.stringify(list);
      while (s.length > 4_000_000 && list.length > 1) { list.shift(); s = JSON.stringify(list); }
      sessionStorage.setItem(KEY, s);
      window.postMessage({ __gstkG9: true, url: String(url) }, location.origin);
    } catch (e) { /* never disturb the page */ }
  };
  try {
    const open = XMLHttpRequest.prototype.open;
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) { this.__gstkUrl = url; return open.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () {
      try {
        if (WANT.test(String(this.__gstkUrl || ''))) {
          this.addEventListener('load', () => {
            try {
              const t = this.responseType === '' || this.responseType === 'text' ? this.responseText
                : this.responseType === 'json' ? JSON.stringify(this.response) : null;
              if (t) keep(this.responseURL || this.__gstkUrl, t);
            } catch (e) { /* ignore */ }
          });
        }
      } catch (e) { /* ignore */ }
      return send.apply(this, arguments);
    };
  } catch (e) { /* ignore */ }
  try {
    const f = window.fetch;
    if (typeof f === 'function') {
      window.fetch = function (input) {
        const p = f.apply(this, arguments);
        try {
          const url = typeof input === 'string' ? input : (input && input.url) || '';
          if (WANT.test(url)) p.then((r) => r.clone().text().then((t) => keep(r.url || url, t))).catch(() => {});
        } catch (e) { /* ignore */ }
        return p;
      };
    }
  } catch (e) { /* ignore */ }
})();

// 0.19.2: the vendor GSTIN lookup (mode gstin_search) — keep a copy of what
// the portal's own Search Taxpayer page asks and gets back (address, method,
// request body and headers, status, the answer), so the extension reads the
// JSON the page itself loaded and fits its mapping to the request the page
// really makes, instead of guessing API addresses (the guessed ones were
// refused: "Request Rejected", HTTP 403). Read-only: the requests are the
// page's own; we only copy them. services.gst.gov.in only; kept in
// sessionStorage under '__gstkGS', newest last, capped.
(() => {
  try { if (location.hostname !== 'services.gst.gov.in') return; } catch (e) { return; }
  const KEY = '__gstkGS';
  const WANT = /search|taxpayer|returndetails|goodservice|filingstatus/i;
  const keep = (method, url, status, reqBody, reqHeaders, text) => {
    try {
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch (e) { json = null; }
      const isJson = !!json && typeof json === 'object';
      const entry = {
        at: Date.now(), method: String(method || 'GET').toUpperCase(), url: String(url || ''), status: status || 0,
        reqBody: typeof reqBody === 'string' ? reqBody.slice(0, 4000) : null, reqHeaders: reqHeaders || {},
        json: isJson ? json : null, text: isJson ? null : String(text == null ? '' : text).slice(0, 3000),
      };
      let list = [];
      try { list = JSON.parse(sessionStorage.getItem(KEY) || '[]'); } catch (e) { list = []; }
      if (!Array.isArray(list)) list = [];
      list.push(entry);
      while (list.length > 30) list.shift();
      let s = JSON.stringify(list);
      while (s.length > 2000000 && list.length > 1) { list.shift(); s = JSON.stringify(list); }
      sessionStorage.setItem(KEY, s);
    } catch (e) { /* never disturb the page */ }
  };
  try {
    const open = XMLHttpRequest.prototype.open;
    const send = XMLHttpRequest.prototype.send;
    const setHeader = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.open = function (method, url) {
      try { this.__gstkGs = { method, url, headers: {} }; } catch (e) { /* ignore */ }
      return open.apply(this, arguments);
    };
    XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
      try { if (this.__gstkGs) this.__gstkGs.headers[String(k)] = String(v); } catch (e) { /* ignore */ }
      return setHeader.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (body) {
      try {
        const m = this.__gstkGs;
        if (m && WANT.test(String(m.url || ''))) {
          this.addEventListener('load', () => {
            try {
              const t = this.responseType === '' || this.responseType === 'text' ? this.responseText
                : this.responseType === 'json' ? JSON.stringify(this.response) : null;
              keep(m.method, this.responseURL || m.url, this.status, typeof body === 'string' ? body : null, m.headers, t);
            } catch (e) { /* ignore */ }
          });
        }
      } catch (e) { /* ignore */ }
      return send.apply(this, arguments);
    };
  } catch (e) { /* ignore */ }
  try {
    const f = window.fetch;
    if (typeof f === 'function') {
      window.fetch = function (input, init) {
        const p = f.apply(this, arguments);
        try {
          const url = typeof input === 'string' ? input : (input && input.url) || '';
          if (WANT.test(url)) {
            const method = (init && init.method) || (input && typeof input === 'object' && input.method) || 'GET';
            const headers = {};
            try {
              const h = init && init.headers;
              if (h && typeof h.forEach === 'function') h.forEach((v, k) => { headers[k] = v; });
              else if (h && typeof h === 'object') for (const k of Object.keys(h)) headers[k] = String(h[k]);
            } catch (e) { /* ignore */ }
            const body = init && typeof init.body === 'string' ? init.body : null;
            p.then((r) => r.clone().text().then((t) => keep(method, r.url || url, r.status, body, headers, t))).catch(() => {});
          }
        } catch (e) { /* ignore */ }
        return p;
      };
    }
  } catch (e) { /* ignore */ }
})();

// 0.21.13: GSTR-2B — how the portal's own page asks for a large month. Only on
// gstr2b.gst.gov.in, and only the shape of each request: address, method, body
// (short), status, the names of the answer's keys and whether it held documents.
// Never the documents themselves. Kept in sessionStorage under '__gstk2B',
// newest last, capped; the content script learns the file parameter from it.
(() => {
  if (location.hostname !== 'gstr2b.gst.gov.in') return;
  const KEY = '__gstk2B';
  const WANT = /\/api\//i;
  const keep = (method, url, body, status, text) => {
    try {
      let keys = '', dd = false;
      try {
        const j = JSON.parse(text);
        const d = j && j.data && typeof j.data === 'object' ? j.data : null;
        keys = Object.keys(j || {}).slice(0, 8).join(',') + (d ? '/data:' + Object.keys(d).slice(0, 14).join(',') : '');
        dd = !!((d && d.docdata) || (j && j.docdata));
      } catch (e) { keys = 'not JSON'; }
      let list = [];
      try { list = JSON.parse(sessionStorage.getItem(KEY) || '[]'); } catch (e) { list = []; }
      list.push({ method: String(method || 'GET').toUpperCase(), url: new URL(url, location.href).href, body: typeof body === 'string' ? body.slice(0, 500) : '', status, keys, dd, at: Date.now() });
      while (list.length > 30) list.shift();
      sessionStorage.setItem(KEY, JSON.stringify(list));
    } catch (e) { /* never disturb the page */ }
  };
  try {
    const open = XMLHttpRequest.prototype.open;
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) { this.__gstk2B = { method, url }; return open.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function (body) {
      const q = this.__gstk2B;
      if (q && WANT.test(String(q.url || ''))) {
        this.addEventListener('load', () => {
          try {
            const text = this.responseType === '' || this.responseType === 'text' ? this.responseText : this.responseType === 'json' ? JSON.stringify(this.response) : '';
            keep(q.method, q.url, body, this.status, text);
          } catch (e) { /* ignore */ }
        });
      }
      return send.apply(this, arguments);
    };
  } catch (e) { /* ignore */ }
  try {
    const orig = window.fetch;
    if (orig) window.fetch = function (input, init) {
      const p = orig.apply(this, arguments);
      try {
        const url = typeof input === 'string' ? input : input && input.url;
        if (WANT.test(String(url || ''))) p.then((r) => r.clone().text().then((text) => keep((init && init.method) || (input && input.method), url, init && init.body, r.status, text))).catch(() => {});
      } catch (e) { /* ignore */ }
      return p;
    };
  } catch (e) { /* ignore */ }
})();

// IMS, TDS / TCS credit received, Liability Register Part II and blocked
// credit (step newportal): keep a copy of every JSON answer the portal's own
// page loads while one of those pulls runs in this tab, so the extension reads
// what the page shows instead of guessing API addresses. Off at every other
// time: it copies only while the pull has armed this tab (sessionStorage
// '__gstkNPon', or window.name, which goes with the tab to the portal's other
// hosts). Read-only: the requests are the page's own. Kept in sessionStorage
// under '__gstkNP', newest last; an answer too large to keep is noted
// ('__gstkNPlost'), never dropped in silence.
(() => {
  const KEY = '__gstkNP';
  const armed = () => {
    try { return sessionStorage.getItem('__gstkNPon') === '1' || String(window.name || '').indexOf('gstknp:') === 0; } catch (e) { return false; }
  };
  try { if (armed()) document.documentElement.setAttribute('data-gstknp', '1'); } catch (e) { /* the content script loads the page once more */ }
  const keep = (url, status, text) => {
    try {
      if (!armed() || !text) return;
      const t = String(text).trim();
      if (t[0] !== '{' && t[0] !== '[') return;
      let j = null;
      try { j = JSON.parse(t); } catch (e) { return; }
      if (!j || typeof j !== 'object') return;
      let list = [];
      try { list = JSON.parse(sessionStorage.getItem(KEY) || '[]'); } catch (e) { list = []; }
      list.push({ url: String(url || ''), status: status || 0, at: Date.now(), body: j });
      try { sessionStorage.setItem(KEY, JSON.stringify(list)); }
      catch (e) { sessionStorage.setItem('__gstkNPlost', String(Number(sessionStorage.getItem('__gstkNPlost') || 0) + 1)); }
    } catch (e) { /* never disturb the page */ }
  };
  try {
    const open = XMLHttpRequest.prototype.open;
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) { this.__gstkNpUrl = url; return open.apply(this, arguments); };
    XMLHttpRequest.prototype.send = function () {
      try {
        if (armed()) {
          this.addEventListener('load', () => {
            try {
              const t = this.responseType === '' || this.responseType === 'text' ? this.responseText
                : this.responseType === 'json' ? JSON.stringify(this.response) : null;
              keep(this.responseURL || this.__gstkNpUrl, this.status, t);
            } catch (e) { /* ignore */ }
          });
        }
      } catch (e) { /* ignore */ }
      return send.apply(this, arguments);
    };
  } catch (e) { /* ignore */ }
  try {
    const f = window.fetch;
    if (typeof f === 'function') {
      window.fetch = function (input) {
        const p = f.apply(this, arguments);
        try {
          if (armed()) {
            const url = typeof input === 'string' ? input : (input && input.url) || '';
            p.then((r) => r.clone().text().then((t) => keep(r.url || url, r.status, t))).catch(() => {});
          }
        } catch (e) { /* ignore */ }
        return p;
      };
    }
  } catch (e) { /* ignore */ }
})();
