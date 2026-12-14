#!/usr/bin/env node
// Static checks on the GST law library's seed (docs/GST_LAW_LIBRARY.md), run by
// `npm run typecheck`. Every migration that seeds gst_law_authorities (the JSON
// between $seed$ markers after "INSERT INTO public.gst_law_authorities") must:
//   - name each citation once (spacing, case and dots ignored), across all seeds;
//   - use only issue codes that exist in public.reply_issue_types (read from the
//     migrations that insert them and from the baseline seed);
//   - give every row an https source_url, a kind, a holding and a status;
//   - seed nothing as verified (a partner signs each entry off in the app);
//   - write years as 'YYYY-YY', fy_from no later than fy_to.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const MIG = path.join(ROOT, 'supabase', 'migrations');
const BASE_SEED = path.join(ROOT, 'supabase', 'baseline', 'seed.sql');

const KINDS = new Set(['section', 'rule', 'circular', 'notification', 'judgment', 'instruction']);
const STATUSES = new Set(['in_force', 'superseded', 'stayed', 'overruled']);
const FY = /^\d{4}-\d{2}$/;

// ── The issue codes reply_issue_types holds ──────────────────────────────────
const codes = new Set();
const sqlFiles = fs.readdirSync(MIG).filter((f) => f.endsWith('.sql')).sort().map((f) => path.join(MIG, f));
for (const file of sqlFiles) {
  const text = fs.readFileSync(file, 'utf8');
  let at = 0;
  for (;;) {
    const i = text.indexOf('INSERT INTO public.reply_issue_types', at);
    if (i < 0) break;
    // The VALUES rows run to the statement's end: the first line that ends with ';'.
    const rest = text.slice(i);
    const end = rest.search(/;\s*\n/);
    const block = end < 0 ? rest : rest.slice(0, end);
    for (const m of block.matchAll(/^\s*\(\s*'([A-Z0-9_]+)'\s*,/gm)) codes.add(m[1]);
    for (const m of block.matchAll(/"code"\s*:\s*"([A-Z0-9_]+)"/g)) codes.add(m[1]);
    at = i + 1;
  }
}
if (fs.existsSync(BASE_SEED)) {
  const seed = fs.readFileSync(BASE_SEED, 'utf8');
  const i = seed.indexOf('INSERT INTO public.reply_issue_types');
  if (i >= 0) {
    const open = seed.indexOf('$seed$', i);
    const close = open < 0 ? -1 : seed.indexOf('$seed$', open + 6);
    if (open >= 0 && close > open) for (const m of seed.slice(open, close).matchAll(/"code"\s*:\s*"([A-Z0-9_]+)"/g)) codes.add(m[1]);
  }
}

// ── The library's seeds ──────────────────────────────────────────────────────
const problems = [];
const seen = new Map();
const key = (c) => String(c).toLowerCase().replace(/[\s.,]+/g, '');
let rows = 0;
let seeds = 0;
for (const file of sqlFiles) {
  const text = fs.readFileSync(file, 'utf8');
  let at = 0;
  for (;;) {
    const i = text.indexOf('INSERT INTO public.gst_law_authorities', at);
    if (i < 0) break;
    at = i + 1;
    const open = text.indexOf('$seed$', i);
    const close = open < 0 ? -1 : text.indexOf('$seed$', open + 6);
    if (open < 0 || close < 0) { problems.push(`${path.basename(file)}: an insert into gst_law_authorities without a $seed$ JSON list`); continue; }
    let list;
    try { list = JSON.parse(text.slice(open + 6, close)); } catch (e) {
      problems.push(`${path.basename(file)}: the seed is not valid JSON (${e.message})`); continue;
    }
    if (!Array.isArray(list)) { problems.push(`${path.basename(file)}: the seed is not a JSON list`); continue; }
    seeds += 1;
    list.forEach((r, n) => {
      rows += 1;
      const where = `${path.basename(file)} row ${n + 1} (${r?.citation ?? 'no citation'})`;
      if (!r || typeof r !== 'object') { problems.push(`${where}: not an object`); return; }
      if (!r.citation || !String(r.citation).trim()) problems.push(`${where}: no citation`);
      const k = key(r.citation ?? '');
      if (seen.has(k)) problems.push(`${where}: citation already seeded at ${seen.get(k)}`);
      else seen.set(k, where);
      if (!KINDS.has(r.kind)) problems.push(`${where}: kind '${r.kind}' is not one of ${[...KINDS].join(', ')}`);
      if (r.status != null && !STATUSES.has(r.status)) problems.push(`${where}: status '${r.status}' is not one of ${[...STATUSES].join(', ')}`);
      if (!r.title || !String(r.title).trim()) problems.push(`${where}: no title`);
      if (!r.holding || String(r.holding).trim().length < 40) problems.push(`${where}: no holding (or too short to be one)`);
      if (!r.source_url || !/^https:\/\/[^\s/]+\.[^\s/]+\/?\S*$/.test(String(r.source_url))) problems.push(`${where}: no https source_url`);
      if (!r.verify_note || !String(r.verify_note).trim()) problems.push(`${where}: no verify_note (say what was checked)`);
      if ('verified' in r && r.verified !== false) problems.push(`${where}: seeded as verified; a partner signs entries off in the app`);
      for (const c of r.issue_codes ?? []) if (!codes.has(c)) problems.push(`${where}: issue code '${c}' is not in reply_issue_types`);
      if (!Array.isArray(r.issue_codes ?? []) || !Array.isArray(r.sections ?? [])) problems.push(`${where}: issue_codes and sections must be lists`);
      for (const f of ['fy_from', 'fy_to']) if (r[f] != null && !FY.test(r[f])) problems.push(`${where}: ${f} '${r[f]}' is not YYYY-YY`);
      if (r.fy_from && r.fy_to && r.fy_from > r.fy_to) problems.push(`${where}: fy_from after fy_to`);
      if (r.date != null && !/^\d{4}-\d{2}-\d{2}$/.test(r.date)) problems.push(`${where}: date '${r.date}' is not YYYY-MM-DD`);
      if (r.kind === 'judgment' && !r.court) problems.push(`${where}: a judgment without its court`);
    });
  }
}

if (!codes.size) problems.push('no reply_issue_types codes found in the migrations or the baseline seed');
if (!seeds) problems.push('no gst_law_authorities seed found in supabase/migrations');
if (problems.length) {
  console.error('verify-law-library: FAILED (docs/GST_LAW_LIBRARY.md)');
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`verify-law-library: ok (${rows} seeded authorities, ${seen.size} citations, ${codes.size} issue codes known)`);
