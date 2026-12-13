#!/usr/bin/env node
// Checks scripts/provision-firm.mjs against a fake Supabase management API and a fake
// Vercel API (white-label Phase 3). Nothing leaves this machine. The database step
// (db-migrate --fresh) is not run here: the DB baseline workflow proves the baseline
// builds a database.
//   node scripts/verify-provision-firm.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const REF = 'abcdefghijklmnopqrst';
const anonJwt = ['eyJhbGciOiJIUzI1NiJ9', Buffer.from(JSON.stringify({ role: 'anon', ref: REF })).toString('base64url'), 'sig'].join('.');
const calls = [];
let projectPolls = 0;
let firstCreateRefused = false;
let tenant = null;

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const json = body ? JSON.parse(body) : undefined;
    calls.push({ method: req.method, path: url.pathname, query: url.search, body: json, auth: req.headers.authorization });
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const p = url.pathname;
    // Supabase
    if (p === '/v1/projects' && req.method === 'GET') return send(200, []);
    if (p === '/v1/projects' && req.method === 'POST') {
      if (!firstCreateRefused && process.env.REFUSE_FIRST === '1') { firstCreateRefused = true; return send(400, { message: 'region_selection unknown' }); }
      return send(201, { ref: REF, status: 'COMING_UP' });
    }
    if (p === `/v1/projects/${REF}`) return send(200, { ref: REF, status: ++projectPolls < 2 ? 'COMING_UP' : 'ACTIVE_HEALTHY' });
    if (p === `/v1/projects/${REF}/api-keys`) return send(200, [{ name: 'anon', api_key: anonJwt }, { name: 'service_role', api_key: 'never' }]);
    if (p === `/v1/projects/${REF}/secrets`) return send(201, {});
    const m = p.match(/^\/v1\/projects\/([a-z]{20})\/database\/query$/);
    if (m) {
      const q = json.query;
      if (q.startsWith('SELECT public.tenant_instance_set(')) { tenant = q.match(/'(https:[^']+)', '(https:[^']+)'/).slice(1); return send(200, [{}]); }
      if (q.includes('AS url')) return send(200, [{ url: tenant[0], origin: tenant[1] }]);
      if (q.includes("role = 'firm_admin'")) return send(200, [{ n: 0 }]);
      if (q.includes('supabase_project_ref =')) return send(200, [{ n: 1 }]);
      return send(200, []);
    }
    // Vercel
    if (p === '/v9/projects/gst-keeper-abc') return send(404, { error: { code: 'not_found' } });
    if (p === '/v11/projects') return send(200, { id: 'prj_abc', accountId: 'team_x' });
    if (p === '/v9/projects/prj_abc') return send(200, { id: 'prj_abc', accountId: 'team_x' });
    if (p === '/v10/projects/prj_abc/env') return send(201, { created: json });
    if (p === '/v10/projects/prj_abc/domains') return send(200, { name: json.name, verified: false });
    return send(404, { error: `no fake for ${req.method} ${p}` });
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
Object.assign(process.env, {
  SUPABASE_API_BASE: base, VERCEL_API_BASE: base, SUPABASE_ACCESS_TOKEN: 'sbp_test', SUPABASE_ORG_ID: 'org-slug',
  VERCEL_TOKEN: 'vt_test', VERCEL_TEAM_ID: 'team_x', GRAPH_TENANT_ID: 't', GRAPH_CLIENT_ID: 'c', GRAPH_CLIENT_SECRET: 's',
  PROVISION_POLL_MS: '10', REFUSE_FIRST: '1',
});
delete process.env.GRAPH_SENDER;

const mod = await import('./provision-firm.mjs');
let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log(`  ✓ ${name}`); };

// --- inputs ---------------------------------------------------------------
const argv = (o) => Object.entries(o).flatMap(([k, v]) => [`--${k}`, v]);
const good = { slug: 'abc', 'firm-name': 'ABC & Co.', 'admin-name': 'CA Anil', 'admin-email': 'Anil@ABC.com', domain: 'https://GST.abc.com/', subscription: '11111111-2222-3333-4444-555555555555' };
const inp = mod.readInputs(argv(good));
ok('inputs: a good set passes and is tidied', () => {
  assert.deepEqual(inp.errors, []);
  assert.equal(inp.domain, 'gst.abc.com');
  assert.equal(inp.appOrigin, 'https://gst.abc.com');
  assert.equal(inp.adminEmail, 'anil@abc.com');
  assert.equal(inp.vercelName, 'gst-keeper-abc');
});
ok('inputs: no domain means the vercel.app address', () => {
  assert.equal(mod.readInputs(argv({ ...good, domain: '' })).appOrigin, 'https://gst-keeper-abc.vercel.app');
});
ok('inputs: refusals', () => {
  const bad = (o, re) => assert.ok(mod.readInputs(argv({ ...good, ...o })).errors.some((e) => re.test(e)), JSON.stringify(o));
  bad({ slug: 'A B' }, /--slug/);
  bad({ 'admin-name': 'a@b.com' }, /--admin-name/);
  bad({ domain: 'gst.vjdesai.com' }, /own domain/);
  bad({ domain: 'not a host' }, /--domain/);
  bad({ project: 'gcquafqxbykxkbexcdpy' }, /Refused/);
  bad({ project: 'hubyywmodekfdzhwiumb' }, /Refused/);
  bad({ subscription: 'x' }, /--subscription/);
  bad({ region: 'mumbai' }, /--region/);
});

