/* eslint-disable @typescript-eslint/no-explicit-any -- the chrome.* shim mirrors untyped extension APIs */
// Preload for every browser window of the Helper (the GST portal, any window
// it opens, and the hidden relay windows of the local bridge). It does what
// Chrome does for an extension's content_scripts: on a matching page it runs
// the "MAIN" world scripts in the page's own world at document_start, and the
// others in an isolated world (this preload's own world, contextIsolation on)
// with chrome.* from the shim.
//
// Extra extensions (a firm's CAPTCHA filler, dropped into the Helper's
// extensions folder) run their content scripts here too, each with its own
// chrome.* object (best effort: wrapped in a function, so `chrome` is theirs).
//
// A relay window (--gstk-relay=1) stands in for the GST Keeper tab that the
// app is in Chrome: what GST Keeper posts reaches this page through the main
// process and is re-posted here, so the extension's real appbridge.js answers
// it; what appbridge.js posts back goes the other way (src/main/bridge.ts).
import { contextBridge, ipcRenderer } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { buildChrome } from '../shared/chromeShim';
import { loadMessages } from '../shared/extFiles';
import { matchesAny } from '../shared/matchPattern';

const arg = (name: string) => {
  const hit = process.argv.find((a) => a.startsWith(`--gstk-${name}=`));
  return hit ? decodeURIComponent(hit.slice(name.length + 8)) : '';
};
const extDir = arg('ext-dir');
const id = arg('ext-id');
const isRelay = arg('relay') === '1';
let extras: { dir: string; id: string; ipc: string }[] = [];
try { extras = JSON.parse(arg('extras') || '[]'); } catch { extras = []; }

const g = globalThis as any;
const at = (cs: any) => String(cs.run_at || 'document_idle');
const readIn = (dir: string, rel: string) => {
  const file = path.resolve(dir, rel);
  if (!file.startsWith(path.resolve(dir) + path.sep)) throw new Error('content script outside the extension: ' + rel);
  return fs.readFileSync(file, 'utf8');
};
const top = process.isMainFrame;
// In a frame, only the content scripts that ask for all_frames (as Chrome).
const entriesFor = (manifest: any, url: string) => (manifest.content_scripts || []).filter((cs: any) =>
  (top || cs.all_frames === true)
  && matchesAny(cs.matches, url) && !(cs.exclude_matches && cs.exclude_matches.length && matchesAny(cs.exclude_matches, url)));

/** Runs entries at their run_at; returns once all are scheduled. `onIdle` runs after the last document_idle entry. */
function schedule(entries: any[], runEntry: (cs: any) => void, onIdle?: () => void) {
  for (const cs of entries) if (at(cs) === 'document_start') runEntry(cs);
  const later = entries.filter((cs: any) => at(cs) !== 'document_start');
  const go = () => {
    for (const cs of later.filter((c: any) => at(c) === 'document_end')) runEntry(cs);
    setTimeout(() => {
      for (const cs of later.filter((c: any) => at(c) === 'document_idle')) runEntry(cs);
      onIdle?.();
    }, 0);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go, { once: true });
  else go();
}

