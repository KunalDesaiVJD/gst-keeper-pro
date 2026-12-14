// Runs the Helper with the real extension against a faked portal, GST Keeper
// and database (src/test/harness.ts), under xvfb when there is no display.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gstk-helper-e2e-'));
console.log('e2e work folder: ' + tmp);
const results = path.join(tmp, 'results.json');
const env = {
  ...process.env,
  GSTK_HELPER_TEST: results,
  GSTK_HELPER_USERDATA: path.join(tmp, 'userdata'),
  GSTK_HELPER_DOWNLOADS: path.join(tmp, 'downloads'),
  GSTK_EXTENSION_DIR: process.env.GSTK_EXTENSION_DIR || path.resolve(ROOT, '..', 'extension'),
  ELECTRON_ENABLE_LOGGING: '1',
  // A firm's preview addresses, as HELPER_EXTRA_ORIGINS gives them at build time (the 0.4.0 check).
  GSTK_HELPER_EXTRA_ORIGINS: 'https://gst-keeper-pro-*-firm-projects.vercel.app',
};
fs.mkdirSync(env.GSTK_HELPER_DOWNLOADS, { recursive: true });
// An extra extension in the Helper's extensions folder (a fake CAPTCHA filler fixture, never a solver).
fs.cpSync(path.join(ROOT, 'test', 'fixtures', 'fakecaptcha'), path.join(env.GSTK_HELPER_USERDATA, 'extensions', 'fakecaptcha'), { recursive: true });
// The app's own src/lib/helperBridge.ts, bundled for the extension-less browser (needs the app's node_modules).
const esbuild = path.resolve(ROOT, '..', 'node_modules', '.bin', process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild');
const bridgeSrc = path.resolve(ROOT, '..', 'src', 'lib', 'helperBridge.ts');
if (fs.existsSync(esbuild) && fs.existsSync(bridgeSrc)) {
  env.GSTK_HELPER_BRIDGE_JS = path.join(tmp, 'helperBridge.js');
  const b = spawnSync(esbuild, [bridgeSrc, '--bundle', '--format=iife', '--global-name=GSTKHB', '--target=es2020',
    `--alias:sonner=${path.join(ROOT, 'test', 'fixtures', 'sonnerStub.js')}`, `--outfile=${env.GSTK_HELPER_BRIDGE_JS}`], { stdio: 'inherit', shell: process.platform === 'win32' });
  if (b.status !== 0) console.error('could not bundle helperBridge.ts');
} else { env.GSTK_NO_EXTLESS = '1'; console.log('app node_modules not installed: the extension-less browser checks are skipped (npm ci in the repository root runs them)'); }
// A throwaway certificate for the local HTTPS server (the Helper ignores certificate errors only in this test).
env.GSTK_HELPER_TLS_KEY = path.join(tmp, 'key.pem');
env.GSTK_HELPER_TLS_CERT = path.join(tmp, 'cert.pem');
env.GSTK_HELPER_TEST_PORT = String(40000 + Math.floor(Math.random() * 20000));
spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
  '-keyout', env.GSTK_HELPER_TLS_KEY, '-out', env.GSTK_HELPER_TLS_CERT], { stdio: 'ignore' });
// The extension-less browser for the bridge checks is Playwright's Chromium; without it those checks are skipped (said so).
try { (await import('node:module')).createRequire(import.meta.url).resolve('playwright'); }
catch { env.GSTK_NO_EXTLESS = '1'; console.log('Playwright not found: the extension-less browser checks are skipped'); }
const electron = (await import('electron')).default;
const args = [electron, ROOT, '--no-sandbox'];
const useXvfb = process.platform === 'linux' && !process.env.DISPLAY;
const r = useXvfb
  ? spawnSync('xvfb-run', ['-a', ...args], { env, stdio: 'inherit', timeout: 600000 })
  : spawnSync(args[0], args.slice(1), { env, stdio: 'inherit', timeout: 600000 });
if (!fs.existsSync(results)) { console.error('no results (exit ' + r.status + ')'); process.exit(1); }
const out = JSON.parse(fs.readFileSync(results, 'utf8'));
for (const t of out.results) console.log(`${t.ok ? 'PASS' : 'FAIL'}  ${t.name}${t.detail ? '\n      ' + t.detail.replace(/\n/g, '\n      ') : ''}`);
const failed = out.results.filter((t) => !t.ok).length;
console.log(`\n${out.results.length - failed}/${out.results.length} passed`);
process.exit(failed ? 1 : 0);
