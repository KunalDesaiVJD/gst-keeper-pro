/* eslint-disable @typescript-eslint/no-explicit-any -- manifests are untyped */
// Other extensions in the Helper (e.g. the firm's own CAPTCHA filler, as it is
// installed in Chrome today): a copy of the extension's folder in
// <Helper data>/extensions/<name>/, loaded through the same chrome.* stand-in
// as the GST Keeper extension (extHost.ts). Its own settings (an API key it
// asks for, say) live in its own storage file in the Helper's data folder and
// survive restarts and Helper updates. The Helper never solves a CAPTCHA
// itself: it only runs the extension the firm already uses.
import fs from 'node:fs';
import path from 'node:path';
import { loadMessages, resolveMsg } from '../shared/extFiles';

export interface ExtraMeta { name: string; title: string; version: string; sourceId: string | null; from: string; addedAt: string }
export const META_FILE = '.gstk-helper.json';
const CHROME_ID = /^[a-p]{32}$/;

function readManifest(dir: string): any | null {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); } catch { return null; }
}

/** Compares Chrome version folder names like "3.2.1_0". */
function versionKey(v: string): number[] { return v.split(/[._]/).map((x) => Number(x) || 0); }
function newer(a: string, b: string): number {
  const x = versionKey(a); const y = versionKey(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
  return 0;
}

/**
 * The unpacked extension folder for what the person picked: the folder itself
 * when it holds manifest.json, else (Chrome's <profile>\Extensions\<id>) its
 * newest version folder that holds one.
 */
export function resolveExtensionFolder(picked: string): { dir: string; sourceId: string | null } | null {
  if (readManifest(picked)) {
    const parent = path.basename(path.dirname(picked));
    return { dir: picked, sourceId: CHROME_ID.test(parent) ? parent : (CHROME_ID.test(path.basename(picked)) ? path.basename(picked) : null) };
  }
  let subs: string[] = [];
  try { subs = fs.readdirSync(picked).filter((n) => fs.statSync(path.join(picked, n)).isDirectory() && readManifest(path.join(picked, n))); } catch { return null; }
  if (!subs.length) return null;
  subs.sort(newer);
  const best = subs[subs.length - 1];
  const base = path.basename(picked);
  return { dir: path.join(picked, best), sourceId: CHROME_ID.test(base) ? base : null };
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'extension';

/** Is this the GST Keeper extension itself (built in already)? */
export function isGstKeeperExtension(dir: string): boolean {
  return fs.existsSync(path.join(dir, 'appbridge.js')) && fs.existsSync(path.join(dir, 'content.js'));
}

/**
 * Copies an extension into the extensions folder. Returns its folder name.
 * The same extension added again (same Chrome id, or same name) replaces the
 * old copy's files and keeps its settings (the storage file is by folder name).
 */
export function addExtension(extrasDir: string, picked: string): ExtraMeta {
  const r = resolveExtensionFolder(picked);
  if (!r) throw new Error('No extension found there. Pick the folder that holds manifest.json, or Chrome\'s Extensions\\<id> folder.');
  if (isGstKeeperExtension(r.dir)) throw new Error('That is the GST Keeper extension, which the Helper already has built in.');
  const m = readManifest(r.dir);
  const title = resolveMsg(m.name, loadMessages(r.dir, m)) || 'Extension';
  const name = r.sourceId || slug(title);
  const dest = path.join(extrasDir, name);
  if (path.resolve(dest) === path.resolve(r.dir)) throw new Error('That extension is already in the Helper.');
  fs.mkdirSync(extrasDir, { recursive: true });
  const tmp = dest + '.adding';
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.cpSync(r.dir, tmp, { recursive: true, filter: (src) => !/[\\/]_metadata([\\/]|$)/.test(src.slice(r.dir.length)) });
  const meta: ExtraMeta = { name, title, version: String(m.version || ''), sourceId: r.sourceId, from: r.dir, addedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(tmp, META_FILE), JSON.stringify(meta, null, 2));
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(tmp, dest);
  return meta;
}

export function extraMeta(dir: string): ExtraMeta | null {
  try { return JSON.parse(fs.readFileSync(path.join(dir, META_FILE), 'utf8')); } catch { return null; }
}

/** Takes an extension out (its folder; its settings file too when asked). */
export function removeExtension(extrasDir: string, name: string, storageFile?: string) {
  const dir = path.resolve(extrasDir, name);
  if (!dir.startsWith(path.resolve(extrasDir) + path.sep)) throw new Error('not in the extensions folder');
  fs.rmSync(dir, { recursive: true, force: true });
  if (storageFile) fs.rmSync(storageFile, { force: true });
}
