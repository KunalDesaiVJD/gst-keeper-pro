#!/usr/bin/env node
// GSTR-9C not enabled for a client and year (§38 of docs/GSTR9_9C_WORKINGS.md, the firm, 26 Dec 2026): no 9C line, count,
// checklist item, remark or working paper; what was typed stays and comes back; GSTR-9's own figures and lines do not move.
//
//   node scripts/verify-gstr9c-not-enabled.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({
    entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error',
    alias: { '@': path.join(root, 'src') }, define: { 'import.meta.env': '{"VITE_SUPABASE_URL":"http://localhost","VITE_SUPABASE_PUBLISHABLE_KEY":"x"}' },
  });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const [E, D, A, S, V, O, C] = await Promise.all(['engine', 'defaults', 'applicability', 'solvedReasons', 'variance', 'signoff', 'selfCheck'].map((f) => load(`src/lib/gstr9/${f}.ts`)));

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};

// 1. When it is off.
const cr = 1_00_00_000;
const app = (over) => A.applicability({ financialYear: '2025-26', registrationType: 'Regular', turnover: 3 * cr, gstr9OptIn: false, gstr9cOptIn: false, ...over });
is('1 above 2 crore, not 5', A.gstr9cOff(app({})), true);
is('1 above 5 crore', A.gstr9cOff(app({ turnover: 6 * cr })), false);
is('1 client wishes 9C', A.gstr9cOff(app({ gstr9cOptIn: true })), false);
is('1 GSTR-9 by wish, no 9C', A.gstr9cOff(app({ turnover: 1 * cr, gstr9OptIn: true })), true);
is('1 turnover not typed: stays open', A.gstr9cOff(app({ turnover: null })), false);
is('1 turnover not typed, GSTR-9 overridden Required: 9C not known, stays open', A.gstr9cOff(app({ turnover: null, gstr9Override: 'required' })), false);
is('1 turnover not typed, 9C overridden Not required', A.gstr9cOff(app({ turnover: null, gstr9cOverride: 'not_required' })), true);
is('1 above 5 crore, 9C overridden Not required', A.gstr9cOff(app({ turnover: 6 * cr, gstr9cOverride: 'not_required' })), true);
is('1 below 5 crore, 9C overridden Required', A.gstr9cOff(app({ gstr9cOverride: 'required' })), false);
is('1 composition', A.gstr9cOff(app({ registrationType: 'Composition' })), true);
is('1 still loading', A.gstr9cOff(undefined), false);

// 2. The working: books against an empty GSTR-9, so 9C lines are open when 9C is on.
const ctx = { clientName: 'TEST', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false };
const d = D.emptyDocs();
d.sales.partA = [{ id: 's1', ledger: 'Sales 18%', taxable: 100000, rate: 18, igst: 0, cgst: 9000, sgst: null, cess: 0, category: 'b2b' }];
d.sales.auditReportTotal = 100000;
d.purchases.rows = [{ id: 'p1', ledger: 'Purchase 18%', section: 'purchase', taxable: 50000, rate: 18, igst: 0, cgst: 4500, sgst: null, cess: 0, head: 'purchases' }];
d.gstr9c.t6Reasons = 'Typed for Table 6';
d.justifications.lines['gstr9c.5R'] = { text: 'Typed for 5R', diffAt: { t: 0, i: 0, c: 0, s: 0, x: 0 }, by: null, at: '2026-12-01T00:00:00Z' };
d.selfcheck = { ...(d.selfcheck ?? {}), answers: { fs_ready: { answer: 'no', note: 'x', by: null, at: '' } } };
const q9c = C.SELF_CHECK_QUESTIONS.filter((q) => q.step === 'gstr9c');
q9c.forEach((q) => { d.selfcheck.answers[q.key] = { answer: 'no', note: `note ${q.key}`, by: null, at: '' }; });
const before = JSON.stringify(d);
const on = E.computeWorkings(d, { ...ctx, no9c: false });
const off = E.computeWorkings(d, { ...ctx, no9c: true });
const is9c = (x) => x.key.startsWith('gstr9c.') || x.step === 'gstr9c';
is('2 on: 9C lines are there and open', on.diffs.some((x) => is9c(x) && x.open), true);
is('2 off: no 9C line', off.diffs.filter(is9c).map((x) => x.key), []);
is('2 off: no 9C count', off.stepOpen.gstr9c ?? 0, 0);
is('2 off: open count is the rest', off.openCount, on.diffs.filter((x) => x.open && !is9c(x)).length);
is('2 off: Verify is held by no 9C line', E.signoffBlockers(off).filter(is9c).length, 0);
const rest = (w) => w.diffs.filter((x) => !is9c(x) && !x.key.startsWith('pay.')).map((x) => [x.key, x.a, x.b, x.open]);
is('2 every other line is the same', JSON.stringify(rest(off)) === JSON.stringify(rest(on)), true);
is('2 GSTR-9 is the same', JSON.stringify(off.g9) === JSON.stringify(on.g9), true);

