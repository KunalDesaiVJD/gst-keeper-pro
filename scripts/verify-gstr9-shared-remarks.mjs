#!/usr/bin/env node
// GSTR-9 / 9C: a remark is entered once and shown wherever the same difference appears (Kunal, 30 Dec 2026; §55 of
// docs/GSTR9_9C_WORKINGS.md, src/lib/gstr9/sharedRemarks.ts), and one with a blank ("[ARN]") is never accepted (§56).
//
//   node scripts/verify-gstr9-shared-remarks.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const [E, D, S, B, J] = await Promise.all(['engine', 'defaults', 'sharedRemarks', 'remarkBlanks', 'gstr9cJson'].map((f) => load(`src/lib/gstr9/${f}.ts`)));

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};
const v = (t, i = 0, c = 0, s = c) => ({ t, i, c, s, x: 0 });
const WORDS = 'Tax of one export invoice was paid twice in the GSTR-3B of the year';

// ---- The rule on its own lines
const L = (key, diff, text, more = {}) => ({
  key, step: 'x', label: `Line ${key}`, diff, a: v(0), b: v(0), direction: '', aLabel: '', bLabel: '', hasTax: true, hasTaxable: false, informational: false,
  requiresReason: true, stale: false, open: !text, justification: text ? { text, diffAt: diff, by: 'T', at: 'x' } : null, ...more,
});
const share = (lines, check = () => null, tables = {}) => { S.shareRemarks(lines, { tolerance: 10, check, tableText: (k) => tables[k] ?? '' }); return Object.fromEntries(lines.map((d) => [d.key, d])); };
{
  const r = share([L('ann1.paid', v(0, 500, 20), WORDS), L('gstr9c.9R', v(0, -500, -20))]);
  is('the same money, read the other way round, takes the remark', [r['gstr9c.9R'].shared?.sources[0].text, r['gstr9c.9R'].open], [WORDS, false]);
  is('... and says where it was entered', S.sharedFrom(r['gstr9c.9R'].shared), 'Line ann1.paid');
  is('... nothing is written on the line', r['gstr9c.9R'].justification, null);
}
{
  // The head that agrees reads the remark; the line still asks for the one that does not (docs §67).
  const r = share([L('ann1.paid', v(0, 500, 20), WORDS), L('gstr9c.9R', v(0, -500, -90))])['gstr9c.9R'];
  is('one head off: only that head is explained, the line still asks', [r.shared?.partial, r.shared?.heads, r.shared?.closes, r.open], [true, 'IGST', false, true]);
}
is('the same amount the other way round is another matter', !!share([L('ann1.paid', v(0, 500), WORDS), L('gstr9c.9R', v(0, 500))])['gstr9c.9R'].shared, false);
is('another comparison: not shared', !!share([L('gstr9c.9R', v(0, 500), WORDS), L('gstr9c.12F', v(0, 500))])['gstr9c.12F'].shared, false);
is('two months of the same amount are two matters', !!share([L('dto.apr', v(0, 500), WORDS), L('dto.may', v(0, 500))])['dto.may'].shared, false);
{
  const lines = [L('ann1.paid', v(0, 500), WORDS), L('gstr9c.9R', v(0, -500), 'A person wrote another one here'), L('gstr9c.12F', v(0, 500))];
  const r = share(lines);
  is('a person’s own remark is never replaced', [r['gstr9c.9R'].shared, r['gstr9c.9R'].justification.text], [undefined, 'A person wrote another one here']);
  is('... the other wording is offered', S.sameAmountRemarks(lines, r['gstr9c.9R'], 10).map((o) => [o.key, o.same]), [['ann1.paid', true]]);
  is('the same amount in another comparison is only offered', S.sameAmountRemarks(lines, r['gstr9c.12F'], 10).every((o) => !o.same), true);
}
is('a reasons table typed by itself stands', !!share([L('ann1.paid', v(0, 500), WORDS), L('gstr9c.9R', v(0, -500))], () => null, { 'gstr9c.9R': 'Typed' })['gstr9c.9R'].shared, false);
{
  const ai = L('ann1.paid', v(0, 500), WORDS); ai.justification.ready = true;
  const lines = [ai, L('gstr9c.9R', v(0, -500)), L('g9.4n9', v(0, 500))];
  const r = share(lines);
  is('the assistant’s words never reach GSTR-9C', [r['gstr9c.9R'].shared, r['gstr9c.9R'].open], [undefined, true]);
  is('... nor are they offered there', S.sameAmountRemarks(lines, r['gstr9c.9R'], 10), []);
  is('... they serve in GSTR-9', r['g9.4n9'].shared?.closes, true);
}
is('a stale or open remark is no source', [{ stale: true }, { open: true }].map((m) => share([L('ann1.paid', v(0, 500), WORDS, m), L('gstr9c.9R', v(0, -500))])['gstr9c.9R'].shared?.closes ?? false), [false, false]);
{
  const bvp = { problem: 'Pick what happened.', residual: v(0, -500), covered: false };
  const at = (check) => share([L('dti.year', v(0, 500), WORDS), L('itc.books', v(0, -500), '', { bvp })], check)['itc.books'];
  is('a line whose own rules refuse it stays open, with the words shown', ((d) => [d.open, d.requiresReason, d.shared.closes, d.shared.why])(at(() => 'Table 12 must hold it.')), [true, true, false, 'Table 12 must hold it.']);
}
{
  const lines = [L('ann1.paid', v(0, 500), WORDS), L('gstr9c.9R', v(0, -500), WORDS), L('dto.year', v(0, 500), 'Something else altogether')];
  is('the same words typed twice before move together', S.twinLines(lines, 'ann1.paid', 10, false).map((d) => d.key), ['gstr9c.9R']);
  is('... but not when they are the assistant’s', S.twinLines(lines, 'ann1.paid', 10, true), []);
}

