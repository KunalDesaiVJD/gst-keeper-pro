// 0.20.3: one client's filed GSTR-9 / 9C PDF (mode annual_pdf_pull). Reads the
// pure annualPdfPatch from the shipped content.js (no copy that can drift),
// checks what one outcome writes, and that the mode is wired through the
// login chain, the bounce list, the dispatch, the period walk and the
// background's period check.
//   node test/29-annual-pdf.test.mjs
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const src = read('content.js');
const bg = read('background.js');
const pdf = read('filedpdf.js');
let failed = 0;
const ok = (c, m) => { if (c) console.log('  ok  ' + m); else { failed++; console.log('  FAIL ' + m); } };

const start = src.indexOf('  function annualPdfPatch(');
const end = src.indexOf('  async function handleAnnualPdf(');
if (start < 0 || end < 0) throw new Error('annualPdfPatch not found in content.js');
const annualPdfPatch = new Function(src.slice(start, end) + '\nreturn annualPdfPatch;')();
const NOW = '2026-12-02T08:00:00.000Z';
const G9 = { rtnTyp: 'GSTR9', returnType: 'GSTR-9', pdfRow: 'GSTR9_PDF' };

let p = annualPdfPatch(G9, { url: 'https://x/storage/v1/object/public/return-pdfs/c/03-2026/GSTR-9-AA.pdf', arn: 'AA2412250000000', filedDate: '2025-12-25', form: 'FORM GSTR-9', seen: 'DOWNLOAD FILED GSTR-9 (PDF)' }, NOW, '0.20.3');
ok(p.status === 'PDF stored' && p.arn === 'AA2412250000000' && p.filed_date === '2025-12-25', 'a stored PDF: status, ARN and date');
ok(p.pulled_at === NOW && p.updated_at === NOW, 'pulled_at and updated_at on a stored PDF');
ok(p.summary.pdf_url.endsWith('.pdf') && p.summary.source === 'annual_pdf_pull' && p.summary.ext_version === '0.20.3' && p.summary.seen, 'summary keeps the address, source, version and the button pressed');

p = annualPdfPatch(G9, { arn: 'AA2412250000000', note: 'The PDF does not show ARN AA2412250000000.' }, NOW, '0.20.3');
ok(/^PDF FAILED: The PDF does not show ARN/.test(p.status) && !('pulled_at' in p) && p.summary.pdf_url === null, 'no checked PDF: PDF FAILED with why, never pulled_at');

p = annualPdfPatch({ rtnTyp: 'GSTR9C', returnType: 'GSTR-9C', pdfRow: 'GSTR9C_PDF' }, { notFiled: true, note: 'the portal shows it not filed' }, NOW, '0.20.3');
ok(p.status === 'NOT FILED: the portal shows it not filed' && p.arn === null, 'not filed: NOT FILED, no ARN');

ok(/job\.mode === 'annual_pdf_pull'\)[\s\S]{0,300}job\.step = 'annual_pdf'[\s\S]{0,120}returns2\/auth\/annualreturn/.test(src), 'login chain opens the Annual Return page with step annual_pdf');
ok(/job\.step === 'annual_pdf' \|\|/.test(src), 'annual_pdf is in the bounced-steps list');
ok(/job\.step === 'annual_pdf'\) \{[\s\S]{0,300}'GSTR9_PDF', 'GSTR9C_PDF'/.test(src), 'a session that kept dropping writes both PDF rows');
ok(/job\.step === 'annual_pdf'\) await handleAnnualPdf\(/.test(src), 'dispatch');
ok(/job\.mode === 'annual_pdf_pull' \? 'https:\/\/return\.gst\.gov\.in\/returns2\/auth\/annualreturn'/.test(src), 'the next year goes to the Annual Return page');
ok(/info\.mode === 'annual_pdf_pull'\) && periods\.some/.test(bg), 'background refuses a period that is not 03/YYYY');
ok(/GSTR9_STATUS' : 'GSTR9C_STATUS'/.test(src.slice(end)), 'the PDF pull also writes the status rows');
ok(/uploadPdf\(path, captured\.dataUrl, \{ upsert: false \}\)/.test(src.slice(end)), 'the PDF is uploaded without overwrite');
ok(/system\\s\+computed/.test(pdf), 'filedpdf.js refuses a system-computed summary');

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
