#!/usr/bin/env node
// Type-check gate (Phase 0 of the notices roadmap).
//
// `vite build` does not type-check, which is how queries naming columns that do
// not exist (gst_notices.hearing_date, gst_case_folder_items.notice_id, ...) shipped
// to production while the build stayed green. This script runs `tsc --noEmit` and:
//   - fails on ANY error in a protected path (the notices & litigation module),
//   - fails if any other file has more errors than recorded in scripts/tsc-baseline.json
//     (a ratchet: existing errors elsewhere are tolerated, new ones are not).
// It also runs scripts/verify-ai-model.mjs: every AI call is Claude Sonnet at
// medium effort, and code that asks for anything else fails here.
// Usage:  npm run typecheck            check
//         npm run typecheck -- --update-baseline   record current counts (only after fixing errors)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const BASELINE = path.join(ROOT, 'scripts', 'tsc-baseline.json');
const PROTECTED = [
  /^src\/components\/notices\//,
  /^src\/components\/litigation\//,
  /^src\/components\/reports\/views\/(NoticeWorkflowListView|EvidenceEventListView)\.tsx$/,
  /^src\/pages\/(NoticesDashboardPage|CompanyListPage|CompanyProfilePage|NoticeSummaryReportPage|GstinWiseNoticeCountPage|AdditionalNoticeFolderPage|AllClientsNoticesPage|AllClientsRefundsPage|AllClientsDrc03Page|NoticeWorkspacePage|NoticeQueuePage|NoticesHearingsPage|NoticesCalendarPage|NoticesAutopilotPage|NoticesReplyFactoryPage|ClientDocumentsPage|Litigation\w*)\.tsx$/,
  /^src\/lib\/(notice\w*|litigationData|fetchAllRows|autopilot|replyFactory)\.ts$/,
  /^src\/lib\/reply\//,
  /^src\/components\/client\//,
  /^src\/hooks\/(useExtensionBridge|useStaffList)\.ts$/,
  /^src\/utils\/(notice\w*|litigationPdfExport)\.ts$/,
];

const ai = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-ai-model.mjs')], { cwd: ROOT, encoding: 'utf8' });
process.stdout.write(ai.stdout ?? '');
process.stderr.write(ai.stderr ?? '');
if (ai.status !== 0) { console.error('typecheck: FAILED — an AI call is not pinned to Sonnet at medium effort.'); process.exit(1); }

const annualAi = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-annual-ai-gate.mjs')], { cwd: ROOT, encoding: 'utf8' });
process.stdout.write(annualAi.stdout ?? '');
process.stderr.write(annualAi.stderr ?? '');
if (annualAi.status !== 0) { console.error('typecheck: FAILED — a GSTR-9 / 9C AI call does not go through the gate (docs/GSTR9_9C_WORKINGS.md §54).'); process.exit(1); }

const help = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-gstr9-help.mjs')], { cwd: ROOT, encoding: 'utf8' });
if (help.status !== 0) { process.stdout.write(help.stdout ?? ''); process.stderr.write(help.stderr ?? ''); console.error('typecheck: FAILED — 14 Help lists or corrects something it should not (docs/GSTR9_9C_WORKINGS.md §58).'); process.exit(1); }

const tally = spawnSync(process.execPath, [path.join(ROOT, 'helper', 'test', 'tally.test.mjs')], { cwd: ROOT, encoding: 'utf8' });
if (tally.status !== 0) { process.stdout.write(tally.stdout ?? ''); process.stderr.write(tally.stderr ?? ''); console.error('typecheck: FAILED — reading Tally (docs/GSTR9_9C_WORKINGS.md §82).'); process.exit(1); }

const papers = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-annual-papers.mjs')], { cwd: ROOT, encoding: 'utf8' });
if (papers.status !== 0) { process.stdout.write(papers.stdout ?? ''); process.stderr.write(papers.stderr ?? ''); console.error('typecheck: FAILED — supporting papers (docs/GSTR9_9C_WORKINGS.md §83).'); process.exit(1); }

