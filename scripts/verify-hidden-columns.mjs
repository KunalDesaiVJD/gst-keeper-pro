// The login hashes (clients.client_password, profiles.password) are not
// readable with the public key (migration 20261206140000, column grants), so
// the database refuses `select('*')`, a bare `select()` and `clients(*)` /
// `profiles(*)` embeds on those tables. This check fails on any of them in the
// app, the extension or the office agent. Run by `npm run typecheck`.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DIRS = ['src', 'extension', 'agent/src'];
const files = [];
const walk = (d) => {
  if (!fs.existsSync(d)) return;
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'test' || e.name.startsWith('.')) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|tsx|js|mjs)$/.test(e.name)) files.push(p);
  }
};
DIRS.forEach((d) => walk(path.join(ROOT, d)));

const bad = [];
for (const f of files) {
  const s = fs.readFileSync(f, 'utf8');
  const lineOf = (i) => s.slice(0, i).split('\n').length;
  const from = /from\(\s*['"`](clients|profiles)['"`][^)]*\)/g;
  let m;
  while ((m = from.exec(s))) {
    const rest = s.slice(m.index, m.index + 4000);
    const end = rest.search(/;|\n\s*\n/);
    const chain = end > 0 ? rest.slice(0, end) : rest;
    const sel = chain.match(/\.select\(([^)]*)\)/);
    if (sel && (sel[1].trim() === '' || /^['"`]\s*\*/.test(sel[1].trim()))) bad.push(`${path.relative(ROOT, f)}:${lineOf(m.index)} select ${sel[1].trim() || '()'} on ${m[1]}`);
  }
  const rest = /(clients|profiles)\?select=\*/g;
  while ((m = rest.exec(s))) bad.push(`${path.relative(ROOT, f)}:${lineOf(m.index)} ${m[0]}`);
  const embed = /\b(clients|profiles)(![\w]+)?\s*\(\s*\*\s*\)/g;
  while ((m = embed.exec(s))) bad.push(`${path.relative(ROOT, f)}:${lineOf(m.index)} embed ${m[0]}`);
}
if (bad.length) {
  console.error('verify-hidden-columns: name the columns (CLIENT_COLUMNS in src/lib/clientColumns.ts for a whole client row):');
  for (const b of bad) console.error('  ' + b);
  process.exit(1);
}
console.log(`verify-hidden-columns: ok, no select('*') on clients or profiles (${files.length} files checked).`);
