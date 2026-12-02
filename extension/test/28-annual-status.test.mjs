// 0.20.2: GSTR-9 / 9C filed status (mode annual_status_pull). Reads the pure
// annualStatusPatch from the shipped content.js (no copy that can drift) and
// checks what one formdetails answer writes to gst_filed_returns, plus that the
// mode is wired through the login chain, the bounce list, the dispatch, the
// period walk and the background's queue lists.
//   node test/28-annual-status.test.mjs
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const src = read('content.js');
const bg = read('background.js');
let failed = 0;
const ok = (c, m) => { if (c) console.log('  ok  ' + m); else { failed++; console.log('  FAIL ' + m); } };

const start = src.indexOf('  function annualStatusPatch(');
const end = src.indexOf('  async function annualFormDetails(');
if (start < 0 || end < 0) throw new Error('annualStatusPatch not found in content.js');
const annualStatusPatch = new Function(src.slice(start, end) + '\nreturn annualStatusPatch;')();

const NOW = '2026-12-01T10:00:00.000Z';

// Filed: ARN, dd-mm-yyyy date, pulled_at, the raw answer kept.
let p = annualStatusPatch('GSTR9', { data: { status: 'FIL', arn: 'ac240325683855q', fil_dt: '25-03-2024' } }, NOW, '0.20.2');
ok(p.status === 'Filed', 'FIL -> Filed');
ok(p.arn === 'AC240325683855Q', 'ARN kept, upper case');
ok(p.filed_date === '2024-03-25', 'fil_dt dd-mm-yyyy -> 2024-03-25');
ok(p.pulled_at === NOW && p.updated_at === NOW, 'pulled_at and updated_at on a status:1 answer');
ok(p.summary.source === 'formdetails' && p.summary.rtn_typ === 'GSTR9' && p.summary.portal_status === 'FIL' && p.summary.ext_version === '0.20.2' && p.summary.read_at === NOW, 'summary names the source, rtn_typ, portal status, version and time');
ok(p.summary.raw && p.summary.raw.arn === 'ac240325683855q', 'summary.raw is the portal answer as it came');

// Not filed: arn and filed_date written as null.
p = annualStatusPatch('GSTR9C', { data: { status: 'NF' } }, NOW, '0.20.2');
ok(p.status === 'Not filed' && p.arn === null && p.filed_date === null && p.pulled_at === NOW, 'NF -> Not filed, arn / filed_date null, pulled_at set');

// Any other code kept as the portal's.
p = annualStatusPatch('GSTR9C', { data: { status: 'TBF' } }, NOW, '0.20.2');
ok(p.status === 'Portal status TBF', 'other code X -> "Portal status X"');

// ARN with no status: filed.
p = annualStatusPatch('GSTR9', { data: { arn: 'AA2403251234567', fil_dt: '01/04/2024' } }, NOW, '0.20.2');
ok(p.status === 'Filed' && p.filed_date === '2024-04-01', 'ARN without status -> Filed; dd/mm/yyyy read too');

// No answer: PULL FAILED, never pulled_at, no arn / filed_date (an earlier read's stay).
p = annualStatusPatch('GSTR9C', { err: 'HTTP 200: Invalid return type', raw: { status: 0, error: { message: 'Invalid return type' } } }, NOW, '0.20.2');
ok(p.status === 'PULL FAILED: HTTP 200: Invalid return type', 'error -> PULL FAILED: <reason>');
ok(!('pulled_at' in p) && !('arn' in p) && !('filed_date' in p) && p.updated_at === NOW, 'a failure sets updated_at only (no pulled_at, arn or filed_date)');
ok(p.summary.raw && p.summary.raw.error.message === 'Invalid return type' && p.summary.error === 'HTTP 200: Invalid return type', 'a failure keeps the portal answer / error in summary');
p = annualStatusPatch('GSTR9', null, NOW, '0.20.2');
ok(p.status === 'PULL FAILED: no answer from the portal' && p.summary.raw === null, 'no answer at all');

// Wiring.
ok(/job\.mode === 'annual_status_pull'\)[\s\S]{0,300}job\.step = 'annual_status'[\s\S]{0,120}returns2\/auth\/annualreturn/.test(src), 'login chain opens the Annual Return page with step annual_status');
ok(/job\.step === 'annual_status' \|\|/.test(src), 'annual_status is in the bounced-steps list');
ok(/job\.step === 'annual_status'\) \{[\s\S]{0,300}GSTR9_STATUS', 'GSTR9C_STATUS'/.test(src), 'a session that kept dropping writes both status rows');
ok(/job\.step === 'annual_status'\) await handleAnnualStatus\(/.test(src), 'dispatch');
ok(/job\.mode === 'annual_status_pull' (?:\|\| job\.mode === 'annual_pdf_pull' )?\? 'https:\/\/return\.gst\.gov\.in\/returns2\/auth\/annualreturn'/.test(src), 'the next year goes to the Annual Return page');
ok(!/handleAnnualStatus[\s\S]*?\n  \}\n/.exec(src.slice(src.indexOf('async function handleAnnualStatus')))[0].match(/\.click\(\)/), 'handleAnnualStatus presses nothing');
const q = bg.slice(bg.indexOf('const PULL_QUEUE_MODES'), bg.indexOf('const PULL_QUEUE_FIRST'));
ok((q.match(/'annual_status_pull'/g) || []).length === 2, 'background queues it and needs its periods');

console.log(failed ? failed + ' FAILED' : 'all passed');
process.exit(failed ? 1 : 0);
