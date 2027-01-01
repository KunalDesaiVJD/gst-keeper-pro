// What last year's GSTR-9 / 9C brings into this year's working, and the freeze (docs/GSTR9_9C_WORKINGS.md §90).
// Made-up figures only. Run: node scripts/verify-annual-last-year.mjs
import { buildSync } from 'esbuild';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = mkdtempSync(join(tmpdir(), 'annual-ly-'));
const load = async (f) => {
  const out = join(dir, f + '.mjs');
  writeFileSync(out, buildSync({ entryPoints: [`src/lib/gstr9/${f}.ts`], bundle: true, format: 'esm', platform: 'node', write: false, tsconfig: 'tsconfig.app.json', define: { 'import.meta.env': '{}' } }).outputFiles[0].text);
  return import(out);
};
const [L, D, C] = await Promise.all(['lastYear', 'defaults', 'filed9cPdf'].map(load));
let bad = 0;
const is = (n, a, b) => { const ok = JSON.stringify(a) === JSON.stringify(b); if (!ok) { bad += 1; console.log(`FAIL ${n}: ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`); } else console.log(`ok   ${n}`); };
const T = (i, c = 0, x = 0) => ({ i, c, s: c, x });
const Z = T(0);

// 1. The filed GSTR-9C from its PDF's lines.
const t5 = (over = {}) => {
  const v = { A: '10,000.00', C: '400.00', E: '50.00', H: '300.00', P: '9,950.00', Q: '9,950.00', R: '0.00', ...over };
  const label = (k) => (k === 'P' ? 'Annual turnover after adjustments (A+B+C+D-E+F-G-H-I+J-K-L+M+N+O)' : `Row ${k}`);
  return ['5\tReconciliation of Gross Turnover', ...'ABCDEFGHIJKLMNOPQR'.split('').map((k) => `${k}\t${label(k)}\t${v[k] ?? '0.00'}`)];
};
const pdf = (five, twelve, extra = []) => [['Form GSTR-9C', '1\tFinancial Year\t2024-25', '2\tGSTIN\t24AAAAA0000A1Z5', '3A\tARN\tAB240000000000X', ...extra, ...five, '12\tReconciliation of Net Input Tax Credit (ITC)', ...twelve].join('\n')];
const twelve = ['A\tITC availed as per audited\t900.00', 'B\tITC booked in earlier\t0.00', 'C\tITC booked in current\t120.00', 'D\tITC availed as per books\t780.00', 'E\tITC claimed in Annual Return\t780.00', 'F\tUn-reconciled ITC\t0.00'];
const nine = C.readFiled9c(pdf(t5(), twelve));
const proven = C.readFiled9c(pdf(t5({ P: '10,050.00', Q: '10,050.00' }), twelve));
is('year, GSTIN and ARN are read', [proven.financialYear, proven.gstin, proven.arn], ['2024-25', '24AAAAA0000A1Z5', 'AB240000000000X']);
is('a Table 5 that does not add up gives no figure', [nine.proven5, L.figuresOf9c(nine).C], [false, undefined]);
is('one that adds up does', [proven.proven5, L.figuresOf9c(proven).C, L.figuresOf9c(proven).H, L.figuresOf9c(proven).B], [true, 400, 300, 0]);
is('12C', L.figuresOf9c(proven).c12C, 120);
is('a DRAFT is refused', /DRAFT/.test(C.readFiled9c(pdf(t5({ P: '10,050.00', Q: '10,050.00' }), twelve, ['DRAFT'])).refused ?? ''), true);

// 2. What is filled, asked, kept.
const base = (over = {}) => ({
  financialYear: '2025-26', docs: D.emptyDocs(), no9c: false, noItcBuilder: false, isBuilder: false, builderCarries: false,
  claimedToNov: T(5000, 5000), monthsMissing: false, reclaimed: 0,
  g9: { figures: { c8: T(10), c10: Z, c11: Z, c12: T(0, 5), c13: T(100, 50), t14: T(7) }, arn: 'AB1' }, g9Why: 'not pulled',
  c9: { figures: { B: 0, C: 400, E: 50, H: 300, O: 0, c12C: 120 }, arn: 'AB2' }, c9Why: 'no 9C', working: null, rows: [], ...over,
});
const run = (over) => Object.fromEntries(L.lastYearItems(base(over)).map((i) => [i.key, i]));
const st = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.state]));
const a = run();
is('blank cells take last year\'s figure', st(a), { 'a4.c8': 'fill', 'a4.c10': 'nil', 'a4.c11': 'nil', 'a4.c12': 'fill', 'a4.c13': 'fill', lye: 'fill', t14: 'fill', '5B': 'fill', '5I': 'fill', advOpen: 'off', unbOpen: 'off' });
is('5B is last year\'s 5H, 5I its 5C', [a['5B'].last, a['5I'].last], [300, 400]);
is('6A1 is Table 13', a.lye.last, T(100, 50));
is('the source is named', [a.lye.source, a['5B'].source, a['5B'].arn], ['filed', 'filed_pdf', 'AB2']);
is('more than the GSTR-3Bs claimed by November: asked', [run({ claimedToNov: T(90, 50) }).lye.state, run({ claimedToNov: null }).lye.state], ['ask', 'ask']);
is('a GSTR-3B missing is said so, not called unclaimed', /not pulled/.test(run({ claimedToNov: T(90, 50), monthsMissing: true }).lye.why), true);
is('a re-claim is kept apart from 6A1', /6H/.test(run({ reclaimed: 12 }).lye.why), true);
is('no-ITC builder: no last year\'s ITC', run({ noItcBuilder: true }).lye.state, 'off');
is('GSTR-9 without 9C: ITC filled, 5B and 5I not', [run({ c9: null }).lye.state, run({ c9: null })['5B'].state, run({ c9: null })['5B'].why], ['fill', 'none', 'no 9C']);
is('9C not enabled', run({ no9c: true })['5I'].state, 'off');
is('5C and 5H nil, an amount in 5O: asked', [run({ c9: { figures: { C: 0, H: 0, O: 90 }, arn: null } })['5I'].state], ['ask']);
const typed = D.emptyDocs(); typed.gstr9c.t5.I = 999; typed.gstr9c.t5.B = 300.4;
is('a typed figure that differs is kept', [run({ docs: typed })['5I'].state, run({ docs: typed })['5I'].here], ['differs', 999]);
is('one within a rupee is brought in', run({ docs: typed })['5B'].state, 'fill');
is('our own locked working stands in, marked so', [run({ g9: null, working: { c13: T(3) } })['a4.c13'].source, run({ g9: null, working: { c13: T(3) } })['a4.c13'].state], ['working', 'fill']);
is('the filed 9C and our working disagree: asked', run({ working: { C: 410, H: 300, O: 0 } })['5I'].state, 'ask');
is('nothing held', [run({ g9: null })['a4.c13'].state, run({ g9: null })['a4.c13'].why], ['none', 'not pulled']);
const b = D.emptyDocs(); b.gstr9c.builderAdv = { ...(b.gstr9c.builderAdv ?? {}), openingAdvance: 0, openingUnbilled: 0 };
is('builder, first year of the chain', [run({ docs: b, isBuilder: true }).advOpen.state, run({ docs: b, isBuilder: true }).unbOpen.last, run({ docs: b, isBuilder: true })['5I'].state], ['fill', 300, 'off']);
is('builder, a later year carries by itself', run({ docs: b, isBuilder: true, builderCarries: true }).advOpen.state, 'off');

