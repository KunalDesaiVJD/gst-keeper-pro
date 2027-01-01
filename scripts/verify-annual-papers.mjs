// Supporting papers (docs/GSTR9_9C_WORKINGS.md §83): each kind of file is read, and whatever is not read is named.
// Made-up files only.  node scripts/verify-annual-papers.mjs
import { buildSync } from 'esbuild';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import { jsPDF } from 'jspdf';
import { Document, Packer, Paragraph, Table, TableCell, TableRow } from 'docx';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Bundled beside node_modules, so unpdf and jszip load as they are.
const out = path.join(root, 'node_modules', '.cache', `papers-${process.pid}.mjs`);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, buildSync({ stdin: { contents: "export * from '@/lib/gstr9/papers/readPaper'; export * from '@/lib/gstr9/papers/papers';", resolveDir: root, loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', external: ['unpdf', 'jszip'], mainFields: ['module', 'main'], write: false, alias: { '@': path.join(root, 'src') } }).outputFiles[0].text);
let R;
try { R = await import(out); } finally { fs.rmSync(out, { force: true }); }

let bad = 0;
const ok = (c, m, got) => { if (!c) { bad++; console.error(`FAIL ${m}`, got === undefined ? '' : JSON.stringify(got)?.slice(0, 400)); } };
const enc = (s) => new TextEncoder().encode(s);
const xl = (sheets, type = 'xlsx') => { const wb = XLSX.utils.book_new(); for (const [n, ws] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, ws, n); return new Uint8Array(XLSX.write(wb, { type: 'array', bookType: type })); };
const read = (n, b) => R.readPaper(n, b);

// Excel: figures, dates, an error cell, a hidden blank, both formats.
const ws = XLSX.utils.aoa_to_sheet([['Trial Balance'], ['Particulars', 'Debit', 'Credit'], ['Sales GST 18%', null, 12345.67], ['On', { t: 'n', v: 45748, z: 'dd-mm-yyyy' }], ['Bad', { t: 'e', v: 0x17 }]]);
for (const type of ['xlsx', 'biff8']) {
  const r = await read(type === 'xlsx' ? 'tb.xlsx' : 'tb.xls', xl({ TB: ws, Empty: XLSX.utils.aoa_to_sheet([]) }, type));
  ok(r.type === 'trial_balance', `${type} known as a trial balance`, r.type);
  ok(r.parts[0]?.rows?.[2]?.[2] === 12345.67 && r.parts[0].rows[2][1] === null, `${type} figure kept in its column`, r.parts);
  ok(r.parts[0]?.rows?.[3]?.[1] === '2025-04-01', `${type} date is its own day`, r.parts[0]?.rows?.[3]);
  ok(r.status === 'part' && /1 cell of sheet "TB" showing an Excel error/.test(r.missed.join()), `${type} error cell is named`, r);
}
{ const r = await read('register.xlsx', xl({ A: XLSX.utils.aoa_to_sheet(Array.from({ length: 20_005 }, (_, i) => [i + 1, 1])) })); ok(r.status === 'part' && /after its first 20,000 rows/.test(r.missed.join()), 'a sheet cut short says so', r.missed); }
{ const r = await read('locked.xlsx', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...Array(600).fill(0)])); ok(r.status === 'not_read' && r.reason, 'a locked or damaged workbook is not read', r); }
// CSV: a number and a date stay the text they are.
{ const r = await read('sales register.csv', enc('Date,Party,Value\n01/04/2025,"Mehta, Sons","1,18,000.00"\n')); ok(r.status === 'read' && r.type === 'sales_register' && r.parts[0].rows[1].join('|') === '01/04/2025|Mehta, Sons|1,18,000.00', 'CSV', r); }
// PDF: a typed page with columns, a blank page standing for a scan.
{
  const d = new jsPDF(); d.text('Balance Sheet as at 31 March 2026 of the company', 10, 20); d.text('Fixed assets', 10, 30); d.text('5,00,000.00', 120, 30); d.addPage(); d.addPage();
  const r = await read('accounts.pdf', new Uint8Array(d.output('arraybuffer')));
  ok(r.status === 'part' && r.type === 'balance_sheet' && r.scanPages.join() === '2,3', 'typed PDF with scanned pages', r);
  ok(r.missed[0] === 'pages 2, 3 (scanned)', 'scanned pages named', r.missed);
  ok(/Fixed assets\t5,00,000\.00/.test(r.parts[0]?.text ?? ''), 'columns kept apart', r.parts[0]);
  const s = new jsPDF(); const b = await read('scan.pdf', new Uint8Array(s.output('arraybuffer')));
  ok(b.status === 'not_read' && b.reason === R.SCAN_REASON, 'a scan is not read', b);
  const p = new jsPDF({ encryption: { userPassword: 'x', ownerPassword: 'y', userPermissions: [] } }); p.text('secret', 10, 10);
  const q = await read('locked.pdf', new Uint8Array(p.output('arraybuffer')));
  ok(q.status === 'not_read' && /password/.test(q.reason), 'a PDF with a password', q);
}
// Word: text and a table, apart.
{
  const d = new Document({ sections: [{ children: [new Paragraph('This Agreement for Sale & transfer'), new Table({ rows: [new TableRow({ children: [new TableCell({ children: [new Paragraph('Flat A-1')] }), new TableCell({ children: [new Paragraph('42,00,000')] })] })] })] }] });
  const r = await read('deed.docx', new Uint8Array(await Packer.toArrayBuffer(d)));
  ok(r.status === 'read' && r.type === 'agreement' && /Sale & transfer/.test(r.parts[0].text) && !/Flat/.test(r.parts[0].text), 'Word text', r);
  ok(r.parts[1]?.rows?.[0]?.join('|') === 'Flat A-1|42,00,000', 'Word table', r.parts[1]);
}
// Portal JSON of another taxpayer, Tally XML.
{
  const r = await read('x.json', enc(JSON.stringify({ gstin: '27BBBBB0000B1Z5', ret_period: '042025', sup_details: {} })));
  ok(r.type === 'gst_return' && /GSTR-3B 042025/.test(r.parts[0].title), 'portal JSON', r);
  ok(/not this client/.test(R.paperCaution(r, '27AAAAA0000A1Z5')) && R.paperCaution(r, '27BBBBB0000B1Z5') === null, 'another GSTIN is pointed out');
  const v = (a, c = '') => `<VOUCHER>${c}<DATE>20250401</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME><NARRATION>A &amp; B</NARRATION><ALLLEDGERENTRIES.LIST><LEDGERNAME>Sales</LEDGERNAME><AMOUNT>${a}</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER>`;
  const t = await read('day.xml', enc(`<ENVELOPE>${v('100.50')}${v('9', '<ISCANCELLED>Yes</ISCANCELLED>')}</ENVELOPE>`));
  ok(t.type === 'ledger' && t.parts[0].rows.length === 2 && t.parts[0].rows[1].join('|') === '2025-04-01|Sales|||A & B|Sales|-100.5', 'Tally vouchers, cancelled left out, debit plus', t.parts);
  const b = await read('TrialBal.xml', enc('<ENVELOPE><DSPACCNAME><DSPDISPNAME>Cash</DSPDISPNAME></DSPACCNAME><DSPACCINFO><DSPCLDRAMT><DSPCLDRAMTA>-50.00</DSPCLDRAMTA></DSPCLDRAMT></DSPACCINFO></ENVELOPE>'));
  ok(b.type === 'trial_balance' && b.parts[0].rows[0].join('|') === 'Cash|-50', 'Tally trial balance', b);
}
// What cannot be read says what to do.
for (const [n, re] of [['old.doc', /\.docx/], ['data.900', /Restore/], ['pack.rar', /ZIP/], ['what.xyz', /cannot be read/]]) { const r = await read(n, enc('abcdef')); ok(r.status === 'not_read' && re.test(r.reason), n, r); }
ok((await read('photo.jpg', enc('abcdef'))).scanPages.length === 1, 'a photo is a scan');
ok((await read('none.csv', new Uint8Array())).reason === 'The file is empty', 'an empty file');
// ZIP.
{
  const z = new JSZip(); z.file('a/b.csv', 'x,y'); z.file('__MACOSX/a/._b.csv', 'x'); z.file('in.zip', 'PK'); z.file('.DS_Store', 'x');
  const r = await R.openZip(await z.generateAsync({ type: 'uint8array' }));
  ok(r.files?.map((f) => f.name).join() === 'b.csv' && r.missed.join() === 'in.zip (a ZIP inside the ZIP)', 'ZIP files, junk left out, the rest named', r);
  ok('error' in await R.openZip(enc('not a zip')), 'a damaged ZIP');
}
ok(R.pageWords([7, 1, 2, 3, 9, 10]) === '1 to 3, 7, 9, 10', 'page words');
if (bad) { console.error(`annual papers: ${bad} failed`); process.exit(1); }
console.log('annual papers: ok');
