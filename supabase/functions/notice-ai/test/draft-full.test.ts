// Assist mode draft_full (§16) and its review pass (§17), without the real API:
//   deno test --allow-read supabase/functions/notice-ai/test/
import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { AI_EFFORT, AI_MODEL } from '../../_shared/aiModel.ts';
import { runAssist } from '../assist.ts';
import { computeObjections, sectionOf } from '../draft/objections.ts';
import { buildSections, coerceFullReply, renderBody } from '../draft/render.ts';
import { findCitations, markCitations, placeholders, untracedFigures, CONFIRM } from '../draft/review.ts';
import { FakeDb, FakeNet, jsonReply, SUPA, type J } from './fake.ts';

const ctx: J = {
  mode: 'draft_full',
  client_id: 'c1',
  today: '2026-12-16',
  notice: {
    form_code: 'DRC-01', reference_number: 'ZD-SCN-9', issue_date: '2025-02-10', section_of_law: '73', financial_year: '2019-20',
    amount_of_demand: 1812000, due_date: '2025-03-12', din: null, hearing_date: '2025-03-01', issued_by: 'State Tax Officer, Ghatak 5',
  },
  reply_facts: {
    client_name: 'Alpha Traders Private Limited', gstin: '24AAAAA0000A1Z5', officer: 'State Tax Officer', form_name: 'FORM GST DRC 01',
    notice_ref: 'ZD-SCN-9', notice_date_long: '10 February 2025', section_text: 'section 73 of the Central Goods and Services Tax Act, 2017',
    period_text: 'the financial year 2019/20', demand_heads_text: 'tax of Rs. 12,00,000, interest of Rs. 4,12,000 and penalty of Rs. 2,00,000',
    demand_total_figure: 'Rs. 18,12,000', reply_due_long: '12 March 2025', place: 'Surat', signatory: 'Authorised Signatory', today_long: '16 December 2026',
  },
  limitation: { fy: '2019-20', regime: '73', s73_scn_by: '2024-11-30', s73_order_by: '2025-02-28', s74_scn_by: '2025-06-30', confirmed: true },
  case_notices: [],
  reading: { summary: 'Show cause notice proposing ITC reversal for supplier non filing.' },
  issues: [{ id: 'i1', seq: 1, title: 'ITC of non filing suppliers', issue_code: 'ITC_NONFILER', amount: 1200000, explained_amount: 800000, text: 'Para 3. ITC Rs. 12,00,000 of suppliers who did not file.' }],
  annexures: [{ annexure_no: 1, title: 'Annexure 1: Supplier wise reconciliation', status: 'ready', explained_amount: 800000 }],
  documents: [],
  examples: [{ id: '11111111-1111-1111-1111-111111111111', for_issue: 1, origin: 'position', allegation: 'x', response: 'y' }],
};

const fullAnswer = {
  opening: ['The noticee files this reply without prejudice to its rights and contentions.'],
  preliminary_objections: [{ key: 'limitation', heading: 'The notice is time barred', text: 'The notice dated 10 February 2025 was issued after 30 November 2024.', basis: 'limitation' }],
  facts: ['The noticee is registered with GSTIN 24AAAAA0000A1Z5.'],
  issues: [{ issue_seq: 1, heading: 'ITC of non filing suppliers', paragraphs: ['Of Rs. 12,00,000, Rs. 8,00,000 is reconciled in Annexure 1.', 'Reliance is placed on Circular No. 183/15/2022 GST and on Safari Retreats Private Limited v. Chief Commissioner.', 'A stray figure of Rs. 9,99,999 appears here.'], annexures: ['Annexure 1'], examples_used: ['E1'] }],
  interest_penalty: ['No interest under section 50 arises.'],
  hearing: 'The noticee requests a personal hearing under section 75(4).',
  prayer: ['take this reply on record', 'drop the proceedings', 'grant a personal hearing'],
  client_questions: ['[supplier confirmations]'], cautions: [], examples_used: ['E1'], precedents_used: [],
};

Deno.test('objections come from the data: time bar, DIN, DRC 01A, section 75(7), a hearing that has passed', () => {
  const o = computeObjections(ctx);
  const keys = o.map((x) => `${x.key}:${x.applies}`);
  assert(keys.includes('limitation:applies'), keys.join());
  assert(keys.includes('din_missing:check'));
  assert(keys.includes('drc01a_missing:check'));
  assert(keys.includes('demand_75_7:applies'));
  assert(keys.includes('hearing_75_4:check'));
  assertEquals(sectionOf('u/s 74A(1)'), '74A');
  // FY 2024/25 under section 73: the wrong section.
  const w = computeObjections({ ...ctx, notice: { ...ctx.notice, financial_year: '2024-25', din: 'X' }, limitation: { fy: '2024-25', regime: '74A', scn_by: '2028-08-01', confirmed: true } });
  assertEquals(w.map((x) => x.key).includes('wrong_section_74a'), true);
  assertEquals(w.map((x) => x.key).includes('limitation'), false);
  assertEquals(computeObjections({ ...ctx, notice: { ...ctx.notice, form_code: 'RFD-08' } }), []);
});

