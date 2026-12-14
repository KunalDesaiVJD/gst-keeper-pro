// The notice reader of notice-ai 1.9.0 (11 December 2026): a schema the API
// compiles, the answer read the same whatever its shape, the right PDF, the
// GSTIN, sections, dates, and the text layer read on every try.
//   deno test --allow-read --allow-env supabase/functions/notice-ai/test/
import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { callClaude } from '../claude.ts';
import { cleanOverview } from '../documents.ts';
import { gstinValid } from '../gstin.ts';
import { DocText, gstinCheck } from '../reader/checks.ts';
import { isOutcomeForm, userText } from '../reader/prompt.ts';
import { buildResult, normSection } from '../reader/result.ts';
import { coerceReading, looksLikeReading, OUTPUT_SCHEMA, SCHEMA_BUDGET, schemaSize } from '../reader/schema.ts';
import { readDocumentJob, runTick, textPlan, type Deps } from '../runner.ts';
import { buildPdf, FakeDb, FakeNet, ISSUE_CODES, jsonReply, storageUrl, SUPA, type J } from './fake.ts';

// A sample answer in the schema's own shape, as the model writes it.
const SAMPLE = {
  fields: [
    { key: 'gstin', value: '24AAAAA0000A1Z5', page: 1, quote: 'GSTIN: 24AAAAA0000A1Z5' },
    { key: 'form_code', value: 'FORM GST DRC-01', page: 1, quote: 'FORM GST DRC-01' },
    { key: 'reference_number', value: 'ZD2404250012345', page: 1, quote: 'Reference No.: ZD2404250012345' },
    { key: 'issue_date', value: '2025-04-24', page: 1, quote: 'Date: 24/04/2025' },
    { key: 'section_of_law', value: 'Section 73(1) read with Section 122', page: 1, quote: 'under Section 73(1) read with Section 122' },
    { key: 'nonsense', value: 'x', page: 1, quote: 'x' },
  ],
  demand: {
    stated: true, page: 1, quote: 'Total demand Rs. 1,50,000',
    lines: [
      { head: 'cgst', component: 'tax', amount: 50000 }, { head: 'sgst', component: 'tax', amount: 50000 },
      { head: 'UTGST', component: 'interest', amount: 25000 }, { head: 'cgst', component: 'Penalty', amount: 25000 },
    ],
  },
  issues: [{
    issue_code: 'ITC_2A_V_3B', title: 'Excess ITC', detail: 'ITC in 3B exceeds 2A.', period_from: '2019-04-01', period_to: '2020-03-31',
    lines: [{ head: 'cgst', component: 'tax', amount: 50000 }, { head: 'sgst', component: 'tax', amount: 50000 }],
    amount: 100000, page: 1, para: '2', quote: 'ITC availed in GSTR 3B exceeds GSTR 2A by Rs. 1,00,000.', text: 'Para 2. ITC availed in GSTR 3B exceeds GSTR 2A by Rs. 1,00,000.',
  }],
  documents_asked: ['Ledger'],
  summary: 'A DRC-01.',
};
const NOTICE_LINES = [
  'FORM GST DRC-01', 'Reference No.: ZD2404250012345    Date: 24/04/2025', 'GSTIN: 24AAAAA0000A1Z5',
  'Issued under Section 73(1) read with Section 122 of the CGST Act, 2017.',
  'Para 2. ITC availed in GSTR 3B exceeds GSTR 2A by Rs. 1,00,000.', 'Total demand Rs. 1,50,000',
];
const claim = {
  client_gstin: '24AAAAA0000A1Z5', issue_date: '2025-04-24', form_code: 'DRC-01', reference_number: 'ZD2404250012345', issue_codes: ISSUE_CODES,
};
const docInfo = (pages: string[]) => ({ pages, pageCount: pages.length, textLayer: true, sha256: 'abc' });

