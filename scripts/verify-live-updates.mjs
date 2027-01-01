#!/usr/bin/env node
// Live updates (docs/LIVE_UPDATES.md):
//  1. src/lib/live/tables.ts lists the tables the migrations attach (live_attach);
//  2. a table made by a later migration is attached, or named in NOT_LIVE here;
//  3. every route says in src/lib/live/coverage.ts what keeps it current;
//  4. no screen listens to postgres_changes (Realtime cannot see the sign-in) or polls on its own;
//  5. the engine (liveStore.ts) behaves: who hears what, late commits, hidden tabs, failures.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const problems = [];
const eq = (got, want, msg) => { if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`${msg}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };

const load = async (p) => import(`data:text/javascript;base64,${Buffer.from(transformSync(read(p), { loader: 'ts', format: 'esm' }).code).toString('base64')}`);
const { LIVE_TABLES, areaOf } = await load('src/lib/live/tables.ts');
const { LIVE_COVERAGE } = await load('src/lib/live/coverage.ts');
const { LiveStore, matches, LIVE } = await load('src/lib/live/liveStore.ts');

// Tables that are not live, on purpose (private, logs, housekeeping), made after 22 Dec 2026.
// gst_filed_returns_set_aside: read by no screen, only in the SQL editor.
const NOT_LIVE = new Set(['live_changes', 'gst_filed_returns_set_aside', 'annual_books_ledgers', 'annual_books_chunks', 'annual_books_tickets', 'annual_paper_parts']);

// 1, 2
const FIRST = '20261222130000_live_updates.sql';
const migs = fs.readdirSync(path.join(ROOT, 'supabase/migrations')).filter((f) => f >= FIRST).sort();
const sqlArea = new Map();
const created = new Set();
for (const f of migs) {
  const sql = read(`supabase/migrations/${f}`);
  const block = /-- live-tables\n([\s\S]*?)-- \/live-tables/.exec(sql)?.[1] ?? '';
  for (const m of block.matchAll(/\('(\w+)', '([\w ]+)'\)/g)) for (const t of m[2].split(' ')) sqlArea.set(t, m[1]);
  for (const m of sql.matchAll(/live_attach\('(\w+)', '(\w+)'\)/g)) sqlArea.set(m[1], m[2]);
  for (const m of sql.matchAll(/^CREATE TABLE (?:IF NOT EXISTS )?(?:public\.)?"?(\w+)"?/gmi)) created.add(m[1]);
}
for (const [area, tables] of Object.entries(LIVE_TABLES)) for (const t of tables) {
  if (sqlArea.get(t) !== area) problems.push(`tables.ts has ${t} in "${area}", the migrations in "${sqlArea.get(t) ?? 'none'}"`);
}
for (const [t, a] of sqlArea) if (areaOf(t) !== a) problems.push(`the migrations attach ${t} (${a}); src/lib/live/tables.ts does not have it there`);
for (const t of created) if (!sqlArea.has(t) && !NOT_LIVE.has(t)) problems.push(`table ${t} is new: SELECT public.live_attach('${t}', '<area>') in its migration, or name it in NOT_LIVE (scripts/verify-live-updates.mjs)`);

// 3
const app = read('src/App.tsx');
const routes = new Set([...app.matchAll(/<Route\s+[^>]*?\bpath=(?:"([^"]+)"|'([^']+)')/g)].map((m) => m[1] ?? m[2]));
for (const r of routes) if (!LIVE_COVERAGE[r]) problems.push(`route ${r} is not in LIVE_COVERAGE (src/lib/live/coverage.ts)`);
for (const [r, c] of Object.entries(LIVE_COVERAGE)) {
  if (!routes.has(r)) problems.push(`LIVE_COVERAGE names ${r}, which is no longer a route`);
  if (!('live' in c) === !('why' in c)) problems.push(`${r}: give either live (its files) or why (it needs none)`);
  for (const f of c.live ?? []) {
    if (!fs.existsSync(path.join(ROOT, f))) problems.push(`${r}: ${f} does not exist`);
    else if (!/\buseLive(Changes|Queries)\(/.test(read(f))) problems.push(`${r}: ${f} does not call useLiveChanges or useLiveQueries`);
  }
}

// 4
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
for (const f of walk(path.join(ROOT, 'src')).filter((x) => /\.tsx?$/.test(x))) {
  const s = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
  const rel = path.relative(ROOT, f);
  if (/['"]postgres_changes['"]/.test(s)) problems.push(`${rel}: postgres_changes never arrives; use useLiveChanges`);
  if (/startLivePoll|useLivePoll/.test(s)) problems.push(`${rel}: use useLiveChanges instead of its own poll`);
}

// 5. The engine on a made-up clock.
const realSet = globalThis.setTimeout; const realClear = globalThis.clearTimeout;
let clock = 0; let nextId = 1; const timers = new Map();
globalThis.setTimeout = (fn, ms = 0) => { const id = nextId++; timers.set(id, { at: clock + ms, fn }); return id; };
globalThis.clearTimeout = (id) => { timers.delete(id); };
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const pass = async (ms) => {
  const end = clock + ms;
  for (;;) {
    const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
    if (!due) break;
    timers.delete(due[0]); clock = Math.max(clock, due[1].at); due[1].fn(); await flush();
  }
  clock = end; await flush();
};
const warn = console.warn; console.warn = () => undefined;
const mk = () => {
  const w = { hidden: false, asks: [], log: [], fail: false, enabled: true, reset: false };
  const s = new LiveStore({
    ask: async (cursor) => {
      w.asks.push([clock, cursor]);
      if (w.fail) throw new Error('down');
      return { enabled: w.enabled, cursor: w.enabled ? String(w.asks.length) : null, reset: w.reset, changes: cursor === null ? [] : w.log.slice() };
    },
    openBell: (r) => { w.ring = r; return () => { w.ring = () => undefined; }; },
    onReturn: (r) => { w.back = r; return () => undefined; },
    areaOf, tab: 'aaaaaaaa', isHidden: () => w.hidden, now: () => clock, random: () => 0,
  });
  return { w, s };
};
let id = 0;
const ch = (o = {}) => ({ id: ++id, at: '', table: 'annual_return_docs', client: 'A', period: '2025-26', by: 'Harsh', tab: 'bbbbbbbb', ...o });

const want = { tables: ['annual_return_docs', 'filing_status'], clientId: 'A', fy: '2025-26' };
eq(matches(ch(), want, 'aaaaaaaa'), true, 'the client and year');
eq(matches(ch({ client: 'B' }), want, 'aaaaaaaa'), false, 'another client');
eq(matches(ch({ client: null }), want, 'aaaaaaaa'), true, 'a client not known is heard');
eq(matches(ch({ period: '2024-25' }), want, 'aaaaaaaa'), false, 'another year');
eq(matches(ch({ period: '03/2026' }), want, 'aaaaaaaa'), true, 'March 2026 is in FY 2025-26');
eq(matches(ch({ period: '04/2026' }), want, 'aaaaaaaa'), false, 'April 2026 is not');
eq(matches(ch({ tab: 'aaaaaaaa' }), want, 'aaaaaaaa'), false, 'its own save');
eq(matches(ch({ tab: 'aaaaaaaa' }), { ...want, own: true }, 'aaaaaaaa'), true, 'its own save, when wanted');
eq(matches(ch({ table: 'clients' }), want, 'aaaaaaaa'), false, 'another table');

{ // A burst of bells is one ask, two seconds apart at least; a repeat is dropped.
  const { w, s } = mk(); const heard = [];
  s.subscribe(() => want, (e) => { heard.push(e.changes.map((c) => c.id)); });
  s.start(); await pass(0); eq(w.asks.length, 1, 'the first ask');
  const c = ch(); w.log = [c]; w.ring('annual'); w.ring('annual'); w.ring('annual');
  await pass(1900); eq(w.asks.length, 1, 'not within two seconds');
  await pass(400); eq(w.asks.length, 2, 'one ask for the burst'); eq(heard, [[c.id]], 'heard once');
  await pass(3000); w.ring('annual'); await pass(500); eq(heard.length, 1, 'a change given twice is heard once');
  const late = ch(); w.log = [late, c]; await pass(3000); w.ring('chat'); await pass(500); eq(heard.length, 1, 'a bell for other work asks nothing');
  await pass(LIVE.pollMs); eq(heard[1], [late.id], 'the slow poll finds what no bell told');
  s.stop(); const n = w.asks.length; await pass(120_000); eq(w.asks.length, n, 'stopped');
}
{ // Hidden tab, failures, reset, the switch.
  const { w, s } = mk(); const heard = [];
  s.subscribe(() => want, (e) => { heard.push(e.reset ? 'reset' : e.changes.length); });
  s.start(); await pass(0); w.hidden = true; const c = ch(); w.log = [c]; w.ring('annual'); await pass(600_000);
  eq(w.asks.length, 1, 'a hidden tab asks nothing');
  w.hidden = false; w.back(); await pass(300); eq(heard, [1], 'caught up when back in view');
  w.fail = true; const before = w.asks.length; await pass(600_000); eq(w.asks.length - before < 10, true, 'backs off while the database is down');
  w.fail = false; w.log = [ch()]; await pass(LIVE.maxBackoffMs + 1000); eq(heard, [1, 1], 'and recovers');
  w.reset = true; w.back(); await pass(3000); eq(heard.at(-1), 'reset', 'too much to list: read again'); w.reset = false; heard.length = 0;
  w.hidden = true; await pass(LIVE.staleMs + 60_000); w.hidden = false; w.log = []; w.back(); await pass(1000); eq(heard, ['reset'], 'after half a day: read again');
  w.enabled = false; heard.length = 0; await pass(LIVE.pollMs * 2); eq(heard, [], 'switched off'); w.back(); await pass(1000); eq(heard, ['reset'], 'switched off: reads again on return');
  s.stop();
}
{ // One refresh at a time; a failed one is tried again; a slow screen keeps its gap; the screen moved on.
  const { w, s } = mk(); let free; let runs = 0; let wants = want;
  s.subscribe(() => wants, () => { runs++; return new Promise((r) => { free = r; }); });
  s.start(); await pass(0); w.log = [ch()]; w.ring('annual'); await pass(3000); eq(runs, 1, 'running');
  w.log = [ch()]; w.ring('annual'); await pass(5000); eq(runs, 1, 'never two at once'); free(); await flush(); await pass(1000); eq(runs, 2, 'then the rest'); free(); await flush();
  wants = { ...want, clientId: 'B' }; w.log = [ch()]; w.ring('annual'); await pass(3000); eq(runs, 2, 'moved to another client'); s.stop();
  const g = mk(); let n = 0; g.s.subscribe(() => ({ ...want, minGapMs: 30_000 }), () => { n++; if (n === 1) throw new Error('x'); });
  g.s.start(); await pass(0); g.w.log = [ch()]; g.w.ring('annual'); await pass(3000); eq(n, 1, 'failed once'); await pass(LIVE.retryMs + 1000); eq(n, 2, 'tried again');
  g.w.log = [ch()]; g.w.ring('annual'); await pass(10_000); eq(n, 2, 'keeps its gap'); await pass(30_000); eq(n, 3, 'then refreshes'); g.s.stop();
}
console.warn = warn; globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear;

if (problems.length) {
  console.error('verify-live-updates: FAILED');
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`verify-live-updates: ok, ${sqlArea.size} tables, ${routes.size} routes (${Object.values(LIVE_COVERAGE).filter((c) => c.live).length} live).`);
