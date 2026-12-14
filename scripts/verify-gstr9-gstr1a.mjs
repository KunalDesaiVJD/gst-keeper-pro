#!/usr/bin/env node
// GSTR-9 Tables 4 / 5 with the GSTR-1A effect (§6 position 48 of docs/GSTR9_9C_WORKINGS.md).
// The firm's case of 10 Dec 2026 (FY 2025-26): the GSTR-1 of Nov and Dec 2025 reported exports
// with payment of tax (4C) that the GSTR-1A / books / GSTR-3B treat as exports under LUT (5A).
// The portal's system-computed GSTR-9 still had them in 4C, Table 5 is the books', so 5N counted
// ₹9,42,523.11 twice and Table 17 (filled from the books) fell short by exactly that.
//
//   node scripts/verify-gstr9-gstr1a.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = async (rel) => {
  const out = buildSync({ entryPoints: [path.join(root, rel)], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
};
const E = await load('src/lib/gstr9/engine.ts');
const D = await load('src/lib/gstr9/defaults.ts');
const H = await load('src/lib/gstr9/hsnCheck.ts');
const V = await load('src/lib/gstr9/variance.ts');
const L = await load('src/lib/gstr9/sourceLock.ts');

let failed = 0;
const eq = (label, got, want) => {
  const ok = Math.abs(got - want) < 0.011;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (want ${want})`}`);
};
const is = (label, got, want) => {
  const ok = got === want;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`);
};
const v = (t, i = 0, c = 0, s = 0) => ({ t, i, c, s, x: 0 });

const docs = D.emptyDocs();
// The portal's system-computed GSTR-9 as pulled on 10 Dec 2026 (GSTR9_CALC 03/2026).
const T4 = docs.portal.gstr9.table4;
T4.b2b = v(27488, 0, 2473.92, 2473.92);
T4.b2c = v(38250, 0, 3442.5, 3442.5);
T4.exp = v(1395016.02, 251102.88);
T4.rchrg = v(257205.31, 22537.01, 11880, 11880);
docs.portal.gstr9.table5.zero_rtd = 2158012.33;
docs.portal.gstr9Meta = { source: 'extension', status: 'NF', fetchedAt: '2026-12-10T11:28:52Z', arn: null, filedDate: null };
// The books (Sales step).
docs.sales.partA = [
  { id: 'a', ledger: 'Consultancy Income-18%', taxable: 452492.91, rate: 18, igst: 81448.72, cgst: 0, sgst: null, cess: 0, category: 'exp_wp', supplyType: 'inter' },
  { id: 'b', ledger: 'Professional Fees Income-18%', taxable: 38250, rate: 18, igst: 0, cgst: 3442.5, sgst: null, cess: 0, category: 'b2c', supplyType: 'intra' },
  { id: 'c', ledger: 'Professional Fees Income-18%', taxable: 27488, rate: 18, igst: 0, cgst: 2473.92, sgst: null, cess: 0, category: 'b2b', supplyType: 'intra' },
];
docs.sales.partB = [{ id: 'd', ledger: 'Consultancy Income-Export', amount: 3100535.44, nature: 'export_wo' }];
const hsn = (id, code, taxable, rate, igst = 0, cgst = 0) => ({ id, hsn: code, description: '', uqc: 'NA', qty: 0, concessional: false, rate, taxable, igst, cgst, sgst: null, cess: 0 });
docs.gstr9.t17 = [
  hsn('1', '998222', 966916.31, 0),
  hsn('2', '9983', 694845.2, 0),
  hsn('3', '9983', 518230.91, 18, 81448.72, 5916.42),
  hsn('4', '9983', 1438773.93, 0),
];
const ctx = { clientName: 'CROWNGLOBE PVT LTD', gstin: '24AALCC3601M1ZP', financialYear: '2025-26', noItcBuilder: false };

const before = E.computeWorkings(docs, ctx);
eq('without the GSTR-1A effect, 4C is the portal\'s', before.g9.t4.C.t, 1395016.02);
eq('without it, 5N counts Nov + Dec exports twice', before.g9.t5.N.t, 4561289.46);
const h0 = H.hsnCheck(before);
is('without it, Table 17 does not tie', h0.ok, false);
eq('Table 17 short by Nov + Dec exports', -h0.diff, 942523.11);
is('nothing in use', before.g9.g1a.inUse, false);

// The GSTR-1A effect: Nov 4,88,428.12 (IGST 87,917.06) + Dec 4,54,094.99 (IGST 81,737.10) moved 4C → 5A.
docs.gstr9.g1a = { t4: { exp: v(-942523.11, -169654.16) }, t5: { zero_rtd: 942523.11 }, note: 'GSTR-1A Nov and Dec 2025: exports to LUT' };
const after = E.computeWorkings(docs, ctx);
eq('4C = portal + GSTR-1A = books', after.g9.t4.C.t, 452492.91);
eq('4C IGST = tax paid in GSTR-3B', after.g9.t4.C.i, 81448.72);
eq('4N (with 4G reverse charge 2,57,205.31)', after.g9.t4.N.t, 775436.22);
eq('5A stays the books\'', after.g9.t5.A.t, 3100535.44);
eq('5N = books turnover', after.g9.t5.N.t, 3618766.35);
const h1 = H.hsnCheck(after);
is('Table 17 ties', h1.ok, true);
eq('5A portal cross-check takes the effect', after.g9.t5Portal.zero_rtd, 3100535.44);
is('no open 5A cross-check difference', after.diffs.some((d) => d.key === 'g9.t5.5A' && Math.abs(d.diff?.t ?? 0) > 0.01), false);
const out = after.outward.rows.find((r) => r.key === 'exp');
eq('Outward reco 4C difference nil', out.diff.t, 0);
eq('Outward reco 4C IGST difference nil', out.diff.i, 0);

// Variance against the system-computed GSTR-9: 4C and 5A differ, both explained by the GSTR-1A remark.
const cells = V.systemVariances(docs, after);
const remarks = V.gatherRemarks(docs, after);
const c4 = cells.find((c) => c.id === '4C.t');
const c5 = cells.find((c) => c.id === '5A.t');
eq('4C differs from system-computed by the effect', c4?.diff ?? 0, -942523.11);
eq('5A differs from system-computed by the effect', c5?.diff ?? 0, 942523.11);
is('4C explained by the GSTR-1A', V.isExplained(c4, remarks), true);
is('5A explained by the GSTR-1A', V.isExplained(c5, remarks), true);
const c4b = cells.find((c) => c.id === '4B.t');
is('a row the GSTR-1A did not touch is not explained by it', c4b ? V.isExplained(c4b, remarks) : 'no 4B variance', 'no 4B variance');

// Holders of the duty GSTR-1A effect may type it (the Firm Admin and GST Managers on day one); nobody else.
const holds = (duties) => (d) => duties.includes(d);
const rl = (duties) => L.dutyLockedChanges('gstr9', D.emptyDocs().gstr9, docs.gstr9, holds(duties));
is('a holder of the duty may', rl(['edit_annual_gstr1a_effect']).length, 0);
is('the source editor alone may not', rl(['edit_annual_source_figures']).includes('g1a'), true);
is('someone without it may not', rl([]).includes('g1a'), true);
is('not in the Firm-Admin-only list', L.lockedChanges('gstr9', D.emptyDocs().gstr9, docs.gstr9).includes('g1a'), false);
is('absent and absent compare equal (old docs save as before)', L.dutyLockedChanges('gstr9', D.emptyDocs().gstr9, D.emptyDocs().gstr9, () => false).length, 0);

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
console.log('\nall GSTR-1A checks passed');
