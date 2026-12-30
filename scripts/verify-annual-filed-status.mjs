#!/usr/bin/env node
// Checks the Annual Return home's GSTR-9 / 9C filed status (src/lib/gstr9/filedStatus.ts):
// reading the stored portal rows, choosing the one that counts, and the verdict
// and colour against the due date (31 December after the FY) and applicability.
//
//   node --experimental-strip-types scripts/verify-annual-filed-status.mjs
import assert from 'node:assert/strict';

const F = await import('../src/lib/gstr9/filedStatus.ts');

let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`ok  ${name}`); };
const row = (o) => ({ client_id: 'c1', return_type: 'GSTR9_STATUS', status: null, arn: null, filed_date: null, pulled_at: null, updated_at: null, ...o });
const FILES = { gstr9: 'required', gstr9c: 'required', file9: true, file9c: true };
const FY = '2025-26';

t('period: FY 2025-26 is 03/2026', () => assert.equal(F.annualPeriodOf(FY), '03/2026'));
t('read: Filed with ARN and date', () => {
  const f = F.readFilingRow(row({ status: 'Filed', arn: 'AC240325683855Q', filed_date: '2025-11-14', pulled_at: '2026-12-01T09:00:00Z' }), 'status pull');
  assert.equal(f.state, 'filed'); assert.equal(f.arn, 'AC240325683855Q'); assert.equal(f.filedOn, '2025-11-14');
});
t('read: the figures pull\'s own codes FIL / NF', () => {
  assert.equal(F.readFilingRow(row({ status: 'FIL', arn: 'X' }), 'GSTR-9 figures pull').state, 'filed');
  assert.equal(F.readFilingRow(row({ status: 'NF' }), 'GSTR-9 figures pull').state, 'not_filed');
});
t('read: PULL FAILED is a failure, never a pulled time', () => {
  const f = F.readFilingRow(row({ status: 'PULL FAILED: HTTP 200, not JSON', updated_at: '2026-12-01T09:00:00Z' }), 'status pull');
  assert.equal(f.state, 'failed'); assert.equal(f.pulledAt, null); assert.equal(f.note, 'HTTP 200, not JSON');
});
t('read: another portal code is kept as words', () => {
  const f = F.readFilingRow(row({ status: 'Portal status FRZ', pulled_at: 'x' }), 'status pull');
  assert.equal(f.state, 'other'); assert.equal(f.note, 'Portal status FRZ');
});
t('pick: a figures pull counts for GSTR-9, never for 9C', () => {
  const rows = [row({ return_type: 'GSTR9_CALC', status: 'NF', pulled_at: '2026-11-01T00:00:00Z' })];
  assert.equal(F.pickFiling(rows, 'GSTR-9').state, 'not_filed');
  assert.equal(F.pickFiling(rows, 'GSTR-9C'), null);
});
t('pick: filed wins over a newer not-filed', () => {
  const rows = [
    row({ return_type: 'GSTR9_FILED', status: 'Filed', arn: 'A1', pulled_at: '2026-01-01T00:00:00Z' }),
    row({ return_type: 'GSTR9_CALC', status: 'NF', pulled_at: '2026-11-01T00:00:00Z' }),
  ];
  assert.equal(F.pickFiling(rows, 'GSTR-9').arn, 'A1');
});
t('pick: a newer failed try is noted on the older answer', () => {
  const rows = [
    row({ status: 'Not filed', pulled_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z' }),
    row({ return_type: 'GSTR9_CALC', status: 'PULL FAILED: whatever', updated_at: '2026-12-01T00:00:00Z' }),
  ];
  const f = F.pickFiling(rows, 'GSTR-9');
  assert.equal(f.state, 'not_filed');
  assert.equal(f.note, null, 'a failed figures pull says nothing about the status');
});
t('pick: only failures → the failure', () => {
  const f = F.pickFiling([row({ return_type: 'GSTR9C_STATUS', status: 'PULL FAILED: Request Rejected', updated_at: 'x' })], 'GSTR-9C');
  assert.equal(f.state, 'failed');
});

const filed = (on) => ({ state: 'filed', arn: 'A', filedOn: on, pulledAt: 'x', triedAt: 'x', note: null, source: 'status pull' });
const notFiled = { state: 'not_filed', arn: null, filedOn: null, pulledAt: 'x', triedAt: 'x', note: null, source: 'status pull' };
t('verdict: filed by 31 Dec is Filed (good)', () => {
  const v = F.filingVerdict('GSTR-9', FILES, filed('2026-12-31'), FY, '2027-01-10');
  assert.equal(v.key, 'filed'); assert.equal(v.tone, 'good');
});
t('verdict: filed on 1 Jan is Filed late by 1 day', () => {
  const v = F.filingVerdict('GSTR-9', FILES, filed('2027-01-01'), FY);
  assert.equal(v.key, 'filed_late'); assert.equal(v.days, 1);
});
t('verdict: not filed, more than 30 days left → Pending (warn)', () => {
  const v = F.filingVerdict('GSTR-9', FILES, notFiled, FY, '2026-11-01');
  assert.equal(v.key, 'pending'); assert.equal(v.tone, 'warn');
});
t('verdict: not filed, 30 days left → Due in 30d', () => {
  const v = F.filingVerdict('GSTR-9', FILES, notFiled, FY, '2026-12-01');
  assert.equal(v.key, 'due_soon'); assert.equal(v.label, 'Due in 30d');
});
t('verdict: due today', () => assert.equal(F.filingVerdict('GSTR-9', FILES, notFiled, FY, '2026-12-31').label, 'Due today'));
t('verdict: not filed after 31 Dec → Overdue (bad), days counted', () => {
  const v = F.filingVerdict('GSTR-9C', FILES, notFiled, FY, '2027-01-05');
  assert.equal(v.key, 'overdue'); assert.equal(v.days, 5); assert.equal(v.tone, 'bad');
});
t('verdict: files but never pulled → Not pulled (muted)', () => {
  const v = F.filingVerdict('GSTR-9', FILES, null, FY);
  assert.equal(v.key, 'not_pulled'); assert.equal(v.tone, 'muted');
});
t('verdict: exempt and not filing → Exempt; 9C → Not required', () => {
  const a = { gstr9: 'exempt', gstr9c: 'exempt', file9: false, file9c: false };
  assert.equal(F.filingVerdict('GSTR-9', a, notFiled, FY, '2027-02-01').key, 'exempt');
  assert.equal(F.filingVerdict('GSTR-9C', a, null, FY).key, 'not_required');
});
t('verdict: an exempt client the portal shows filed is Filed', () => {
  const a = { gstr9: 'exempt', gstr9c: 'exempt', file9: false, file9c: false };
  assert.equal(F.filingVerdict('GSTR-9', a, filed('2026-10-01'), FY).key, 'filed');
});
t('verdict: composition → Not applicable', () => {
  const a = { gstr9: 'not_applicable', gstr9c: 'not_applicable', file9: false, file9c: false, notApplicable: 'Composition' };
  assert.equal(F.filingVerdict('GSTR-9', a, null, FY).key, 'not_applicable');
});
t('verdict: pull failed (bad)', () => {
  const v = F.filingVerdict('GSTR-9', FILES, { ...notFiled, state: 'failed', note: 'Request Rejected' }, FY);
  assert.equal(v.key, 'pull_failed'); assert.equal(v.tone, 'bad');
});
t('filters', () => {
  assert.equal(F.verdictFilter('filed_late'), 'filed');
  assert.equal(F.verdictFilter('due_soon'), 'pending');
  assert.equal(F.verdictFilter('pull_failed'), 'not_pulled');
  assert.equal(F.verdictFilter('exempt'), null);
});
t('portal filters: each return on its own, buckets add up', () => {
  const rows = [
    { v9: 'filed', v9c: 'pending', files9: true, files9c: true },
    { v9: 'filed', v9c: 'not_required', files9: true, files9c: false },
    { v9: 'filed_late', v9c: 'filed', files9: true, files9c: true },
    { v9: 'due_soon', v9c: 'not_pulled', files9: true, files9c: true },
    { v9: 'overdue', v9c: 'overdue', files9: true, files9c: true },
    { v9: 'not_pulled', v9c: 'not_required', files9: true, files9c: false },
    { v9: 'pull_failed', v9c: 'not_pulled', files9: true, files9c: true },
    { v9: 'exempt', v9c: 'not_required', files9: false, files9c: false },
  ];
  const c = F.portalFilterCounts(rows);
  assert.equal(c.base9, 7); assert.equal(c.base9c, 5);
  assert.equal(c.g9_filed + c.g9_pending + c.g9_not_pulled, c.base9);
  assert.equal(c.g9c_filed + c.g9c_pending + c.g9c_not_pulled, c.base9c);
  assert.deepEqual([c.g9_filed, c.g9_pending, c.g9_overdue, c.g9_not_pulled], [3, 2, 1, 2]);
  assert.deepEqual([c.g9c_filed, c.g9c_pending, c.g9c_overdue, c.g9c_not_pulled], [1, 2, 1, 2]);
  assert.equal(c.all_filed, 2); assert.equal(c.g9_filed_9c_open, 1);
  assert.ok(F.portalFiltersOf(rows[0]).has('g9_filed_9c_open'));
  assert.equal(F.portalFiltersOf(rows[7]).size, 0);
});
t('portal filters: filed while the working was not locked, or open since (§61)', () => {
  const row = (o) => ({ v9: 'filed', v9c: 'filed', files9: true, files9c: true, m9: null, m9c: null, ...o });
  const bad = { mark: 'without_lock', exception: null }; const open = { mark: 'open_after_filing', exception: null };
  const c = F.portalFilterCounts([row(), row({ m9: open }), row({ m9: open, m9c: bad }), row({ m9c: bad })]);
  assert.deepEqual([c.lock_issue, c.no_lock, c.open_after], [3, 2, 2]);
});
t('dmy', () => assert.equal(F.dmy('2026-12-31'), '31-Dec-2026'));
t('filed PDF: stored only with "PDF stored" and an address', () => {
  const pr = (o) => ({ status: null, arn: null, updated_at: '2026-12-02T08:00:00Z', pulled_at: null, summary: null, ...o });
  const ok = F.readPdfRow(pr({ status: 'PDF stored', arn: 'AA2412250000000', summary: { pdf_url: 'https://x/return-pdfs/a.pdf' } }));
  assert.equal(ok.url, 'https://x/return-pdfs/a.pdf'); assert.equal(ok.note, null);
  const bad = F.readPdfRow(pr({ status: 'PDF FAILED: The PDF does not show ARN X.', summary: { pdf_url: null, note: 'The PDF does not show ARN X.' } }));
  assert.equal(bad.url, null); assert.equal(bad.note, 'The PDF does not show ARN X.');
  assert.equal(F.readPdfRow(pr({ status: 'NOT FILED: the portal shows it not filed' })).note, 'the portal shows it not filed');
  assert.equal(F.readPdfRow(pr({ status: 'PDF stored', summary: {} })).url, null);
  assert.equal(F.readPdfRow(null), null);
});

console.log(`\n${n} checks passed.`);
