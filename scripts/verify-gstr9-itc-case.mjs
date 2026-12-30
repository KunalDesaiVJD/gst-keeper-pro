#!/usr/bin/env node
// The ITC table drawn for the case in hand (30 Dec 2026; docs/GSTR9_9C_WORKINGS.md §51): amounts only from the working,
// law only from the list, the app's own checks a floor under every verdict, and the AI's answer refused otherwise.
//
//   node scripts/verify-gstr9-itc-case.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false, alias: { '@supabase/supabase-js': 'node:util' } });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const [E, D, C, L, F, LD, LK, FI, A] = await Promise.all(['src/lib/gstr9/engine.ts', 'src/lib/gstr9/defaults.ts', 'src/lib/gstr9/itcCase.ts', 'supabase/functions/_shared/itcLaw.ts', 'supabase/functions/gst-assistant/diffTable.ts', 'src/lib/gstr9/itcLeads.ts', 'src/lib/gstr9/linkedReasons.ts', 'src/lib/assistant/fill.ts', 'src/lib/gstr9/itcRemarkAnswers.ts'].map(load));

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`);
};
const T = (i = 0, c = 0, s = c, x = 0) => ({ i, c, s, x });
const ctx = { clientName: 'TEST', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, no9c: false };

/** Books 10,00,000 each head; the GSTR-3B claims `more` above them (minus = below). */
const make = (more, t13 = T()) => {
  const d = D.emptyDocs();
  d.duties_input.months.apr.purchase = T(1000000, 1000000);
  d.portal.months.apr.itc4aTotal = T(1000000 + more.i, 1000000 + more.c);
  d.portal.months.apr.itcExclRcm = d.portal.months.apr.itc4aTotal;
  d.portal.monthMeta.apr = { source: 'extension', status: 'Filed' };
  d.purchases.rows = [{ id: 'a', ledger: 'Purchase', section: 'purchase', supplyType: 'inter', rate: 18, head: null, taxable: 1, igst: 1000000, cgst: 1000000, sgst: 1000000, cess: 0 }];
  d.gstr9.t13 = t13;
  return d;
};
/** A reason on the year's line of Duties & Taxes, as the screen saves it. */
const reason = (d, disposition, text) => {
  const w = E.computeWorkings(d, ctx);
  const l = w.diffs.find((x) => x.key === 'dti.year');
  d.justifications.lines['dti.year'] = { text, disposition, diffAt: l.diff, by: 'T', at: '2026-12-30T00:00:00Z' };
  return d;
};
const run = (d, o = {}) => {
  const w = E.computeWorkings(d, { ...ctx, setOffs: (o.setOffs ?? []).map((s) => ({ side: s.side, method: s.method, tax: s.tax })) });
  return C.buildItcCase({ docs: d, workings: w, setOffs: o.setOffs ?? [], next3b: o.next3b ?? [], leadDocs: o.leadDocs, financialYear: '2025-26' });
};
const floor = (c, id = 'dti.year') => { const r = c.remarks.find((x) => x.id === id); return r ? r.floor?.verdict ?? null : 'absent'; };
const drc = (tax) => ({ id: '1', side: 'input', method: 'drc03', reference: 'AD240826000000X', docDate: '2026-08-29', tax, deletedAt: null });
const g3b = (period, claimed, reversed = T()) => ({ period, filed: true, filedDate: '2026-06-20', claimed, reversed });
const all7 = (claimed) => ['04', '05', '06', '07', '08', '09', '10'].map((m, k) => g3b(`${m}/2026`, k === 1 ? claimed : T()));

// 1. No difference: nothing is asked of the assistant.
{
  const c = run(make(T()));
  is('no difference and no remark: quiet, no verdict', [c.quiet, c.remarks.length], [true, 0]);
  is('a table still shows, with logic on each row', C.itcCaseView(c, null).rows.every((r) => r.logic.length > 10), true);
}
// 2. A difference with no reason.
{
  const c = run(make(T(50000)));
  is('no reason: not allowed', c.remarks.some((r) => r.floor?.verdict === 'not_allowed'), true);
  is('CGST and SGST alike are one column, nil heads go', C.itcCaseView(run(make(T(50000, 10))), null).heads.map((h) => h.key), ['i', 'c']);
}
// 3. DRC-03 said but not recorded, recorded short, recorded in full.
{
  const text = 'Excess IGST of 50,000 paid through DRC-03 with interest';
  const d = () => reason(make(T(50000)), 'drc03', text);
  is('DRC-03 said, none recorded: wrong effect', floor(run(d())), 'not_allowed');
  is('DRC-03 recorded for less: wrong effect', floor(run(d(), { setOffs: [drc(T(20000))] })), 'not_allowed');
  is('DRC-03 recorded in full: left to the assistant', floor(run(d(), { setOffs: [drc(T(50000))] })), null);
  is('a removed DRC-03 does not count', floor(run(d(), { setOffs: [{ ...drc(T(50000)), deletedAt: '2026-12-01' }] })), 'not_allowed');
}
// 4. Table 13 against the next year's GSTR-3Bs.
{
  const text = 'ITC not claimed in the year, claimed in the GSTR-3B of May 2026';
  const d = (t = text) => reason(make(T(-30000), T(30000)), 't13', t);
  is('Table 13, no next-year GSTR-3B read: nothing against it, only a pointer', [floor(run(d())), /May 2026/.test(run(d()).toPull)], [null, true]);
  is('Table 13, the named month claims enough: left to the assistant', floor(run(d(), { next3b: [g3b('05/2026', T(90000))] })), null);
  is('Table 13, the named month claims less: not allowed', floor(run(d(), { next3b: [g3b('05/2026', T(10000))] })), 'not_allowed');
  is('Table 13, no month named, some read: nothing against it', floor(run(d('ITC not claimed in the year, claimed next year'), { next3b: [g3b('05/2026', T(90000))] })), null);
  is('Table 13, all seven read and too little: not allowed', floor(run(d('ITC not claimed in the year, claimed next year'), { next3b: all7(T(10)) })), 'not_allowed');
  is('months named in a remark', C.monthsNamed('claimed in June-26 and May 2026, not 08/2026 or 2025-26', '2025-26'), ['05/2026', '06/2026', '08/2026']);
}
// 4a. Table 12 against the next year's GSTR-3Bs, and ITC that lapsed.
{
  const d = () => { const x = make(T(30000)); x.gstr9.t12 = T(30000); return reason(x, 't12', 'Excess ITC reversed in the GSTR-3B of June 2026'); };
  is('Table 12, June not read: nothing against it', floor(run(d())), null);
  is('Table 12, June reversed it: left to the assistant', floor(run(d(), { next3b: [g3b('06/2026', T(), T(30000))] })), null);
  is('Table 12, June reversed nothing: not allowed', floor(run(d(), { next3b: [g3b('06/2026', T(90000))] })), 'not_allowed');
  is('ITC below the books that lapsed, with a clear remark: left to the assistant', floor(run(reason(make(T(-30000)), 'lapsed', 'Not claimed by 30 November 2026, so it is given up by the client'))), null);
  is('ITC above the books can never lapse: to be corrected', run(reason(make(T(30000)), 'lapsed', 'Not claimed by 30 November 2026, so it is given up by the client')).remarks.map((x) => x.floor?.verdict), ['not_allowed']);
}
// 5. The blocks add up.
{
  const c = run(reason(make(T(50000, -20000)), 'drc03', 'x'));
  const net = c.rows.find((r) => r.id === 'm.net');
  if (net) is('the months add up to their net', net.value, T(50000, -20000));
  const pay = (id) => c.rows.find((r) => r.id === id)?.value.i ?? 0;
  is('Payables: to pay less paid = balance', Math.abs(pay('p.payable') - pay('p.setoff') - pay('p.balance')) < 0.01, true);
}
// 5b. Which way a difference runs, in words: a month's sign is the other way round from the year's 7J line.
is('a month with less claimed says less', C.sideWords('dti.feb', T(750.50, -0.25)), 'The GSTR-3B claims IGST 750.50 less than the books. A head within ₹1 is rounding.');
is('7J with less claimed says less', C.sideWords('itc.books', T(-120000.8)), 'The GSTR-3B claims IGST 1,20,000.80 less than the books.');
is('7J with more claimed says more', C.sideWords('itc.books', T(500)), 'The GSTR-3B claims IGST 500.00 more than the books.');
is('Table 13 is not such a line', C.sideWords('itc.t13', T(5000)), '');
// 6. The answer: accepted only with the case's own figures and law, and never softer than the floor.
{
  const c = run(reason(make(T(50000)), 'drc03', 'Excess IGST of 50,000 paid through DRC-03 with interest'));
  const body = C.caseBody(c);
  const parsed = F.parseCaseRequest({ clientId: '00000000-0000-4000-8000-000000000001', case: JSON.parse(JSON.stringify(body)) });
  is('both sides give the same fingerprint', parsed.digest, c.digest);
  const good = () => ({
    summary: 'IGST of ₹50,000 is claimed above the books. No DRC-03 is recorded, so record it before filing.',
    blocks: ['payables'], columns: ['total'], order: ['drc03'],
    rows: c.rows.map((r) => ({ id: r.id, logic: `Row for ${r.label.replace(/\d.*/, '')}, under Rule 142(2).`, law: ['r142_2'] })),
    remarks: c.remarks.map((r) => ({ id: r.id, verdict: r.floor?.verdict ?? 'allowed', why: 'No DRC-03 of ₹50,000.00 is recorded.', need: 'Record the DRC-03 on Payables.', ready: 'IGST of ₹50,000 claimed above the books was paid by DRC-03 [ARN] dated [date].', law: ['r142_2', 's50_3'] })),
  });
  const v = (f) => { const a = good(); f?.(a); return F.validateCase(a, parsed); };
  is('a proper answer is taken', v().error ?? null, null);
  is('an amount of its own is refused', !!v((a) => { a.summary = 'IGST of ₹51,234 is in excess.'; }).error, true);
  is('lakhs are refused', !!v((a) => { a.summary = 'About 0.5 lakh is in excess.'; }).error, true);
  is('law outside the list is refused in words', !!v((a) => { a.remarks[0].why = 'Section 74 applies.'; }).error, true);
  is('law outside the list is refused as an id', !!v((a) => { a.rows[0].law = ['s74']; }).error, true);
  is('a verdict softer than the check is refused', !!v((a) => { a.remarks.forEach((r) => { r.verdict = 'allowed'; }); }).error, true);
  is('a row left without logic is refused', !!v((a) => { a.rows.shift(); }).error, true);
  is('a remark left without a verdict is refused', !!v((a) => { a.remarks = []; }).error, true);
  is('a row it made up is refused', !!v((a) => { a.rows.push({ id: 'mine', logic: 'x', law: [] }); }).error, true);
  const view = C.itcCaseView(c, v());
  is('the view opens the block chosen, keeps the app’s amounts', [view.blocks.map((b) => b.id), view.rows.find((r) => r.id === 'more').value], [['payables'], T(50000)]);
  is('ready remark with a blank is not usable as it stands', C.hasBlanks(view.verdicts[0].ready), true);
  // A soft answer that slipped through is still held by the app.
  const soft = good(); soft.remarks.forEach((r) => { r.verdict = 'allowed'; });
  is('the app’s check wins over a softer verdict', C.itcCaseView(c, soft).verdicts.find((x) => x.remark.id === 'dti.year').verdict, 'not_allowed');
  const bare = good(); bare.rows.forEach((r) => { r.law = []; });
  is('a row left without law keeps the app’s own', C.itcCaseView(c, bare).rows.find((r) => r.id === 'more').refs.map((l) => l.id), ['s16_2', 's50_3']);
  is('the side reaches the assistant', F.caseUserText(parsed).includes('more than the books'), true);
  const strict = good(); strict.remarks.forEach((r) => { r.verdict = 'not_allowed'; });
  is('a stricter verdict stands', C.itcCaseView(c, strict).verdicts.find((x) => x.remark.id === 'dti.year').verdict, 'not_allowed');
  // A changed remark or figure is another case.
  const d2 = reason(make(T(50000)), 'drc03', 'Excess IGST of 50,000 paid through DRC-03, interest nil');
  is('a changed remark changes the fingerprint', run(d2).digest !== c.digest, true);
}
// 7. The law list.
{
  is('every law id of a row is in the list', run(make(T(50000, -20000))).rows.flatMap((r) => r.law).every((id) => !!L.lawById(id)), true);
  is('ids are unique and each has a source', new Set(L.ITC_LAW.map((l) => l.id)).size === L.ITC_LAW.length && L.ITC_LAW.every((l) => /^https:\/\//.test(l.url)), true);
  is('amounts read out of words', L.amountsIn('Table 13, Rule 42, FY 2025-26, 30 November 2026, 12 months: ₹1,234.50 and 500'), [1234.5, 500]);
}
// 8. Where a difference comes from (§52): the same amount elsewhere, a pointer only.
{
  const fy = '2025-26';
  const bill = (o = {}) => ({ src: 'books', period: '05/2025', number: 'A/12', supplier: 'Alpha Traders', date: '2025-05-10', tax: T(0, 4500), ...o });
  const L1 = (gap, { month = 'may', months = [], docs = [], portal = {} } = {}) => LD.leadsFor({ month, gap }, months, docs, portal, fy);
  const has = (l, ...w) => l.some((x) => w.every((y) => x.includes(y)));
  is('the month that evens it out is named', has(L1(T(0, -4500), { months: [{ month: 'may', gap: T(0, -4500) }, { month: 'aug', gap: T(0, 4500) }] }), 'August 2025', 'evens out'), true);
  is('the same way round in another month is not an offset', L1(T(0, 4500), { months: [{ month: 'aug', gap: T(0, 4500) }] }).length, 0);
  is('the year is found in its one month', has(L1(T(700), { month: null, months: [{ month: 'jun', gap: T(700) }, { month: 'jul', gap: T(20) }] }), 'June 2025'), true);
  is('the bill is named with where it is', has(L1(T(0, -4500), { docs: [bill()] }), 'A/12', 'Alpha Traders', 'not in that month'), true);
  is('a bill with IGST too is not the cause of a CGST and SGST gap', L1(T(0, -4500), { docs: [bill({ tax: T(90, 4500) })] }).length, 0);
  is('the same bill in two places is one bill', L1(T(0, -4500), { docs: [bill(), bill({ src: '2b', period: '07/2025' })] }).length, 1);
  const many = (f) => Array.from({ length: 6 }, (_, k) => bill({ number: `N${k}`, supplier: f(k) }));
  is('a monthly bill of one supplier is said to be one', has(L1(T(0, -4500), { docs: many(() => 'Alpha Traders') }), 'again and again'), true);
  is('an amount many suppliers share says nothing', L1(T(0, -4500), { docs: many((k) => `Supplier ${k}`) }).length, 0);
  is('a credit note added in place of taken off', has(L1(T(0, 9000), { docs: [bill({ src: '2b', note: 'credit', tax: T(0, -4500) })] }), 'twice the tax', 'credit note'), true);
  is('an invoice at half the gap is not offered', L1(T(0, 9000), { docs: [bill()] }).length, 0);
  is('the wrong tax head', has(L1(T(9000, -4500)), 'wrong head'), true);
  is('two causes in one month are looked for apart', L1(T(700, -4500), { docs: [bill(), bill({ number: 'B/7', tax: T(700, 0) })] }).length, 2);
  is('a row of the GSTR-3B', has(L1(T(0, -4500), { portal: { may: { itc4b2: T(0, 4500) } } }), 'Table 4(B)(2)', 'May 2025'), true);
  is('paise and nil say nothing', [L1(T(0.4)).length, L1(T(5), { docs: [bill({ tax: T(5, 0) })] }).length], [0, 0]);

  const doc = bill({ period: '04/2025', tax: T(-0, 0) }); doc.tax = T(50000);
  const d = () => reason(make(T(50000)), 'drc03', 'Excess IGST of 50,000 paid through DRC-03 with interest');
  const c = run(d(), { leadDocs: [doc] });
  is('a lead reaches the remark, and the verdict floor stays', [has(c.remarks.find((r) => r.id === 'dti.year').leads, 'A/12'), floor(c)], [true, 'not_allowed']);
  is('a lead changes no amount', c.rows.map((r) => r.value), run(d()).rows.map((r) => r.value));
  const parsed = F.parseCaseRequest({ clientId: '00000000-0000-4000-8000-000000000001', case: JSON.parse(JSON.stringify(C.caseBody(c))) });
  is('leads are in the fingerprint of both sides', [parsed.digest === c.digest, c.digest !== run(d()).digest], [true, true]);
  is('the assistant is shown the lead', F.caseUserText(parsed).includes('Alpha Traders'), true);
}
// 9. Last year's ITC has its own last date, and the 3Bs to pull next are named.
{
  const late = (m) => {
    const x = make(T()); x.portal.months[m].itc4aTotal = T(8000); x.portal.months[m].itcExclRcm = T(8000); x.portal.monthMeta[m] = { source: 'extension', status: 'Filed' };
    const l = E.computeWorkings(x, ctx).diffs.find((q) => q.key === `dti.${m}`);
    x.justifications.lines[`dti.${m}`] = { text: 'ITC of FY 2024-25 claimed in this month, IGST 8,000', disposition: 'prev6a1', diffAt: l.diff, by: 'T', at: '2026-12-30T00:00:00Z' };
    return run(x).remarks.find((r) => r.id === `dti.${m}`)?.floor?.why ?? '';
  };
  is('last year\'s ITC in December is past its date', late('dec').includes('30 November 2025'), true);
  is('last year\'s ITC in May is not', late('may').includes('30 November 2025'), false);
  const t13 = (o) => run(reason(make(T(-30000), T(30000)), 't13', 'ITC not claimed in the year, claimed in the GSTR-3B of May 2026'), o).toPull;
  is('the 3B named in the remark is asked for', /May 2026/.test(t13() ?? '') && !/June 2026/.test(t13() ?? ''), true);
  is('nothing to pull once it is read', t13({ next3b: [g3b('05/2026', T(90000))] }), null);
  is('nothing to pull without Table 12 or 13', run(make(T(50000))).toPull, null);
}
// 10. The same thing is not said twice, and a GSTR-9C remark is a person's.
{
  const c = run(reason(make(T(50000)), 'drc03', 'Excess IGST of 50,000 paid through DRC-03 with interest'));
  const r = c.remarks.find((x) => x.id === 'dti.year');
  const ans = (why) => C.itcCaseView(c, { summary: '', blocks: [], columns: [], order: [], rows: [], remarks: c.remarks.map((x) => ({ id: x.id, verdict: x.floor?.verdict ?? 'allowed', why, need: '', ready: '', law: [] })) }).verdicts.find((v) => v.remark.id === 'dti.year').why;
  is('a repeat of the app\'s check is dropped', ans(r.floor.why), r.floor.why);
  is('what is new is kept', ans('Alpha bill looks duplicated.'), `${r.floor.why} Alpha bill looks duplicated.`);
  is('GSTR-9C lines are a person\'s', ['gstr9c.t12F', 'itc.books', 'dti.year', 'purchases.dt'].map(LK.isGstr9cLine), [true, false, false, false]);
  is('the mark the assistant never fills', FI.PERSON_ONLY, { 'data-person-only': 'true' });
}
// 11. Correct or to be corrected, and answered before Mark prepared (§57).
{
  const x = make(T(-30000, -20000), T(4000, 3000));
  const l = E.computeWorkings(x, ctx).diffs.find((q) => q.key === 'itc.books');
  const part = (disposition, i, c) => ({ disposition, amount: { t: 0, i, c, s: c, x: 0 } });
  const text = 'IGST 4,000 and CGST and SGST 3,000 each claimed next year; the rest, IGST 26,000 and CGST and SGST 17,000 each, is lapsed';
  x.justifications.lines['itc.books'] = { text, split: [part('t13', 4000, 3000), part('lapsed', 26000, 17000)], diffAt: l.diff, by: 'T', at: '2026-12-30T00:00:00Z' };
  // The year's line still holds a split written for an earlier difference, signs and all.
  x.justifications.lines['dti.year'] = { text, split: [part('t13', -900, -700), part('lapsed', -50, -40)], diffAt: { ...l.diff, i: 950 }, by: 'T', at: '2026-12-01T00:00:00Z' };
  const c = run(x);
  is('one matter is judged once, claimed next year plus the exact rest lapsed is correct', c.remarks.map((r) => [r.id, r.floor]), [['itc.books', null]]);
  is('a blank left in the remark is to be corrected', floor(run(reason(make(T(-30000)), 'lapsed', 'Not claimed by [month], so it is given up by the client')), 'itc.books'), 'not_allowed');

  const bad = run(reason(make(T(50000)), 'drc03', 'Excess IGST of 50,000 paid through DRC-03 with interest'));
  const r = bad.remarks.find((q) => q.id === 'dti.year');
  const v = (answers, cc = bad) => A.remarksToAnswer(C.itcCaseView(cc, null, answers).verdicts).length;
  const ans = (note, of = C.remarkPrint(r)) => ({ 'dti.year': { note, by: 'T', at: '2026-12-30T00:00:00Z', of } });
  is('a remark to be corrected waits for an answer', v(null), 1);
  is('kept with a reason: answered', v(ans('Paid on 29 December, being recorded today')), 0);
  is('a few letters are no reason', v(ans('ok')), 1);
  is('an answer to another remark does not count', v(ans('Paid on 29 December, being recorded today', 'x')), 1);
  is('an answer changes neither the figures nor the fingerprint', run(reason(make(T(50000)), 'drc03', r.text)).digest, bad.digest);
  const sub = A.submittedRemarks(C.itcCaseView(bad, null, ans('Paid on 29 December, being recorded today')).verdicts, 'not_read', 'Off', { justifications: 3, selfcheck: 8 });
  is('what the senior and the database get', [sub.wrong.length, sub.wrong[0].answer.length > 9, sub.ai, sub.versions], [1, true, 'not_read', { justifications: 3 }]);
}
// 12. The assistant may not turn the side round, nor ask for proof.
{
  const less = 'The GSTR-3B claims IGST 2,500.00 less than the books.';
  is('the opposite side is refused', !!F.sideProblem('The GSTR-3B claims more ITC than the books here, so it cannot lapse.', less), true);
  is('its own side is not', F.sideProblem('The GSTR-3B claims less ITC than the books, and the rest is lapsed.', less), null);
  is('another month may run the other way', F.sideProblem('In March the return claimed more than the books, and April evens it out.', less), null);
  is('both ways on different heads: left alone', F.sideProblem('It claims more than the books.', `${less} The GSTR-3B claims CGST 5.00 more than the books.`), null);
  const c = run(reason(make(T(-30000)), 'lapsed', 'Not claimed by 30 November 2026, so it is given up by the client'));
  const parsed = F.parseCaseRequest({ clientId: '00000000-0000-4000-8000-000000000001', case: JSON.parse(JSON.stringify(C.caseBody(c))) });
  const a = (why, need) => F.validateCase({ summary: 'ITC of the year.', blocks: [], columns: [], order: [], rows: c.rows.map((r) => ({ id: r.id, logic: 'As the books show.', law: [] })),
    remarks: c.remarks.map((r) => ({ id: r.id, verdict: 'not_allowed', why, need, ready: '', law: [] })) }, parsed).error ?? null;
  is('asking for proof is refused', /do not ask for proof/.test(a('No proof of the lapse is held.', 'Attach the client letter.')), true);
  is('saying what to correct is taken', a('The lapse is written for the wrong head.', 'Correct the head in the remark.'), null);
  is('there is no third verdict', F.VERDICTS, ['allowed', 'not_allowed']);
}
console.log(failed ? `\n${failed} failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
