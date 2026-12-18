/* eslint-disable @typescript-eslint/no-explicit-any -- the chrome.* shim mirrors untyped extension APIs */
// Runs the GST Keeper Chrome extension (the extension/ folder, unchanged)
// inside the Helper. Chrome gives an extension a service worker, content
// scripts, tabs, storage, downloads and so on; here each of those is an
// Electron stand-in:
//   background service worker -> a hidden window (preload/extPage.ts)
//   content scripts           -> preload/tab.ts in every window
//   tabs / windows            -> BrowserWindows in one shared session ("profile")
//   storage.local             -> a JSON file in the Helper's data folder
//   downloads                 -> the session's will-download, saved to Downloads
//   declarativeNetRequest     -> the session's webRequest
//   notifications / idle      -> Electron Notification / powerMonitor
//   offscreen document        -> another hidden window
import {
  app, BrowserWindow, BrowserWindowConstructorOptions, DownloadItem, ipcMain, IpcMainEvent, IpcMainInvokeEvent,
  Notification, powerMonitor, protocol, session, Session, shell, WebContents,
} from 'electron';
import log from 'electron-log/main';
import fs from 'node:fs';
import path from 'node:path';
import { loadMessages, Messages, resolveMsg } from '../shared/extFiles';
import { matchesAny, matchUrlFilter } from '../shared/matchPattern';
import type { CaptchaSolveResult } from './captchaKey';

export const EXT_SCHEME = 'gstk-ext';
export const PARTITION = 'persist:gstkeeper';
/** The id chrome.runtime.id reports (any 32 letters a-p; this is the extension's fixed id). */
export const EXT_ID = 'fokoijkmehkincnihahoafjaebjmjmnd';

/** Call before app ready. */
export function registerExtScheme() {
  protocol.registerSchemesAsPrivileged([{
    scheme: EXT_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, bypassCSP: true, stream: true },
  }]);
}

type CtxKind = 'background' | 'popup' | 'offscreen';
interface TabRec { wc: WebContents; win: BrowserWindow; openerTabId?: number; createdAt: number }
interface DlRec { id: number; url: string; finalUrl: string; filename: string; referrer: string; mime: string;
  state: 'in_progress' | 'complete' | 'interrupted'; startTime: string; endTime?: string; totalBytes: number;
  bytesReceived: number; exists: boolean; error?: string; danger: string; paused: boolean }

const MIME: Record<string, string> = {
  '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.txt': 'text/plain',
};

export interface ExtHostOptions {
  extDir: string;
  dataDir: string;
  iconPath?: string;
  /** Extra window options for every browser window (icon, size). */
  windowDefaults?: BrowserWindowConstructorOptions;
  /** Called for every new browser window (menus, title). */
  onWindow?: (win: BrowserWindow) => void;
  /** An extra unpacked extension (e.g. the firm's CAPTCHA filler): its own id and IPC prefix; it shares the primary's windows. */
  extra?: { primary: ExtHost; id: string; ipc: string };
}

/** A stable 32-letter (a-p) id for a folder name, as Chrome makes ids. */
export function extIdFor(name: string): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const h: Buffer = require('node:crypto').createHash('sha256').update('gstk-extra:' + name).digest();
  return [...h.subarray(0, 16)].map((b) => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15))).join('');
}

/** A portal address (or a Blob the portal made): https://*.gst.gov.in/… or blob:https://*.gst.gov.in/… */
const PORTAL_URL = /^(blob:)?https:\/\/([^/]+\.)?gst\.gov\.in(\/|:|$)/i;
const isPortalUrl = (u: string | undefined | null) => !!u && PORTAL_URL.test(String(u));

/** Extension files are served from gstk-ext://<id>/; one handler per session for every extension. */
const extRoots = new Map<string, string>();
const extRootsMeta = new Map<string, { moduleWorker?: string }>();
const servedSessions = new WeakSet<Session>();


export class ExtHost {
  solveLoginCaptcha?: (image: string) => Promise<CaptchaSolveResult>;
  getDownloadDir?: () => string;
  readonly id: string;
  /** IPC channel prefix ('ext' for GST Keeper's extension). */
  readonly P: string;
  private siblings: ExtHost[] = [];
  /** Relay windows (the local bridge's): hidden, never a portal window. */
  readonly relayIds = new Set<number>();
  readonly manifest: any;
  readonly ses: Session;
  private contexts = new Map<number, { kind: CtxKind; wc: WebContents; win: BrowserWindow }>();
  readonly tabs: Map<number, TabRec>;
  private store: { local: Record<string, any>; session: Record<string, any> } = { local: {}, session: {} };
  private storeFile: string;
  private saveTimer: NodeJS.Timeout | null = null;
  private downloads = new Map<number, DlRec>();
  private nextDl = 1;
  private notes = new Map<string, Notification>();
  private replies = new Map<number, (responded: boolean, value: any) => void>();
  private nextMid = 1;
  private bgWin: BrowserWindow | null = null;
  private offscreenWin: BrowserWindow | null = null;
  private popupWin: BrowserWindow | null = null;
  backgroundError: string | null = null;
  backgroundReady = false;
  /** Tabs where this extension's content scripts said hello (they can receive tabs.sendMessage). */
  private contentWcs = new Set<number>();
  readonly messages: Messages;
  readonly errors: string[] = [];

  constructor(private opts: ExtHostOptions) {
    this.id = opts.extra ? opts.extra.id : EXT_ID;
    this.P = opts.extra ? opts.extra.ipc : 'ext';
    this.tabs = opts.extra ? opts.extra.primary.tabs : new Map<number, TabRec>();
    if (opts.extra) opts.extra.primary.siblings.push(this);
    this.manifest = JSON.parse(fs.readFileSync(path.join(opts.extDir, 'manifest.json'), 'utf8'));
    this.messages = loadMessages(opts.extDir, this.manifest);
    this.ses = session.fromPartition(PARTITION);
    this.storeFile = path.join(opts.dataDir, opts.extra ? `extension-storage-${this.id}.json` : 'extension-storage.json');
    try { this.store.local = JSON.parse(fs.readFileSync(this.storeFile, 'utf8')) || {}; } catch { this.store.local = {}; }
  }

