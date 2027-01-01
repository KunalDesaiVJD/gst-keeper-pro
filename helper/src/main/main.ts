// GST Keeper Helper — main process.
// A tray app with the GST Keeper Chrome extension built in (extension/,
// unchanged; see extHost.ts). GST Keeper stays on the web in the person's own
// browser and reaches the extension here through the local bridge (bridge.ts);
// the GST portal windows open from the Helper, as Chrome opened them for the
// extension. Starts at login, updates itself from GitHub Releases.
import {
  app, BrowserWindow, clipboard, dialog, Menu, MenuItemConstructorOptions, nativeImage, Notification, shell, Tray,
} from 'electron';
import log from 'electron-log/main';
import { autoUpdater } from 'electron-updater';
import fs from 'node:fs';
import path from 'node:path';
import { LocalBridge } from './bridge';
import { CaptchaKeyStore } from './captchaKey';
import { ExtHost, extIdFor, registerExtScheme } from './extHost';
import { addExtension, extraMeta, removeExtension } from './extras';

log.initialize();
log.transports.file.level = 'info';

const VERSION = app.getVersion();
const HIDDEN_START = process.argv.includes('--hidden');
const TEST_MODE = !!process.env.GSTK_HELPER_TEST;
const distDir = path.join(__dirname, '..');
const assetPath = (...p: string[]) => path.join(distDir, 'assets', ...p);
const PORTAL_URL = 'https://services.gst.gov.in/services/login';

// The portal should see Chrome, not "Electron".
app.userAgentFallback = app.userAgentFallback
  .replace(/\sElectron\/\S+/, '')
  .replace(/\sgst-keeper-helper\/\S+/i, '')
  .replace(/\sGST Keeper Helper\/\S+/i, '')
  .replace(/\sGSTKeeperHelper\/\S+/i, '');

registerExtScheme();
if (process.env.GSTK_HELPER_USERDATA) app.setPath('userData', process.env.GSTK_HELPER_USERDATA);
if (TEST_MODE && process.env.GSTK_HELPER_TEST_PORT) {
  // The end-to-end check (src/test/harness.ts): every address goes to its local server.
  app.commandLine.appendSwitch('host-resolver-rules', `MAP * 127.0.0.1:${process.env.GSTK_HELPER_TEST_PORT}`);
  app.commandLine.appendSwitch('ignore-certificate-errors');
}

// ---------------------------------------------------------------- settings
interface Config { appUrl?: string; startAtLogin?: boolean; closeNoticeShown?: boolean; showWindows?: boolean; downloadDir?: string }
const configFile = () => path.join(app.getPath('userData'), 'config.json');
function loadConfig(): Config { try { return JSON.parse(fs.readFileSync(configFile(), 'utf8')); } catch { return {}; } }
function saveConfig(patch: Partial<Config>) {
  const c = { ...loadConfig(), ...patch };
  fs.mkdirSync(path.dirname(configFile()), { recursive: true });
  fs.writeFileSync(configFile(), JSON.stringify(c, null, 2));
  return c;
}
function buildInfo(): { defaultAppUrl?: string } {
  try { return JSON.parse(fs.readFileSync(path.join(distDir, 'build-info.json'), 'utf8')); } catch { return {}; }
}

function extensionDir(): string {
  if (process.env.GSTK_EXTENSION_DIR) return path.resolve(process.env.GSTK_EXTENSION_DIR);
  if (app.isPackaged) return path.join(process.resourcesPath, 'extension');
  return path.resolve(distDir, '..', '..', 'extension');
}

