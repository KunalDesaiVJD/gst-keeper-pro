#!/usr/bin/env node
// White-label Phase 1 (14 Dec 2026): no screen, export, e-mail or prompt names a
// firm. The firm's name, FRN, address, partner, e-mail and logo come only from
// firm_profile (src/lib/firmBrand.ts in the app, supabase/functions/_shared/firm.ts
// in Edge Functions). Comments may name the firm (history); code and text may not.
// Run by `npm run typecheck`. Since Phase 2 (14 Dec 2026) the app's and the
// database's addresses too: the app uses window.location.origin and its .env,
// Edge Functions tenant_instance (loadFirm) and SUPABASE_URL; the extension's
// own copy (extension/config.js, manifest.json) is built per firm by
// scripts/build-extension.mjs and is not scanned. docs/WHITE_LABEL.md.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIRM = /gst\.vjdesai\.com|gcquafqxbykxkbexcdpy|V\. ?J\. ?Desai|VJ Desai|113541W|Ratnaakar|9426662515|153784|Kunal|gst@vjdesai\.com|@vjdesai\.com|['"`]vjdesai\.com['"`]/;
const SCAN = ['src', 'supabase/functions', 'index.html'];
const SKIP = [/\/test\//, /\.test\.ts$/, /src\/integrations\/supabase\/types\.ts$/, /supabase\/functions\/.*README\.md$/];

const files = [];
const walk = (p) => {
  const st = fs.statSync(p);
  if (st.isDirectory()) for (const f of fs.readdirSync(p)) walk(path.join(p, f));
  else if (/\.(tsx?|mjs|js|css|html)$/.test(p)) files.push(p);
};
for (const s of SCAN) walk(path.join(ROOT, s));

// Blank out comments, keeping line numbers.
const strip = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');

const bad = [];
for (const f of files) {
  const rel = path.relative(ROOT, f).replace(/\\/g, '/');
  if (SKIP.some((re) => re.test(rel))) continue;
  strip(fs.readFileSync(f, 'utf8')).split('\n').forEach((line, i) => {
    if (FIRM.test(line)) bad.push(`${rel}:${i + 1}: ${line.trim().slice(0, 140)}`);
  });
}
for (const a of ['src/assets/logo.png', 'src/assets/logo-small.png', 'src/assets/logo-icon.png']) {
  if (fs.existsSync(path.join(ROOT, a))) bad.push(`${a}: a firm's logo is bundled; it belongs in firm_profile.logo_data`);
}

if (bad.length) {
  console.error('verify-tenant-branding: the firm is named in code (read it from firm_profile, src/lib/firmBrand.ts):');
  for (const b of bad) console.error('  ' + b);
  process.exit(1);
}
console.log(`verify-tenant-branding: OK (${files.length} files, no firm named outside comments)`);
