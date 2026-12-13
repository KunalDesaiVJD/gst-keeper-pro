#!/usr/bin/env node
// Checks the case file's model (src/lib/caseFile/model.ts), built from fixture
// data with no database: the list of dates ascending and the undated papers
// apart, the documents numbered A-1, A-2… with short links only (never a
// storage address), the legal provisions each listed once, the file named
// "Case file <client> <case id> <yyyy-mm-dd>", and nothing of the counsel
// brief it replaced (no points for counsel, no appeal drafts, no sign-off).
//
//   node --experimental-strip-types scripts/verify-case-file.mjs [--out DIR]
//
// With --out the fixture is also printed as the PDF (src/lib/caseFile/pdf.ts,
// bundled with esbuild as scripts/verify-report-pdf.mjs does) into DIR.
import assert from 'node:assert/strict';

const M = await import('../src/lib/caseFile/model.ts');
const L = await import('../supabase/functions/_shared/docLink.ts');

const SB = 'https://gcquafqxbykxkbexcdpy.supabase.co';
const store = (p) => `${SB}/storage/v1/object/public/return-pdfs/${p}`;
const linkOf = (u) => { const p = L.docLinkPath(u, SB); return p ? `${L.docLinkOrigin()}${p}` : u; };
L.setDocLinkOrigin("https://gst.vjdesai.com");

let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`ok  ${name}`); };

const item = (o) => ({ kind: 'notice', id: o.id, from: 'department', date: null, label: '', reference: null, section: null, pdf_url: null, attachments: null, ai: null, notice_read: null, facts: null, ...o });
const notice = (o) => ({ id: o.id, form_code: null, reference_number: null, issue_date: null, section_of_law: null, financial_year: null, period_from: null, period_to: null, demand: null, amount_of_demand: null, hearing_date: null, reply_date: null, order_date: null, order_number: null, ...o });

function fixture(over = {}) {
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
    issues: [
      { notice_id: 'n1', seq: 1, title: 'ITC claimed from a cancelled supplier', type_title: 'ITC from cancelled registration', detail: 'ITC of Rs. 1,00,000 availed on invoices of a supplier whose registration was cancelled from 1 Apr 2018.', quote: null, amount: 170000, demand: { cgst: { tax: 50000, interest: 30000, penalty: 5000 }, sgst: { tax: 50000, interest: 30000, penalty: 5000 } }, period_from: '2018-04-01', period_to: '2019-03-31', status: 'open' },
    ],
    advice: { headline: 'Appeal filed: await the hearing', situation: 'The appeal against the DRC-07 was filed in time with the pre-deposit.', steps: [{ action: 'Prepare written submissions', detail: 'Supplier was active when the invoices were issued.', who: 'firm' }], cautions: ['The penalty in the order exceeds the SCN.'] },
    adviceAt: '2026-12-10T10:00:00Z',
    linkOf,
    ...over,
  };
}