// ---------------------------------------------------------------- single instance
if (!TEST_MODE && !app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let ext: ExtHost;
let bridge: LocalBridge;
const extras: ExtHost[] = [];
let captcha: CaptchaKeyStore | null = null;
let extraSeq = 0;
let tray: Tray | null = null;
let quitting = false;
let updateReady: string | null = null;

app.on('second-instance', () => openApp());

function appUrl(): string {
  const c = loadConfig();
  const origins = ext.appOrigins;
  if (c.appUrl && (origins.length === 0 || origins.includes(c.appUrl))) return c.appUrl;
  return origins[0] || buildInfo().defaultAppUrl || '';
}

function notify(title: string, body: string) {
  if (Notification.isSupported()) new Notification({ title, body, icon: assetPath('icon.png') }).show();
}

/** GST Keeper opens in the person's own browser (the Helper has no GST Keeper window). */
function openApp() {
  const u = appUrl();
  if (u) void shell.openExternal(u);
}

// ---------------------------------------------------------------- windows (GST portal)
function decorate(win: BrowserWindow) {
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (!isMain || code === -3 || !/^https?:/i.test(url)) return; // -3: a navigation replaced by another
    const safe = url.replace(/[<>"&]/g, '');
    void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<!doctype html><title>Could not open the page</title>
      <body style="font-family:Segoe UI,Arial,sans-serif;margin:48px;color:#1e293b"><h2 style="color:#1e3a5f">This page could not be opened</h2>
      <p>${safe}</p><p style="color:#64748b">${String(desc).replace(/[<>&]/g, '')} (${code}). Check the internet connection, then try again.</p>
      <p><a href="${safe}" style="background:#1e3a5f;color:#fff;padding:8px 16px;border-radius:6px;text-decoration:none">Try again</a></p></body>`));
  });
  win.on('page-title-updated', (e, title) => { e.preventDefault(); win.setTitle(`${title || 'GST portal'} — GST Keeper Helper`); });
  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type !== 'keyDown') return;
    const wc = win.webContents;
    if (input.alt && input.key === 'ArrowLeft' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    if (input.alt && input.key === 'ArrowRight' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  });
}

function focusedWc() {
  const w = BrowserWindow.getFocusedWindow();
  return w ? w.webContents : null;
}

function downloadDir(): string { return loadConfig().downloadDir || app.getPath('downloads'); }
function openDownloads() { void shell.openPath(downloadDir()); }
async function chooseDownloadDir() {
  const res = await dialog.showOpenDialog({ title: 'Choose downloads folder', defaultPath: downloadDir(), properties: ['openDirectory'] });
  if (!res.canceled && res.filePaths[0]) { saveConfig({ downloadDir: res.filePaths[0] }); buildMenus(); }
}
function extrasDir() { return path.join(app.getPath('userData'), 'extensions'); }
function openExtrasFolder() { fs.mkdirSync(extrasDir(), { recursive: true }); void shell.openPath(extrasDir()); }

function setStartAtLogin(on: boolean) {
  saveConfig({ startAtLogin: on });
  if (process.platform === 'win32' || process.platform === 'darwin') {
    app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
  }
  buildMenus();
}

function chooseAddress(origin: string) {
  saveConfig({ appUrl: origin });
  buildMenus();
}

// ---------------------------------------------------------------- menus
function bridgeLine(): string {
  if (!bridge) return '';
  if (bridge.error || !bridge.port) return 'GST Keeper link: NOT RUNNING (' + (bridge.error || 'starting') + ')';
  return bridge.connected ? `GST Keeper connected (${bridge.connected} tab${bridge.connected === 1 ? '' : 's'})` : 'Waiting for GST Keeper (open it in Chrome)';
}

function buildMenus() {
  const c = loadConfig();
  const origins = ext.appOrigins;
  const current = appUrl();
  const addressMenu: MenuItemConstructorOptions[] = origins.length > 1
    ? [{ label: 'GST Keeper address', submenu: origins.map((o) => ({ label: o, type: 'radio' as const, checked: o === current, click: () => chooseAddress(o) })) }]
    : [];
  const updateItems: MenuItemConstructorOptions[] = updateReady
    ? [{ label: `Restart to update (${updateReady})`, click: () => { quitting = true; autoUpdater.quitAndInstall(); } }]
    : [{ label: 'Check for updates', click: () => void checkForUpdates(true) }];
  const extraItems: MenuItemConstructorOptions[] = extras.map((x) => ({
    label: `${x.name} ${x.version}${x.backgroundError ? ' (failed to start)' : ''}`,
    submenu: [
      { label: 'Settings (options page)', click: () => x.openOptions() },
      { label: 'Popup', click: () => x.openPopup() },
      { label: 'Restart it', click: () => x.restartBackground() },
      { type: 'separator' },
      { label: 'Remove from the Helper…', click: () => void removeExtra(x) },
    ],
  }));
  const captchaItems: MenuItemConstructorOptions[] = captcha
    ? [{ label: captcha.line(), enabled: false }, { label: 'Read the CAPTCHA key from GST Keeper now', click: () => void captcha?.refresh() }]
    : [];
  const logFolder = () => void shell.openPath(path.dirname(log.transports.file.getFile().path));

  // The portal windows' own menu.
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'Helper',
      submenu: [
        { label: 'Open GST Keeper (in your browser)', click: () => openApp() },
        { label: 'Open GST portal', accelerator: 'CmdOrCtrl+Shift+P', click: () => ext.openTab(PORTAL_URL) },
        { label: 'Extension (sync status)', accelerator: 'CmdOrCtrl+Shift+E', click: () => ext.openPopup() },
        { label: 'Open Downloads folder', click: () => openDownloads() },
        { label: 'Set downloads folder…', click: () => void chooseDownloadDir() },
        { type: 'separator' },
        { label: 'Close this window', accelerator: 'CmdOrCtrl+W', role: 'close' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'Navigate',
      submenu: [
        { label: 'Back', accelerator: 'Alt+Left', click: () => { const wc = focusedWc(); if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); } },
        { label: 'Forward', accelerator: 'Alt+Right', click: () => { const wc = focusedWc(); if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); } },
        { label: 'Reload', accelerator: 'F5', click: () => focusedWc()?.reload() },
        { label: 'Copy page address', click: () => { const wc = focusedWc(); if (wc) clipboard.writeText(wc.getURL()); } },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { type: 'separator' },
        { label: 'Developer tools (this window)', accelerator: 'CmdOrCtrl+Shift+I', click: () => focusedWc()?.toggleDevTools() },
        { label: 'Developer tools (extension background)', click: () => ext.openBackgroundDevTools() },
      ],
    },
  ]));

  if (!tray) return;
  tray.setToolTip(`GST Keeper Helper ${VERSION}\nExtension ${ext.version}${ext.backgroundError ? ' — NOT RUNNING' : ''}\n${bridgeLine()}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `GST Keeper Helper ${VERSION}`, enabled: false },
    { label: ext.backgroundError ? `Extension ${ext.version} failed to start` : `Extension ${ext.version} running`, enabled: false },
    { label: bridgeLine(), enabled: false },
    { type: 'separator' },
    { label: 'Open GST Keeper', click: () => openApp() },
    { label: 'Open GST portal', click: () => ext.openTab(PORTAL_URL) },
    { label: 'Extension (sync status)', click: () => ext.openPopup() },
    { label: `Open Downloads folder (${downloadDir()})`, click: () => openDownloads() },
    { label: 'Set downloads folder…', click: () => void chooseDownloadDir() },
    ...addressMenu,
    { type: 'separator' },
    {
      label: 'Extensions',
      submenu: [
        { label: `GST Keeper ${ext.version} (built in)`, enabled: false },
        ...extraItems,
        { type: 'separator' },
        { label: 'Add extension…', click: () => void addExtraFromDialog() },
        { label: 'Open the extensions folder', click: () => openExtrasFolder() },
        { label: 'Restart the Helper', click: () => { quitting = true; app.relaunch(); app.quit(); } },
      ],
    },
    ...captchaItems,
    { type: 'separator' },
    ...updateItems,
    {
      label: 'Show browser windows', type: 'checkbox', checked: c.showWindows !== false,
      click: (i) => { saveConfig({ showWindows: i.checked }); ext.applyShowWindows(i.checked); },
    },
    { label: 'Start when Windows starts', type: 'checkbox', checked: c.startAtLogin !== false, click: (i) => setStartAtLogin(i.checked) },
    { label: 'Open log folder', click: logFolder },
    { label: 'Restart the extension', click: () => ext.restartBackground() },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
}

function makeTray() {
  const p = assetPath('tray.png');
  let img = fs.existsSync(p) ? nativeImage.createFromPath(p) : nativeImage.createEmpty();
  if (!img.isEmpty()) img = img.resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.on('click', () => tray?.popUpContextMenu());
  tray.on('double-click', () => openApp());
}

/** Extra unpacked extensions: <userData>/extensions/<name>/manifest.json (e.g. the firm's CAPTCHA filler). */
function loadExtra(primary: ExtHost, name: string): ExtHost | null {
  const d = path.join(extrasDir(), name);
  if (!fs.existsSync(path.join(d, 'manifest.json'))) return null;
  try {
    const x = new ExtHost({
      extDir: d, dataDir: app.getPath('userData'), iconPath: assetPath('icon.png'),
      extra: { primary, id: extIdFor(name), ipc: `x${extraSeq++}` },
    });
    x.start();
    extras.push(x);
    log.info(`extra extension loaded: ${x.name} ${x.version} from ${d}`);
    return x;
  } catch (e) {
    log.error(`extra extension ${d} not loaded:`, e);
    return null;
  }
}

function loadExtras(primary: ExtHost) {
  let names: string[] = [];
  try { names = fs.readdirSync(extrasDir()); } catch { return; }
  for (const name of names.sort()) if (!name.endsWith('.adding')) loadExtra(primary, name);
}

/** Tray → Extensions → Add extension…: copy a Chrome extension's folder into the Helper and start it. */
async function addExtraFromDialog() {
  const local = process.env.LOCALAPPDATA;
  const chromeData = local ? path.join(local, 'Google', 'Chrome', 'User Data') : app.getPath('home');
  const r = await dialog.showOpenDialog({
    title: 'Add an extension to GST Keeper Helper',
    message: 'Pick the extension\'s folder (the one with manifest.json). Chrome keeps installed extensions in '
      + 'User Data\\<profile, e.g. Default>\\Extensions\\<extension id>\\<version>; picking the <extension id> folder is enough. '
      + 'chrome://extensions (Developer mode on) shows each extension\'s id.',
    defaultPath: fs.existsSync(chromeData) ? chromeData : undefined,
    properties: ['openDirectory'],
  });
  if (r.canceled || !r.filePaths[0]) return;
  try {
    const meta = addFolder(r.filePaths[0]);
    void dialog.showMessageBox({
      message: `${meta.title} ${meta.version} is added.`,
      detail: 'It runs in the GST portal windows the Helper opens from now on. Open its settings from the tray: Extensions → '
        + meta.title + ' → Settings. If it was already added, its settings are kept.',
    });
  } catch (e) {
    void dialog.showMessageBox({ type: 'warning', message: 'The extension was not added.', detail: (e as Error).message });
  }
}

/** Adds (or replaces) an extension from a folder and starts it. */
function addFolder(folder: string) {
  const meta = addExtension(extrasDir(), folder);
  const old = extras.find((x) => path.basename(x.extDir) === meta.name);
  if (old) {
    // Replaced: restart so its new files load (its settings are kept).
    old.restartBackground();
  } else {
    loadExtra(ext, meta.name);
  }
  captcha?.apply();
  buildMenus();
  log.info(`extension added: ${meta.title} ${meta.version} (${meta.sourceId || meta.name}) from ${meta.from}`);
  return meta;
}

async function removeExtra(x: ExtHost) {
  const name = path.basename(x.extDir);
  const r = await dialog.showMessageBox({
    type: 'question', buttons: ['Remove', 'Cancel'], defaultId: 1, cancelId: 1,
    message: `Remove ${x.name} from the Helper?`,
    detail: 'Its files and its settings on this PC are deleted. The Helper restarts.',
  });
  if (r.response !== 0) return;
  removeExtension(extrasDir(), name, path.join(app.getPath('userData'), `extension-storage-${x.id}.json`));
  log.info(`extension removed: ${x.name} (${name})`);
  quitting = true;
  app.relaunch();
  app.quit();
}

// ---------------------------------------------------------------- updates
// Updates come first from this firm's own Supabase Storage (public bucket
// helper-releases, filled by .github/workflows/helper-release.yml next to the
// GitHub Release): the Helper reaches that address already for the CAPTCHA key,
// and office networks often drop GitHub (net::ERR_CONNECTION_RESET). GitHub
// Releases (app-update.yml) is the second source. Each source is tried in turn,
// three rounds, before a check counts as failed; a failed timed check is tried
// again after 10 minutes; nothing pops up unless the person asked, and GST Keeper
// hears every step (__gstkHelperUpdateStatus) to show it on screen.
const UPDATE_BUCKET = 'helper-releases';
const UPDATE_ROUND_DELAYS_MS = [0, 5_000, 20_000];
let updateCheckRunning: Promise<string | null> | null = null;
let updateRetryTimer: NodeJS.Timeout | null = null;
let installWhenReady = false;

function isNetworkError(e: unknown): boolean {
  const m = String((e as Error)?.message || e || '');
  return /net::ERR_|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ENETUNREACH|socket hang up|timed? ?out|status code (5\d\d|429)|HttpError: (5\d\d|429)/i.test(m);
}

function updateStatus(state: string, extra: Record<string, unknown> = {}) {
  bridge?.broadcast({ __gstkHelperUpdateStatus: { state, currentVersion: VERSION, ...extra } });
}

/** The firm's Supabase address from the bundled extension's config.js. */
function supabaseUrl(): string | null {
  try {
    const src = fs.readFileSync(path.join(ext.extDir, 'config.js'), 'utf8');
    const u = (/SUPABASE_URL\s*:\s*'([^']+)'/.exec(src) || [])[1];
    return u ? u.replace(/\/+$/, '') : null;
  } catch { return null; }
}

/** GitHub owner/repo from app-update.yml (written by electron-builder). */
function githubFeed(): { owner: string; repo: string } | null {
  try {
    const y = fs.readFileSync(path.join(process.resourcesPath, 'app-update.yml'), 'utf8');
    const owner = /^owner:\s*['"]?([^'"\s]+)/m.exec(y)?.[1];
    const repo = /^repo:\s*['"]?([^'"\s]+)/m.exec(y)?.[1];
    return owner && repo ? { owner, repo } : null;
  } catch { return null; }
}

function releasesPageUrl(): string | null {
  const g = githubFeed();
  return g ? `https://github.com/${g.owner}/${g.repo}/releases` : null;
}

type Feed = { name: string; apply: () => void };
function updateFeeds(): Feed[] {
  const feeds: Feed[] = [];
  const sb = supabaseUrl();
  if (sb) {
    const url = `${sb}/storage/v1/object/public/${UPDATE_BUCKET}/`;
    feeds.push({ name: 'firm storage', apply: () => autoUpdater.setFeedURL({ provider: 'generic', url, useMultipleRangeRequest: false }) });
  }
  const gh = githubFeed();
  if (gh) {
    feeds.push({ name: 'GitHub', apply: () => autoUpdater.setFeedURL({ provider: 'github', owner: gh.owner, repo: gh.repo, releaseType: 'release' } as any) });
  }
  return feeds;
}

/** One check over every source, three rounds. Resolves the newest version seen, or throws the last error. */
function runUpdateCheck(): Promise<string | null> {
  if (updateCheckRunning) return updateCheckRunning;
  updateCheckRunning = (async () => {
    const feeds = updateFeeds();
    let last: unknown = new Error('No update source is set in this Helper.');
    for (const delay of UPDATE_ROUND_DELAYS_MS) {
      if (delay) await new Promise((res) => setTimeout(res, delay));
      for (const f of feeds) {
        try {
          f.apply();
          const r = await autoUpdater.checkForUpdates();
          log.info(`update check via ${f.name}: ${r?.updateInfo?.version ?? 'no answer'}`);
          return r?.updateInfo?.version ?? null;
        } catch (e) {
          last = e;
          log.warn(`update check via ${f.name} failed:`, (e as Error)?.message || e);
        }
      }
      if (!isNetworkError(last)) break;
    }
    throw last;
  })().finally(() => { updateCheckRunning = null; });
  return updateCheckRunning;
}

async function checkForUpdates(manual: boolean) {
  if (!app.isPackaged) {
    if (manual) void dialog.showMessageBox({ message: 'Updates work only in the installed Helper.' });
    return;
  }
  updateStatus('checking');
  try {
    const v = await runUpdateCheck();
    const newer = !!v && v !== VERSION;
    updateStatus(newer ? 'downloading' : 'current', { version: v });
    if (manual) {
      void dialog.showMessageBox({
        message: newer ? `Version ${v} is downloading. It installs when the Helper restarts.` : `You have the latest Helper (${VERSION}).`,
      });
    }
  } catch (e) {
    const net = isNetworkError(e);
    const reason = String((e as Error)?.message || e);
    log.warn('update check failed:', reason);
    updateStatus('failed', { reason, releasesPage: releasesPageUrl() });
    if (net && !updateRetryTimer) {
      updateRetryTimer = setTimeout(() => { updateRetryTimer = null; void checkForUpdates(false); }, 10 * 60_000);
    }
    if (!manual) return;
    const page = releasesPageUrl();
    const r = await dialog.showMessageBox({
      type: 'info',
      message: 'The Helper could not reach its update server just now.',
      detail: 'The Helper keeps working and tries again by itself in 10 minutes and every hour after that. GST Keeper also offers the installer on screen.'
        + `\n\nThis Helper: ${VERSION}. Reason: ${reason}`,
      buttons: page ? ['OK', 'Open releases page'] : ['OK'],
      defaultId: 0,
      cancelId: 0,
    });
    if (page && r.response === 1) void shell.openExternal(page);
  }
}

/** GST Keeper's Update now: check, download and restart into the new version straight away. */
function updateNow() {
  if (!app.isPackaged) { updateStatus('failed', { reason: 'This Helper is not installed (development build).' }); return; }
  installWhenReady = true;
  if (updateReady) { quitting = true; autoUpdater.quitAndInstall(true, true); return; }
  void checkForUpdates(false);
}

function setupUpdater() {
  autoUpdater.logger = log;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('error', (e) => {
    log.warn('updater:', e?.message || e);
    updateStatus('failed', { reason: String(e?.message || e), releasesPage: releasesPageUrl() });
  });
  autoUpdater.on('download-progress', (p) => updateStatus('downloading', { percent: Math.round(p.percent || 0) }));
  autoUpdater.on('update-downloaded', (info) => {
    updateReady = info.version;
    buildMenus();
    updateStatus('ready', { version: info.version });
    bridge?.broadcast({ __gstkHelperUpdateReady: { version: info.version, currentVersion: VERSION } });
    if (installWhenReady) {
      log.info(`installing Helper update ${info.version} now (asked from GST Keeper)`);
      quitting = true;
      setTimeout(() => autoUpdater.quitAndInstall(true, true), 1_500);
      return;
    }
    // Auto-install: restart silently when no portal windows are open.
    const tryAutoInstall = () => {
      const visible = BrowserWindow.getAllWindows().filter((w) => w.isVisible() && !w.isDestroyed());
      if (visible.length === 0 && !bridge?.tally.reading) {
        log.info(`auto-installing Helper update ${info.version} (no portal windows open)`);
        quitting = true;
        autoUpdater.quitAndInstall(true, true);
      } else {
        log.info(`update ${info.version} waiting: ${visible.length} portal window(s) open${bridge?.tally.reading ? ', Tally being read' : ''}`);
        setTimeout(tryAutoInstall, 30_000);
      }
    };
    setTimeout(tryAutoInstall, 10_000);
  });
  if (app.isPackaged) {
    setTimeout(() => void checkForUpdates(false), 20_000);
    setInterval(() => void checkForUpdates(false), 1 * 60 * 60_000);
  }
}

// ---------------------------------------------------------------- start
app.on('window-all-closed', () => { /* stays in the tray */ });
app.on('before-quit', () => { quitting = true; ext?.flush(); for (const x of extras) x.flush(); bridge?.stop(); captcha?.stop(); });

app.whenReady().then(async () => {
  if (TEST_MODE && process.env.GSTK_HELPER_DOWNLOADS) app.setPath('downloads', process.env.GSTK_HELPER_DOWNLOADS);
  const dir = extensionDir();
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) {
    dialog.showErrorBox('GST Keeper Helper', `The GST Keeper extension was not found in ${dir}. Reinstall the Helper.`);
    app.quit();
    return;
  }
  ext = new ExtHost({
    extDir: dir,
    dataDir: app.getPath('userData'),
    iconPath: assetPath('icon.png'),
    onWindow: decorate,
  });
  ext.ses.setUserAgent(app.userAgentFallback);
  ext.showWindows = loadConfig().showWindows !== false;
  ext.getDownloadDir = downloadDir;
  loadExtras(ext); // before start, so the portal windows get their content scripts
  ext.start();
  log.info(`GST Keeper Helper ${VERSION} with extension ${ext.version} from ${dir}`);
  bridge = new LocalBridge(ext, () => buildMenus());
  bridge.onUpdateNow = updateNow;
  await bridge.start();
  captcha = new CaptchaKeyStore(ext, () => extras, app.getPath('userData'), () => buildMenus());
  ext.solveLoginCaptcha = (image) => captcha!.solveLoginImage(image);
  // Pairing (or unpairing) this PC changes what the database answers for the CAPTCHA key.
  ext.storageListeners.push((changes, area) => { if (area === 'local' && 'gstk_device_key' in changes) void captcha?.refresh(); });

  if (TEST_MODE) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { runHarness } = require('../test/harness');
    await runHarness(ext, { bridge, extras, captcha, addFolder, extraMeta });
    return;
  }
  captcha.start();

  const c = loadConfig();
  // Reapply the preference on every launch. A reinstall or updater can remove
  // Windows' login item while config.json still says startAtLogin: true.
  setStartAtLogin(c.startAtLogin !== false);
  makeTray();
  buildMenus();
  setInterval(() => buildMenus(), 30_000); // the tray lines about the extension and GST Keeper
  setupUpdater();
  if (bridge.error) {
    notify('GST Keeper Helper could not start its link to GST Keeper', `${bridge.error}. Close other copies of the Helper, then start it again.`);
  } else if (!HIDDEN_START) {
    notify('GST Keeper Helper is running', 'It sits in the tray. Use GST Keeper in Chrome as usual: Login, Pull and Sync now open the portal from here.');
  }
});
