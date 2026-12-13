#!/usr/bin/env node
// One firm's copy of the Chrome extension (white-label Phase 2, 14 Dec 2026).
//
//   node scripts/build-extension.mjs --project <supabase ref> --anon-key <public key> \
//     --app-origin https://gst.firm.com [--app-origin https://preview.vercel.app] \
//     [--name "ABC & Co. GST Keeper Sync"] [--out dist/extension-abc]
//
// Copies extension/ and rewrites, for that firm only: config.js (its Supabase
// address, public key and app addresses), the manifest's Supabase host
// permission, the app-bridge content script's matches and the extension's name.
// Writes <out>/ and <out>.zip (load unpacked, or upload the zip). The firm's own
// database and domain are the only ones this copy will talk to. Refuses the two
// Supabase projects that are not GST Keeper firms (CLAUDE.md). docs/WHITE_LABEL.md.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'extension');
const REFUSED = ['hubyywmodekfdzhwiumb', 'mlgxmhzlqykwdvvybhnk'];

const args = process.argv.slice(2);
const one = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const many = (k) => args.flatMap((a, i) => (a === k ? [args[i + 1]] : [])).filter(Boolean);
const die = (m) => { console.error(`build-extension: ${m}`); process.exit(1); };

const project = one('--project');
const anon = one('--anon-key');
const origins = many('--app-origin').map((o) => o.trim().replace(/\/+$/, '').toLowerCase());
if (!project || !/^[a-z0-9]{20}$/.test(project)) die('--project <20-letter Supabase project ref> is required');
if (REFUSED.includes(project)) die(`${project} is not a GST Keeper firm's database`);
if (!anon || !/^eyJ[\w-]+\.[\w-]+\.[\w-]+$|^sb_publishable_[\w-]+$/.test(anon)) die('--anon-key <the project\'s public (anon / publishable) key> is required');
try {
  const role = JSON.parse(Buffer.from(anon.split('.')[1] ?? '', 'base64url').toString()).role;
  if (role && role !== 'anon') die(`that key's role is "${role}"; only the public anon key goes in a browser extension`);
} catch { /* a publishable key is not a JWT */ }
if (!origins.length) die('--app-origin https://<the firm\'s GST Keeper domain> is required');
for (const o of origins) if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(o)) die(`${o} is not an https origin`);
const supabaseUrl = `https://${project}.supabase.co`;
const name = one('--name') || 'GST Keeper Portal Sync';
const out = path.resolve(ROOT, one('--out') || `dist/extension-${project}`);

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(SRC, out, { recursive: true, filter: (p) => !/[\\/](test|node_modules)([\\/]|$)/.test(path.relative(SRC, p) ? '/' + path.relative(SRC, p) : '') });

fs.writeFileSync(path.join(out, 'config.js'), `// Public config for ${name} (built ${new Date().toISOString().slice(0, 10)} by scripts/build-extension.mjs).
// The publishable (anon) key the firm's web app already ships; access is governed by RLS.
globalThis.GSTK_CONFIG = {
  APP_ORIGINS: ${JSON.stringify(origins)},
  SUPABASE_URL: ${JSON.stringify(supabaseUrl)},
  SUPABASE_ANON_KEY:
    ${JSON.stringify(anon)},
};
`);

const mPath = path.join(out, 'manifest.json');
const m = JSON.parse(fs.readFileSync(mPath, 'utf8'));
m.name = name;
m.host_permissions = m.host_permissions.map((h) => (/\.supabase\.co\/\*$/.test(h) ? `${supabaseUrl}/*` : h));
let bridged = false;
for (const cs of m.content_scripts) {
  if (cs.js.includes('appbridge.js')) {
    cs.matches = origins.map((o) => `${o}/*`);
    if (!cs.js.includes('config.js')) cs.js.unshift('config.js');
    bridged = true;
  }
}
if (!bridged) die('the manifest has no appbridge.js content script');
fs.writeFileSync(mPath, JSON.stringify(m, null, 2) + '\n');

// Nothing of another firm's left in the copy's code.
const leftovers = [];
for (const f of fs.readdirSync(out)) {
  if (!/\.(js|json|html)$/.test(f)) continue;
  const s = fs.readFileSync(path.join(out, f), 'utf8');
  for (const bad of ['gcquafqxbykxkbexcdpy', 'gst.vjdesai.com', 'gst-keeper-pro.vercel.app']) {
    if (s.includes(bad) && !origins.some((o) => o.includes(bad)) && project !== 'gcquafqxbykxkbexcdpy') leftovers.push(`${f}: ${bad}`);
  }
}
if (leftovers.length) die(`the copy still names another firm:\n  ${leftovers.join('\n  ')}`);

const zip = `${out}.zip`;
fs.rmSync(zip, { force: true });
execFileSync('zip', ['-qr', zip, '.'], { cwd: out });
console.log(`build-extension: ${name} ${m.version} for ${supabaseUrl}, app ${origins.join(', ')}\n  ${path.relative(ROOT, out)}/ and ${path.relative(ROOT, zip)}`);
