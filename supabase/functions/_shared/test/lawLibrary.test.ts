// The law library's prompt list and citation gate (docs/GST_LAW_LIBRARY.md):
//   deno test supabase/functions/_shared/test/lawLibrary.test.ts
import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { type Authority, authoritiesForPrompt, checkCitations, loadAuthorities, normaliseFy } from '../lawLibrary.ts';

const a = (p: Partial<Authority> & Pick<Authority, 'kind' | 'citation'>): Authority => ({
  id: p.citation, title: '', date: null, court: null, holding: 'A holding.', paragraph_text: null, issue_codes: [], sections: [],
  fy_from: null, fy_to: null, verified: false, status: 'in_force', ...p,
});

const LIB: Authority[] = [
  a({ kind: 'circular', citation: 'Circular No. 183/15/2022-GST', date: '2022-12-27', court: 'CBIC (GST Policy Wing)', sections: ['16(2)(c)', '73'], fy_from: '2017-18', fy_to: '2018-19' }),
  a({ kind: 'circular', citation: 'Circular No. 193/05/2023-GST', verified: true }),
  a({ kind: 'notification', citation: 'Notification No. 13/2022-Central Tax', sections: ['73(10)', '168A'] }),
  a({ kind: 'instruction', citation: 'Instruction No. 01/2022-23 (GST-Investigation)' }),
  a({ kind: 'section', citation: 'Section 16(4), CGST Act 2017' }),
  a({ kind: 'section', citation: 'Section 75(4), CGST Act 2017' }),
  a({ kind: 'rule', citation: 'Rule 86A, CGST Rules 2017', sections: ['Rule 86A'] }),
  a({ kind: 'section', citation: 'Section 13(8)(b), IGST Act 2017', sections: ['IGST 13(8)(b)'] }),
  a({ kind: 'judgment', citation: 'Suncraft Energy Pvt. Ltd. v. Assistant Commissioner, State Tax, MAT 1218 of 2023', court: 'Calcutta High Court',
    paragraph_text: 'there shall not be any automatic reversal', status: 'in_force' }),
  a({ kind: 'judgment', citation: 'Union of India v. VKC Footsteps India Pvt. Ltd.', court: 'Supreme Court of India', status: 'overruled' }),
  a({ kind: 'judgment', citation: 'Arise India Ltd. v. Commissioner of Trade & Taxes, Delhi, W.P.(C) 2106 of 2015' }),
];

Deno.test('checkCitations: numbered instruments match whatever the spacing, dots, hyphens and zeros', () => {
  const text = [
    'Reliance is placed on Circular No.183/15/2022-GST and circular 193/5/2023 GST,',
    'on Notification No. 13 / 2022 - Central Tax and on Instruction No. 1/2022-23.',
  ].join(' ');
  assertEquals(checkCitations(text, LIB).unknown, []);
});

Deno.test('checkCitations: an instrument not in the library is reported once, as written', () => {
  const text = 'See Circular No. 125/44/2019-GST, Circular No. 125/44/2019-GST again, and Notification No. 49/2019-Central Tax.';
  assertEquals(checkCitations(text, LIB).unknown, ['Circular No. 125/44/2019-GST', 'Notification No. 49/2019-Central Tax']);
});

Deno.test('checkCitations: a rate notification is not the tax notification of the same number', () => {
  const r = checkCitations('Notification No. 13/2022-Central Tax (Rate) applies.', LIB).unknown;
  assertEquals(r.length, 1);
  assertStringIncludes(r[0], '13/2022');
});

Deno.test('checkCitations: sections and rules, by their sub-sections either way', () => {
  const ok = 'Under section 16(4), Section 16 (4) of the Act, section 75(4), section 73(10), section 13(8)(b) and rule 86A of the Rules.';
  assertEquals(checkCitations(ok, LIB).unknown, []);
  const bad = checkCitations('Section 129(3) and Section 16(2)(c) and Rule 142(1A) apply.', LIB).unknown;
  // 16(2)(c) is in the circular's sections; 129 and Rule 142 are nowhere.
  assertEquals(bad, ['Section 129(3)', 'Rule 142(1A)']);
});

