#!/usr/bin/env node
// Every migration after the white-label baseline runs on every firm's database
// (docs/WHITE_LABEL.md). Run by `npm run typecheck`. A migration not in
// supabase/baseline/manifest.txt is refused when it:
//   - names this firm's Supabase project or web address (read tenant_supabase_url()
//     / tenant_app_origin() instead),
//   - names a row by its UUID (a data fix: supabase/data-fixes/), unless the line
//     ends with the comment `-- uuid-ok` (a fixed id the migration itself creates).
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MIG = path.join(ROOT, 'supabase', 'migrations');
const manifestPath = path.join(ROOT, 'supabase', 'baseline', 'manifest.txt');
const cutoff = fs.readFileSync(path.join(ROOT, 'supabase', 'baseline', 'CUTOFF'), 'utf8').trim();
const inBase = fs.existsSync(manifestPath)
  ? new Set(fs.readFileSync(manifestPath, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')))
  : null;
// The migration that takes these addresses out of the database names them to find them.
const ALLOWED = new Set(['20261213210000_tenant_instance_and_ledger.sql']);

const problems = [];
for (const f of fs.readdirSync(MIG).filter((x) => x.endsWith('.sql')).sort()) {
  if (inBase ? inBase.has(f) : f.slice(0, 14) < cutoff) continue;
  if (ALLOWED.has(f)) continue;
  const lines = fs.readFileSync(path.join(MIG, f), 'utf8').split('\n');
  lines.forEach((line, i) => {
    const code = line.replace(/--(?! uuid-ok).*$/, '');
    if (/gcquafqxbykxkbexcdpy|gst\.vjdesai\.com/.test(code)) {
      problems.push(`${f}:${i + 1} names this firm's address; use tenant_supabase_url() / tenant_app_origin()`);
    }
    if (/'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'/i.test(code) && !/-- uuid-ok\s*$/.test(line)) {
      problems.push(`${f}:${i + 1} names a row by its UUID: move the data fix to supabase/data-fixes/ (or end the line with -- uuid-ok for an id this migration creates)`);
    }
  });
}
if (problems.length) {
  console.error('verify-migrations: FAILED (docs/WHITE_LABEL.md)');
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log('verify-migrations: ok (no firm address or row id in a migration after the baseline)');
