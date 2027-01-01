// The GSTR-9 / 9C draft from Tally (docs/GSTR9_9C_WORKINGS.md §85), on made-up books that must tie to the rupee.
// node scripts/verify-annual-draft.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const js = buildSync({ stdin: { contents: "export * from '@/lib/gstr9/books/draft'; export * from '@/lib/gstr9/books/apply'; export * from '@/lib/gstr9/books/split'; export * from '@/lib/gstr9/books/classify'; export * from '@/lib/gstr9/books/auditedPaper'; export { emptyDocs } from '@/lib/gstr9/defaults';", resolveDir: root, loader: 'ts' }, bundle: true, format: 'esm', write: false, alias: { '@': path.join(root, 'src') } }).outputFiles[0].text;
const D = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

let bad = 0;
const ok = (c, m, got) => { if (!c) { bad++; console.error(`FAIL ${m}`, got === undefined ? '' : JSON.stringify(got)?.slice(0, 600)); } };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m, { got: a, want: b });

const G = { sales: ['Sales Accounts'], buy: ['Purchase Accounts'], exp: ['Indirect Expenses'], inc: ['Indirect Incomes'], fa: ['Fixed Assets'], tax: ['Current Liabilities', 'Duties & Taxes'], dr: ['Current Assets', 'Sundry Debtors'], cr: ['Current Liabilities', 'Sundry Creditors'], bank: ['Current Assets', 'Bank Accounts'], own: ['House Group'], cur: ['Current Assets'] };
const LED = [['Sales 18%', G.sales], ['Sales Spares', G.sales], ['Job Work', G.inc], ['Interest on FD', G.inc], ['Discount Received', G.inc], ['Round Off', G.exp], ['Purchase Steel', G.buy], ['Car Repairs', G.exp], ['Freight Inward', G.exp], ['Legal Fees', G.exp],
  ['Telephone', G.exp], ['Interest on GST', G.exp], ['Lathe', G.fa], ['CGST', G.tax, 'CGST'], ['SGST', G.tax, 'SGST/UTGST'], ['IGST', G.tax, 'IGST'], ['RCM Payable CGST', G.tax], ['RCM Payable SGST', G.tax], ['RCM Input CGST', G.tax], ['RCM Input SGST', G.tax],
  ['ITC Suspense CGST', G.cur], ['ITC Suspense SGST', G.cur], ['Electronic Cash Ledger', G.cur], ['TDS Payable', G.tax], ['Customer A', G.dr], ['Customer B', G.dr], ['Supplier S', G.cr], ['Customs House', G.cr], ['HDFC Bank', G.bank], ['House Income', G.own]];
