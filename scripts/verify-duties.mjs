#!/usr/bin/env node
// The duties catalogue (src/lib/duties/catalog.ts) and the SQL seeds of
// supabase/migrations/20261217110000_duties.sql and of every later migration
// that adds duties (in file order) must say the same thing: every
// duty with the same module, label, risk, screen and description, in the same
// order, and every level holding the same duties on day one. Every permission
// key of src/lib/permissionCatalog.ts is a duty too. Run by `npm run typecheck`
// (node --experimental-strip-types).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
// The first seed, then every later migration that adds duties, in file order.
const MIG_DIR = path.join(ROOT, 'supabase', 'migrations');
const MIGS = fs.readdirSync(MIG_DIR).filter((f) => f.endsWith('.sql') && f >= '20261217110000_duties.sql').sort()
  .map((f) => path.join(MIG_DIR, f))
  .filter((f) => fs.readFileSync(f, 'utf8').includes('INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES'));
const { DUTIES } = await import(pathToFileURL(path.join(ROOT, 'src', 'lib', 'duties', 'catalog.ts')).href);

const fails = [];
const sqls = MIGS.map((f) => fs.readFileSync(f, 'utf8'));
if (!MIGS.length || !MIGS[0].endsWith('20261217110000_duties.sql')) fails.push('20261217110000_duties.sql (the first duties seed) is missing');

// SQL string literal or NULL, as the seed writes them.
const lit = String.raw`(?:'(?:[^']|'')*'|NULL)`;
const unq = (s) => (s === 'NULL' ? null : s.slice(1, -1).replace(/''/g, "'"));

// 1. gst_duties seed
const dutyBlocks = sqls.map((sql) => sql.split('INSERT INTO public.gst_duties (key, module, label, risk, needs, description, sort) VALUES')[1]?.split('ON CONFLICT (key)')[0]);
if (dutyBlocks.some((b) => !b)) fails.push('a gst_duties seed is not where it is expected');
const dutyBlock = dutyBlocks.join('\n');
const rowRe = new RegExp(String.raw`\(\s*(${lit}),\s*(${lit}),\s*(${lit}),\s*(${lit}),\s*(${lit}),\s*(${lit}),\s*(\d+)\s*\)`, 'g');
const sqlDuties = [...(dutyBlock ?? '').matchAll(rowRe)].map((m) => ({
  key: unq(m[1]), module: unq(m[2]), label: unq(m[3]), risk: unq(m[4]), needs: unq(m[5]), description: unq(m[6]),
}));
if (sqlDuties.length !== DUTIES.length) fails.push(`catalog.ts has ${DUTIES.length} duties, the SQL seed ${sqlDuties.length}`);
DUTIES.forEach((d, i) => {
  const s = sqlDuties[i];
  if (!s) return;
  for (const f of ['key', 'module', 'label', 'risk', 'needs', 'description']) {
    if ((d[f] ?? null) !== s[f]) fails.push(`duty ${i + 1} (${d.key}): ${f} differs — catalog ${JSON.stringify(d[f])}, SQL ${JSON.stringify(s[f])}`);
  }
});
const keys = DUTIES.map((d) => d.key);
const dup = keys.filter((k, i) => keys.indexOf(k) !== i);
if (dup.length) fails.push(`duplicate duty keys: ${dup.join(', ')}`);
for (const d of DUTIES) {
  if (!/^[a-z][a-z0-9_]*$/.test(d.key)) fails.push(`duty key ${d.key} is not snake_case`);
  if (d.needs && !keys.includes(d.needs)) fails.push(`${d.key} needs ${d.needs}, which is not a duty`);
  if (!d.levels.includes('firm_admin')) fails.push(`${d.key}: the Firm Admin held every duty on day one`);
}

// 2. gst_level_duties seed
const levelBlocks = sqls.map((sql) => sql.split('WITH seed(level, duty) AS (VALUES')[1]?.split('INSERT INTO public.gst_level_duties')[0]);
if (levelBlocks.some((b) => !b)) fails.push('a gst_level_duties seed is not where it is expected');
const levelBlock = levelBlocks.join('\n');
const sqlLevels = new Set([...(levelBlock ?? '').matchAll(/\(\s*'([a-z_]+)',\s*'([a-z0-9_]+)'\s*\)/g)].map((m) => `${m[1]}|${m[2]}`));
const tsLevels = new Set(DUTIES.flatMap((d) => d.levels.map((l) => `${l}|${d.key}`)));
for (const x of tsLevels) if (!sqlLevels.has(x)) fails.push(`level seed: ${x} is in catalog.ts, not in the SQL`);
for (const x of sqlLevels) if (!tsLevels.has(x)) fails.push(`level seed: ${x} is in the SQL, not in catalog.ts`);

// 3. Every permission key is a duty with the same key.
const perm = fs.readFileSync(path.join(ROOT, 'src', 'lib', 'permissionCatalog.ts'), 'utf8');
const permKeys = [...perm.matchAll(/\{\s*key:\s*'([a-z0-9_]+)',\s*group:/g)].map((m) => m[1]);
if (permKeys.length < 10) fails.push('could not read the permission keys of permissionCatalog.ts');
for (const k of permKeys) if (!keys.includes(k)) fails.push(`permission key ${k} is not a duty`);

// 4. The duties Phases 2 and 3 rely on (docs/ROLES_DUTIES_CONTRACT.md).
for (const k of ['manage_roles', 'manage_policies', 'approve_returns', 'approve_reco', 'approve_annual', 'approve_notices',
  'approve_builder', 'approve_clients', 'approve_any']) {
  if (!keys.includes(k)) fails.push(`contract duty ${k} is missing`);
}

// 5. Every can('<duty>') in the app names a duty of the catalogue.
const walk = (d, out = []) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
  }
  return out;
};
for (const f of walk(path.join(ROOT, 'src'))) {
  const s = fs.readFileSync(f, 'utf8');
  for (const m of s.matchAll(/\bcan\(\s*'([a-z0-9_]+)'/g)) {
    if (!keys.includes(m[1])) fails.push(`${path.relative(ROOT, f)}: can('${m[1]}') names no duty`);
  }
}

if (fails.length) {
  console.error(fails.map((f) => `verify-duties: ${f}`).join('\n'));
  process.exit(1);
}
console.log(`verify-duties: ok (${DUTIES.length} duties, catalogue and SQL seed agree; ${MIGS.length} migration(s))`);
