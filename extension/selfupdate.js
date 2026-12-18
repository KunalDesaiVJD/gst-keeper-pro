// 0.21.7: the extension follows its own folder (docs/EXTENSION_AUTO_UPDATE.md).
//
// The firm keeps one copy of the extension in a shared folder that a scheduled
// `git pull` keeps current (tools/extension-share/), and every office Chrome
// loads it unpacked from there. Chrome never reloads an unpacked extension by
// itself, so every few minutes this reads manifest.json from its own folder;
// when the version there differs from the one running it reloads the extension,
// which picks the new files up. This file only reloads: it never downloads.
//
// Safety:
//   - only for an unpacked ("development") install; a packed or Web Store copy
//     is updated by Chrome and this does nothing;
//   - the new version must be seen on two checks in a row (a pull still writing
//     files is never loaded half done; an unreadable manifest is skipped);
//   - never while a portal job runs in this Chrome (gstk_active_job), unless
//     the new version has waited MAX_WAIT_MS (a job left behind must not hold
//     every update for ever);
//   - chrome.storage.local (the device pairing gstk_device_key, the queue)
//     belongs to the extension id, which the manifest's "key" fixes, so a
//     reload or a new folder path keeps it. Only removing the extension loses it.
(function () {
  const ALARM = 'gstk-self-update';
  const STATE = 'gstk_self_update';
  const PERIOD_MIN = 5;
  const MAX_WAIT_MS = 4 * 60 * 60 * 1000;

  function cmp(a, b) {
    const pa = String(a || '').split('.').map((n) => parseInt(n, 10) || 0);
    const pb = String(b || '').split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const d = (pa[i] || 0) - (pb[i] || 0);
      if (d) return d > 0 ? 1 : -1;
    }
    return 0;
  }

  // One check. deps: { running, readDiskVersion, get, set, activeJob, reload, now }.
  // Returns what it did: current | unreadable | seen | busy | reload.
  async function check(deps) {
    const now = deps.now();
    const running = deps.running();
    const st = (await deps.get()) || {};
    let disk = null;
    try { disk = await deps.readDiskVersion(); } catch (e) { disk = null; }
    if (!disk || !/^\d+(\.\d+){0,3}$/.test(String(disk))) {
      await deps.set({ ...st, lastCheckAt: now, lastResult: 'unreadable' });
      return 'unreadable';
    }
    if (disk === running) {
      await deps.set({ ...st, seen: null, seenAt: null, lastCheckAt: now, lastResult: 'current', folderVersion: disk });
      return 'current';
    }
    if (st.seen !== disk) {
      await deps.set({ ...st, seen: disk, seenAt: now, lastCheckAt: now, lastResult: 'seen', folderVersion: disk });
      return 'seen';
    }
    const job = await deps.activeJob();
    if (job && now - (st.seenAt || now) < MAX_WAIT_MS) {
      await deps.set({ ...st, lastCheckAt: now, lastResult: 'busy', folderVersion: disk });
      return 'busy';
    }
    await deps.set({ ...st, seen: null, seenAt: null, lastCheckAt: now, lastResult: 'reload', folderVersion: disk,
      reloaded: { from: running, to: disk, at: now, told: false } });
    deps.reload();
    return 'reload';
  }

  globalThis.GSTK_SELF_UPDATE = { check, cmp, ALARM, STATE, PERIOD_MIN, MAX_WAIT_MS };

  if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.alarms || !chrome.storage) return;

  const deps = {
    now: () => Date.now(),
    running: () => chrome.runtime.getManifest().version,
    readDiskVersion: async () => {
      const r = await fetch(chrome.runtime.getURL('manifest.json') + '?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) return null;
      return (await r.json()).version || null;
    },
    get: async () => (await chrome.storage.local.get(STATE))[STATE],
    set: (v) => chrome.storage.local.set({ [STATE]: v }),
    activeJob: async () => (await chrome.storage.local.get('gstk_active_job')).gstk_active_job || null,
    reload: () => chrome.runtime.reload(),
  };

  async function unpacked() {
    try {
      if (!chrome.management || !chrome.management.getSelf) return false;
      const self = await chrome.management.getSelf();
      return !!self && self.installType === 'development';
    } catch (e) { return false; }
  }

  async function arm() {
    if (!(await unpacked())) return;
    // Created once: re-creating it on every service-worker start would restart
    // its clock each time, and a worker that wakes often would never check.
    const have = await chrome.alarms.get(ALARM);
    if (!have) chrome.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: PERIOD_MIN });
    // After a reload this made: tell the person once.
    const st = await deps.get();
    if (st && st.reloaded && !st.reloaded.told && st.reloaded.to === deps.running()) {
      await deps.set({ ...st, reloaded: { ...st.reloaded, told: true } });
      try {
        chrome.notifications.create('gstk-updated', { type: 'basic', iconUrl: 'icon128.png', priority: 1,
          title: 'GST Keeper extension updated to v' + st.reloaded.to,
          message: 'It was v' + st.reloaded.from + '. Reload any open GST Keeper or GST portal tab (F5) before the next pull.' });
      } catch (e) { /* notifications unavailable */ }
    }
  }

  chrome.alarms.onAlarm.addListener((a) => {
    if (a.name === ALARM) unpacked().then((yes) => (yes ? check(deps) : null)).catch(() => {});
  });
  arm().catch(() => {});
})();
