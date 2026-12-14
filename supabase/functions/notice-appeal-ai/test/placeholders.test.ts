// notice-appeal-ai: Improve resolves the current draft's placeholders; a draft gets its review (§43).
import { assert, assertEquals, assertStringIncludes } from '@std/assert';
import { citationMarks, extractPlaceholders, placeholderBrief, reconcilePlaceholders, resolveFromRecord } from '../placeholders.ts';
import { appealUserText, beginAppeal, mapAppealOutput, mapReview, type AppealDeps } from '../appeal.ts';
import { FakeDb, FakeNet, jsonReply, type J } from '../../notice-ai/test/fake.ts';

const record = {
  case: { client: 'Shree Buildcon', gstin: '24AAAAA0000A1Z5' },
  appeal: { order_ref: 'ZD2408230012305', order_date: '2024-08-20', order_comm_date: '2024-08-22', predeposit: 15088 },
  order: { financial_year: '2019-20', issued_by: 'Assistant Commissioner, Ghatak 12' },
  notices: [{ form_code: 'DRC-01', issue_date: '2024-05-02', reference_number: 'ZD2405240001234' }],
};

Deno.test('placeholders: found once each, never a citation year, a footnote or a citation mark', () => {
  const text = 'Order [date of order] in [2019] 1 SCC 1 [1]. See [citation to confirm]. Hearing [Date of personal hearing] and [date of order] again; [ name of authorised signatory ].';
  assertEquals(extractPlaceholders(text), ['[date of order]', '[Date of personal hearing]', '[name of authorised signatory]']);
  assertEquals(citationMarks(text), 1);
  assertEquals(extractPlaceholders(null), []);
});

Deno.test('placeholders: the record answers what it holds, the rest goes to the model or the client', () => {
  const plan = resolveFromRecord(['[date of order]', '[date of communication of the order]', '[GSTIN]', '[date of the show cause notice]',
    '[reference number of the SCN]', '[amount of pre deposit]', '[name of the appellant]', '[date of personal hearing]', '[name of authorised signatory]'], record);
  const v = Object.fromEntries(plan.map((p) => [p.placeholder, p.value]));
  assertEquals(v['[date of order]'], '20 August 2024');
  assertEquals(v['[date of communication of the order]'], '22 August 2024');
  assertEquals(v['[GSTIN]'], '24AAAAA0000A1Z5');
  assertEquals(v['[date of the show cause notice]'], '2 May 2024');
  assertEquals(v['[reference number of the SCN]'], 'ZD2405240001234');
  assertEquals(v['[amount of pre deposit]'], 'Rs. 15,088');
  assertEquals(v['[name of the appellant]'], 'Shree Buildcon');
  assertEquals(v['[date of personal hearing]'], null);
  assertEquals(v['[name of authorised signatory]'], null);
  const brief = placeholderBrief(plan);
  assertStringIncludes(brief, 'The current text has 9 placeholders');
  assertStringIncludes(brief, '- [date of order] = 20 August 2024');
  assertStringIncludes(brief, 'To resolve from the material, else ask the client:\n- [date of personal hearing]');
  assertEquals(placeholderBrief([]), '');
});

Deno.test('placeholders: after the answer, each gap resolved or needed, and asked once', () => {
  const before = ['[date of order]', '[date of personal hearing]', '[name of authorised signatory]'];
  const answer = 'The order dated 20 August 2024 ... hearing on [date of personal hearing]. Signed [name of authorised signatory]; supplier [GSTIN of the supplier].';
  const r = reconcilePlaceholders(before, answer,
    [{ placeholder: '[date of order]', status: 'resolved', value: '20 August 2024' }, { placeholder: 'date of personal hearing', status: 'needed', value: '' }],
    ['On what date was the personal hearing held, if any?']);
  const by = Object.fromEntries(r.placeholders.map((p) => [p.placeholder, p]));
  assertEquals(by['[date of order]'].status, 'resolved');
  assertEquals(by['[date of order]'].value, '20 August 2024');
  assertEquals(by['[date of personal hearing]'].status, 'needed');
  assertEquals(by['[GSTIN of the supplier]'].status, 'needed', 'a gap the answer added is listed too');
  assert(r.information_needed.includes('On what date was the personal hearing held, if any?'));
  assert(r.information_needed.includes('Name of authorised signatory (information needed from the client)'));
  assert(r.information_needed.includes('GSTIN of the supplier (information needed from the client)'));
  assertEquals(r.information_needed.length, 3, 'the hearing is asked once, in the model\'s words');
});

