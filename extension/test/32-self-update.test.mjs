// 0.21.7: selfupdate.js reloads an unpacked copy when its folder holds a new
// version, seen twice in a row, never during a job (unless it has waited 4 h).
//   node test/32-self-update.test.mjs
import fs from 'node:fs';
import vm from 'node:vm';

const extDir = new URL('../', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, extDir), 'utf8');
let failed = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) failed++; };

const ctx = vm.createContext({});
vm.runInContext(read('selfupdate.js'), ctx, { filename: 'selfupdate.js' });
const { check, cmp, MAX_WAIT_MS } = ctx.GSTK_SELF_UPDATE;

function rig({ running = '0.21.7', disk = '0.21.7', job = null } = {}) {
  const r = { state: undefined, reloads: 0, t: 1_000_000, disk, job };
  r.deps = {
    now: () => r.t,
    running: () => running,
    readDiskVersion: async () => { if (r.disk instanceof Error) throw r.disk; return r.disk; },
    get: async () => r.state,
    set: async (v) => { r.state = v; },
    activeJob: async () => r.job,
    reload: () => { r.reloads++; },
  };
  return r;
}

ok(cmp('0.21.10', '0.21.9') === 1 && cmp('0.21.7', '0.21.7') === 0, 'versions compare by number');

let r = rig();
ok(await check(r.deps) === 'current' && r.reloads === 0, 'same version: nothing');

r = rig({ disk: '0.21.8' });
ok(await check(r.deps) === 'seen' && r.reloads === 0, 'a new version seen once is not loaded yet');
r.t += 5 * 60e3;
ok(await check(r.deps) === 'reload' && r.reloads === 1, 'seen again: the extension reloads');
ok(r.state.reloaded && r.state.reloaded.from === '0.21.7' && r.state.reloaded.to === '0.21.8', 'the reload is recorded for the notice');

r = rig({ disk: '0.21.8' });
await check(r.deps); r.disk = '0.21.9'; r.t += 5 * 60e3;
ok(await check(r.deps) === 'seen' && r.reloads === 0, 'a version still changing waits for two equal sightings');

r = rig({ disk: new Error('half written') });
ok(await check(r.deps) === 'unreadable' && r.reloads === 0, 'an unreadable manifest is skipped');
r = rig({ disk: '<html>' });
ok(await check(r.deps) === 'unreadable', 'a version that is not a version is skipped');

r = rig({ disk: '0.21.8', job: { mode: 'notices' } });
await check(r.deps); r.t += 5 * 60e3;
ok(await check(r.deps) === 'busy' && r.reloads === 0, 'never during a running job');
r.t += MAX_WAIT_MS;
ok(await check(r.deps) === 'reload' && r.reloads === 1, 'a job left behind holds the update 4 hours at most');

r = rig({ running: '0.21.8', disk: '0.21.7' });
await check(r.deps); r.t += 5 * 60e3;
ok(await check(r.deps) === 'reload', 'a folder put back to an older version is followed too');

// The manifest's key fixes the id, so a reload or a new folder keeps chrome.storage.local (the pairing).
const manifest = JSON.parse(read('manifest.json'));
ok(typeof manifest.key === 'string' && manifest.key.length > 300, 'the manifest carries its public key (a fixed extension id)');
ok(manifest.permissions.includes('alarms'), 'alarms permission');
ok(/importScripts\('selfupdate\.js'\)/.test(read('background.js')), 'background.js loads selfupdate.js');

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