Deno.test('the schema stays small enough for the API to compile (400 "The compiled grammar is too large" from 27 Nov 2026)', () => {
  const size = schemaSize(OUTPUT_SCHEMA);
  assert(size.properties <= SCHEMA_BUDGET.properties, `${size.properties} properties`);
  assert(size.numbers <= SCHEMA_BUDGET.numbers, `${size.numbers} numbers`);
  assert(size.depth <= SCHEMA_BUDGET.depth, `nesting ${size.depth}`);
  assertEquals(size.unions, SCHEMA_BUDGET.unions, 'no enums, patterns or unions');
  assert(JSON.stringify(OUTPUT_SCHEMA).length < 3000);
  // Every object is strict (what structured outputs require).
  const strict = (n: J): boolean => !n || typeof n !== 'object' ? true
    : (n.type !== 'object' || (n.additionalProperties === false && n.required?.length === Object.keys(n.properties).length))
      && Object.values(n.properties ?? {}).every(strict) && strict(n.items);
  assert(strict(OUTPUT_SCHEMA));
});

Deno.test('an answer in the schema\'s shape reads as the reading the checks always had; the first shape still reads', () => {
  const r = coerceReading(SAMPLE);
  assertEquals(r.gstin, { value: '24AAAAA0000A1Z5', page: 1, quote: 'GSTIN: 24AAAAA0000A1Z5' });
  assertEquals(r.din, { value: '', page: 0, quote: '' }, 'a field not given is absent');
  assertEquals(r.demand.cgst, { tax: 50000, interest: 0, penalty: 25000, fee: 0, others: 0 });
  assertEquals(r.demand.sgst.interest, 25000, 'UTGST goes under SGST');
  assertEquals(r.demand.stated, true);
  assertEquals(r.issues[0].demand.sgst.tax, 50000);
  assertEquals(r.issues[0].amount, 100000);
  assert(!('nonsense' in r));
  // The first shape (the office agent, a gateway answer in flight) gives the same.
  const zero = { tax: 0, interest: 0, penalty: 0, fee: 0, others: 0 };
  const old = {
    ...Object.fromEntries(SAMPLE.fields.filter((f) => f.key !== 'nonsense').map((f) => [f.key, { value: f.value, page: f.page, quote: f.quote }])),
    demand: { stated: true, page: 1, quote: SAMPLE.demand.quote, igst: zero, cgst: r.demand.cgst, sgst: r.demand.sgst, cess: zero },
    issues: [{ ...SAMPLE.issues[0], lines: undefined, demand: r.issues[0].demand }],
    documents_asked: ['Ledger'], summary: 'A DRC-01.',
  };
  assertEquals(coerceReading(old), r);
  assert(looksLikeReading(SAMPLE) && looksLikeReading(old));
  assert(!looksLikeReading({ answer: 'I cannot read this' }) && !looksLikeReading('text'));
});

Deno.test('a sample answer goes through the checks to what notice_read_finish takes', () => {
  const r = buildResult(coerceReading(SAMPLE), docInfo([NOTICE_LINES.join('\n')]), claim, 'm');
  assertEquals(r.fields.section_of_law.value, '73(1) r/w 122');
  assertEquals(r.fields.reference_number.quote_ok, true);
  assertEquals(r.fields.demand.value, { cgst: { tax: 50000, interest: 0, penalty: 25000, fee: 0, others: 0 }, sgst: { tax: 50000, interest: 25000, penalty: 0, fee: 0, others: 0 } });
  assertEquals([r.checks.reference.ok, r.checks.form.ok, r.checks.gstin.ok], [true, true, true]);
  assertEquals(r.checks.document, undefined);
  assertEquals(r.issues.length, 1);
});

