// The one portal pull of GSTR-9 / 9C: what it asks, what it skips, and each result (docs/GSTR9_9C_WORKINGS.md §88).
// Run: node scripts/verify-annual-pull.mjs
import { buildSync } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const out = join(mkdtempSync(join(tmpdir(), 'annual-pull-')), 'm.mjs');
writeFileSync(out, buildSync({ entryPoints: ['src/lib/gstr9/annualPull.ts'], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.app.json', define: { 'import.meta.env': '{}' } }).outputFiles[0].text);
const A = await import(out);
let bad = 0;
const eq = (n, a, b) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x !== y) { bad += 1; console.log(`FAIL ${n}: ${x}, expected ${y}`); } else console.log(`ok   ${n}`); };
const NOW = Date.parse('2027-01-01T06:00:00Z');
const items = (o = {}) => A.pullItems({ financialYear: '2025-26', today: '2027-01-01', locked: false, ...o });
const of = (l, k) => l.find((i) => i.key === k);
const asked = (i) => i.asks.filter((a) => !a.na).map((a) => a.period);

// What is asked.
let I = items();
eq('GSTR-1 is last', I.slice(-2).map((i) => i.key), ['gstr1', 'gstr1a']);
eq("this year's filed return waits for the lock", I.some((i) => /^own/.test(i.key)), false);
eq('locked: asked', items({ locked: true }).filter((i) => /^own/.test(i.key)).map((i) => i.key), ['ownFiled', 'ownPdf']);
eq('GSTR-3B from the March before to the last month over', [asked(of(I, 'gstr3b'))[0], asked(of(I, 'gstr3b')).at(-1)], ['03/2025', '12/2026']);
eq('ledgers run to the running month', asked(of(I, 'cash')).at(-1), '01/2027');
eq('at most September after the next FY', asked(of(items({ today: '2028-05-01' }), 'credit')).at(-1), '09/2027');
eq('GSTR-2B also next April to November', [asked(of(I, 'gstr2b')).length, asked(of(I, 'gstr2b')).at(-1)], [20, '11/2026']);
eq('status of two years', asked(of(I, 'status')), ['03/2025', '03/2026']);
eq('last year is FY 2024-25', asked(of(I, 'lastFiled')), ['03/2025']);
eq('a 2B not made before the 14th', of(items({ today: '2026-10-05' }), 'gstr2b').asks.find((a) => a.period === '09/2026').na, 'Made by the portal on the 14th');
eq('the year is not over', of(items({ financialYear: '2026-27' }), 'calc').asks[0].na, 'The year is not over yet');
I = items({ registrationDate: '2025-08-10' });
eq('before registration is not asked', asked(of(I, 'gstr1'))[0], '08/2025');
eq('no last year before registration', [asked(of(I, 'lastFiled')).length, of(I, 'lastFiled').asks[0].na], [0, 'Before registration (10/08/2025)']);
I = items({ cancellationDate: '2025-11-15', quarterEnds: ['06/2025', '09/2025', '12/2025', '03/2026'] });
eq('cancelled: the quarter it ended in is still asked', asked(of(I, 'gstr3b')).at(-1), '12/2025');
eq('the RCM statement began in FY 2024-25', asked(of(items({ financialYear: '2023-24' }), 'rcm')).length, 0);
eq('GSTR-1A from July 2024', asked(of(items({ financialYear: '2024-25' }), 'gstr1a'))[0], '07/2024');

// Each result: a failure is never "not filed".
const v = (state, reason = null, pulledAt = null, triedAt = null) => ({ state, reason, pulledAt, triedAt });
const res = (x, s, k) => A.heldFrom(x, s, k).result;
eq('held whole', res(v('complete', null, '2026-12-01T00:00:00Z'), 'Filed'), 'saved');
eq('a portal error', res(v('failed', 'time-out'), 'PULL FAILED: time-out'), 'failed');
eq('the portal says not filed', res(v('missing'), 'NOT FILED'), 'not_filed');
eq('a 2B not generated', res(v('missing'), 'NOT GENERATED', 'generated'), 'not_generated');
eq('a file still being made', res(v('missing'), 'REQUESTED'), 'waiting');
eq('no word at all is not "not filed"', res(v('missing'), null), 'not_asked');
const row = (return_type, o = {}) => ({ return_type, period_month: '03/2025', status: null, arn: null, pulled_at: null, updated_at: '2026-12-31T00:00:00Z', ...o });
eq('last year not filed', A.heldAnnual('lastFiled', [row('GSTR9_STATUS', { status: 'Not filed', pulled_at: '2026-12-31T00:00:00Z' })]).result, 'not_filed');
eq('a failure after "not filed" is a failure', A.heldAnnual('lastFiled', [row('GSTR9_STATUS', { status: 'Not filed', pulled_at: '2026-11-01T00:00:00Z' }), row('GSTR9_FILED', { status: 'PULL FAILED: no answer' })]).result, 'failed');
eq('a later failure keeps the figures held', A.heldAnnual('lastFiled', [row('GSTR9_FILED', { status: 'Filed', pulled_at: '2026-10-01T00:00:00Z', last_error: 'PULL FAILED: x', last_error_at: '2026-12-01T00:00:00Z' })]).part, true);
eq('GSTR-9 filed, no 9C', A.heldAnnual('lastPdf', [row('GSTR9_PDF', { status: 'Filed', pdf_url: 'x', pulled_at: '2026-12-31T00:00:00Z' }), row('GSTR9C_PDF', { status: 'NOT FILED' })]).note, 'GSTR-9 saved, GSTR-9C not filed');
eq('the portal has not computed the year', A.heldAnnual('calc', [row('GSTR9_CALC', { status: 'Table 8A only; not yet available on the portal' })]).result, 'not_generated');

// What is missing, and the jobs.
I = items();
const held = new Map();
const put = (k, p, h) => held.set(A.heldKey(k, p), { result: 'saved', pulledAt: '2026-12-31T00:00:00Z', triedAt: '2026-12-31T00:00:00Z', note: null, ...h });
I.forEach((i) => asked(i).forEach((p) => put(i.key, p)));
eq('everything held: only the running month of the ledgers', A.pullJobs(A.pullLines(I, held, NOW), { kind: 'missing' }).map((j) => [j.key, j.period_months]), [['cash', ['12/2026', '01/2027']], ['credit', ['12/2026', '01/2027']]]);
put('gstr3b', '06/2025', { result: 'failed', pulledAt: null });
put('calc', '03/2026', { pulledAt: '2026-10-01T00:00:00Z' });
let jobs = A.pullJobs(A.pullLines(I, held, NOW), { kind: 'missing' });
eq('the failed month alone, and the old calculation', [jobs[0].key, jobs.find((j) => j.key === 'gstr3b').period_months], ['calc', ['06/2025']]);
eq('a ticked item held whole is fetched again', A.pullJobs(A.pullLines(I, held, NOW), { kind: 'pick', keys: ['gstr2b'] })[0].period_months.length, 20);
jobs = A.pullJobs(A.pullLines(items({ locked: true }), new Map(), NOW), { kind: 'all' });
eq('locked: the calculation pull reads the filed return too', jobs.some((j) => j.key === 'ownFiled'), false);
const pay = A.pullPayload(jobs);
eq('one login: the first job, the rest behind it, retried once', [pay.mode, pay.retry, pay.queue.length, pay.queue.length < 24], ['gstr9_pull', true, jobs.length - 1, true]);
eq('last year is read filed only', pay.queue.find((j) => j.mode === 'gstr9_pull').want, { filedOnly: true });
eq('a job of one is a queue too', A.pullPayload([jobs[1]]).queue, []);

// The run.
const since = NOW;
const fresh = '2027-01-01T06:05:00Z';
I = items();
jobs = A.pullJobs(A.pullLines(I, new Map(), NOW), { kind: 'pick', keys: ['gstr3b', 'refunds', 'gstr2b'] });
const h2 = new Map([[A.heldKey('gstr3b', '04/2025'), { result: 'saved', pulledAt: fresh, triedAt: fresh, note: null }], [A.heldKey('gstr3b', '05/2025'), { result: 'not_filed', pulledAt: null, triedAt: fresh, note: null }],
  [A.heldKey('gstr3b', '06/2025'), { result: 'saved', part: true, pulledAt: '2026-01-01T00:00:00Z', triedAt: fresh, note: 'time-out' }], [A.heldKey('gstr3b', '07/2025'), { result: 'not_filed', pulledAt: null, triedAt: '2026-01-01T00:00:00Z', note: null }]]);
const cell = (r, k, p) => r.find((i) => i.key === k).cells.find((c) => c.period === p).result;
let r = A.runItems(jobs, A.pullLines(I, h2, NOW), since, { gstr3b: { state: 'running' } }, false);
eq('while it runs', ['04/2025', '05/2025', '06/2025', '07/2025'].map((p) => cell(r, 'gstr3b', p)), ['saved', 'not_filed', 'failed', 'waiting']);
r = A.runItems(jobs, A.pullLines(I, h2, NOW), since, { gstr3b: { state: 'done' }, refunds: { state: 'done' }, gstr2b: { state: 'not_run', note: 'Not run: the portal tab was closed.' } }, true);
eq('no word by the end is a failure, never "not filed"', cell(r, 'gstr3b', '07/2025'), 'failed');
eq('an empty list is an answer', r.find((i) => i.key === 'refunds').cells[0], { period: '', result: 'saved', note: 'Nothing on the portal', at: null, asked: true });
eq('a job not reached', r.find((i) => i.key === 'gstr2b').cells[0].note, 'Not run: the portal tab was closed.');
eq('what is left', A.leftOf(r), ['gstr3b', 'gstr2b']);
eq('followed again from its record', A.jobsOfRun(r).map((j) => [j.key, j.period_months.length]), jobs.map((j) => [j.key, j.period_months.length]));
eq('months in words', A.periodsLabel(['05/2025', '04/2025', '07/2025']), 'Apr 2025 to May 2025, Jul 2025');
eq('the Helper it needs', [A.runsOnePull('0.21.16'), A.runsOnePull('0.21.17'), A.runsOnePull(null)], [false, true, false]);
console.log(bad ? `\n${bad} check(s) FAILED` : '\nAll checks passed.');
process.exit(bad ? 1 : 0);
