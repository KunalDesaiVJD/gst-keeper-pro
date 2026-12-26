#!/usr/bin/env node
// Checks the "last pulled" words every Reports Hub report prints (src/lib/pullStamp.ts):
// India time whatever the machine's zone, the per-source summary lines, and the
// "Data pulls" sheet of the exports.
// Run: node --experimental-strip-types scripts/verify-pull-stamps.mjs
import assert from 'node:assert/strict';

// Any zone but India's: the formatter must not read the machine's.
process.env.TZ = 'America/Los_Angeles';
const m = await import('../src/lib/pullStamp.ts');

// ── formatPulledAt ──────────────────────────────────────────────────────────
assert.equal(m.formatPulledAt('2026-11-30T10:05:00Z'), '30 Nov 2026, 3:35 pm IST');
assert.equal(m.formatPulledAt('2026-10-02T05:40:00.000Z'), '2 Oct 2026, 11:10 am IST');
// 19:00 UTC on 30 Nov is 00:30 IST on 1 Dec: the IST date, not the UTC one.
assert.equal(m.formatPulledAt('2026-11-30T19:00:00Z'), '1 Dec 2026, 12:30 am IST');
assert.equal(m.istDate('2026-11-30T19:00:00Z'), '2026-12-01');
assert.equal(m.formatPulledDate('2026-11-30T19:00:00Z'), '01-Dec-2026');
// Year end crossing, and an offset given in the ISO text.
assert.equal(m.formatPulledAt('2026-12-31T20:15:00Z'), '1 Jan 2027, 1:45 am IST');
assert.equal(m.formatPulledAt('2026-11-30T12:00:00+05:30'), '30 Nov 2026, 12:00 pm IST');
assert.equal(m.formatPulledAt('2026-11-30T06:30:00Z'), '30 Nov 2026, 12:00 pm IST');
assert.equal(m.formatPulledAt('2026-11-29T18:30:00Z'), '30 Nov 2026, 12:00 am IST');
assert.equal(m.formatPulledAt(null), 'Not pulled');
assert.equal(m.formatPulledAt(undefined), 'Not pulled');
assert.equal(m.formatPulledAt('not a date'), 'Not pulled');
assert.equal(m.istDate(null), null);

