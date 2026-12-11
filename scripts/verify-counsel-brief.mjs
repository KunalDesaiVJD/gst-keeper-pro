#!/usr/bin/env node
// Checks the counsel brief's model (src/lib/counselBrief/model.ts), built from
// fixture data with no database: the list of dates ascending and the undated
// papers apart, the annexures numbered A-1, A-2… with short links only (never
// a storage address), the legal provisions each listed once, and the points
// for counsel shown only when the record supports them. Optionally renders the
// fixture as a PDF, Excel and Word file (--out DIR) to look at.
//
//   node --experimental-strip-types scripts/verify-counsel-brief.mjs
import assert from 'node:assert/strict';

const M = await import('../src/lib/counselBrief/model.ts');
const L = await import('../supabase/functions/_shared/docLink.ts');

const SB = 'https://gcquafqxbykxkbexcdpy.supabase.co';
const store = (p) => `${SB}/storage/v1/object/public/return-pdfs/${p}`;
const linkOf = (u) => { const p = L.docLinkPath(u, SB); return p ? `${L.DOC_LINK_ORIGIN}${p}` : u; };

let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`ok  ${name}`); };

const item = (o) => ({ kind: 'notice', id: o.id, from: 'department', date: null, label: '', reference: null, section: null, pdf_url: null, attachments: null, ai: null, notice_read: null, facts: null, ...o });
const notice = (o) => ({ id: o.id, form_code: null, reference_number: null, issue_date: null, section_of_law: null, financial_year: null, period_from: null, period_to: null, demand: null, amount_of_demand: null, hearing_date: null, reply_date: null, order_date: null, order_number: null, ...o });

export function fixture(over = {}) {
  const items = [
    item({ id: 'n3', date: '2024-04-25', label: 'DRC-07 Order of demand', reference: 'ZD2404250001', section: '73(9)', pdf_url: store('c1/drc07.pdf'), ai: { summary: 'Confirms the demand of tax, interest and penalty.', status: 'done' } }),
    item({ id: 'n1', date: '2023-09-29', label: 'DRC-01 Show cause notice', reference: 'ZD2309290001', section: 'Section 73(1) of CGST Act r/w Rule 142(1)(a)', pdf_url: store('c1/drc01.pdf') }),
    item({ id: 'd1', kind: 'document', from: 'taxpayer', date: '2023-10-28', label: 'Reply to the show cause notice', reference: 'AD2310280001', section: 's.73(1), 16(2)(c)', attachments: [{ label: 'Reply', url: store('c1/reply.pdf') }] }),
    item({ id: 'd2', kind: 'document', from: 'taxpayer', date: null, label: 'Ledger extracts', reference: null, ai: { summary: null, status: 'failed', reason_class: 'needs_vision' } }),
    item({ id: 'a1', kind: 'application', from: 'taxpayer', date: '2024-07-20', label: 'APL-01 Appeal to the Appellate Authority', reference: 'AD240720000111', facts: { form: 'APL-01', predeposit: 10000, predeposit_prn: 'PRN1', predeposit_pct: 10, portal_docs: [{ id: '1' }, { id: '2' }] } }),
    item({ id: 'r1', kind: 'reply', from: 'taxpayer', date: '2023-10-28', label: 'Reply filed', reference: 'AD2310280001' }),
    item({ id: 'x1', kind: 'some_new_kind', from: 'department', date: null, label: 'Intimation' }),
  ];
  const notices = [
    notice({ id: 'n1', form_code: 'DRC-01', reference_number: 'ZD2309290001', issue_date: '2023-09-29', section_of_law: '73', financial_year: '2018-19', demand: { cgst: { tax: 50000, interest: 30000, penalty: 5000 }, sgst: { tax: 50000, interest: 30000, penalty: 5000 } }, amount_of_demand: 170000 }),
    notice({ id: 'n3', form_code: 'DRC-07', reference_number: 'ZD2404250001', issue_date: '2024-04-25', order_date: '2024-04-25', section_of_law: 'Section 73(9)', financial_year: '2018-19', demand: { cgst: { tax: 50000, interest: 32000, penalty: 10000 }, sgst: { tax: 50000, interest: 32000, penalty: 10000 } }, amount_of_demand: 184000 }),
  ];
  return {
    today: '2026-12-11', preparedOn: '11 Dec 2026 10:00 IST', preparedBy: 'Asha',
    client: { name: 'Acme Traders', gstin: '24AAAAA0000A1Z5' },
    case: { case_key: 'AD2404250001', case_id: 'AD2404250001', form_code: 'DRC-07', title: 'Demand under s.73', stage_label: 'Order received', financial_years: '2018-19', waiting_on: 'us', is_open: true, next_due: null, next_hearing: null, exposure: 184000, amount_of_demand: 184000 },
    items,
    keyDates: [
      { date: '2024-07-24', kind: 'appeal_window', title: 'Last day to appeal', law: 's.107(1)', tone: 'ok', upcoming: false },
      { date: '2027-01-15', kind: 'hearing', title: 'Appeal hearing', law: 's.107(8)', tone: 'warn', upcoming: true },
      { date: '2024-04-30', kind: 'limitation', title: 'Order within limitation', law: 's.73(10)', tone: 'danger', upcoming: false, ground: true, detail: 'Order passed on the extended date' },
    ],
    overview: { fields: { section_of_law: { value: '73(1)', source: 'notice', label: 'DRC-01', date: null }, officer: { value: 'STO Ward 1', source: 'ai', label: null, date: null } }, forms: ['DRC-01', 'DRC-07', 'APL-01'], summaries: [{ title: 'Order', summary: 'Demand confirmed.', date: '2024-04-25', from: 'department' }] },
    notices,
    payments: [{ kind: 'drc03', drc03_arn: 'AD2405010001', amount: 5000, paid_on: '2024-05-01', note: null }],
    chain: [],
    appeals: [{ appeal_key: 'ZD2404250001', status: 'filed', arn: 'AD240720000111', filed_on: '2024-07-20', predeposit: 10000, order_ref: 'ZD2404250001', order_form: 'DRC-07' }],
    selectedAppeal: null,
    orderChecks: [{ status: 'issue', title: 'Penalty above the SCN', detail: '', law: 's.75(7)', ground: 'The penalty exceeds the amount in the notice.' }, { status: 'ok', title: 'DIN', detail: '', law: 'Circular 128', ground: null }],
    appealDrafts: [{ appeal_key: 'ZD2404250001', doc_type: 'grounds', label: 'Grounds of appeal', version: 2, status: 'draft', body: 'Grounds\n\n1. The order is beyond the period of limitation under s.73(10).\n\n2. No personal hearing was given before the order.' }],
    unread: [{ title: 'Ledger extracts', reason: 'a scan' }],
    linkOf,
    ...over,
  };
}

