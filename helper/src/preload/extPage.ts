/* eslint-disable @typescript-eslint/no-explicit-any -- the chrome.* shim mirrors untyped extension APIs */
// Preload for the extension's own pages inside the Helper: the background
// (background.js, run as a page instead of a service worker), the popup and
// the offscreen page. contextIsolation is off for these, so window.chrome set
// here is the one the extension's scripts see.
import { ipcRenderer } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { buildChrome, ContextKind } from '../shared/chromeShim';
import { loadMessages } from '../shared/extFiles';

const arg = (name: string) => {
  const hit = process.argv.find((a) => a.startsWith(`--gstk-${name}=`));
  return hit ? decodeURIComponent(hit.slice(name.length + 8)) : '';
};
const kind = (arg('kind') || 'popup') as ContextKind;
const extDir = arg('ext-dir');
const id = arg('ext-id');
const ipcPrefix = arg('ipc') || 'ext';
const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));

const g = globalThis as any;
const urlBase = arg('url-base') || undefined;
const chromeObj = buildChrome(ipcRenderer, { id, manifest, kind, ipc: ipcPrefix, urlBase, messages: loadMessages(extDir, manifest) });
if (urlBase) g.browser = chromeObj; // some extensions written for both browsers use browser.*
try { Object.defineProperty(g, 'chrome', { value: chromeObj, writable: true, configurable: true }); } catch { g.chrome = chromeObj; }

/** Runs one of the extension's files as a classic script in this page's global scope. */
function runFile(rel: string) {
  const file = path.resolve(extDir, rel);
  if (!file.startsWith(path.resolve(extDir) + path.sep)) throw new Error('importScripts outside the extension: ' + rel);
  const src = fs.readFileSync(file, 'utf8');
  vm.runInThisContext(src, { filename: `chrome-extension://${id}/${rel.replace(/\\/g, '/')}` });
}

if (kind === 'background') {
  // A service worker's importScripts is synchronous; so is this.
  g.importScripts = (...files: string[]) => { for (const f of files) runFile(f); };
  const bg = manifest.background || {};
  // A classic service worker or MV2 background scripts run here; a module worker and a background
  // page load from the page itself (src/main/extHost.ts serves them).
  const files: string[] = bg.page || (bg.service_worker && bg.type === 'module') ? []
    : bg.service_worker ? [bg.service_worker] : (bg.scripts || []);
  try {
    for (const f of files) runFile(f);
    ipcRenderer.send(`${ipcPrefix}:backgroundReady`, true);
  } catch (e) {
    console.error('[gstk-helper] background failed to start:', e);
    ipcRenderer.send(`${ipcPrefix}:backgroundReady`, false, String((e as Error)?.stack || e));
  }
}
