import { assert, assertEquals } from '@std/assert';
import { entitySystemPrompt, entityUserText, parseEntityRequest, RECORD_ENTITY_TOOL, validateEntity } from '../rule86bEntity.ts';

Deno.test('requests are checked', () => {
  assert(!('error' in parseEntityRequest({ clientId: '0f8fad5b-d9cb-469f-a165-70867728950e', financialYear: '2025-26' })));
  assert('error' in parseEntityRequest({ clientId: 'x', financialYear: '2025-26' }));
  assert('error' in parseEntityRequest({ clientId: '0f8fad5b-d9cb-469f-a165-70867728950e', financialYear: '2025' }));
});

Deno.test('the prompt and the user text carry the record as data', () => {
  assert(entitySystemPrompt()[0].text.includes('record_entity'));
  const u = entityUserText({ name: 'GUJARAT STATE PETRONET LTD', gstin: '24AABCG1234A1Z5' }, '2025-26');
  assert(u.includes('"pan_status":"C (company)"'));
  assertEquals(RECORD_ENTITY_TOOL.name, 'record_entity');
});

Deno.test('readings are checked; an unsure yes is read as none', () => {
  assertEquals(validateEntity({ kind: 'psu', reason: 'State owned', confidence: 'high' }), { kind: 'psu', reason: 'State owned', confidence: 'high' });
  const low = validateEntity({ kind: 'psu', reason: 'Name has Corporation', confidence: 'low' });
  assert(!('error' in low) && low.kind === 'none');
  assert('error' in validateEntity({ kind: 'bank', reason: 'x', confidence: 'high' }));
  assert('error' in validateEntity({ kind: 'none', reason: '', confidence: 'high' }));
});