Deno.test('the wrong PDF (another notice\'s reference or form) applies nothing and is withheld for a person', () => {
  const other = NOTICE_LINES.map((l) => l.replace('ZD2404250012345', 'ZD2404250099999'));
  const read = coerceReading({ ...SAMPLE, fields: SAMPLE.fields.map((f) => f.key === 'reference_number' ? { ...f, value: 'ZD2404250099999', quote: 'Reference No.: ZD2404250099999' } : f) });
  const r = buildResult(read, docInfo([other.join('\n')]), claim, 'm');
  assertEquals(r.checks.reference.ok, false);
  assertEquals(r.checks.document, { ok: false, why: 'reference_mismatch' });
  assert(Object.values(r.fields).every((f) => !f.quote_ok && f.why === 'wrong_document'), 'no field is applied');
  assertEquals(r.issues, []);
  assertEquals(r.detail.issues_withheld?.length, 1, 'the issues wait for a person (needs_review)');
  // Another form, printed.
  const asmt = NOTICE_LINES.map((l) => l.replace('FORM GST DRC-01', 'FORM GST ASMT-10'));
  const f = buildResult(coerceReading({ ...SAMPLE, fields: SAMPLE.fields.map((x) => x.key === 'form_code' ? { ...x, value: 'FORM GST ASMT-10', quote: 'FORM GST ASMT-10' } : x) }),
    docInfo([asmt.join('\n')]), claim, 'm');
  assertEquals([f.checks.form.ok, f.checks.document?.why], [false, 'form_mismatch']);
  // Not a mismatch: the portal's number printed beside the officer's letter number, or an officer's own number only.
  const letter = NOTICE_LINES.map((l) => l.replace('Reference No.: ZD2404250012345', 'Letter No.: GST/WARD-5/123/2025'));
  const l = buildResult(coerceReading({ ...SAMPLE, fields: SAMPLE.fields.map((x) => x.key === 'reference_number' ? { ...x, value: 'GST/WARD-5/123/2025', quote: 'Letter No.: GST/WARD-5/123/2025' } : x) }),
    docInfo([letter.join('\n')]), claim, 'm');
  assertEquals([l.checks.reference.ok, l.checks.document], [null, undefined]);
  assert(l.fields.issue_date.quote_ok);
});

Deno.test('GSTIN: O for 0 and I for 1 match the client\'s GSTIN only when its check character holds', () => {
  assert(gstinValid('27AAPFU0939F1ZV'));
  assertEquals(gstinCheck('27AAPFUO939F1ZV', '27AAPFU0939F1ZV'), { expected: '27AAPFU0939F1ZV', found: '27AAPFUO939F1ZV', ok: true, confusable: true });
  assertEquals(gstinCheck('27AAPFU0939FIZV', '27AAPFU0939F1ZV').ok, true);
  assertEquals(gstinCheck('27AAPFU0939F2ZV', '27AAPFU0939F1ZV').ok, false, 'another character is another GSTIN');
  assert(!gstinValid('24AAAAA0000A1Z5'));
  assertEquals(gstinCheck('24AAAAAOOOOA1Z5', '24AAAAA0000A1Z5').ok, false, 'the client\'s GSTIN fails its check: exact only');
  assertEquals(gstinCheck('24AAAAA0000A1Z5', '24AAAAA0000A1Z5').ok, true);
  assertEquals(gstinCheck('', '24AAAAA0000A1Z5').ok, null);
});

Deno.test('sections: a rule is not a section, 74A stays 74A, a penalty section is kept', () => {
  assertEquals(normSection('Section 73(1) of the CGST Act, 2017'), '73(1)');
  assertEquals(normSection('u/s 61'), '61');
  assertEquals(normSection('74 A'), '74A');
  assertEquals(normSection('Rule 88C'), null);
  assertEquals(normSection('rule 142(1) of the CGST Rules'), null);
  assertEquals(normSection('Section 73 read with Rule 142(1)'), '73');
  assertEquals(normSection('Section 73(1) read with Section 122'), '73(1) r/w 122');
  assertEquals(normSection('u/s 74A r/w 122(2)'), '74A r/w 122(2)');
  assertEquals(normSection('Section 74 and Section 74A'), '74A');
  assertEquals(normSection('section 73 of the CGST Act and section 73 of the GGST Act'), '73');
});

