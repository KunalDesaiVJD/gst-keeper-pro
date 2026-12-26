#!/usr/bin/env node
// Checks the one rule on whether a held return is whole (src/lib/pullState.ts).
// Run: node --experimental-strip-types scripts/verify-pull-state.mjs
import assert from 'node:assert/strict';
const { classifyHeld, probeOfRow, classifyGstr1Json } = await import('../src/lib/pullState.ts');
const T1 = '2026-11-01T04:00:00Z'; const T2 = '2026-12-01T04:00:00Z';
const v = (rt, row) => classifyHeld(probeOfRow(rt, { status: 'Filed', updated_at: T1, pulled_at: T1, summary: { gstin: 'X' }, ...row }));
let n = 0;
const is = (what, got, state, re) => { assert.equal(got.state, state, `${what}: ${got.state} (${got.reason})`); if (re) assert.match(got.reason ?? '', re, what); n += 1; };

is('never pulled', classifyHeld(null), 'none');
is('whole 3B', v('GSTR3B', {}), 'complete');
is('3B still a draft', v('GSTR3B', { status: 'NF' }), 'incomplete', /draft/);
is('3B not filed, blank', v('GSTR3B', { status: 'NF', summary: {} }), 'none', /not filed/);
is('3B filed without figures', v('GSTR3B', { summary: {} }), 'failed', /no figures/);
is('whole 2B', v('GSTR2B', { status: 'Generated', summary: { docdata: { b2b: [{}] } } }), 'complete');
is('nil 2B', v('GSTR2B', { status: 'Generated', summary: { rtnprd: '042025', docdata: {} } }), 'complete');
is('2B summary only', v('GSTR2B', { status: 'Generated', summary: { rtnprd: '042025', fc: 4, cpsumm: {} } }), 'incomplete', /summary only \(4 files\)/);
is('2B with files missing', v('GSTR2B', { summary: { fc: 4, docdata: { b2b: [{}] }, _gstk: { problem: 'file 3 timed out' } } }), 'incomplete', /file 3 timed out/);
is('2B read from its files', v('GSTR2B', { summary: { fc: 4, docdata: { b2b: [{}] }, _gstk: {} } }), 'complete');
for (const [k, re] of [['failedCtins', /invoices of 2 suppliers/i], ['cdnFailedCtins', /notes of 2/i], ['b2baFailedCtins', /amended invoices of 2/i], ['cdnaFailedCtins', /amended notes of 2/i]]) {
  is(`2A ${k}`, v('GSTR2A', { status: 'Pulled', summary: { b2b: [], _meta: { [k]: ['A', 'B'] } } }), 'incomplete', re);
}
is('2A notes not read', v('GSTR2A', { summary: { b2b: [], _meta: { cdnProblem: 'x' } } }), 'incomplete', /notes not read/);
is('2A amendments section refused: said, still complete', v('GSTR2A', { summary: { b2b: [], _meta: { b2baProblem: 'x' } } }), 'complete', /amended documents/);
is('older figures, last pull failed (last_error)', v('GSTR3B', { last_error: 'Portal timed out', last_error_at: T2 }), 'incomplete', /Portal timed out/);
is('an error before the figures held is spent', v('GSTR3B', { last_error: 'Portal timed out', last_error_at: '2026-10-01T00:00:00Z' }), 'complete');
is('older figures, failure over the status', v('GSTR3B', { status: 'PULL FAILED: session', pulled_at: T1, updated_at: T2 }), 'incomplete', /session/);
is('no figures, failed', v('GSTR3B', { status: 'PULL FAILED: session', summary: {}, pulled_at: null }), 'failed', /session/);
is('GSTR-1 summary, only its file failed', v('GSTR1', { status: 'PULL FAILED: JSON file', pulled_at: T1 }), 'complete');
const G1 = '24AAAAA0000A1Z5'; const G2 = '24BBBBB0000B1Z5';
const own = (g) => classifyHeld(probeOfRow('GSTR2B', { status: 'Generated', updated_at: T1, pulled_at: T1, summary: { gstin: G1, docdata: { b2b: [{}] } } }, g));
is('the client\'s own 2B', own(G1.toLowerCase()), 'complete');
is('another GSTIN\'s 2B is no 2B', own(G2), 'failed', /another GSTIN \(24AAAAA0000A1Z5\)/);
is('GSTIN not known: not judged', own(null), 'complete');
is('GSTR-1 never', classifyGstr1Json(null), 'none');
console.log(`${n} passed`);
