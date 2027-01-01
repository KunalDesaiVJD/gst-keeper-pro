// Interest u/s 50 the working finds by itself (docs/GSTR9_9C_WORKINGS.md §81).
// Run: node scripts/verify-gstr9-auto-interest.mjs
import { buildSync } from 'esbuild';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = mkdtempSync(join(tmpdir(), 'auto-int-'));
const load = async (f) => {
  const out = join(dir, f.replace(/\W/g, '_') + '.mjs');
  writeFileSync(out, buildSync({ entryPoints: [f], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.app.json', define: { 'import.meta.env': '{}' } }).outputFiles[0].text);
  return import(out);
};
const [E, D, DUE, L] = await Promise.all(['engine', 'defaults', 'gstr3bDue', 'ledgerBalance'].map((f) => load(`src/lib/gstr9/${f}.ts`)));
let bad = 0;
const eq = (n, a, b) => { const ok = typeof b === 'number' ? Math.abs(a - b) < 0.011 : a === b; if (!ok) { bad += 1; console.log(`FAIL ${n}: ${a}, expected ${b}`); } else console.log(`ok   ${n}`); };
const T = (i, c = 0, s = c) => ({ i, c, s, x: 0 });
const day = (iso) => Date.parse(`${iso}T00:00:00Z`);
const int = (amt, from, to) => Math.round(amt * 0.18 * ((day(to) - day(from)) / 86400000) / 365 * 100) / 100;
const M = ['apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec', 'jan', 'feb', 'mar'];
const P = (m) => { const k = M.indexOf(m); return `${String(((k + 3) % 12) + 1).padStart(2, '0')}/${k < 9 ? 2025 : 2026}`; };
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const ret = (period, o = {}) => ({ period, filedOn: iso(DUE.gstr3bDueMs(period, false, '24')), outTax: T(0), rcm: T(0), interestPaid: T(0), lateFee: 0, cashPaid: 0, ...o });
const year = (edit = {}) => [...M.map(P), '04/2026'].map((p) => ret(p, edit[p]));
const src = (returns, o = {}) => ({ returns, cash: null, credit: null, readAt: '2026-12-31T00:00:00Z', ...o });
const base = { clientName: 'Sample', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, setOffs: [], capitalGoods: [], builderReversals: [], interestTo: '2026-12-31' };
const run = (ctx, edit = () => {}) => { const d = D.emptyDocs(); edit(d); return E.computeWorkings(d, { ...base, ...ctx }); };
const comp = (w, side, k) => w.payables[side].components.find((c) => c.key === k);
const TO = '2026-12-31';

// Due dates.
eq('20th', iso(DUE.gstr3bDueMs('05/2025', false, '24')), '2025-06-20');
eq('quarter, 22nd state', iso(DUE.gstr3bDueMs('06/2025', true, '24')), '2025-07-22');
eq('quarter, 24th state', iso(DUE.gstr3bDueMs('06/2025', true, '07')), '2025-07-24');
eq('September 2025 extended', iso(DUE.gstr3bDueMs('09/2025', false, '24')), '2025-10-25');
eq('March 2026 extended', iso(DUE.gstr3bDueMs('03/2026', false, '24')), '2026-04-21');

// 1. A GSTR-3B filed late: cash tax only.
const lateMay = (o = {}) => year({ '05/2025': { filedOn: '2025-07-10', outTax: T(0, 5000), cashPaid: 4100, lateFee: 100, ...o } });
let w = run({ interestSrc: src(lateMay()) });
const on4000 = int(2000, '2025-06-20', '2025-07-10') * 2;
const tot = (t) => t.i + t.c + t.s + t.x;
eq('late: on the cash tax, not the whole tax', tot(comp(w, 'output', 'late3bInterest').value), on4000);
eq('late: says the cash ledger is not pulled', /not pulled/.test(comp(w, 'output', 'late3bInterest').notes[0] ?? ''), true);
eq('late: in the payable', tot(w.payables.totals.balance), on4000);
eq('late: in Annexure-3', tot(w.ann3.autoInterest), on4000);
eq('late: in GSTR-9C 11H', tot(w.gstr9c.t11.rows.H), on4000);
eq('filed on time: none', run({ interestSrc: src(year()) }).payables.output.components.some((c) => /Interest/.test(c.key)), false);
eq('filed by the extended day: none', !!comp(run({ interestSrc: src(year({ '09/2025': { filedOn: '2025-10-25', outTax: T(900), cashPaid: 900 } })) }), 'output', 'late3bInterest'), false);
w = run({ interestSrc: src(lateMay({ outTax: T(100), rcm: T(0, 300), cashPaid: 1100 })) });
eq('late: RCM cash on its own head first', comp(w, 'output', 'late3bInterest').lines[0].base.c, 300);
// Cash ledger: what lay there from the due date is out.
const cash = (rows) => rows.map(([date, debit, amount, balance, month, text = '']) => ({ date, debit, amount, balance, month, text, pulledAt: '2025-08-01T00:00:00Z' }));
const led = cash([[null, null, 0, 500, '06/2025', 'Opening Balance'], ['2025-06-18', false, 1000, 1500, '06/2025'], [null, null, 0, 1500, '07/2025', 'Opening Balance'],
  ['2025-07-10', false, 2600, 4100, '07/2025'], ['2025-07-10', true, 4100, 0, '07/2025']]);
w = run({ interestSrc: src(lateMay(), { cash: led }) });
eq('late: 1,500 lay in the cash ledger', tot(comp(w, 'output', 'late3bInterest').lines[0].base), 2500);
eq('late: nothing left to say', comp(w, 'output', 'late3bInterest').notes.length, 0);
const dip = [...led.slice(0, 2), ...cash([['2025-06-25', true, 1300, 200, '06/2025'], [null, null, 0, 200, '07/2025', 'Opening Balance'], ['2025-07-10', false, 3900, 4100, '07/2025']])];
eq('late: only the lowest balance counts', L.cashHeldFrom(dip, '2025-06-20', '2025-07-10').balance, 200);
eq('a deposit after the due date is no relief', L.cashHeldFrom(cash([[null, null, 0, 0, '06/2025', 'Opening Balance'], ['2025-06-21', false, 5000, 5000, '06/2025'], [null, null, 0, 5000, '07/2025', 'Opening Balance']]), '2025-06-20', '2025-07-10').balance, 0);
eq('a month not pulled: not known', L.cashHeldFrom(led.filter((r) => r.month === '06/2025'), '2025-06-20', '2025-07-10').ok, false);
// Interest already paid in the next GSTR-3B.
const paidInJune = (v) => { const y = lateMay(); Object.assign(y.find((r) => r.period === '06/2025'), { interestPaid: T(0, v), cashPaid: 2 * v }); return y; };
eq('late: paid in the next GSTR-3B, nothing due', !!comp(run({ interestSrc: src(paidInJune(on4000 / 2)) }), 'output', 'late3bInterest'), false);
eq('late: the portal\'s rupee rounding is not due', !!comp(run({ interestSrc: src(paidInJune(18)) }), 'output', 'late3bInterest'), false);
eq('late: paid short, the rest is due', tot(comp(run({ interestSrc: src(paidInJune(5)) }), 'output', 'late3bInterest').value), on4000 - 10);
// March late, April not pulled: cannot be told.
w = run({ interestSrc: src(year({ '03/2026': { filedOn: '2026-05-20', outTax: T(10000), cashPaid: 10000 } }).filter((r) => r.period !== '04/2026')) });
eq('March late, April not pulled: waits', !!comp(w, 'output', 'late3bInterest'), false);
eq('March late: says which return', /Apr 2026/.test(w.payables.notCarried.find((n) => n.key === 'late3bInterest')?.label ?? ''), true);
eq('March late: asks the pull', w.payables.autoInterest.missing.returns.join(), '04/2026');

// 2. Output tax of the books not in the month's GSTR-3B: whole tax.
const books = (by) => (d) => Object.entries(by).forEach(([m, [b, p]]) => {
  d.duties_output.months[m].sales = { i: 0, c: b, s: null, x: 0 };
  d.portal.months[m].outTax = T(0, p);
});
w = run({ interestSrc: src(year({ '07/2025': { filedOn: '2025-08-18' } })) }, books({ apr: [1000, 800], may: [500, 500], jul: [600, 800] }));
eq('paid in a later GSTR-3B: to its filing', comp(w, 'output', 'outInterest').value.c, int(200, '2025-05-20', '2025-08-18'));
eq('whole tax, cash ledger or not', comp(run({ interestSrc: src(year({ '07/2025': { filedOn: '2025-08-18' } }), { cash: led }) }, books({ apr: [1000, 800], may: [500, 500], jul: [600, 800] })), 'output', 'outInterest').value.c, int(200, '2025-05-20', '2025-08-18'));
const unpaid = (d) => { books({ apr: [1000, 400], may: [500, 500] })(d); d.annexures.a3RcmToPay = T(0); d.annexures.a3Other = [{ id: 'x', description: 'Tax of April not paid', side: 'output', ...T(0, 600) }]; };
w = run({ interestSrc: src(year()) }, unpaid);
eq('still payable: to the interest date', comp(w, 'output', 'outInterest').value.c, int(600, '2025-05-20', TO));
const drc = { side: 'output', method: 'drc03', tax: T(0, 600), reference: 'AD240326000001A', docDate: '2026-03-31' };
w = run({ interestSrc: src(year()), setOffs: [drc] }, unpaid);
eq('paid by DRC-03: to the day it was paid', comp(w, 'output', 'outInterest').value.c, int(600, '2025-05-20', '2026-03-31'));
eq('the interest is left to pay', w.payables.output.balance.c, int(600, '2025-05-20', '2026-03-31'));
w = run({ interestSrc: src(year()) }, (d) => { d.annexures.a3Other = [{ id: 'x', description: 'Tax', side: 'output', ...T(0, 900) }]; });
eq('month not known: from the March return', comp(w, 'output', 'outInterest').value.c, int(900, '2026-04-21', TO));
w = run({ interestSrc: src(year()) }, (d) => { d.annexures.a3Other = [{ id: 'x', description: 'Interest on late payment', side: 'output', ...T(0, 900) }]; });
eq('no interest on interest', !!comp(w, 'output', 'outInterest'), false);

// 3. Excess ITC: only when the credit ledger fell below it.
const claim = (d) => { d.duties_input.months.may.purchase = { ...T(0, 1000), s: null }; Object.assign(d.portal.months.may, { itc4aTotal: T(0, 1300), itc4a5: T(0, 1300), itcExclRcm: T(0, 1300) }); d.annexures.a3ExcessItc = T(0, 300); };
const ent = (date, debit, per, a, b) => ({ date, month: P('jun'), debit, amount: a * 2, balance: b * 2, pulledAt: '2026-12-31T00:00:00Z',
  text: ` 2 ${date} XX ${per} ${debit ? 'Other than reverse charge Debit' : 'ITC accrued through - Inputs Credit'} 0.00 ${a}.00 ${a}.00 0.00 ${a * 2}.00 0.00 ${b}.00 ${b}.00 0.00 ${b * 2}.00 ` });
const creditOf = (low) => [ent('2025-06-20', false, 'May-25', 1300, 5300), ent('2025-06-20', true, 'May-25', 1000, 4300), ent('2025-08-20', true, 'Jul-25', 4300 - low, low), ent('2026-11-20', false, 'Oct-26', 9000, 9000 + low)];
w = run({ interestSrc: src(year()) }, claim);
eq('ITC, ledger not pulled: not added', !!comp(w, 'input', 'itcInterest'), false);
eq('ITC, ledger not pulled: the most it can be is shown', w.payables.notCarried.find((n) => n.key === 'itcInterest').value.c, int(300, '2025-06-20', TO));
eq('ITC, ledger not pulled: which months', w.payables.autoInterest.missing.credit[0], '06/2025');
w = run({ interestSrc: src(year(), { credit: creditOf(300) }) }, claim);
eq('ITC never used: no interest', !!comp(w, 'input', 'itcInterest') || w.payables.notCarried.some((n) => n.key === 'itcInterest'), false);
w = run({ interestSrc: src(year(), { credit: creditOf(100) }) }, claim);
eq('ITC used in part: on that part, from that day', comp(w, 'input', 'itcInterest').value.c, int(200, '2025-08-20', TO));
eq('ITC used in part: in 16E', w.gstr9c.t16.rows.E, 2 * int(200, '2025-08-20', TO));
w = run({ interestSrc: src(year(), { credit: [creditOf(0)[0], creditOf(0)[2]] }) }, claim);
eq('a gap in the ledger: not used', /gap/.test(w.payables.autoInterest.creditWhy ?? ''), true);

// 4. A person's word stands.
const ov = (line, action, amount = null) => ({ interestOverrides: { [line]: { line, action, amount, reason: 'as agreed with the client', computed: T(0), byName: 'A', at: '2026-12-31T00:00:00Z' } } });
w = run({ interestSrc: src(lateMay()), ...ov('late3bInterest', 'exclude') });
eq('left out: nothing due', tot(w.payables.totals.balance), 0);
eq('left out: what it would be is kept', tot(comp(w, 'output', 'late3bInterest').computed), on4000);
w = run({ interestSrc: src(lateMay()), ...ov('late3bInterest', 'amend', T(0, 7)) });
eq('amended: the typed amount counts', tot(w.payables.totals.balance), 14);
w = run({ interestSrc: src(year()), ...ov('itcInterest', 'amend', T(0, 9)) }, claim);
eq('amended on a line that waits for a pull', comp(w, 'input', 'itcInterest').value.c, 9);

// 5. Locked before: shown, not added.
w = run({ interestSrc: src(lateMay()), interestAutoLegacy: true });
eq('locked before: payable unchanged', tot(w.payables.totals.payable), 0);
eq('locked before: shown beside it', tot(w.payables.notCarried.find((n) => n.why === 'locked').value), on4000);
// 6. Sources not read: nothing changes.
eq('not read: none', run({}, unpaid).payables.output.components.some((c) => /Interest/.test(c.key)), false);
if (bad) { console.log(`${bad} failed`); process.exit(1); }
console.log('all good');
