#!/usr/bin/env node
// Checks Import 2B against the portal's GSTR-2B (src/lib/twobPortalCheck.ts).
//   node scripts/verify-twob-portal-check.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { build } = createRequire(path.join(root, 'package.json'))('esbuild');
const out = await build({ entryPoints: [path.join(root, 'src/lib/twobPortalCheck.ts')], bundle: true, write: false, format: 'esm', platform: 'node', alias: { '@': path.join(root, 'src') },
  plugins: [{ name: 's', setup(b) { b.onResolve({ filter: /^@\/integrations\/supabase\/client$/ }, () => ({ path: 's', namespace: 's' })); b.onLoad({ filter: /.*/, namespace: 's' }, () => ({ contents: 'export const supabase = {};' })); } }] });
const { checkTwobAgainstPortal, checkHeadline } = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);

const A = '24AAAAA0000A1Z5'; const B = '24BBBBB0000B1Z5';
const pInv = (inum, igst, more = {}) => ({ inum, dt: '05-10-2026', txval: igst * 5, igst, cgst: 0, sgst: 0, cess: 0, rev: 'N', itcavl: 'Y', ...more });
const pNt = (ntnum, igst, typ = 'C', more = {}) => ({ ntnum, typ, dt: '06-10-2026', txval: igst * 5, igst, cgst: 0, sgst: 0, cess: 0, rev: 'N', itcavl: 'Y', ...more });
const sup = (ctin, k, docs, more = {}) => ({ ctin, trdnm: `Supplier ${ctin[2]}`, supprd: '102026', [k]: docs, ...more });
const avl = (nonrevsup, othersup = 0, imports = 0, revsup = 0) => {
  const h = (igst) => ({ igst, cgst: 0, sgst: 0, cess: 0 });
  return { itcavl: { nonrevsup: h(nonrevsup), othersup: h(othersup), imports: h(imports), revsup: h(revsup) } };
};
const row = (docdata, itcsumm, more = {}) => ({ status: 'Generated', updated_at: '2026-11-15T04:00:00Z', pulled_at: '2026-11-15T04:00:00Z', summary: { gstin: 'X', rtnprd: '102026', docdata, itcsumm, ...more } });
const imp = (no, igst, more = {}) => ({ supplier_gstin: A, supplier_name: 'Supplier A', supplier_invoice_number: no, original_doc_number: null, date: '2026-10-05', bucket: 'available', itc_available: true, reverse_charge: false,
  doc_type: 'INVOICE', is_amendment: false, original_doc_type: null, taxable_value: igst * 5, input_igst: igst, input_cgst: 0, input_sgst: 0, cess: 0, itc_action: 'MATCHED', ...more });
const run = (r, docs) => checkTwobAgainstPortal('10/2026', r, docs);
const kinds = (c) => c.lines.map((l) => `${l.kind}:${l.number}`);
let n = 0;
const t = (what, fn) => { fn(); n += 1; console.log(`${what.padEnd(76)} pass`); };

const base = row({ b2b: [sup(A, 'inv', [pInv('INV/001', 100), pInv('INV-2', 200)])], cdnr: [sup(A, 'nt', [pNt('CN1', 30)])] }, avl(300, 30));
const whole = [imp('inv 001', 100), imp('INV2', 200), imp('CN1', 30, { doc_type: 'CREDIT_NOTE' })];

