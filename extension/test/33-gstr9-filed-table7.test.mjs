// 0.21.15: a GSTR-9 filed with no ITC reversed. The portal answers Table 7 with totals only (tab6o, net_itc_aval);
// Table 6 has a row named `other` too, and used to be kept as Table 7. Made-up figures. The REAL functions of content.js.
//   node test/33-gstr9-filed-table7.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const src = fs.readFileSync(new URL('../content.js', import.meta.url), 'utf8');
const fn = (name) => {
  const at = src.indexOf(`  function ${name}(`);
  if (at < 0) throw new Error('content.js has no ' + name);
  let depth = 0;
  for (let k = src.indexOf('{', src.indexOf(')', at)); k < src.length; k += 1) {
    if (src[k] === '{') depth += 1;
    else if (src[k] === '}') { depth -= 1; if (!depth) return src.slice(at, k + 1); }
  }
  throw new Error('unclosed ' + name);
};
const names = ['g9Tables', 'g9Detail7', 'g9Nil7', 'g9Detail6', 'g9Merge', 'g9TryAgain'];
const G = vm.runInNewContext(names.map(fn).join('\n') + `\n;({ ${names.join(', ')} })`);

let failed = 0;
const ok = (c, label) => { if (!c) failed += 1; console.log((c ? 'ok   ' : 'FAIL ') + label); };
const a = (i, c) => ({ iamt: i, camt: c, samt: c, csamt: 0 });
const t6 = { data: { procRecord6: { itc_3b: a(500, 100), other: a(0, 0), isd: a(0, 0), iog: [], supp_non_rchrg: [{ itc_typ: 'ip', ...a(500, 100) }] } }, status: 1 };
const t7nil = { data: { procRecord7: { tab6o: a(500, 100), net_itc_aval: a(500, 100), editable: 'Y' } }, status: 1 };
const t7rows = { data: { procRecord7: { tab6o: a(500, 100), sec17: a(0, 40), net_itc_aval: a(500, 60) } }, status: 1 };
const read = (...answers) => { const out = {}; answers.forEach((x) => G.g9Merge(out, G.g9Tables(x))); return out; };

let r = read(t6, t7nil);
ok(r.table6.supp_non_rchrg && !r.table6.tab6o, 'Table 6 is Table 6');
ok(r.table7 && r.table7.net_itc_aval.iamt === 500 && !r.table7.supp_non_rchrg, 'a Table 7 of totals only is Table 7, not Table 6');
ok(G.g9Detail7(r.table7), 'nothing reversed: Table 7 counts as read, so the pull does not wait for its tile');
r = read(t6);
ok(!r.table7, 'Table 6 alone gives no Table 7');
r = read(t7rows, t6);
ok(r.table7.sec17.camt === 40, 'Table 6 answered last does not take Table 7\'s rows away');
ok(!G.g9Detail7({ tab6o: a(500, 100), net_itc_aval: a(500, 60) }), 'totals that differ, without rows, are not the whole of Table 7');
ok(!G.g9Detail7(a(5, 5)) && !G.g9Detail7(null), 'a bare total or nothing is not Table 7');
ok(G.g9TryAgain('error: GSTN-EXEC1003') && G.g9TryAgain('error: HTTP 503, not JSON') && G.g9TryAgain('error: Failed to fetch'), 'the portal\'s own failure is asked again');
ok(!G.g9TryAgain('none') && !G.g9TryAgain('ok') && !G.g9TryAgain('error: RT-9AS-1010'), 'an answer is not asked again');
console.log(failed ? `${failed} FAILED` : 'All passed');
process.exit(failed ? 1 : 0);
