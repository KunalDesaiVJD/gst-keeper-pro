/* eslint-disable @typescript-eslint/no-explicit-any -- test plumbing */
// Helper 0.4.0 checks:
//  - Add extension… from a Chrome-style folder (<profile>\Extensions\<id>\<version>):
//    copied into the Helper, started at once, its content script on the portal
//    login page, chrome.storage.sync, i18n names, runtime.getURL files,
//    tabs.sendMessage; its settings kept on disk and when it is added again.
//  - The CAPTCHA key read from GST Keeper with this PC's device key, kept,
//    written into an added extension by an adapter, dropped when the PC is unpaired.
//  - Extra GST Keeper addresses (a firm's preview addresses) accepted by the local
//    bridge, with a * pattern and the data folder's allowed-origins.json.
// The fixture extension never touches a CAPTCHA: it marks the page with what its background answers.
import { app, BrowserWindow, WebContents } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { LocalBridge } from '../main/bridge';
import { extraOrigins, originMatches } from '../main/bridge';
import type { CaptchaKeyStore } from '../main/captchaKey';
import { CAPTCHA_ADAPTERS } from '../main/captchaKey';
import type { ExtHost } from '../main/extHost';
import type { ExtlessBrowser } from './bridge';

type Res = { status?: number; type?: string; headers?: Record<string, string>; body: string | Buffer | null };
export interface ExtrasCtx {
  ext: ExtHost;
  extras: ExtHost[];
  bridge: LocalBridge;
  captcha: CaptchaKeyStore;
  addFolder: (folder: string) => any;
  extraMeta: (dir: string) => any;
  check: (name: string, fn: () => Promise<string | void>) => Promise<void>;
  until: <T>(fn: () => any, ms?: number, step?: number) => Promise<T>;
  sleep: (ms: number) => Promise<void>;
  inBg: (code: string) => Promise<any>;
  browser: ExtlessBrowser | null;
  addRoute: (r: (method: string, u: URL, h: Record<string, any>, body: string) => Res | null) => void;
  dbCalls: { method: string; url: string; device: string | null; body?: string }[];
}

const FIX_ID = 'gstkhelperfixtureabcdefghijklmno'.replace(/[^a-p]/g, 'a').slice(0, 32).padEnd(32, 'a');
const DEVICE = 'ab'.repeat(32);

function makeChromeStyleFixture(): string {
  // <tmp>/User Data/Default/Extensions/<id>/{0.9.0_0, 1.2.0_0}: the newest version is the one taken.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gstk-chrome-'));
  const base = path.join(root, 'User Data', 'Default', 'Extensions', FIX_ID);
  const src = path.resolve(__dirname, '..', '..', 'test', 'fixtures', 'fakecaptcha');
  for (const v of ['0.9.0_0', '1.2.0_0']) {
    const d = path.join(base, v);
    fs.cpSync(src, d, { recursive: true });
    const m = JSON.parse(fs.readFileSync(path.join(d, 'manifest.json'), 'utf8'));
    m.name = '__MSG_appName__';
    m.default_locale = 'en';
    m.version = v.split('_')[0];
    m.content_scripts = [{ matches: ['https://services.gst.gov.in/services/login*'], js: ['csb.js'], run_at: 'document_idle', all_frames: true }];
    m.web_accessible_resources = [{ resources: ['logo.png'], matches: ['<all_urls>'] }];
    fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify(m, null, 2));
    fs.mkdirSync(path.join(d, '_locales', 'en'), { recursive: true });
    fs.writeFileSync(path.join(d, '_locales', 'en', 'messages.json'), JSON.stringify({ appName: { message: 'Fake CAPTCHA filler B' } }));
    fs.mkdirSync(path.join(d, '_metadata'), { recursive: true });
    fs.writeFileSync(path.join(d, '_metadata', 'verified_contents.json'), '[]');
    fs.copyFileSync(path.resolve(__dirname, '..', '..', 'assets', 'icon.png'), path.join(d, 'logo.png'));
    // Test fixture only: marks the page with what its background answers, shows its own image, answers a ping.
    fs.writeFileSync(path.join(d, 'csb.js'), `
      if (window === top) {
        chrome.runtime.sendMessage({ fakeFill: true }, (r) => {
          document.documentElement.dataset.fakeFillB = r ? r.text + '@' + r.tab : 'none:' + (chrome.runtime.lastError && chrome.runtime.lastError.message);
        });
        const img = document.createElement('img'); img.id = 'fixture-logo'; img.src = chrome.runtime.getURL('logo.png'); document.body.appendChild(img);
        document.documentElement.dataset.fakeName = chrome.i18n.getMessage('appName');
        chrome.runtime.onMessage.addListener((m, _s, send) => { if (m && m.ping) send({ pong: m.ping, at: location.pathname }); });
      }`);
    fs.writeFileSync(path.join(d, 'bg.js'), `
      // Test fixture only: answers a fixed string with the saved key (sync storage). Not a solver.
      chrome.runtime.onMessage.addListener((m, sender, send) => {
        if (!m || !m.fakeFill) return;
        chrome.storage.sync.get('apiKey').then((o) => send({ text: 'filled-with-' + (o.apiKey || 'no-key'), tab: sender.tab ? sender.tab.id : null }));
        return true;
      });`);
  }
  return base;
}