Deno.test('a document\'s overview: an impossible date and a span of years are dropped', () => {
  const o = cleanOverview({ reply_due: '2026-02-30', hearing_date: '2026-02-28', financial_year: '2019-20 to 2021-22', period_from: '2019-04-31' });
  assertEquals([o.reply_due, o.hearing_date, o.financial_year, o.period_from], ['', '2026-02-28', '', '']);
  assertEquals(cleanOverview({ financial_year: 'F.Y. 2019-2020' }).financial_year, '2019-20');
});

Deno.test('the text layer is read on every try; fewer pages only after a try the worker limit stopped', () => {
  assertEquals(textPlan(1, 40), { maxPages: 40, partial: false });
  assertEquals(textPlan(2, 40), { maxPages: 40, partial: false }, 'a rate limited try: the whole text again');
  assertEquals(textPlan(3, 40, { partial: true, lastReason: 'rate_limited' }), { maxPages: 40, partial: true });
  assertEquals(textPlan(2, 40, { lastReason: 'worker_limit' }), { maxPages: 20, partial: true });
  assertEquals(textPlan(3, 40, { lastReason: 'worker_limit' }), { maxPages: 8, partial: true });
  assertEquals(textPlan(3, 40, { needText: true, partial: true }), { maxPages: 8, partial: true }, 'the CLI as before');
});

Deno.test('API: a notice on its second try is still checked against its text, never finished without it', async () => {
  const pdf = await buildPdf([NOTICE_LINES]);
  const net = new FakeNet({ 'notice.pdf': pdf }, () => jsonReply(SAMPLE));
  const db = new FakeDb({
    ai_runner_begin: () => ({ lease: true, read_enabled: true, runner: 'edge', seconds: 400, sync_due: false }),
    ai_claim_next: (_a, n) => n === 1 ? {
      kind: 'notice', extraction_id: 'x1', notice_id: 'n1', client_id: 'c1', document_url: storageUrl('notice.pdf'), document_label: 'Notice PDF',
      ...claim, attempt: 2, last_reason: 'rate_limited', model: 'm', effort: 'medium', max_pages: 60, price_in_per_mtok: 2, price_out_per_mtok: 10,
    } : null,
    notice_read_hash: () => ({ duplicate: false }),
    notice_read_finish: () => ({ status: 'done', outcome: 'applied' }),
    ai_runner_end: () => null,
  });
  await runTick({ db, claude: net.client(), supabaseUrl: SUPA, agentId: 'edge:t', version: 't', fetchImpl: net.fetch, now: () => 0 });
  const fin = db.called('notice_read_finish')[0].args;
  assertEquals(fin.p_status, 'done');
  assertEquals(fin.p_result.text_layer, true);
  assertEquals(fin.p_result.fields.reference_number.quote_ok, true);
  assertEquals(fin.p_result.fields.section_of_law.value, '73(1) r/w 122');
  assertEquals(net.claude[0].body.output_config.format.schema, OUTPUT_SCHEMA);
});