t('the same documents tie, whatever the punctuation', () => { const c = run(base, whole); assert.equal(c.state, 'tie'); assert.match(checkHeadline(c), /3 documents and the tax totals/); });
t('a credit note never imported is missing, and the net ITC is above', () => {
  const c = run(base, whole.slice(0, 2)); assert.deepEqual(kinds(c), ['missing:CN1']); assert.equal(c.lines[0].portalTax, -30); assert.equal(c.totals.diff.igst, 30);
});
t('a document not in the portal 2B', () => { const c = run(base, [...whole, imp('X9', 50)]); assert.deepEqual(kinds(c), ['extra:X9']); assert.equal(c.totals.diff.igst, 50); });
t('amounts differ', () => { const c = run(base, [imp('INV001', 110), ...whole.slice(1)]); assert.deepEqual(kinds(c), ['differs:INV/001']); assert.match(c.lines[0].why, /IGST ₹100 on the portal, ₹110/); });
t('a rupee is not a difference', () => assert.equal(run(base, [imp('INV001', 100.4, { taxable_value: 500 }), ...whole.slice(1)]).state, 'tie'));
t('ITC not available on the portal, available here', () => {
  const c = run(row({ b2b: [sup(A, 'inv', [pInv('I1', 100, { itcavl: 'N' })])] }, avl(0)), [imp('I1', 100)]); assert.match(c.lines[0].why, /not available on the portal/); assert.equal(c.totals.diff.igst, 100);
});
t('the same number in as another kind is one difference, not two', () => {
  const c = run(base, [...whole.slice(0, 2), imp('CN1', 30, { doc_type: 'DEBIT_NOTE' })]); assert.deepEqual(kinds(c), ['differs:CN1']); assert.match(c.lines[0].why, /Credit note on the portal, debit note/);
});
t('another supplier with the same number is not the same document', () => { const c = run(base, [...whole.slice(1), imp('INV001', 100, { supplier_gstin: B })]); assert.deepEqual(kinds(c), ['missing:INV/001', 'extra:INV001']); });
t('two documents of one number: the nearest amounts pair', () => {
  const c = run(row({ b2b: [sup(A, 'inv', [pInv('7', 100), pInv('07', 40)])] }, avl(140)), [imp('7', 40), imp('7', 100)]); assert.equal(c.state, 'tie');
});
const amended = row({ b2ba: [sup(A, 'inv', [pInv('R1', 90, { oinum: 'O1', oidt: '01-09-2026' })])] }, avl(-60), { cpsumm: { b2ba: [{ ctin: A, supprd: '102026', txval: -300, igst: -60, cgst: 0, sgst: 0, cess: 0 }] } });
const am = (more) => imp('R1', 90, { is_amendment: true, original_doc_number: 'O1', ...more });
t('an amendment ties when its base gives the portal\'s change', () => assert.equal(run(amended, [am({ base_taxable_value: 750, base_input_igst: 150 })]).state, 'tie'));
t('a Held amendment: documents tie, the total does not, said why', () => { const c = run(amended, [am({ itc_action: 'HELD' })]); assert.equal(c.lines.length, 0); assert.equal(c.state, 'differs'); assert.equal(c.totals.diff.igst, 150); assert.match(c.notes[0], /Held/); });
t('imports are named and left out of the totals', () => {
  const c = run(row({ b2b: [sup(A, 'inv', [pInv('I1', 100)])], impg: [{ boenum: '1', boedt: '01-10-2026', txval: 1000, igst: 180, cess: 0 }] }, avl(100, 0, 180)), [imp('I1', 100)]);
  assert.equal(c.state, 'tie'); assert.match(c.notes[0], /₹180/);
});
t('reverse charge documents are compared too', () => {
  const r = row({ b2b: [sup(A, 'inv', [pInv('I1', 100), pInv('G1', 5, { rev: 'Y' })])] }, avl(100, 0, 0, 5));
  assert.equal(run(r, [imp('I1', 100), imp('G1', 5, { reverse_charge: true })]).state, 'tie'); assert.deepEqual(kinds(run(r, [imp('I1', 100)])), ['missing:G1']);
});
t('not pulled, not generated, failed, summary only, part read: not compared, with the reason', () => {
  for (const [r, re] of [[null, /has not been pulled/], [{ ...base, summary: {}, status: 'NOT GENERATED' }, /not generated/], [{ ...base, summary: {}, pulled_at: null, status: 'PULL FAILED: login' }, /login/],
    [{ ...base, summary: { gstin: 'X', rtnprd: '102026', fc: 3, itcsumm: avl(1) } }, /summary only \(3 files\)/], [{ ...base, summary: { ...base.summary, _gstk: { problem: 'file 2' } } }, /file 2/]]) {
    const c = run(r, whole); assert.equal(c.state, 'not_compared'); assert.match(checkHeadline(c), /^Not compared with the portal, because/); assert.match(c.reason, re);
  }
});
t('another GSTIN\'s 2B is never compared', () => {
  const c = checkTwobAgainstPortal('10/2026', { ...base, summary: { ...base.summary, gstin: B } }, whole, A); assert.equal(c.state, 'not_compared'); assert.match(c.reason, /another GSTIN/);
});
t('nothing imported is said, not listed as missing', () => { const c = run(base, []); assert.equal(c.state, 'not_compared'); assert.match(c.reason, /lists 3 documents/); });
t('a later failed pull is a caution on the figures compared', () => { const c = run({ ...base, last_error: 'timed out', last_error_at: '2026-12-01T00:00:00Z' }, whole); assert.equal(c.state, 'tie'); assert.match(c.caution, /timed out/); });
console.log(`${n} passed`);