const bgOf = (x: ExtHost): WebContents | undefined => BrowserWindow.getAllWindows().map((w) => w.webContents)
  .find((wc) => !wc.isDestroyed() && wc.getURL() === `gstk-ext://${x.id}/_background.html`);

async function loginPageMark(c: ExtrasCtx, attr: string): Promise<{ mark: string; tab: number; img: number; name: string; wc: WebContents; win: BrowserWindow }> {
  const win = c.ext.openTab('https://services.gst.gov.in/services/login', { show: 'inactive' });
  const wc = win.webContents;
  const mark: string = await c.until(() => wc.executeJavaScript(`document.documentElement.dataset.${attr} || null`), 15000);
  const img: number = await c.until(() => wc.executeJavaScript("(() => { const i = document.getElementById('fixture-logo'); return i && i.complete ? i.naturalWidth || -1 : null; })()"), 10000);
  const name: string = await wc.executeJavaScript('document.documentElement.dataset.fakeName || ""');
  return { mark, tab: wc.id, img, name, wc, win };
}

export async function runExtrasChecks(c: ExtrasCtx) {
  const dataDir = app.getPath('userData');
  let x: ExtHost | undefined;

  await c.check('Add extension…: a Chrome-style folder is copied (newest version), starts at once, runs on the portal login', async () => {
    const picked = makeChromeStyleFixture();
    const meta = c.addFolder(picked);
    if (meta.sourceId !== FIX_ID) throw new Error('source id ' + meta.sourceId);
    if (meta.version !== '1.2.0') throw new Error('version ' + meta.version);
    const dest = path.join(dataDir, 'extensions', FIX_ID);
    if (!fs.existsSync(path.join(dest, 'manifest.json'))) throw new Error('not copied to ' + dest);
    if (fs.existsSync(path.join(dest, '_metadata'))) throw new Error("Chrome's _metadata folder was copied");
    x = c.extras.find((e) => path.basename(e.extDir) === FIX_ID);
    if (!x) throw new Error('not loaded');
    if (x.name !== 'Fake CAPTCHA filler B') throw new Error('name ' + x.name + ' (i18n)');
    await c.until(() => x!.backgroundReady || x!.backgroundError, 10000);
    if (x.backgroundError) throw new Error(x.backgroundError);
    const p = await loginPageMark(c, 'fakeFillB');
    p.win.destroy();
    if (p.mark !== `filled-with-no-key@${p.tab}`) throw new Error('page mark ' + p.mark);
    if (!(p.img > 0)) throw new Error('its getURL image did not load (' + p.img + ')');
    if (p.name !== 'Fake CAPTCHA filler B') throw new Error('i18n in content script: ' + p.name);
    return `${x.name} ${x.version} from ${FIX_ID}\\1.2.0_0; content script, getURL image (${p.img}px), i18n`;
  });

  await c.check('added extension: storage.sync kept on this PC, tabs.sendMessage reaches its content script, settings survive a restart and a re-add', async () => {
    if (!x) throw new Error('fixture not added');
    const bg = bgOf(x);
    if (!bg) throw new Error('no background window');
    await bg.executeJavaScript("chrome.storage.sync.set({ apiKey: 'KB1' })");
    const p = await loginPageMark(c, 'fakeFillB');
    const pong = await bg.executeJavaScript(`chrome.tabs.sendMessage(${p.tab}, { ping: 7 })`);
    p.win.destroy();
    if (p.mark !== `filled-with-KB1@${p.tab}`) throw new Error('page mark ' + p.mark);
    if (!pong || pong.pong !== 7) throw new Error('tabs.sendMessage answer ' + JSON.stringify(pong));
    const none = await bg.executeJavaScript("chrome.tabs.sendMessage(999999, { ping: 1 }).then(() => 'answered', (e) => e.message)");
    x.flush();
    const file = path.join(dataDir, `extension-storage-${x.id}.json`);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved.apiKey !== 'KB1') throw new Error('not on disk: ' + JSON.stringify(saved));
    // Added again (e.g. a newer version from Chrome): same folder name, settings kept.
    c.addFolder(makeChromeStyleFixture());
    await c.until(() => x!.backgroundReady || x!.backgroundError, 10000);
    const again = await loginPageMark(c, 'fakeFillB');
    again.win.destroy();
    if (again.mark !== `filled-with-KB1@${again.tab}`) throw new Error('after re-add: ' + again.mark);
    if (c.extras.filter((e) => path.basename(e.extDir) === FIX_ID).length !== 1) throw new Error('loaded twice');
    return `sync → this PC (on disk: apiKey KB1); tabs.sendMessage → ${JSON.stringify(pong)}; to a closed tab: "${none}"; re-added, key kept`;
  });

  await c.check('the GST Keeper extension itself cannot be added again', async () => {
    try { c.addFolder(c.ext.extDir); } catch (e) { return 'refused: ' + (e as Error).message; }
    throw new Error('it was added');
  });

  // ── the CAPTCHA key ─────────────────────────────────────────────────────
  let reads = 0;
  c.addRoute((method, u, h) => {
    if (method === 'POST' && u.pathname === '/rest/v1/rpc/helper_captcha_key_for_device') {
      reads++;
      const cors = { 'access-control-allow-origin': '*' };
      if (h['x-gst-device'] !== DEVICE) return { status: 401, type: 'application/json', headers: cors, body: JSON.stringify({ code: '42501', message: 'This PC is not paired' }) };
      return { status: 200, type: 'application/json', headers: cors, body: JSON.stringify({ provider: 'testsvc', key: 'CK-123456', masked: 'CK-…3456', saved_at: '2026-12-14T10:00:00Z' }) };
    }
    return null;
  });

  await c.check('CAPTCHA key: read from GST Keeper with this PC\'s device key, kept encrypted, written into the extension by its adapter', async () => {
    if (!x) throw new Error('fixture not added');
    CAPTCHA_ADAPTERS[FIX_ID] = (k) => ({ apiKey: k.key });
    const before = reads;
    const st = await c.captcha.refresh();
    if (!st.key || st.key.key !== 'CK-123456' || st.source !== 'database') throw new Error(JSON.stringify(st));
    const call = c.dbCalls.filter((d) => d.url.startsWith('/rest/v1/rpc/helper_captcha_key_for_device')).pop();
    if (!call || call.device !== DEVICE) throw new Error('device key not sent');
    const p = await loginPageMark(c, 'fakeFillB');
    p.win.destroy();
    if (p.mark !== `filled-with-CK-123456@${p.tab}`) throw new Error('extension did not get the key: ' + p.mark);
    const file = path.join(dataDir, 'captcha-key.bin');
    const { safeStorage } = await import('electron');
    const enc = safeStorage.isEncryptionAvailable();
    if (enc) {
      if (!fs.existsSync(file)) throw new Error('no encrypted copy');
      if (fs.readFileSync(file).includes(Buffer.from('CK-123456'))) throw new Error('copy on disk is not encrypted');
    } else if (fs.existsSync(file)) throw new Error('a copy was written with no encryption available');
    return `${reads - before} read; tray line "${c.captcha.line()}"; ${enc ? 'encrypted copy on disk' : 'no OS encryption here: kept in memory only'}`;
  });

  await c.check('FastCaptcha: a temporary API failure can be retried, then the answer is returned', async () => {
    const previousKey = c.captcha.state.key;
    const realFetch = globalThis.fetch;
    const calls: string[] = [];
    try {
      c.captcha.state.key = { provider: 'FastCaptcha', key: 'CK-123456', masked: 'CK-…3456', savedAt: null };
      globalThis.fetch = async (_url, init) => {
        calls.push(String((init?.headers as Record<string, string>)?.['X-API-Key'] || ''));
        return new Response(JSON.stringify(calls.length === 1
          ? { success: false, error: 'busy' }
          : { success: true, text: 'ABC123' }), {
          status: calls.length === 1 ? 503 : 200,
          headers: { 'content-type': 'application/json' },
        });
      };
      const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
      const first = await c.captcha.solveLoginImage(image);
      const second = await c.captcha.solveLoginImage(image);
      if (!first.attempted || !first.retryable || second.text !== 'ABC123' || calls.some((k) => k !== 'CK-123456')) {
        throw new Error(`unexpected solve results: ${JSON.stringify({ first, second, calls: calls.length })}`);
      }
      return 'HTTP 503 marked retryable; next call solved; key header sent';
    } finally {
      globalThis.fetch = realFetch;
      c.captcha.state.key = previousKey;
    }
  });

  await c.check('CAPTCHA key: dropped when this PC is no longer paired', async () => {
    await c.inBg("chrome.storage.local.set({ gstk_device_key: 'cd'.repeat(32) })"); // another key: the database refuses it
    await c.until(() => (c.captcha.state.key ? null : true), 5000).catch(() => null);
    const st = await c.captcha.refresh();
    const file = path.join(dataDir, 'captcha-key.bin');
    await c.inBg(`chrome.storage.local.set({ gstk_device_key: '${DEVICE}' })`);
    if (st.key) throw new Error('key kept: ' + JSON.stringify(st));
    if (fs.existsSync(file)) throw new Error('copy left on disk');
    return 'dropped: ' + st.error;
  });

  // ── extra GST Keeper addresses ──────────────────────────────────────────
  await c.check('extra GST Keeper addresses: a * preview pattern and allowed-origins.json are accepted, others refused', async () => {
    fs.writeFileSync(path.join(dataDir, 'allowed-origins.json'), JSON.stringify(['https://listed.example', 'https://*.too-broad.example', 'http://not-https.example']));
    const extra = extraOrigins();
    if (!extra.includes('https://listed.example')) throw new Error('file not read: ' + extra.join(', '));
    if (extra.some((o) => o.includes('too-broad') || o.includes('not-https'))) throw new Error('unsafe pattern kept: ' + extra.join(', '));
    const pattern = extra.find((o) => o.includes('*'));
    if (!pattern) throw new Error('no * pattern from the build / environment: ' + extra.join(', '));
    const good = 'https://gst-keeper-pro-git-some-branch-firm-projects.vercel.app';
    const bad = ['https://gst-keeper-pro-git-x.firm-projects.vercel.app.evil.test', 'https://evil-firm-projects.vercel.app', 'http://gst-keeper-pro-git-a-firm-projects.vercel.app'];
    if (!originMatches(pattern, good)) throw new Error(`${pattern} does not match ${good}`);
    for (const b of bad) if (c.bridge.originAllowed(b)) throw new Error('allowed ' + b);
    if (!c.bridge.originAllowed('https://listed.example')) throw new Error('listed address refused');
    if (!c.browser) return 'patterns ok (no extension-less browser for the live check)';
    await c.browser.open('preview', good + '/extless/clients');
    const r: any = await c.until(() => c.browser!.eval('preview', '({ ext: window.__ext || null })').then((o: any) => (o.ext ? o : null)), 20000);
    if (r.ext.version !== c.ext.version) throw new Error('preview page saw ' + r.ext.version);
    const refused = await c.browser.eval('preview', `new Promise((res) => { const ws = new WebSocket('ws://127.0.0.1:${c.bridge.port}'); ws.onopen = () => res('open'); ws.onclose = () => res('closed'); })`);
    if (refused !== 'open') throw new Error('second socket from the preview: ' + refused);
    await c.browser.open('evilpreview', bad[1] + '/');
    const ev = await c.browser.eval('evilpreview', `new Promise((res) => { const ws = new WebSocket('ws://127.0.0.1:${c.bridge.port}'); ws.onopen = () => res('open'); ws.onclose = (e) => res('closed ' + e.code); setTimeout(() => res('timeout'), 5000); })`);
    if (ev === 'open') throw new Error('a non-matching address got in');
    return `pattern ${pattern}: preview page linked (extension ${r.ext.version}); ${bad[1]} ${ev}`;
  });
}
