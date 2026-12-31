#!/usr/bin/env node
// The messages of a 9 / 9C step (docs/GSTR9_9C_WORKINGS.md §71): which portal pointers say something about a working
// (src/lib/gstr9/bridgeRelevance.ts), and that a step says its messages through StepNotice, never as a banner of its own.
//
//   node scripts/verify-gstr9-step-notices.mjs
import { buildSync } from 'esbuild';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = buildSync({ entryPoints: [path.join(root, 'src/lib/gstr9/bridgeRelevance.ts')], bundle: true, format: 'esm', platform: 'node', write: false, alias: { '@': path.join(root, 'src') } });
const R = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));

let failed = 0;
const is = (label, ok) => { if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`); };

const T = (c = 0) => ({ i: 0, c, s: c, x: 0 });
const line = (key, step, c = 0, t = 0) => ({ key, step, hasTaxable: true, hasTax: true, diff: { t, ...T(c) } });
const work = (over = {}) => ({ tolerance: 10, diffs: [], payables: { output: { payable: T() } }, g9: { t8: { D: T() } }, ...over });
const shows = (id, w) => R.relevantFindings([{ id }], w).length === 1;

is('GSTR-1 v 3B months: not on Payables when no output tax is payable', !shows('months.payables', work()));
is('GSTR-1 v 3B months: on Payables when output tax is payable', shows('months.payables', work({ payables: { output: { payable: T(500) } } })));
is('8A pointer: only while 8D is not nil', !shows('itc.8a', work()) && shows('itc.8a', work({ g9: { t8: { D: T(-500) } } })));
is('Table 9 pointer: only while 4N and Table 9 differ', !shows('gstr9.t9', work({ diffs: [line('g9.4n9', 'gstr9', 5)] })) && shows('gstr9.t9', work({ diffs: [line('g9.4n9', 'gstr9', 50)] })));
is('RCM source: only while an RCM line differs', !shows('rcm.src', work()) && shows('rcm.src', work({ diffs: [line('rcm.year', 'rcm', 50)] })));
is('Table 4 row: only while the outward reco differs', !shows('row.t4.b2b', work()) && shows('row.t4.b2b', work({ diffs: [line('out.b2b', 'outward', 0, 50)] })));
is('Table 5 row: only while a Table 5 line differs', !shows('row.t5.sez', work()) && shows('row.t5.sez', work({ diffs: [line('g9.t5.sez', 'gstr9', 0, 50)] })));
is('A pointer that asks for a check always stands', ['g1a.stale', 'months.g1_vs_3b', 'anything.new'].every((id) => shows(id, work())));

// Banners left as banners on purpose: a save that failed, a pull that is running or failed (beside its own button),
// the ITC card's own answer, and the Help step's.
const BANNER_OK = new Set(['LiveEditNotices.tsx', 'portal/Gstr3bSection.tsx', 'portal/Gstr9Section.tsx', 'reco/ItcAnswerCard.tsx', 'reco/ItcPlainCard.tsx', 'steps/HelpStep.tsx']);
const dir = path.join(root, 'src/components/gstr9');
const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.tsx'));
const banners = files.filter((f) => f !== path.join('notices', 'StepNotices.tsx') && /<InfoBanner\b/.test(readFileSync(path.join(dir, f), 'utf8'))).map((f) => f.split(path.sep).join('/'));
is(`No step has a banner of its own${banners.some((f) => !BANNER_OK.has(f)) ? `: use StepNotice in ${banners.filter((f) => !BANNER_OK.has(f)).join(', ')}` : ''}`, banners.every((f) => BANNER_OK.has(f)));

console.log(failed ? `${failed} failed` : 'all ok');
process.exit(failed ? 1 : 0);