// ---- Through the engine: 5R entered once fills 7G and Table 8, and the filed JSON
const ctx = { clientName: 'TEST', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, no9c: false };
const line = (w, k) => w.diffs.find((d) => d.key === k);
{
  const docs = D.emptyDocs();
  docs.gstr9c.t5A = 100000;
  const w0 = E.computeWorkings(docs, ctx);
  is('5R and 7G differ by the same amount: 5R asks, 7G waits for it', ['gstr9c.5R', 'gstr9c.7G'].map((k) => [line(w0, k).diff.t, line(w0, k).open, !!line(w0, k).shared?.waits]), [[-100000, true, false], [-100000, false, true]]);
  const put = (text, more = {}) => { docs.justifications.lines['gstr9c.5R'] = { text, diffAt: line(w0, 'gstr9c.5R').diff, by: 'T', at: 'x', ...more }; docs.gstr9c.t6Reasons = text; return E.computeWorkings(docs, ctx); };
  const before = JSON.stringify(docs.gstr9c.t8Reasons);
  let w = put('Unbilled revenue of ₹1,00,000 “as per books”');
  is('5R entered: 7G is explained too', [line(w, 'gstr9c.7G').open, E.diffStatus(line(w, 'gstr9c.7G'), w.tolerance).label, w.openCount], [false, 'Same remark', w0.openCount - 1]);
  is('Table 8 reads it in the characters the form takes', [w.gstr9c.sharedReasons.t8Reasons, J.REASON_CHARS_REGEX.test(w.gstr9c.sharedReasons.t8Reasons)], ["Unbilled revenue of Rs. 1,00,000 'as per books'", true]);
  is('... with nothing written to the sheet', JSON.stringify(docs.gstr9c.t8Reasons), before);
  w = put('Unbilled revenue of the year');
  const file = J.buildGstr9cPortalJson({ gstin: ctx.gstin, financialYear: ctx.financialYear, workings: w, doc: docs.gstr9c, tolerance: 10, tieGate: false });
  is('... and Table 8 of the JSON check has its reason', file.checks.some((c) => c.rule === 'REASON' && c.table === '8'), false);
  is('... which it lacks without the shared one', J.buildGstr9cPortalJson({ gstin: ctx.gstin, financialYear: ctx.financialYear, workings: w0, doc: docs.gstr9c, tolerance: 10, tieGate: false }).checks.some((c) => c.rule === 'REASON' && c.table === '8'), true);
  w = put('Unbilled revenue corrected');
  is('changed once, changed everywhere', w.gstr9c.sharedReasons.t8Reasons, 'Unbilled revenue corrected');

  // ---- Blanks
  w = put('Declared in the GSTR-3B of [month] 2026, [ARN]');
  is('a remark with blanks closes nothing', [line(w, 'gstr9c.5R').open, E.diffStatus(line(w, 'gstr9c.5R'), w.tolerance).label, !!line(w, 'gstr9c.7G').shared?.waits], [true, 'Fill the blanks', true]);
  is('... and says what to fill', line(w, 'gstr9c.5R').blanks, 'Fill in [month] and [ARN] first. A remark with a blank is not accepted.');
  is('... and stops the GSTR-9C JSON', J.buildGstr9cPortalJson({ gstin: ctx.gstin, financialYear: ctx.financialYear, workings: w, doc: docs.gstr9c, tolerance: 10, tieGate: false }).checks.some((c) => c.rule === 'BLANK' && c.severity === 'error'), true);
  w = put('Declared in the GSTR-3B of May 2026, AA2405260000001');
  is('filled, it stands', [line(w, 'gstr9c.5R').open, line(w, 'gstr9c.7G').open], [false, false]);
}
// ---- Duties & Taxes: a books-vs-portal reason with a blank
{
  const d = D.emptyDocs();
  d.duties_output.months.may.sales = { i: 900, c: 0, s: null, x: 0 };
  d.portal.monthMeta.may = { source: 'as_filed_3b' };
  const diff = line(E.computeWorkings(d, ctx), 'dto.year').diff;
  const say = (text) => { d.justifications.lines['dto.year'] = { text, diffAt: diff, by: 'T', at: 'x', disposition: 'drc03' }; return E.computeWorkings(d, ctx); };
  is('a picked reason with a blank stays open', [line(say('Paid by DRC-03 [ARN] on [date]'), 'dto.year').open, line(say('Paid by DRC-03 AD240526000001 on 10 May 2026'), 'dto.year').open], [true, false]);
  const w = say('Paid by DRC-03 AD240526000001 on 10 May 2026');
  is('... and its DRC-03 is counted once', w.payables.output.components.filter((c) => c.key === 'drc03Bvp').map((c) => c.value.i <= 900), w.payables.output.components.filter((c) => c.key === 'drc03Bvp').map(() => true));
}
is('blanks seen', [B.blanksIn('a [x] b ____'), B.hasBlanks('Rs. 5 (A) paid')], [['[x]', '____'], false]);
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log('verify-gstr9-shared-remarks: all checks passed');
