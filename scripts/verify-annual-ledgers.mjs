// The running ledger balances of Payables and the ledger reports, and the GSTR-9 as filed
// (docs/GSTR9_9C_WORKINGS.md §89). Run: node scripts/verify-annual-ledgers.mjs
import { buildSync } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = mkdtempSync(join(tmpdir(), 'annual-led-'));
const load = async (f) => {
  const out = join(dir, f + '.mjs');
  writeFileSync(out, buildSync({ entryPoints: [`src/lib/gstr9/${f}.ts`], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.app.json', define: { 'import.meta.env': '{}' } }).outputFiles[0].text);
  return import(out);
};
const [M, L, E, D, F, DUE] = await Promise.all(['ledgerMonths', 'ledgerBalance', 'engine', 'defaults', 'filedG9Tables', 'gstr3bDue'].map(load));
let bad = 0;
const is = (n, a, b) => { const ok = JSON.stringify(a) === JSON.stringify(b); if (!ok) { bad += 1; console.log(`FAIL ${n}: ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`); } else console.log(`ok   ${n}`); };
const AT = '2026-12-31T00:00:00Z';
const r = (month, date, debit, amount, balance, text = '') => ({ month, date, debit, amount, balance, text, pulledAt: AT });
const ok = (at = AT) => ({ at, error: null });

// 1. Month by month.
const rows = [
  r('04/2025', null, null, 0, 100, 'Opening Balance'), r('04/2025', '2025-04-10', true, 250, 50), r('04/2025', '2025-04-10', false, 200, 300), r('04/2025', null, null, 0, 50, 'Closing Balance'),
  r('06/2025', '2025-06-02', false, 30, 80), r('09/2025', '2025-09-02', false, 10, 500),
  r('10/2025', null, null, 0, 0, 'PULL FAILED: portal error'),
];
const ms = M.ledgerMonths(rows, ['10/2025', '09/2025', '08/2025', '07/2025', '06/2025', '05/2025', '04/2025'], { '05/2025': ok(), '07/2025': ok() });
const by = Object.fromEntries(ms.map((m) => [m.period, m]));
is('months in their own order', ms.map((m) => m.period), ['04/2025', '05/2025', '06/2025', '07/2025', '08/2025', '09/2025', '10/2025']);
is('a month with entries: same-day entries chained', [by['04/2025'].opening, by['04/2025'].credits, by['04/2025'].debits, by['04/2025'].closing, by['04/2025'].state], [100, 200, 250, 50, 'held']);
is('pulled, nothing moved: no entries, the balance stays', [by['05/2025'].state, by['05/2025'].opening, by['05/2025'].closing], ['none', 50, 50]);
is('the next month follows', [by['06/2025'].state, by['06/2025'].opening, by['06/2025'].closing], ['held', 50, 80]);
is('never pulled: no balance assumed', [by['08/2025'].state, by['08/2025'].opening, by['08/2025'].closing], ['not_pulled', null, null]);
is('a failed pull is said, with why', [by['10/2025'].state, M.ledgerStateWords(by['10/2025'])], ['failed', 'Pull failed: portal error']);
is('no entries and not pulled never read the same', M.ledgerStateWords(by['05/2025']) === M.ledgerStateWords(by['08/2025']), false);
is('not pulled, and failed, are to be pulled', M.notPulled(ms), ['08/2025', '10/2025']);
is('the latest proved balance', M.latestBalance(ms), { period: '09/2025', balance: 500 });
const gap = M.ledgerMonths([r('04/2025', '2025-04-02', false, 100, 100), r('05/2025', null, null, 0, 70, 'Opening Balance'), r('05/2025', '2025-05-02', false, 5, 75)], ['04/2025', '05/2025']);
is('an opening that is not last month\'s closing is a gap', gap[1].state, 'gap');
is('entries that do not follow: no closing', M.ledgerMonths([r('04/2025', '2025-04-02', false, 100, 100), r('04/2025', '2025-04-05', false, 5, 900)], ['04/2025'])[0], { period: '04/2025', state: 'gap', opening: null, credits: 105, debits: 0, closing: null, entries: 2, pulledAt: AT, note: null });
is('a running balance not read: a gap, never proved', M.ledgerMonths([r('04/2025', '2025-04-02', false, 100, NaN)], ['04/2025'])[0].state, 'gap');
is('the span: March before the year to now', [M.interestPeriods('2025-26', new Date('2026-12-15T00:00:00Z')).at(0), M.interestPeriods('2025-26', new Date('2026-12-15T00:00:00Z')).at(-1)], ['03/2025', '12/2026']);
is('at most the September after the next year', M.interestPeriods('2023-24', new Date('2026-12-15T00:00:00Z')).at(-1), '09/2025');

// 2. What the interest was worked on.
const T = (i, c = 0) => ({ i, c, s: c, x: 0 });
const MON = ['apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'];
const P = (k) => `${String(((k + 3) % 12) + 1).padStart(2, '0')}/${k < 9 ? 2025 : 2026}`;
const day = (ms_) => new Date(ms_).toISOString().slice(0, 10);
const returns = [...MON.map((_, k) => P(k)), '04/2026'].map((p) => ({ period: p, filedOn: p === '05/2025' ? '2025-07-10' : day(DUE.gstr3bDueMs(p, false, '24')), outTax: p === '05/2025' ? T(0, 5000) : T(0), rcm: T(0), interestPaid: T(0), lateFee: 0, cashPaid: p === '05/2025' ? 4000 : 0 }));
const run = (o) => E.computeWorkings(D.emptyDocs(), { clientName: 'Sample', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, setOffs: [], capitalGoods: [], builderReversals: [], interestTo: '2026-12-31', interestSrc: { returns, cash: null, credit: null, readAt: AT, ...o } }).payables.autoInterest;
const cash = [r('06/2025', null, null, 0, 500, 'Opening Balance'), r('06/2025', '2025-06-18', false, 1000, 1500), r('07/2025', null, null, 0, 1500, 'Opening Balance'), r('07/2025', '2025-07-10', false, 2500, 4000), r('07/2025', '2025-07-10', true, 4000, 0)];
const used = run({ cash }).cashUsed;
is('the late GSTR-3B and the balance that lay there', used.map((u) => [u.period, u.due, u.filed, u.cash, u.balance, u.used]), [['05/2025', '2025-06-20', '2025-07-10', 4000, 1500, 1500]]);
const none = run({}).cashUsed[0];
is('ledger not pulled: no balance, and why', [none.balance, none.used, /not pulled/.test(none.why ?? '')], [null, 0, true]);
is('a return filed on time uses none', used.length, 1);

// 3. The credit ledger runs to the last month pulled whole, not to its last entry.
const credit = [r('04/2025', '2025-04-20', false, 100, 100, '1 20/04/2025 x 05/2025 - ITC 100 0 0 0 100 100 0 0 0 100')];
const short = L.readCreditLedger(credit, '2025-05-01', {});
const long = L.readCreditLedger(credit, '2025-05-01', { '04/2025': { at: '2025-08-01T00:00:00Z' }, '05/2025': { at: '2025-08-01T00:00:00Z' }, '06/2025': { at: '2025-08-01T00:00:00Z' } });
is('the entry\'s own month not read to its end: nothing extends it', L.readCreditLedger(credit, '2025-05-01', { '05/2025': { at: AT } }).to, '2025-04-20');
is('months pulled with no entry extend it', [short.ok && short.to < '2025-06-01', long.ok && long.to >= '2025-06-30'], [true, true]);

// 4. The GSTR-9 as filed.
const a = (i, c, v) => ({ iamt: i, camt: c, samt: c, csamt: 0, ...(v === undefined ? {} : { txval: v }) });
const sum = {
  table6: { itc_3b: a(10, 20), supp_non_rchrg: [{ itc_typ: 'ip', ...a(1, 2) }, { itc_typ: 'cg', ...a(3, 4) }], chksum: 'x', editable: 'N' },
  table7: { tab6o: a(10, 20), net_itc_aval: a(10, 20) },
  g9cSections: { _read: { table10: { state: 'none' }, table14: { state: 'error: 500' } }, table4: { b2b: a(5, 6, 700), chksum: 'x', new_row: a(9, 9, 99) }, table8: { itc_2b: a(7, 8) },
    table9: { iamt: { txpyble: 5, txpaid_cash: 1, tax_paid_itc_iamt: 4, total_tax_paid: 5 } } },
};
const secs = Object.fromEntries(F.filedG9Sections(sum).map((s) => [s.table, s]));
const at = (t, no) => secs[t].lines.filter((l) => l.no === no);
is('4B value and tax', [at('4', '4B')[0].value, at('4', '4B')[0].igst, at('4', '4B')[0].cgst], [700, 5, 6]);
is('a row that did not come is not nil', at('4', '4A')[0].igst, 'Not read');
is('a name not known is listed, not hidden', secs['4'].lines.some((l) => /new_row/.test(l.label) && l.value === 99), true);
is('6B by type', at('6', '6B').map((l) => [l.label.split(': ')[1], l.igst]), [['inputs', 1], ['capital goods', 3]]);
is('nothing reversed: 7A to 7I nil, 7J as filed', [at('7', '7C')[0].igst, at('7', '7I')[0].cgst, at('7', '7J')[0].cgst], [0, 0, 20]);
is('8A read, 8C not', [at('8', '8A')[0].cgst, at('8', '8C')[0].cgst], [8, 'Not read']);
is('"no records" is nil', [secs['10 to 13'].state, at('10 to 13', '13')[0].igst], ['nil', 0]);
is('a table not in the pull is said', secs['5'].state, 'not_read');
const paid = F.filedG9Paid(sum);
is('Table 9 paid', [paid.lines[0].payable, paid.lines[0].cash, paid.lines[0].itcIgst, paid.lines[0].paid, paid.unread], [5, 1, 4, 5, ['Table 14']]);

console.log(bad ? `\n${bad} failed` : '\nAll passed');
process.exit(bad ? 1 : 0);
