/* eslint-disable @typescript-eslint/no-explicit-any -- the chrome.* shim mirrors untyped extension APIs */
// The chrome.* object the extension's own code sees inside the Helper.
// Built in a preload (renderer side). Everything that needs the browser
// (tabs, storage, downloads, notifications, ...) goes to the main process
// (src/main/extHost.ts) over IPC; events come back the same way. Only the
// calls the GST Keeper extension makes are here (grep of extension/*.js).
import type { IpcRenderer } from 'electron';
import { matchesAny } from './matchPattern';

export type ContextKind = 'background' | 'popup' | 'offscreen' | 'content';

export interface ShimInfo {
  id: string;
  manifest: any;
  kind: ContextKind;
  /** IPC channel prefix of this extension's host ('ext' for GST Keeper's). */
  ipc?: string;
}

type Listener = (...args: any[]) => any;

class ChromeEvent {
  private list: { fn: Listener; filter?: any }[] = [];
  constructor(private onFirst?: () => void) {}
  addListener(fn: Listener, filter?: any) {
    if (typeof fn !== 'function' || this.hasListener(fn)) return;
    this.list.push({ fn, filter });
    if (this.list.length === 1 && this.onFirst) this.onFirst();
  }
  removeListener(fn: Listener) { this.list = this.list.filter((l) => l.fn !== fn); }
  hasListener(fn: Listener) { return this.list.some((l) => l.fn === fn); }
  hasListeners() { return this.list.length > 0; }
  /** Calls every listener; returns their return values. */
  dispatch(args: any[], accept?: (filter: any) => boolean): any[] {
    const out: any[] = [];
    for (const l of [...this.list]) {
      if (accept && l.filter && !accept(l.filter)) continue;
      try { out.push(l.fn(...args)); } catch (e) { console.error('[gstk-helper] listener error:', e); }
    }
    return out;
  }
}

