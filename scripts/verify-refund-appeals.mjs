#!/usr/bin/env node
// Checks what came of a refund after its order (src/lib/refundAppeal.ts, 10 Dec
// 2026): the appeal is paired with the refund whose order its APL-01 names, not
// with a refund it cites; its APL-04 is read; the refund filed on that APL-04
// is found; and the refund's standing says so. The figures are M J Surgical's,
// as the portal holds them (refund AA240725124515C, Apr to Jun 2025).
//
//   node --experimental-strip-types scripts/verify-refund-appeals.mjs
import assert from 'node:assert/strict';

const A = await import('../src/lib/refundAppeal.ts');

let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`ok  ${name}`); };
const heads = (c, s) => ({ cess: { tx: 0, tot: 0 }, cgst: { tx: c, tot: c }, igst: { tx: 0, tot: 0 }, sgst: { tx: s, tot: s }, total: { tx: c + s, tot: c + s } });

// The export refund: its RFD-06 rejected Rs 9,20,307 of Rs 21,84,114.
const original = { arn: 'AA240725124515C', items: [
  { case_id: 'AA240725124515C', folder_section: 'APLCN', reference_number: null, raw_json: { fromRetPrd: '042025', toRetPrd: '062025' } },
  { case_id: 'AA240725124515C', folder_section: 'ORDRS', reference_number: 'ZD240925036738Y', raw_json: { refId: 'ZD240925036738Y', refdt: '11-09-2025' } },
  { case_id: 'AA240725124515C', folder_section: 'ORDRS', reference_number: 'ZD240925036747Z', raw_json: { refId: 'ZD240925036747Z', refdt: '11-09-2025' } },
] };
// The other refund of the quarter (inverted duty), sanctioned in full; the appeal cites its RFD-06 as Annexure 1.
const ids = { arn: 'AA240725124265D', items: [
  { case_id: 'AA240725124265D', folder_section: 'ORDRS', reference_number: 'ZD240925011111A', raw_json: {} },
] };
// The refund filed on the appeal order (ASSORD), sanctioned and paid.
const fresh = { arn: 'AA241126085983Y', items: [
  { case_id: 'AA241126085983Y', folder_section: 'APLCN', reference_number: null, raw_json: {
    refundRsn: 'ASSORD', statutoryOrderDetails: { orderNo: 'ZD241026109467K', orderDate: '30/10/2026', typeOfOrder: 'Appeal', appealAndRevOrderType: 'REFUND' } } },
  { case_id: 'AA241126085983Y', folder_section: 'ORDRS', reference_number: 'ZD241226015794G', raw_json: {} },
] };
const appealItems = [
  { case_id: 'AD241225010791I', folder_section: 'APLCN', reference_number: 'ZD240925036738Y', raw_json: {
    arn: 'AD241225010791I', authdtls: { dt: '11/12/2025' },
    orddtl: { ordnum: 'ZD240925036738Y', orddt: '11/09/2025', ordtyp: 'RFDOR', dispamt: heads(400000, 400000) } } },
  { case_id: 'AD241225010791I', folder_section: 'ORDRS', reference_number: 'ZD241026108660V', raw_json: {
    act_cd: 'APPEL_ORDRS_ADMAP', refid: 'ZD241026108660V', refdt: '30/10/2026', maindocs: [{ dcupdtls: { docName: 'GST APL-02.pdf' } }] } },
  { case_id: 'AD241225010791I', folder_section: 'ORDRS', reference_number: 'ZD241026109467K', raw_json: {
    act_cd: 'APPEL_ORDRS_APLOD', refid: 'ZD241026109467K', refdt: '30/10/2026', displayStatus: 'Modified',
    sdtls: { ordnum: 'ZD240925036738Y', orddt: '11/09/2025', ordsts: 'Modified', declarationSelected: 'Original order is modified by Appellate Authority',
      dispamt: heads(400000, 400000), dtramt: heads(278596, 400000) } } },
];

