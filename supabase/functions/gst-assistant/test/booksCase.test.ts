import { assert, assertEquals } from '@std/assert';
import { booksSystemPrompt, booksUserText, parseBooksRequest, parsePaperRequest, validateBooks, validateTotal } from '../booksCase.ts';

const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
const q = { ledger: 'Legal Fees', group: 'Indirect Expenses', asked: 'Reverse charge?', amount: 3000, options: [{ v: 'no', label: 'No' }, { v: 'intra|18', label: 'Yes' }], entries: [{ d: '2025-12-01', t: 'Payment', p: 'Someone', x: 'advocate bill', a: 3000 }] };

Deno.test('requests are checked', () => {
  const r = parseBooksRequest({ clientId: id, financialYear: '2025-26', questions: [q] });
  assert(!('error' in r) && r.questions[0].id === 'q1' && booksUserText(r).includes('advocate bill'));
  assert('error' in parseBooksRequest({ clientId: id, financialYear: '2025-26', questions: [] }));
  assert('error' in parseBooksRequest({ clientId: id, financialYear: '2025-26', questions: [{ ...q, options: [] }] }));
  assert('error' in parsePaperRequest({ clientId: id, financialYear: '2025-26', paperId: 'x' }));
  assert(booksSystemPrompt('2025-26')[0].text.includes('record_answers'));
});
Deno.test('only an answer of the question itself is taken', () => {
  const r = parseBooksRequest({ clientId: id, financialYear: '2025-26', questions: [q] });
  if ('error' in r) throw new Error(r.error);
  assertEquals(validateBooks({ picks: [{ id: 'q1', v: 'intra|18', why: 'Advocate bill' }] }, r), { picks: [{ id: 'q1', v: 'intra|18', why: 'Advocate bill' }] });
  assertEquals(validateBooks({ picks: [] }, r), { picks: [] });
  assert('error' in validateBooks({ picks: [{ id: 'q1', v: 'intra|12', why: 'x' }] }, r));
  assert('error' in validateBooks({ picks: [{ id: 'q9', v: 'no', why: 'x' }] }, r));
});
Deno.test('a total needs its page and words', () => {
  assertEquals(validateTotal({ found: true, total: 1234567.891, page: 3, label: 'Total income', unit: 'rupees' }), { found: true, total: 1234567.89, page: 3, label: 'Total income', unit: 'rupees' });
  assert('error' in validateTotal({ found: true, total: 5, page: null, label: 'x', unit: '' }));
  assertEquals(validateTotal({ found: false }), { found: false, total: null, page: null, label: '', unit: '' });
});