const draft = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-annual-draft.mjs')], { cwd: ROOT, encoding: 'utf8' });
if (draft.status !== 0) { process.stdout.write(draft.stdout ?? ''); process.stderr.write(draft.stderr ?? ''); console.error('typecheck: FAILED — the draft from Tally (docs/GSTR9_9C_WORKINGS.md §85).'); process.exit(1); }

const hidden = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-hidden-columns.mjs')], { cwd: ROOT, encoding: 'utf8' });
process.stdout.write(hidden.stdout ?? '');
process.stderr.write(hidden.stderr ?? '');
if (hidden.status !== 0) { console.error('typecheck: FAILED — select(\'*\') on clients or profiles (login hashes are not readable).'); process.exit(1); }

const migs = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-migrations.mjs')], { cwd: ROOT, encoding: 'utf8' });
process.stdout.write(migs.stdout ?? '');
process.stderr.write(migs.stderr ?? '');
if (migs.status !== 0) { console.error('typecheck: FAILED — a migration after the baseline names this firm\'s address or a row id (docs/WHITE_LABEL.md).'); process.exit(1); }

const brand = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-tenant-branding.mjs')], { cwd: ROOT, encoding: 'utf8' });
process.stdout.write(brand.stdout ?? '');
process.stderr.write(brand.stderr ?? '');
if (brand.status !== 0) { console.error('typecheck: FAILED — a firm is named in code; read it from firm_profile (docs/WHITE_LABEL.md, Phase 1).'); process.exit(1); }

const roleChecks = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-no-role-checks.mjs')], { cwd: ROOT, encoding: 'utf8' });
process.stdout.write(roleChecks.stdout ?? '');
process.stderr.write(roleChecks.stderr ?? '');
if (roleChecks.status !== 0) { console.error('typecheck: FAILED — a role is hard-coded; ask can(\'<duty>\') (docs/ROLES_DUTIES_CONTRACT.md).'); process.exit(1); }

const duties = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', path.join(ROOT, 'scripts', 'verify-duties.mjs')], { cwd: ROOT, encoding: 'utf8' });
process.stdout.write(duties.stdout ?? '');
process.stderr.write(duties.stderr ?? '');
if (duties.status !== 0) { console.error('typecheck: FAILED — the duties catalogue and its SQL seed differ (src/lib/duties/catalog.ts, 20261217110000_duties.sql).'); process.exit(1); }

const lic = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-licence.mjs')], { cwd: ROOT, encoding: 'utf8' });
process.stdout.write(lic.stdout ?? '');
process.stderr.write(lic.stderr ?? '');
if (lic.status !== 0) { console.error('typecheck: FAILED — licence signing or the firms\' release list (docs/WHITE_LABEL.md, Phase 4).'); process.exit(1); }

const law = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-law-library.mjs')], { cwd: ROOT, encoding: 'utf8' });
process.stdout.write(law.stdout ?? '');
process.stderr.write(law.stderr ?? '');
if (law.status !== 0) { console.error('typecheck: FAILED — the GST law library seed (docs/GST_LAW_LIBRARY.md).'); process.exit(1); }

// live updates: every screen and table (docs/LIVE_UPDATES.md), and the merges that keep two people's typing
const live = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-live-updates.mjs')], { cwd: ROOT, encoding: 'utf8' });
process.stdout.write(live.stdout ?? '');
process.stderr.write(live.stderr ?? '');
if (live.status !== 0) { console.error('typecheck: FAILED — a screen or a table is left out of live updates (docs/LIVE_UPDATES.md).'); process.exit(1); }

const docMerge = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-gstr9-doc-merge.mjs')], { cwd: ROOT, encoding: 'utf8' });
process.stdout.write(docMerge.stdout ?? '');
process.stderr.write(docMerge.stderr ?? '');
if (docMerge.status !== 0) { console.error('typecheck: FAILED — two people\'s changes to an Annual Return sheet no longer merge (src/lib/gstr9/docMerge.ts).'); process.exit(1); }

