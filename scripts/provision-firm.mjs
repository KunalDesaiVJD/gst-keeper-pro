#!/usr/bin/env node
// Sets up one new licensed firm from nothing (white-label Phase 3, 15 Dec 2026).
// Run by .github/workflows/provision-firm.yml; read docs/WHITE_LABEL.md first.
//
//   node scripts/provision-firm.mjs --slug abc --firm-name "ABC & Co." \
//     --admin-name "CA Anil" [--admin-email anil@abc.com] [--domain gst.abc.com] \
//     [--region ap-south-1] [--subscription <uuid in the seller's database>] \
//     [--project <ref, to resume with a project already made>] [--out dist/firm-abc] [--plan]
//
// Steps, each skipped when <out>/state.json says it is done (so a failed run is
// started again with the same inputs and goes on where it stopped):
//   1. project   a new Supabase project "GST Keeper - <slug>" in SUPABASE_ORG_ID
//                (database password random, never printed), waits until healthy
//   2. keys      reads its public anon key
//   3. database  scripts/db-migrate.mjs --fresh: baseline, seed, every later migration
//   4. tenant    tenant_instance_set(its address, the app's address, anon key),
//                the firm's name on firm_profile, the assistant's docs (the firm's set)
//   5. admin     the Firm Admin login (firm_admin_bootstrap) with a random first
//                password, changed at first sign-in; written to <out>/firm-admin.txt only
//   6. secrets   Edge Function secrets: GRAPH_* when set, AUTH_TOTP_ISSUER
//   7. vercel    a Vercel project "gst-keeper-<slug>" with the three VITE_SUPABASE_*
//                variables and the firm's domain (the workflow then deploys to it)
//   8. extension the firm's own extension zip (scripts/build-extension.mjs)
//   9. seller    with --subscription: its project ref, app address, slug and Vercel
//                project on the seller's subscription (the control plane)
//  10. licence   with --subscription: scripts/licence.mjs issue (signed, installed)
// Edge Functions and the Vercel deploy are the workflow's own steps (CLIs).
//
// Environment: SUPABASE_ACCESS_TOKEN, SUPABASE_ORG_ID (the organisation slug), VERCEL_TOKEN,
// optional VERCEL_TEAM_ID, GRAPH_TENANT_ID / GRAPH_CLIENT_ID / GRAPH_CLIENT_SECRET / GRAPH_SENDER.
// SUPABASE_API_BASE / VERCEL_API_BASE replace the two APIs' addresses (tests only).
// Never reads SUPABASE_PROJECT_REF, and refuses the projects that are not new firms.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { OWN_PROJECT, runSql } from './lib/dbTarget.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REFUSED = new Set([OWN_PROJECT, 'hubyywmodekfdzhwiumb', 'mlgxmhzlqykwdvvybhnk']);
const SUPA = () => process.env.SUPABASE_API_BASE || 'https://api.supabase.com';
const VERCEL = () => process.env.VERCEL_API_BASE || 'https://api.vercel.com';

