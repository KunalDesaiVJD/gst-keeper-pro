/* eslint-disable @typescript-eslint/no-explicit-any -- the chrome.* shim mirrors untyped extension APIs */
// Preload for every browser window of the Helper (GST Keeper itself, the GST
// portal, any window they open). It does what Chrome does for the extension's
// content_scripts: on a matching page it runs the "MAIN" world scripts in the
// page's own world at document_start, and the others in an isolated world (this
// preload's own world, contextIsolation on) with chrome.* from the shim.
import { contextBridge, ipcRenderer } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { buildChrome } from '../shared/chromeShim';
import { matchesAny } from '../shared/matchPattern';

const arg = (name: string) => {
  const hit = process.argv.find((a) => a.startsWith(`--gstk-${name}=`));
  return hit ? decodeURIComponent(hit.slice(name.length + 8)) : '';
};
const extDir = arg('ext-dir');
const id = arg('ext-id');

function main() {
  if (!extDir || !process.isMainFrame) return;
  const url = location.href;
  if (!/^https?:/i.test(url)) return;
  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
  const entries = (manifest.content_scripts || []).filter((cs: any) =>
    matchesAny(cs.matches, url) && !(cs.exclude_matches && cs.exclude_matches.length && matchesAny(cs.exclude_matches, url)));
  if (!entries.length) return;

  const read = (rel: string) => {
    const file = path.resolve(extDir, rel);
    if (!file.startsWith(path.resolve(extDir) + path.sep)) throw new Error('content script outside the extension: ' + rel);
    return fs.readFileSync(file, 'utf8');
  };

  // Keep what this preload needs, then take Node's globals out of the
  // isolated world so the extension's scripts see a browser, not Node.
  const runInIsolated = (rel: string) => vm.runInThisContext(read(rel), { filename: `chrome-extension://${id}/${rel}` });
  const g = globalThis as any;
  let chromeReady = false;
  const ensureChrome = () => {
    if (chromeReady) return;
    chromeReady = true;
    const chromeObj = buildChrome(ipcRenderer, { id, manifest, kind: 'content' });
    try { Object.defineProperty(g, 'chrome', { value: chromeObj, writable: true, configurable: true }); } catch { g.chrome = chromeObj; }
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
          const fn = vm.runInThisContext('(function () {\n' + read(rel) + '\n})', { filename: rel });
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

  const at = (cs: any) => String(cs.run_at || 'document_idle');
  // document_start: now. document_end: DOMContentLoaded. document_idle: just after it.
  for (const cs of entries) if (at(cs) === 'document_start') runEntry(cs);
  const later = entries.filter((cs: any) => at(cs) !== 'document_start');
  if (later.length) {
    ensureChrome();
    const go = () => {
      for (const cs of later.filter((c: any) => at(c) === 'document_end')) runEntry(cs);
      setTimeout(() => { for (const cs of later.filter((c: any) => at(c) === 'document_idle')) runEntry(cs); }, 0);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go, { once: true });
    else go();
  }
}

try { main(); } catch (e) { console.error('[gstk-helper] tab preload failed:', e); }