const editMerge = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-edit-merge.mjs')], { cwd: ROOT, encoding: 'utf8' });
process.stdout.write(editMerge.stdout ?? '');
process.stderr.write(editMerge.stderr ?? '');
if (editMerge.status !== 0) { console.error('typecheck: FAILED — two people\'s changes to a monthly GST screen no longer merge (src/lib/editMerge.ts).'); process.exit(1); }

// the Annual Return export carries every field of the working (docs/GSTR9_9C_WORKINGS.md §65)
const annualExport = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-gstr9-export-complete.mjs')], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
if (annualExport.status !== 0) {
  process.stdout.write(annualExport.stdout ?? '');
  process.stderr.write(annualExport.stderr ?? '');
  console.error('typecheck: FAILED — something on an Annual Return tab is on no exported paper; add it to src/lib/gstr9/export/ (docs/GSTR9_9C_WORKINGS.md §65).');
  process.exit(1);
}
console.log('verify-gstr9-export-complete: OK');

// this FY's ITC claimed next FY is never a GSTR-9C remark (docs/GSTR9_9C_WORKINGS.md §84)
const remarkRules = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-gstr9c-remark-rules.mjs')], { cwd: ROOT, encoding: 'utf8' });
if (remarkRules.status !== 0) {
  process.stdout.write(remarkRules.stdout ?? '');
  process.stderr.write(remarkRules.stderr ?? '');
  console.error('typecheck: FAILED — a GSTR-9C remark may say what the form already reports elsewhere (src/lib/gstr9/remarkRules.ts, docs §84).');
  process.exit(1);
}
console.log('verify-gstr9c-remark-rules: OK');

// the one portal pull of GSTR-9 / 9C: what it asks, what it skips, how each result is called (docs/GSTR9_9C_WORKINGS.md §88)
const annualPullCheck = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-annual-pull.mjs')], { cwd: ROOT, encoding: 'utf8' });
if (annualPullCheck.status !== 0) {
  process.stdout.write(annualPullCheck.stdout ?? '');
  process.stderr.write(annualPullCheck.stderr ?? '');
  console.error('typecheck: FAILED — the one portal pull of GSTR-9 / 9C changed what it asks or how it words a result (src/lib/gstr9/annualPull.ts, docs §88).');
  process.exit(1);
}
console.log('verify-annual-pull: OK');

// the running cash and credit ledger balances and the GSTR-9 as filed (docs/GSTR9_9C_WORKINGS.md §89)
const annualLedgersCheck = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-annual-ledgers.mjs')], { cwd: ROOT, encoding: 'utf8' });
if (annualLedgersCheck.status !== 0) {
  process.stdout.write(annualLedgersCheck.stdout ?? '');
  process.stderr.write(annualLedgersCheck.stderr ?? '');
  console.error('typecheck: FAILED — a ledger balance is shown that its entries do not prove, or a filed GSTR-9 row is read wrongly (src/lib/gstr9/ledgerMonths.ts, filedG9Tables.ts, docs §89).');
  process.exit(1);
}
console.log('verify-annual-ledgers: OK');

// what last year's GSTR-9 / 9C brings in, and its freeze (docs/GSTR9_9C_WORKINGS.md §90)
const annualLastYearCheck = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-annual-last-year.mjs')], { cwd: ROOT, encoding: 'utf8' });
if (annualLastYearCheck.status !== 0) {
  process.stdout.write(annualLastYearCheck.stdout ?? '');
  process.stderr.write(annualLastYearCheck.stderr ?? '');
  console.error('typecheck: FAILED — figures of last year are filled, asked or frozen differently (src/lib/gstr9/lastYear.ts, filed9cPdf.ts, docs §90).');
  process.exit(1);
}
console.log('verify-annual-last-year: OK');

// one layout per GSTR-9 / 9C difference, its rows adding up; a reason carried into 12F / 14T (docs/GSTR9_9C_WORKINGS.md §86)
const remarkViewCheck = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-gstr9-remark-view.mjs')], { cwd: ROOT, encoding: 'utf8' });
if (remarkViewCheck.status !== 0) {
  process.stdout.write(remarkViewCheck.stdout ?? '');
  process.stderr.write(remarkViewCheck.stderr ?? '');
  console.error('typecheck: FAILED — a GSTR-9 / 9C difference no longer explains itself (src/lib/gstr9/remarkView.ts, sharedRemarks.ts, docs §86).');
  process.exit(1);
}
console.log('verify-gstr9-remark-view: OK');