// --- the steps against the fakes -----------------------------------------
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'provision-'));
const st = { done: [], out };
const logs = [];
const origLog = console.log;
console.log = (...a) => { logs.push(a.join(' ')); };
const notes = {};
try {
  for (const [name, fn] of mod.STEPS) {
    if (name === 'database' || name === 'licence') continue;
    notes[name] = await fn(inp, st);
  }
} finally { console.log = origLog; }

ok('project: created in the organisation, older body tried when the new one is refused', () => {
  const posts = calls.filter((c) => c.method === 'POST' && c.path === '/v1/projects');
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[0].body.region_selection, { type: 'specific', code: 'ap-south-1' });
  assert.equal(posts[0].body.organization_slug, 'org-slug');
  assert.equal(posts[1].body.organization_id, 'org-slug');
  assert.equal(posts[1].body.region, 'ap-south-1');
  assert.ok(posts[0].body.db_pass.length >= 32);
  assert.equal(st.ref, REF);
  assert.ok(projectPolls >= 2, 'waited for ACTIVE_HEALTHY');
});
ok('keys: the anon key, never the service key', () => assert.equal(st.anon, anonJwt));
ok('tenant: tenant_instance_set with the firm\'s domain, firm name and e-mail domain', () => {
  assert.deepEqual(tenant, [`https://${REF}.supabase.co`, 'https://gst.abc.com']);
  const sql = calls.filter((c) => c.path.endsWith('/database/query')).map((c) => c.body.query);
  const profile = sql.find((q) => q.includes('UPDATE public.firm_profile'));
  assert.match(profile, /name = 'ABC & Co\.'/);
  assert.match(profile, /email_domains = ARRAY\['abc\.com'\]/);
  const k = sql.find((q) => q.includes('assistant_knowledge_replace'));
  assert.ok(k, 'assistant docs loaded');
  assert.ok(!/CLAUDE\.md|WHITE_LABEL|gcquafqxbykxkbexcdpy|vjdesai|Kunal/i.test(k), 'the firm\'s set carries no engineering notes, ids or the seller\'s name');
});
ok('admin: Firm Admin with a random first password kept only in firm-admin.txt (0600)', () => {
  const file = path.join(out, 'firm-admin.txt');
  const text = fs.readFileSync(file, 'utf8');
  const pw = text.match(/First password: (\S+)/)[1];
  assert.ok(pw.length >= 16);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!logs.some((l) => l.includes(pw)), 'password never printed');
  const call = calls.find((c) => c.body?.query?.startsWith('SELECT public.firm_admin_bootstrap('));
  assert.match(call.body.query, /firm_admin_bootstrap\('CA Anil', 'anil@abc\.com', '/);
});
ok('secrets: GRAPH_* given, AUTH_TOTP_ISSUER, and the missing sender named', () => {
  const s = calls.find((c) => c.path === `/v1/projects/${REF}/secrets`).body;
  assert.deepEqual(s.map((x) => x.name).sort(), ['AUTH_TOTP_ISSUER', 'GRAPH_CLIENT_ID', 'GRAPH_CLIENT_SECRET', 'GRAPH_TENANT_ID']);
  assert.match(notes.secrets, /GRAPH_SENDER/);
});
ok('vercel: project, three VITE_SUPABASE_* variables of the new project, domain, team', () => {
  const env = calls.find((c) => c.path === '/v10/projects/prj_abc/env');
  assert.equal(env.query.includes('upsert=true') && env.query.includes('teamId=team_x'), true);
  assert.deepEqual(Object.fromEntries(env.body.map((e) => [e.key, e.value])), {
    VITE_SUPABASE_URL: `https://${REF}.supabase.co`, VITE_SUPABASE_PROJECT_ID: REF, VITE_SUPABASE_PUBLISHABLE_KEY: anonJwt,
  });
  const created = calls.find((c) => c.path === '/v11/projects').body;
  assert.equal(created.framework, 'vite');
  assert.equal(calls.find((c) => c.path === '/v10/projects/prj_abc/domains').body.name, 'gst.abc.com');
  assert.equal(st.vercelProjectId, 'prj_abc');
  assert.equal(st.vercelOrgId, 'team_x');
});
ok('extension: the firm\'s own zip, its project and both addresses', () => {
  const zip = path.join(out, 'extension-abc.zip');
  assert.ok(fs.existsSync(zip));
  const cfg = fs.readFileSync(path.join(out, 'extension-abc', 'config.js'), 'utf8');
  assert.ok(cfg.includes(REF) && cfg.includes('https://gst.abc.com') && cfg.includes('https://gst-keeper-abc.vercel.app'));
  assert.ok(!cfg.includes('gcquafqxbykxkbexcdpy') && !cfg.includes('vjdesai'));
  execFileSync('unzip', ['-tq', zip]);
});
ok('seller: only the subscription is written on the seller\'s database', () => {
  const own = calls.filter((c) => c.path.startsWith('/v1/projects/gcquafqxbykxkbexcdpy/'));
  assert.equal(own.length, 1);
  assert.match(own[0].body.query, /database_kind = 'separate'/);
  assert.match(own[0].body.query, /'provisioned'/);
  assert.match(own[0].body.query, /slug = 'abc'/);
  assert.match(own[0].body.query, /vercel_project_id = 'prj_abc'/);
});
ok('no call ever reaches the projects that are not firms', () => {
  assert.ok(!calls.some((c) => /hubyywmodekfdzhwiumb|mlgxmhzlqykwdvvybhnk/.test(c.path)));
  assert.ok(calls.every((c) => c.auth === 'Bearer sbp_test' || c.auth === 'Bearer vt_test'));
});

server.close();
fs.rmSync(out, { recursive: true, force: true });
console.log(`verify-provision-firm: ${passed} checks passed`);
