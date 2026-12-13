#!/usr/bin/env node
// Writes the parts of the white-label baseline that are not the schema
// (white-label Phase 0, 13 Dec 2026; the schema itself is `supabase db dump`,
// run by .github/workflows/db-baseline.yml):
//   supabase/baseline/seed.sql      the reference rows every firm starts with (form
//                                   rules, stages, templates, holidays, ...): only the
//                                   tables in seed-tables.txt, never a client's data
//   supabase/baseline/manifest.txt  the migration files the baseline already holds
//
//   node scripts/db-baseline.mjs --project gcquafqxbykxkbexcdpy [--cutoff 20261213210000]
//   node scripts/db-baseline.mjs --db-url postgres://...      (a scratch copy)
//
// --cutoff: the first migration file NOT yet applied to the source database when it
// was dumped (default: supabase/baseline/CUTOFF). Files named before it go in the manifest.
// A column that points at a person or a client (profiles, clients) is written NULL:
// those rows do not exist in a new firm's database.
import fs from 'node:fs';
import path from 'node:path';
import { parseTarget, runSql } from './lib/dbTarget.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const BASE_DIR = path.join(ROOT, 'supabase', 'baseline');
const argv = process.argv.slice(2);
const arg = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

async function main() {
  const target = parseTarget(argv);
  const cutoff = arg('--cutoff') ?? fs.readFileSync(path.join(BASE_DIR, 'CUTOFF'), 'utf8').trim();
  if (!/^\d{14}$/.test(cutoff)) throw new Error(`cutoff "${cutoff}" is not a 14-digit migration timestamp`);

  // 1. Manifest
  const files = fs.readdirSync(path.join(ROOT, 'supabase', 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  const inBase = files.filter((f) => f.slice(0, 14) < cutoff);
  fs.writeFileSync(path.join(BASE_DIR, 'manifest.txt'),
    `# Migration files the baseline already holds (before ${cutoff}). Written by scripts/db-baseline.mjs.\n${inBase.join('\n')}\n`);
  console.log(`manifest: ${inBase.length} files before ${cutoff}`);

  // 2. Seed
  const tables = fs.readFileSync(path.join(BASE_DIR, 'seed-tables.txt'), 'utf8').split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);
  const list = tables.map(q).join(',');
  const fks = await runSql(target, `
    SELECT c.conrelid::regclass::text AS tbl, a.attname AS col, c.confrelid::regclass::text AS ref, a.attnotnull AS notnull
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
     WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
       AND c.conrelid::regclass::text IN (${tables.map((t) => q(`public.${t}`)).join(',')}, ${list})`, { json: true });
  const seedSet = new Set(tables.map((t) => `public.${t}`).concat(tables));
  const nullCols = {}; const deps = {};
  for (const f of fks) {
    const t = f.tbl.replace(/^public\./, '');
    if (seedSet.has(f.ref)) { (deps[t] ??= new Set()).add(f.ref.replace(/^public\./, '')); continue; }
    if (f.notnull) throw new Error(`${t}.${f.col} must point at ${f.ref}, which a new firm does not have: take ${t} out of seed-tables.txt`);
    (nullCols[t] ??= []).push(f.col);
  }
  // FK order: a table after the seed tables it points at.
  const ordered = []; const seen = new Set();
  const visit = (t, stack = new Set()) => {
    if (seen.has(t)) return;
    if (stack.has(t)) throw new Error(`seed tables point at each other in a loop: ${[...stack, t].join(' -> ')}`);
    stack.add(t); for (const d of deps[t] ?? []) if (d !== t) visit(d, stack); stack.delete(t);
    seen.add(t); ordered.push(t);
  };
  tables.forEach((t) => visit(t));

  let out = `-- Reference rows every new firm starts with. Written by scripts/db-baseline.mjs from\n-- ${target.kind === 'project' ? target.project : 'a scratch database'} on ${new Date().toISOString().slice(0, 10)}; do not edit by hand.\n-- Idempotent: a row already there is left alone.\nSET check_function_bodies = false;\n\n`;
  for (const t of ordered) {
    const rows = await runSql(target, `SELECT * FROM public.${t}`, { json: true });
    const clean = rows.map((r) => { const x = { ...r }; for (const c of nullCols[t] ?? []) x[c] = null; return x; });
    console.log(`seed: ${t} ${clean.length} row(s)${nullCols[t] ? ` (${nullCols[t].join(', ')} left empty)` : ''}`);
    if (!clean.length) continue;
    const json = JSON.stringify(clean);
    let tag = 'seed'; while (json.includes(`$${tag}$`)) tag += 'x';
    out += `-- ${t}\nINSERT INTO public.${t}\nSELECT * FROM jsonb_populate_recordset(NULL::public.${t}, $${tag}$${json}$${tag}$::jsonb)\nON CONFLICT DO NOTHING;\n\n`;
  }
  out += `-- Sequences past the seeded ids.\nDO $$\nDECLARE r record; m bigint;\nBEGIN\n  FOR r IN SELECT c.relname AS t, a.attname AS col, pg_get_serial_sequence(format('public.%I', c.relname), a.attname) AS seq\n             FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped\n            WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY (ARRAY[${list}])\n  LOOP\n    CONTINUE WHEN r.seq IS NULL;\n    EXECUTE format('SELECT max(%I) FROM public.%I', r.col, r.t) INTO m;\n    IF m IS NOT NULL THEN PERFORM setval(r.seq, m); END IF;\n  END LOOP;\nEND $$;\n`;
  fs.writeFileSync(path.join(BASE_DIR, 'seed.sql'), out);
  console.log(`seed: ${ordered.length} tables written to supabase/baseline/seed.sql`);
}

main().catch((e) => { console.error(`db-baseline: ${e.message}`); process.exit(1); });