// an ITC remark says what its reason holds, at ITC reco and on GSTR-9C 12F / 14T (docs/GSTR9_9C_WORKINGS.md §87)
const itcWordsCheck = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-gstr9-itc-words.mjs')], { cwd: ROOT, encoding: 'utf8' });
if (itcWordsCheck.status !== 0) {
  process.stdout.write(itcWordsCheck.stdout ?? '');
  process.stderr.write(itcWordsCheck.stderr ?? '');
  console.error('typecheck: FAILED — an ITC remark may say one thing and its reason another (src/lib/gstr9/itcClaims.ts, docs §87).');
  process.exit(1);
}
console.log('verify-gstr9-itc-words: OK');

const phoneCov = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-phone-coverage.mjs')], { cwd: ROOT, encoding: 'utf8' });
process.stdout.write(phoneCov.stdout ?? '');
process.stderr.write(phoneCov.stderr ?? '');
if (phoneCov.status !== 0) { console.error('typecheck: FAILED — a route has no phone plan; add it to src/lib/phone/coverage.ts (src/components/phone/README.md).'); process.exit(1); }

const phonePortal = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-phone-portal.mjs')], { cwd: ROOT, encoding: 'utf8' });
process.stdout.write(phonePortal.stdout ?? '');
process.stderr.write(phonePortal.stderr ?? '');
if (phonePortal.status !== 0) { console.error('typecheck: FAILED — portal work could start on a phone; send it through the phone guard (src/components/phone/README.md).'); process.exit(1); }

const tsc = spawnSync('npx', ['tsc', '--noEmit', '-p', 'tsconfig.app.json', '--pretty', 'false'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const out = `${tsc.stdout ?? ''}${tsc.stderr ?? ''}`;
const errors = out.split('\n').filter((l) => /\): error TS\d+:/.test(l)).map((l) => ({ file: l.slice(0, l.indexOf('(')).replace(/\\/g, '/'), line: l }));
if (tsc.status !== 0 && errors.length === 0) { console.error(out); console.error('typecheck: tsc failed without reporting errors'); process.exit(2); }

const byFile = {};
for (const e of errors) byFile[e.file] = (byFile[e.file] ?? 0) + 1;

if (process.argv.includes('--update-baseline')) {
  const unprotected = Object.fromEntries(Object.entries(byFile).filter(([f]) => !PROTECTED.some((re) => re.test(f))).sort());
  fs.writeFileSync(BASELINE, JSON.stringify(unprotected, null, 2) + '\n');
  console.log(`typecheck: baseline updated (${Object.values(unprotected).reduce((a, b) => a + b, 0)} tolerated errors in ${Object.keys(unprotected).length} files)`);
}

const baseline = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, 'utf8')) : {};
const failures = [];
for (const e of errors) if (PROTECTED.some((re) => re.test(e.file))) failures.push(`protected  ${e.line}`);
for (const [file, n] of Object.entries(byFile)) {
  if (PROTECTED.some((re) => re.test(file))) continue;
  if (n > (baseline[file] ?? 0)) {
    failures.push(`new errors  ${file}: ${n} (baseline ${baseline[file] ?? 0})`);
    for (const e of errors.filter((x) => x.file === file)) failures.push(`           ${e.line}`);
  }
}
const tolerated = Object.entries(byFile).filter(([f]) => !PROTECTED.some((re) => re.test(f))).reduce((a, [, n]) => a + n, 0);
if (failures.length) {
  console.error(failures.join('\n'));
  console.error(`\ntypecheck: FAILED — ${failures.filter((f) => f.startsWith('protected')).length} error(s) in protected notices files, ${failures.filter((f) => f.startsWith('new errors')).length} file(s) with new errors.`);
  process.exit(1);
}
console.log(`typecheck: ok — 0 errors in protected files; ${tolerated} pre-existing error(s) elsewhere, none new.`);
