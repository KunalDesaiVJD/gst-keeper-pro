#!/usr/bin/env node
// No role is ever hard-coded (the firm, 13 Dec 2026). What the signed-in user
// may do is a duty: `can('<duty>')` from useAuth (src/lib/duties/catalog.ts),
// `gst_can` / `gst_require` in SQL. This check refuses, in src/, any comparison
// with a privileged level's name ('firm_admin', 'gst_manager', 'superadmin'):
//   x === 'firm_admin', 'gst_manager' !== y, ['firm_admin', ...].includes(...),
//   roles: ['firm_admin', ...] on a menu entry.
// Allowed:
//   - the files below (the sign-in's own level, the seller's routing, another
//     person's level as data in src/lib/staffLevels.ts, the catalogue);
//   - a line marked `duties-ok: <why>` on it or on the line before, for a
//     comparison of ANOTHER person's level that the database still checks by
//     level (say why).
// Display labels (`case 'firm_admin': return 'Firm Admin'`) are not checks.
// Run by `npm run typecheck`.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ALLOW = new Set([
  'src/contexts/AuthContext.tsx',        // derives the sign-in's level and the day-one fallback
  'src/components/layout/MainLayout.tsx', // the seller's login opens /subscriptions only
  'src/pages/SubscriptionsPage.tsx',      // the seller's own page
  'src/lib/staffLevels.ts',               // another person's level, as data (isGstManagerLevel, isFirmAdminLevel)
  'src/lib/duties/catalog.ts',            // the day-one holders of each duty
]);
const SKIP_DIRS = new Set(['node_modules', 'integrations']);

const files = [];
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|tsx|js|jsx)$/.test(e.name)) files.push(p);
  }
};
walk(path.join(ROOT, 'src'));

const NAME = String.raw`['"\`](?:firm_admin|gst_manager|superadmin)['"\`]`;
const PATTERNS = [
  new RegExp(String.raw`(?:===|!==|==|!=)\s*${NAME}`),
  new RegExp(String.raw`${NAME}\s*(?:===|!==|==|!=)`),
  new RegExp(String.raw`\[[^\]]*${NAME}[^\]]*\]\s*\.\s*includes\s*\(`),
  new RegExp(String.raw`\broles\s*:\s*\[[^\]]*${NAME}`),
];

const bad = [];
for (const f of files) {
  const rel = path.relative(ROOT, f).replace(/\\/g, '/');
  if (ALLOW.has(rel)) continue;
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  lines.forEach((line, i) => {
    const code = line.replace(/\/\/.*$/, '');
    if (!PATTERNS.some((re) => re.test(code))) return;
    if (/duties-ok:\s*\S/.test(line) || (i > 0 && /duties-ok:\s*\S/.test(lines[i - 1]))) return;
    bad.push(`${rel}:${i + 1}: ${line.trim()}`);
  });
}

if (bad.length) {
  console.error(bad.map((b) => `verify-no-role-checks: ${b}`).join('\n'));
  console.error(`\nverify-no-role-checks: ${bad.length} direct role comparison(s). Ask can('<duty>') (src/lib/duties/catalog.ts) instead; another person's level goes through src/lib/staffLevels.ts.`);
  process.exit(1);
}
console.log(`verify-no-role-checks: ok (${files.length} files, no direct role comparison outside the allow-list)`);