const args = process.argv.slice(2);
const one = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const has = (k) => args.includes(k);
const die = (m) => { console.error(`provision-firm: ${m}`); process.exit(1); };
const q = (s) => (s == null ? 'NULL' : `'${String(s).replace(/'/g, "''")}'`);
const secret = (n) => crypto.randomBytes(n).toString('base64url').slice(0, n);

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------
export function readInputs(a = args) {
  const get = (k) => { const i = a.indexOf(k); return i >= 0 ? (a[i + 1] ?? '').trim() : ''; };
  const slug = get('--slug').toLowerCase();
  const firmName = get('--firm-name');
  const adminName = get('--admin-name');
  const adminEmail = get('--admin-email').toLowerCase();
  const domain = get('--domain').toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const region = get('--region') || 'ap-south-1';
  const subscription = get('--subscription');
  const project = get('--project');
  const errors = [];
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(slug)) errors.push('--slug: 2 to 31 letters, digits or hyphens, starting with a letter (e.g. "abc")');
  if (!firmName) errors.push('--firm-name is required');
  if (!adminName || adminName.includes('@')) errors.push('--admin-name: the Firm Admin\'s login name (no @)');
  if (adminEmail && !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(adminEmail)) errors.push(`--admin-email "${adminEmail}" is not an e-mail address`);
  if (domain && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) errors.push(`--domain "${domain}" is not a host name (e.g. gst.abc.com)`);
  if (domain && /(^|\.)vjdesai\.com$/.test(domain)) errors.push('--domain: that is V. J. Desai & Co.\'s own domain');
  if (!/^[a-z]{2}-[a-z]+-\d$/.test(region)) errors.push(`--region "${region}" is not a Supabase region (e.g. ap-south-1)`);
  if (subscription && !/^[0-9a-f-]{36}$/i.test(subscription)) errors.push('--subscription: the subscription\'s id (a UUID) from the Subscriptions screen');
  if (project && !/^[a-z]{20}$/.test(project)) errors.push(`--project "${project}" is not a Supabase project ref`);
  if (project && REFUSED.has(project)) errors.push(`--project ${project} is not a new firm's database. Refused.`);
  const vercelName = `gst-keeper-${slug}`;
  return {
    errors, slug, firmName, adminName, adminEmail: adminEmail || null, domain: domain || null, region,
    subscription: subscription || null, project: project || null, vercelName,
    projectName: `GST Keeper - ${slug}`,
    appOrigin: `https://${domain || `${vercelName}.vercel.app`}`,
  };
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------
async function call(base, token, method, url, body, { okStatus = [], tries = 4 } = {}) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json; try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    if (res.ok || okStatus.includes(res.status)) return { status: res.status, json };
    if ((res.status === 429 || res.status >= 500) && attempt < tries) { await sleep(3000 * attempt); continue; }
    const err = new Error(`${method} ${url} refused (${res.status}): ${String(text).slice(0, 1500)}`);
    err.status = res.status; err.body = text;
    throw err;
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const supa = (method, url, body, o) => call(SUPA(), process.env.SUPABASE_ACCESS_TOKEN, method, url, body, o);
const teamQ = () => (process.env.VERCEL_TEAM_ID ? `teamId=${encodeURIComponent(process.env.VERCEL_TEAM_ID)}` : '');
const withTeam = (url) => { const t = teamQ(); return t ? `${url}${url.includes('?') ? '&' : '?'}${t}` : url; };
const vercel = (method, url, body, o) => call(VERCEL(), process.env.VERCEL_TOKEN, method, withTeam(url), body, o);

// ---------------------------------------------------------------------------
// Steps
// ---------------------------------------------------------------------------
export function sqlFor(inp, st) {
  return {
    tenant: `SELECT public.tenant_instance_set(${q(`https://${st.ref}.supabase.co`)}, ${q(inp.appOrigin)}, ${q(st.anon)});`,
    profile: `UPDATE public.firm_profile SET name = ${q(inp.firmName)}${inp.adminEmail ? `, email = ${q(inp.adminEmail)}` : ''}${inp.domain ? `, email_domains = ARRAY[${q(inp.domain.split('.').slice(-2).join('.'))}]` : ''}, updated_at = now(), updated_by = 'provisioning' WHERE id;`,
    admin: (pw) => `SELECT public.firm_admin_bootstrap(${q(inp.adminName)}, ${q(inp.adminEmail)}, ${q(pw)}) AS user_id;`,
    adminExists: `SELECT count(*)::int AS n FROM public.user_roles WHERE role = 'firm_admin';`,
    seller: `
UPDATE public.subscriptions
   SET supabase_project_ref = ${q(st.ref)}, app_url = ${q(inp.appOrigin)}, slug = ${q(inp.slug)},
       vercel_project_id = ${q(st.vercelProjectId)}, updated_at = now()
 WHERE id = ${q(inp.subscription)} AND database_kind = 'separate';
INSERT INTO public.subscription_firm_admins (subscription_id, first_name, email)
SELECT ${q(inp.subscription)}, ${q(inp.adminName)}, ${q(inp.adminEmail)}
 WHERE EXISTS (SELECT 1 FROM public.subscriptions WHERE id = ${q(inp.subscription)} AND database_kind = 'separate')
   AND NOT EXISTS (SELECT 1 FROM public.subscription_firm_admins WHERE subscription_id = ${q(inp.subscription)} AND lower(first_name) = lower(${q(inp.adminName)}));
INSERT INTO public.subscription_log (subscription_id, action, detail)
SELECT ${q(inp.subscription)}, 'provisioned', jsonb_build_object('project', ${q(st.ref)}, 'app_url', ${q(inp.appOrigin)}, 'vercel_project', ${q(st.vercelProjectId)})
 WHERE EXISTS (SELECT 1 FROM public.subscriptions WHERE id = ${q(inp.subscription)} AND database_kind = 'separate');
SELECT count(*)::int AS n FROM public.subscriptions WHERE id = ${q(inp.subscription)} AND database_kind = 'separate' AND supabase_project_ref = ${q(st.ref)};`,
  };
}