function solvePortalLoginCaptcha() {
  let pending = false;
  let lastAttemptImage = '';
  let activeImage = '';
  let retries = 0;
  let retryAfter = 0;
  setInterval(async () => {
    if (pending || document.documentElement.getAttribute('data-gstk-helper-captcha') !== 'ready') return;
    const input = document.querySelector('#captcha') as HTMLInputElement | null;
    const image = document.querySelector('#imgCaptcha') as HTMLImageElement | null;
    if (!input || input.value || !image?.complete || image.naturalWidth < 20 || image.naturalHeight < 10) return;

    let captured: string;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext('2d')?.drawImage(image, 0, 0);
      captured = canvas.toDataURL('image/png');
    } catch { return; }
    if (captured !== activeImage) {
      activeImage = captured;
      retries = 0;
      retryAfter = 0;
    }
    if (captured === lastAttemptImage || Date.now() < retryAfter) return;

    pending = true;
    document.documentElement.setAttribute('data-gstk-helper-captcha-solving', '1');
    try {
      const answer = await ipcRenderer.invoke('ext:solveLoginCaptcha', captured) as { attempted: boolean; text?: string; retryable?: boolean };
      if (answer.attempted) {
        if (answer.retryable && retries < 2) {
          retries++;
          retryAfter = Date.now() + retries * 1500;
        } else {
          lastAttemptImage = captured;
          retries = 0;
          retryAfter = 0;
        }
      }
      if (answer.text && !input.value && input.isConnected
          && document.documentElement.getAttribute('data-gstk-helper-captcha') === 'ready'
          && image.isConnected && document.querySelector('#imgCaptcha') === image && image.complete) {
        const current = document.createElement('canvas');
        current.width = image.naturalWidth;
        current.height = image.naturalHeight;
        current.getContext('2d')?.drawImage(image, 0, 0);
        if (current.toDataURL('image/png') === captured) {
          (input as HTMLInputElement & { gstkSolvedImage?: string }).gstkSolvedImage = captured;
          input.value = answer.text;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    } catch (error) { console.error('[gstk-helper] CAPTCHA solve failed:', error); }
    finally {
      pending = false;
      document.documentElement.removeAttribute('data-gstk-helper-captcha-solving');
    }
  }, 1500);
}

function main() {
  if (!extDir) return;
  const url = location.href;
  if (!/^https?:/i.test(url)) return;
  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
  const entries = entriesFor(manifest, url);

  // Hidden windows ("Show browser windows" off): a portal CAPTCHA waiting for a
  // person brings its window up. Only reads the page; never touches the field.
  if (top && /(^|\.)gst\.gov\.in$/i.test(location.hostname)) {
    if (location.hostname === 'services.gst.gov.in' && location.pathname === '/services/login') solvePortalLoginCaptcha();
    let emptyFor = 0;
    setInterval(() => {
      const c = document.querySelector('#captcha') as HTMLInputElement | null;
      emptyFor = c && c.offsetParent !== null && !c.value
        && document.documentElement.getAttribute('data-gstk-helper-captcha-solving') !== '1' ? emptyFor + 1 : 0;
      // Empty for ~6 s: a CAPTCHA extension had its chance, so a person is needed.
      if (emptyFor >= 4) ipcRenderer.send('ext:needsUser', 'captcha');
    }, 1500);
  }

  // Extra extensions: read now (Node is taken out of this world below).
  const extraPlans = extras.map((x) => {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(x.dir, 'manifest.json'), 'utf8'));
      const es = entriesFor(m, url);
      if (!es.length) return null;
      const chromeX = buildChrome(ipcRenderer, {
        id: x.id, manifest: m, kind: 'content', ipc: x.ipc, urlBase: `gstk-ext://${x.id}/`, messages: loadMessages(x.dir, m),
      });
      return { x, m, es, chromeX, src: new Map<string, string>(es.flatMap((cs: any) => (cs.js || []).map((rel: string) => [rel, readIn(x.dir, rel)]))) };
    } catch (e) { console.error('[gstk-helper] extra extension failed:', x.dir, e); return null; }
  }).filter(Boolean) as any[];

  const relay = isRelay && top;
  if (!entries.length && !extraPlans.length && !relay) return;

  const runInIsolated = (rel: string) => vm.runInThisContext(readIn(extDir, rel), { filename: `chrome-extension://${id}/${rel}` });
  let chromeReady = false;
  const ensureChrome = () => {
    if (chromeReady) return;
    chromeReady = true;
    const chromeObj = buildChrome(ipcRenderer, { id, manifest, kind: 'content' });
    try { Object.defineProperty(g, 'chrome', { value: chromeObj, writable: true, configurable: true }); } catch { g.chrome = chromeObj; }
  };
  // Keep what this preload needs, then take Node's globals out of the
  // isolated world so the extensions' scripts see a browser, not Node.
  const dropNode = () => {
    for (const k of ['process', 'Buffer', 'global', 'require', 'module', 'exports']) {
      try { delete g[k]; } catch { /* not configurable */ }
    }
  };

  const runEntry = (cs: any) => {
    const files: string[] = cs.js || [];
    if (String(cs.world || '').toUpperCase() === 'MAIN') {
      for (const rel of files) {
        try {
          // A function whose body is the script; executeInMainWorld runs its source in the page's world.
          const fn = vm.runInThisContext('(function () {\n' + readIn(extDir, rel) + '\n})', { filename: rel });
          contextBridge.executeInMainWorld({ func: fn });
        } catch (e) { console.error('[gstk-helper] main-world script failed:', rel, e); }
      }
      return;
    }
    ensureChrome();
    for (const rel of files) {
      try { runInIsolated(rel); } catch (e) { console.error('[gstk-helper] content script failed:', rel, e); }
    }
  };

  const runExtra = (plan: any) => (cs: any) => {
    for (const rel of (cs.js || []) as string[]) {
      try {
        const body = plan.src.get(rel) || '';
        if (String(cs.world || '').toUpperCase() === 'MAIN') {
          const fn = vm.runInThisContext('(function () {\n' + body + '\n})', { filename: rel });
          contextBridge.executeInMainWorld({ func: fn });
        } else {
          const fn = vm.runInThisContext('(function (chrome, browser) {\n' + body + '\n})', { filename: `gstk-ext://${plan.x.id}/${rel}` });
          fn.call(g, plan.chromeX, plan.chromeX);
        }
      } catch (e) { console.error('[gstk-helper] extra content script failed:', plan.x.dir, rel, e); }
    }
  };

  if (relay) wireRelay();
  if (top && !isRelay && /^https:\/\/([^/]+\.)?gst\.gov\.in\//i.test(url)) wirePageFiles();
  if (entries.length || relay) ensureChrome();
  dropNode();
  schedule(entries, runEntry, relay ? () => setTimeout(() => ipcRenderer.send('relay:ready'), 30) : undefined);
  for (const plan of extraPlans) schedule(plan.es, runExtra(plan));
}

// 0.4.13: a file a portal page builds as a Blob (inject.js posts it as
// __gstkPdf to its own window) goes to the Helper, which hands a PDF on to the
// portal page that opened this window (the filed GSTR-3B's PDF is built in a
// window of its own) and saves it to Downloads for the person.
function wirePageFiles() {
  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data && e.data.__gstkPdf;
    if (typeof d !== 'string' || d.length > 36 * 1024 * 1024) return;
    try { ipcRenderer.send('ext:pageFile', d); } catch { /* the page goes on */ }
  });
}

function wireRelay() {
  // In: what GST Keeper posted, re-posted in this page's own world (appbridge.js checks e.source === window).
  ipcRenderer.on('relay:in', (_e, data: any) => {
    try {
      contextBridge.executeInMainWorld({
        func: (d: any) => { window.postMessage(d, location.origin); },
        args: [data],
      });
    } catch (e) { console.error('[gstk-helper] relay in failed:', e); }
  });
  // Out: everything appbridge.js posts (it answers with window.postMessage), except what came in.
  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || typeof d !== 'object' || d.__gstkHelperIn) return;
    try { ipcRenderer.send('relay:out', JSON.parse(JSON.stringify(d))); } catch (err) { console.error('[gstk-helper] relay out failed:', err); }
  });
}

try { main(); } catch (e) { console.error('[gstk-helper] tab preload failed:', e); }
