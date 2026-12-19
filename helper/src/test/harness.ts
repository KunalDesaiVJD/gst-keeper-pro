/* eslint-disable @typescript-eslint/no-explicit-any -- the chrome.* shim mirrors untyped extension APIs */
// End-to-end check of the extension inside the Helper, with no network:
// the GST portal, GST Keeper and the database are faked AT their real
// addresses inside the Helper's session. Run by scripts/run-e2e.mjs
// (GSTK_HELPER_TEST=<results.json>); the extension code is the real one.
import { app, BrowserWindow, WebContents } from 'electron';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ExtHost } from '../main/extHost';
import type { LocalBridge } from '../main/bridge';
import { ExtlessBrowser, runBridgeChecks, runExtraChecks, startExtlessBrowser } from './bridge';
import { runExtrasChecks } from './extras';
import { runPullChecks } from './pulls';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 15000, step = 200): Promise<T> {
  const end = Date.now() + ms;
  let last: any;
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last as T; } catch (e) { last = e; }
    await sleep(step);
  }
  throw new Error('timed out' + (last instanceof Error ? ': ' + last.message : ''));
}

const CLIENT = { id: '11111111-2222-3333-4444-555555555555', name: 'Test Client Pvt Ltd', gstin: '27AAAAA0000A1Z5', gst_user_id: 'testuser01', selected_returns: [] };
const PASSWORD = 'Secret@123';