const B2B = '27AAAAA0000A1Z5';
let no = 0;
const v = (d, b, e, o = {}) => { const s = e.reduce((a, [, x]) => a + x, 0); if (Math.abs(s) > 0.005) throw new Error(`test entry does not balance: ${JSON.stringify(e)}`); return { g: `g${++no}`, d, t: o.t ?? b, b, n: String(no), p: o.p ?? '', pg: o.pg ?? '', x: o.x ?? '', e }; };
const book = [
  // April: two B2B sales, a B2C one, a sale over two ledgers at one rate
  v('2025-04-03', 'Sales', [['Customer A', 1180], ['Sales 18%', -1000], ['CGST', -90], ['SGST', -90]], { p: 'Customer A', pg: B2B }),
  v('2025-04-04', 'Sales', [['Customer B', 1180], ['Sales 18%', -1000], ['CGST', -90], ['SGST', -90]], { p: 'Customer B' }),
  v('2025-04-09', 'Sales', [['Customer A', 1180], ['Sales 18%', -600], ['Job Work', -400], ['IGST', -180]], { p: 'Customer A', pg: B2B }),
  // spares at 12% alone, then with 18% goods: the year's own single entries say which bore what
  v('2025-05-02', 'Sales', [['Customer A', 1120], ['Sales Spares', -1000], ['CGST', -60], ['SGST', -60]], { p: 'Customer A', pg: B2B }),
  v('2025-05-03', 'Sales', [['Customer A', 2300], ['Sales 18%', -1000], ['Sales Spares', -1000], ['CGST', -150], ['SGST', -150]], { p: 'Customer A', pg: B2B }),
  // a credit note, with a rounding
  v('2025-06-10', 'Credit Note', [['Customer A', -118], ['Sales 18%', 100.4], ['Round Off', -0.4], ['CGST', 9], ['SGST', 9]], { p: 'Customer A', pg: B2B }),
  // purchases: goods, an expense, a machine, one with an untaxed line beside it
  v('2025-04-15', 'Purchase', [['Purchase Steel', 5000], ['CGST', 450], ['SGST', 450], ['Supplier S', -5900]], { p: 'Supplier S' }),
  v('2025-07-15', 'Purchase', [['Car Repairs', 1000], ['CGST', 90], ['SGST', 90], ['TDS Payable', -20], ['Supplier S', -1160]], { p: 'Supplier S' }),
  v('2025-08-15', 'Journal', [['Lathe', 10000], ['IGST', 1800], ['Supplier S', -11800]], { p: 'Supplier S' }),
  v('2025-08-16', 'Purchase', [['Purchase Steel', 2000], ['Telephone', 777], ['CGST', 180], ['SGST', 180], ['Supplier S', -3137]], { p: 'Supplier S' }),
  v('2025-08-20', 'Debit Note', [['Supplier S', 590], ['Purchase Steel', -500], ['CGST', -45], ['SGST', -45]], { p: 'Supplier S' }),
  // ITC to suspense and back
  v('2025-09-30', 'Journal', [['ITC Suspense CGST', 45], ['ITC Suspense SGST', 45], ['CGST', -45], ['SGST', -45]]),
  v('2025-10-31', 'Journal', [['ITC Suspense CGST', -60], ['ITC Suspense SGST', -60], ['CGST', 60], ['SGST', 60]]),
  // reverse charge: booked with its expense, and in a journal that only names it
  v('2025-09-05', 'Journal', [['Freight Inward', 2000], ['Supplier S', -2000], ['RCM Input CGST', 50], ['RCM Input SGST', 50], ['RCM Payable CGST', -50], ['RCM Payable SGST', -50]]),
  v('2025-09-06', 'Journal', [['CGST', 90], ['SGST', 90], ['RCM Payable CGST', -90], ['RCM Payable SGST', -90]], { x: 'RCM on advocate fees @ 18%' }),
  v('2025-11-06', 'Journal', [['RCM Input CGST', 7], ['RCM Input SGST', 7], ['RCM Payable CGST', -7], ['RCM Payable SGST', -7]], { x: 'rcm entry' }),
  v('2025-10-20', 'Payment', [['RCM Payable CGST', 140], ['RCM Payable SGST', 140], ['HDFC Bank', -280]]),
  // no GST: advocate's bill, interest received
  v('2025-12-01', 'Payment', [['Legal Fees', 3000], ['HDFC Bank', -3000]], { x: 'advocate bill' }),
  v('2026-03-31', 'Receipt', [['HDFC Bank', 900], ['Interest on FD', -900]]),
  // tax paid, with interest; a bill of entry; an advance
  v('2025-05-20', 'Payment', [['CGST', 100], ['SGST', 100], ['Interest on GST', 7], ['HDFC Bank', -207]]),
  v('2025-06-20', 'Journal', [['CGST', 20], ['SGST', 20], ['Electronic Cash Ledger', -40]]),
  v('2025-12-10', 'Journal', [['IGST', 360], ['Customs House', -360]], { x: 'BOE 123' }),
  // the same total two ways: 1000 or 1000 of three at 18%. Not provable.
  v('2026-01-05', 'Purchase', [['Telephone', 1000], ['Legal Fees', 1000], ['CGST', 90], ['SGST', 90], ['Supplier S', -2180]], { p: 'Supplier S' }),
  v('2026-02-02', 'Journal', [['Customer B', 50], ['House Income', -50]]),
  // capital good sold
  v('2026-02-10', 'Journal', [['Customer A', 1180], ['Lathe', -1000], ['CGST', -90], ['SGST', -90]], { p: 'Customer A' }),
];
const ledgers = LED.map(([name, p, dutyHead]) => {
  const debits = Array(12).fill(0); const credits = Array(12).fill(0);
  for (const e of book) for (const [l, a] of e.e) if (l === name) { const i = (Number(e.d.slice(5, 7)) + 8) % 12; if (a > 0) debits[i] += a; else credits[i] -= a; }
  return { name, path: p, opening: 0, closing: 0, diff: 0, debits, credits, gstin: null, dutyHead: dutyHead ?? null };
});
const names = ledgers.map((l) => l.name);
const make = (a = {}) => D.buildDraft('2025-26', ledgers, book, a);
const d = make();
const tax = (r) => r.igst + r.cgst + (r.sgst ?? r.cgst) + r.cess;
const tot = (t) => t.i + t.c + (t.s ?? t.c) + t.x;
const row = (list, l, f = () => true) => list.filter((r) => r.ledger === l && f(r));
const q = (x, k) => x.questions.find((y) => y.key === k);
const near = (a, b) => Math.abs(a - b) < 0.011;