const appeal = A.parseAppeal('AD241225010791I', appealItems);

t('the APL-01 names the refund order, the amount in dispute and the filing day', () => {
  assert.equal(appeal.orderRef, 'ZD240925036738Y');
  assert.equal(appeal.orderType, 'RFDOR');
  assert.equal(appeal.disputed, 800000);
  assert.equal(appeal.filed, '2025-12-11');
  assert.equal(appeal.admitted, '2026-10-30');
});

t('the APL-04 is read: modified, Rs 6,78,596 allowed', () => {
  assert.equal(appeal.decision.ref, 'ZD241026109467K');
  assert.equal(appeal.decision.date, '2026-10-30');
  assert.equal(appeal.decision.result, 'part');
  assert.equal(appeal.decision.allowed, 678596);
});

t('the appeal goes to the refund whose order it names, not the refund it cites (nor the wrong link)', () => {
  const m = A.matchRefundAppeals([original, ids, fresh], [appeal], () => 'AA240725124265D');
  assert.deepEqual([...m.byRefund.keys()], ['AA240725124515C']);
  assert.equal(m.followOn.get('AD241225010791I'), 'AA241126085983Y');
  assert.deepEqual(m.onAppeal.get('AA241126085983Y'), { appealArn: 'AD241225010791I', originalArn: 'AA240725124515C', orderNo: 'ZD241026109467K' });
});

t('a link is used only when no order matches', () => {
  const bare = { ...appeal, orderRef: null };
  const m = A.matchRefundAppeals([original, ids], [bare], () => 'AA240725124265D');
  assert.deepEqual([...m.byRefund.keys()], ['AA240725124265D']);
});

t('refunded on appeal: the standing says so, and what stays rejected', () => {
  const s = A.appealStanding(appeal, 920307, { arn: 'AA241126085983Y', filed: '2026-11-24', status: 'Refund Sanctioned', open: false, sanctioned: 678596, paid: true });
  assert.equal(s.stage, 'refunded');
  assert.equal(s.open, false);
  assert.equal(s.recovered, 678596);
  assert.equal(s.stillRejected, 241711);
  assert.match(s.text, /₹9,20,307 rejected; ₹6,78,596 allowed on appeal and refunded under AA241126085983Y; ₹2,41,711 stays rejected/);
});

t('the refund on the appeal order still with the officer', () => {
  const s = A.appealStanding(appeal, 920307, { arn: 'AA241126085983Y', filed: '2026-11-24', status: 'Refund Application filed', open: true, sanctioned: null, paid: false });
  assert.equal(s.stage, 'refund_filed');
  assert.equal(s.open, true);
});

t('decided in favour, no refund filed yet: file it within 2 years of the appeal order', () => {
  const s = A.appealStanding(appeal, 920307, null);
  assert.equal(s.stage, 'refund_due');
  assert.equal(s.due, '2028-10-29');
  assert.match(s.next, /File the refund allowed on appeal \(₹6,78,596\)/);
});

t('appeal still pending', () => {
  const s = A.appealStanding({ ...appeal, decision: null }, 920307, null);
  assert.equal(s.stage, 'pending');
  assert.equal(s.open, true);
});

t('appeal rejected: the Tribunal in 3 months, nothing won back', () => {
  const rej = { ...appeal, decision: { ...appeal.decision, result: 'rejected', allowed: 0 } };
  const s = A.appealStanding(rej, 920307, null);
  assert.equal(s.stage, 'rejected');
  assert.equal(s.due, '2027-01-30');
  assert.equal(s.stillRejected, 920307);
});

t('portal words map to results', () => {
  assert.equal(A.appealResult('Modified'), 'part');
  assert.equal(A.appealResult('Appeal Allowed'), 'allowed');
  assert.equal(A.appealResult('Rejected'), 'rejected');
  assert.equal(A.appealResult('Order upheld'), 'rejected');
  assert.equal(A.appealResult('Remanded back'), 'remanded');
});

console.log(`\n${n} checks passed`);
