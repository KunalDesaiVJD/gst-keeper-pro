#!/usr/bin/env node
// GSTR-9C after the filed GSTR-9 is pulled (30 Dec 2026; docs/GSTR9_9C_WORKINGS.md §59). Made-up figures.
//
//   node scripts/verify-gstr9c-filed-pull.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false, alias: { '@': path.join(root, 'src') } });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const T = await load('src/lib/gstr9/filedG9Ties.ts');
const F = await load('src/utils/gstr9Filed.ts');
const E = await load('src/lib/gstr9/engine.ts');
const D = await load('src/lib/gstr9/defaults.ts');

let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};
const a = (i, c) => ({ iamt: i, camt: c, samt: c, csamt: 0 });
const t = (i, c) => ({ i, c, s: c, x: 0 });

// ── Table 7 of a return with nothing reversed ──
const t6 = { itc_3b: a(500, 100), other: a(0, 7), itc_otr: a(0, 0), supp_non_rchrg: [{ itc_typ: 'ip', ...a(500, 93) }] };
const url = (sec, fp = '032026') => `/returns2/auth/api/gstr9/getDetails?gstin=X&ret_period=${fp}&sec_name=${sec}`;
const cap = (sec, rec, fp) => ({ url: url(sec, fp), body: { status: 1, data: { ['procRecord' + sec.slice(5)]: rec } } });
const nil7 = { tab6o: a(500, 100), net_itc_aval: a(500, 100), editable: 'Y' };
const row = (summary) => ({ summary, arn: 'A', filed_date: '2026-12-30', status: 'Filed' });
const ties = (summary) => T.filedG9Ties(row({ fp: '032026', ...summary }), '2025-26');
is('Table 6 saved as Table 7: 7J from the answer kept with it', ties({ table6: t6, table7: t6, _captures: [cap('TABLE6', t6), cap('TABLE7', nil7)] }).itc, t(500, 100));
is('… and Table 7 is not listed as unread', ties({ table6: t6, table7: t6, _captures: [cap('TABLE7', nil7)] }).unread.includes('Table 7'), false);
is('Table 7 never answered: still unread, never Table 6', ties({ table6: t6, table7: t6, _captures: [cap('TABLE6', t6)] }).itc, null);
is('another year\'s answer is not taken', ties({ table6: t6, table7: t6, _captures: [cap('TABLE7', nil7, '032025')] }).itc, null);
is('a Table 7 saved right is read as before', ties({ table7: { tab6o: a(500, 100), sec17: a(0, 40) } }).itc, t(500, 60));
{
  const p = F.parseFiledGstr9({ fp: '032026', table6: t6, table7: t6, _captures: [cap('TABLE7', nil7)] });
  is('builder Rule 42/43: Table 7 read as whole', p.detail7, true);
  is('… with nothing in 7H (Table 6 "other" is not a reversal)', p.otherReversed.h, t(0, 0));
}

// ── A reason whose difference the pull brought within tolerance ──
{
  const docs = D.emptyDocs();
  const ctx = { clientName: 'TEST', gstin: '24AAAAA0000A1Z5', financialYear: '2025-26', noItcBuilder: false, no9c: false };
  const line = (key) => { const w = E.computeWorkings(docs, ctx); const d = w.diffs.find((x) => x.key === key); return { d, st: E.diffStatus(d, w.tolerance) }; };
  const reason = (n) => { docs.justifications.lines['gstr9c.5R'] = { text: 'Because', diffAt: { t: n, i: 0, c: 0, s: 0, x: 0 }, by: 'A', at: '2026-12-22T00:00:00Z' }; docs.gstr9c.t6Reasons = 'Because'; };
  docs.gstr9c.t5A = 5;
  reason(-139);
  let r = line('gstr9c.5R');
  is('within tolerance now: not "Re-check"', [r.d.stale, r.d.open, r.st.kind], [false, false, 'within']);
  docs.gstr9c.t5A = 500;
  r = line('gstr9c.5R');
  is('still a difference, and it moved: Re-check', [r.d.stale, r.d.open, r.st.label], [true, true, 'Re-check']);
  reason(-500.4);
  r = line('gstr9c.5R');
  is('moved by paise only: the reason stands', [r.d.stale, r.d.open, r.st.label], [false, false, 'Justified']);
}
console.log(failed ? `\n${failed} FAILED` : '\nAll passed');
process.exit(failed ? 1 : 0);