async function stepProject(inp, st) {
  if (st.ref) return `uses ${st.ref}`;
  if (inp.project) { st.ref = inp.project; return `uses ${st.ref} (given)`; }
  const org = process.env.SUPABASE_ORG_ID;
  if (!org) throw new Error('SUPABASE_ORG_ID (the Supabase organisation slug) is not set.');
  const { json: list } = await supa('GET', '/v1/projects');
  const same = (list || []).find((p) => p.name === inp.projectName);
  if (same) throw new Error(`A project named "${inp.projectName}" already exists (${same.ref || same.id}). Run again with --project ${same.ref || same.id} to go on with it, or choose another slug.`);
  const dbPass = secret(32);
  const body = { name: inp.projectName, organization_slug: org, db_pass: dbPass, region_selection: { type: 'specific', code: inp.region } };
  let res;
  try { res = await supa('POST', '/v1/projects', body, { tries: 1 }); }
  catch (e) {
    if (e.status !== 400) throw e;
    // Older API: organization_id + region.
    res = await supa('POST', '/v1/projects', { name: inp.projectName, organization_id: org, db_pass: dbPass, region: inp.region }, { tries: 1 });
  }
  st.ref = res.json.ref || res.json.id;
  if (!/^[a-z]{20}$/.test(st.ref || '')) throw new Error(`The new project's ref was not returned: ${JSON.stringify(res.json).slice(0, 300)}`);
  return `created ${st.ref} in ${inp.region}`;
}

async function stepHealthy(inp, st) {
  const waitMs = Number(process.env.PROVISION_WAIT_MS || 15 * 60_000);
  const t0 = Date.now();
  for (;;) {
    const { json } = await supa('GET', `/v1/projects/${st.ref}`);
    if (json?.status === 'ACTIVE_HEALTHY') return 'healthy';
    if (/INACTIVE|REMOVED|PAUSED|FAILED/.test(json?.status || '')) throw new Error(`Project ${st.ref} is ${json.status}.`);
    if (Date.now() - t0 > waitMs) throw new Error(`Project ${st.ref} is still ${json?.status} after ${Math.round(waitMs / 60000)} minutes; run again later with --project ${st.ref}.`);
    await sleep(Number(process.env.PROVISION_POLL_MS || 15000));
  }
}

async function stepKeys(inp, st) {
  if (st.anon) return 'already read';
  const { json } = await supa('GET', `/v1/projects/${st.ref}/api-keys`);
  const anon = (json || []).find((k) => k.name === 'anon')?.api_key;
  if (!anon) throw new Error('The project has no anon key yet.');
  st.anon = anon;
  return 'anon key read';
}

async function stepDatabase(inp, st) {
  const target = { kind: 'project', project: st.ref };
  const [{ clients }] = await runSql(target, `SELECT to_regclass('public.clients') IS NOT NULL AS clients`);
  const mode = clients ? [] : ['--fresh'];
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'db-migrate.mjs'), '--project', st.ref, ...mode],
    { stdio: 'inherit', env: process.env });
  if (r.status !== 0) throw new Error('db-migrate failed (see above); run again to go on from the file that failed.');
  return clients ? 'brought up to date' : 'built from the baseline';
}

