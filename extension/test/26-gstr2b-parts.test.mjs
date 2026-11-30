// 0.19.8: a large GSTR-2B (summary, file count `fc`, no docdata) is read part
// by part and its documents merged. Runs the shipped fetch2bParts from
// content.js against a fake portal.
//   node test/26-gstr2b-parts.test.mjs
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../content.js', import.meta.url), 'utf8');
const a = src.indexOf('  // ── 2B parts (0.19.8) ──');
const b = src.indexOf('  // ── end 2B parts ──');
if (a < 0 || b < 0) throw new Error('2B parts block not found in content.js');
const { fetch2bParts, merge2bDocdata } = new Function(`${src.slice(a, b)}; return { fetch2bParts, merge2bDocdata };`)();

let failed = 0;
const ok = (cond, name) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`); if (!cond) failed += 1; };

// A portal that answers parts by `file_num` only (file_number gives the summary again).
const part = (i) => ({ data: { docdata: { b2b: [{ ctin: 'X' + i, inv: [{ inum: 'I' + i }] }], cdnr: i === 2 ? [{ ctin: 'C', nt: [] }] : undefined } } });
const seen = [];
const portal = async (u) => {
  seen.push(u);
  const m = u.match(/[?&](file_number|file_num|fn)=(\d+)/);
  if (!m) throw new Error('no part');
  if (m[1] !== 'file_num') return { data: { fc: 3, itcsumm: {} } };
  return part(Number(m[2]));
};
const got = await fetch2bParts('062025', 3, portal);
ok(got.param === 'file_num' && got.parts === 3, 'finds the parameter the portal answers to (file_num) and reads 3 parts');
ok(got.docdata.b2b.length === 3 && got.docdata.b2b.map((x) => x.ctin).join() === 'X1,X2,X3', 'merges every part\'s B2B suppliers in order');
ok(Array.isArray(got.docdata.cdnr) && got.docdata.cdnr.length === 1, 'merges a section only one part holds');
ok(seen.every((u) => u.startsWith('https://gstr2b.gst.gov.in/gstr2b/auth/api/gstr2b/getdata?rtnprd=062025&')), 'asks only the portal\'s getdata for that month');

const none = await fetch2bParts('062025', 2, async () => ({ data: { fc: 2 } }));
ok(!none.docdata && /no documents for part 1 of 2/.test(none.problem), 'a portal that gives no parts: summary only, with the reason');

const broken = await fetch2bParts('062025', 2, async (u) => (/=1$/.test(u) ? part(1) : { data: {} }));
ok(!broken.docdata && /part 2 of 2/.test(broken.problem), 'a part missing: nothing half-read is kept');

const nested = merge2bDocdata({ rej: { b2b: [1] } }, { rej: { b2b: [2], cdnr: [3] } });
ok(nested.rej.b2b.join() === '1,2' && nested.rej.cdnr.join() === '3', 'nested sections (rejected) merge too');

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log('all passed');
