/* eslint-disable @typescript-eslint/no-explicit-any -- test plumbing */
// The local bridge, end to end: GST Keeper open in a separate Chromium with NO
// extension (scripts/extless-browser.cjs, standing in for the person's Chrome)
// runs the app's src/lib/helperBridge.ts, which reaches the Helper on
// 127.0.0.1; the extension's real appbridge.js answers from the Helper's relay
// window. Also: a page from another address is refused, and an extra
// extension (a fake CAPTCHA filler fixture, never a solver) loads from the
// Helper's extensions folder with its background, content script and options.
import { BrowserWindow } from 'electron';
import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import type { LocalBridge } from '../main/bridge';
import type { ExtHost } from '../main/extHost';

export interface ExtlessBrowser {
  open(name: string, url: string): Promise<string>;
  eval(name: string, code: string): Promise<any>;
  quit(): Promise<void>;
}

export async function startExtlessBrowser(): Promise<ExtlessBrowser> {
  const script = path.resolve(__dirname, '..', '..', 'scripts', 'extless-browser.cjs');
  const child: ChildProcessWithoutNullStreams = spawn(process.env.GSTK_NODE || 'node', [script], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '', HTTPS_PROXY: '', HTTP_PROXY: '', https_proxy: '', http_proxy: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stderr.on('data', (b) => process.stderr.write(b));
  const waiting = new Map<number, (m: any) => void>();
  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    let m: any;
    try { m = JSON.parse(line); } catch { return; }
    const w = waiting.get(m.id);
    if (w) { waiting.delete(m.id); w(m); }
  });
  let next = 1;
  const ask = (o: any, ms = 30000) => new Promise<any>((resolve, reject) => {
    const id = o.id ?? next++;
    const t = setTimeout(() => { waiting.delete(id); reject(new Error('extless browser: no answer to ' + o.cmd)); }, ms);
    waiting.set(id, (m) => { clearTimeout(t); if (m.ok) resolve(m.value); else reject(new Error(m.error)); });
    if (id !== 0) child.stdin.write(JSON.stringify({ ...o, id }) + '\n');
  });
  const ready = await ask({ id: 0, cmd: 'start' }, 60000);
  void ready;
  return {
    open: (name, url) => ask({ cmd: 'open', name, url }),
    eval: (name, code) => ask({ cmd: 'eval', name, code }),
    quit: async () => { try { await ask({ cmd: 'quit' }, 10000); } catch { /* gone */ } child.kill(); },
  };
}

export interface BridgeCtx {
  ext: ExtHost;
  bridge: LocalBridge;
  extras: ExtHost[];
  check: (name: string, fn: () => Promise<string | void>) => Promise<void>;
  until: <T>(fn: () => any, ms?: number, step?: number) => Promise<T>;
  sleep: (ms: number) => Promise<void>;
  inBg: (code: string) => Promise<any>;
  appOrigin: string;
  clientId: string;
  gstUserId: string;
  dbCalls: { method: string; url: string; device: string | null; body?: string }[];
}