// Sales
eq(row(d.partA, 'Sales 18%').map((r) => [r.category, r.supplyType, r.rate, r.taxable, tax(r)]).sort(), [['b2b', 'inter', 18, 600, 108], ['b2b', 'intra', 18, -100.4, -18], ['b2b', 'intra', 18, 2000, 360], ['b2c', 'intra', 18, 1000, 180]].sort(), 'sales ledger by kind of customer, place and credit note');
eq(row(d.partA, 'Sales Spares').map((r) => [r.rate, r.taxable, tax(r)]), [[12, 2000, 240]], 'a mixed entry read by the rates the year proves');
eq(d.partB, [], 'untaxed income waits for its nature');
ok(q(d, 'nature|Interest on FD')?.hint === 'exempt' && q(d, 'nature|Interest on FD').amount === 900, 'interest is asked', q(d, 'nature|Interest on FD'));
ok(!q(d, 'nature|Sales 18%'), 'a wholly taxed ledger is not asked');
// Every rupee of output tax is either in a row, or told.
const outTax = Object.values(d.dto).reduce((a, m) => a + tot(m.sales) - tot(m.creditNote), 0);
ok(near(outTax, d.partA.reduce((a, r) => a + tax(r), 0) + q(d, 'sold|Lathe').amount), 'output tax ties to the rows and the asset sold', outTax);
eq([tot(d.dto.jun.creditNote), tot(d.dto.jun.sales)], [18, 0], 'credit note in its own column');
// Purchases
eq(row(d.purchases, 'Purchase Steel').map((r) => [r.rate, r.taxable, tax(r)]).sort(), [[18, -500, -90], [18, 7000, 1260]].sort(), 'an untaxed line beside goods does not disturb their rate');
eq(row(d.purchases, 'Lathe').map((r) => [r.section, r.supplyType, r.taxable, r.igst]), [['capital_goods', 'inter', 10000, 1800]], 'capital goods');
eq(row(d.purchases, 'Legal Fees'), [], 'what cannot be proved is in no row');
ok(d.questions.some((x) => x.kind === 'person' && x.key.startsWith('split|Purchases') && x.amount === 180), 'and is named');
const inTax = Object.values(d.dti).reduce((a, m) => a + tot(m.purchase) - tot(m.debitNote), 0);
ok(near(inTax, d.purchases.reduce((a, r) => a + tax(r), 0) + 180), 'input tax ties to the rows and the undecided entry', inTax);
eq([tot(d.dti.sep.suspRev), tot(d.dti.oct.suspReclaim), tot(d.dti.sep.purchase)], [90, 120, 0], 'suspense, and reverse charge ITC outside it');
ok(q(d, 'lastyear')?.amount === 30, 'more reclaimed than reversed is pointed out');
ok(q(d, 'blocked|Car Repairs') && q(d, 'head|Car Repairs')?.hint === 'conveyance' && !q(d, 'head|Purchase Steel'), 'car repairs asked for s.17(5) and its head');
eq([tot(d.dto.may.sales), tot(d.dti.may.purchase), tot(d.dti.jun.purchase)], [420, 0, 0], 'a tax payment is no sale and no purchase');
// Reverse charge
const rc = (x, n) => x.rcm.filter((c) => c.name === n);
eq(rc(d, 'Freight Inward').map((c) => [c.rate, c.months.sep.taxable, c.months.sep.c]), [[5, 2000, 50]], 'reverse charge with its expense');
eq(rc(d, 'Legal services (advocate)').map((c) => [c.rate, c.months.sep.taxable]), [[18, 1000]], 'reverse charge named in the narration');
ok(q(d, 'rcm_rate|RCM, expense not named in Tally')?.amount === 14, 'a rate nobody wrote is asked');
ok(q(d, 'rcm_due|Legal Fees')?.amount === 3000 && /elsewhere/.test(q(d, 'rcm_due|Legal Fees').why), 'an advocate’s bill without reverse charge is asked');
// The rest
ok(q(d, 'orphan|Customs House')?.amount === 360, 'a bill of entry is asked');
ok(q(d, 'strange|House Income'), 'a group outside Tally’s own is told');
ok(q(d, 'audited|2025-26')?.answer === null && d.audited === null, 'the audited income is never taken from Tally');

