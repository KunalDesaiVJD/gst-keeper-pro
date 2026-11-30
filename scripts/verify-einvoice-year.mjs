#!/usr/bin/env node
// Checks the full-year e-invoice vs filed GSTR-1 reconciliation
// (src/lib/einvoiceYear/reco.ts): every status, pairing across months, the
// ₹1 tolerance edge, number differs, amendments (9A / 9C), credit-note sign
// in the totals, months not pulled on either side, the section by section
// shape (extension 0.19.1, `_gstk`) and the sort order.
//
//   node scripts/verify-einvoice-year.mjs
//
// Fictional GSTINs and documents; nothing is read from or written to
// Supabase. Prints pass / fail; exits 1 on any failure.
import { register } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

// No bundler needed: Node strips the types itself (22.18+, or 22.6+ with
// --experimental-strip-types, which this script asks for when needed), and a
// resolve hook maps the app's '@/' alias and extensionless imports to the .ts
// files, so the check runs without node_modules.
const here = path.dirname(fileURLToPath(import.meta.url));
const root = process.env.GSTK_ROOT || path.resolve(here, '..');
const [maj, min] = process.versions.node.split('.').map(Number);
const native = maj > 22 || (maj === 22 && min >= 18) || process.execArgv.includes('--experimental-strip-types') || process.features?.typescript;
if (!native) {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', fileURLToPath(import.meta.url)], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
const srcUrl = pathToFileURL(path.join(root, 'src') + path.sep).href;
const hooks = `
  import fs from 'node:fs';
  import { fileURLToPath } from 'node:url';
  const SRC = ${JSON.stringify(srcUrl)};
  export async function resolve(spec, ctx, next) {
    let s = spec;
    if (s.startsWith('@/')) s = new URL(s.slice(2), SRC).href;
    else if ((s.startsWith('./') || s.startsWith('../')) && ctx.parentURL) s = new URL(s, ctx.parentURL).href;
    if (s.startsWith('file:') && !/\.[cm]?[jt]sx?$/.test(s)) {
      for (const ext of ['.ts', '.tsx', '/index.ts']) {
        const u = s + ext;
        if (fs.existsSync(fileURLToPath(u))) return next(u, ctx);
      }
    }
    return next(s, ctx);
  }
`;
register('data:text/javascript,' + encodeURIComponent(hooks), import.meta.url);
const enginePath = path.join(root, 'src', 'lib', 'einvoiceYear', 'reco.ts');
if (!fs.existsSync(enginePath)) { console.error('missing ' + enginePath); process.exit(2); }
const V = await import(pathToFileURL(enginePath).href);

const results = [];
const check = (group, name, cond, info = '') => results.push({ group, name, ok: !!cond, info: cond ? '' : String(info) });

// ── fixtures ─────────────────────────────────────────────────────────────────
const A = '27AAAAA0000A1Z5';
const B = '29BBBBB1111B1Z5';
const itm = (txval, iamt = 0, camt = 0, samt = 0) => ({ num: 1, itm_det: { rt: 18, txval, iamt, camt, samt, csamt: 0 } });
const inv = (inum, idt, txval, iamt, extra = {}) => ({ inum, idt, val: txval + iamt, pos: '27', rchrg: 'N', inv_typ: 'R', itms: [itm(txval, iamt)], ...extra });

// E-invoice record as stored (einvoice_docs, source einvoice_excel).
const ed = (o) => {
  const taxable = o.taxable ?? 1000;
  const igst = o.igst ?? 180;
  return {
    section: o.section ?? 'b2b', ctin: o.ctin ?? A, doc_type: o.doc_type ?? 'INV', doc_no: o.doc_no,
    doc_key: String(o.doc_no).toUpperCase(), doc_date: o.doc_date ?? '05-04-2025',
    irn: o.irn ?? `irn-${o.doc_no}`, irn_date: o.irn_date ?? '05-04-2025', inv_typ: o.inv_typ ?? 'R', pos: o.pos ?? '27',
    doc_value: o.doc_value ?? taxable + igst, taxable, igst, cgst: 0, sgst: 0, cess: 0,
    source: 'einvoice_excel', irn_status: 'valid', autopop_status: o.autopop ?? 'done', autopop_date: null, error: o.error ?? null,
    rchrg: o.rchrg === undefined ? null : o.rchrg, etin: null, raw: o.raw ?? { rchrg: o.rawRchrg ?? 'N' },
  };
};

const APR = {
  gstin: '24ABCDE1234F1Z5', fp: '042025',
  b2b: [
    { ctin: A, inv: [
      inv('INV-1', '05-04-2025', 1000, 180),                      // matched
      inv('INV-2', '05-04-2025', 1000, 181),                      // ₹1 off: matched
      inv('INV-3', '05-04-2025', 1000, 181.01),                   // ₹1.01 off: value differs
      inv('INV-4', '06-04-2025', 1000, 180, { pos: '29' }),       // details differ (date, place of supply)
      inv('INV/5', '05-04-2025', 1000, 180),                      // number differs (e-invoice INV-5)
      inv('INV-8', '05-04-2025', 1000, 180),                      // no e-invoice: no_irn
      inv('INV-9', '05-04-2025', 1000, 180, { irn: 'abc123', srctyp: 'E-Invoice' }), // no e-invoice, filed IRN
    ] },
  ],
  cdnr: [{ ctin: A, nt: [{ ntty: 'C', nt_num: 'CN-1', nt_dt: '10-04-2025', val: 118, pos: '27', rchrg: 'N', inv_typ: 'R', itms: [itm(100, 18)] }] }],
  b2cl: [{ pos: '29', inv: [{ inum: 'BL-1', idt: '07-04-2025', val: 295000, itms: [itm(250000, 45000)] }] }], // never a row
  b2cs: [{ sply_ty: 'INTRA', pos: '24', typ: 'OE', rt: 5, txval: 2000, camt: 50, samt: 50 }],
};
// May: the April e-invoice INV-6 reported here (other month); INV-7 reported here with other figures too.
const MAY = {
  fp: '052025',
  b2b: [{ ctin: A, inv: [inv('INV-6', '28-04-2025', 1000, 180), inv('INV-7', '29-04-2025', 1500, 270), inv('MAY-1', '02-05-2025', 500, 90), inv('CXL-1', '04-05-2025', 700, 126)] }], // CXL-1: IRN cancelled, still filed
  b2ba: [{ ctin: B, inv: [{ oinum: 'AMD-1', oidt: '03-04-2025', inum: 'AMD-1R', idt: '03-04-2025', val: 1180, pos: '29', rchrg: 'N', inv_typ: 'R', itms: [itm(1000, 180)] }] }],
  _gstk: { v: '0.19.1', source: 'sections', complete: true, sections: { B2B: { expected: 3, read: 3, ok: true } } },
};
// July: the section by section shape (wrapped as a portal answer and kept as a string, both read).
const JUL = JSON.stringify({ data: { fp: '072025', exp: [{ exp_typ: 'WPAY', inv: [{ inum: 'EX-1', idt: '02-07-2025', val: 1180, sbnum: '1', itms: [{ rt: 18, txval: 1000, iamt: 180 }] }] }] } });

const filed = [
  { period: '04/2025', json: APR },
  { period: '05/2025', json: MAY },
  { period: '06/2025', json: null },     // GSTR-1 not pulled
  { period: '07/2025', json: JUL },
  { period: '08/2025', json: { fp: '082025', b2b: [{ ctin: A, inv: [inv('AUG-1', '02-08-2025', 100, 18)] }] } }, // e-invoice details not imported
];
const einv = [
  { period: '04/2025', imported: true, importedAt: '2025-05-02T05:00:00Z', docs: [
    ed({ doc_no: 'INV-1' }),
    ed({ doc_no: 'INV-2' }),
    ed({ doc_no: 'INV-3' }),
    ed({ doc_no: 'INV-4' }),
    ed({ doc_no: 'INV-5' }),
    ed({ doc_no: 'INV-6', doc_date: '28-04-2025' }),
    ed({ doc_no: 'INV-7', doc_date: '29-04-2025' }),
    ed({ doc_no: 'CN-1', section: 'cdnr', doc_type: 'CRN', taxable: 100, igst: 18, doc_date: '10-04-2025' }),
    ed({ doc_no: 'AMD-1', ctin: B, pos: '29', doc_date: '03-04-2025' }),   // only in May's b2ba (original number)
    ed({ doc_no: 'INV-F', autopop: 'failed', error: 'Duplicate document' }), // autopop failed
    ed({ doc_no: 'INV-X' }),                                                 // not in GSTR-1
    ed({ doc_no: 'INV-RC', rawRchrg: 'Y' }),                                 // paired below with rchrg differs
    { ...ed({ doc_no: 'INV-CAN' }), irn_status: 'cancelled' },               // never used
  ] },
  { period: '05/2025', imported: true, importedAt: null, docs: [ed({ doc_no: 'MAY-1', taxable: 500, igst: 90, doc_date: '02-05-2025' }),
    { ...ed({ doc_no: 'CXL-1', taxable: 700, igst: 126, doc_date: '04-05-2025' }), irn_status: 'cancelled' }] },
  { period: '06/2025', imported: true, importedAt: null, docs: [ed({ doc_no: 'JUN-1', doc_date: '03-06-2025' }), { ...ed({ doc_no: 'JUN-CAN', doc_date: '04-06-2025' }), irn_status: 'cancelled' }] },
  { period: '07/2025', imported: true, importedAt: null, docs: [ed({ doc_no: 'EX-1', section: 'exp', ctin: '', inv_typ: 'EXPWP', pos: null, doc_date: '02-07-2025' })] },
  { period: '08/2025', imported: false, importedAt: null, docs: [] },
];
// Reverse charge on INV-RC in the April return.
APR.b2b[0].inv.push(inv('INV-RC', '05-04-2025', 1000, 180));

const R = V.reconcileEinvoiceYear(filed, einv);
const row = (no) => R.rows.find((r) => r.doc_no === no);
const st = (no) => row(no)?.status;

// ── 1. statuses ──────────────────────────────────────────────────────────────
{
  const g = 'Statuses';
  check(g, 'INV-1: matched', st('INV-1') === 'matched', st('INV-1'));
  check(g, 'INV-2: ₹1 off is within tolerance, matched', st('INV-2') === 'matched', JSON.stringify(row('INV-2')));
  check(g, 'INV-3: ₹1.01 off is value_differs', st('INV-3') === 'value_differs', st('INV-3'));
  check(g, 'INV-3: IGST named, tax diff -1.01', row('INV-3').differences.some((d) => /^IGST/.test(d)) && row('INV-3').diff.tax === -1.01, JSON.stringify(row('INV-3')));
  check(g, 'INV-4: details_differ (date, place of supply)', st('INV-4') === 'details_differ'
    && row('INV-4').differences.some((d) => /^Date/.test(d)) && row('INV-4').differences.some((d) => /^Place of supply/.test(d)), JSON.stringify(row('INV-4')));
  check(g, 'INV-RC: reverse charge from raw differs, details_differ', st('INV-RC') === 'details_differ'
    && row('INV-RC').differences.some((d) => /^Reverse charge Y/.test(d)), JSON.stringify(row('INV-RC')));
  const nd = row('INV-5');
  check(g, 'INV-5 vs INV/5: number_differs, one row', nd?.status === 'number_differs' && nd.g1?.doc_no === 'INV/5'
    && !R.rows.some((r) => r.doc_no === 'INV/5'), JSON.stringify(nd));
  check(g, 'INV-6: other_month, both periods', st('INV-6') === 'other_month' && row('INV-6').einv.period === '04/2025' && row('INV-6').g1.period === '05/2025', JSON.stringify(row('INV-6')));
  check(g, 'INV-6: late reporting names interest', /interest/.test(row('INV-6').reason));
  check(g, 'INV-7: other month and other figures is value_differs, other month in differences', st('INV-7') === 'value_differs'
    && row('INV-7').differences.some((d) => /05\/2025/.test(d)) && row('INV-7').diff.taxable === -500, JSON.stringify(row('INV-7')));
  check(g, 'CN-1 credit note: matched', st('CN-1') === 'matched', st('CN-1'));
  check(g, 'AMD-1: only in b2ba of May, amended', st('AMD-1') === 'amended' && row('AMD-1').g1?.period === '05/2025'
    && row('AMD-1').differences.some((d) => /AMD-1R/.test(d)), JSON.stringify(row('AMD-1')));
  check(g, 'INV-F: autopop_failed with the portal error', st('INV-F') === 'autopop_failed' && /Duplicate/.test(row('INV-F').reason), JSON.stringify(row('INV-F')));
  check(g, 'INV-X: not_in_gstr1, tax at risk', st('INV-X') === 'not_in_gstr1' && /tax is at risk/.test(row('INV-X').reason));
  check(g, 'INV-8: no_irn', st('INV-8') === 'no_irn' && !/filed record shows an IRN/.test(row('INV-8').reason), JSON.stringify(row('INV-8')));
  check(g, 'INV-9: no_irn, says the filed record shows an IRN', st('INV-9') === 'no_irn' && /filed record of this invoice shows an IRN/.test(row('INV-9').reason), row('INV-9')?.reason);
  check(g, 'JUN-1: its GSTR-1 not pulled, gstr1_not_pulled', st('JUN-1') === 'gstr1_not_pulled', st('JUN-1'));
  check(g, 'AUG-1: e-invoice details not imported, einv_not_pulled', st('AUG-1') === 'einv_not_pulled', st('AUG-1'));
  check(g, 'EX-1 export (section shape, string, data wrapper): matched, EXPWP = WPAY', st('EX-1') === 'matched', JSON.stringify(row('EX-1')));
  check(g, 'MAY-1: matched', st('MAY-1') === 'matched', st('MAY-1'));
  check(g, 'B2CL and B2CS give no row; every cancelled IRN gets one', !row('BL-1') && R.rows.length === 21, R.rows.map((r) => `${r.doc_no}:${r.status}`).join(', '));
  check(g, 'INV-CAN: cancelled, not in GSTR-1, no action', st('INV-CAN') === 'cancelled' && row('INV-CAN').action === 'None.' && !row('INV-CAN').g1, JSON.stringify(row('INV-CAN')));
  check(g, 'CXL-1: cancelled IRN still in the filed GSTR-1 of May', st('CXL-1') === 'cancelled_in_gstr1' && row('CXL-1').g1?.period === '05/2025' && /cancelled/.test(row('CXL-1').reason), JSON.stringify(row('CXL-1')));
  check(g, 'CXL-1 is never no_irn as well (the filed document is used once)', R.rows.filter((r) => r.doc_no === 'CXL-1').length === 1);
  check(g, 'JUN-CAN: cancelled, its GSTR-1 not pulled says so', st('JUN-CAN') === 'cancelled' && /not pulled/.test(row('JUN-CAN').reason), row('JUN-CAN')?.reason);
  const every = new Set(R.rows.map((r) => r.status));
  const missing = Object.keys(V.EY_STATUS_LABEL).filter((s) => !every.has(s));
  check(g, 'every status is covered', !missing.length, missing.join(','));
  check(g, 'no row has a missing side diff other than 0', R.rows.filter((r) => !r.einv || !r.g1).every((r) => r.diff.taxable === 0 && r.diff.tax === 0));
}

// ── 2. labels, tones, order ─────────────────────────────────────────────────
{
  const g = 'Labels and order';
  const all = Object.keys(V.EY_STATUS_LABEL);
  check(g, 'label, tone and order for every status', all.length === 13 && all.every((s) => V.EY_STATUS_TONE[s] && V.EY_STATUS_ORDER.includes(s)) && V.EY_STATUS_ORDER.length === 13);
  const idx = R.rows.map((r) => V.EY_STATUS_ORDER.indexOf(r.status));
  check(g, 'rows sorted by EY_STATUS_ORDER', idx.every((v, i) => i === 0 || idx[i - 1] <= v), idx.join(','));
  check(g, 'problems first (cancelled_in_gstr1 heads), rightly cancelled last', R.rows[0].status === 'cancelled_in_gstr1' && R.rows[R.rows.length - 1].status === 'cancelled');
  const texts = R.rows.flatMap((r) => [r.reason, r.action, ...r.differences]).join(' ');
  check(g, 'no em-dash or en-dash in any text', !/[–—]/.test(texts));
  const matched = R.rows.filter((r) => r.status === 'matched').map((r) => r.einv.period);
  check(g, 'within a status, by period', matched.every((p, i) => i === 0 || p >= matched[i - 1] || p.slice(3) > matched[i - 1].slice(3)), matched.join(','));
}

// ── 3. months and totals ────────────────────────────────────────────────────
{
  const g = 'Months and totals';
  check(g, 'every period of either side, chronological', R.months.map((m) => m.period).join(',') === '04/2025,05/2025,06/2025,07/2025,08/2025', R.months.map((m) => m.period).join(','));
  const apr = R.months[0];
  check(g, 'April: 12 e-invoices (cancelled left out)', apr.einvDocs === 12, apr.einvDocs);
  check(g, 'April: 9 e-invoiceable filed docs (B2CL, B2CS left out)', apr.g1Docs === 9, apr.g1Docs);
  // e-invoice taxable: 11 invoices × 1000 − 100 credit note.
  check(g, 'April e-invoice taxable signs the credit note negative (10900)', apr.einvTaxable === 10900, apr.einvTaxable);
  check(g, 'April GSTR-1 taxable: 8 × 1000 − 100 = 7900', apr.g1Taxable === 7900, apr.g1Taxable);
  const aprTax = 11 * 180 - 18;
  check(g, 'April e-invoice tax with the credit note negative', apr.einvTax === aprTax, apr.einvTax);
  check(g, 'May: a cancelled IRN is never an e-invoice (1 doc, taxable 500), its filed copy counts (GSTR-1 taxable 3000 + 700)',
    R.months[1].einvDocs === 1 && R.months[1].einvTaxable === 500 && R.months[1].g1Taxable === 3700, JSON.stringify(R.months[1]));
  check(g, 'June: e-invoices pulled, GSTR-1 not', R.months[2].einvPulled && !R.months[2].g1Pulled);
  check(g, 'August: GSTR-1 pulled, e-invoices not', !R.months[4].einvPulled && R.months[4].g1Pulled && R.months[4].counts.einv_not_pulled === 1);
  check(g, 'other_month counted under the e-invoice month', apr.counts.other_month === 1 && !R.months[1].counts.other_month);
  const sumCounts = Object.values(R.totals.counts).reduce((a, b) => a + b, 0);
  check(g, 'totals count every row', sumCounts === R.rows.length, `${sumCounts} vs ${R.rows.length}`);
  check(g, 'totals add the months', R.totals.einvTaxable === R.months.reduce((a, m) => a + m.einvTaxable, 0)
    && R.totals.g1Tax === Math.round(R.months.reduce((a, m) => a + m.g1Tax, 0) * 100) / 100);
  const crn = row('CN-1');
  check(g, 'a credit note value difference is signed negative', (() => {
    const r2 = V.reconcileEinvoiceYear(
      [{ period: '04/2025', json: { cdnr: [{ ctin: A, nt: [{ ntty: 'C', nt_num: 'CN-9', nt_dt: '05-04-2025', val: 118, pos: '27', itms: [itm(100, 18)] }] }] } }],
      [{ period: '04/2025', imported: true, importedAt: null, docs: [ed({ doc_no: 'CN-9', section: 'cdnr', doc_type: 'CRN', taxable: 110, igst: 18 })] }],
    );
    return r2.rows[0].status === 'value_differs' && r2.rows[0].diff.taxable === -10 && r2.months[0].einvTaxable === -110 && r2.months[0].g1Taxable === -100;
  })(), JSON.stringify(crn));
}

// ── 4. edges ────────────────────────────────────────────────────────────────
{
  const g = 'Edges';
  const empty = V.reconcileEinvoiceYear([], []);
  check(g, 'nothing in, nothing out', !empty.rows.length && !empty.months.length && empty.totals.einvTaxable === 0);
  // A month's GSTR-1 not pulled, but the e-invoice is found in another month: still paired.
  const r = V.reconcileEinvoiceYear(
    [{ period: '04/2025', json: null }, { period: '05/2025', json: { b2b: [{ ctin: A, inv: [inv('Q-1', '05-04-2025', 1000, 180)] }] } }],
    [{ period: '04/2025', imported: true, importedAt: null, docs: [ed({ doc_no: 'Q-1' })] }],
  );
  check(g, 'found in a pulled month even when its own month is not pulled: other_month', r.rows.length === 1 && r.rows[0].status === 'other_month', JSON.stringify(r.rows));
  // Number differs across months, and exact identity never takes a near number.
  const r3 = V.reconcileEinvoiceYear(
    [{ period: '05/2025', json: { b2b: [{ ctin: A, inv: [inv('inv 77', '05-04-2025', 1000, 180), inv('INV77', '05-04-2025', 1000, 180)] }] } }],
    [{ period: '04/2025', imported: true, importedAt: null, docs: [ed({ doc_no: 'INV77' })] }, { period: '05/2025', imported: true, importedAt: null, docs: [] }],
  );
  check(g, 'an exact number pairs before a near one; the near one is no_irn', r3.rows.find((x) => x.doc_no === 'INV77')?.status === 'other_month'
    && r3.rows.find((x) => x.doc_no === 'inv 77')?.status === 'no_irn', r3.rows.map((x) => `${x.doc_no}:${x.status}`).join(','));
  // Same doc number to another buyer is another document.
  const r4 = V.reconcileEinvoiceYear(
    [{ period: '04/2025', json: { b2b: [{ ctin: B, inv: [inv('Z-1', '05-04-2025', 1000, 180)] }] } }],
    [{ period: '04/2025', imported: true, importedAt: null, docs: [ed({ doc_no: 'Z-1' })] }],
  );
  check(g, 'another buyer is another document', r4.rows.map((x) => x.status).sort().join(',') === 'no_irn,not_in_gstr1', r4.rows.map((x) => x.status).join(','));
  // A cdnur that is not an export never needs an IRN.
  const r5 = V.reconcileEinvoiceYear(
    [{ period: '04/2025', json: { cdnur: [{ typ: 'B2CL', ntty: 'C', nt_num: 'U-1', nt_dt: '01-04-2025', val: 118, pos: '29', itms: [itm(100, 18)] }, { typ: 'EXPWP', ntty: 'C', nt_num: 'U-2', nt_dt: '01-04-2025', val: 118, itms: [itm(100, 18)] }] } }],
    [{ period: '04/2025', imported: true, importedAt: null, docs: [] }],
  );
  check(g, 'CDNUR: only an export note asks for an IRN', r5.rows.length === 1 && r5.rows[0].doc_no === 'U-2' && r5.rows[0].status === 'no_irn', JSON.stringify(r5.rows));
  // An exact match that was amended later says so.
  const r6 = V.reconcileEinvoiceYear(
    [{ period: '04/2025', json: { b2b: [{ ctin: A, inv: [inv('M-1', '05-04-2025', 1000, 180)] }] } },
      { period: '06/2025', json: { b2ba: [{ ctin: A, inv: [{ oinum: 'M-1', oidt: '05-04-2025', inum: 'M-1', idt: '05-04-2025', val: 1300, itms: [itm(1100, 198)] }] }] } }],
    [{ period: '04/2025', imported: true, importedAt: null, docs: [ed({ doc_no: 'M-1' })] }],
  );
  check(g, 'matched, but a later amendment is named', r6.rows.length === 1 && r6.rows[0].status === 'matched' && /amended later in GSTR-1 of 06\/2025/.test(r6.rows[0].reason), JSON.stringify(r6.rows));
}

let group = '';
for (const r of results) {
  if (r.group !== group) { group = r.group; console.log(`\n${group}`); }
  console.log(`  ${r.ok ? 'pass' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n        ${r.info.slice(0, 900)}`}`);
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