/** Opens GST Keeper in the extension-less browser; checks the link. Returns its page runner, or null. */
export async function runBridgeChecks(c: BridgeCtx, browser: ExtlessBrowser | null): Promise<((code: string) => Promise<any>) | null> {
  let ok = false;
  const exec = (code: string) => browser!.eval('app', code);

  await c.check('local bridge listens on 127.0.0.1 only', async () => {
    if (!c.bridge.port) throw new Error(c.bridge.error || 'not started');
    return `port ${c.bridge.port}; allows ${c.bridge.allowedOrigins().join(', ')}`;
  });

  await c.check('GST Keeper in a browser WITHOUT the extension reaches the Helper: version seen, pairs (local bridge + real appbridge.js)', async () => {
    if (!browser) throw new Error('no extension-less browser (Playwright) on this machine');
    // A fresh pairing, as a new PC would do it.
    await c.inBg("chrome.storage.local.remove('gstk_device_key')");
    await browser.open('app', c.appOrigin + '/extless/clients');
    const r: any = await c.until(async () => {
      const o = await exec('({ ext: window.__ext || null, pair: window.__pair || null, toasts: window.__toasts || [] })');
      return o.ext && o.pair ? o : null;
    }, 20000).catch(async (e) => { throw new Error((e as Error).message + '; page state ' + JSON.stringify(await exec('({ ext: window.__ext || null, toasts: window.__toasts || [] })'))); });
    if (r.ext.version !== c.ext.version) throw new Error(`app saw ${r.ext.version}, Helper has ${c.ext.version}`);
    if (!r.pair.ok) throw new Error('pair failed: ' + r.pair.error);
    const key = await c.inBg("chrome.storage.local.get('gstk_device_key').then((o) => o.gstk_device_key)");
    if (key !== 'ab'.repeat(32)) throw new Error('device key not stored: ' + key);
    const relays = [...c.ext.relayIds].map((id) => BrowserWindow.getAllWindows().find((w) => w.webContents.id === id)).filter(Boolean) as BrowserWindow[];
    if (!relays.length) throw new Error('no relay window');
    if (relays.some((w) => w.isVisible())) throw new Error('relay window is visible');
    ok = true;
    return `extension ${r.ext.version} seen through the Helper, paired; ${c.bridge.connected} tab(s) linked; relay hidden`;
  });

  await c.check('portal login started from GST Keeper in Chrome opens the portal in the Helper and fills the login', async () => {
    if (!ok) throw new Error('bridge not connected');
    await exec(`postMessage({ __gstkPortalLogin: { clientId: '${c.clientId}' } }, location.origin)`);
    const login: any = await c.until(() => exec('window.__login || null'), 20000);
    if (!login.ok) throw new Error('app got ' + JSON.stringify(login));
    const portal = await c.until<Electron.WebContents>(() => BrowserWindow.getAllWindows().map((w) => w.webContents)
      .filter((wc) => !wc.isDestroyed() && wc.getURL().includes('/services/login')).pop() || null, 20000);
    const v: any = await c.until(async () => {
      const o = await portal.executeJavaScript("({ u: (document.querySelector('#username') || {}).value, p: (document.querySelector('#user_pass') || {}).value })");
      return o.u && o.p ? o : null;
    }, 20000);
    if (v.u !== c.gstUserId) throw new Error('username ' + v.u);
    const win = BrowserWindow.fromWebContents(portal);
    if (!win || !win.isVisible()) throw new Error('portal window is not shown');
    win.destroy();
    return `portal window shown in the Helper, filled ${v.u}; the page got ${JSON.stringify(login)}`;
  });

  await c.check('a page from another address is refused by the Helper', async () => {
    if (!browser) throw new Error('no extension-less browser');
    await browser.open('evil', 'https://evil.test/');
    const r = await browser.eval('evil', `new Promise((res) => {
      const ws = new WebSocket('ws://127.0.0.1:${c.bridge.port}');
      let opened = false;
      ws.onopen = () => { opened = true; ws.send(JSON.stringify({ __gstkPortalLogin: { clientId: 'x' } })); };
      ws.onclose = (e) => res({ opened, code: e.code });
      setTimeout(() => res({ opened, code: 'timeout' }), 5000);
    })`);
    if (r.opened) throw new Error('connection was accepted: ' + JSON.stringify(r));
    return 'refused (' + JSON.stringify(r) + ')';
  });

  return ok ? exec : null;
}

export async function runExtraChecks(c: BridgeCtx) {
  await c.check('extra extension from the extensions folder: background, options page, content script on the portal login', async () => {
    const x = c.extras.find((e) => /Fake CAPTCHA/.test(e.name));
    if (!x) throw new Error('fixture extension not loaded (' + c.extras.map((e) => e.name).join(', ') + ')');
    await c.until(() => x.backgroundReady || x.backgroundError, 10000);
    if (x.backgroundError) throw new Error(x.backgroundError);
    const opt = x.openOptions();
    await c.until(() => !opt.webContents.isLoading(), 10000);
    await c.sleep(300);
    await opt.webContents.executeJavaScript("document.getElementById('key').value = 'K123'; document.getElementById('save').click(); true");
    await c.until(() => opt.webContents.executeJavaScript("document.getElementById('st').textContent === 'saved'"), 5000);
    opt.destroy();
    const win = c.ext.openTab('https://services.gst.gov.in/services/login', { show: 'inactive' });
    const mark: string = await c.until(() => win.webContents.executeJavaScript('document.documentElement.dataset.fakeFill || null'), 15000);
    const tab = win.webContents.id;
    win.destroy();
    if (mark !== `filled-with-K123@${tab}`) throw new Error('page mark ' + mark);
    const gk = fs.existsSync(path.join(x.extDir, 'manifest.json'));
    return `${x.name} ${x.version}: options saved the key, its content script asked its background (${mark}); folder ok ${gk}`;
  });
}