async function stepTenant(inp, st) {
  const target = { kind: 'project', project: st.ref };
  const s = sqlFor(inp, st);
  await runSql(target, s.tenant);
  await runSql(target, s.profile);
  // The GST Assistant's docs: the licensed firm's set (no engineering notes, Phase 4).
  const ksql = path.join(st.out, 'knowledge.sql');
  const k = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-assistant-knowledge.mjs'), '--sql', ksql, '--for-firm'], { stdio: 'inherit' });
  if (k.status !== 0) throw new Error('The assistant\'s docs could not be built.');
  await runSql(target, fs.readFileSync(ksql, 'utf8'));
  fs.rmSync(ksql, { force: true });
  const [row] = await runSql(target, `SELECT public.tenant_supabase_url() AS url, public.tenant_app_origin() AS origin`);
  if (row?.origin !== inp.appOrigin) throw new Error(`tenant_app_origin() reads ${row?.origin}, not ${inp.appOrigin}.`);
  return `${row.url} · ${row.origin}`;
}

async function stepAdmin(inp, st) {
  const target = { kind: 'project', project: st.ref };
  const s = sqlFor(inp, st);
  const [{ n }] = await runSql(target, s.adminExists);
  if (n > 0) return 'a Firm Admin already exists';
  const pw = `${secret(6)}-${secret(6)}-${secret(4)}`;
  await runSql(target, s.admin(pw));
  fs.writeFileSync(path.join(st.out, 'firm-admin.txt'),
    `GST Keeper for ${inp.firmName}\nAddress: ${inp.appOrigin}\nLogin name: ${inp.adminName}\nFirst password: ${pw}\n` +
    'The app asks for a new password, and then an authenticator code, at the first sign-in.\n', { mode: 0o600 });
  if (process.env.GITHUB_ACTIONS) console.log(`::add-mask::${pw}`);
  return `login "${inp.adminName}" created (first password in firm-admin.txt)`;
}

async function stepSecrets(inp, st) {
  const names = ['GRAPH_TENANT_ID', 'GRAPH_CLIENT_ID', 'GRAPH_CLIENT_SECRET', 'GRAPH_SENDER'];
  const list = names.filter((n) => process.env[n]).map((name) => ({ name, value: process.env[name] }));
  list.push({ name: 'AUTH_TOTP_ISSUER', value: `${inp.firmName} GST Keeper`.slice(0, 60) });
  await supa('POST', `/v1/projects/${st.ref}/secrets`, list);
  const missing = names.filter((n) => !process.env[n]);
  return `${list.length} set${missing.length ? `; not set: ${missing.join(', ')} (e-mail stays off until they are)` : ''}`;
}

async function stepVercel(inp, st) {
  if (!process.env.VERCEL_TOKEN) throw new Error('VERCEL_TOKEN is not set.');
  if (!st.vercelProjectId) {
    const found = await vercel('GET', `/v9/projects/${inp.vercelName}`, undefined, { okStatus: [404] });
    if (found.status === 200) st.vercelProjectId = found.json.id;
    else {
      const { json } = await vercel('POST', '/v11/projects', { name: inp.vercelName, framework: 'vite', buildCommand: 'npm run build', outputDirectory: 'dist' });
      st.vercelProjectId = json.id;
    }
  }
  st.vercelOrgId = st.vercelOrgId || process.env.VERCEL_TEAM_ID || (await vercel('GET', `/v9/projects/${st.vercelProjectId}`)).json.accountId;
  const env = [
    ['VITE_SUPABASE_URL', `https://${st.ref}.supabase.co`],
    ['VITE_SUPABASE_PROJECT_ID', st.ref],
    ['VITE_SUPABASE_PUBLISHABLE_KEY', st.anon],
  ].map(([key, value]) => ({ key, value, type: 'plain', target: ['production', 'preview'] }));
  await vercel('POST', `/v10/projects/${st.vercelProjectId}/env?upsert=true`, env);
  let dom = 'no domain (the vercel.app address)';
  if (inp.domain) {
    const r = await vercel('POST', `/v10/projects/${st.vercelProjectId}/domains`, { name: inp.domain }, { okStatus: [409] });
    dom = r.status === 409 ? `${inp.domain} already on the project` : `${inp.domain} added${r.json?.verified === false ? ' (waiting for its DNS record)' : ''}`;
  }
  return `project ${inp.vercelName} (${st.vercelProjectId}), 3 variables, ${dom}`;
}