// Answers
const ans = { 'nature|Interest on FD': 'exempt', 'orphan|Customs House': 'in', 'rcm_due|Legal Fees': 'intra|18', 'rcm_rate|RCM, expense not named in Tally': '18', 'blocked|Car Repairs': 'blocked', 'head|Car Repairs': 'repair_maintenance', 'audited|2025-26': '8000' };
const e = make(ans);
eq(e.partB.map((r) => [r.ledger, r.nature, r.amount]), [['Interest on FD', 'exempt', 900]], 'nature answered');
ok(tot(e.dti.dec.purchase) === 360, 'bill of entry in the input');
eq(rc(e, 'Legal Fees').map((c) => [c.months.dec.taxable, c.itcTable]), [[3000, 'none']], 'reverse charge due, its ITC not taken');
ok(rc(e, 'RCM, expense not named in Tally')[0]?.months.nov.taxable === 77.78 && q(e, 'rcm_rate|RCM, expense not named in Tally')?.answer === '18', 'rate answered, and still shown');
ok(row(e.purchases, 'Car Repairs')[0].use === 't3' && row(e.purchases, 'Car Repairs')[0].head === 'repair_maintenance', 'blocked and its head');
ok(e.audited === 8000 && D.openQuestions(e).length < D.openQuestions(d).length, 'audited income typed');
eq(make(ans), e, 'the same books give the same draft');

