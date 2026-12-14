// _shared/firmPrecedents.ts: read through supabase-js or the Edge wrapper; never throws; pairs counted (§18).
import { assertEquals, assertStringIncludes } from '@std/assert';
import { loadPrecedents, precedentsForPrompt } from '../../_shared/firmPrecedents.ts';

const me = '00000000-0000-0000-0000-0000000000c1';
const rows = [
  { id: 'lp-1', source: 'learning_pair', client_id: 'other', title: 'Non filer', issue_code: 'ITC_NONFILER', notice_form: 'DRC-01', excerpt: 'A'.repeat(4000) },
  { id: 'n-1', source: 'filed_reply', client_id: me, title: 'Reply to DRC-01', excerpt: 'Filed.' },
  { id: 'x', source: 'something_else', client_id: me, excerpt: 'dropped' },
  { id: 'y', source: 'approved_draft', client_id: me, excerpt: '   ' },
];

Deno.test('precedents: supabase-js shape, mapped, clipped, pairs counted', async () => {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const sb = { rpc: (fn: string, args: Record<string, unknown>) => { calls.push({ fn, args }); return Promise.resolve({ data: fn === 'notice_precedents_for' ? rows : 1, error: null }); } };
  const list = await loadPrecedents(sb, { clientId: me, issueCodes: ['itc_nonfiler', 'OTHER', ''], formCode: 'DRC-01', text: 'supplier', limit: 6 });
  assertEquals(list.length, 2);
  assertEquals(list[0].same_client, false);
  assertEquals(list[0].excerpt.length, 2500);
  assertEquals(list[1], { source: 'filed_reply', notice_form: null, issue_code: null, title: 'Reply to DRC-01', excerpt: 'Filed.', client_id: me, same_client: true });
  assertEquals(calls[0].args.p_issue_codes, ['ITC_NONFILER']);
  assertEquals(calls[1], { fn: 'notice_precedents_mark_used', args: { p_pair_ids: ['lp-1'] } });
  const text = precedentsForPrompt(list);
  assertStringIncludes(text, 'F1 (a paragraph pair the firm verified (what the notice alleged, how the firm answered); another client; form DRC-01; issue ITC_NONFILER)');
  assertStringIncludes(text, 'F2 (a reply the firm filed; the same client)');
  assertEquals(precedentsForPrompt([]), '');
});

Deno.test('precedents: an error or a throw gives none', async () => {
  assertEquals(await loadPrecedents({ rpc: () => Promise.resolve({ data: null, error: { message: 'no function' } }) }, { clientId: me, issueCodes: [] }), []);
  assertEquals(await loadPrecedents({ rpc: () => Promise.reject(new Error('down')) }, { clientId: me, issueCodes: [] }), []);
  assertEquals(await loadPrecedents(null, { clientId: me, issueCodes: [] }), []);
});
