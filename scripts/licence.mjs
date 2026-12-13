#!/usr/bin/env node
// A licensed firm's licence (white-label Phase 4, 15 Dec 2026). Read docs/WHITE_LABEL.md.
//
//   node scripts/licence.mjs issue --subscription <id> [--dry-run]
//        reads the subscription on the seller's database, signs a licence with
//        the seller's Ed25519 key and installs it in the firm's database
//        (tenant_licence_install), then records it on the subscription
//   node scripts/licence.mjs verify --project <ref>
//        checks the licence installed in a firm's database against the seller's key
//
// The signing key lives only in the seller's database: the public half in
// licence_keys, the private half in its Vault (licence_signing_key_<key_id>).
// The first issue makes the key. Never printed, never written to disk.
// Needs SUPABASE_ACCESS_TOKEN (runs from GitHub Actions: "Issue a licence").
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OWN_PROJECT, runSql } from './lib/dbTarget.mjs';

const SELLER = { kind: 'project', project: OWN_PROJECT };
const q = (s) => (s == null ? 'NULL' : `'${String(s).replace(/'/g, "''")}'`);

/** JSON with keys sorted at every level: the bytes that are signed. */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

/** The licence a subscription row stands for. */
export function licenceFor(sub, { now = new Date(), licenceId = crypto.randomUUID() } = {}) {
  if (sub.database_kind !== 'separate') throw new Error('This subscription is the firm on the seller\'s own database: it runs without a licence.');
  if (!/^[a-z]{20}$/.test(sub.supabase_project_ref || '')) throw new Error('The subscription has no Supabase project yet (provision the firm first).');
  return {
    v: 1,
    licence_id: licenceId,
    subscription_id: sub.id,
    firm: sub.firm_name,
    plan: sub.plan || 'standard',
    project: sub.supabase_project_ref,
    app_origin: sub.app_url || null,
    starts_on: sub.starts_on || null,
    expires_on: sub.expires_on || null,
    grace_days: 15,
    max_staff: sub.max_staff ?? null,
    max_clients: sub.max_clients ?? null,
    modules: sub.modules && sub.modules.length ? [...sub.modules].sort() : null,
    status: sub.status === 'active' ? 'active' : 'suspended',
    issued_at: now.toISOString(),
  };
}

export function signLicence(licence, privateKeyPem) {
  const text = canonical(licence);
  const signature = crypto.sign(null, Buffer.from(text), crypto.createPrivateKey(privateKeyPem)).toString('base64');
  return { text, signature };
}

export function verifyLicence(text, signature, publicKeyB64) {
  const key = crypto.createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' });
  return crypto.verify(null, Buffer.from(text), key, Buffer.from(signature, 'base64'));
}

export function newKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    keyId: `k${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex')}`,
    publicB64: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    privatePem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  };
}

async function signingKey() {
  const [row] = await runSql(SELLER, 'SELECT key_id, public_key FROM public.licence_keys WHERE retired_at IS NULL ORDER BY created_at DESC LIMIT 1');
  if (row?.key_id) {
    const [s] = await runSql(SELLER, `SELECT decrypted_secret AS pem FROM vault.decrypted_secrets WHERE name = ${q(`licence_signing_key_${row.key_id}`)}`);
    if (!s?.pem) throw new Error(`The private half of key ${row.key_id} is missing from the Vault.`);
    return { keyId: row.key_id, publicB64: row.public_key, privatePem: s.pem };
  }
  const k = newKeyPair();
  await runSql(SELLER, `SELECT vault.create_secret(${q(k.privatePem)}, ${q(`licence_signing_key_${k.keyId}`)}, 'GST Keeper licence signing key (Ed25519)');
INSERT INTO public.licence_keys (key_id, public_key) VALUES (${q(k.keyId)}, ${q(k.publicB64)});`);
  console.log(`  made signing key ${k.keyId} (private half in the seller database's Vault)`);
  return k;
}

async function issue(subscriptionId, dry) {
  if (!/^[0-9a-f-]{36}$/i.test(subscriptionId || '')) throw new Error('--subscription <id> (a UUID from the Subscriptions screen) is required.');
  const [sub] = await runSql(SELLER, `SELECT id, firm_name, plan, starts_on, expires_on, max_staff, max_clients, status, database_kind,
       supabase_project_ref, app_url, modules FROM public.subscriptions WHERE id = ${q(subscriptionId)}`);
  if (!sub) throw new Error(`Subscription ${subscriptionId} not found.`);
  if (['gcquafqxbykxkbexcdpy', 'hubyywmodekfdzhwiumb', 'mlgxmhzlqykwdvvybhnk'].includes(sub.supabase_project_ref)) {
    throw new Error(`${sub.supabase_project_ref} is not a licensed firm's database. Refused.`);
  }
  const licence = licenceFor(sub);
  console.log(`licence for ${licence.firm}: ${licence.status}, ${licence.expires_on ? `to ${licence.expires_on}` : 'no end date'}, ` +
    `${licence.max_staff ?? 'any'} staff, ${licence.max_clients ?? 'any'} clients, modules ${licence.modules ? licence.modules.join(' ') : 'all'}`);
  if (dry) return;
  const key = await signingKey();
  const { text, signature } = signLicence(licence, key.privatePem);
  if (!verifyLicence(text, signature, key.publicB64)) throw new Error('The signature does not verify with the stored public key.');
  const [res] = await runSql({ kind: 'project', project: licence.project },
    `SELECT public.tenant_licence_install(${q(text)}, ${q(signature)}, ${q(key.keyId)}) AS state`);
  await runSql(SELLER, `UPDATE public.subscriptions SET licence_id = ${q(licence.licence_id)}, licence_issued_at = now() WHERE id = ${q(sub.id)};
INSERT INTO public.subscription_log (subscription_id, action, detail)
VALUES (${q(sub.id)}, 'licence_issued', ${q(JSON.stringify({ ...licence, key_id: key.keyId }))}::jsonb);`);
  console.log(`  installed: ${JSON.stringify(res?.state ?? res)}`);
}

async function verify(project) {
  if (!/^[a-z]{20}$/.test(project || '')) throw new Error('--project <ref> is required.');
  const [row] = await runSql({ kind: 'project', project }, 'SELECT licence_text, signature, key_id FROM public.tenant_licence WHERE id');
  if (!row) { console.log(`${project}: no licence installed (unlicensed: no limits)`); return; }
  const [k] = await runSql(SELLER, `SELECT public_key FROM public.licence_keys WHERE key_id = ${q(row.key_id)}`);
  if (!k) throw new Error(`Key ${row.key_id} is not one of the seller's keys.`);
  const ok = verifyLicence(row.licence_text, row.signature, k.public_key);
  console.log(`${project}: signature ${ok ? 'valid' : 'INVALID'} (key ${row.key_id})`);
  if (!ok) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...a] = process.argv.slice(2);
  const get = (k) => { const i = a.indexOf(k); return i >= 0 ? a[i + 1] : undefined; };
  const run = cmd === 'issue' ? issue(get('--subscription'), a.includes('--dry-run'))
    : cmd === 'verify' ? verify(get('--project'))
      : Promise.reject(new Error('usage: licence.mjs issue --subscription <id> [--dry-run] | verify --project <ref>'));
  run.catch((e) => { console.error(`licence: ${e.message}`); process.exit(1); });
}
