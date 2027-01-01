#!/usr/bin/env node
// Standing rule (the firm, 31 Dec 2026): whatever changes in Annual Return (GSTR-9 / 9C), in any tab, the export changes with it
// in the same piece of work (docs/GSTR9_9C_WORKINGS.md §65). A fictitious working with a figure or words of its own in EVERY
// field of every sheet is exported, and each must be found on a paper: a field added to a step and not to the papers fails here.
// Runs in npm run typecheck. `--out <dir>` also writes the sample Excel and PDF.
//
//   node scripts/verify-gstr9-export-complete.mjs [--out dir]
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outAt = process.argv.indexOf('--out');
const outDir = outAt > 0 ? process.argv[outAt + 1] : null;
const src = (f) => path.join(root, 'src/lib/gstr9', f);
const tmp = path.join(root, 'node_modules', '.cache', `gstr9-export-${process.pid}.mjs`);
mkdirSync(path.dirname(tmp), { recursive: true });
buildSync({
  stdin: {
    contents: [
      `export * as E from ${JSON.stringify(src('engine.ts'))};`, `export * as D from ${JSON.stringify(src('defaults.ts'))};`, `export * as P from ${JSON.stringify(src('export/papers.ts'))};`,
      `export * as M from ${JSON.stringify(src('export/model.ts'))};`, `export * as B from ${JSON.stringify(src('portalBridge.ts'))};`, `export * as H from ${JSON.stringify(src('help.ts'))};`,
      `export * as HC from ${JSON.stringify(src('helpCase.ts'))};`, `export * as I from ${JSON.stringify(src('itcCase.ts'))};`, `export * as SC from ${JSON.stringify(src('selfCheck.ts'))};`,
      `export * as F from ${JSON.stringify(path.join(root, 'src/components/gstr9/reco/figureSources.ts'))};`, `export * as ST from ${JSON.stringify(path.join(root, 'src/components/gstr9/overview/steps.ts'))};`,
      ...(outDir ? [`export { buildWorkbook } from ${JSON.stringify(src('exportWorkbook.ts'))};`, `export { buildWorkingPapersPdf } from ${JSON.stringify(src('exportPdf.ts'))};`] : []),
    ].join('\n'),
    resolveDir: root, loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: tmp, logLevel: 'error', packages: 'external',
  alias: { '@': path.join(root, 'src'), ...(outDir ? { jspdf: path.join(root, 'node_modules/jspdf/dist/jspdf.es.min.js') } : {}) }, define: { 'import.meta.env': '{"VITE_SUPABASE_URL":"http://localhost","VITE_SUPABASE_PUBLISHABLE_KEY":"x"}' },
});
const X = await import(tmp).finally(() => rmSync(tmp, { force: true }));

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `: ${JSON.stringify(got)?.slice(0, 9000)} (want ${JSON.stringify(want)?.slice(0, 300)})`}`);
};

// ─── The sample: a row of every kind, then a figure of its own in every number and words of its own in every text ───
const AT = '2026-12-01T10:00:00Z';
const V = () => ({ t: 0, i: 0, c: 0, s: 0, x: 0 });
const T = () => ({ i: 0, c: 0, s: 0, x: 0 });
const d = X.D.emptyDocs();
const M = Object.keys(d.portal.months);
const rate = { supplyType: 'intra', rate: 18, taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
d.sales.partA = [{ id: 'a1', ledger: '', category: 'b2b', ...rate }, { id: 'a2', ledger: '', category: 'b2c', ...rate }];
d.sales.partB = [{ id: 'b1', ledger: '', nature: 'exempt', amount: 0, r42: null, r42Value: 0 }, { id: 'b2', ledger: '', nature: 'non_gst', amount: 0 }];
d.sales.auditReportTotal = 0;
d.purchases.rows = ['purchase', 'expense', 'capital_goods'].map((section, i) => ({ id: `p${i}`, section, ledger: '', head: i ? null : 'purchases', ...rate }));
d.duties_output.months.apr.rateWise = { sales: [{ id: 'rw1', ...rate }] };
d.duties_output.adjustments = [{ id: 'ad1', month: 'apr', reason: '', i: 0, c: 0, s: 0, x: 0 }];
d.duties_input.adjustments = [{ id: 'ad2', month: 'apr', reason: '', i: 0, c: 0, s: 0, x: 0 }];
d.duties_input.buReversals = [{ id: 'bu1', month: 'apr', project: '', scope: 'full', buDate: '2025-04-10', reference: '', shownIn: '4B1', tax: T(), creditOf: 'both', thisYear: T(), note: '' }];
d.rcm.categories = [{ id: 'r1', name: '', rate: 5, supplyType: 'intra', itcTable: '6D', months: Object.fromEntries(M.map((m) => [m, { taxable: 0, i: 0, c: 0, s: 0, x: 0 }])) }];
M.forEach((m) => { d.portal.months[m].turnover = { taxable: 0, zero: 0, nilExempt: 0, nonGst: 0 }; d.portal.months[m].itc4dReclaim = T(); d.portal.monthMeta[m] = { source: 'extension', fetchedAt: AT, arn: `ARN-${m}`, filedDate: '2026-05-20', status: 'Filed' }; });
d.portal.gstr9Meta = { source: 'extension', fetchedAt: AT, arn: null, filedDate: null, status: null };
const g = d.gstr9;
g.t8NoImport = { i: 0, x: 0 };
Object.assign(g, { t6A1: T(), t6G: T(), t8C: T(), t8G: T(), t12: T() });
g.t7.s17_5 = T();
g.t7.otherExtra = [{ id: 'x1', description: '', i: 0, c: 0, s: 0, x: 0 }];
g.t9Payable = { igst: 0, cgst: 0, sgst: 0, cess: 0 };
g.r42 = { ...g.r42, enabled: true, note: '', final7C: null, over42: { t: T(), reason: '', computed: T(), by: '', at: AT }, over43: { t: T(), reason: '', computed: T(), by: '', at: AT } };
g.g1a = { t4: Object.fromEntries(['b2c', 'b2b', 'exp', 'sez', 'deemed', 'at', 'cr_nt', 'dr_nt'].map((k) => [k, V()])), t5: { zero_rtd: 0, sez: 0, exmt: 0, nil: 0, non_gst: 0, cr_nt: 0 }, note: '' };
g.prevFy = { t4: { b2c: V(), b2b: V() }, t5: { exmt: 0 }, note: '' };
g.addl = { t4: { b2c: V(), b2b: V() }, note: '' };
g.t17 = [{ id: 'h1', hsn: '997212', description: '', uqc: 'NA', qty: 0, concessional: false, ...rate, portal: { hsn: '997212', description: 'x', uqc: 'NA', qty: 0, concessional: false, ...rate } }];
g.t18 = [{ id: 'h2', hsn: '998311', description: '', uqc: 'NA', qty: 0, concessional: false, ...rate }];
g.writeOffs = { rows: [{ id: 'w1', ledger: '', source: 'typed', amount: 0, kind: 'creditor_written_back', treatment: 'drc03', rate: 18, inter: false, taxIncl: true, itc: T(), availedOn: null, settledOn: null, interest: T(), remark: '' }] };
d.annexures.a3RcmToPay = T(); d.annexures.a3ExcessItc = T();
d.annexures.a3Other = [{ id: 'o1', description: '', i: 0, c: 0, s: 0, x: 0 }];
const c9 = d.gstr9c;
Object.assign(c9, { t5A: 0, t5OCg: 0, t12A: T(), t12B: T(), t12C: T(), t7: { B: 0, C: 0, D: 0, D1: 0 } });
c9.builderAdv = { openingAdvance: 0, openingUnbilled: 0, receivedBefore: 0, salesBefore: 0, closingAdvance: 0, revenue: 0, closingUnbilled: 0, adjustments: [{ id: 'j1', row: 'J', label: '', amount: 0, reason: '' }, { id: 'j2', row: 'O', label: '', amount: 0, reason: '' }], tieOut: null };
Object.keys(c9.t9).forEach((k) => { c9.t9[k] = { t: 0, c: 0, s: 0, i: 0, x: 0 }; });
Object.keys(d.notice).forEach((k) => { d.notice[k] = T(); });
X.SC.SELF_CHECK_QUESTIONS.forEach((q) => { d.selfcheck.answers[q.key] = { answer: 'no', note: '', by: 'Preparer A', at: AT }; });

// Not figures of a working, or read through another figure (each with why). A new field is never added here to pass.
const SKIP = [
  [/^gstr9\.t14\.(igst|cgst|sgst|cess)\.payable$/, 'not typed since 31 Dec 2026: the paper prints Table 10 less Table 11 (docs §73, checked in verify-gstr9-table14.mjs)'],
  [/\.(rate|id|hsn|uqc)$/, 'rates and codes are checked by the rows they stand on'], [/^settings\./, 'the tolerance is printed in words on C5'],
  [/^portal\.monthMeta|^portal\.gstr9Meta/, 'pull stamps, checked below'], [/^gstr9c\.certification\./, 'not asked on any screen'], [/^gstr9c\.t5\.(A|Q)$/, 'typed elsewhere'],
  [/^gstr9c\.t(11|16)\./, 'before 24 Dec 2026 only: filled from Payables, t11Over / t16Over when typed over (§30)'],
  [/^selfcheck\.answers\..*\.(by|at|answer)$/, 'words'], [/\.portal\.description$/, 'the portal’s own copy'], [/^gstr9\.r42\.months\./, 'checked by the periods of C2A'],
  [/^annexures\.a3AlreadyPaid\./, 'not on any screen: replaced by the set-offs of Payables'], [/^gstr9\.t8G\.[cs]$/, 'IGST and cess only (IGST paid on import)'], [/^gstr9c\.partV\.[HIJKMNO]\.t$/, 'amounts of tax only'],
  [/^gstr9c\.t5\.[BCHIJO]$/, 'the builder’s roll-forward gives them; checked in the second working below'],
  [/^duties_input\.buReversals\./, 'Partial ITC builders only; checked in the third working below'],
  [/^gstr9\.t7\.(r42|r43)\./, 'replaced by the Rule 42 / 43 working when it is on'],
];
const skipped = (p) => SKIP.some(([re]) => re.test(p));
let n = 0;
const marks = [];
const fill = (o, at) => {
  Object.entries(o).forEach(([k, v]) => {
    const p = `${at}.${k}`;
    if (v && typeof v === 'object') { fill(v, p); return; }
    if (skipped(p)) return;
    // Odd steps, so that no two sums of a few of them fall on a third.
    if (v === 0) { n += 1; o[k] = Math.round((1000 + n * 17.13) * 100) / 100; marks.push([p, o[k]]); }
    else if (v === '') { n += 1; o[k] = `Words ${n} of ${k}`; marks.push([p, o[k]]); }
  });
};
Object.keys(d).filter((k) => k !== 'justifications').forEach((k) => fill(d[k], k));
// Table 10 above Table 11, so that Table 14 Paid is a typed figure (against a minus it is worked out, docs §73).
[d.gstr9.t10, d.gstr9.t11] = [d.gstr9.t11, d.gstr9.t10];
marks.forEach((m) => { m[0] = m[0].replace(/^gstr9\.t1([01])\./, (_, x) => `gstr9.t1${1 - x}.`); });
d.sales.partA[0].f = { taxable: '500+617.13' };
d.gstr9.f = { 't13.i': '900+100' };
d.portal.system = { 'gstr9.t8A.i': 4321.09 };

const ctx = { clientName: 'SAMPLE TRADERS (FICTITIOUS)', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, no9c: false };
const first = X.E.computeWorkings(d, ctx);
first.diffs.forEach((x, i) => { d.justifications.lines[x.key] = { text: `Reason ${i} given by a person`, diffAt: x.diff, by: 'Preparer A', at: AT, ...(i % 3 === 0 ? { text: `Reason ${i} worded by the app`, ready: true } : {}) }; });
const w = X.E.computeWorkings(d, ctx);
const itcCase = X.I.buildItcCase({ docs: d, workings: w, setOffs: [], next3b: [], leadDocs: [], financialYear: '2025-26' });
const found = X.HC.helpItems(d, X.H.buildHelp({ docs: d, workings: w, portalHsn: null, hsnRequired: true }), null, false);
const st = X.ST.stepStatuses(d, w, null);
const extras = {
  lastYear: { lastFy: '2024-25', g9: 'Last year GSTR-9 words', c9: 'Last year GSTR-9C words', pointers: [{ id: 'p', step: 'itc', text: 'Last year pointer words' }],
    items: [{ key: '5I', place: { doc: 'gstr9c', path: ['t5', 'I'], label: 'Last year place words', from: 'GSTR-9C 5C', step: 'gstr9c', money: true }, state: 'changed', last: 8765.43, here: 8123.45, source: 'filed_pdf', arn: 'AC2403250000009', why: 'Last year why words',
      row: { key: '5I', value: 8765.43, source: 'filed_pdf', arn: null, filledAt: AT, filledBy: 'Preparer A', changed: { value: 8123.45, reason: 'r', by: 'Reviewer C', at: AT } } }] },
  pulled: { lines: [{ key: 'cash', label: 'Pulled item words', use: 'Pulled use words', cells: [{ period: '04/2025', held: { result: 'failed', pulledAt: null, triedAt: AT, note: 'Pulled note words' }, need: null }] }], last: { at: AT, by: 'Preparer A', filled: 4, kept: [{ label: 'Pulled kept words', held: 777.7, portal: 888.8 }] } },
  steps: X.ST.STEP_META.map((s) => ({ key: s.key, label: st[s.key].label, tone: st[s.key].tone, detail: st[s.key].detail ?? '' })),
  bridge: X.B.buildPortalBridge({ financialYear: '2025-26', calc: d.portal.gstr9, calcAt: AT, g1: [], g1a: [], g1Next: [], months: d.portal.months }),
  books: { read: { id: 'r', companyName: 'Sample Traders Tally', gstin: '24AAAAA0000A1Z5', status: 'untied', monthsDone: [], entries: 12, checks: { untied: 1, untied_list: [{ name: 'Tally ledger off', diff: 5.55 }], ledgers: 3 }, note: null, by: 'Preparer A', startedAt: AT, finishedAt: AT },
    ledgers: [['Tally sales ledger', ['Revenue', 'Sales Accounts'], -7321.45], ['Debtor one', ['Current Assets', 'Sundry Debtors'], 7000.4], ['Debtor two', ['Current Assets', 'Sundry Debtors'], 321.05]].map(([name, path, closing]) => ({ name, path, opening: 0, closing, diff: 0, debits: [Math.max(closing, 0), ...Array(11).fill(0)], credits: [Math.max(-closing, 0), ...Array(11).fill(0)], gstin: null, dutyHead: null })) },
  papers: [{ id: 'p', name: 'Sample audit paper.pdf', size: 10, fromZip: 'Sample bundle.zip', status: 'part', reason: 'Paper reason words', missed: ['pages 2 to 4 (scanned)'], scanPages: [2, 3, 4], gstins: [], type: 'audit_report', typeByPerson: false, parts: 1, by: 'Preparer A', at: AT }],
  draft: { readId: 'r', live: true, by: 'Preparer A', at: AT,
    written: { partA: [{ id: 'tally-a', ledger: 'Draft sales ledger', category: 'b2b', supplyType: 'intra', rate: 18, taxable: 1234.5, igst: 0, cgst: 111.11, sgst: null, cess: 0 }], partB: [{ id: 'tally-b', ledger: 'Draft interest ledger', nature: 'exempt', amount: 765.4 }], purchases: [{ id: 'tally-p', section: 'expense', ledger: 'Draft purchase ledger', supplyType: 'intra', rate: 5, taxable: 432.1, igst: 0, cgst: 10.8, sgst: null, cess: 0, head: null }], rcm: [{ id: 'tally-r', name: 'Draft RCM ledger', rate: 5, supplyType: 'intra', itcTable: 'none', months: { apr: { taxable: 98.7 } } }], dto: { 'apr.sales': { i: 1, c: 0, s: null, x: 0 } }, dti: {}, audited: null },
    summary: { count: 5, facts: { income: 1, entries: 12, undecided: 3, settled: 0 }, kept: [{ sheet: 'Sales', place: 'Draft kept ledger', typed: 654.3, tally: 210.9 }],
      questions: [{ key: 'nature|x', kind: 'nature', ledger: 'x', title: 'Draft question ledger', why: 'Draft why words', amount: 87.6, options: [{ v: 'exempt', label: 'Draft answer words' }], hint: null, answer: 'exempt', step: 'sales', examples: [] }] } },
  carried: [{ lineKey: 'k', lineLabel: 'Last year line', remark: 'Last year remark', kind: 't10', amount: { t: 11.11, i: 0, c: 1, s: 1, x: 0 }, effect: 'Carried effect words', family: 'outward' }],
  rcmCarried: [], onRecord: [{ period: '04/2025', status: 'Filed', arn: 'AA2404250000001', filedDate: '2025-05-20', updatedAt: AT }], builderChain: [{ fy: '2024-25', doc: { ...c9.builderAdv }, closed: true, closedHow: 'closed', closedBy: 'Reviewer C', closedAt: AT, closeReason: 'Chain words' }],
  t15: { figures: Object.fromEntries(['refundClaimed', 'refundSanctioned', 'refundRejected', 'refundPending', 'demandTotal', 'demandPaid', 'demandPending'].map((k) => [k, { i: 1, c: 1, s: 1, x: 0, interest: 0, penalty: 0, lateFee: 0, others: 0 }])), refunds: [], demands: [], warnings: ['T15 warning words'] },
  filings: { g9: { state: 'not_filed', arn: null, filedOn: null, pulledAt: AT, triedAt: AT, note: null, source: 'status pull' }, g9c: null }, exception: null, interestDate: { interestTo: '2026-12-31', setByName: 'Reviewer C', setAt: AT }, hsnRequired: true,
  help: { items: found.slice(1), aside: found.slice(0, 1).map((item) => ({ item, mark: { sig: item.sig, reason: 'Aside words', by: 'Preparer A', at: AT } })), summary: 'Assistant summary words', by: 'Preparer A', at: AT },
  itcFigures: [...X.F.itcFigures({ docs: d, workings: w, itcCase }).values()].flatMap((f) => (f.calc ? [{ title: f.title, value: f.value, says: f.calc.says, parts: f.calc.parts }] : [])),
};
const input = (over = {}) => ({ docs: d, workings: w, meta: { clientName: ctx.clientName, gstin: ctx.gstin, financialYear: '2025-26', status: 'Draft (sample)' }, period: null, setOffs: [], drc03s: [], changeLog: [], audience: 'staff', sheets: {}, printedAt: new Date(0), extras, ...over });
const build = (over) => X.P.buildWorkingPapers(input(over)).papers;
const cellsOf = (paper) => {
  const nums = []; const texts = [];
  paper.blocks.forEach((b) => {
    if (b.type !== 'table') { if (b.text) texts.push(b.text); return; }
    [...b.head, ...b.rows.map((r) => r.cells)].flat().forEach((c) => {
      const v = c && typeof c === 'object' ? c.v : c;
      if (typeof v === 'number') nums.push(v); else if (v) texts.push(String(v));
      if (c && typeof c === 'object' && c.note) texts.push(c.note);
    });
  });
  return { nums, text: texts.join('\n') };
};
const seen = (papers) => { const a = papers.map(cellsOf); return { nums: new Set(a.flatMap((x) => x.nums).map((v) => Math.abs(v).toFixed(2))), text: a.map((x) => x.text).join('\n') }; };

// 1. Every field typed on any step is on a paper.
const papers = build();
const all = seen(papers);
const money = (v) => new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);
const missing = marks.filter(([, v]) => (typeof v === 'number' ? !all.nums.has(v.toFixed(2)) && !all.text.includes(money(v)) : !all.text.includes(v))).map(([p]) => p);
is(`1 every one of ${marks.length} fields typed is on a paper`, missing, []);

{
  // The same with no builder roll-forward and Rule 42 / 43 off, no reversal typed over: the cells those replace.
  const e = structuredClone(d);
  e.gstr9c.builderAdv = null;
  Object.assign(e.gstr9.r42, { enabled: false, over42: null, over43: null });
  const own = [];
  ['B', 'C', 'H', 'I', 'J', 'O'].forEach((k) => own.push([`gstr9c.t5.${k}`, e.gstr9c.t5[k]]));
  ['r42', 'r43'].forEach((k) => ['i', 'c', 's', 'x'].forEach((h) => { n += 1; e.gstr9.t7[k][h] = 1000 + n * 17.13; own.push([`gstr9.t7.${k}.${h}`, e.gstr9.t7[k][h]]); }));
  const o = seen(build({ docs: e, workings: X.E.computeWorkings(e, ctx) }));
  is('1 and those the roll-forward and Rule 42 / 43 replace', own.filter(([, v]) => !o.nums.has(v.toFixed(2))).map(([p]) => p), []);
}

{
  // A builder on Partial ITC: every field of an ITC reversal on BU, counted and not counted yet.
  const e = structuredClone(d);
  const own = [];
  const row = (id, over) => {
    const v = (k) => { n += 1; const x = Math.round((1000 + n * 17.13) * 100) / 100; own.push([`${id}.${k}`, x]); return x; };
    const s = (k) => { n += 1; const x = `Words ${n} of ${k}`; own.push([`${id}.${k}`, x]); return x; };
    return { id, month: 'jun', project: s('project'), scope: 'partial', buDate: '2025-06-10', reference: s('reference'), shownIn: '4A5', creditOf: 'both', note: s('note'),
      thisYear: { i: v('this i'), c: v('this c'), s: v('this s'), x: v('this x') }, tax: { i: v('i') + 900, c: v('c') + 900, s: v('s') + 900, x: v('x') + 900 }, ...over };
  };
  e.duties_input.buReversals = [row('counted', {}), row('open', { month: null })];
  // The tax was raised above this year's part: look for what is stored.
  e.duties_input.buReversals.forEach((r) => ['i', 'c', 's', 'x'].forEach((h) => { own.find(([k]) => k === `${r.id}.${h}`)[1] = r.tax[h]; }));
  const c2 = { ...ctx, partialItcBuilder: true };
  const w2 = X.E.computeWorkings(e, c2);
  const ps = build({ docs: e, workings: w2 });
  const o = seen(ps);
  is('1 every field of an ITC reversal on BU', own.filter(([, v]) => (typeof v === 'number' ? !o.nums.has(v.toFixed(2)) : !o.text.includes(v))).map(([p]) => p), []);
  is('1 the first row counts, the second says what is missing', [w2.bu.rows[0].problem, /GSTR-3B month/.test(w2.bu.rows[1].problem)], [null, true]);
  is('1 its labels are printed', ['Partial BU', '2025-06-10', 'Netted in Table 4(A)(5)', 'Both', 'ADD: REVERSED ON BU'].filter((t) => !o.text.includes(t)), []);
}

// 2. Every reason, and which are not a person's words.
is('2 every difference line is on C5', w.diffs.filter((x) => !cellsOf(papers.find((p) => p.ref === 'C5')).text.includes(x.label)).map((x) => x.key), []);
const said = (x) => all.text.includes(d.justifications.lines[x.key].text);
is('2 every reason a person gave is on a paper', w.diffs.filter((x) => !d.justifications.lines[x.key].ready && !said(x)).map((x) => x.key), []);
is('2 a ready wording is always marked', all.text.split('\n').filter((l) => /worded by the app/.test(l) && !/Ready wording/.test(l)).map((l) => l.slice(0, 300)), []);
const form9c = cellsOf(papers.find((p) => p.ref === 'D2')).text;
is('2 no ready wording is printed on GSTR-9C', w.diffs.filter((x) => d.justifications.lines[x.key].ready && form9c.includes(d.justifications.lines[x.key].text)).map((x) => x.key), []);

// 3. What the screens show from outside the working.
is('3 bridge, Help, carried effects, filing and Table 15 are printed', ['Carried effect words', 'Aside words', 'Assistant summary words', 'Chain words', 'T15 warning words', 'AA2404250000001', '=500+617.13', 'Sample Traders Tally', 'Tally sales ledger', 'Tally ledger off', 'Sundry Debtors (all ledgers)', 'Last year GSTR-9 words', 'Last year GSTR-9C words', 'Last year pointer words', 'Last year place words', '8,765.43', '8,123.45', 'AC2403250000009', 'Last year why words', 'Pulled item words', 'Pulled use words', 'Pulled note words', 'Pulled kept words'].filter((t) => !all.text.includes(t)), []);
is('3 the assistant’s summary is marked as AI', /AI WORDING, NOT A PERSON/.test(cellsOf(papers.find((p) => p.ref === 'A5')).text), true);
is('3 a portal figure typed over shows both', all.nums.has('4321.09'), true);
const bare = seen(build({ extras: undefined })).text;
is('3 a part not read is said so', ['Help was not read', 'not read for this file'].filter((t) => !bare.includes(t)), []);

// 4. One tab at a time: every step has its papers, and together they are the whole file.
const refs = papers.map((p) => p.ref);
const STEPS = X.ST.STEP_META.map((s) => s.key);
is('4 every step can be exported', STEPS.filter((k) => !X.M.STEP_PAPERS[k]), []);
is('4 every paper belongs to a step', refs.filter((r) => !['A1', 'A2'].includes(r) && !STEPS.some((k) => X.M.STEP_PAPERS[k].includes(r))), []);
is('4 a reference is used once', refs.length, new Set(refs).size);
const dead = (ps) => { const sheets = new Set(ps.map((p) => p.sheet)); const bad = new Set(); JSON.stringify(ps, (k, v) => { if (k === 'link' && v?.sheet && !sheets.has(v.sheet)) bad.add(v.sheet); return v; }); return [...bad]; };
is('4 no link to a sheet that is not there', [dead(papers)].flat(), []);
is('4 a tab’s file carries its own difference lines', STEPS.filter((k) => w.diffs.some((x) => x.step === k) && !['overview', 'review'].includes(k)).filter((k) => {
  const c5 = build({ steps: [k] }).find((p) => p.ref === 'C5'); const t = c5 ? cellsOf(c5).text : '';
  return w.diffs.some((x) => x.step === k && !t.includes(x.label));
}), []);

// 5. A client login; a client with no GSTR-9C.
const client = build({ audience: 'client' });
is('5 a client gets no Help and no AI table', client.filter((p) => ['A5', 'C2D'].includes(p.ref)).map((p) => p.ref), []);
is('5 nor who closed a year', seen(client).text.includes('Reviewer C'), false);
const off = X.P.buildWorkingPapers(input({ workings: X.E.computeWorkings(d, { ...ctx, no9c: true }) })).papers.map((p) => p.ref);
is('5 no GSTR-9C: only its papers go', refs.filter((r) => !off.includes(r)), ['C3', 'D2', 'D2B', 'D2A']);

// 6. Interest the working finds, and what a person decided on it (docs §81).
const head = (i, c) => ({ i, c, s: c, x: 0 });
const r3b = (period, filedOn, o = {}) => ({ period, filedOn, outTax: head(0, 0), rcm: head(0, 0), interestPaid: head(0, 0), lateFee: 0, cashPaid: 0, ...o });
const ov = (line, action, amount) => ({ line, action, amount, reason: `Agreed with the client on ${line}`, computed: head(0, 0), byName: 'Partner D', at: AT });
const ictx = { ...ctx, interestTo: '2026-12-31', interestSrc: { cash: null, credit: null, readAt: AT,
  returns: [r3b('05/2025', '2025-07-10', { outTax: head(0, 50000), cashPaid: 100000 }), r3b('06/2025', '2025-07-20', { interestPaid: head(0, 11.37) })] } };
const lrow = (month, date, debit, amount, balance, text = '') => ({ month, date, debit, amount, balance, text, pulledAt: AT });
const withLedgers = X.E.computeWorkings(d, { ...ictx, interestSrc: { ...ictx.interestSrc,
  cash: [lrow('06/2025', null, null, 0, 501.25, 'Opening Balance'), lrow('06/2025', '2025-06-05', false, 41000, 41501.25), lrow('07/2025', '2025-07-10', true, 41501.25, 0)],
  pulled: { cash: { '05/2025': { at: AT, error: null }, '08/2025': { at: null, error: 'portal error' } }, credit: {} } } });
const withInt = (interestOverrides) => build({ workings: X.E.computeWorkings(d, { ...ictx, interestOverrides }) });
const plain = withInt({});
const e1 = (ps) => cellsOf(ps.find((p) => p.ref === 'E1'));
is('6 the late GSTR-3B, the interest it paid and what it rests on', [/May 2025 GSTR-3B filed 20 day/, /Less: interest paid in the Jun 2025 GSTR-3B/, /Cash ledger not pulled/, /rule 88B\(1\)/, /Interest u\/s 50\(3\) on excess ITC, at most/].filter((re) => !re.test(e1(plain).text)).map(String), []);
const led = e1(build({ workings: withLedgers }));
is('6 the cash balance used for a late GSTR-3B', [41501.25].filter((x) => !led.nums.includes(x)), []);
is('6 the running balance: no entries, failed and not pulled apart', ['No entries', 'Pull failed: portal error', 'Not pulled', 'Electronic credit ledger: not pulled'].filter((t) => !led.text.includes(t)), []);
is('6 on Annexure-3', /INTEREST u\/s 50 ON LATE GSTR-3BS/.test(cellsOf(plain.find((p) => p.ref === 'C4')).text), true);
const done = withInt({ late3bInterest: ov('late3bInterest', 'exclude', null), r42Interest: ov('r42Interest', 'amend', head(0, 77.31)) });
is('6 what was left out or amended, by whom and why', ['Left out by Partner D', 'Amount amended by Partner D', 'Agreed with the client on late3bInterest', 'Agreed with the client on r42Interest', 'left out by the firm, see below'].filter((t) => !e1(done).text.includes(t)), []);
is('6 the amended amount is the one used', e1(done).nums.includes(77.31), true);
is('6 a client is not told who', e1(build({ audience: 'client', workings: X.E.computeWorkings(d, { ...ictx, interestOverrides: { late3bInterest: ov('late3bInterest', 'exclude', null) } }) })).text.includes('Partner D'), false);

if (outDir) {
  mkdirSync(outDir, { recursive: true });
  const x = await X.buildWorkbook(input());
  writeFileSync(path.join(outDir, x.name), Buffer.from(x.buffer));
  const f = X.buildWorkingPapersPdf(input());
  writeFileSync(path.join(outDir, f.name), Buffer.from(f.doc.output('arraybuffer')));
  console.log('written', x.name, f.name);
}
console.log(failed ? `\n${failed} FAILED` : '\nAll passed');
process.exit(failed ? 1 : 0);