Deno.test('checkCitations: cases by either party, v. / vs / versus, case and punctuation ignored', () => {
  const ok = 'As held in M/s Suncraft Energy Private Limited vs Assistant Commissioner and in Union of India versus VKC Footsteps,'
    + ' and in Arise India Limited v. CTT, the credit stands.';
  assertEquals(checkCitations(ok, LIB).unknown, []);
  const bad = checkCitations('The ratio in Bharti Airtel Ltd v. Union of India and in Safari Retreats Pvt Ltd vs Chief Commissioner applies.', LIB).unknown;
  assertEquals(bad.length, 2);
  assertStringIncludes(bad[0], 'Bharti Airtel');
  assertStringIncludes(bad[1], 'Safari Retreats');
});

Deno.test('checkCitations: nothing to check, an empty library flags everything cited', () => {
  assertEquals(checkCitations('', LIB).unknown, []);
  assertEquals(checkCitations('No authority is cited here.', LIB).unknown, []);
  assertEquals(checkCitations('Circular No. 183/15/2022-GST', []).unknown, ['Circular No. 183/15/2022-GST']);
});

Deno.test('authoritiesForPrompt: numbered, with date, court, holding, paragraph and verification', () => {
  const out = authoritiesForPrompt(LIB.slice(0, 2).concat(LIB[8], LIB[9]));
  const lines = out.split('\n');
  assertEquals(lines[0], 'A1. Circular No. 183/15/2022-GST (27 Dec 2022; CBIC (GST Policy Wing)) [not yet verified; FY 2017-18 to 2018-19]');
  assertStringIncludes(out, 'A2. Circular No. 193/05/2023-GST [partner verified]');
  assertStringIncludes(out, 'Holding: A holding.');
  assertStringIncludes(out, 'Paragraph: "there shall not be any automatic reversal"');
  assertStringIncludes(out, 'A4. Union of India v. VKC Footsteps India Pvt. Ltd. (Supreme Court of India) [not yet verified; OVERRULED');
  assertEquals(authoritiesForPrompt([]), '');
});

Deno.test('loadAuthorities: calls gst_law_lookup, maps rows, never throws', async () => {
  let args: Record<string, unknown> = {};
  const sb = { rpc: (fn: string, p: Record<string, unknown>) => { assertEquals(fn, 'gst_law_lookup'); args = p; return Promise.resolve({ data: [{ ...LIB[0], score: 9, bench: null }, { kind: 'bogus', citation: 'x' }], error: null }); } };
  const got = await loadAuthorities(sb, { issueCodes: ['ITC_NONFILER'], sections: ['Section 16(2)(c)'], fy: 'FY 2018-2019', text: 'credit', limit: 500 });
  assertEquals(got.length, 1);
  assertEquals(got[0].citation, 'Circular No. 183/15/2022-GST');
  assertEquals(args, { p_issue_codes: ['ITC_NONFILER'], p_sections: ['16(2)(c)'], p_fy: '2018-19', p_limit: 100, p_text: 'credit' });
  assertEquals(await loadAuthorities({ rpc: () => Promise.resolve({ data: null, error: { message: 'no function' } }) }, {}), []);
  assertEquals(await loadAuthorities({ rpc: () => { throw new Error('down'); } }, {}), []);
  assertEquals(await loadAuthorities(null, {}), []);
});

Deno.test('normaliseFy', () => {
  assertEquals(normaliseFy('2019-20'), '2019-20');
  assertEquals(normaliseFy('FY 2019-2020'), '2019-20');
  assertEquals(normaliseFy(null), null);
  assert(normaliseFy('none') === null);
});
