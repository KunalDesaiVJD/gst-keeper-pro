// Mode help_review (14 Help, §58): what is sent and what is left out of the answer. The whole path with the engine: scripts/verify-gstr9-help.mjs.
import { assert, assertEquals } from '@std/assert';
import { parseHelpRequest, parseMark, validateHelp, withMark, type HelpRequest } from '../helpReview.ts';

const clientId = '00000000-0000-4000-8000-000000000001';
const body = {
  clientId,
  case: {
    financialYear: '2025-26', digest: 'd', figures: ['Table 12: IGST ₹50,000.00'],
    findings: [
      { id: 'line.dti.year', sig: 's1', step: 'duties', level: 'open', title: 'Input tax', what: 'IGST ₹50,000.00', options: [], reasons: [{ id: 't12', label: 'Table 12' }], mayWrite: true, remark: '' },
      { id: 'line.gstr9c.12F', sig: 's2', step: 'gstr9c', level: 'open', title: '12F', what: 'IGST ₹50,000.00', options: [], reasons: [], mayWrite: false, remark: '' },
    ],
    ledgers: [{ ref: 'P1', id: 'r1', list: 'purchases', name: 'Printing', text: 'value ₹1,000.00', values: { section: 'purchase', head: 'purchases' } }],
  },
};
const req = parseHelpRequest(body) as HelpRequest;

Deno.test('a client, a year and something to review are needed', () => {
  assertEquals(req.findings.length, 2);
  assert('error' in parseHelpRequest({ ...body, clientId: 'x' }));
  assert('error' in parseHelpRequest({ clientId, case: { financialYear: '2025-26' } }));
});

Deno.test('no GSTR-9C words, no unknown amount, no change of a figure', () => {
  const r = validateHelp({
    summary: 'IGST of ₹50,000 is open.', order: ['line.dti.year', 'gone'],
    items: [
      { id: 'line.dti.year', why: 'It was reversed later.', pick: 't12', ready: 'ITC of ₹50000 reversed in the GSTR-3B of [month].' },
      { id: 'line.gstr9c.12F', why: 'It adds to ₹77,777.', pick: 't12', ready: 'Words for 9C.' },
    ],
    extra: [
      { step: 'purchases', title: 'Printing is an expense', what: 'Move it.', change: { ref: 'P1', field: 'section', to: 'expense' } },
      { step: 'purchases', title: 'Value', what: 'Change it.', change: { ref: 'P1', field: 'taxable', to: '9' } },
    ],
  }, req);
  assert(!('error' in r));
  assertEquals(r.order, ['line.dti.year']);
  assertEquals(r.items.map((x) => [x.id, x.pick, x.ready]), [['line.dti.year', 't12', 'ITC of ₹50,000 reversed in the GSTR-3B of [month].']]);
  assertEquals(r.extra.map((x) => x.change?.to ?? null), ['expense', null]);
});

Deno.test('a mark needs a reason and can be taken off', () => {
  const m = { clientId, financialYear: '2025-26', id: 'sales.rate.a1', sig: 's' };
  assert('error' in parseMark({ ...m, reason: 'ok' }));
  const p = parseMark({ ...m, reason: 'As in the books' });
  assert(!('error' in p));
  const one = withMark(null, p, 'A', 't');
  assertEquals(one['sales.rate.a1'].by, 'A');
  assertEquals(withMark({ marks: one }, { ...p, reason: null }, 'A', 't'), {});
});
