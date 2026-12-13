#!/usr/bin/env node
// Checks the licence signing (scripts/licence.mjs) and the release list
// (scripts/release-firms.mjs) without touching any database. White-label Phase 4.
//   node scripts/verify-licence.mjs      (run by npm run typecheck)
import assert from 'node:assert/strict';
import { canonical, licenceFor, newKeyPair, signLicence, verifyLicence } from './licence.mjs';
import { firmsQuery } from './release-firms.mjs';
import { EDGE_FUNCTIONS } from './lib/edgeFunctions.mjs';
import fs from 'node:fs';

let n = 0;
const ok = (name, fn) => { fn(); n++; };

const sub = {
  id: '11111111-2222-3333-4444-555555555555', firm_name: 'ABC & Co.', plan: 'professional', database_kind: 'separate',
  supabase_project_ref: 'abcdefghijklmnopqrst', app_url: 'https://gst.abc.com', starts_on: '2026-12-15',
  expires_on: '2027-12-14', max_staff: 12, max_clients: 150, status: 'active', modules: ['module_notices', 'module_clients'],
};

ok('canonical JSON sorts keys at every level and drops undefined', () => {
  assert.equal(canonical({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null }, u: undefined }), '{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}');
});
ok('licence from a subscription', () => {
  const l = licenceFor(sub, { now: new Date('2026-12-15T00:00:00Z'), licenceId: 'L1' });
  assert.equal(l.v, 1);
  assert.equal(l.project, 'abcdefghijklmnopqrst');
  assert.deepEqual(l.modules, ['module_clients', 'module_notices']);
  assert.equal(l.status, 'active');
  assert.equal(l.grace_days, 15);
  assert.equal(licenceFor({ ...sub, status: 'cancelled' }).status, 'suspended');
  assert.equal(licenceFor({ ...sub, modules: [] }).modules, null);
  assert.throws(() => licenceFor({ ...sub, database_kind: 'this' }), /without a licence/);
  assert.throws(() => licenceFor({ ...sub, supabase_project_ref: null }), /provision/);
});
ok('signature verifies, and fails on any change or another key', () => {
  const k = newKeyPair();
  const other = newKeyPair();
  const l = licenceFor(sub);
  const { text, signature } = signLicence(l, k.privatePem);
  assert.equal(text, canonical(l));
  assert.ok(verifyLicence(text, signature, k.publicB64));
  assert.ok(!verifyLicence(text.replace('"max_clients":150', '"max_clients":999'), signature, k.publicB64));
  assert.ok(!verifyLicence(text, signature, other.publicB64));
  assert.match(k.keyId, /^k\d{8}-[0-9a-f]{6}$/);
  assert.ok(!k.publicB64.includes('PRIVATE'));
});
ok('release list: licensed firms only, ring order, one firm by slug', () => {
  const all = firmsQuery('', 2);
  assert.match(all, /database_kind = 'separate'/);
  assert.match(all, /status <> 'cancelled'/);
  assert.match(all, /release_ring <= 2/);
  assert.match(all, /ORDER BY release_ring/);
  assert.match(firmsQuery("ab'c", 1), /slug = 'ab''c'/);
});
ok('every Edge Function a firm runs exists, and none is left out', () => {
  const dirs = fs.readdirSync('supabase/functions', { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('_') && fs.existsSync(`supabase/functions/${d.name}/index.ts`)).map((d) => d.name);
  for (const f of EDGE_FUNCTIONS) assert.ok(dirs.includes(f), `${f} has no folder`);
  const left = dirs.filter((d) => !EDGE_FUNCTIONS.includes(d));
  assert.deepEqual(left, ['queue-notice-alerts'], `functions no firm gets: ${left.join(', ')}`);
});
console.log(`verify-licence: ${n} checks passed`);