Deno.test('API: a schema the API will not compile is asked again with the schema in the instructions, read from the text', async () => {
  const net = new FakeNet({}, (_r, n) => n === 1
    ? { status: 400, errorType: 'invalid_request_error', message: 'The compiled grammar is too large' }
    : { text: 'Here it is:\n```json\n' + JSON.stringify(SAMPLE) + '\n```', stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 50 } });
  const out = await callClaude(net.raw(), { model: 'x', effort: 'x', system: 'S', content: [{ type: 'text', text: 'x' }], schema: OUTPUT_SCHEMA });
  assert(out.ok);
  if (out.ok) {
    assertEquals(out.json, SAMPLE);
    assertEquals(out.usage.json_mode, 'text');
  }
  assertEquals(net.claude.length, 2);
  assertEquals(net.claude[1].body.output_config.format, undefined, 'no schema the second time');
  assertStringIncludes(net.claude[1].body.system, 'It must match this JSON Schema');
  // Any other bad request is not asked again.
  const other = new FakeNet({}, () => ({ status: 400, errorType: 'invalid_request_error', message: 'messages: at least one message is required' }));
  const no = await callClaude(other.raw(), { model: 'x', effort: 'x', system: 'S', content: [], schema: OUTPUT_SCHEMA });
  assert(!no.ok && no.reason === 'bad_request');
  assertEquals(other.claude.length, 1);
});

Deno.test('API: a long scan goes as its first and last pages in a PDF of their own, with their numbering', async () => {
  const longScan = await buildPdf(Array.from({ length: 45 }, () => []));
  const net = new FakeNet({ 'long.pdf': longScan }, () => jsonReply({ doc_kind: 'order', title: 'Order', summary: '', doc_date: '', reference: '', outcome: '', paragraphs: [], key_facts: [], overview: {} }));
  const deps: Deps = { db: new FakeDb({ ai_document_hash: () => ({ duplicate: false }) }), claude: net.client(), supabaseUrl: SUPA, agentId: 'edge:t', version: 't', fetchImpl: net.fetch };
  const f = await readDocumentJob(deps, {
    kind: 'document', document_id: 'd1', client_id: 'c1', notice_id: null, case_id: 'C', source: 'folder', role: 'order', folder_section: 'ORDRS',
    document_url: storageUrl('long.pdf'), document_label: 'ORDER.pdf', body: null, context: {}, form_code: null, reference_number: null,
    issue_date: null, financial_year: null, attempt: 1, model: 'm', effort: 'medium', max_pages: 40, issue_codes: ISSUE_CODES, case_paragraphs: [],
  } as J, new AbortController().signal);
  assertEquals(f.status, 'done');
  const content = net.claude[0].body.messages[0].content;
  assertEquals(content[0].type, 'document');
  assertStringIncludes(content[1].text, 'a PDF of 45 pages, too long to read whole: the attached PDF holds only its pages 1 to 35 and 41 to 45');
  assertStringIncludes(content[1].text, 'the attached file\'s page 36 is the original\'s page 41');
  assertEquals((f.result as J).pages, 45);
});

Deno.test('an outcome paper (§44) is read lightly: no issues, no demand, no date to act by; its amount is kept as read', () => {
  assert(isOutcomeForm('DROPPED') && isOutcomeForm(' rfd-04 ') && !isOutcomeForm('GSTR-3A') && !isOutcomeForm('DRC-01') && !isOutcomeForm(null));
  const text = userText(ISSUE_CODES, 'DROPPED');
  assertStringIncludes(text, 'outcome');
  assert(!text.includes(ISSUE_CODES[0].code), 'the issue codes are not sent');
  assertStringIncludes(userText(ISSUE_CODES, 'DRC-01'), ISSUE_CODES[0].code);
  const due = { key: 'due_date', value: '2025-05-24', page: 1, quote: 'Date: 24/04/2025' };
  const r = buildResult(coerceReading({ ...SAMPLE, fields: [...SAMPLE.fields, due] }), docInfo([NOTICE_LINES.join('\n')]), { ...claim, form_code: 'DROPPED' }, 'm');
  assertEquals(r.issues, []);
  assertEquals(r.fields.demand, undefined);
  assertEquals(r.fields.due_date, undefined);
  assertEquals(r.detail.reading, 'outcome');
  assertEquals(r.detail.outcome_amount, 150000);
  assertEquals(r.detail.issues_withheld, undefined);
  assertEquals(r.fields.reference_number.quote_ok, true, 'its own facts are still read and checked');
});