const b = M.assembleCaseFile(fixture());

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
  const x = M.assembleCaseFile(fixture({ linkOf: (u) => u }));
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
  const a = M.assembleCaseFile(fixture({ selectedAppeal: 'ZD2404250001' }));
  assert.equal(a.grounds.filter((g) => /Grounds of appeal, version 2/.test(g.source)).length, 2);
});
t('gaps: not downloaded, partly downloaded, not read', () => {
  assert.ok(b.gaps.some((g) => /Ledger/.test(g.paper) && /Not read/.test(g.problem)));
  assert.ok(b.gaps.some((g) => /APL-01/.test(g.paper) && /2 of 2 documents/.test(g.problem)));
  assert.ok(b.gaps.some((g) => /Not downloaded/.test(g.problem)));
});
t('no counsel brief left: no points, no drafts, no sign-off', () => {
  assert.equal(b.points, undefined);
  assert.equal(b.appealDrafts, undefined);
  assert.equal(M.counselPoints, undefined);
  const all = JSON.stringify(M.assembleCaseFile(fixture({ selectedAppeal: 'ZD2404250001' })));
  assert.ok(!/counsel|privileged|sign-off/i.test(all), 'counsel wording left in the model');
  assert.deepEqual([...M.CASE_FILE_SECTIONS], ['Cover and identification', 'Subject matter', 'List of dates', 'Statutory time limits',
    'Demand, payments and pre-deposit', 'Linked proceedings', 'Grounds and issues', 'Papers not read or not downloaded', 'Document index']);
});
t('subject matter in plain words', () => {
  const s = b.synopsis;
  assert.match(s.about[0], /^Acme Traders \(GSTIN 24AAAAA0000A1Z5\) received DRC-01 ZD2309290001 dated 29 Sep 2023 from STO Ward 1/);
  assert.match(s.about[0], /proposing a demand of Rs\. 1,70,000 \(tax Rs\. 1,00,000, interest Rs\. 60,000, penalty Rs\. 10,000\)/);
  assert.match(s.about[1], /one issue: ITC claimed from a cancelled supplier \(ITC from cancelled registration\) \(Rs\. 1,70,000\)/);
  assert.match(s.about.join(' '), /DRC-07 dated 25 Apr 2024 confirmed a demand of Rs\. 1,84,000/);
  assert.match(s.about.join(' '), /an appeal ZD2404250001 was filed/);
  assert.equal(s.issues.length, 1); assert.equal(s.issues[0].total, 170000); assert.equal(s.issues[0].tax, 100000);
  assert.equal(s.standing[0], 'Appeal filed: await the hearing');
  assert.equal(s.nextSteps.length, 1); assert.equal(s.cautions.length, 1);
  const none = M.assembleCaseFile(fixture({ issues: [], advice: null, adviceAt: null })).synopsis;
  assert.ok(none.standing.length > 0 && none.nextSteps.length === 0);
});
t('file name: Case file <client> <case id> <date>', () => {
  assert.equal(b.fileBase, 'Case file Acme Traders AD2404250001 2026-12-11');
  assert.equal(b.title, 'Case file: Acme Traders');
});
t('identification and KPIs', () => {
  const f = Object.fromEntries(b.identification.map((x) => [x.label, x.value]));
  assert.equal(f.Client, 'Acme Traders'); assert.equal(f.GSTIN, '24AAAAA0000A1Z5');
  assert.equal(f['Financial year'], '2018-19'); assert.equal(f['Waiting on'], 'With us');
  assert.equal(f['Downloaded by'], 'Asha'); assert.match(f['Downloaded on'], /IST$/);
  assert.equal(b.kpis[0].value, 184000);
  assert.equal(b.kpis[1].value, 10000);
});

console.log(`\nverify-case-file: ${n} checks passed`);

const outAt = process.argv.indexOf('--out');
if (outAt > 0 && import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) {
  const path = await import('node:path');
  const fs = await import('node:fs');
  const { build } = await import('esbuild');
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const dir = path.resolve(process.argv[outAt + 1] ?? '.');
  fs.mkdirSync(dir, { recursive: true });
  const out = await build({
    stdin: { contents: "export { caseFilePdf, caseFileName } from './src/lib/caseFile/pdf';", resolveDir: root, loader: 'ts' },
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'error', loader: { '.png': 'dataurl' },
    plugins: [{
      name: 'stub',
      setup(b) {
        b.onResolve({ filter: /^@\// }, (a) => b.resolve(`./${a.path.slice(2)}`, { resolveDir: path.join(root, 'src'), kind: a.kind }));
        b.onResolve({ filter: /^jspdf$/ }, () => ({ path: path.join(root, 'node_modules', 'jspdf', 'dist', 'jspdf.es.min.js') }));
      },
    }],
    banner: { js: `import { createRequire as __cr } from 'node:module'; const require = __cr(${JSON.stringify(path.join(root, 'package.json'))});` },
  });
  const P = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
  const doc = await P.caseFilePdf(b, new Date('2026-12-11T04:30:00Z'));
  const file = path.join(dir, P.caseFileName(b));
  fs.writeFileSync(file, Buffer.from(doc.output('arraybuffer')));
  console.log(`wrote ${file}`);
}
