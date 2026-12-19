#!/usr/bin/env node
// The phone app (PWA, 19 Dec 2026): portal pulls and pushes never start on a
// phone. The app refuses at a few chokepoints; this keeps every sender going
// through them:
// 1. Every request for the extension / GST Keeper Helper is a
//    window.postMessage({ __gstk… }) that the bridge's phone guard
//    (src/lib/helperBridge.ts, installPhoneGuard) intercepts. So outside
//    helperBridge.ts no file may keep its own copy of postMessage (it would
//    escape the guard), post through anything but window.postMessage, open
//    the Helper's socket, or call chrome.runtime.sendMessage.
// 2. Portal jobs for the office agent are queued only by src/lib/autopilot.ts
//    and src/lib/reply/build.ts, and both refuse on a phone (portalAllowed).
// 3. The guards themselves are in place (bridge, Reports Pull, Pull dialog).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');
const BRIDGE = 'src/lib/helperBridge.ts';
/** Its own postMessage to a service worker, not the extension. */
const OWN_POST_OK = new Set(['src/lib/pwa/swUpdate.ts']);
const QUEUE_FILES = new Set(['src/lib/autopilot.ts', 'src/lib/reply/build.ts']);
const QUEUE_RPC = /\.rpc\(\s*['"`](autopilot_enqueue|portal_job_retry)['"`]/;

const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.d.ts')) files.push(p);
  }
})(SRC);

const problems = [];
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');
for (const file of files) {
  const r = rel(file);
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    const at = `${r}:${i + 1}`;
    if (/^\s*(\/\/|\*)/.test(line)) return;
    if (r !== BRIDGE) {
      if (/postMessage\s*\.\s*(bind|call|apply)\b|=\s*(window\.)?postMessage\b(?!\s*\()/.test(line)) problems.push(`${at}: keeps its own copy of postMessage (it would bypass the phone guard in ${BRIDGE})`);
      if (/\bpostMessage\s*\(/.test(line) && !/\bwindow\.postMessage\s*\(/.test(line) && !OWN_POST_OK.has(r)) problems.push(`${at}: posts with something other than window.postMessage (only window.postMessage passes the phone guard)`);
      if (/new\s+WebSocket\s*\(/.test(line) && /127\.0\.0\.1|localhost|4781\d/.test(text)) problems.push(`${at}: opens the Helper's local socket outside ${BRIDGE}`);
      if (/chrome\.runtime\.sendMessage/.test(line)) problems.push(`${at}: chrome.runtime.sendMessage bypasses the phone guard; post a __gstk message instead`);
    }
    if (QUEUE_RPC.test(line) && !QUEUE_FILES.has(r)) problems.push(`${at}: queues a portal job outside ${[...QUEUE_FILES].join(' / ')} (use enqueueJobs, which refuses on a phone)`);
  });
  if (QUEUE_FILES.has(r) && QUEUE_RPC.test(text) && !/if\s*\(\s*!portalAllowed\(\)\s*\)/.test(text)) problems.push(`${r}: queues portal jobs but has no "if (!portalAllowed())" refusal`);
}

const must = (file, re, what) => {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
  if (!re.test(text)) problems.push(`${file}: ${what}`);
};
must(BRIDGE, /if\s*\(\s*!portalAllowed\(\)\s*\)\s*\{\s*installPhoneGuard\(\);\s*return;\s*\}/, 'startHelperBridge must install the phone guard and return on a phone');
must('src/main.tsx', /startHelperBridge\(\)/, 'must call startHelperBridge() (it installs the phone guard)');
must('src/pages/ReportsPage.tsx', /requirePortalDevice\(\s*'pull'\s*\)/, 'the Reports Pull must refuse on a phone (requirePortalDevice)');
must('src/components/reports/PullConfirmDialog.tsx', /portalAllowed\(\)/, 'the Pull dialog must offer no Start pull on a phone');
must('src/lib/portalLinkToast.tsx', /portalAllowed\(\)/, '"Helper needed" must read "desktop only" on a phone');

if (problems.length) {
  console.error('verify-phone-portal: FAILED');
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`verify-phone-portal: ok — ${files.length} files; portal requests go through the phone guard and refusing queues.`);