// 3. A builder's 5A line goes with the rest.
{
  const b = D.emptyDocs();
  b.sales.auditReportTotal = 500000;
  b.gstr9c.builderAdv = { ...(b.gstr9c.builderAdv ?? {}), rows: [] };
  is('3 builder: no 5A line', E.computeWorkings(b, { ...ctx, no9c: true }).diffs.some(is9c), false);
}

// 4. Nothing typed is lost, and it all comes back.
is('4 no 9C reason is cleared as solved', S.planSolvedReasons(d, off).clear.filter((c) => c.key.startsWith('gstr9c')).length, 0);
is('4 the documents are untouched', JSON.stringify(d) === before, true);
is('4 on again: the reason is back on its line', on.diffs.find((x) => x.key === 'gstr9c.5R')?.justification?.text, 'Typed for 5R');

// 5. Remarks, checklist and self-validation.
const nine = (w) => V.gatherRemarks(d, w).filter((r) => r.kind === 'gstr9c' || r.lineKey?.startsWith('gstr9c') || q9c.some((q) => r.id === `selfcheck:${q.key}`)).length;
is('5 on: 9C remarks listed', nine(on) > 0, true);
is('5 off: none listed', nine(off), 0);
is('5 checklist has no 9C item', O.reviewChecklist(true).some((c) => /9C/.test(c.key + c.label.replace('GSTR9_9C_WORKINGS', ''))), false);
is('5 checklist with 9C is whole', O.reviewChecklist(false).length, O.REVIEW_CHECKLIST.length);
const sc = C.selfCheckStatus({ w: off, gstr9c: d.gstr9c, file9c: false, partB: d.sales.partB }, d.selfcheck, { jsonErrors: 5 });
is('5 self-validation asks nothing of 9C', JSON.stringify(sc).includes('"step":"gstr9c"'), false);
is('5 its difference check does not name 9C', /9C/.test(sc.auto[0].label), false);

// 6. The working papers.
{
  const P = await load('src/lib/gstr9/export/papers.ts');
  const M = await load('src/lib/gstr9/export/model.ts');
  const build = (w) => P.buildWorkingPapers({ docs: d, workings: w, meta: { clientName: 'TEST', gstin: ctx.gstin, financialYear: '2025-26', status: '' }, period: null, setOffs: [], drc03s: [], changeLog: [], audience: 'staff', sheets: {}, printedAt: new Date(0) });
  const refs = (s) => s.papers.map((p) => p.ref);
  const drop = ['C3', 'D2', 'D2B', 'D2A'];
  const s1 = build(on);
  const s0 = build(off);
  is('6 on: C3 and D2 are there', ['C3', 'D2'].every((r) => refs(s1).includes(r)), true);
  is('6 off: only the 9C papers go', refs(s0), refs(s1).filter((r) => !drop.includes(r)));
  is('6 off: cover title', s0.title, 'GSTR-9 working papers');
  is('6 on: cover title', s1.title, 'GSTR-9 & GSTR-9C working papers');
  const sheets = new Set(s0.papers.map((p) => p.sheet));
  const dead = new Set();
  JSON.stringify(s0.papers, (k, v) => { if (k === 'link' && v?.sheet && !sheets.has(v.sheet)) dead.add(v.sheet); return v; });
  is('6 off: no link to a paper left out', [...dead], []);
  void M;
}

console.log(failed ? `\n${failed} FAILED` : '\nAll passed');
process.exit(failed ? 1 : 0);
