#!/usr/bin/env node
// 14 Help (30 Dec 2026; docs/GSTR9_9C_WORKINGS.md §58): what is listed, what each correction writes, its undo, and what the
// assistant's answer may and may not do. The list holds nothing up: no gate reads it.
//
//   node scripts/verify-gstr9-help.mjs
import { buildSync } from 'esbuild';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false, alias: { '@supabase/supabase-js': 'node:util' } });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const [E, D, H, C, R] = await Promise.all(['src/lib/gstr9/engine.ts', 'src/lib/gstr9/defaults.ts', 'src/lib/gstr9/help.ts', 'src/lib/gstr9/helpCase.ts', 'supabase/functions/gst-assistant/helpReview.ts'].map(load));

let failed = 0;
const is = (label, got, want = true) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`);
};
const T = (i = 0, c = 0, s = c, x = 0) => ({ i, c, s, x });
const ctx = { clientName: 'TEST', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, no9c: false };
const see = (docs, o = {}) => { const workings = E.computeWorkings(docs, { ...ctx, ...o.ctx }); return { workings, list: H.buildHelp({ docs, workings, hsnRequired: false, ...o }) }; };
const find = (r, id) => r.list.find((f) => f.id === id);
const sale = (id, o) => ({ id, ledger: 'Sales', category: 'b2b', supplyType: 'inter', rate: 18, taxable: 100000, igst: 18000, cgst: 0, sgst: 0, cess: 0, ...o });
const buy = (id, o) => ({ id, ledger: 'Purchase', section: 'purchase', supplyType: 'inter', rate: 18, head: null, taxable: 100000, igst: 18000, cgst: 0, sgst: 0, cess: 0, ...o });
const all = { readOnly: false, canEditSource: true, canEditHsn: true, canEditReasons: true, can: () => true };
const freeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(freeze); } return o; };

is('an empty working lists nothing', see(D.emptyDocs()).list.length, 0);

// Ledgers.
{
  const d = D.emptyDocs();
  d.sales.partA = [sale('a', { rate: 12 }), sale('b', { supplyType: 'intra', ledger: 'Local' }), sale('c', { ledger: 'Same', taxable: 5000, igst: 900 }), sale('d', { ledger: 'same', taxable: 5000, igst: 900 }),
    sale('e', { ledger: 'Export', category: 'exp_wp', supplyType: 'intra', igst: 0, cgst: 9000, sgst: 9000 })];
  d.purchases.rows = [buy('p', { ledger: 'Stationery', supplyType: 'intra', igst: 0, cgst: 9000, sgst: 8000, rate: 17 })];
  freeze(d);
  const r = see(d);
  const rate = find(r, 'sales.rate.a');
  is('a wrong rate is offered the rate of the tax', rate?.fixes[0]?.writes, [{ doc: 'sales', path: ['partA', '#a', 'rate'], value: 18 }]);
  const after = H.applyWrites(d, rate.fixes[0].writes);
  is('the correction writes that row only', [after.sales.partA[0].rate, after.sales.partA.slice(1)], [18, d.sales.partA.slice(1)]);
  is('other sheets are the same object', after.purchases === d.purchases);
  is('the finding goes when it is corrected', !find(see(after), 'sales.rate.a'));
  is('undo puts back what was there', H.applyWrites(after, H.undoWrites(d, rate.fixes[0].writes)), d);
  is('undo is offered while the value stands', H.stillAsWritten(after, rate.fixes[0].writes));
  const later = H.applyWrites(after, [{ doc: 'sales', path: ['partA', '#a', 'rate'], value: 5 }]);
  is('and not after somebody changed it', H.stillAsWritten(later, rate.fixes[0].writes), false);
  is('IGST on a within-State ledger', find(r, 'sales.head.b')?.fixes[0]?.writes[0].value, 'inter');
  const twice = find(r, 'sales.twice.d');
  const once = H.applyWrites(d, twice.fixes[0].writes);
  is('a ledger entered twice: the second row goes', once.sales.partA.map((x) => x.id), ['a', 'b', 'c', 'e']);
  is('its undo brings the row back', H.applyWrites(once, H.undoWrites(d, twice.fixes[0].writes)).sales.partA.some((x) => x.id === 'd'));
  is('an export with CGST has no automatic correction', find(r, 'sales.export.e')?.fixes, []);
  is('CGST and SGST that differ', !!find(r, 'purchases.cs.p'));
  is('a read only working refuses the correction', !!H.fixRefusal(d, rate.fixes[0], { ...all, readOnly: true, canEditHsn: false, canEditReasons: false }));
  is('and an open one does not', H.fixRefusal(d, rate.fixes[0], all), null);
  const p = H.previewFix(d, r.workings, twice.fixes[0].writes);
  is('the preview is the working recomputed, nothing written', [Array.isArray(p.closes), d.sales.partA.length], [true, 5]);

  // "Not a mistake".
  const m = { [rate.id]: { sig: rate.sig, reason: 'As in the books', by: 'T', at: '' } };
  is('a mark sets a finding aside', !!H.setAside(rate, m));
  is('not once it reads differently', H.setAside({ ...rate, sig: 'other' }, m), null);
  is('never an open difference', H.setAside({ ...rate, level: 'open' }, m), null);

  // What the assistant is asked and what of its answer is used.
  const ask = C.helpAsk(d, r.workings, r.list, true);
  const S = (id) => ask.ledgers.find((l) => l.id === id).ref;
  const req = R.parseHelpRequest({ clientId: '11111111-1111-4111-8111-111111111111', case: ask });
  is('the request is read', [req.financialYear, req.ledgers.length, req.findings.length], ['2025-26', ask.ledgers.length, ask.findings.length]);
  const said = R.validateHelp({
    summary: 'Correct the rate first.', order: [rate.id, 'made-up'],
    items: [{ id: rate.id, why: 'The tax is 18% of the value.', pick: 'rate', ready: 'A remark nobody asked for.' }, { id: twice.id, why: 'It adds up to ₹99,999.', pick: 'invented', ready: '' }, { id: 'made-up', why: 'x', pick: '', ready: '' }],
    extra: [
      { step: 'purchases', title: 'Stationery is under purchases', what: 'It is an expense.', change: { ref: S('p'), field: 'section', to: 'expense' } },
      { step: 'purchases', title: 'A change of an amount', what: 'Not allowed.', change: { ref: S('p'), field: 'taxable', to: '5' } },
      { step: 'nowhere', title: 'x', what: 'y' },
    ],
  }, req);
  is('an unknown finding, an invented correction and an unknown amount are left out', [said.order, said.items], [[rate.id], [{ id: rate.id, sig: rate.sig, why: 'The tax is 18% of the value.', pick: 'rate', ready: '' }]]);
  is('a change of a figure has no button', said.extra.map((x) => x.change?.field ?? null), ['section', null]);
  const items = C.helpItems(d, r.list, said, false);
  const ai = items.find((x) => x.ai && x.fixes.length);
  is('its own correction moves the ledger', H.applyWrites(d, ai.fixes[0].writes).purchases.rows[0].section, 'expense');
  is('every finding of the app is still listed', r.list.every((f) => items.some((x) => x.id === f.id && x.level === f.level && x.what === f.what)));
  const moved = H.applyWrites(d, ai.fixes[0].writes);
  is('once done it is no longer listed', C.helpItems(moved, see(moved).list, said, false).some((x) => x.ai && x.fixes.length), false);
  is('the rest of the answer still stands', C.helpItems(moved, see(moved).list, said, false).find((x) => x.id === rate.id)?.pick, 'rate');
  is('ids fit what a mark accepts', items.every((x) => !('error' in R.parseMark({ clientId: req.clientId, financialYear: '2025-26', id: x.id, sig: x.sig, reason: 'It is right' }))));
}

// Portal figures typed over.
{
  const d = D.emptyDocs();
  d.portal.months.apr.itc4aTotal = T(500, 0);
  d.portal.system = { 'months.apr.itc4aTotal.i': 700 };
  d.portal.manual = { ...(d.portal.manual ?? {}), 'months.apr.itc4aTotal.i': { by: 'T', at: '' } };
  const r = see(d);
  const f = r.list.find((x) => x.lineKey?.startsWith('typed.'));
  if (f) {
    const back = H.applyWrites(d, f.fixes[0].writes);
    is('a typed portal cell goes back to the portal', [back.portal.months.apr.itc4aTotal.i, back.portal.system], [700, {}]);
    is('and needs the source duty', !!H.fixRefusal(d, f.fixes[0], { ...all, canEditSource: false }) || !see(back).list.some((x) => x.id === f.id));
  } else is('a typed portal cell is listed', false);
}

// Months.
is('two digits interchanged', H.typingSlip(123456.78, 124356.78), 'two digits look interchanged');
is('a zero too many', !!H.typingSlip(1234500, 123450));
is('two unlike amounts are no slip', H.typingSlip(123456, 987654), null);
{
  const d = D.emptyDocs();
  d.duties_input.months.apr.purchase = T(50000, 0);
  d.portal.months.apr.itc4aTotal = T(0, 25000); d.portal.months.apr.itcExclRcm = T(0, 25000);
  d.portal.monthMeta.apr = { source: 'extension', status: 'Filed' };
  d.duties_input.months.may.purchase = T(50000, 0);
  const r = see(d);
  is('IGST and CGST / SGST interchanged', !!find(r, 'swap.dti.apr'));
  is('two months with the same figures', !!find(r, 'same.input.may'));

  const rent = D.emptyDocs();
  rent.duties_output.months.apr.sales = T(0, 9000); rent.duties_output.months.may.sales = T(0, 9000);
  rent.portal.months.apr.outward = { ...rent.portal.months.apr.outward, ...T(0, 9000) };
  is('the same figures are listed only beside a difference', see(rent).list.filter((x) => x.id.startsWith('same.')).every((x) => see(rent).workings.diffs.some((y) => /^dto\.(apr|may)$/.test(y.key))));

  // A remark: listed for its words or effect, never for missing proof.
  d.duties_input.months.may.purchase = T(0);
  const line = see(d).workings.diffs.find((x) => x.key === 'dti.year');
  const withText = (text) => { const c = structuredClone(d); c.justifications.lines['dti.year'] = { text, disposition: 'other', diffAt: line.diff, by: 'T', at: '' }; return see(c, { remarkFloors: [] }).list.find((x) => x.lineKey === 'dti.year' && x.id.startsWith('line.')); };
  is('blanks in a saved remark are listed', !!withText('Reversed by DRC-03 [ARN] on [date].'));
  is('no finding says that proof is missing', see(d).list.every((x) => !/proof|attach|evidence/i.test(x.what)));
}

// GSTR-9C: a person writes the remark.
{
  const d = D.emptyDocs();
  d.sales.partA = [sale('a')]; d.sales.auditReportTotal = 500000;
  const r = see(d);
  const nine = r.list.filter((x) => x.lineKey?.startsWith('gstr9c.'));
  is('no GSTR-9C line may be given words', nine.every((x) => x.remark !== 'reason'));
  const ask = C.helpAsk(d, r.workings, r.list, true);
  is('and the assistant is told so', ask.findings.filter((x) => x.id.startsWith('line.gstr9c.')).every((x) => !x.mayWrite && !x.reasons.length));
  is('nothing of 9C where it is not enabled', see(d, { ctx: { no9c: true } }).list.some((x) => x.step === 'gstr9c'), false);
}

// Table 17 against the portal's own rows.
{
  const d = D.emptyDocs();
  d.portal.gstr9.table4.b2b = { t: 100000, i: 18000, c: 0, s: 0, x: 0 };
  const w = E.computeWorkings(d, ctx);
  const want = w.g9.t5.N.t - w.g9.t5.F.t;
  const row = (id, taxable) => ({ id, hsn: '8483', description: 'Shaft', uqc: 'NOS', qty: 1, taxable, rate: 18, i: 0, c: 0, s: 0, x: 0 });
  const portalHsn = { read: { rows: [row('n1', want)], taxable: want }, pulledAt: null };
  const r = H.buildHelp({ docs: d, workings: w, hsnRequired: true, portalHsn });
  const f = r.find((x) => x.id === 'hsn.t17');
  is('Table 17 is filled from the portal where that ties', [want > 0, f?.fixes[0]?.id], [true, 'hsn-portal']);
  if (f?.fixes[0]) { const a = H.applyWrites(d, f.fixes[0].writes); is('and then it ties', H.buildHelp({ docs: a, workings: E.computeWorkings(a, ctx), hsnRequired: true, portalHsn }).some((x) => x.id === 'hsn.t17'), false); }
}

// Nothing that signs, locks or exports reads the list.
const files = (dir) => readdirSync(dir).flatMap((n) => { const p = path.join(dir, n); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : []; });
const readers = files(path.join(root, 'src')).filter((p) => /gstr9\/help['"]|gstr9\/helpCase|\/help'|HelpProvider/.test(readFileSync(p, 'utf8'))).map((p) => path.relative(root, p));
is('nothing that signs, locks or exports reads the list', readers.filter((p) => /signoff|lock|selfCheck|engine|export|json|review/i.test(path.basename(p))), []);

console.log(failed ? `\n${failed} FAILED` : '\nAll passed');
process.exit(failed ? 1 : 0);