async function stepExtension(inp, st) {
  const out = path.join(st.out, `extension-${inp.slug}`);
  const origins = [inp.appOrigin, ...(inp.domain ? [`https://${inp.vercelName}.vercel.app`] : [])];
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-extension.mjs'), '--project', st.ref, '--anon-key', st.anon,
    ...origins.flatMap((o) => ['--app-origin', o]), '--name', `${inp.firmName} GST Keeper Sync`, '--out', out], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error('build-extension failed (see above).');
  return `${path.relative(ROOT, out)}.zip`;
}

async function stepSeller(inp, st) {
  if (!inp.subscription) return 'no subscription named: skipped';
  const [row] = await runSql({ kind: 'project', project: OWN_PROJECT }, sqlFor(inp, st).seller);
  if (!row?.n) throw new Error(`Subscription ${inp.subscription} was not found as a firm on its own database ("separate").`);
  return 'project, address, slug and Vercel project recorded on the subscription';
}

async function stepLicence(inp) {
  if (!inp.subscription) return 'no subscription named: unlicensed (issue one later)';
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'licence.mjs'), 'issue', '--subscription', inp.subscription], { stdio: 'inherit', env: process.env });
  if (r.status !== 0) throw new Error('licence issue failed (see above).');
  return 'issued and installed';
}

export const STEPS = [
  ['project', stepProject], ['healthy', stepHealthy], ['keys', stepKeys], ['database', stepDatabase],
  ['tenant', stepTenant], ['admin', stepAdmin], ['secrets', stepSecrets], ['vercel', stepVercel],
  ['extension', stepExtension], ['seller', stepSeller], ['licence', stepLicence],
];

async function main() {
  const inp = readInputs();
  if (inp.errors.length) die(`\n  ${inp.errors.join('\n  ')}`);
  if (!process.env.SUPABASE_ACCESS_TOKEN) die('SUPABASE_ACCESS_TOKEN is not set.');
  const out = path.resolve(one('--out') || path.join(ROOT, 'dist', `firm-${inp.slug}`));
  fs.mkdirSync(out, { recursive: true });
  const statePath = path.join(out, 'state.json');
  const saved = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : {};
  const st = { done: [], ...saved, out };
  if (inp.project && st.ref && st.ref !== inp.project) die(`state.json is for ${st.ref}, not ${inp.project}.`);
  const save = () => { const { out: _o, ...keep } = st; fs.writeFileSync(statePath, JSON.stringify(keep, null, 2), { mode: 0o600 }); };

  console.log(`provision-firm: ${inp.firmName} (${inp.slug}) at ${inp.appOrigin}`);
  if (has('--plan')) {
    for (const [name] of STEPS) console.log(`  ${st.done.includes(name) ? 'done ' : 'would'}  ${name}`);
    return;
  }
  for (const [name, fn] of STEPS) {
    if (st.done.includes(name)) { console.log(`  ✓ ${name} (done before)`); continue; }
    process.stdout.write(`  … ${name}\n`);
    const note = await fn(inp, st);
    st.done.push(name);
    st[`${name}Note`] = note;
    save();
    console.log(`  ✓ ${name}: ${note}`);
  }
  const result = {
    firm: inp.firmName, slug: inp.slug, project: st.ref, supabase_url: `https://${st.ref}.supabase.co`,
    app_origin: inp.appOrigin, domain: inp.domain, vercel_project: inp.vercelName,
    vercel_project_id: st.vercelProjectId, vercel_org_id: st.vercelOrgId, admin: inp.adminName,
    extension_zip: `extension-${inp.slug}.zip`, notes: Object.fromEntries(STEPS.map(([n]) => [n, st[`${n}Note`]])),
  };
  fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 2));
  console.log(`provision-firm: done. ${path.relative(ROOT, path.join(out, 'result.json'))}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => die(e.message));
}
