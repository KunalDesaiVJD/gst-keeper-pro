#!/usr/bin/env node
// Brings a GST Keeper database up to date from the repository (white-label Phase 0,
// 13 Dec 2026). The ledger is public.app_migrations: one row per file the database
// has had. Read docs/WHITE_LABEL.md first.
//
//   node scripts/db-migrate.mjs --project <ref> --fresh        a new firm's empty project:
//        the baseline (supabase/baseline/schema.sql + seed.sql), then every migration
//        the baseline does not cover (not in supabase/baseline/manifest.txt)
//   node scripts/db-migrate.mjs --project <ref>                 an existing firm: every
//        file of supabase/migrations not yet in its ledger, in name order
//   node scripts/db-migrate.mjs --project gcquafqxbykxkbexcdpy --init-existing
//        the firm's own database, once: records the manifest as already applied
//        (it was applied by hand over the years) and runs nothing
//   --db-url <postgres url> instead of --project: any Postgres through psql (CI, scratch)
//   --dry-run   list what would run, change nothing
//   --data-fixes  also run supabase/data-fixes/*.sql (the firm's own database only)
//
// Stops at the first file that fails; the ledger then holds every file before it.
// A file is recorded only after it ran to the end.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { OWN_PROJECT, chunkDump, parseTarget, runSql } from './lib/dbTarget.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MIG_DIR = path.join(ROOT, 'supabase', 'migrations');
const BASE_DIR = path.join(ROOT, 'supabase', 'baseline');
const FIX_DIR = path.join(ROOT, 'supabase', 'data-fixes');
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);

const LEDGER_DDL = `
CREATE TABLE IF NOT EXISTS public.app_migrations (
  name        text PRIMARY KEY,
  kind        text NOT NULL DEFAULT 'migration' CHECK (kind IN ('migration', 'baseline', 'data-fix')),
  sha256      text,
  applied_at  timestamptz NOT NULL DEFAULT now(),
  applied_by  text NOT NULL DEFAULT current_user
);
ALTER TABLE public.app_migrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.app_migrations FROM anon, authenticated;`;

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sqlFiles = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort() : []);

function readManifest() {
  const p = path.join(BASE_DIR, 'manifest.txt');
  if (!fs.existsSync(p)) throw new Error('supabase/baseline/manifest.txt is missing: run the "DB baseline" workflow first.');
  return fs.readFileSync(p, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
}

async function record(target, rows) {
  for (let i = 0; i < rows.length; i += 200) {
    const values = rows.slice(i, i + 200).map((r) => `(${q(r.name)}, ${q(r.kind)}, ${r.sha256 ? q(r.sha256) : 'NULL'})`).join(',\n');
    await runSql(target, `INSERT INTO public.app_migrations (name, kind, sha256) VALUES\n${values}\nON CONFLICT (name) DO NOTHING;`);
  }
}

async function applyFile(target, name, sql, kind, dry) {
  if (dry) { console.log(`  would run  ${name}`); return; }
  process.stdout.write(`  running    ${name} ... `);
  const chunks = target.kind === 'project' && sql.length > 400_000 ? chunkDump(sql) : [sql];
  for (const c of chunks) await runSql(target, c);
  await record(target, [{ name, kind, sha256: sha(sql) }]);
  console.log('done');
}

async function main() {
  const target = parseTarget(argv);
  const dry = has('--dry-run');
  console.log(`db-migrate: ${target.label}${dry ? ' (dry run)' : ''}`);

  const [{ ledger }] = await runSql(target, `SELECT to_regclass('public.app_migrations') IS NOT NULL AS ledger`, { json: true });
  const [{ clients }] = await runSql(target, `SELECT to_regclass('public.clients') IS NOT NULL AS clients`, { json: true });
  const manifest = readManifest();

  if (has('--fresh')) {
    if (clients) throw new Error('--fresh is for an empty project, and this one already has the clients table. Refused.');
    if (target.kind === 'project' && target.project === OWN_PROJECT) throw new Error('--fresh never runs on the firm\'s own database.');
    const schema = fs.readFileSync(path.join(BASE_DIR, 'schema.sql'), 'utf8');
    const seed = fs.readFileSync(path.join(BASE_DIR, 'seed.sql'), 'utf8');
    if (dry) console.log('  would run  baseline/schema.sql, baseline/seed.sql');
    else {
      process.stdout.write('  running    baseline/schema.sql ... ');
      for (const c of chunkDump(schema)) await runSql(target, c);
      console.log('done');
      process.stdout.write('  running    baseline/seed.sql ... ');
      await runSql(target, seed);
      console.log('done');
      await runSql(target, LEDGER_DDL);
      await record(target, [
        { name: 'baseline/schema.sql', kind: 'baseline', sha256: sha(schema) },
        { name: 'baseline/seed.sql', kind: 'baseline', sha256: sha(seed) },
        ...manifest.map((name) => ({ name, kind: 'baseline' })),
      ]);
    }
  } else if (!ledger) {
    if (!has('--init-existing')) {
      throw new Error('This database has no ledger (public.app_migrations). For an empty project use --fresh; for a database migrated by hand use --init-existing once.');
    }
    if (!clients) throw new Error('--init-existing is for a database that already has the schema; this one has no clients table.');
    if (dry) console.log(`  would record ${manifest.length} files of the manifest as already applied`);
    else {
      await runSql(target, LEDGER_DDL);
      await record(target, manifest.map((name) => ({ name, kind: 'baseline' })));
      console.log(`  recorded   ${manifest.length} files of the manifest as already applied`);
    }
  }

  // A dry run on a database with no ledger yet: what the ledger would hold.
  const done = new Set(dry && !ledger
    ? manifest
    : (await runSql(target, `SELECT name FROM public.app_migrations`, { json: true })).map((r) => r.name));
  const pending = sqlFiles(MIG_DIR).filter((f) => !done.has(f));
  console.log(`  ${pending.length} migration(s) to run`);
  for (const f of pending) await applyFile(target, f, fs.readFileSync(path.join(MIG_DIR, f), 'utf8'), 'migration', dry);

  if (has('--data-fixes')) {
    if (!(target.kind === 'project' && target.project === OWN_PROJECT)) throw new Error('Data fixes name rows of the firm\'s own database and run only there.');
    for (const f of sqlFiles(FIX_DIR).filter((x) => !done.has(`data-fixes/${x}`))) {
      await applyFile(target, `data-fixes/${f}`, fs.readFileSync(path.join(FIX_DIR, f), 'utf8'), 'data-fix', dry);
    }
  }
  console.log('db-migrate: up to date');
}

main().catch((e) => { console.error(`db-migrate: ${e.message}`); process.exit(1); });