export async function runHarness(ext: ExtHost, opts: { bridge: LocalBridge; extras: ExtHost[]; captcha: any; addFolder: (f: string) => any; extraMeta: (d: string) => any }) {
  const results: { name: string; ok: boolean; detail?: string }[] = [];
  const check = async (name: string, fn: () => Promise<string | void>) => {
    try { const d = await fn(); results.push({ name, ok: true, detail: d || undefined }); }
    catch (e) { results.push({ name, ok: false, detail: String((e as Error)?.message || e) }); }
  };
  const dbCalls: { method: string; url: string; device: string | null; body?: string }[] = [];
  const portalReqs: { method: string; url: string; body?: string }[] = [];
  type Route = (method: string, u: URL, h: Record<string, any>, body: string) => Res | null;
  const extraRoutes: Route[] = [];
  const appOrigin = ext.appOrigins[0];
  const cfgSrc = fs.readFileSync(path.join(process.env.GSTK_EXTENSION_DIR || path.resolve(__dirname, '../../../extension'), 'config.js'), 'utf8');
  const supabaseUrl = (/SUPABASE_URL:\s*'([^']+)'/.exec(cfgSrc) || [])[1];

  type Res = { status?: number; type?: string; headers?: Record<string, string>; body: string | Buffer | null };
  const html = (body: string, title = 'page'): Res => ({ type: 'text/html', body: `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>` });
  const json = (v: any, status = 200): Res => ({ status, type: 'application/json', body: JSON.stringify(v) });

  const route = (method: string, u: URL, h: Record<string, any>, body = ''): Res => {
    if (/(^|\.)gst\.gov\.in$/.test(u.hostname)) portalReqs.push({ method, url: u.hostname + u.pathname + u.search, body: body ? body.slice(0, 400) : undefined });
    if (supabaseUrl && u.origin === new URL(supabaseUrl).origin && method !== 'OPTIONS') dbCalls.push({ method, url: u.pathname + u.search, device: h['x-gst-device'] || null, body: body ? body.slice(0, 2000) : undefined });
    for (const r of extraRoutes) { const x = r(method, u, h, body); if (x) return x; }
    if (u.hostname === 'evil.test') return html('<p>another site</p>', 'Another site');
    if (appOrigin && (u.origin === appOrigin || /^https:\/\/[a-z0-9-]+-firm-projects\.vercel\.app$/.test(u.origin)) && u.pathname === '/__test/helperBridge.js') {
      const f = process.env.GSTK_HELPER_BRIDGE_JS;
      return f && fs.existsSync(f) ? { type: 'text/javascript', body: fs.readFileSync(f) } : { status: 404, body: 'not built' };
    }
    // GST Keeper at the firm's own address, or at a preview address (the 0.4.0 extra-address check).
    if (appOrigin && (u.origin === appOrigin || /^https:\/\/[a-z0-9-]+-firm-projects\.vercel\.app$/.test(u.origin))) {
      // /extless/...: GST Keeper as it runs in Chrome with no extension, with the app's own helperBridge.ts.
      const extless = u.pathname.startsWith('/extless') ? '<script src="/__test/helperBridge.js"></script><script>GSTKHB.startHelperBridge()</script>' : '';
      return html(`<h1>Fake GST Keeper</h1>${extless}<script>
        addEventListener('message', (e) => {
          const d = e.data || {};
          if (e.source === window && d && typeof d === 'object') { const k = Object.keys(d)[0]; if (k && /Result$|Done$|Progress$|Started$/.test(k)) (window.__got = window.__got || []).push([k, JSON.stringify(d[k]).slice(0, 300)]); }
          if (d.__gstkExtensionReady) { window.__ext = d; if (!d.paired) postMessage({ __gstkPairDevice: { key: '${'ab'.repeat(32)}' } }, location.origin); }
          if (d.__gstkPairResult) window.__pair = d.__gstkPairResult;
          if (d.__gstkPortalLoginResult) window.__login = d.__gstkPortalLoginResult;
        });
        const ping = setInterval(() => { if (window.__pair) clearInterval(ping); postMessage({ __gstkAppReady: true }, location.origin); }, 300);
      </script>`, 'GST Keeper');
    }
    if (supabaseUrl && u.origin === new URL(supabaseUrl).origin) {
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
      if (method === 'OPTIONS') return { status: 204, headers: cors, body: null };
      if (u.pathname.startsWith('/rest/v1/rpc/extension_portal_password')) return { ...json(PASSWORD), headers: cors };
      if (u.pathname === '/rest/v1/clients' && u.search.includes(CLIENT.id)) return { ...json([CLIENT]), headers: cors };
      if (method === 'GET') return { ...json([]), headers: cors };
      if (u.pathname.startsWith('/rest/v1/rpc/')) return { ...json(null), headers: cors };
      return { status: 201, headers: cors, body: null };
    }
    if (u.hostname === 'services.gst.gov.in' && u.pathname === '/services/login') {
      return html(`<form onsubmit="return false"><input id="username"><input id="user_pass" type="password">
        <img id="imgCaptcha" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><input id="captcha"><button type="submit">LOGIN</button></form>
        <a id="dl" href="/download/test-file.json" download>download</a>`, 'GST Portal login');
    }
    if (u.hostname === 'services.gst.gov.in' && u.pathname === '/download/test-file.json') {
      return { type: 'application/json', headers: { 'content-disposition': 'attachment; filename="test-file.json"' }, body: JSON.stringify({ fake: true, at: Date.now() }) };
    }
    if (u.hostname === 'return.gst.gov.in' && u.pathname === '/returns/auth/api/gstr3a/summary') {
      return json({ referer: h.referer || null, cookie: h.cookie || null });
    }
    if (/(^|\.)gst\.gov\.in$/.test(u.hostname)) return html('<p>fake portal page</p>', 'GST Portal');
    return { status: 404, body: 'blocked in the test' };
  };

  // A local HTTPS server answers every address (host-resolver-rules in main.ts
  // send them here), so requests go through Chromium's real network stack.
  const server = https.createServer({
    key: fs.readFileSync(process.env.GSTK_HELPER_TLS_KEY!), cert: fs.readFileSync(process.env.GSTK_HELPER_TLS_CERT!),
  }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const u = new URL(req.url || '/', 'https://' + (req.headers.host || 'localhost'));
      let r: Res;
      try { r = route(req.method || 'GET', u, req.headers as any, Buffer.concat(chunks).toString('utf8')); }
      catch (e) { r = { status: 500, body: String(e) }; }
      res.writeHead(r.status || 200, { ...(r.type ? { 'content-type': r.type } : {}), ...(r.headers || {}) });
      res.end(r.body ?? undefined);
    });
  });
  await new Promise<void>((ok) => server.listen(Number(process.env.GSTK_HELPER_TEST_PORT), '127.0.0.1', () => ok()));
  await ext.ses.setProxy({ mode: 'direct' });

  // A portal session cookie (SameSite=Lax, as browsers default) for the background fetch check.
  await ext.ses.cookies.set({ url: 'https://return.gst.gov.in/', domain: '.gst.gov.in', name: 'AuthToken', value: 'tok123', path: '/', secure: true, sameSite: 'lax' });

  // The built-in extension's background (an added extension has one too, at its own id).
  const bgWc = () => [...BrowserWindow.getAllWindows()].map((w) => w.webContents).find((wc) => { try { const u = new URL(wc.getURL()); return u.hostname === ext.id && u.pathname === '/_background.html'; } catch { return false; } })!;
  const inBg = (code: string) => bgWc().executeJavaScript(code, true);
  const iso = (wc: WebContents, code: string) => wc.executeJavaScriptInIsolatedWorld(999, [{ code }], true);

  await check('background starts', async () => {
    await until(() => ext.backgroundReady || ext.backgroundError, 15000);
    if (ext.backgroundError) throw new Error(ext.backgroundError);
    return 'extension ' + ext.version;
  });

  let appWin: BrowserWindow | null = null;
  let appExec = (code: string): Promise<any> => appWin!.webContents.executeJavaScript(code);
  await check('app bridge: GST Keeper sees the extension version and pairs', async () => {
    appWin = ext.openTab(appOrigin + '/clients', { show: true });
    const r: any = await until(async () => {
      const v = await appWin!.webContents.executeJavaScript('JSON.stringify({ ext: window.__ext || null, pair: window.__pair || null })');
      const o = JSON.parse(v);
      return o.ext && o.pair ? o : null;
    });
    if (r.ext.version !== ext.version) throw new Error(`app saw ${r.ext.version}, manifest ${ext.version}`);
    if (!r.pair.ok) throw new Error('pair failed: ' + r.pair.error);
    const key = await inBg("chrome.storage.local.get('gstk_device_key').then((o) => o.gstk_device_key)");
    if (key !== 'ab'.repeat(32)) throw new Error('device key not stored');
    return `version ${r.ext.version}, paired`;
  });

  let portal: WebContents | null = null;
  await check('portal login job end to end (app -> background -> database -> portal tab fills username + password)', async () => {
    await appWin!.webContents.executeJavaScript(`postMessage({ __gstkPortalLogin: { clientId: '${CLIENT.id}' } }, location.origin)`);
    portal = await until(() => BrowserWindow.getAllWindows().map((w) => w.webContents).find((wc) => wc.getURL().includes('/services/login')) || null);
    const v: any = await until(async () => {
      const o = JSON.parse(await portal!.executeJavaScript("JSON.stringify({ u: document.querySelector('#username')?.value, p: document.querySelector('#user_pass')?.value })"));
      return o.u && o.p ? o : null;
    }, 20000);
    if (v.u !== CLIENT.gst_user_id) throw new Error('username ' + v.u);
    if (v.p !== PASSWORD) throw new Error('password not filled');
    const login = JSON.parse(await appWin!.webContents.executeJavaScript('JSON.stringify(window.__login || null)'));
    if (!login || !login.ok) throw new Error('app got ' + JSON.stringify(login));
    const pw = dbCalls.find((c) => c.url.startsWith('/rest/v1/rpc/extension_portal_password'));
    if (!pw) throw new Error('password RPC not called');
    if (pw.device !== 'ab'.repeat(32)) throw new Error('x-gst-device missing on the database call');
    return `filled ${v.u}; ${dbCalls.length} database calls, all with x-gst-device: ${dbCalls.every((c) => c.device === 'ab'.repeat(32))}`;
  });

  await check('content script -> background message (whoami gives this tab)', async () => {
    const r: any = await iso(portal!, "new Promise((res) => chrome.runtime.sendMessage({ gstk: true, fn: 'whoami', args: [] }, res))");
    if (!r || !r.ok || r.data.tabId !== portal!.id) throw new Error(JSON.stringify(r));
    return `tabId ${r.data.tabId}, version ${r.data.version}`;
  });

  await check('background fetch of the portal: Referer rule (declarativeNetRequest) and portal cookie', async () => {
    const r: any = await iso(portal!, "new Promise((res) => chrome.runtime.sendMessage({ gstk: true, fn: 'fetchCrossOriginAsBase64', args: ['https://return.gst.gov.in/returns/auth/api/gstr3a/summary?gstin=X'] }, res))");
    if (!r || !r.ok) throw new Error(JSON.stringify(r));
    const echo = JSON.parse(Buffer.from(r.data.base64, 'base64').toString('utf8'));
    if (echo.referer !== 'https://services.gst.gov.in/services/auth/notices') throw new Error('echo ' + JSON.stringify(echo));
    if (!String(echo.cookie || '').includes('AuthToken=tok123')) throw new Error('cookie ' + echo.cookie);
    return 'referer and cookie as Chrome sends them';
  });

  await check('page-world script (inject.js) runs before the portal page and the portal sees Chrome', async () => {
    const r = JSON.parse(await portal!.executeJavaScript("JSON.stringify({ hooked: URL.createObjectURL.toString().includes('__gstkPdf'), ua: navigator.userAgent })"));
    if (!r.hooked) throw new Error('URL.createObjectURL not hooked');
    if (/Electron|Helper/i.test(r.ua)) throw new Error('user agent ' + r.ua);
    return r.ua.replace(/^.*(Chrome\/\S+).*$/, '$1');
  });

  await check('scheduled-sync runner (runner.js) is loaded with its minute alarm', async () => {
    const r = await inBg("(async () => ({ runner: typeof GSTK_RUNNER === 'object', alarms: (await chrome.alarms.getAll()).map((a) => a.name) }))()");
    if (!r.runner) throw new Error('runner.js not loaded');
    return 'alarms: ' + (r.alarms.join(', ') || '(none yet)');
  });

  await check('storage.onChanged reaches a content script', async () => {
    await iso(portal!, "window.__chg = null; chrome.storage.onChanged.addListener((c, a) => { if (c.harness_ping) window.__chg = { v: c.harness_ping.newValue, a }; }); true");
    await inBg('chrome.storage.local.set({ harness_ping: 42 })');
    const r: any = await until(() => iso(portal!, 'window.__chg'));
    if (r.v !== 42 || r.a !== 'local') throw new Error(JSON.stringify(r));
    return 'ok';
  });

  await check('alarms fire', async () => {
    const name = await inBg("new Promise((res) => { chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'h1') res(a.name); }); chrome.alarms.create('h1', { delayInMinutes: 0.01 }); })");
    if (name !== 'h1') throw new Error(String(name));
    const gone = await inBg("chrome.alarms.get('h1')");
    return gone ? 'fired (still listed?)' : 'fired once';
  });

  let savedFile = '';
  await check('a portal download lands in Downloads and the background hears it', async () => {
    await inBg("window.__dl = []; chrome.downloads.onCreated.addListener((i) => window.__dl.push(['created', i.id, i.url])); chrome.downloads.onChanged.addListener((d) => window.__dl.push(['changed', d.id, d.state && d.state.current, d.filename && d.filename.current])); true");
    await portal!.executeJavaScript("document.querySelector('#dl').click()");
    const ev: any[] = await until(async () => { const l = await inBg('window.__dl'); return l.some((x: any[]) => x[0] === 'changed' && x[2] === 'complete') ? l : null; });
    const done = ev.find((x) => x[0] === 'changed');
    savedFile = done[3];
    if (!fs.existsSync(savedFile)) throw new Error('file missing ' + savedFile);
    const found = await inBg(`chrome.downloads.search({ id: ${done[1]} })`);
    if (!found[0] || found[0].filename !== savedFile) throw new Error('search failed');
    return path.basename(savedFile);
  });

  await check('offscreen page reads the saved file back (GSTR-9 8A path)', async () => {
    const fileUrl = pathToFileURL(savedFile).href;
    const r: any = await inBg(`(async () => {
      await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['BLOBS'], justification: 'test' });
      const n = (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length;
      const resp = await chrome.runtime.sendMessage({ gstkReadFile: ${JSON.stringify(fileUrl)} });
      return { n, resp };
    })()`);
    if (r.n !== 1) throw new Error('offscreen contexts ' + r.n);
    if (!r.resp || !r.resp.ok) throw new Error(JSON.stringify(r.resp));
    const back = Buffer.from(r.resp.b64, 'base64').toString('utf8');
    if (!back.includes('"fake":true')) throw new Error('content ' + back.slice(0, 60));
    return `${r.resp.size} bytes`;
  });

  await check('popup opens and shows its page', async () => {
    const w = ext.openPopup();
    await until(() => !w.webContents.isLoading(), 10000);
    await sleep(1500);
    const text: string = await w.webContents.executeJavaScript('document.body.innerText');
    if (text.trim().length < 20) throw new Error('popup empty');
    return text.trim().split('\n')[0].slice(0, 60);
  });

  await check('notifications and idle answer', async () => {
    const id = await inBg("new Promise((res) => chrome.notifications.create('t1', { type: 'basic', title: 'Test', message: 'hello', iconUrl: 'icon128.png' }, res))");
    const st = await inBg('chrome.idle.queryState(60)');
    return `notification ${id}, idle ${st}`;
  });

  // ── The local bridge: GST Keeper in a browser with no extension ─────────
  let browser: ExtlessBrowser | null = null;
  const bctx = { ext, bridge: opts.bridge, extras: opts.extras, check, until: until as any, sleep, inBg, appOrigin, clientId: CLIENT.id, gstUserId: CLIENT.gst_user_id, dbCalls };
  let viaBridge: ((code: string) => Promise<any>) | null = null;
  if (process.env.GSTK_NO_EXTLESS) {
    results.push({ name: 'local bridge from a browser without the extension', ok: true, detail: 'SKIPPED: Playwright is not installed on this machine' });
  } else {
    try { browser = await startExtlessBrowser(); } catch (e) { results.push({ name: 'extension-less browser (Playwright) starts', ok: false, detail: String((e as Error).message) }); }
    viaBridge = await runBridgeChecks(bctx, browser);
  }
  await runExtraChecks(bctx);
  // The pulls run from GST Keeper in the extension-less browser, through the bridge (as in the office),
  // unless GSTK_PULLS_VIA=helper-window or the bridge is down.
  if (viaBridge && process.env.GSTK_PULLS_VIA !== 'helper-window') appExec = viaBridge;

  if (!process.env.GSTK_SKIP_PULLS) {
    await runPullChecks({
      ext, appExec: (code: string) => appExec(code), check, until: until as any, sleep, dbCalls, portalReqs,
      addRoute: (r) => extraRoutes.unshift(r as any), client: CLIENT, inBg,
    });
  }

  await runExtrasChecks({
    ext, extras: opts.extras, bridge: opts.bridge, captcha: opts.captcha, addFolder: opts.addFolder, extraMeta: opts.extraMeta,
    check, until: until as any, sleep, inBg, browser, addRoute: (r) => extraRoutes.unshift(r as any), dbCalls,
  });

  await sleep(500);
  const errors = ext.errors.slice();
  results.push({ name: 'no errors from the extension\'s pages and content scripts', ok: errors.length === 0, detail: errors.join('\n').slice(0, 4000) || undefined });

  if (browser) await browser.quit();
  const out = process.env.GSTK_HELPER_TEST!;
  fs.writeFileSync(out, JSON.stringify({ results, dbCalls: dbCalls.slice(-120), portalReqs: portalReqs.slice(-120) }, null, 2));
  ext.flush();
  app.exit(results.every((r) => r.ok) ? 0 : 1);
}