  get version(): string { return String(this.manifest.version || ''); }
  get appOrigins(): string[] {
    // The firm's GST Keeper addresses, as the extension's own config.js has them.
    try {
      const src = fs.readFileSync(path.join(this.opts.extDir, 'config.js'), 'utf8');
      const m = /APP_ORIGINS\s*:\s*\[([^\]]*)\]/.exec(src);
      if (m) return [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]);
    } catch { /* no config.js */ }
    const cs = (this.manifest.content_scripts || []).find((c: any) => (c.js || []).includes('appbridge.js'));
    return cs ? (cs.matches || []).map((p: string) => p.replace(/\/\*$/, '')) : [];
  }

  // ------------------------------------------------------------------ start
  get name(): string { return resolveMsg(this.manifest.name, this.messages) || this.id; }
  /** A value in this extension's chrome.storage.local (e.g. GST Keeper's device key). */
  getLocal(key: string): any { return this.store.local[key]; }
  /** The popup page, MV3 action or MV2 browser/page action. */
  private popupPage(): string | null {
    const m = this.manifest;
    return (m.action && m.action.default_popup) || (m.browser_action && m.browser_action.default_popup)
      || (m.page_action && m.page_action.default_popup) || null;
  }
  get isExtra(): boolean { return !!this.opts.extra; }
  get extDir(): string { return this.opts.extDir; }

  start() {
    this.serveFiles();
    this.wireIpc();
    if (!this.opts.extra) {
      this.wireNetwork();
      this.wireDownloads();
    }
    const bg = this.manifest.background;
    if (bg && (bg.service_worker || bg.page || (bg.scripts || []).length)) this.startBackground();
    else this.backgroundReady = true;
  }

  private serveFiles() {
    extRoots.set(this.id, path.resolve(this.opts.extDir));
    const bg = this.manifest.background || {};
    extRootsMeta.set(this.id, { moduleWorker: bg.service_worker && bg.type === 'module' ? String(bg.service_worker).replace(/^\//, '') : undefined });
    if (servedSessions.has(this.ses)) return;
    servedSessions.add(this.ses);
    this.ses.protocol.handle(EXT_SCHEME, async (req) => {
      const u = new URL(req.url);
      const root = extRoots.get(u.hostname);
      if (!root) return new Response('not found', { status: 404 });
      let rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
      if (rel === '_background.html') {
        // A module service worker loads as a module script; a classic one runs from the preload (importScripts).
        const mw = extRootsMeta.get(u.hostname)?.moduleWorker;
        const mod = mw ? `<script type="module" src="/${mw}"></script>` : '';
        return new Response(`<!doctype html><meta charset="utf-8"><title>Extension background</title>${mod}`, { headers: { 'content-type': 'text/html' } });
      }
      if (!rel) rel = 'index.html';
      const file = path.resolve(root, rel);
      if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        return new Response('not found', { status: 404 });
      }
      return new Response(fs.readFileSync(file), {
        headers: { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' },
      });
    });
  }

  private extUrl(rel: string) { return `${EXT_SCHEME}://${this.id}/${rel.replace(/^\//, '')}`; }

  private extPageWindow(kind: CtxKind, rel: string, show: boolean, size?: { width: number; height: number }): BrowserWindow {
    const win = new BrowserWindow({
      show,
      width: size?.width || 420,
      height: size?.height || 640,
      title: kind === 'popup' ? this.name : `${this.name} ${kind}`,
      icon: this.opts.iconPath,
      autoHideMenuBar: true,
      webPreferences: {
        partition: PARTITION,
        preload: path.join(__dirname, '..', 'preload', 'extPage.js'),
        contextIsolation: false,
        nodeIntegration: false,
        sandbox: false,
        webSecurity: false, // an extension page with host permissions: no CORS for the portal and the database
        backgroundThrottling: false,
        additionalArguments: [
          ...(this.opts.extra ? [`--gstk-url-base=${encodeURIComponent(`${EXT_SCHEME}://${this.id}/`)}`] : []),
          `--gstk-kind=${kind}`, `--gstk-ext-dir=${encodeURIComponent(this.opts.extDir)}`, `--gstk-ext-id=${this.id}`, `--gstk-ipc=${this.P}`,
        ],
      },
    });
    const wc = win.webContents;
    this.contexts.set(wc.id, { kind, wc, win });
    this.watchErrors(wc, kind);
    win.on('closed', () => { this.contexts.delete(wc.id); });
    wc.setWindowOpenHandler(({ url }) => { void this.openTab(url, { show: true }); return { action: 'deny' }; });
    void win.loadURL(this.extUrl(rel));
    return win;
  }

  private startBackground() {
    this.backgroundReady = false;
    this.backgroundError = null;
    const page = this.manifest.background && this.manifest.background.page;
    this.bgWin = this.extPageWindow('background', page ? String(page) : '_background.html', false);
    const wc = this.bgWin.webContents;
    wc.once('did-finish-load', () => {
      // Chrome fires onInstalled when the version changes and onStartup when the browser starts.
      setTimeout(() => {
        const last = this.store.local.__helper_installed_version;
        if (last !== this.version) {
          this.emit('runtime.onInstalled', [{ reason: last ? 'update' : 'install', previousVersion: last || undefined }]);
          this.setStorage('local', { __helper_installed_version: this.version });
        }
        this.emit('runtime.onStartup', []);
      }, 200);
    });
    this.bgWin.on('closed', () => { this.bgWin = null; });
  }

  restartBackground() {
    if (this.bgWin && !this.bgWin.isDestroyed()) this.bgWin.destroy();
    this.startBackground();
  }

  openPopup() {
    if (this.popupWin && !this.popupWin.isDestroyed()) { this.popupWin.show(); this.popupWin.focus(); return this.popupWin; }
    const popup = this.popupPage() || 'popup.html';
    this.popupWin = this.extPageWindow('popup', popup, true, { width: 400, height: 640 });
    this.popupWin.on('closed', () => { this.popupWin = null; });
    return this.popupWin;
  }

  /** The extension's options page (manifest options_ui / options_page), else its popup. */
  openOptions() {
    const page = (this.manifest.options_ui && this.manifest.options_ui.page) || this.manifest.options_page;
    if (!page) return this.openPopup();
    const win = this.extPageWindow('popup', page, true, { width: 820, height: 720 });
    return win;
  }

  openBackgroundDevTools() { this.bgWin?.webContents.openDevTools({ mode: 'detach' }); }

  private watchErrors(wc: WebContents, label: string) {
    wc.on('console-message', (e: any) => {
      const level = e.level ?? e.params?.level;
      const message = e.message ?? e.params?.message;
      if (level === 'error' || level === 3) {
        const line = `[${label}] ${message} (${e.sourceId || ''}:${e.lineNumber || ''})`;
        this.errors.push(line);
        log.warn(line);
      }
    });
    wc.on('preload-error', (_e, p, err) => { const line = `[${label}] preload ${p}: ${err?.stack || err}`; this.errors.push(line); log.error(line); });
    wc.on('render-process-gone', (_e, d) => { const line = `[${label}] renderer gone: ${d.reason}`; this.errors.push(line); log.error(line); });
  }

  // ------------------------------------------------------------------ tabs
  private tabWebPreferences(o: { partition?: string; relay?: boolean } = {}) {
    // Extra extensions' content scripts run in every window too (preload/tab.ts).
    const extras = this.siblings.map((x) => ({ dir: x.opts.extDir, id: x.id, ipc: x.P }));
    return {
      partition: o.partition || PARTITION,
      preload: path.join(__dirname, '..', 'preload', 'tab.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // The preload runs in frames too, for content scripts with all_frames (an added extension's CAPTCHA box may be in one).
      nodeIntegrationInSubFrames: true,
      sandbox: false,
      // A hidden portal window ("Show browser windows" off) keeps working at full speed.
      backgroundThrottling: false,
      // 0.4.13: Chromium's PDF viewer, so a PDF a person opens shows instead of a blank window.
      plugins: true,
      additionalArguments: [
        `--gstk-ext-dir=${encodeURIComponent(this.opts.extDir)}`, `--gstk-ext-id=${this.id}`,
        ...(extras.length ? [`--gstk-extras=${encodeURIComponent(JSON.stringify(extras))}`] : []),
        ...(o.relay ? ['--gstk-relay=1'] : []),
      ],
    };
  }

  /** Tray "Show browser windows": off = portal windows stay hidden until a person must act. */
  showWindows = true;

  /** Bring a portal window up (the person must act, or windows are shown). */
  private reveal(win: BrowserWindow, focus = true) {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    if (focus) { win.show(); win.focus(); } else win.showInactive();
  }

  /** Apply the switch to every open portal window. */
  applyShowWindows(on: boolean) {
    if (this.opts.extra) { this.opts.extra.primary.applyShowWindows(on); return; }
    this.showWindows = on;
    for (const [id, t] of this.tabs) {
      if (this.relayIds.has(id) || t.win.isDestroyed()) continue;
      if (on) this.reveal(t.win, false); else t.win.hide();
    }
  }

  /** A browser window (a "tab" to the extension). */
  openTab(url: string, o: { show?: boolean | 'inactive'; width?: number; height?: number; openerTabId?: number; partition?: string; relay?: boolean } = {}): BrowserWindow {
    if (this.opts.extra) return this.opts.extra.primary.openTab(url, o);
    const win = new BrowserWindow({
      width: o.width || 1280,
      height: o.height || 860,
      show: false,
      icon: this.opts.iconPath,
      ...(this.opts.windowDefaults || {}),
      webPreferences: this.tabWebPreferences({ partition: o.partition, relay: o.relay }),
    });
    if (o.relay) this.relayIds.add(win.webContents.id);
    this.adoptTab(win, o.openerTabId);
    if (o.relay || o.show === false) { /* stays hidden */ }
    else if (!this.showWindows) { /* hidden until a person must act (needsUser) */ }
    else this.reveal(win, true);
    void win.loadURL(url || 'about:blank').catch((e) => log.warn('load failed', url, e?.message));
    return win;
  }

  private adoptTab(win: BrowserWindow, openerTabId?: number) {
    const wc = win.webContents;
    const id = wc.id;
    this.tabs.set(id, { wc, win, openerTabId, createdAt: Date.now() });
    this.watchErrors(wc, 'tab');
    const upd = (change: any) => { if (!wc.isDestroyed()) this.emitAll('tabs.onUpdated', [id, change, this.tabInfo(id)]); };
    wc.on('did-start-loading', () => upd({ status: 'loading' }));
    wc.on('did-start-navigation', (d: any) => {
      if (d && d.isMainFrame && !d.isSameDocument) { this.contentWcs.delete(id); for (const x of this.siblings) x.contentWcs.delete(id); }
    });
    wc.on('did-navigate', (_e, url) => upd({ status: 'loading', url }));
    wc.on('did-navigate-in-page', (_e, url, isMain) => { if (isMain) upd({ url }); });
    wc.on('did-stop-loading', () => upd({ status: 'complete' }));
    wc.on('page-title-updated', (_e, title) => upd({ title }));
    const windowId = win.id;
    win.on('closed', () => {
      this.tabs.delete(id);
      this.contentWcs.delete(id);
      for (const x of this.siblings) x.contentWcs.delete(id);
      this.relayIds.delete(id);
      this.emitAll('tabs.onRemoved', [id, { windowId, isWindowClosing: true }]);
    });
    wc.setWindowOpenHandler(() => ({
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 1200, height: 840, icon: this.opts.iconPath, ...(this.opts.windowDefaults || {}),
        webPreferences: this.tabWebPreferences(),
      },
    }));
    wc.on('did-create-window', (child, details) => {
      this.adoptTab(child, id);
      // 0.4.13: a window a portal page opens (the filed GSTR-3B's PDF opens in
      // one, 18 Dec 2026) is told to the page that opened it, so a pull that
      // gets no PDF can say what happened.
      if (isPortalUrl(wc.getURL())) this.noteToPortal(id, 'The portal opened a window: ' + String(details?.url || 'about:blank').slice(0, 160));
    });
    // 0.4.13: a Blob or data PDF shown in a window (a portal pop-up, or the
    // tab itself) is downloaded, so the person gets the file and the pull
    // gets it through will-download (handOverPdf). Electron shows no PDF
    // viewer for it otherwise: the window stayed blank and nothing was saved.
    wc.on('did-navigate', (_e, url) => {
      const u = String(url || '');
      const blobPortal = /^blob:https:\/\/([^/]+\.)?gst\.gov\.in\//i.test(u);
      const dataPdf = /^data:application\/pdf/i.test(u);
      const fromPortal = blobPortal || (dataPdf && openerIsPortal());
      if (!fromPortal) return;
      log.info('portal window shows a', blobPortal ? 'Blob' : 'data', 'document');
      this.noteToPortal(id, 'The portal showed a document in a window.');
      // A data PDF carries its bytes: download it (will-download hands it on).
      // A Blob's address dies with the page that made it; that page's Blob
      // came through ext:pageFile already.
      if (dataPdf) { try { wc.downloadURL(u); } catch (e) { log.warn('download of a shown document failed:', (e as Error).message); } }
    });
    const openerIsPortal = () => {
      for (let t = this.tabs.get(id), n = 0; t && n < 5; t = t.openerTabId != null ? this.tabs.get(t.openerTabId) : undefined, n++) {
        if (!t.wc.isDestroyed() && isPortalUrl(t.wc.getURL())) return true;
      }
      return false;
    };
    if (!this.relayIds.has(id)) this.opts.onWindow?.(win);
  }

  private tabInfo(id: number): any {
    const t = this.tabs.get(id);
    if (!t || t.wc.isDestroyed()) return undefined;
    const focused = BrowserWindow.getFocusedWindow();
    return {
      id, windowId: t.win.id, index: 0, url: t.wc.getURL(), pendingUrl: undefined, title: t.wc.getTitle(),
      status: t.wc.isLoading() ? 'loading' : 'complete', active: true, highlighted: focused === t.win,
      selected: true, pinned: false, audible: false, discarded: false, autoDiscardable: false, incognito: false,
      openerTabId: t.openerTabId, width: t.win.getBounds().width, height: t.win.getBounds().height,
    };
  }
  private windowInfo(win: BrowserWindow): any {
    const tab = [...this.tabs.values()].find((t) => t.win === win);
    return { id: win.id, focused: win.isFocused(), state: win.isMinimized() ? 'minimized' : 'normal', type: 'normal',
      incognito: false, alwaysOnTop: false, tabs: tab ? [this.tabInfo(tab.wc.id)] : [] };
  }

  private async tabsOp(op: string, a: any[]): Promise<any> {
    const need = (id: number) => {
      const t = this.tabs.get(Number(id));
      if (!t || t.wc.isDestroyed()) throw new Error(`No tab with id: ${id}.`);
      return t;
    };
    switch (op) {
      case 'create': {
        const p = a[0] || {};
        const win = this.openTab(p.url || 'about:blank', { show: p.active === false ? 'inactive' : true, openerTabId: p.openerTabId });
        return this.tabInfo(win.webContents.id);
      }
      case 'get': { need(a[0]); return this.tabInfo(Number(a[0])); }
      case 'update': {
        let [id, p] = a;
        if (typeof id === 'object' && id) { p = id; id = BrowserWindow.getFocusedWindow()?.webContents.id; }
        const t = need(id);
        p = p || {};
        if (p.url) void t.wc.loadURL(p.url).catch(() => { /* navigation replaced */ });
        if ((p.active === true || p.highlighted === true) && this.showWindows) this.reveal(t.win);
        return this.tabInfo(t.wc.id);
      }
      case 'reload': { const t = need(a[0]); t.wc.reload(); return undefined; }
      case 'remove': {
        const ids = Array.isArray(a[0]) ? a[0] : [a[0]];
        for (const id of ids) { const t = this.tabs.get(Number(id)); if (t && !t.win.isDestroyed()) t.win.destroy(); }
        return undefined;
      }
      case 'query': {
        const q = a[0] || {};
        const focused = BrowserWindow.getFocusedWindow();
        return [...this.tabs.keys()].map((id) => this.tabInfo(id)).filter((t) => {
          if (!t) return false;
          if (q.url && !matchesAny(q.url, t.url)) return false;
          if (q.windowId != null && q.windowId !== -2 && q.windowId !== t.windowId) return false;
          if ((q.currentWindow || q.lastFocusedWindow || q.windowId === -2) && focused && focused.id !== t.windowId) return false;
          if (q.status && q.status !== t.status) return false;
          if (q.title && t.title !== q.title) return false;
          return true;
        });
      }
      default: throw new Error('tabs.' + op + ' is not available in GST Keeper Helper');
    }
  }

  private async windowsOp(op: string, a: any[]): Promise<any> {
    const needWin = (id: number) => {
      const w = BrowserWindow.fromId(Number(id));
      if (!w || w.isDestroyed()) throw new Error(`No window with id: ${id}.`);
      return w;
    };
    switch (op) {
      case 'create': {
        const p = a[0] || {};
        const url = Array.isArray(p.url) ? p.url[0] : p.url;
        const win = this.openTab(url || 'about:blank', { show: p.focused === false ? 'inactive' : true, width: p.width, height: p.height });
        if (p.state === 'minimized') win.minimize();
        return this.windowInfo(win);
      }
      case 'get': return this.windowInfo(needWin(a[0]));
      case 'getCurrent': { const w = BrowserWindow.getFocusedWindow(); return w ? this.windowInfo(w) : undefined; }
      case 'update': {
        const w = needWin(a[0]);
        const p = a[1] || {};
        if (p.state === 'minimized') w.minimize();
        if ((p.focused === true || p.state === 'normal' || p.drawAttention) && (this.showWindows || p.drawAttention)) this.reveal(w);
        return this.windowInfo(w);
      }
      case 'remove': { needWin(a[0]).destroy(); return undefined; }
      default: throw new Error('windows.' + op + ' is not available in GST Keeper Helper');
    }
  }

  // ------------------------------------------------------------------ messaging
  private senderOf(wc: WebContents): any {
    const ctx = this.contexts.get(wc.id);
    if (ctx) {
      // An extension page has no tab. Only the background names its address
      // (the offscreen page checks it); the others give none, as Chrome may.
      return ctx.kind === 'background'
        ? { id: this.id, url: `chrome-extension://${this.id}/${this.manifest.background?.service_worker || 'background.js'}`, origin: `chrome-extension://${this.id}` }
        : { id: this.id };
    }
    const url = wc.getURL();
    let origin: string | undefined;
    try { origin = new URL(url).origin; } catch { origin = undefined; }
    return { id: this.id, tab: this.tabInfo(wc.id), frameId: 0, documentId: String(wc.id), url, origin };
  }

  private deliver(targets: WebContents[], msg: any, sender: any): Promise<any> {
    if (!targets.length) return Promise.resolve({ noReceiver: true });
    return new Promise((resolve) => {
      let waiting = targets.length;
      let settled = false;
      const mids: number[] = [];
      const finish = (v: any) => {
        if (settled) return;
        settled = true;
        for (const m of mids) this.replies.delete(m);
        resolve(v);
      };
      for (const wc of targets) {
        const mid = this.nextMid++;
        mids.push(mid);
        const gone = () => onReply(false, undefined);
        const onReply = (responded: boolean, value: any) => {
          if (!this.replies.has(mid)) return;
          this.replies.delete(mid);
          wc.removeListener('destroyed', gone);
          if (responded) finish({ value });
          else if (--waiting === 0) finish({ noResponse: true });
        };
        this.replies.set(mid, onReply);
        wc.once('destroyed', gone);
        try { wc.send(`${this.P}:deliver`, mid, msg, sender); } catch { gone(); }
      }
    });
  }

  /** A tab event: to this extension and the extra ones (they share the windows). */
  emitAll(name: string, args: any[]) {
    this.emit(name, args);
    for (const x of this.siblings) x.emit(name, args);
  }

  emit(name: string, args: any[]) {
    for (const c of this.contexts.values()) if (!c.wc.isDestroyed()) c.wc.send(`${this.P}:event`, name, args);
  }

  private broadcastStorage(changes: any, area: string) {
    const all = [...this.contexts.values()].map((c) => c.wc).concat([...this.tabs.values()].map((t) => t.wc));
    for (const wc of all) if (!wc.isDestroyed()) wc.send(`${this.P}:storageChanged`, changes, area);
  }

  // ------------------------------------------------------------------ storage
  private getStorage(area: 'local' | 'session', keys: any) {
    const s = this.store[area];
    const out: Record<string, any> = {};
    if (keys == null) { for (const k of Object.keys(s)) if (!k.startsWith('__helper_')) out[k] = s[k]; return out; }
    if (typeof keys === 'string') { if (keys in s) out[keys] = s[keys]; return out; }
    if (Array.isArray(keys)) { for (const k of keys) if (k in s) out[k] = s[k]; return out; }
    if (typeof keys === 'object') { for (const k of Object.keys(keys)) out[k] = k in s ? s[k] : keys[k]; return out; }
    return out;
  }
  setStorage(area: 'local' | 'session', items: Record<string, any>) {
    const s = this.store[area];
    const changes: Record<string, any> = {};
    for (const [k, v] of Object.entries(items || {})) {
      if (v === undefined) continue;
      const nv = JSON.parse(JSON.stringify(v));
      changes[k] = { oldValue: s[k], newValue: nv };
      s[k] = nv;
    }
    this.afterStorage(area, changes);
  }
  private removeStorage(area: 'local' | 'session', keys: any) {
    const s = this.store[area];
    const changes: Record<string, any> = {};
    for (const k of Array.isArray(keys) ? keys : [keys]) if (k in s) { changes[k] = { oldValue: s[k] }; delete s[k]; }
    this.afterStorage(area, changes);
  }
  /** Main-process listeners of this extension's storage changes (e.g. a new device key). */
  readonly storageListeners: ((changes: Record<string, any>, area: string) => void)[] = [];
  private afterStorage(area: 'local' | 'session', changes: Record<string, any>) {
    if (!Object.keys(changes).length) return;
    for (const l of this.storageListeners) { try { l(changes, area); } catch (e) { log.warn('storage listener:', e); } }
    if (area === 'local') this.scheduleSave();
    this.broadcastStorage(changes, area);
  }
  private scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.flush(); }, 400);
  }
  flush() {
    try {
      fs.mkdirSync(path.dirname(this.storeFile), { recursive: true });
      const tmp = this.storeFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.store.local));
      fs.renameSync(tmp, this.storeFile);
    } catch (e) { log.error('saving extension storage failed:', e); }
  }

  /** A file of this extension (for scripting.executeScript files). */
  private readOwn(rel: string): string {
    const root = path.resolve(this.opts.extDir);
    const file = path.resolve(root, String(rel).replace(/^\//, ''));
    if (!file.startsWith(root + path.sep)) throw new Error('file outside the extension: ' + rel);
    return fs.readFileSync(file, 'utf8');
  }

  // ------------------------------------------------------------------ IPC
  private isOurs(wc: WebContents) { return this.contexts.has(wc.id) || this.tabs.has(wc.id); }

  private wireIpc() {
    const safe = (fn: (e: IpcMainInvokeEvent, ...a: any[]) => any) => async (e: IpcMainInvokeEvent, ...a: any[]) => {
      if (!this.isOurs(e.sender)) return { __error: 'not an extension context' };
      try { return await fn(e, ...a); } catch (err) { return { __error: String((err as Error)?.message || err) }; }
    };
    if (!this.opts.extra) ipcMain.handle('ext:solveLoginCaptcha', safe((e, image: string) => {
      const tab = this.tabs.get(e.sender.id);
      if (!tab || this.relayIds.has(e.sender.id) || !/^https:\/\/services\.gst\.gov\.in\/services\/login(?:[/?#]|$)/i.test(e.sender.getURL())) {
        return { attempted: false };
      }
      return this.solveLoginCaptcha?.(image) || { attempted: false };
    }));
    ipcMain.handle(`${this.P}:sendMessage`, safe((e, msg) => {
      // runtime.sendMessage reaches the extension's pages (never content scripts), never the sender itself.
      const targets = [...this.contexts.values()].filter((c) => c.wc.id !== e.sender.id && !c.wc.isDestroyed()).map((c) => c.wc);
      return this.deliver(targets, msg, this.senderOf(e.sender));
    }));
    ipcMain.on(`${this.P}:reply`, (_e: IpcMainEvent, mid: number, responded: boolean, value: any) => {
      const r = this.replies.get(mid);
      if (r) r(responded, value);
    });
    ipcMain.on(`${this.P}:backgroundReady`, (e: IpcMainEvent, ok: boolean, err?: string) => {
      if (!this.contexts.has(e.sender.id)) return;
      this.backgroundReady = !!ok;
      this.backgroundError = ok ? null : (err || 'unknown error');
      if (!ok) this.errors.push('[background] ' + this.backgroundError);
      log.info('extension background', ok ? 'started' : 'FAILED: ' + err, '— version', this.version);
    });
    ipcMain.on(`${this.P}:pageFile`, (e: IpcMainEvent, dataUrl: string) => { void this.pageFile(e.sender, dataUrl); });
    ipcMain.on(`${this.P}:contentHello`, (e: IpcMainEvent) => { if (this.tabs.has(e.sender.id)) this.contentWcs.add(e.sender.id); });
    ipcMain.handle(`${this.P}:tabSend`, safe((e, tabId: number, msg: any) => {
      const t = this.tabs.get(Number(tabId));
      if (!t || t.wc.isDestroyed()) throw new Error(`No tab with id: ${tabId}.`);
      if (!this.contentWcs.has(t.wc.id)) return { noReceiver: true };
      return this.deliver([t.wc], msg, this.senderOf(e.sender));
    }));
    ipcMain.handle(`${this.P}:scripting`, safe(async (_e, op: string, o: any) => {
      const t = this.tabs.get(Number(o && o.target && o.target.tabId));
      if (!t || t.wc.isDestroyed()) throw new Error(`No tab with id: ${o && o.target && o.target.tabId}.`);
      if (op === 'insertCSS') {
        const css = o.css || (o.files || []).map((f: string) => this.readOwn(f)).join('\n');
        await t.wc.insertCSS(String(css || ''));
        return true;
      }
      const code = o.func
        ? `(${o.func})(...${JSON.stringify(o.args || [])})`
        : (o.files || []).map((f: string) => this.readOwn(f)).join('\n;\n');
      const result = String(o.world || '').toUpperCase() === 'MAIN'
        ? await t.wc.executeJavaScript(code, true)
        : await t.wc.executeJavaScriptInIsolatedWorld(1500, [{ code }], true);
      return [{ frameId: 0, documentId: String(t.wc.id), result }];
    }));
    ipcMain.on(`${this.P}:needsUser`, (e: IpcMainEvent, why: string) => {
      const t = this.tabs.get(e.sender.id);
      if (!t || this.relayIds.has(e.sender.id) || t.win.isDestroyed()) return;
      if (!t.win.isVisible() || t.win.isMinimized()) {
        log.info('a portal window needs a person:', why);
        this.reveal(t.win);
        t.win.flashFrame(true);
      }
    });
    ipcMain.on(`${this.P}:openPopup`, () => { this.openPopup(); });
    ipcMain.on(`${this.P}:openOptions`, () => { this.openOptions(); });
    ipcMain.on(`${this.P}:reload`, () => { this.restartBackground(); });
    ipcMain.handle(`${this.P}:storage`, safe((_e, area: 'local' | 'session', op: string, arg: any) => {
      if (area !== 'local' && area !== 'session') throw new Error('no storage area ' + area);
      if (op === 'get') return this.getStorage(area, arg);
      if (op === 'set') { this.setStorage(area, arg); return true; }
      if (op === 'remove') { this.removeStorage(area, arg); return true; }
      if (op === 'clear') { this.removeStorage(area, Object.keys(this.store[area]).filter((k) => !k.startsWith('__helper_'))); return true; }
      throw new Error('storage.' + op);
    }));
    ipcMain.handle(`${this.P}:tabs`, safe((_e, op: string, a: any[]) => this.tabsOp(op, a || [])));
    ipcMain.handle(`${this.P}:windows`, safe((_e, op: string, a: any[]) => this.windowsOp(op, a || [])));
    ipcMain.handle(`${this.P}:getContexts`, safe((_e, f: any) => {
      const map: Record<CtxKind, string> = { background: 'BACKGROUND', popup: 'POPUP', offscreen: 'OFFSCREEN_DOCUMENT' };
      return [...this.contexts.values()].map((c) => ({ contextType: map[c.kind], documentUrl: c.wc.getURL() }))
        .filter((c) => !f.contextTypes || f.contextTypes.includes(c.contextType));
    }));
    ipcMain.handle(`${this.P}:idle`, safe((_e, secs: number) => powerMonitor.getSystemIdleState(Math.max(15, Number(secs) || 60))));
    ipcMain.handle(`${this.P}:notify`, safe((_e, op: string, nid: string, o: any) => {
      if (op === 'clear') { const n = this.notes.get(nid); if (n) n.close(); this.notes.delete(nid); return !!n; }
      if (!Notification.isSupported()) return nid;
      const n = new Notification({ title: String(o.title || 'GST Keeper'), body: String(o.message || ''), icon: this.opts.iconPath, silent: !!o.silent });
      n.on('click', () => this.emit('notifications.onClicked', [nid]));
      this.notes.get(nid)?.close();
      this.notes.set(nid, n);
      n.show();
      return nid;
    }));
    ipcMain.handle(`${this.P}:offscreen`, safe(async (_e, op: string, p: any) => {
      const alive = this.offscreenWin && !this.offscreenWin.isDestroyed();
      if (op === 'has') return !!alive;
      if (op === 'close') { if (alive) this.offscreenWin!.destroy(); this.offscreenWin = null; return undefined; }
      if (alive) throw new Error('Only a single offscreen document may be created.');
      const win = this.extPageWindow('offscreen', String(p.url || 'offscreen.html'), false);
      this.offscreenWin = win;
      win.on('closed', () => { if (this.offscreenWin === win) this.offscreenWin = null; });
      await new Promise<void>((res) => { win.webContents.once('did-finish-load', () => res()); win.webContents.once('did-fail-load', () => res()); });
      return undefined;
    }));
    ipcMain.handle(`${this.P}:dnr`, safe((_e, op: string, o: any) => {
      const rules: any[] = this.store.local.__helper_dnr || [];
      if (op === 'get') return o && o.ruleIds ? rules.filter((r) => o.ruleIds.includes(r.id)) : rules;
      const remove = new Set<number>([...(o.removeRuleIds || []), ...((o.addRules || []).map((r: any) => r.id))]);
      const next = rules.filter((r) => !remove.has(r.id)).concat(o.addRules || []);
      this.store.local.__helper_dnr = next;
      this.scheduleSave();
      return undefined;
    }));
    ipcMain.handle(`${this.P}:downloads`, safe((e, op: string, q: any) => {
      if (op === 'download') {
        if (!q.url) throw new Error('downloads.download needs a url');
        const before = this.nextDl;
        this.ses.downloadURL(q.url);
        return before;
      }
      return [...this.downloads.values()].filter((d) => {
        if (q.id != null && d.id !== q.id) return false;
        if (q.state && d.state !== q.state) return false;
        if (q.url && d.url !== q.url) return false;
        if (q.filename && d.filename !== q.filename) return false;
        if (q.filenameRegex && !new RegExp(q.filenameRegex).test(d.filename)) return false;
        return true;
      }).sort((a, b) => (q.orderBy && q.orderBy.includes('-startTime') ? b.id - a.id : a.id - b.id))
        .slice(0, q.limit || 1000).map((d) => ({ ...d, exists: fs.existsSync(d.filename) }));
    }));
  }

  // ------------------------------------------------------------------ network
  private extWcIds() { return new Set([...this.contexts.keys()]); }

  private wireNetwork() {
    const portalHost = /(^|\.)gst\.gov\.in$/i;
    const typeMap: Record<string, string> = {
      mainFrame: 'main_frame', subFrame: 'sub_frame', stylesheet: 'stylesheet', script: 'script', image: 'image',
      font: 'font', object: 'object', xhr: 'xmlhttprequest', ping: 'ping', cspReport: 'csp_report', media: 'media',
      webSocket: 'websocket', other: 'other',
    };
    this.ses.webRequest.onBeforeSendHeaders(async (d, cb) => {
      const headers = { ...d.requestHeaders };
      try {
        // An extension page fetching the portal (host permission + cookies, as Chrome allows the extension).
        let host = '';
        try { host = new URL(d.url).hostname; } catch { /* not a URL */ }
        if (d.webContentsId != null && this.extWcIds().has(d.webContentsId) && portalHost.test(host)) {
          const cookies = await this.ses.cookies.get({ url: d.url });
          if (cookies.length) {
            const have = new Map<string, string>();
            const existing = headers.Cookie || headers.cookie || '';
            for (const part of existing.split(/;\s*/)) { const i = part.indexOf('='); if (i > 0) have.set(part.slice(0, i), part.slice(i + 1)); }
            for (const c of cookies) if (!have.has(c.name)) have.set(c.name, c.value);
            delete headers.cookie;
            headers.Cookie = [...have].map(([k, v]) => `${k}=${v}`).join('; ');
          }
        }
        // declarativeNetRequest modifyHeaders rules (the extension's Referer rewrite).
        const rules: any[] = this.store.local.__helper_dnr || [];
        const rtype = typeMap[d.resourceType] || 'other';
        for (const r of [...rules].sort((a, b) => (b.priority || 1) - (a.priority || 1))) {
          const c = r.condition || {};
          if (!r.action || r.action.type !== 'modifyHeaders' || !r.action.requestHeaders) continue;
          if (c.resourceTypes && !c.resourceTypes.includes(rtype)) continue;
          if (c.excludedResourceTypes && c.excludedResourceTypes.includes(rtype)) continue;
          if (!matchUrlFilter(c.urlFilter, d.url)) continue;
          if (c.requestDomains && !c.requestDomains.some((dom: string) => host === dom || host.endsWith('.' + dom))) continue;
          for (const h of r.action.requestHeaders) {
            const name = Object.keys(headers).find((k) => k.toLowerCase() === String(h.header).toLowerCase()) || h.header;
            if (h.operation === 'remove') delete headers[name];
            else if (h.operation === 'append') headers[name] = headers[name] ? headers[name] + ', ' + h.value : h.value;
            else headers[name] = h.value;
          }
        }
      } catch (e) { log.warn('request hook:', (e as Error).message); }
      cb({ requestHeaders: headers });
    });
    this.ses.webRequest.onHeadersReceived((d, cb) => {
      // Cookies the portal sets on an extension page's fetch are kept, as in Chrome.
      try {
        let host = '';
        try { host = new URL(d.url).hostname; } catch { /* ignore */ }
        if (d.webContentsId != null && this.extWcIds().has(d.webContentsId) && portalHost.test(host) && d.responseHeaders) {
          const key = Object.keys(d.responseHeaders).find((k) => k.toLowerCase() === 'set-cookie');
          for (const line of (key ? d.responseHeaders[key] : []) || []) void this.storeCookie(d.url, line);
        }
      } catch { /* ignore */ }

      // Electron has no built-in PDF viewer; a main-frame navigation to a PDF
      // or binary file just shows a blank page.  Force such responses to
      // Content-Disposition: attachment so they trigger will-download instead.
      if (d.responseHeaders && (d.resourceType === 'mainFrame' || d.resourceType === 'subFrame')) {
        const ctKey = Object.keys(d.responseHeaders).find((k) => k.toLowerCase() === 'content-type');
        const ct = ctKey ? (d.responseHeaders[ctKey]![0] || '').toLowerCase() : '';
        const downloadable = ct.includes('application/pdf') || ct.includes('application/octet-stream')
          || ct.includes('application/zip') || ct.includes('application/x-zip')
          || ct.includes('application/vnd.') || ct.includes('application/force-download');
        if (downloadable) {
          const cdKey = Object.keys(d.responseHeaders).find((k) => k.toLowerCase() === 'content-disposition');
          const cd = cdKey ? (d.responseHeaders[cdKey]![0] || '') : '';
          if (!cd || /^\s*inline/i.test(cd)) {
            const h = { ...d.responseHeaders };
            let filename = 'download';
            if (cd) {
              const m = cd.match(/filename[*]?="?([^";]+)"?/i);
              if (m) filename = m[1];
            } else {
              try {
                const seg = new URL(d.url).pathname.split('/').pop();
                if (seg && /\.\w{2,5}$/.test(seg)) filename = decodeURIComponent(seg);
                else if (ct.includes('pdf')) filename = 'document.pdf';
                else if (ct.includes('zip')) filename = 'download.zip';
              } catch { /* keep default */ }
            }
            h[cdKey || 'content-disposition'] = [`attachment; filename="${filename}"`];
            log.info('download: forcing attachment for', ct, d.url.slice(0, 150));
            cb({ responseHeaders: h });
            return;
          }
        }
      }

      cb({});
    });
  }

  private async storeCookie(url: string, line: string) {
    const [nv, ...attrs] = line.split(';').map((s) => s.trim());
    const i = nv.indexOf('=');
    if (i <= 0) return;
    const c: any = { url, name: nv.slice(0, i), value: nv.slice(i + 1) };
    for (const a of attrs) {
      const [k, ...v] = a.split('=');
      const val = v.join('=');
      switch (k.toLowerCase()) {
        case 'domain': c.domain = val; break;
        case 'path': c.path = val; break;
        case 'secure': c.secure = true; break;
        case 'httponly': c.httpOnly = true; break;
        case 'max-age': c.expirationDate = Date.now() / 1000 + Number(val); break;
        case 'expires': { const t = Date.parse(val); if (!Number.isNaN(t)) c.expirationDate = t / 1000; break; }
        case 'samesite': c.sameSite = /none/i.test(val) ? 'no_restriction' : /strict/i.test(val) ? 'strict' : 'lax'; break;
        default: break;
      }
    }
    try { await this.ses.cookies.set(c); } catch { /* refused */ }
  }

  // ------------------------------------------------------------------ PDFs to the pull
  /** The portal tabs a download from `src` belongs to: that tab and the tabs that opened it. */
  private portalTabsFor(src: WebContents | undefined | null): WebContents[] {
    const out: WebContents[] = [];
    let t = src && !src.isDestroyed() ? this.tabs.get(src.id) : undefined;
    for (let n = 0; t && n < 5; n++) {
      if (!t.wc.isDestroyed() && !this.relayIds.has(t.wc.id) && isPortalUrl(t.wc.getURL())) out.push(t.wc);
      t = t.openerTabId != null ? this.tabs.get(t.openerTabId) : undefined;
    }
    return out;
  }

  /** A line for a waiting pull (content.js captureFiledPdf adds it to its reason). */
  private noteToPortal(tabId: number, text: string) {
    const t = this.tabs.get(tabId);
    for (const wc of this.portalTabsFor(t ? t.wc : null)) {
      void wc.executeJavaScript(`window.postMessage({ __gstkHelperNote: ${JSON.stringify(text)} }, location.origin)`, true).catch(() => { /* gone */ });
    }
  }

  /**
   * 0.4.13: a PDF the portal downloaded (from its page or a window it opened)
   * is handed to the portal page that asked, as inject.js hands over a Blob
   * the page builds (__gstkPdf). The pull keeps it only when it is the filed
   * return showing the ARN (filedpdf.js), so a stray PDF does no harm.
   */
  private async handOverPdf(src: WebContents | undefined, file: string, rec: DlRec) {
    try {
      const fromPortal = isPortalUrl(rec.url) || isPortalUrl(rec.finalUrl) || isPortalUrl(rec.referrer)
        || (!!src && !src.isDestroyed() && isPortalUrl(src.getURL())) || (/^data:application\/pdf/i.test(rec.url) && this.portalTabsFor(src).length > 0);
      if (!fromPortal) return;
      const size = fs.statSync(file).size;
      if (size < 100 || size > 25 * 1024 * 1024) return;
      const buf = fs.readFileSync(file);
      if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') return;
      const targets = this.portalTabsFor(src);
      if (!targets.length) { log.info('portal PDF downloaded, no portal page to hand it to:', path.basename(file)); return; }
      const dataUrl = 'data:application/pdf;base64,' + buf.toString('base64');
      for (const wc of targets) {
        await wc.executeJavaScript(`window.postMessage({ __gstkPdf: ${JSON.stringify(dataUrl)}, size: ${size}, type: 'application/pdf', via: 'helper-download' }, location.origin)`, true)
          .catch(() => { /* the page moved on */ });
      }
      log.info('portal PDF handed to', targets.length, 'portal page(s):', path.basename(file), size, 'bytes');
    } catch (e) { log.warn('hand over of a portal PDF failed:', (e as Error).message); }
  }

  /**
   * 0.4.13: a PDF a portal window built as a Blob (preload/tab.ts). When the
   * window was opened by a portal page, the PDF is handed to that page (and
   * the pages that opened it) and saved to Downloads, as Chrome would show or
   * save it. A PDF built in the page that asks for it reaches that page's
   * own listener already (inject.js) and is left alone here.
   */
  private async pageFile(sender: WebContents, dataUrl: string) {
    try {
      if (this.P !== 'ext' || !this.tabs.has(sender.id) || !isPortalUrl(sender.getURL())) return;
      const targets = this.portalTabsFor(sender).filter((w) => w.id !== sender.id);
      if (!targets.length) return;
      const m = /^data:([^;,]*)(;base64)?,/i.exec(String(dataUrl || ''));
      if (!m || !m[2]) return;
      const buf = Buffer.from(dataUrl.slice(m[0].length), 'base64');
      if (buf.length < 100 || buf.subarray(0, 5).toString('latin1') !== '%PDF-') return;
      const pdfUrl = 'data:application/pdf;base64,' + buf.toString('base64');
      for (const wc of targets) {
        await wc.executeJavaScript(`window.postMessage({ __gstkPdf: ${JSON.stringify(pdfUrl)}, size: ${buf.length}, type: 'application/pdf', via: 'helper-window' }, location.origin)`, true)
          .catch(() => { /* the page moved on */ });
      }
      log.info('PDF built in a portal window handed to', targets.length, 'portal page(s),', buf.length, 'bytes');
      // The person's copy, as Chrome's viewer would let them save it.
      try {
        const dir = (this.getDownloadDir ? this.getDownloadDir() : null) || app.getPath('downloads');
        let p = path.join(dir, 'GST portal document.pdf');
        for (let n = 1; fs.existsSync(p); n++) p = path.join(dir, `GST portal document (${n}).pdf`);
        fs.writeFileSync(p, buf);
        const note = new Notification({ title: 'Download complete', body: `${path.basename(p)}\n${path.dirname(p)}` });
        note.on('click', () => { shell.showItemInFolder(p); });
        note.show();
      } catch (e) { log.warn('could not save the portal window PDF:', (e as Error).message); }
    } catch (e) { log.warn('portal window PDF failed:', (e as Error).message); }
  }

  // ------------------------------------------------------------------ downloads
  private wireDownloads() {
    this.ses.on('will-download', (_e, item: DownloadItem, wc) => {
      const id = this.nextDl++;
      const dir = (this.getDownloadDir ? this.getDownloadDir() : null) || app.getPath('downloads');
      const name = [...(item.getFilename() || 'download')].map((ch) => (ch.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(ch) ? '_' : ch)).join('');
      let p = path.join(dir, name);
      const ext = path.extname(name);
      const stem = name.slice(0, name.length - ext.length);
      for (let n = 1; fs.existsSync(p); n++) p = path.join(dir, `${stem} (${n})${ext}`);
      item.setSavePath(p);
      const chain = item.getURLChain();
      const rec: DlRec = {
        id, url: chain[0] || item.getURL(), finalUrl: chain[chain.length - 1] || item.getURL(), filename: p,
        referrer: wc && !wc.isDestroyed() ? wc.getURL() : '', mime: item.getMimeType(), state: 'in_progress',
        startTime: new Date().toISOString(), totalBytes: item.getTotalBytes(), bytesReceived: 0, exists: false,
        danger: 'safe', paused: false,
      };
      this.downloads.set(id, rec);
      this.emit('downloads.onCreated', [{ ...rec }]);
      item.on('updated', () => { rec.bytesReceived = item.getReceivedBytes(); rec.totalBytes = item.getTotalBytes(); });
      item.once('done', (_ev, state) => {
        rec.bytesReceived = item.getReceivedBytes();
        rec.endTime = new Date().toISOString();
        rec.state = state === 'completed' ? 'complete' : 'interrupted';
        if (state !== 'completed') rec.error = state === 'cancelled' ? 'USER_CANCELED' : 'NETWORK_FAILED';
        rec.exists = state === 'completed';
        const delta: any = { id, state: { previous: 'in_progress', current: rec.state }, filename: { current: p } };
        if (rec.error) delta.error = { current: rec.error };
        log.info('download', rec.state, p);
        this.emit('downloads.onChanged', [delta]);
        if (state === 'completed') void this.handOverPdf(wc, p, rec);
        if (state === 'completed') {
          const note = new Notification({ title: 'Download complete', body: `${path.basename(p)}\n${path.dirname(p)}` });
          note.on('click', () => { shell.showItemInFolder(p); });
          note.show();
        }
        // Close a window that opened only for this download (e.g. window.open to a PDF URL).
        if (state === 'completed' && wc && !wc.isDestroyed()) {
          try {
            const pageUrl = wc.getURL();
            if (!pageUrl || pageUrl === 'about:blank' || /^(blob|data):/i.test(pageUrl)) {
              const win = BrowserWindow.fromWebContents(wc);
              if (win && !win.isDestroyed()) setTimeout(() => { if (!win.isDestroyed()) win.close(); }, 300);
            }
          } catch { /* ignore */ }
        }
      });
    });
  }
}