export function buildChrome(ipc: IpcRenderer, info: ShimInfo): any {
  const { id, manifest, kind } = info;
  const P = info.ipc || 'ext';
  let lastError: { message: string } | undefined;

  /** Promise form, or callback form with runtime.lastError set while the callback runs. */
  function wrap<T>(p: Promise<T>, cb?: (v?: T) => void): Promise<T> | undefined {
    if (typeof cb !== 'function') return p;
    p.then(
      (v) => { try { cb(v); } catch (e) { console.error(e); } },
      (e) => {
        lastError = { message: String((e && e.message) || e) };
        try { cb(undefined); } catch (err) { console.error(err); } finally { lastError = undefined; }
      },
    );
    return undefined;
  }
  const call = async (channel: string, ...args: any[]) => {
    const r = await ipc.invoke(channel, ...args);
    if (r && r.__error) throw new Error(r.__error);
    return r;
  };

  // ---- events from the main process -------------------------------------------------
  const ev = {
    onMessage: new ChromeEvent(),
    onInstalled: new ChromeEvent(),
    onStartup: new ChromeEvent(),
    storageChanged: new ChromeEvent(),
    tabsUpdated: new ChromeEvent(),
    tabsRemoved: new ChromeEvent(),
    dlCreated: new ChromeEvent(),
    dlChanged: new ChromeEvent(),
    notifClicked: new ChromeEvent(),
    alarm: new ChromeEvent(),
    idleChanged: new ChromeEvent(() => startIdlePoll()),
  };
  const byName: Record<string, ChromeEvent> = {
    'runtime.onInstalled': ev.onInstalled,
    'runtime.onStartup': ev.onStartup,
    'tabs.onRemoved': ev.tabsRemoved,
    'downloads.onCreated': ev.dlCreated,
    'downloads.onChanged': ev.dlChanged,
    'notifications.onClicked': ev.notifClicked,
  };
  ipc.on(`${P}:event`, (_e, name: string, args: any[]) => {
    if (name === 'tabs.onUpdated') {
      const [tabId, change, tab] = args;
      ev.tabsUpdated.dispatch([tabId, change, tab], (filter) => {
        if (filter.urls && !matchesAny(filter.urls, (tab && tab.url) || '')) return false;
        if (Array.isArray(filter.properties) && !filter.properties.some((p: string) => p in change)) return false;
        if (filter.tabId != null && filter.tabId !== tabId) return false;
        return true;
      });
      return;
    }
    const e = byName[name];
    if (e) e.dispatch(args);
  });
  ipc.on(`${P}:storageChanged`, (_e, changes: any, area: string) => { ev.storageChanged.dispatch([changes, area]); });

  // runtime.onMessage: a message from another context. The main process waits
  // for one reply per context (responded or not).
  ipc.on(`${P}:deliver`, (_e, mid: number, msg: any, sender: any) => {
    let done = false;
    const reply = (responded: boolean, value?: any) => {
      if (done) return;
      done = true;
      try { ipc.send(`${P}:reply`, mid, responded, value); } catch (err) {
        // a value that cannot be cloned: send it as JSON instead
        try { ipc.send(`${P}:reply`, mid, responded, JSON.parse(JSON.stringify(value === undefined ? null : value))); } catch { ipc.send(`${P}:reply`, mid, responded, undefined); }
      }
    };
    let keep = false;
    const sendResponse = (v?: any) => reply(true, v);
    for (const r of ev.onMessage.dispatch([msg, sender, sendResponse])) {
      if (r === true) keep = true;
      else if (r && typeof r.then === 'function') { keep = true; r.then((v: any) => sendResponse(v), () => sendResponse(undefined)); }
    }
    if (!keep) reply(false);
  });

  // ---- runtime ----------------------------------------------------------------------
  const runtime: any = {
    id,
    getManifest: () => JSON.parse(JSON.stringify(manifest)),
    getURL: (p: string) => `chrome-extension://${id}/${String(p || '').replace(/^\//, '')}`,
    get lastError() { return lastError; },
    onMessage: ev.onMessage,
    onInstalled: ev.onInstalled,
    onStartup: ev.onStartup,
    onConnect: new ChromeEvent(),
    sendMessage(...a: any[]) {
      // (extensionId?, message, options?, callback?)
      const cb = typeof a[a.length - 1] === 'function' ? a.pop() : undefined;
      if (typeof a[0] === 'string' && a.length > 1) a.shift();
      const msg = a[0];
      const p = (async () => {
        const r = await ipc.invoke(`${P}:sendMessage`, msg);
        if (r && r.noReceiver) throw new Error('Could not establish connection. Receiving end does not exist.');
        if (r && r.noResponse) {
          if (cb) throw new Error('The message port closed before a response was received.');
          return undefined;
        }
        return r ? r.value : undefined;
      })();
      return wrap(p, cb);
    },
    getContexts: (filter: any, cb?: any) => wrap(call(`${P}:getContexts`, filter || {}), cb),
    getPlatformInfo: (cb?: any) => wrap(Promise.resolve({ os: 'win', arch: 'x86-64', nacl_arch: 'x86-64' }), cb),
    reload: () => { ipc.send(`${P}:reload`); },
    openOptionsPage: (cb?: any) => { ipc.send(`${P}:openOptions`); return wrap(Promise.resolve(), cb); },
  };

  // ---- storage ----------------------------------------------------------------------
  const area = (name: 'local' | 'session') => ({
    get: (keys?: any, cb?: any) => {
      if (typeof keys === 'function') { cb = keys; keys = null; }
      return wrap(call(`${P}:storage`, name, 'get', keys === undefined ? null : keys), cb);
    },
    set: (items: any, cb?: any) => wrap(call(`${P}:storage`, name, 'set', items).then(() => undefined), cb),
    remove: (keys: any, cb?: any) => wrap(call(`${P}:storage`, name, 'remove', keys).then(() => undefined), cb),
    clear: (cb?: any) => wrap(call(`${P}:storage`, name, 'clear').then(() => undefined), cb),
    getBytesInUse: (_k: any, cb?: any) => wrap(Promise.resolve(0), cb),
    setAccessLevel: () => Promise.resolve(),
  });
  const storage = { local: area('local'), session: area('session'), onChanged: ev.storageChanged };

  // ---- tabs / windows ---------------------------------------------------------------
  const tabsOp = (op: string) => (...a: any[]) => {
    const cb = typeof a[a.length - 1] === 'function' ? a.pop() : undefined;
    return wrap(call(`${P}:tabs`, op, a), cb);
  };
  const tabs = {
    create: tabsOp('create'), update: tabsOp('update'), remove: tabsOp('remove'), get: tabsOp('get'),
    query: tabsOp('query'), reload: tabsOp('reload'),
    sendMessage: () => Promise.reject(new Error('tabs.sendMessage is not available in GST Keeper Helper')),
    onUpdated: ev.tabsUpdated, onRemoved: ev.tabsRemoved, onActivated: new ChromeEvent(), onCreated: new ChromeEvent(),
    TAB_ID_NONE: -1,
  };
  const winOp = (op: string) => (...a: any[]) => {
    const cb = typeof a[a.length - 1] === 'function' ? a.pop() : undefined;
    return wrap(call(`${P}:windows`, op, a), cb);
  };
  const windows = {
    create: winOp('create'), update: winOp('update'), get: winOp('get'), remove: winOp('remove'),
    getCurrent: winOp('getCurrent'), WINDOW_ID_CURRENT: -2, WINDOW_ID_NONE: -1,
    onRemoved: new ChromeEvent(), onFocusChanged: new ChromeEvent(),
  };

  // ---- alarms (kept in the context that sets them; the background lives as long as the Helper)
  const alarms = (() => {
    const all = new Map<string, { name: string; scheduledTime: number; periodInMinutes?: number; timer: any }>();
    const fire = (name: string) => {
      const a = all.get(name);
      if (!a) return;
      const pub = { name: a.name, scheduledTime: a.scheduledTime, periodInMinutes: a.periodInMinutes };
      if (a.periodInMinutes) {
        a.scheduledTime = Date.now() + a.periodInMinutes * 60_000;
        a.timer = setTimeout(() => fire(name), a.periodInMinutes * 60_000);
      } else all.delete(name);
      ev.alarm.dispatch([pub]);
    };
    const pub = (a: any) => (a ? { name: a.name, scheduledTime: a.scheduledTime, periodInMinutes: a.periodInMinutes } : undefined);
    return {
      create: (nameOrInfo: any, maybeInfo?: any) => {
        const name = typeof nameOrInfo === 'string' ? nameOrInfo : '';
        const i = (typeof nameOrInfo === 'string' ? maybeInfo : nameOrInfo) || {};
        const old = all.get(name);
        if (old) clearTimeout(old.timer);
        const delay = i.when != null ? Math.max(0, i.when - Date.now())
          : i.delayInMinutes != null ? i.delayInMinutes * 60_000
            : (i.periodInMinutes || 0) * 60_000;
        const a = { name, scheduledTime: Date.now() + delay, periodInMinutes: i.periodInMinutes, timer: null as any };
        a.timer = setTimeout(() => fire(name), delay);
        all.set(name, a);
        return Promise.resolve();
      },
      get: (name?: any, cb?: any) => { if (typeof name === 'function') { cb = name; name = ''; } return wrap(Promise.resolve(pub(all.get(name || ''))), cb); },
      getAll: (cb?: any) => wrap(Promise.resolve([...all.values()].map(pub)), cb),
      clear: (name?: any, cb?: any) => {
        if (typeof name === 'function') { cb = name; name = ''; }
        const a = all.get(name || '');
        if (a) { clearTimeout(a.timer); all.delete(name || ''); }
        return wrap(Promise.resolve(!!a), cb);
      },
      clearAll: (cb?: any) => { for (const a of all.values()) clearTimeout(a.timer); all.clear(); return wrap(Promise.resolve(true), cb); },
      onAlarm: ev.alarm,
    };
  })();

  // ---- idle -------------------------------------------------------------------------
  let idleInterval = 60;
  let idleTimer: any = null;
  let idleLast = 'active';
  function startIdlePoll() {
    if (idleTimer) return;
    idleTimer = setInterval(async () => {
      try {
        const s = await call(`${P}:idle`, idleInterval);
        if (s && s !== idleLast) { idleLast = s; ev.idleChanged.dispatch([s]); }
      } catch { /* ignore */ }
    }, 15_000);
  }
  const idle = {
    queryState: (secs: number, cb?: any) => wrap(call(`${P}:idle`, secs), cb),
    setDetectionInterval: (s: number) => { idleInterval = Math.max(15, Number(s) || 60); },
    onStateChanged: ev.idleChanged,
  };

  // ---- downloads / notifications / offscreen / declarativeNetRequest -----------------
  const downloads = {
    search: (q: any, cb?: any) => wrap(call(`${P}:downloads`, 'search', q || {}), cb),
    download: (o: any, cb?: any) => wrap(call(`${P}:downloads`, 'download', o || {}), cb),
    onCreated: ev.dlCreated, onChanged: ev.dlChanged,
  };
  const notifications = {
    create: (...a: any[]) => {
      const cb = typeof a[a.length - 1] === 'function' ? a.pop() : undefined;
      const [nid, opts] = typeof a[0] === 'string' ? a : ['', a[0]];
      return wrap(call(`${P}:notify`, 'create', nid || ('n' + Date.now()), opts || {}), cb);
    },
    clear: (nid: string, cb?: any) => wrap(call(`${P}:notify`, 'clear', nid), cb),
    onClicked: ev.notifClicked, onClosed: new ChromeEvent(), onButtonClicked: new ChromeEvent(),
  };
  const offscreen = {
    createDocument: (p: any, cb?: any) => wrap(call(`${P}:offscreen`, 'create', p || {}), cb),
    closeDocument: (cb?: any) => wrap(call(`${P}:offscreen`, 'close'), cb),
    hasDocument: () => call(`${P}:offscreen`, 'has'),
    Reason: { BLOBS: 'BLOBS' },
  };
  const declarativeNetRequest = {
    updateDynamicRules: (o: any, cb?: any) => wrap(call(`${P}:dnr`, 'update', o || {}).then(() => undefined), cb),
    getDynamicRules: (f?: any, cb?: any) => { if (typeof f === 'function') { cb = f; f = undefined; } return wrap(call(`${P}:dnr`, 'get', f || {}), cb); },
    updateSessionRules: (o: any, cb?: any) => wrap(call(`${P}:dnr`, 'update', o || {}).then(() => undefined), cb),
    getSessionRules: (cb?: any) => wrap(call(`${P}:dnr`, 'get', {}), cb),
  };
  const extension = {
    isAllowedFileSchemeAccess: (cb?: any) => wrap(Promise.resolve(true), cb),
    isAllowedIncognitoAccess: (cb?: any) => wrap(Promise.resolve(false), cb),
    getURL: runtime.getURL,
  };
  const action = {
    setBadgeText: () => Promise.resolve(), setBadgeBackgroundColor: () => Promise.resolve(),
    setTitle: () => Promise.resolve(), setIcon: () => Promise.resolve(), openPopup: () => { ipc.send(`${P}:openPopup`); return Promise.resolve(); },
  };

  const chromeObj: any = { runtime, storage, extension };
  if (kind !== 'content') {
    Object.assign(chromeObj, { tabs, windows, alarms, idle, downloads, notifications, offscreen, declarativeNetRequest, action });
  }
  return chromeObj;
}
