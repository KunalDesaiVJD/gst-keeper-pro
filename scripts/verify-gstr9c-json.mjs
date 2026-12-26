#!/usr/bin/env node
// Checks the GSTR-9C portal JSON (src/lib/gstr9/gstr9cJson.ts) against the
// government's GSTR-9C offline utility v2.9 (FY 2025-26): its JSON shape, its
// codes, its validations and its formulas. Needs no client data:
//
//   node scripts/verify-gstr9c-json.mjs
//
// The utility's own figures below come from the sample JSON it keeps on its
// Master sheet (cell J7), so the formulas are checked against numbers the
// utility itself computed. Read docs/GSTR9C_PORTAL_JSON.md first.

import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const E = await load('src/lib/gstr9/engine.ts');
const D = await load('src/lib/gstr9/defaults.ts');
const J0 = await load('src/lib/gstr9/gstr9cJson.ts');
// The formula checks below build from workings that do not tie; the tie gate (BOOKSTIE) is checked on its own at the end.
const J = { ...J0, buildGstr9cPortalJson: (input) => J0.buildGstr9cPortalJson({ tieGate: false, ...input }) };
const F = await load('src/lib/gstr9/filedG9Ties.ts');

const GSTIN = '27AAAAA0000A1Z5';
const FY = '2025-26';
const ctx = { clientName: 'Test', gstin: GSTIN, financialYear: FY, noItcBuilder: false };