// 3. Once filled: frozen.
const row = { key: '5I', value: 400, source: 'filed_pdf', arn: 'AB2', filledAt: '', filledBy: 'A', changed: null };
const d = D.emptyDocs();
const filled = L.putValue(d.gstr9c, '5I', 400);
is('the figure goes in its place', [filled.t5.I, d.gstr9c.t5.I], [400, 0]);
is('filled', run({ docs: { ...d, gstr9c: filled }, rows: [row] })['5I'].state, 'filled');
is('another figure in a frozen place is refused', L.frozenClash([row], 'gstr9c', filled, L.putValue(filled, '5I', 401)), ['5I']);
is('the rest of the sheet is open', L.frozenClash([row], 'gstr9c', filled, { ...filled, t5: { ...filled.t5, D: 5 } }), []);
const over = { ...row, changed: { value: 450, reason: 'The 9C was wrong', by: 'FA', at: '' } };
is('the figure changed by duty is the one that stands', [L.frozenClash([over], 'gstr9c', filled, L.putValue(filled, '5I', 450)), run({ rows: [over] })['5I'].state], [[], 'changed']);
const tax = { ...row, key: 'a4.c13', value: T(1, 2) };
is('a State tax left blank is the Central one', L.frozenClash([tax], 'annexures', d.annexures, { ...d.annexures, a4: { ...d.annexures.a4, c13: { i: 1, c: 2, s: null, x: 0 } } }), []);
const mine = { ...row, source: 'working', value: 380 };
is('the filed return replaces what our working gave', run({ docs: { ...d, gstr9c: L.putValue(d.gstr9c, '5I', 380) }, rows: [mine] })['5I'].state, 'fill');

// 4. Pointers only.
const ids = (o) => L.lastYearPointers({ g9Summary: null, g9: null, c9: null, t12B: 120, no9c: false, drc03Tax: 0, lastFy: '2024-25', ...o }).map((p) => p.id);
is('nothing to say', ids({}), []);
is('Tables 10 and 11 are pointed at, never filled', ids({ g9: { c10: T(5), c11: Z } }), ['t10']);
is('12C against 12B, and 5E', [ids({ c9: proven }), ids({ c9: proven, t12B: 0 })], [['5e'], ['12c', '5e']]);

// 5. The places are the database's own, and every one is frozen on its screen.
const sql = readFileSync('supabase/migrations/20270104100000_annual_last_year.sql', 'utf8');
is('the same places in the database', /place\s+text NOT NULL CHECK \(place IN \(([^)]+)\)/.exec(sql)[1].split(',').map((s) => s.trim().replace(/'/g, '')), L.LAST_YEAR_KEYS);
is('the same paths', L.LAST_YEAR_KEYS.filter((k) => !k.startsWith('a4.') && !new RegExp(`'${k}' THEN ARRAY\\['${L.PLACES[k].path.join("', '")}'\\]`).test(sql)), []);
const src = (f) => readFileSync(`src/components/gstr9/${f}`, 'utf8');
is('the screens lock them', [/frozen\('lye'\)/.test(src('duties/InputTab.tsx')), /frozen\('t14'\)/.test(src('steps/NoticeStep.tsx')), /frozen\(`5\$\{k\}`\)/.test(src('gstr9c/TurnoverPart.tsx')), /frozen\('advOpen'\)/.test(src('sales/BuilderAdvances.tsx')), /frozen\('unbOpen'\)/.test(src('sales/BuilderAdvances.tsx')), /frozen\(`a4\.\$\{c\.key\}`/.test(src('annexures/Annexure4.tsx')), /frozenClash\(/.test(src('WorkspaceContext.tsx'))], Array(7).fill(true));

if (bad) { console.error(`${bad} check(s) failed`); process.exit(1); }
console.log('verify-annual-last-year: all passed');
