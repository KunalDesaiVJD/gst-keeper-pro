#!/usr/bin/env node
// The phone app (PWA, 19 Dec 2026): every route has a place in the phone plan.
// Reads every <Route path="..."> in src/App.tsx and the keys of PHONE_COVERAGE
// in src/lib/phone/coverage.ts; fails when a route is missing from the
// registry, or the registry names a route App.tsx no longer has.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = fs.readFileSync(path.join(ROOT, 'src/App.tsx'), 'utf8');
const cov = fs.readFileSync(path.join(ROOT, 'src/lib/phone/coverage.ts'), 'utf8');

const routes = new Set([...app.matchAll(/<Route\s+[^>]*?\bpath=(?:"([^"]+)"|'([^']+)'|\{\s*["'`]([^"'`]+)["'`]\s*\})/g)].map((m) => m[1] ?? m[2] ?? m[3]));
const block = cov.slice(cov.indexOf('PHONE_COVERAGE'), cov.indexOf('};', cov.indexOf('PHONE_COVERAGE')));
const entries = [...block.matchAll(/^\s*'([^']+)'\s*:\s*\{([^}]*)\}/gm)];
const registry = new Map(entries.map((m) => [m[1], m[2]]));

const problems = [];
if (routes.size < 10) problems.push(`found only ${routes.size} routes in src/App.tsx: the parser needs updating`);
for (const r of routes) if (!registry.has(r)) problems.push(`route ${r} (src/App.tsx) is not in PHONE_COVERAGE (src/lib/phone/coverage.ts)`);
for (const [r, body] of registry) {
  if (!routes.has(r)) problems.push(`PHONE_COVERAGE names ${r}, which is no longer a route in src/App.tsx`);
  if (!/phase:\s*[0-5]\b/.test(body)) problems.push(`${r}: phase must be 0 to 5`);
  if (!/status:\s*'(responsive|pending|phone)'/.test(body)) problems.push(`${r}: status must be 'responsive', 'pending' or 'phone'`);
}

if (problems.length) {
  console.error('verify-phone-coverage: FAILED');
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
const counts = {};
for (const body of registry.values()) { const s = /status:\s*'(\w+)'/.exec(body)?.[1]; counts[s] = (counts[s] ?? 0) + 1; }
console.log(`verify-phone-coverage: ok — ${routes.size} routes, all in PHONE_COVERAGE (${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')}).`);
