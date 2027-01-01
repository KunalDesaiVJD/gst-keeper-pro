#!/usr/bin/env node
// GSTR-9 / 9C AI calls (30 Dec 2026; docs/GSTR9_9C_WORKINGS.md §54): only a person's button, or once at Mark prepared;
// nothing changed = the kept answer; two people together = one call.
//
//   node scripts/verify-annual-ai-gate.mjs     (run by npm run typecheck)
import { buildSync } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const out = buildSync({ entryPoints: [path.join(root, 'supabase/functions/gst-assistant/annualGate.ts')], bundle: true, format: 'esm', platform: 'node', write: false });
const G = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].text).toString('base64'));
let failed = 0;
const is = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { failed += 1; console.log(`FAIL ${label}: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`); }
};

// 1. The callers. Anyone calling a new AI function adds it here with the reason it is allowed.
const walk = (d) => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${d}/${e.name}`] : []));
const files = [...walk('src/lib/gstr9'), ...walk('src/components/gstr9'), ...walk('src/components/phone/views/annual')];
is('only annualAi.ts talks to the assistant', files.filter((f) => /invoke\(\s*['"]gst-assistant/.test(read(f))), ['src/lib/gstr9/annualAi.ts']);
const ALLOWED = {
  askAnnualAi: ['src/lib/gstr9/annualAi.ts', 'src/lib/gstr9/books/draftAi.ts', 'src/lib/gstr9/helpApi.ts', 'src/lib/gstr9/itcCaseApi.ts', 'src/lib/gstr9/remarkEffectApi.ts', 'src/lib/gstr9/rule86bAi.ts', 'src/lib/gstr9/varianceSummaryApi.ts', 'src/lib/gstr9/writeOffAiApi.ts'],
  suggestWithAi: ['src/components/gstr9/books/useDraft.ts', 'src/lib/gstr9/books/draftAi.ts'], // the Prepare button
  readTotalWithAi: ['src/components/gstr9/books/useDraft.ts', 'src/lib/gstr9/books/draftAi.ts'], // the button on a scanned paper
  askHelp: ['src/components/gstr9/help/HelpProvider.tsx', 'src/lib/gstr9/helpApi.ts'], // the button on 14 Help
  prepareItcCase: ['src/components/gstr9/reco/useItcCase.ts', 'src/lib/gstr9/itcCaseApi.ts'], // the button; Mark prepared
  itcRemarksForPrepare: ['src/components/gstr9/WorkspaceContext.tsx', 'src/lib/gstr9/itcCaseApi.ts'], // Mark prepared
  readRemarkWithAi: ['src/components/gstr9/remarks/useRemarkEffects.ts', 'src/lib/gstr9/remarkEffectApi.ts'], // the button
  readWriteOffWithAi: ['src/components/gstr9/reco/WriteOffCard.tsx', 'src/lib/gstr9/writeOffAiApi.ts'], // the button
  summariseWithAi: ['src/components/gstr9/gstr9form/VarianceCard.tsx', 'src/lib/gstr9/varianceSummaryApi.ts'], // the button
  readRule86bEntityWithAi: ['src/components/gstr9/gstr9form/Rule86BCard.tsx', 'src/lib/gstr9/rule86bAi.ts'], // the button
};
for (const [fn, where] of Object.entries(ALLOWED)) {
  is(`${fn} is called only where allowed`, files.filter((f) => new RegExp(`\\b${fn}\\b\\s*(<[^(]*>)?\\(`).test(read(f))).sort(), [...where].sort());
}
// No caller runs from an effect: the body of every useEffect names none of them, nor the hooks' own ask / read.
const effects = (s) => [...s.matchAll(/useEffect\(/g)].map((m) => { let n = 0; let i = m.index + 9; do { if (s[i] === '(') n += 1; if (s[i] === ')') n -= 1; i += 1; } while (n > 0 && i < s.length); return s.slice(m.index, i); });
const names = new RegExp(`\\b(${Object.keys(ALLOWED).join('|')}|summarise|askAi)\\(|\\b(c|ai|itc|h)\\.ask\\b|\\brun\\(|\\bread\\(line`);
is('no AI call from an effect', files.filter((f) => /annualAi|ItcCase|WithAi|useRemarkEffects|helpApi|useHelp/.test(read(f)) && effects(read(f)).some((e) => names.test(e))), []);
is('saving a remark uses the rules only', ['src/components/gstr9/ui.tsx', 'src/components/gstr9/reco/RemarkReplace.tsx', 'src/components/phone/views/annual/AnnualWorkingPhone.tsx'].filter((f) => /\{[^}]*\bread\b[^}]*\}\s*=\s*useRemarkEffects/.test(read(f))), []);
const wc = read('src/components/gstr9/WorkspaceContext.tsx');
is('Mark prepared asks once, on the saved figures, before the sign-off', [wc.match(/itcRemarksForPrepare\(/g).length, wc.indexOf('itcRemarksForPrepare(client') > wc.indexOf("if (action === 'prepare') {") && wc.indexOf('itcRemarksForPrepare(client') < wc.indexOf('row = await signoffAnnualReturn(')], [1, true]);
const fn = read('supabase/functions/gst-assistant/index.ts');
is('every mode of the function goes through the gate', [(fn.match(/oneToolCall</g) ?? []).length, (fn.match(/annualAsk</g) ?? []).length], [2, 9]);

// 2. Who may start a call.
is('no trigger is refused', [G.triggerOf({}), G.triggerOf({ trigger: 'open' })], [null, null]);
is('a button may ask afresh, Mark prepared may not', [G.triggerOf({ trigger: 'button', again: true }), G.triggerOf({ trigger: 'prepared', again: true })], [{ trigger: 'button', again: true }, { trigger: 'prepared', again: false }]);

// 3. The gate, on a store in memory and a clock of its own.
const world = () => {
  const rows = new Map(); let now = Date.parse('2026-12-30T10:00:00Z'); let calls = 0;
  const waiting = [];
  const clock = { now: () => now, sleep: (ms) => new Promise((r) => { waiting.push([now + ms, r]); }) };
  const tick = async (ms) => { const end = now + ms; for (;;) { await new Promise((r) => setImmediate(r)); waiting.sort((a, b) => a[0] - b[0]); if (!waiting.length || waiting[0][0] > end) break; const [t, r] = waiting.shift(); now = t; r(); } now = end; await new Promise((r) => setImmediate(r)); };
  const store = {
    read: async (k) => rows.get(k) ?? null, keep: async (k, v) => { rows.set(k, v); },
    claim: async (k, d, at) => { const c = rows.get(G.claimKey(k)); if (!c) { rows.set(G.claimKey(k), { at }); return true; } if (Date.parse(c.at) < Date.parse(at) - G.CLAIM_MS) rows.delete(G.claimKey(k)); return false; },
    release: async (k, at) => { if (rows.get(G.claimKey(k))?.at === at) rows.delete(G.claimKey(k)); },
  };
  const ask = (digest, by, again = false, ms = 20_000, fail = false) => G.askOnce(store, { key: 'itc', digest, again, by }, async () => { calls += 1; const n = calls; await clock.sleep(ms); if (fail) return { error: 'x' }; return { value: `answer ${n}` }; }, clock);
  return { rows, ask, tick, calls: () => calls };
};
{
  const w = world();
  const a = w.ask('d1', 'A'); const b = w.ask('d1', 'B');
  await w.tick(60_000);
  is('two people together: one call, one answer', [w.calls(), (await a).value, (await b).value, (await b).by, (await b).kept], [1, 'answer 1', 'answer 1', 'A', true]);
  const c = w.ask('d1', 'C'); await w.tick(1000);
  is('nothing changed: the kept answer, no call', [(await c).value, w.calls()], ['answer 1', 1]);
  const d = w.ask('d2', 'C'); await w.tick(60_000);
  is('something changed: a new call', [(await d).value, w.calls()], ['answer 2', 2]);
  const e = w.ask('d2', 'A', true); const f = w.ask('d2', 'B', true); await w.tick(60_000);
  is('Prepare again by two people: one fresh call', [(await e).value, (await f).value, w.calls()], ['answer 3', 'answer 3', 3]);
  is('no claim is left', [...w.rows.keys()], ['itc']);
}
{
  const w = world();
  const a = w.ask('d1', 'A', false, 10_000, true); await w.tick(30_000);
  is('a failure keeps nothing and frees the claim', [(await a).error, w.rows.size], ['x', 0]);
  w.rows.set(G.claimKey('itc'), { at: '2026-12-30T09:50:00.000Z' });
  const b = w.ask('d1', 'B'); await w.tick(60_000);
  is('a claim left by a dead request does not block', (await b).value, 'answer 2');
  const c = w.ask('d3', 'A', false, 140_000); const d = w.ask('d3', 'B'); await w.tick(200_000);
  is('a very long wait ends in words, not a second call', [(await c).value, 'error' in (await d), w.calls()], ['answer 3', true, 3]);
}
if (failed) { console.log(`verify-annual-ai-gate: ${failed} failed`); process.exit(1); }
console.log('verify-annual-ai-gate: ok, GSTR-9 / 9C AI runs only on a button or once at Mark prepared.');
