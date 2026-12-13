#!/usr/bin/env node
// Releases main to the licensed firms (white-label Phase 4, 15 Dec 2026), run by
// .github/workflows/release-firms.yml. Read docs/WHITE_LABEL.md ("Phase 4").
//
//   node scripts/release-firms.mjs [--firm <slug>] [--max-ring 1] [--plan]
//
// Ring 0 is the seller's own firm: it gets every merge already (edge-functions.yml,
// Vercel's Git deploy, migrations by hand). Rings 1 to 3 are the licensed firms,
// read from the seller's database (subscriptions on their own database, not
// cancelled, provisioned). For each firm, in ring order, one at a time:
//   1. database   db-migrate.mjs (every migration its ledger does not hold)
//   2. assistant  the GST Assistant's docs, the firm's set (no internal notes)
//   3. functions  every Edge Function (Supabase CLI)
//   4. app        vercel build + deploy --prebuilt --prod on its Vercel project,
//                 with its own VITE_SUPABASE_* (never this firm's .env)
// and records the commit, time and outcome on its subscription. Stops at the
// first firm that fails; the firms after it keep their last release.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { OWN_PROJECT, runSql } from './lib/dbTarget.mjs';
import { EDGE_FUNCTIONS } from './lib/edgeFunctions.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELLER = { kind: 'project', project: OWN_PROJECT };
const NOT_FIRMS = new Set([OWN_PROJECT, 'hubyywmodekfdzhwiumb', 'mlgxmhzlqykwdvvybhnk']);
const q = (s) => (s == null ? 'NULL' : `'${String(s).replace(/'/g, "''")}'`);

export function firmsQuery(slug, maxRing) {
  return `SELECT id, slug, firm_name, supabase_project_ref AS ref, vercel_project_id, release_ring, app_url
  FROM public.subscriptions
 WHERE database_kind = 'separate' AND status <> 'cancelled'
   AND supabase_project_ref IS NOT NULL AND slug IS NOT NULL
   AND release_ring <= ${Number(maxRing) || 1}
   ${slug ? `AND slug = ${q(slug)}` : ''}
 ORDER BY release_ring, firm_name`;
}

function run(cmd, args, env = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`${cmd} ${args.filter((a) => !/^(sbp_|ey)/.test(a)).join(' ')} failed`);
}

async function releaseOne(f, commit) {
  if (NOT_FIRMS.has(f.ref)) throw new Error(`${f.ref} is not a licensed firm's database. Refused.`);
  const target = { kind: 'project', project: f.ref };
  console.log(`\n== ${f.firm_name} (${f.slug}, ring ${f.release_ring}, ${f.ref})`);

  console.log('-- database');
  run(process.execPath, ['scripts/db-migrate.mjs', '--project', f.ref]);

  console.log('-- assistant');
  const ksql = path.join(process.env.RUNNER_TEMP || '/tmp', `knowledge-${f.slug}.sql`);
  run(process.execPath, ['scripts/build-assistant-knowledge.mjs', '--sql', ksql, '--for-firm']);
  await runSql(target, fs.readFileSync(ksql, 'utf8'));

  console.log('-- functions');
  for (const fn of EDGE_FUNCTIONS) run('supabase', ['functions', 'deploy', fn, '--project-ref', f.ref, '--yes']);

  console.log('-- app');
  if (!f.vercel_project_id) throw new Error('No Vercel project recorded on the subscription (provision the firm first).');
  const [{ api_key: anon } = {}] = await (async () => {
    const res = await fetch(`${process.env.SUPABASE_API_BASE || 'https://api.supabase.com'}/v1/projects/${f.ref}/api-keys`,
      { headers: { Authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}` } });
    if (!res.ok) throw new Error(`api-keys refused (${res.status})`);
    return (await res.json()).filter((k) => k.name === 'anon');
  })();
  if (!anon) throw new Error('The firm\'s anon key could not be read.');
  // .env.production.local outranks the repository's .env in a production build.
  const envFile = path.join(ROOT, '.env.production.local');
  fs.writeFileSync(envFile, `VITE_SUPABASE_URL="https://${f.ref}.supabase.co"\nVITE_SUPABASE_PROJECT_ID="${f.ref}"\nVITE_SUPABASE_PUBLISHABLE_KEY="${anon}"\n`);
  try {
    let org = process.env.VERCEL_TEAM_ID;
    if (!org) {
      const r = await fetch(`${process.env.VERCEL_API_BASE || 'https://api.vercel.com'}/v9/projects/${f.vercel_project_id}`,
        { headers: { Authorization: `Bearer ${process.env.VERCEL_TOKEN}` } });
      if (!r.ok) throw new Error(`Vercel project ${f.vercel_project_id} not found (${r.status})`);
      org = (await r.json()).accountId;
    }
    const venv = { VERCEL_ORG_ID: org, VERCEL_PROJECT_ID: f.vercel_project_id };
    const tok = ['--token', process.env.VERCEL_TOKEN];
    run('vercel', ['pull', '--yes', '--environment=production', ...tok], venv);
    run('vercel', ['build', '--prod', ...tok], venv);
    const out = path.join(ROOT, '.vercel', 'output', 'static');
    const leak = spawnSync('grep', ['-rlq', OWN_PROJECT, out]);
    if (leak.status === 0) throw new Error('The build still names the seller\'s database; not deployed.');
    run('vercel', ['deploy', '--prebuilt', '--prod', ...tok], venv);
  } finally {
    fs.rmSync(envFile, { force: true });
  }
  await runSql(SELLER, `UPDATE public.subscriptions SET deployed_commit = ${q(commit)}, deployed_at = now(),
  release_status = 'ok', release_note = NULL WHERE id = ${q(f.id)};
INSERT INTO public.subscription_log (subscription_id, action, detail)
VALUES (${q(f.id)}, 'released', jsonb_build_object('commit', ${q(commit)}));`);
}

async function main() {
  const a = process.argv.slice(2);
  const get = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  const slug = (get('--firm') || '').trim().toLowerCase();
  const maxRing = Number(get('--max-ring') || 1);
  if (slug && slug !== 'all' && !/^[a-z][a-z0-9-]{1,30}$/.test(slug)) throw new Error(`--firm "${slug}" is not a slug.`);
  if (!process.env.SUPABASE_ACCESS_TOKEN) throw new Error('SUPABASE_ACCESS_TOKEN is not set.');
  const commit = execSync('git rev-parse --short HEAD', { cwd: ROOT }).toString().trim();
  const firms = await runSql(SELLER, firmsQuery(slug === 'all' ? '' : slug, maxRing));
  console.log(`release ${commit} to ${firms.length} firm(s): ${firms.map((f) => `${f.slug} (ring ${f.release_ring})`).join(', ') || 'none'}`);
  if (a.includes('--plan') || !firms.length) return;
  if (!process.env.VERCEL_TOKEN) throw new Error('VERCEL_TOKEN is not set.');
  for (const f of firms) {
    try {
      await releaseOne(f, commit);
      console.log(`== ${f.slug}: released ${commit}`);
    } catch (e) {
      await runSql(SELLER, `UPDATE public.subscriptions SET release_status = 'failed', release_note = ${q(String(e.message).slice(0, 500))} WHERE id = ${q(f.id)};`).catch(() => {});
      throw new Error(`${f.slug}: ${e.message}. Stopped; the firms after it keep their last release.`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`release-firms: ${e.message}`); process.exit(1); });
}