Deno.test('improve: the plan reaches the model, the answer carries the gaps, a review is kept', async () => {
  const draft = 'Grounds of appeal\n\nThat the order dated [date of order] erred. Hearing [date of personal hearing].';
  const context = {
    ...record, doc_type: 'grounds', mode: 'improve', text: draft,
    order: { ...record.order, section_of_law: '73(9)', form_code: 'DRC-07', reading: 'ITC of Rs. 2,00,000 disallowed.' },
    issues: [{ issue_code: 'ITC_NONFILER', title: 'Supplier did not file' }],
  };
  const db = new FakeDb({
    notice_appeal_ai_begin: () => ({ run_id: 'ar9', context }),
    notice_appeal_ai_finish: (a) => ({ id: a.p_run_id, status: a.p_status, output: a.p_output }),
    notice_precedents_for: () => [
      { id: 'lp-1', source: 'learning_pair', client_id: 'other', title: 'Supplier non filer', issue_code: 'ITC_NONFILER', notice_form: 'DRC-01', excerpt: 'Allegation: x. Response: y.' },
      { id: 'd-1', source: 'filed_reply', client_id: '00000000-0000-0000-0000-0000000000c1', title: 'Reply to DRC 01', excerpt: 'The appellant submits.' },
    ],
    notice_precedents_mark_used: () => null,
    notice_appeal_ai_review_save: () => ({ ok: true }),
  });
  let n = 0;
  const net = new FakeNet({}, () => (++n === 1
    ? jsonReply({ title: 'Grounds of appeal', sections: [{ heading: 'Ground 1', text: 'That the order dated 20 August 2024 erred. Hearing [date of personal hearing]. See [citation to confirm].', precedents_used: [] }],
      prayer: 'Set aside.', client_questions: [], information_needed: [], placeholders: [{ placeholder: '[date of order]', status: 'resolved', value: '20 August 2024' }], cautions: [], precedents_used: [] })
    : jsonReply({ verdict: 'ready_for_partner', structure: [{ item: 'Prayer', present: true, note: '' }, { item: 'Verification', present: false, note: 'missing' }],
      figures: [{ figure: 'Rs. 2,00,000', traced: true, source: 'order' }], citations: [{ citation: 'Circular 183/15/2022', in_library: false }], placeholders: [], issues: ['Add a verification.'] })));
  const deps: AppealDeps = { db, claude: net.client() };
  const r = await beginAppeal(deps, { client_id: '00000000-0000-0000-0000-0000000000c1', case_key: 'AD1', appeal_key: 'ZD2408230012305', doc_type: 'grounds', mode: 'improve', text: draft });
  const done = await r.done! as J;

  const ask = net.claude[0].body;
  const userText = JSON.stringify(ask.messages);
  assertStringIncludes(userText, '[date of order] = 20 August 2024');
  assertStringIncludes(userText, 'F1 (a paragraph pair the firm verified');
  assertStringIncludes(userText, 'another client');
  assertStringIncludes(userText, 'Limitation, computed from the record');
  assertStringIncludes(userText, 'Section 155 of the CGST Act, 2017');
  assertStringIncludes(userText, 'The law library holds no authority');
  assertStringIncludes(ask.system, 'cited only from the law library');
  assertEquals(db.called('notice_precedents_mark_used')[0].args.p_pair_ids, ['lp-1'], 'only the pairs are counted');

  const out = db.called('notice_appeal_ai_finish')[0].args.p_output;
  assert(out.information_needed.some((x: string) => x.startsWith('Date of personal hearing')));
  assertEquals(out.placeholders.find((p: J) => p.placeholder === '[date of order]').status, 'resolved');
  assertEquals(out.computed.limitation[0].fy, '2019-20');
  assertEquals(out.firm_precedents.length, 2);

  // The second pass: the code's own findings win over a too kind verdict.
  assertEquals(net.claude.length, 2);
  assertStringIncludes(net.claude[1].body.system, 'You do not rewrite it');
  const saved = db.called('notice_appeal_ai_review_save')[0].args;
  assertEquals(saved.p_run_id, 'ar9');
  assertEquals(saved.p_review.verdict, 'needs_work');
  assertEquals(saved.p_review.counts, { missing: 1, untraced: 0, citations_flagged: 1, placeholders: 1 });
  assertEquals(saved.p_review.citation_marks, 1);
  assertEquals(done.review.verdict, 'needs_work');
});

Deno.test('review: a failed second pass never undoes the draft', async () => {
  const db = new FakeDb({
    notice_appeal_ai_begin: () => ({ run_id: 'ar10', context: { ...record, doc_type: 'facts', mode: 'draft' } }),
    notice_appeal_ai_finish: (a) => ({ id: a.p_run_id, status: a.p_status }),
    notice_appeal_ai_review_save: () => { throw new Error('down'); },
  });
  let n = 0;
  const net = new FakeNet({}, () => (++n === 1
    ? jsonReply({ title: 'Statement of facts', sections: [{ heading: 'Background', text: 'The appellant.', precedents_used: [] }], prayer: '', client_questions: [], information_needed: [], placeholders: [], cautions: [], precedents_used: [] })
    : jsonReply({ verdict: 'ready_for_partner', structure: [], figures: [], citations: [], placeholders: [], issues: [] })));
  const r = await beginAppeal({ db, claude: net.client() }, { client_id: '00000000-0000-0000-0000-0000000000c1', case_key: 'AD1', appeal_key: 'ZD1', doc_type: 'facts' });
  const done = await r.done! as J;
  assertEquals(done.status, 'done');
  assertEquals(db.called('notice_appeal_ai_finish').length, 1);
});

Deno.test('review and output mapping: pure parts', () => {
  const rv = mapReview({ verdict: 'ready_for_partner', structure: [{ item: 'Prayer', present: true, note: '' }], figures: [], citations: [], placeholders: [], issues: [] }, 'Text with no gaps.', []);
  assertEquals(rv.verdict, 'ready_for_partner');
  const out = mapAppealOutput({ title: 'T', sections: [{ heading: 'H', text: 'Dated [date of hearing].', precedents_used: [] }], prayer: '', information_needed: [], placeholders: [] }, new Map(), []);
  assertEquals((out.information_needed as string[])[0], 'Date of hearing (information needed from the client)');
  // The full order is given: no cut at 2,000 characters.
  const long = 'x'.repeat(15000);
  assertStringIncludes(appealUserText({ doc_type: 'grounds', order: { reading: long } }).text, long);
});