let failed = 0;
const ok = (label, cond, detail = '') => {
  if (!cond) failed += 1;
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${cond || !detail ? '' : ` — ${detail}`}`);
};
const eq = (label, got, want) => ok(`${label}: ${got}`, Math.abs(got - want) < 0.005, `want ${want}`);
// The GSTR-9 as filed, typed the same as the working's (what staff type when nothing changed after filing).
// A doc whose filedG9 is null on purpose is left without it.
const fileAsWorking = (d, c = ctx) => {
  if (d.gstr9c.filedG9 !== undefined) return d;
  const g = E.computeWorkings(d, c).g9;
  d.gstr9c.filedG9 = {
    turnover: g.t5.N.t + g.t10.t - g.t11.t,
    paid: { i: g.t9.igst.payable + g.t14.igst.paid, c: g.t9.cgst.payable + g.t14.cgst.paid, s: g.t9.sgst.payable + g.t14.sgst.paid, x: g.t9.cess.payable + g.t14.cess.paid },
  };
  return d;
};
// From 10 Dec 2026 the 9C reads 5Q, 7F, 9Q, 12E and 14S from the filed GSTR-9 pulled from the portal
// (ctx.filedG9); a pulled return with the working's own figures (nothing changed after filing).
const pulledAsWorking = (d, c = ctx) => {
  const t = E.computeWorkings(d, c).gstr9c.g9Tie.working;
  return { financialYear: c.financialYear, turnover: t.turnover, taxable: t.taxable, paid: t.paid, itc: t.itc, parts: {}, unread: [], pulledAt: null, arn: null, filedDate: null };
};
const withPulled = (d, c = ctx) => ({ ...c, filedG9: pulledAsWorking(d, c) });
const build = (d, opts = {}) => J.buildGstr9cPortalJson({ gstin: GSTIN, financialYear: FY, workings: E.computeWorkings(d, withPulled(d)), doc: d.gstr9c, today: new Date(2026, 10, 23), ...opts });
// A working locked before 10 Dec 2026 (g9TieLegacy) keeps 5Q / 9Q typed from the filed return (filedG9).
const ctxL = { ...ctx, g9TieLegacy: true };
const buildL = (d, opts = {}) => (fileAsWorking(d, ctxL), J.buildGstr9cPortalJson({ gstin: GSTIN, financialYear: FY, workings: E.computeWorkings(d, ctxL), doc: d.gstr9c, today: new Date(2026, 10, 23), ...opts }));
const rules = (b) => b.checks.filter((c) => c.severity === 'error').map((c) => c.rule);

// 1. An empty working gives the utility's skeleton, with no errors.
{
  const b = build(D.emptyDocs());
  ok('empty working: no errors', b.errors === 0, JSON.stringify(b.checks));
  const a = b.payload.gstr9cdata.audited_data;
  ok('fp is 0320 + last two digits of the FY', a.fp === '032026');
  ok('no isauditor / certificate / signature for FY 2020-21 onwards', !('isauditor' in a) && !('certificate' in b.payload.gstr9cdata) && !('audited_sign' in b.payload.gstr9cdata));
  ok('Table 11 always carries its ten rate rows (zero-filled, as the utility)', a.table11.rate.length === 10 && a.table11.rate.map((r) => r.desc).join() === '5,6,12,18,28,40,3,0.25,0.1,Others');
  ok('Table 9 always carries 9P, 9Q, 9R', !!a.table9.tot_amt_payable && !!a.table9.tot_amt_paid && !!a.table9.unrec_amt);
  ok('no reasons tables without reasons', !['table6', 'table8', 'table10', 'table13', 'table15'].some((k) => k in a));
  ok('Part V with nothing typed is an empty add_liab', JSON.stringify(a.add_liab) === '{}');
  ok('schema check passes', J.validateGstr9cPortalJson(b.payload).length === 0, J.validateGstr9cPortalJson(b.payload).join('; '));
  ok('file name as the utility writes it', b.fileName === `${GSTIN}_23112026_R9C_Output_JSON.json`);
}

// 2. A filled working: every table, the codes, and the formulas tie to the working.
{
  const d = D.emptyDocs();
  const C = d.gstr9c;
  C.t5A = 1_25_00_000.456; // rounds to paise
  Object.assign(C.t5, { B: 1000, C: 2000, D: 300, E: 4000, F: 50, H: 600, I: 700, J: 80, K: 0, L: 0, M: -10, N: 25.5, O: 5 });
  C.t5Q = 1_24_90_000;
  C.t7 = { B: 10_000, C: 20_000, D: 5_000, D1: 1_000 };
  C.t7F = 1_24_50_000;
  C.t9.E = { t: 1_00_00_000, i: 5_00_000, c: 4_00_000, s: 4_00_000, x: 0 };
  C.t9.K1 = { t: 1000, i: 0, c: 15, s: 15, x: 0 };
  C.t9.K2 = { t: 500, i: 0, c: 45, s: 45, x: 0 };
  C.t9Other.L = { i: 100, c: 0, s: 0, x: 0 };
  C.t9Q = { i: 5_00_100, c: 4_00_060, s: 4_00_060, x: 0 };
  // The GSTR-9 the portal checks 5Q and 9Q against (5N + 10 − 11; Table 9 payable + 14 paid) says the same.
  d.gstr9.t10 = { t: 1_24_90_000, i: 0, c: 0, s: 0, x: 0 };
  Object.assign(d.gstr9.t14, { igst: { payable: 5_00_100, paid: 5_00_100 }, cgst: { payable: 4_00_060, paid: 4_00_060 }, sgst: { payable: 4_00_060, paid: 4_00_060 } });
  C.t11.C = { t: 1000, i: 0, c: 90, s: 90, x: 0 };
  C.t16 = { A: 10, B: 10, C: 0, D: 0, E: 1, F: 0 };
  C.partV.C = { t: 1000, i: 0, c: 90, s: 90, x: 0 };
  C.partV.G2 = { t: 0, i: 0, c: 5, s: 5, x: 0 };
  C.partV.I = { t: 0, i: 0, c: 3, s: 3, x: 0 }; // interest with no value: EM13 warning, not an error
  C.t6Reasons = 'Unbilled revenue at year end\n\nCredit notes after March';
  C.actName = 'Companies Act, 2013';
  const w = E.computeWorkings(d, withPulled(d));
  const b = J.buildGstr9cPortalJson({ gstin: GSTIN, financialYear: FY, workings: w, doc: C, today: new Date(2026, 10, 23) });
  ok('filled working: no errors', b.errors === 0, JSON.stringify(b.checks.filter((c) => c.severity === 'error')));
  ok('no TIE warning (the JSON ties to the 9C forms)', !b.checks.some((c) => c.rule === 'TIE'), JSON.stringify(b.checks.filter((c) => c.rule === 'TIE')));
  ok('EM13 warning for Part V I with tax and no value', b.checks.some((c) => c.rule === 'EM13' && c.row === 'V I'));
  const a = b.payload.gstr9cdata.audited_data;
  eq('5A rounded to paise', a.table5.turnovr, 12500000.46);
  eq('5P = the working 5P', a.table5.annul_turn_adj, Math.round(w.gstr9c.t5.P * 100) / 100);
  eq('5R = Q − P', a.table5.unrec_turnovr, a.table5.annul_turn_decl - a.table5.annul_turn_adj);
  eq('7A = 5P', a.table7.annul_turn_adj, a.table5.annul_turn_adj);
  eq('7D1 carried', a.table7.rev_sup_ecom, 1000);
  ok('7D1 with a figure: rev_sup_ecom in its place after rev_sup', Object.keys(a.table7).join().includes('rev_sup,rev_sup_ecom,tax_turn_adj'));
  ok('7D1 with a figure: warned as not yet seen on the portal', b.checks.some((c) => c.rule === 'D1' && c.severity === 'warning'));
  eq('7G = the working 7G', a.table7.unrec_tax_turn, w.gstr9c.t7.G);
  ok('9 rate codes: 18 and Others ("0.10" style codes kept)', a.table9.rate.map((r) => r.desc).join() === '18,Others');
  ok('9K2 goes to oth_ecom (tax only)', a.table9.oth_ecom && a.table9.oth_ecom.cgst === 45 && !('tax_val' in a.table9.oth_ecom));
  ok('9L goes to inter', a.table9.inter && a.table9.inter.igst === 100);
  eq('9P CGST = working', a.table9.tot_amt_payable.cgst, w.gstr9c.t9.P.c);
  eq('9R IGST = Q − P', a.table9.unrec_amt.igst, a.table9.tot_amt_paid.igst - a.table9.tot_amt_payable.igst);
  ok('Part V codes, G2 as oth_ecom with no value', a.add_liab.tax_pay.map((r) => r.desc).join() === '18,oth_ecom,INT' && a.add_liab.tax_pay[1].val === 0);
  ok('reasons: one per non-blank line, RSN1…', JSON.stringify(a.table6) === JSON.stringify({ rsn: [{ number: 'RSN1', desc: 'Unbilled revenue at year end' }, { number: 'RSN2', desc: 'Credit notes after March' }] }));
  ok('act_name carried', a.act_name === 'Companies Act, 2013');
  ok('REASON warning for 7G with no Table 8 reason', b.checks.some((c) => c.rule === 'REASON' && c.table === '8'));
  ok('schema check passes', J.validateGstr9cPortalJson(b.payload).length === 0, J.validateGstr9cPortalJson(b.payload).join('; '));
  ok('text is the payload', b.text === JSON.stringify(b.payload));
}

// 3. 14T is S − R on the form and in the JSON (the firm's sheet keeps R − S).
{
  const d = D.emptyDocs();
  d.purchases.rows.push({ id: 'g', section: 'purchase', ledger: 'Import', supplyType: 'inter', rate: 18, taxable: 1000, igst: 180, cgst: 0, sgst: null, cess: 0, head: 'imported_goods' });
  const w = E.computeWorkings(d, withPulled(d));
  const S = w.gstr9c.t14.S;
  const R = w.gstr9c.t14.R;
  ok('14R carries the purchase ITC', R.i === 180, `R.i ${R.i}`);
  eq('form 14T IGST = S − R', w.gstr9c.t14.T.i, S.i - R.i);
  eq("firm's sheet T IGST = R − S", w.c14.T.i, R.i - S.i);
  const line = w.diffs.find((x) => x.key === 'gstr9c.14T');
  ok('difference line reads S − R', line && line.direction === 'S − R');
  const a = J.buildGstr9cPortalJson({ gstin: GSTIN, financialYear: FY, workings: w, doc: d.gstr9c }).payload.gstr9cdata.audited_data;
  eq('JSON 14T = S − R', a.table14.unrec_itc.itc_avail, a.table14.itc_claim.itc_avail - a.table14.tot_elig_itc.itc_avail);
  ok('JSON 14D (imported goods) item', a.table14.items.some((x) => x.desc === 'IMPGDS' && x.itc_avail === 180 && x.val === 1000), JSON.stringify(a.table14.items));
}

// 4. A reason recorded against the old sign of 14T still stands.
{
  const d = D.emptyDocs();
  d.purchases.rows.push({ id: 'g', section: 'purchase', ledger: 'Import', supplyType: 'inter', rate: 18, taxable: 1000, igst: 180, cgst: 0, sgst: null, cess: 0, head: 'imported_goods' });
  const w0 = E.computeWorkings(d, ctx);
  const line0 = w0.diffs.find((x) => x.key === 'gstr9c.14T');
  const old = { t: -line0.diff.t, i: -line0.diff.i, c: -line0.diff.c, s: -line0.diff.s, x: -line0.diff.x };
  d.justifications.lines['gstr9c.14T'] = { text: 'Reason', diffAt: old };
  const w = E.computeWorkings(d, ctx);
  ok('the line has a difference to justify', Math.abs(line0.diff.i) > 1, JSON.stringify(line0.diff));
  ok('old-sign justification is not "Re-check"', !w.diffs.find((x) => x.key === 'gstr9c.14T').stale);
  d.justifications.lines['gstr9c.14T'] = { text: 'Reason', diffAt: { t: 0, i: 999, c: 0, s: 0, x: 0 } };
  ok('a moved difference still asks to re-check', E.computeWorkings(d, ctx).diffs.find((x) => x.key === 'gstr9c.14T').stale);
}

// 5. The utility's own checks stop the JSON.
{
  const d = D.emptyDocs();
  let b = J.buildGstr9cPortalJson({ gstin: '27AAAAA0000A1Z', financialYear: FY, workings: E.computeWorkings(d, ctx), doc: d.gstr9c });
  ok('EM3: invalid GSTIN stops the file', rules(b).includes('EM3') && b.payload === null);
  b = J.buildGstr9cPortalJson({ gstin: GSTIN, financialYear: '2026-27', workings: E.computeWorkings(d, ctx), doc: d.gstr9c });
  ok('EM12: an FY the utility does not offer', rules(b).includes('EM12'));
  b = J.buildGstr9cPortalJson({ gstin: GSTIN, financialYear: '2023-24', workings: E.computeWorkings(d, ctx), doc: d.gstr9c });
  ok('FY: the pre-2024-25 layout is left to the utility', rules(b).includes('FY'));

  const d2 = D.emptyDocs();
  d2.gstr9c.actName = 'The Companies Act, 2013 and the LLP Act';
  ok('EM18: Name of Act over 30 characters', rules(build(d2)).includes('EM18'));

  const d3 = D.emptyDocs();
  d3.gstr9c.t8Reasons = Array.from({ length: 11 }, (_, i) => `Reason ${i + 1}`).join('\n');
  ok('EM1: more than ten reasons', rules(build(d3)).includes('EM1'));
  d3.gstr9c.t8Reasons = 'x'.repeat(1001);
  ok('EM1: a reason over 1000 characters', rules(build(d3)).includes('EM1'));
  // 2 Dec 2026: one reason, typed as one line, is one row on the portal (the 100-character split of 30 Nov is undone).
  d3.gstr9c.t8Reasons = 'The difference of  Amount 21,95,000 arises on account of refunds made to members whose bookings were cancelled.';
  {
    const b = build(d3);
    const rows = b.payload.gstr9cdata.audited_data.table8.rsn;
    ok('a reason of 113 characters stays one row (RSN1)', rows.length === 1 && rows[0].desc === 'The difference of Amount 21,95,000 arises on account of refunds made to members whose bookings were cancelled.', JSON.stringify(rows));
    ok('repeated spaces in a reason are made one', !rows.some((r) => /\s{2,}/.test(r.desc)));
    ok('no split warning, no error', b.errors === 0 && !b.checks.some((c) => c.rule === 'REASONSPLIT'));
    ok('schema check takes a reason row of 1000 characters', !J.validateGstr9cPortalJson({ gstr9cdata: { audited_data: { ...b.payload.gstr9cdata.audited_data, table8: { rsn: [{ number: 'RSN1', desc: 'y'.repeat(1000) }] } } } }).some((m) => m.includes('table8')));
  }
  // A line over 1000 characters is split only between sentences, never mid-phrase.
  {
    const s1 = 'A'.repeat(600) + ' first sentence.';
    const s2 = 'B'.repeat(500) + ' second sentence; ';
    const s3 = 'third sentence ends here.';
    d3.gstr9c.t8Reasons = `${s1} ${s2}${s3}`;
    const b = build(d3);
    const rows = b.payload.gstr9cdata.audited_data.table8.rsn.map((r) => r.desc);
    ok('a long line splits after a sentence', rows.length === 2 && rows[0] === s1 && rows[1] === `${s2.trim()} ${s3}`, JSON.stringify(rows.map((r) => r.slice(-30))));
    ok('REASONSPLIT warning, no error', b.errors === 0 && b.checks.some((c) => c.rule === 'REASONSPLIT'));
    d3.gstr9c.t8Reasons = 'word '.repeat(220).trim();
    ok('one sentence over 1000 characters is refused, not cut', rules(build(d3)).includes('EM1'));
  }
  d3.gstr9c.t8Reasons = 'Difference of ₹1,200 – 18% on "advances"';
  ok('HASH: ₹ % – and " are refused', rules(build(d3)).includes('HASH'));
  const cleaned = J.cleanReasonText(d3.gstr9c.t8Reasons);
  ok(`cleanReasonText gives accepted text: "${cleaned}"`, J.REASON_CHARS_REGEX.test(cleaned));
  d3.gstr9c.t8Reasons = cleaned;
  ok('…and the JSON is written', build(d3).errors === 0);
  ok("HASH_REGEX lets through what the utility's range lets through (: ; = ? @ [ ])", J.REASON_CHARS_REGEX.test('Ref: A=1; B? @ [x]'));

  const d4 = D.emptyDocs();
  d4.gstr9c.t5.G = 100;
  ok('5G must be nil from FY 2020-21', rules(build(d4)).includes('EM12'));

  const d5 = D.emptyDocs();
  d5.gstr9c.t5A = 12345678901234; // 14 digits
  ok('AMT13: more than 13 digits', rules(build(d5)).includes('AMT13'));
  d5.gstr9c.t5A = -1234567890123; // 13 digits, negative allowed
  ok('negative amounts are allowed (Negative_Amt)', build(d5).errors === 0);
}

// 6. The schema check catches what the utility would not write.
{
  const good = build(D.emptyDocs()).payload;
  const bad = (f) => { const j = structuredClone(good); f(j.gstr9cdata.audited_data); return J.validateGstr9cPortalJson(j); };
  ok('an unknown key', bad((a) => { a.table5.extra = 1; }).some((m) => m.includes('not a key')));
  ok('a wrong 5P', bad((a) => { a.table5.annul_turn_adj += 1; }).some((m) => m.includes('5P')));
  ok('a wrong rate code', bad((a) => { a.table11.rate[8].desc = '0.10'; }).some((m) => m.includes('not one of')));
  ok('three decimals', bad((a) => { a.table12.itc_avail = 1.005; a.table12.itc_avail_audited = 1.005; a.table12.unrec_itc = -1.005; }).some((m) => m.includes('2 decimals')));
  ok('14T must be S − R', bad((a) => { a.table14 = { tot_elig_itc: { itc_avail: 10 }, itc_claim: { itc_avail: 4 }, unrec_itc: { itc_avail: 6 } }; }).some((m) => m.includes('14T')));
  ok('reasons numbered RSN1…', bad((a) => { a.table6 = { rsn: [{ number: 'RSN2', desc: 'x' }] }; }).some((m) => m.includes('RSN1')));
}

// 7. The formulas against figures the utility itself computed (Master!J7 sample JSON).
{
  const sample = {
    gstr9cdata: { audited_data: {
      gstin: '19DBTAX0005B1ZH', fp: '032019', act_name: '',
      table5: { turnovr: 0, unbil_rev_beg: 511, unadj_adv_end: 5222, dmd_sup: 5333, crd_nts_issued: 54444, trd_dis: 55555, turnovr_apr_jun: 0, unbil_rev_end: 5666, unadj_adv_beg: 57777, crd_note_acc: 58888, adj_dta: 599999, turnovr_comp: 510000, adj_turn_sec: 5110000, adj_turn_fef: 512000, adj_turn_othrsn: 51300000, annul_turn_adj: 55819623, annul_turn_decl: 2500, unrec_turnovr: -55817123 },
      table7: { annul_turn_adj: 0, othr_turnovr: 71, zero_sup: 72, rev_sup: 0, tax_turn_adj: -143, tax_turn_annul: 2500, unrec_tax_turn: 2643 },
      table11: { rate: [] },
      table12: { itc_avail: 0, itc_book_earl: 0, itc_book_curr: 0, itc_avail_audited: 0, itc_claim: 0, unrec_itc: 0 },
      table14: { tot_elig_itc: { itc_avail: 0 }, itc_claim: { itc_avail: 0 }, unrec_itc: { itc_avail: 0 } },
      table16: { cgst: 0, sgst: 0, igst: 0, cess: 0, inter: 0, pen: 0 },
      add_liab: {},
    } },
  };
  const probs = J.validateGstr9cPortalJson(sample);
  ok("5P / 5R from the utility's own sample tie with the formula", !probs.some((m) => m.includes('table5')), probs.join('; '));
  // The sample's 7A is 0 although its 5P is 55,819,623 (an old FY 2018-19 build); only that one line may differ.
  ok("7E / 7G from the utility's own sample tie with the formula", !probs.some((m) => m.includes('7E') || m.includes('7G')), probs.join('; '));
}

// 8. The portal's GSTR-9 checks (27 Nov 2026): 5Q = GSTR-9 5N + 10 − 11, 9Q = GSTR-9 Table 9 payable + 14 paid, per head.
// As a working locked before 10 Dec 2026 keeps them (typed from the filed return): ctxL / buildL.
{
  // Table 10 tax paid through Table 14 (the case the portal refused): 9Q's default carries it.
  const d = D.emptyDocs();
  d.gstr9.t10 = { t: 0, i: 0, c: 17598.93, s: 17598.93, x: 0 };
  Object.assign(d.gstr9.t14, { cgst: { payable: 17598.93, paid: 17598.93 }, sgst: { payable: 17598.93, paid: 17598.93 } });
  const w = E.computeWorkings(d, ctxL);
  eq('9Q default carries Table 14 CGST paid', w.gstr9c.t9.Q.c, 17598.93);
  eq('9Q default carries Table 14 SGST paid', w.gstr9c.t9.Q.s, 17598.93);
  const line9 = w.diffs.find((x) => x.key === 'gstr9c.9Q');
  ok('9Q tie line present and matched', !!line9 && !line9.open);
  const b = buildL(d);
  ok('defaults tie: no G9TIE error', !rules(b).includes('G9TIE'), JSON.stringify(b.checks));

  // 9Q typed as Table 9 alone (the refused upload): blocked, and no reason closes it.
  d.gstr9c.t9Q = { i: 0, c: 0, s: 0, x: 0 };
  d.justifications = { ...(d.justifications ?? {}), 'gstr9c.9Q': { text: 'explained', by: 'x', at: '2026-11-27' } };
  const w2 = E.computeWorkings(d, ctxL);
  const l2 = w2.diffs.find((x) => x.key === 'gstr9c.9Q');
  ok('9Q typed off the GSTR-9: open, whatever the reason', !!l2 && l2.open && !!l2.mustTie);
  ok('9Q typed off the GSTR-9: JSON refused (G9TIE)', rules(buildL(d)).filter((r) => r === 'G9TIE').length === 2);

  // 5Q typed off the GSTR-9 turnover: blocked.
  const d3 = D.emptyDocs();
  d3.gstr9c.t5Q = 1000;
  const w3 = E.computeWorkings(d3, ctxL);
  ok('5Q typed off the GSTR-9: open', !!w3.diffs.find((x) => x.key === 'gstr9c.5Q' && x.open));
  ok('5Q typed off the GSTR-9: JSON refused (G9TIE)', rules(buildL(d3)).includes('G9TIE'));
  // 28 Nov 2026 (Elenza Arista again): the working's 5N is whole rupees, the filed GSTR-9's 5N is 7,77,83,451.34.
  const d4 = D.emptyDocs();
  d4.gstr9c.filedG9 = null;
  const w4 = E.computeWorkings(d4, ctxL);
  ok('5Q not confirmed: an open line that no reason closes', !!w4.diffs.find((x) => x.key === 'gstr9c.g9filed.5Q' && x.open && x.mustTie));
  ok('9Q not confirmed: an open line that no reason closes', !!w4.diffs.find((x) => x.key === 'gstr9c.g9filed.9Q' && x.open && x.mustTie));
  // "Same as filed" stores the working's figure in the cell: the lines close.
  {
    const ds = D.emptyDocs();
    const ws = E.computeWorkings(ds, ctxL);
    ds.gstr9c.filedG9 = { turnover: ws.gstr9c.g9Tie.working.turnover, paid: ws.gstr9c.g9Tie.working.paid };
    const wt = E.computeWorkings(ds, ctxL);
    ok('Same as filed: no confirm lines left', !wt.diffs.some((x) => x.key.startsWith('gstr9c.g9filed.') && x.open));
    ok('Same as filed: 5Q and 9Q tie', !wt.diffs.some((x) => (x.key === 'gstr9c.5Q' || x.key === 'gstr9c.9Q') && x.open));
    ds.gstr9c.filedG9 = { turnover: ws.gstr9c.g9Tie.working.turnover };
    ok('only 5Q confirmed: 9Q still open', !!E.computeWorkings(ds, ctxL).diffs.find((x) => x.key === 'gstr9c.g9filed.9Q' && x.open)
      && !E.computeWorkings(ds, ctxL).diffs.some((x) => x.key === 'gstr9c.g9filed.5Q'));
  }
  ok('filed GSTR-9 not entered: JSON refused (G9FILED)', rules(J.buildGstr9cPortalJson({ gstin: GSTIN, financialYear: FY, workings: w4, doc: d4.gstr9c })).includes('G9FILED'));
  // The first layout (5N, 10, 11, Table 9 / 14 paid) is still read.
  {
    const dl = D.emptyDocs();
    dl.gstr9c.filedG9 = { t5N: 100.5, t10: 10, t11: 0.25, paid9: { i: 0, c: 1, s: 1, x: 0 }, paid14: { i: 0, c: 0.5, s: 0.5, x: 0 } };
    const wl = E.computeWorkings(dl, ctxL);
    ok('first layout still read', Math.abs(wl.gstr9c.t5.Q - 110.25) < 0.001 && Math.abs(wl.gstr9c.t9.Q.c - 1.5) < 0.001);
  }
  d4.gstr9c.filedG9 = { turnover: 7_77_83_451.34, paid: { i: 0, c: 4_94_918.33, s: 4_94_918.33, x: 0 } };
  const w5 = E.computeWorkings(d4, ctxL);
  eq('5Q follows the filed GSTR-9, paise included', w5.gstr9c.t5.Q, 7_77_83_451.34);
  eq('9Q follows the filed GSTR-9 (CGST)', w5.gstr9c.t9.Q.c, 4_94_918.33);
  ok('filed entered: no g9filed line, 5Q and 9Q tie', !w5.diffs.some((x) => (x.key.startsWith('gstr9c.g9filed.') || x.key === 'gstr9c.5Q' || x.key === 'gstr9c.9Q') && x.open));
  ok('working vs filed shown for information', !!w5.diffs.find((x) => x.key === 'gstr9c.g9vsfiled.turnover' && x.informational));
  const b5 = J.buildGstr9cPortalJson({ gstin: GSTIN, financialYear: FY, workings: w5, doc: d4.gstr9c, today: new Date(2026, 10, 28) });
  ok('filed entered: JSON written with 5Q as filed', b5.errors === 0 && b5.payload.gstr9cdata.audited_data.table5.annul_turn_decl === 77783451.34, JSON.stringify(b5.checks.filter((c) => c.severity === 'error')));
  // 5Q typed back to the working's whole-rupee figure: refused, as the portal would.
  d4.gstr9c.t5Q = 7_77_83_451;
  ok('5Q a paisa off the filed GSTR-9: open and refused', !!E.computeWorkings(d4, ctxL).diffs.find((x) => x.key === 'gstr9c.5Q' && x.open)
    && rules(J.buildGstr9cPortalJson({ gstin: GSTIN, financialYear: FY, workings: E.computeWorkings(d4, ctxL), doc: d4.gstr9c })).includes('G9TIE'));
  // Large amounts with paise pass the two-decimal check (the float product × 100 is off by > 1e-6).
  ok('large amounts with paise pass the schema check', !J.validateGstr9cPortalJson(b5.payload).some((m) => m.includes('decimals')), J.validateGstr9cPortalJson(b5.payload).join('; '));
  {
    const big = structuredClone(b5.payload);
    big.gstr9cdata.audited_data.table7.tax_turn_annul = 270168546.6; // × 100 is 27016854659.999996
    big.gstr9cdata.audited_data.table7.unrec_tax_turn = Math.round((270168546.6 - big.gstr9cdata.audited_data.table7.tax_turn_adj) * 100) / 100;
    ok('270168546.6 is two decimals (the case that stopped a client\'s JSON)', !J.validateGstr9cPortalJson(big).some((m) => m.includes('decimals')), J.validateGstr9cPortalJson(big).join('; '));
  }
  // A client with no 9C has no such lines.
  ok('no 9C: no tie lines', !E.computeWorkings(D.emptyDocs(), { ...ctxL, no9c: true }).diffs.some((x) => x.key.startsWith('gstr9c.5Q') || x.key.startsWith('gstr9c.9Q') || x.key.startsWith('gstr9c.g9filed')));
}

// 8a. 26 Dec 2026, the case that showed it: Table 9 IGST payable edited to 95,891.02 (the portal's 99,755 less
// 3,863.98 of last year's tax), paid 99,755. 9Q carries the payable, so 9R is only what the books owe above it.
{
  const d = D.emptyDocs();
  d.portal.gstr9Meta.source = 'upload';
  d.portal.gstr9.table9.igst = { payable: 99755, cash: 26737, itcI: 73018, itcC: 0, itcS: 0, itcX: 0 };
  d.portal.gstr9.table9.cgst = { payable: 7382444, cash: 2339895, itcI: 3011808, itcC: 2030741, itcS: 0, itcX: 0 };
  d.gstr9.t9Payable = { igst: 95891.02, cgst: null, sgst: null, cess: null };
  Object.assign(d.gstr9.t14, { cgst: { payable: 37042, paid: 37042 } });
  d.gstr9c.t9.E = { t: 0, i: 97226.42, c: 7419473.55, s: 0, x: 0 };
  const w = E.computeWorkings(d, ctx);
  eq('9Q IGST = Table 9 payable as edited', w.gstr9c.t9.Q.i, 95891.02);
  eq('9R IGST = payable less books, last year\'s tax left out', w.gstr9c.t9.R.i, -1335.4);
  eq('9Q CGST = Table 9 payable + Table 14 paid', w.gstr9c.t9.Q.c, 7419486);
  eq('9R CGST', w.gstr9c.t9.R.c, 12.45);
  eq('Table 9 payable vs paid still shows the excess paid', w.g9.t9.igst.diff, -3863.98);
}

// 8b. 10 Dec 2026: 5Q, 7F, 9Q, 12E and 14S come only from the filed GSTR-9 pulled from the portal (the 9C
// utility's help names these five as "derived from GSTR-9"); nothing typed moves them.
{
  // The pulled return, as the extension 0.21.2 keeps it (gst_filed_returns GSTR9_FILED).
  const row = {
    arn: 'AA2712250000001', filed_date: '2026-11-20', status: 'Filed', pulled_at: '2026-12-10T08:00:00Z',
    summary: {
      fp: '032026',
      table7: { net_itc_aval: { iamt: 100.5, camt: 2000.25, samt: 2000.25, csamt: 0 }, tab6o: { iamt: 0, camt: 0, samt: 0, csamt: 0 } },
      g9cSections: {
        table4: { b2b: { txval: 1000000.34, camt: 90000, samt: 90000 }, b2c: { txval: 50000 }, rchrg: { txval: 20000 }, ecom: { txval: 0 }, cr_nt: { txval: 10000 }, dr_nt: { txval: 0 }, amd_pos: { txval: 0 }, amd_neg: { txval: 0 } },
        table5: { zero_rtd: { txval: 0 }, exmt: { txval: 5000 }, nil: { txval: 0 }, non_gst: { txval: 1000 }, cr_nt: { txval: 0 } },
        table9: { camt: { txpyble: 90000, txpaid_cash: 40000, tax_paid_itc_camt: 50000 }, samt: { txpyble: 90000, txpaid_cash: 40000, tax_paid_itc_samt: 50000 }, iamt: { txpyble: 0 }, csamt: { txpyble: 0 } },
        table10: { dbn_amd: { txval: 300, camt: 27, samt: 27 }, cdn_amd: { txval: 100.1, camt: 9, samt: 9 } },
        _read: { table14: { sec: 'TABLE14', state: 'none' } },
      },
    },
  };
  const t = F.filedG9Ties(row, FY);
  // 4N = 1,000,000.34 + 50,000 + 20,000 − 10,000 = 1,060,000.34; 5M = 6,000; 5N = 4N + 5M − 4G = 1,046,000.34.
  eq('parser: 5Q = 5N + 10 − 11', t.turnover, 1046000.34 + 300 - 100.1);
  eq('parser: 7F = 4N − 4G − 4G1 + 10 − 11', t.taxable, 1060000.34 - 20000 + 300 - 100.1);
  eq('parser: 9Q CGST = Table 9 tax payable + Table 14 paid (nil: "No Records found")', t.paid.c, 90000);
  eq('parser: 12E / 14S = 7J (IGST)', t.itc.i, 100.5);
  ok('parser: nothing unread', t.unread.length === 0, t.unread.join(', '));
  const tNo14 = F.filedG9Ties({ ...row, summary: { ...row.summary, g9cSections: { ...row.summary.g9cSections, _read: {} } } }, FY);
  ok('parser: Table 14 not read → 9Q not taken, Table 14 named', tNo14.paid === null && tNo14.unread.includes('Table 14'));
  // 26 Dec 2026: 9Q reads the tax payable, not the paid, when the two differ (form instruction to 9Q).
  const t9As = (iamt, table14) => F.filedG9Ties({ ...row, summary: { ...row.summary, g9cSections: { ...row.summary.g9cSections, table9: { ...row.summary.g9cSections.table9, iamt }, ...(table14 ? { table14 } : {}) } } }, FY);
  eq('parser: 9Q IGST is the filed payable, not the paid', t9As({ txpyble: 95891.02, txpaid_cash: 26737, tax_paid_itc_iamt: 73018 }).paid.i, 95891.02);
  eq('parser: 9Q adds Table 14 paid, not its payable', t9As({ txpyble: 100 }, { iamt: { txpyble: 30, txpaid: 20 }, camt: {}, samt: {}, csamt: {} }).paid.i, 120);
  const tNoPay = t9As({ txpaid_cash: 26737 });
  ok('parser: a Table 9 head without its payable is unread, never nil', tNoPay.paid === null && tNoPay.unread.includes('Table 9'));
  ok('parser: a failed pull carries no figures', F.filedG9Ties({ ...row, status: 'PULL FAILED: x' }, FY).turnover === null);
  // Om Realty (10 Dec 2026, builder on no ITC): the portal's Table 7 had every row at 0 and no
  // net_itc_aval / tot_itc_revd; it is filed nil, not "did not come back".
  const z = { iamt: 0, camt: 0, samt: 0, csamt: 0 };
  const nilT7 = { sec17: z, tab6o: z, rule37: z, rule37A: z, rule38: z, rule39: z, rule42: z, rule43: z, status: 'P', editable: 'Y', revsl_tran1: { camt: 0, samt: 0 }, revsl_tran2: { camt: 0, samt: 0 } };
  const tNil = F.filedG9Ties({ ...row, summary: { ...row.summary, table7: nilT7 } }, FY);
  ok('parser: a filed nil Table 7 with no totals gives 7J = 0, not unread', !!tNil.itc && tNil.itc.i === 0 && tNil.itc.c === 0 && !tNil.unread.includes('Table 7'), JSON.stringify(tNil.itc) + ' ' + tNil.unread.join());
  // Rows without totals: 7J = 6O − (7A to 7H, "other" included).
  const tRows = F.filedG9Ties({ ...row, summary: { ...row.summary, table7: { ...nilT7, tab6o: { iamt: 3110.48, camt: 142640.28, samt: 142640.28, csamt: 0 }, rule42: { iamt: 0, camt: 40.28, samt: 40.28, csamt: 0 }, other: [{ desc: 'OTHER REVERSAL', iamt: 1555.48, camt: 0, samt: 0, csamt: 0 }] } } }, FY);
  ok('parser: 7J = 6O less the sum of Table 7 rows', tRows.itc.i === 1555 && tRows.itc.c === 142600 && tRows.itc.s === 142600, JSON.stringify(tRows.itc));
  ok('parser: no Table 7 at all is unread', F.filedG9Ties({ ...row, summary: { ...row.summary, table7: undefined } }, FY).unread.includes('Table 7'));
  // 22 Dec 2026: a return filed with nothing in Tables 10 to 13 comes back read, but without its rows.
  // They are nil only when the answer's own total turnover equals 5N (1,046,000.34 here).
  const t10As = (table10) => F.filedG9Ties({ ...row, summary: { ...row.summary, g9cSections: { ...row.summary.g9cSections, table10 } } }, FY);
  const bare = { tab4n: { txval: 1060000.34 }, tab4g: { txval: 20000 }, tab5m: { txval: 6000 }, status: 'P', editable: 'Y' };
  const tBare = t10As({ ...bare, total_turnover: { txval: 1046000.34 } });
  ok('parser: Table 10 rows left out, total = 5N: nil, 5Q = 5N and 7F = 4N − 4G', tBare.unread.length === 0 && tBare.parts.t10 === 0 && tBare.parts.t11 === 0 && tBare.turnover === 1046000.34 && tBare.taxable === 1040000.34, JSON.stringify(tBare));
  for (const [what, t10] of [['total ≠ 5N', { ...bare, total_turnover: { txval: 1046300.34 } }], ['no total', bare], ['ITC rows only, no total', { ...bare, itc_rvsl: { camt: 0 }, itc_availd: { camt: 0 } }], ['one row left out, total ≠', { ...bare, dbn_amd: { txval: 300 }, total_turnover: { txval: 1046200.34 } }]]) {
    const x = t10As(t10);
    ok(`parser: Table 10 rows left out, ${what}: unread, never nil`, x.turnover === null && x.taxable === null && x.unread.join() === 'Tables 10 and 11', JSON.stringify(x));
  }
  eq('parser: one row left out, total agrees: read', t10As({ ...bare, dbn_amd: { txval: 300 }, total_turnover: { txval: 1046300.34 } }).turnover ?? -1, 1046300.34);
  ok('parser: an old pull (no sections) gives 12E only', (() => { const o = F.filedG9Ties({ ...row, summary: { table7: row.summary.table7 } }, FY); return o.turnover === null && o.taxable === null && o.paid === null && !!o.itc; })());

  const d = D.emptyDocs();
  // Typed over in every old way: none of it is read any more.
  d.gstr9c.t5Q = 1; d.gstr9c.t7F = 2; d.gstr9c.t9Q = { i: 3, c: 3, s: 3, x: 3 };
  d.gstr9c.filedG9 = { turnover: 4, paid: { i: 5, c: 5, s: 5, x: 5 } };
  const w = E.computeWorkings(d, { ...ctx, filedG9: t });
  eq('5Q is the pulled figure, whatever was typed', w.gstr9c.t5.Q, t.turnover);
  eq('7F is the pulled figure, whatever was typed', w.gstr9c.t7.F, t.taxable);
  eq('9Q CGST is the pulled figure, whatever was typed', w.gstr9c.t9.Q.c, t.paid.c);
  eq('12E IGST is the pulled 7J', w.gstr9c.t12.E.i, 100.5);
  eq('14S CGST is the pulled 7J', w.gstr9c.t14.S.c, 2000.25);
  ok('pulled: no pull line open', !w.diffs.some((x) => x.key.startsWith('gstr9c.g9filed.') && x.open));
  ok('pulled: 5Q / 9Q tie lines closed', !w.diffs.some((x) => (x.key === 'gstr9c.5Q' || x.key === 'gstr9c.9Q') && x.open));
  ok('pulled: working vs filed shown for 7F and 7J', !!w.diffs.find((x) => x.key === 'gstr9c.g9vsfiled.taxable') && !!w.diffs.find((x) => x.key === 'gstr9c.g9vsfiled.itc'));
  const b = J.buildGstr9cPortalJson({ gstin: GSTIN, financialYear: FY, workings: w, doc: d.gstr9c, today: new Date(2026, 11, 10) });
  ok('pulled: JSON has no G9FILED / G9TIE', !rules(b).some((r) => r === 'G9FILED' || r === 'G9TIE'), JSON.stringify(b.checks.filter((c) => c.severity === 'error')));
  if (b.payload) {
    const a = b.payload.gstr9cdata.audited_data;
    eq('JSON annul_turn_decl = pulled 5Q', a.table5.annul_turn_decl, t.turnover);
    eq('JSON tax_turn_annul = pulled 7F', a.table7.tax_turn_annul, t.taxable);
    eq('JSON tot_amt_paid CGST = pulled 9Q', a.table9.tot_amt_paid.cgst, t.paid.c);
    eq('JSON itc_claim = pulled 7J total', a.table12.itc_claim, 100.5 + 2000.25 + 2000.25);
  }

  // Not pulled (GSTR-9 not filed yet): the working's figures show as provisional; the lines do not stop
  // Mark prepared / Verify (not open), the lock waits (g9Tie.missing), and the JSON is refused (11 Dec 2026).
  const wn = E.computeWorkings(d, ctx);
  ['5Q', '7F', '9Q', '12E'].forEach((c) => ok(`not pulled: ${c} provisional, not open`, !!wn.diffs.find((x) => x.key === `gstr9c.g9filed.${c}` && !x.open && x.mustTie === E.G9_PROVISIONAL_NOTE)));
  ok('not pulled: still missing (only the JSON waits)', wn.gstr9c.g9Tie.missing === true && !wn.gstr9c.g9Tie.legacy);
  {
    const b = J.buildGstr9cPortalJson({ gstin: GSTIN, financialYear: FY, workings: wn, doc: d.gstr9c });
    ok('not pulled: G9FILED does not count against Mark prepared', b.awaitingFiledG9 > 0 && J.prepareJsonErrors(b) === b.errors - b.awaitingFiledG9);
  }
  eq('not pulled: 5Q shows the working, not what was typed', wn.gstr9c.t5.Q, wn.gstr9c.g9Tie.working.turnover);
  eq('not pulled: 7F shows the working, not what was typed', wn.gstr9c.t7.F, wn.gstr9c.g9Tie.working.taxable);
  ok('not pulled: JSON refused (G9FILED)', rules(J.buildGstr9cPortalJson({ gstin: GSTIN, financialYear: FY, workings: wn, doc: d.gstr9c })).includes('G9FILED'));
  ok('not pulled: the status says Pull', E.diffStatus(wn.diffs.find((x) => x.key === 'gstr9c.g9filed.7F'), 0).label === 'Provisional · GSTR-9 not filed');
  // Another year's pull is never read.
  ok('another FY\'s pull is ignored', !!E.computeWorkings(d, { ...ctx, filedG9: { ...t, financialYear: '2024-25' } }).diffs.find((x) => x.key === 'gstr9c.g9filed.5Q'));
  // Locked before 10 Dec 2026: keeps the typed figures.
  ok('legacy cut-off: locked before keeps typed', F.g9TieLegacyFor({ status: 'locked', locked_at: '2026-12-01T00:00:00Z' }) && !F.g9TieLegacyFor({ status: 'locked', locked_at: '2026-12-11T00:00:00Z' }) && !F.g9TieLegacyFor({ status: 'in_progress', locked_at: null }));
  eq('legacy: typed 5Q still read', E.computeWorkings(d, { ...ctx, filedG9: t, g9TieLegacy: true }).gstr9c.t5.Q, 1);
}

// 9. The file the utility wrote on 2 Dec 2026 (Elenza Arista, FY 2025-26; our JSON imported into
// v2.9 and generated again), which the portal took straight. Our file of the same figures was
// refused (RT-SCVU101); it differed only by "rev_sup_ecom": 0 in table7 and no table14.
{
  const UTILITY = {"gstr9cdata":{"audited_data":{"gstin":"27AAAAA0000A1Z5","fp":"032026","act_name":"Income Tax Act, 1961","table5":{"turnovr":0,"unbil_rev_beg":0,"unadj_adv_end":105332951,"dmd_sup":0,"crd_nts_issued":0,"trd_dis":0,"turnovr_apr_jun":0,"unbil_rev_end":0,"unadj_adv_beg":29744500,"crd_note_acc":0,"adj_dta":0,"turnovr_comp":0,"adj_turn_sec":0,"adj_turn_fef":0,"adj_turn_othrsn":0,"annul_turn_adj":75588451,"annul_turn_decl":77783451.34,"unrec_turnovr":2195000.34},"table6":{"rsn":[{"number":"RSN1","desc":"The difference of Amount 21,95,000 arises on account of refunds made to members whose bookings were"},{"number":"RSN2","desc":"cancelled."}]},"table7":{"annul_turn_adj":75588451,"othr_turnovr":25927817.34,"zero_sup":0,"rev_sup":0,"tax_turn_adj":49660633.66,"tax_turn_annul":51855634,"unrec_tax_turn":2195000.34},"table8":{"rsn":[{"number":"RSN1","desc":"The difference of Amount 21,95,000 arises on account of refunds made to members whose bookings were"},{"number":"RSN2","desc":"cancelled."}]},"table9":{"rate":[{"tax_val":1940288,"cgst":174625.92,"sgst":174625.92,"igst":0,"cess":0,"desc":"18RC"},{"tax_val":51855634,"cgst":512517.26,"sgst":512517.26,"igst":0,"cess":0,"desc":"Others"}],"tot_amt_payable":{"cgst":687143.18,"sgst":687143.18,"igst":0,"cess":0},"tot_amt_paid":{"cgst":525116.93,"sgst":525116.93,"igst":0,"cess":0},"unrec_amt":{"cgst":-162026.25,"sgst":-162026.25,"igst":0,"cess":0}},"table10":{"rsn":[{"number":"RSN1","desc":"RCM regards to 80-20 working paid through DRC in the FY 2026-27"}]},"table11":{"rate":[{"tax_val":0,"cgst":0,"sgst":0,"igst":0,"cess":0,"desc":"5"},{"tax_val":0,"cgst":0,"sgst":0,"igst":0,"cess":0,"desc":"6"},{"tax_val":0,"cgst":0,"sgst":0,"igst":0,"cess":0,"desc":"12"},{"tax_val":0,"cgst":0,"sgst":0,"igst":0,"cess":0,"desc":"18"},{"tax_val":0,"cgst":0,"sgst":0,"igst":0,"cess":0,"desc":"28"},{"tax_val":0,"cgst":0,"sgst":0,"igst":0,"cess":0,"desc":"40"},{"tax_val":0,"cgst":0,"sgst":0,"igst":0,"cess":0,"desc":"3"},{"tax_val":0,"cgst":0,"sgst":0,"igst":0,"cess":0,"desc":"0.25"},{"tax_val":0,"cgst":0,"sgst":0,"igst":0,"cess":0,"desc":"0.1"},{"tax_val":0,"cgst":0,"sgst":0,"igst":0,"cess":0,"desc":"Others"}],"oth_ecom":{"cgst":0,"sgst":0,"igst":0,"cess":0},"inter":{"cgst":0,"sgst":0,"igst":0,"cess":0},"late_fee":{"cgst":0,"sgst":0,"igst":0,"cess":0},"pen":{"cgst":0,"sgst":0,"igst":0,"cess":0},"oth":{"cgst":0,"sgst":0,"igst":0,"cess":0}},"table12":{"itc_avail":0,"itc_book_earl":0,"itc_book_curr":0,"itc_avail_audited":0,"itc_claim":0,"unrec_itc":0},"table14":{"tot_elig_itc":{"itc_avail":0},"itc_claim":{"itc_avail":0},"unrec_itc":{"itc_avail":0}},"table16":{"cgst":0,"sgst":0,"igst":0,"cess":0,"inter":0,"pen":0},"add_liab":{}}}};
  const probs = J.validateGstr9cPortalJson(UTILITY);
  ok('the utility\'s accepted file passes the schema check', probs.length === 0, probs.join('; '));
  const ours = structuredClone(UTILITY);
  delete ours.gstr9cdata.audited_data.table14;
  ours.gstr9cdata.audited_data.table7 = { ...ours.gstr9cdata.audited_data.table7 };
  const t7 = ours.gstr9cdata.audited_data.table7;
  ours.gstr9cdata.audited_data.table7 = { annul_turn_adj: t7.annul_turn_adj, othr_turnovr: t7.othr_turnovr, zero_sup: t7.zero_sup, rev_sup: t7.rev_sup, rev_sup_ecom: 0, tax_turn_adj: t7.tax_turn_adj, tax_turn_annul: t7.tax_turn_annul, unrec_tax_turn: t7.unrec_tax_turn };
  const p2 = J.validateGstr9cPortalJson(ours);
  ok('the refused shape is caught: no table14', p2.some((m) => m.includes('table14: missing')), p2.join('; '));
  ok('the refused shape is caught: rev_sup_ecom at nil', p2.some((m) => m.includes('rev_sup_ecom')), p2.join('; '));

  // The builder writes the utility's shape: same keys, same order, at every level.
  const b = build(D.emptyDocs());
  const a = b.payload.gstr9cdata.audited_data;
  ok('table7 has no rev_sup_ecom at nil, keys in the utility\'s order', Object.keys(a.table7).join() === Object.keys(UTILITY.gstr9cdata.audited_data.table7).join(), Object.keys(a.table7).join());
  ok('table14 written at nil, as the utility', JSON.stringify(a.table14) === JSON.stringify(UTILITY.gstr9cdata.audited_data.table14), JSON.stringify(a.table14));
  const shape = (o) => (Array.isArray(o) ? o.map(shape) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, shape(v)])) : typeof o);
  const strip = (x) => { const y = structuredClone(x.gstr9cdata.audited_data); ['table6', 'table8', 'table10', 'table9'].forEach((k) => delete y[k]); return y; };
  const order = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).map((k) => k + ':' + order(o[k])).join(',') : '');
  ok('every other table: the utility\'s keys in its order', order(shape(strip(b.payload))) === order(shape(strip(UTILITY))), order(shape(strip(b.payload))));
  ok('top-level keys in the utility\'s order (reasons tables aside)', Object.keys(a).join() === Object.keys(UTILITY.gstr9cdata.audited_data).filter((k) => !['table6', 'table8', 'table10'].includes(k)).join(), Object.keys(a).join());

}

// The tie gate (11 Dec 2026): the JSON waits while a line is open or untied, without stopping Mark prepared.
{
  const d = D.emptyDocs();
  d.sales.partA = [{ id: 'a1', ledger: 'Sales 18%', taxable: 100000, igst: 0, cgst: 9000, sgst: 9000, cess: 0, category: 'b2c' }];
  const w = E.computeWorkings(d, withPulled(d));
  const notTied = w.diffs.filter((x) => x.open || x.untied).length;
  const b = J0.buildGstr9cPortalJson({ gstin: GSTIN, financialYear: FY, workings: w, doc: d.gstr9c, today: new Date(2026, 10, 23) });
  ok('tie gate: a working that does not tie writes no JSON', notTied === 0 || (b.errors > 0 && b.awaitingTie > 0 && b.payload === null), `${notTied} not tied, ${b.errors} errors`);
  ok('tie gate: BOOKSTIE errors do not count against Mark prepared', J0.prepareJsonErrors(b) === b.errors - b.awaitingFiledG9 - b.awaitingTie);
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nall GSTR-9C JSON checks passed');
