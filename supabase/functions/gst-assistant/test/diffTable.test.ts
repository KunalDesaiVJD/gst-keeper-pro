// Mode itc_case: what is sent, and what is refused. The whole path with the engine: scripts/verify-gstr9-itc-case.mjs.
import { assert, assertEquals } from '@std/assert';
import { parseCaseRequest, validateCase, type CaseRequest } from '../diffTable.ts';

const T = (i = 0) => ({ i, c: 0, s: 0, x: 0 });
const body = {
  clientId: '00000000-0000-4000-8000-000000000001',
  case: {
    financialYear: '2025-26',
    rows: [{ id: 'more', block: 'main', section: 'difference', label: 'Claimed more than the books', value: T(50000), logic: 'x', law: ['s50_3', 'nope'] }],
    blocks: [], facts: [{ id: 'drc03', text: 'No DRC-03 is recorded.' }],
    remarks: [{ id: 'dti.year', label: 'Year', text: 'paid', reason: 'Paid through DRC-03', diff: T(-50000), side: 'The GSTR-3B claims IGST 50,000.00 more than the books.', floor: { why: 'none recorded', fix: 'record it' } }],
  },
};
const answer = (verdict: string, summary = 'IGST of ₹50,000 is in excess.') => ({
  summary, blocks: [], columns: [], order: [], rows: [{ id: 'more', logic: 'Must be paid back.', law: ['s50_3'] }],
  remarks: [{ id: 'dti.year', verdict, why: 'No DRC-03 is recorded.', need: 'Record it.', ready: '', law: ['r142_2'] }],
});

Deno.test('the request keeps only known law and needs a client', () => {
  const r = parseCaseRequest(body) as CaseRequest;
  assertEquals(r.rows[0].law, ['s50_3']);
  assert('error' in parseCaseRequest({ ...body, clientId: 'x' }));
});
Deno.test('a figure of its own, or a verdict softer than the check, is refused', () => {
  const r = parseCaseRequest(body) as CaseRequest;
  assert(!('error' in validateCase(answer('not_allowed'), r)));
  assert('error' in validateCase(answer('allowed'), r));
  assert('error' in validateCase(answer('not_allowed', 'IGST of ₹51,000 is in excess.'), r));
});
