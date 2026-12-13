// The agent's database requests say they come from the office agent, for the
// change log (gst_change_log, migration 20261021150000), and keep the key headers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeDb } from '../src/db.js';
import { agentJobStart } from '../src/jobStart.js';
import { loadConfig } from '../src/config.js';
import { downloadPdf, documentUrlAllowed } from '../src/read/pdf.js';

test('every request carries x-gst-source: agent and a request id', async () => {
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), headers: init.headers as Record<string, string> });
    return new Response('[]', { status: 200 });
  }) as unknown as typeof fetch;
  const db = makeDb({ supabaseUrl: 'https://db.test', anonKey: 'anon' }, fakeFetch);
  await db.get('portal_jobs?select=id');
  await db.post('portal_job_events', [{ job_id: 'x' }]);
  await db.rpc('portal_job_claim', { p_agent: 'a' });
  assert.equal(seen.length, 3);
  for (const s of seen) {
    assert.equal(s.headers['x-gst-source'], 'agent');
    assert.match(s.headers['x-gst-request'], /^agent [0-9a-f]{1,8}$/);
    assert.equal(s.headers.apikey, 'anon');
    assert.equal(s.headers.Authorization, 'Bearer anon');
    assert.equal('x-gst-actor' in s.headers, false);
  }
  assert.equal(seen[1].headers.Prefer, 'return=minimal');
});

test('a job someone queued names them to the extension; a scheduled one names no one', () => {
  const base = { id: 'j1', client_id: 'c1', payload: { periods: ['09/2026'] }, run_id: 'r1' };
  const gita = '10000000-0000-0000-0000-000000000002';
  assert.deepEqual(agentJobStart({ ...base, requested_by: gita }, 'notices_bundle'),
    { clientId: 'c1', mode: 'notices_bundle', periods: ['09/2026'], runId: 'r1', jobId: 'j1', startUrl: undefined, actorId: gita });
  assert.equal(agentJobStart({ ...base, requested_by: null }, 'notices_bundle').actorId, null);
  assert.equal(agentJobStart(base, 'notices_bundle', 'https://x').actorId, null);
});

// The database will refuse a request that proves no session: the agent proves
// the staff member who paired its device key (AGENT_DEVICE_KEY) with x-gst-device.
const DEVICE = 'ab'.repeat(32);

test('with a device key, every request carries x-gst-device', async () => {
  const seen: Array<Record<string, string>> = [];
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    seen.push(init.headers as Record<string, string>);
    return new Response('[]', { status: 200 });
  }) as unknown as typeof fetch;
  const db = makeDb({ supabaseUrl: 'https://db.test', anonKey: 'anon', deviceKey: DEVICE }, fakeFetch);
  await db.get('portal_jobs?select=id');
  await db.post('portal_job_events', [{ job_id: 'x' }]);
  await db.rpc('portal_job_claim', { p_agent: 'a' });
  assert.equal(seen.length, 3);
  for (const h of seen) {
    assert.equal(h['x-gst-device'], DEVICE);
    assert.equal(h['x-gst-source'], 'agent');
    assert.equal(h.apikey, 'anon');
  }
});

test('without a device key none is sent, and a refusal says how to set one', async () => {
  const seen: Array<Record<string, string>> = [];
  const fakeFetch = (async (_url: string, init: RequestInit) => {
    seen.push(init.headers as Record<string, string>);
    return new Response('{"message":"no session"}', { status: 401 });
  }) as unknown as typeof fetch;
  const db = makeDb({ supabaseUrl: 'https://db.test', anonKey: 'anon', deviceKey: null }, fakeFetch);
  await assert.rejects(db.rpc('autopilot_heartbeat', {}), /AGENT_DEVICE_KEY/);
  assert.equal('x-gst-device' in seen[0], false);
});

test('AGENT_DEVICE_KEY is read from the environment and checked', () => {
  const base = { SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon' };
  assert.equal(loadConfig({ ...base }).deviceKey, null);
  assert.equal(loadConfig({ ...base, AGENT_DEVICE_KEY: ` ${DEVICE.toUpperCase()} ` }).deviceKey, DEVICE);
  assert.throws(() => loadConfig({ ...base, AGENT_DEVICE_KEY: 'not-a-key' }), /AGENT_DEVICE_KEY/);
});

test('a notice PDF from storage is fetched with the device key too', async () => {
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  const pdf = new TextEncoder().encode('%PDF-1.4\n%%EOF\n');
  const fakeFetch = (async (url: string, init: RequestInit) => {
    seen.push({ url: String(url), headers: (init.headers || {}) as Record<string, string> });
    return new Response(pdf, { status: 200, headers: { 'content-type': 'application/pdf' } });
  }) as unknown as typeof fetch;
  await downloadPdf('https://db.test/storage/v1/object/public/notice-pdfs/c1/n.pdf', {
    fetchImpl: fakeFetch, allow: (u) => documentUrlAllowed(u, 'https://db.test'), storageKey: 'anon', deviceKey: DEVICE,
  });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].headers['x-gst-device'], DEVICE);
  assert.equal(seen[0].headers.apikey, 'anon');
});