const b = M.assembleCounselBrief(fixture());

t('list of dates ascending, every dated paper', () => {
  const d = b.dates.map((r) => r.date);
  assert.deepEqual(d, [...d].sort());
  assert.ok(b.dates.length >= 5);
  assert.ok(b.dates.every((r) => r.date));
});
t('undated papers listed apart, new kinds tolerated', () => {
  assert.equal(b.undated.length, 2);
  assert.ok(b.undated.every((r) => r.date === null));
  assert.ok(b.undated.some((r) => /Intimation/.test(r.particulars)));
});
t('annexures numbered A-1… in order, undated last', () => {
  b.annexures.forEach((a, i) => assert.equal(a.no, `A-${i + 1}`));
  assert.equal(b.annexures.length, 7);
  assert.equal(b.annexures.at(-1).date, null);
  assert.ok(b.dates.every((r) => /^A-\d+$/.test(r.annexure) || r.annexure === ''));
});
t('no storage address anywhere; links are /d/ short links; missing marked', () => {
  const all = JSON.stringify(b);
  assert.ok(!/supabase\.co\/storage/.test(all), 'a storage URL leaked');
  assert.ok(!/\/storage\/v1\//.test(all));
  const links = b.annexures.filter((a) => a.link);
  assert.ok(links.length >= 3);
  assert.ok(links.every((a) => /^https:\/\/gst\.vjdesai\.com\/d\/[A-Za-z0-9_-]{12}$/.test(a.link)));
  assert.ok(b.annexures.some((a) => a.link === null));
});
t('a linkOf that returns a storage address is refused', () => {
  const x = M.assembleCounselBrief(fixture({ linkOf: (u) => u }));
  assert.ok(x.annexures.every((a) => a.link === null));
  assert.ok(!/supabase\.co\/storage/.test(JSON.stringify(x)));
});
t('provisions normalised and deduplicated', () => {
  const p = b.provisions.map((x) => x.provision);
  assert.equal(new Set(p.map((s) => s.toUpperCase())).size, p.length);
  assert.ok(p.includes('Section 73(1) CGST Act'));
  assert.ok(p.includes('Section 73(9) CGST Act'));
  assert.ok(p.includes('Section 16(2)(c) CGST Act'));
  assert.ok(p.includes('Rule 142(1)(a) CGST Rules'));
  assert.ok(!p.includes('Section 73 CGST Act'), 'bare s.73 kept beside its sub-sections');
  assert.ok(p.includes('Form GST DRC-01') && p.includes('Form GST APL-01'));
  assert.deepEqual(M.parseProvisions('Section 74(1) of the CGST Act, 2017').map((x) => x.provision), ['Section 74(1) CGST Act']);
  assert.deepEqual(M.parseProvisions('u/s 74A IGST').map((x) => x.provision), ['Section 74A IGST Act']);
});
t('SCN against order side by side, per head', () => {
  const pen = b.demandCompare.rows.find((r) => r.head === 'CGST' && r.component === 'Penalty');
  assert.equal(pen.scn, 5000); assert.equal(pen.order, 10000);
  assert.match(b.demandCompare.scnRef, /DRC-01/); assert.match(b.demandCompare.orderRef, /DRC-07/);
});
t('pre-deposit and payments gathered once', () => {
  assert.equal(b.money.filter((m) => m.kind === 'Pre-deposit').length, 1);
  assert.ok(b.money.some((m) => m.kind === 'DRC-03' && m.amount === 5000));
});
t('time limits: status and ground', () => {
  assert.deepEqual(b.limits.map((l) => l.status), ['Overdue', 'Met', 'Open']);
  assert.ok(b.limits[0].ground);
});
t('grounds: key dates, order check; drafts only on the Appeal side', () => {
  assert.ok(b.grounds.some((g) => g.source === 'Time limits'));
  assert.ok(b.grounds.some((g) => g.source === 'Order check'));
  assert.ok(!b.grounds.some((g) => /Grounds of appeal/.test(g.source)));
  assert.equal(b.appealDrafts.length, 0);
  const a = M.assembleCounselBrief(fixture({ selectedAppeal: 'ZD2404250001' }));
  assert.equal(a.grounds.filter((g) => /Grounds of appeal, version 2/.test(g.source)).length, 2);
  assert.equal(a.appealDrafts.length, 1);
});
t('gaps: not downloaded, partly downloaded, not read', () => {
  assert.ok(b.gaps.some((g) => /Ledger/.test(g.paper) && /Not read/.test(g.problem)));
  assert.ok(b.gaps.some((g) => /APL-01/.test(g.paper) && /2 of 2 documents/.test(g.problem)));
  assert.ok(b.gaps.some((g) => /Not downloaded/.test(g.problem)));
});
t('points for counsel: all three on this record', () => {
  assert.deepEqual(b.points.map((p) => p.key), ['limitation_extension', 's75_4_hearing', 's128a_waiver']);
  assert.match(b.points[0].text, /SLP\(C\) 4240\/2025/);
  assert.match(b.points[1].text, /Komal Jayeshbhai Hemavat/);
  assert.match(b.points[2].text, /30 Jun 2025/);
  assert.match(b.points[2].text, /SPL-01 \/ SPL-02/);
});
t('limitation point: only for FY 2017-18 to 2019-20 and only after the original date', () => {
  const k = (o) => M.counselPoints({ fys: ['2018-19'], scnDate: '2023-09-01', orderDate: '2023-12-01', hasOrder: true, hearingBeforeOrder: true, s73: false, spl: [], ...o }).map((p) => p.key);
  assert.deepEqual(k({}), [], 'within the original dates');
  assert.deepEqual(k({ orderDate: '2024-01-15' }), ['limitation_extension']);
  assert.deepEqual(k({ scnDate: '2023-10-15' }), ['limitation_extension'], 'SCN after the original date less three months');
  assert.deepEqual(k({ fys: ['2020-21'], orderDate: '2025-01-15' }), []);
  assert.deepEqual(k({ fys: ['2017-18'], orderDate: '2023-10-01' }), ['limitation_extension']);
});
t('s.75(4) point: only with an order and no hearing before it', () => {
  const k = (o) => M.counselPoints({ fys: [], scnDate: null, orderDate: '2024-04-25', hasOrder: true, hearingBeforeOrder: false, s73: false, spl: [], ...o }).map((p) => p.key);
  assert.deepEqual(k({}), ['s75_4_hearing']);
  assert.deepEqual(k({ hearingBeforeOrder: true }), []);
  assert.deepEqual(k({ hasOrder: false, orderDate: null }), []);
  const withHearing = M.assembleCounselBrief(fixture({ notices: fixture().notices.map((x) => (x.id === 'n1' ? { ...x, hearing_date: '2023-11-10' } : x)) }));
  assert.ok(!withHearing.points.some((p) => p.key === 's75_4_hearing'));
});
t('s.128A point: s.73 and FY 2017-18 to 2019-20 only', () => {
  const k = (o) => M.counselPoints({ fys: ['2019-20'], scnDate: null, orderDate: null, hasOrder: false, hearingBeforeOrder: false, s73: true, spl: [], ...o }).map((p) => p.key);
  assert.deepEqual(k({}), ['s128a_waiver']);
  assert.deepEqual(k({ s73: false }), []);
  assert.deepEqual(k({ fys: ['2021-22'] }), []);
  const s74 = M.assembleCounselBrief(fixture({
    notices: fixture().notices.map((x) => ({ ...x, section_of_law: '74' })),
    items: fixture().items.map((i) => ({ ...i, section: i.section ? '74(1)' : null })),
    overview: { ...fixture().overview, fields: {} },
  }));
  assert.ok(!s74.points.some((p) => p.key === 's128a_waiver'));
});
t('identification and KPIs', () => {
  const f = Object.fromEntries(b.identification.map((x) => [x.label, x.value]));
  assert.equal(f.Client, 'Acme Traders'); assert.equal(f.GSTIN, '24AAAAA0000A1Z5');
  assert.equal(f['Financial year'], '2018-19'); assert.equal(f['Waiting on'], 'With us');
  assert.equal(b.kpis[0].value, 184000);
  assert.equal(b.kpis[1].value, 10000);
});

console.log(`\nverify-counsel-brief: ${n} checks passed`);