// Writing it
const blank = D.emptyDocs();
const one = D.applyDraft(blank, e, D.nothingWritten(), names);
eq([one.docs.sales.partA.length, one.kept.length], [e.partA.length, 0], 'a blank working is filled whole');
const round = JSON.parse(JSON.stringify(one));
const again = D.applyDraft(round.docs, e, round.written, names);
eq(again.docs, round.docs, 'a second run changes nothing');
eq(D.applyDraft(round.docs, null, round.written, names).docs, { sales: blank.sales, purchases: blank.purchases, duties_output: blank.duties_output, duties_input: blank.duties_input, rcm: blank.rcm }, 'one undo leaves the working as it was');
// A later answer moves only the draft's own figures.
const first = D.applyDraft(blank, d, D.nothingWritten(), names);
eq(D.applyDraft(first.docs, e, first.written, names).docs.sales.partB.length, 1, 'an answer fills its row');
// A person's figure stays, with Tally's beside it, through a run and an undo.
const mine = JSON.parse(JSON.stringify(one.docs));
mine.duties_output.months.apr.sales = { i: 180, c: 200, s: null, x: 0 };
mine.sales.partA.find((r) => r.ledger === 'Sales Spares').taxable = 1999;
const gone = mine.purchases.rows.findIndex((r) => r.ledger === 'Lathe'); mine.purchases.rows.splice(gone, 1);
const third = D.applyDraft(mine, e, round.written, names);
ok(third.docs.duties_output.months.apr.sales.c === 200 && third.docs.sales.partA.find((r) => r.ledger === 'Sales Spares').taxable === 1999 && !third.docs.purchases.rows.some((r) => r.ledger === 'Lathe'), 'typed over, and taken out, both stand');
eq(third.kept.map((k) => [k.place, k.typed, k.tally]), [['Sales Spares', 1999, 2000], ['Lathe (row taken out by a person)', 0, 10000], ['Apr, Sales', 580, 540]], 'with Tally’s figure beside them');
ok(!D.applyDraft(third.docs, e, third.written, names).docs.purchases.rows.some((r) => r.ledger === 'Lathe'), 'and still on the run after');
const undone = D.applyDraft(third.docs, null, third.written, names).docs;
ok(undone.sales.partA.length === 1 && undone.sales.partA[0].taxable === 1999 && undone.duties_output.months.apr.sales.c === 200 && undone.purchases.rows.length === 0, 'undo leaves the person’s figures');
// A working typed by totals never gets the ledgers added beside them.
const typed = D.emptyDocs();
typed.sales.partA = [{ id: 'x', ledger: 'Sales as per P&L', category: 'b2b', supplyType: 'intra', rate: 18, taxable: 9000, igst: 0, cgst: 810, sgst: null, cess: 0 }];
const t2 = D.applyDraft(typed, e, D.nothingWritten(), names);
ok(t2.docs.sales.partA.length === 1 && t2.docs.sales.partB.length === 1 && t2.kept.some((k) => k.place === 'Total of this list'), 'a list typed by totals is left alone', t2.kept);
// The test: the draft against itself differs nowhere, against a changed working exactly there.
eq(D.compareDraft(one.docs, e).differs, [], 'a working made from the draft compares clean');
eq(D.compareDraft(mine, e).differs.map((k) => k.place), ['Sales Spares', 'Lathe', 'Apr, Sales'], 'each change is found');

// Names
const kd = (name, p, h) => D.ledgerKind({ name, path: p, dutyHead: h ?? null });
ok(kd('Process Charges', G.exp).k === 'expense' && kd('CGST not available', G.exp).k === 'expense' && kd('GST Payable', G.tax).k === 'gst' && kd('CGST Traders', G.cr).k === 'other', 'ledgers that only look like tax');
ok(D.ledgerKind({ name: 'Output SGST 9%', path: G.tax, dutyHead: null }).rate === 18 && kd('Input IGST 5%', G.tax).side === 'in', 'rate and side from the name');

// the audited total, as papers print it
const P = (text) => D.auditedFrom('P', [{ title: 'Page 2', kind: 'text', text }]).map((x) => [x.amount, x.unit]);
eq(P('III. Total Income (I + II) 24 12,34,567.50 11,00,000.00'), [[1234567.5, null]], 'the year’s own column');
eq(P('(₹ in lakhs)\nTotal revenue 24 1,234.56 999.00'), [[123456000, 'lakhs']], 'a paper in lakhs');
eq(P('Total income tax paid 50,000\nIncome total 5'), [], 'not every total');
eq(D.auditedFrom('P', [{ title: 'PL', kind: 'table', rows: [['Total income', null, 7654321, 1]] }]).map((x) => x.amount), [7654321], 'a sheet');

if (bad) { console.error(`${bad} failed`); process.exit(1); }
console.log('Annual draft from Tally: ok');