Deno.test('the full reply renders in order, numbered, with the frame from the firm\'s data', () => {
  const body = renderBody(buildSections(coerceFullReply(fullAnswer), ctx));
  const order = ['To,', 'Reference:', 'Respected Sir or Madam,', 'A. PRELIMINARY OBJECTIONS', 'B. STATEMENT OF FACTS', 'C. SUBMISSIONS ON EACH ISSUE',
    'Issue 1: ITC of non filing suppliers', 'D. INTEREST AND PENALTY', 'E. PERSONAL HEARING', 'F. PRAYER', 'G. DOCUMENTS RELIED UPON', 'For Alpha Traders Private Limited', 'VERIFICATION'];
  let at = -1;
  for (const o of order) { const i = body.indexOf(o); assert(i > at, `${o} out of order`); at = i; }
  assertStringIncludes(body, 'Place: Surat');
  assertStringIncludes(body, 'Annexure 1: Supplier wise reconciliation');
  assertStringIncludes(body, '(c) grant a personal hearing.');
  assertStringIncludes(body, '1. The noticee files this reply');
  assert(!/[‐-―]/.test(body), 'no dash written by the renderer');
});

Deno.test('the checks by rule: citations, figures, placeholders', () => {
  const body = 'Per Circular No. 183/15/2022 GST and Circular No. 170/02/2022 GST, and Safari Retreats Private Limited v. Chief Commissioner, Rs. 12,00,000 and Rs. 9,99,999. [amount to confirm]';
  assertEquals(findCitations(body).map((c) => c.kind), ['circular', 'circular', 'case']);
  const m = markCitations(body, 'Library: Circular No. 170/02/2022 GST dated 6 July 2022');
  assertEquals(m.unknown.length, 2);
  assertStringIncludes(m.body, `183/15/2022 GST ${CONFIRM}`);
  assert(!m.body.includes(`170/02/2022 GST ${CONFIRM}`));
  assertEquals(markCitations(m.body, '').body.split(CONFIRM).length, m.body.split(CONFIRM).length + 1, 'only the one not yet marked is marked again');
  assertEquals(untracedFigures(body, ctx), ['Rs. 9,99,999']);
  assertEquals(placeholders(`${body} ${CONFIRM}`), ['[amount to confirm]']);
});

Deno.test('draft_full: two calls at the one model and effort, the review stored with the run', async () => {
  const db = new FakeDb({
    ai_assist_begin: () => ({ run_id: 'r9', context: ctx }),
    ai_assist_finish: (a) => ({ id: a.p_run_id, status: a.p_status, output: a.p_output, usage: a.p_usage }),
  });
  const net = new FakeNet({}, (_req, n) => n === 1
    ? jsonReply(fullAnswer, { input_tokens: 30000, output_tokens: 6000 })
    : jsonReply({ summary: 'One figure to trace.', items: [{ category: 'figure', severity: 'warning', section: 'Issue 1', text: 'Rs. 9,99,999 is not in the material.' }] }, { input_tokens: 20000, output_tokens: 800 }));
  const r = await runAssist({ db, claude: net.client(), supabaseUrl: SUPA, agentId: 'edge:t', version: 't' },
    { notice_id: '00000000-0000-0000-0000-0000000000a9', mode: 'draft_full', actor: 'Staff' });
  assertEquals(r.status, 'done');
  assertEquals(db.called('ai_assist_begin')[0].args.p_mode, 'draft_full');
  assertEquals(net.claude.length, 2);
  for (const c of net.claude) assertEquals([c.body.model, c.body.output_config.effort], [AI_MODEL, AI_EFFORT]);
  assertStringIncludes(net.claude[0].body.messages[0].content[0].text, 'Objections the data supports');
  assertStringIncludes(net.claude[0].body.messages[0].content[0].text, 'Law library: none supplied');
  assertStringIncludes(net.claude[1].body.system, 'You do not rewrite it');
  const out = db.called('ai_assist_finish')[0].args.p_output;
  assertStringIncludes(out.body, `183/15/2022 GST ${CONFIRM}`);
  assertEquals(out.paragraphs[0].issue_seq, 1);
  assertEquals(out.paragraphs[0].examples_used, ['11111111-1111-1111-1111-111111111111']);
  const kinds = out.review.items.map((i: J) => `${i.source}:${i.category}`);
  assert(kinds.includes('check:citation') && kinds.includes('check:figure') && kinds.includes('ai:figure'), kinds.join());
  assertEquals(out.review.summary, 'One figure to trace.');
  assertEquals(db.called('ai_assist_finish')[0].args.p_usage.input_tokens, 50000);
  assertEquals(db.called('ai_assist_finish')[0].args.p_usage.calls, 2);
});

Deno.test('draft_full: a failed review leaves the checks by rule; a failed draft fails the run', async () => {
  const db = new FakeDb({ ai_assist_begin: () => ({ run_id: 'r9', context: ctx }), ai_assist_finish: (a) => ({ status: a.p_status, output: a.p_output, error: a.p_error }) });
  const net = new FakeNet({}, (_r, n) => (n === 1 ? jsonReply(fullAnswer) : { status: 400, errorType: 'invalid_request_error', message: 'bad' }));
  await runAssist({ db, claude: net.client(), supabaseUrl: SUPA, agentId: 'e', version: 't' }, { notice_id: '00000000-0000-0000-0000-0000000000a9', mode: 'draft_full' });
  const out = db.called('ai_assist_finish')[0].args.p_output;
  assert(out.review.ai_error);
  assert(out.review.items.length > 0);
  const db2 = new FakeDb({ ai_assist_begin: () => ({ run_id: 'r9', context: ctx }), ai_assist_finish: (a) => ({ status: a.p_status, error: a.p_error }) });
  const net2 = new FakeNet({}, () => ({ status: 400, errorType: 'invalid_request_error', message: 'bad' }));
  const r2 = await runAssist({ db: db2, claude: net2.client(), supabaseUrl: SUPA, agentId: 'e', version: 't' }, { notice_id: '00000000-0000-0000-0000-0000000000a9', mode: 'draft_full' });
  assertEquals(r2.status, 'failed');
  assertEquals(net2.claude.length, 1);
});
