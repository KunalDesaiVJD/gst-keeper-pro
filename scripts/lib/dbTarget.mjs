// One way to run SQL on a GST Keeper database, for the white-label scripts
// (db-migrate.mjs, db-baseline.mjs). Two targets:
//   --project <ref>  a Supabase project, through the management API
//                    (POST /v1/projects/<ref>/database/query) with SUPABASE_ACCESS_TOKEN;
//                    (SUPABASE_API_BASE replaces https://api.supabase.com, for the provisioning test);
//   --db-url <url>   any Postgres (a scratch database, `supabase db start` in CI), through psql.
// The project is always named by hand: SUPABASE_PROJECT_REF is never read (CLAUDE.md),
// and the firm's other live project can never be a target.
import { spawnSync } from 'node:child_process';

export const OWN_PROJECT = 'gcquafqxbykxkbexcdpy';
const FORBIDDEN = new Set(['hubyywmodekfdzhwiumb', 'mlgxmhzlqykwdvvybhnk']);

export function parseTarget(argv) {
  const get = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
  const project = get('--project');
  const dbUrl = get('--db-url');
  if (!!project === !!dbUrl) throw new Error('Name exactly one target: --project <ref> or --db-url <postgres url>.');
  if (project) {
    if (!/^[a-z]{20}$/.test(project)) throw new Error(`"${project}" is not a Supabase project ref.`);
    if (FORBIDDEN.has(project)) throw new Error(`${project} is never a GST Keeper database (CLAUDE.md). Refused.`);
    if (!process.env.SUPABASE_ACCESS_TOKEN) throw new Error('SUPABASE_ACCESS_TOKEN is not set.');
    return { kind: 'project', project, label: project };
  }
  return { kind: 'url', url: dbUrl, label: dbUrl.replace(/:[^:@/]*@/, ':***@') };
}

/** Runs SQL; returns the rows of the last statement (management API) or [] (psql, unless asJson). */
export async function runSql(target, sql, { json = false } = {}) {
  if (target.kind === 'project') {
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(`${process.env.SUPABASE_API_BASE || 'https://api.supabase.com'}/v1/projects/${target.project}/database/query`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.SUPABASE_ACCESS_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: sql }),
      });
      const text = await res.text();
      if (res.ok) { try { return JSON.parse(text); } catch { return []; } }
      if ((res.status === 429 || res.status >= 500) && attempt < 4) { await new Promise((r) => setTimeout(r, 2000 * attempt)); continue; }
      throw new Error(`SQL refused (${res.status}): ${text.slice(0, 2000)}`);
    }
  }
  const wrapped = json ? `\\set ON_ERROR_STOP 1\n\\pset tuples_only on\n\\pset format unaligned\nSELECT coalesce(jsonb_agg(q), '[]') FROM (${sql.replace(/;\s*$/, '')}) q;\n` : `\\set ON_ERROR_STOP 1\n${sql}\n`;
  const r = spawnSync('psql', [target.url, '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: wrapped, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`psql failed: ${(r.stderr || r.stdout || '').slice(0, 4000)}`);
  if (!json) return [];
  return JSON.parse(r.stdout.trim().split('\n').filter(Boolean).pop() || '[]');
}

/**
 * Splits a pg_dump file into chunks of whole objects (on pg_dump's "-- Name: ..." headers),
 * each at most `max` bytes, so a large baseline fits the management API's request size.
 */
export function chunkDump(sql, max = 400_000) {
  const parts = sql.split(/\n(?=--\n-- (?:Name|Data for Name): )/);
  // pg_dump's header (check_function_bodies = false, search_path, ...) is a session
  // setting: every chunk runs in its own session, so every chunk starts with it.
  const header = parts.length > 1 ? parts.shift() : '';
  const chunks = [];
  let cur = '';
  for (const p of parts) {
    if (cur && cur.length + p.length > max) { chunks.push(cur); cur = ''; }
    cur += (cur ? '\n' : '') + p;
  }
  if (cur) chunks.push(cur);
  return chunks.map((c) => `${header}\n${c}`);
}