// ── Summary lines ───────────────────────────────────────────────────────────
const FY = ['04/2025', '05/2025', '06/2025', '07/2025', '08/2025', '09/2025', '10/2025', '11/2025', '12/2025', '01/2026', '02/2026', '03/2026'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const label = (p) => `${MON[+p.slice(0, 2) - 1]} ${p.slice(3)}`;
const stamp = (source, period, state, pulledAt = null, extra = {}) => ({ source, period, periodLabel: period ? label(period) : 'All periods', who: null, state, pulledAt, ...extra });

const g3b = FY.map((p, i) => stamp('GSTR-3B', p, 'saved', i === 0 ? '2026-10-02T05:40:00Z' : '2026-11-30T10:05:00Z'));
const g1 = FY.map((p, i) => (i >= 9 ? stamp('GSTR-1', p, 'missing') : stamp('GSTR-1', p, 'saved', '2026-11-30T10:05:00Z')));
// Given out of order: the lines read in period order whatever order the stamps come in.
const lines = m.pullSummaryLines([...g3b].reverse().concat(g1.reverse()));
assert.deepEqual(lines, [
  'GSTR-3B: 12 of 12 months · last pulled 30 Nov 2026, 3:35 pm IST (earliest 2 Oct 2026, 11:10 am IST)',
  'GSTR-1: 9 of 12 months · 3 not pulled (Jan 2026, Feb 2026, Mar 2026) · last pulled 30 Nov 2026, 3:35 pm IST',
]);

// Partial and failed months, with a later failed try.
const mixed = [
  stamp('GSTR-2B', '04/2025', 'saved', '2026-11-01T04:00:00Z'),
  stamp('GSTR-2B', '05/2025', 'partial', '2026-11-01T04:00:00Z', { note: 'Summary only' }),
  stamp('GSTR-2B', '06/2025', 'failed', null, { triedAt: '2026-11-02T04:00:00Z', note: 'Portal timed out' }),
];
assert.equal(m.pullSummaryLines(mixed)[0], 'GSTR-2B: 2 of 3 months · 1 incomplete (May 2025: Summary only) · 1 failed (Jun 2025) · last pulled 1 Nov 2026, 9:30 am IST');

// Nothing pulled; a source not kept by period; a single FY.
assert.equal(m.pullSummaryLines([stamp('GSTR-1', '04/2025', 'missing'), stamp('GSTR-1', '05/2025', 'missing')])[0], 'GSTR-1: 0 of 2 months · 2 not pulled (Apr 2025, May 2025)');
assert.equal(m.pullSummaryLines([stamp('Notices', null, 'saved', '2026-11-29T18:30:00Z')])[0], 'Notices: last pulled 30 Nov 2026, 12:00 am IST');
assert.equal(m.pullSummaryLines([{ source: 'GSTR-9', period: 'FY 2025-26', periodLabel: 'FY 2025-26', who: null, state: 'saved', pulledAt: '2026-11-30T10:05:00Z' }])[0], 'GSTR-9: FY 2025-26 · last pulled 30 Nov 2026, 3:35 pm IST');
// Several GSTINs (a PAN report): the count says so and listed months carry the GSTIN.
const pan = [
  { ...stamp('GSTR-3B', '04/2025', 'saved', '2026-11-30T10:05:00Z'), who: null },
  { ...stamp('GSTR-3B', '04/2025', 'missing'), who: '27AAAAA0000A1Z5' },
];
assert.equal(m.pullSummaryLines(pan)[0], 'GSTR-3B: 1 of 2 months across 2 GSTINs / clients · 1 not pulled (Apr 2025 · 27AAAAA0000A1Z5) · last pulled 30 Nov 2026, 3:35 pm IST');
assert.equal(m.pullSummaryLines([stamp('Notices', null, 'missing')])[0], 'Notices: not pulled');
assert.equal(m.pullSummaryLines([stamp('Ledger', '04/2025', 'missing')])[0], 'Ledger: Apr 2025 · not pulled');
assert.equal(m.pullSummaryLines([stamp('Ledger', '04/2025', 'failed', null, { note: 'Portal down' })])[0], 'Ledger: Apr 2025 · not pulled (last try failed: Portal down)');
// A long list is cut.
assert.match(m.pullSummaryLines(FY.map((p) => stamp('GSTR-1', p, 'missing')))[0], /12 not pulled \(Apr 2025, May 2025, Jun 2025, Jul 2025, Aug 2025, Sep 2025 \+6 more\)/);

// Latest / earliest and the strip field.
assert.equal(m.latestPull(g3b), '2026-11-30T10:05:00Z');
assert.equal(m.earliestPull(g3b), '2026-10-02T05:40:00Z');
assert.deepEqual(m.lastPulledField([...g3b, ...mixed]), { label: 'Last pulled', value: '30 Nov 2026, 3:35 pm IST' });
assert.equal(m.lastPulledField([]), null);
assert.equal(m.lastPulledField(undefined), null);

// ── Grid and sheet ──────────────────────────────────────────────────────────
const grid = m.pullGrid([...g1, ...g3b]);
assert.deepEqual(grid.sources, ['GSTR-1', 'GSTR-3B']);
assert.equal(grid.rows.length, 12);
assert.equal(grid.rows[0].label, 'Apr 2025');
assert.equal(grid.rows[11].cells['GSTR-1'].state, 'missing');

const sheet = m.pullsSheet(mixed);
assert.equal(sheet.name, 'Data pulls');
assert.deepEqual(sheet.headers, ['Source', 'Period', 'Status', 'Last pulled (IST)', 'Last try (IST)', 'Note']);
assert.deepEqual(sheet.rows[2], ['GSTR-2B', 'Jun 2025', 'Failed', 'Not pulled', '2 Nov 2026, 9:30 am IST', 'Portal timed out']);
assert.deepEqual(sheet.rowTones, ['good', 'warn', 'bad']);
assert.equal(sheet.toneColumn, 2);
const panSheet = m.pullsSheet(pan);
assert.deepEqual(panSheet.headers, ['Source', 'GSTIN / Client', 'Period', 'Status', 'Last pulled (IST)', 'Note']);
assert.deepEqual(panSheet.rowTones, ['good', 'muted']);

console.log('verify-pull-stamps: all checks passed');
