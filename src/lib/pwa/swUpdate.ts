// The service worker and a new build (PWA, 19 Dec 2026).
//
// The app is installable, and its service worker (vite-plugin-pwa, Workbox,
// registerType 'prompt') keeps the build a tab started with, page files
// included, until the person taps Reload on "New version ready" (UpdatePrompt).
// That is what stops the old "white screen after a deploy": the old /assets/*
// files are gone from the server, but the worker still holds them.
//
// Two places reload by themselves, as before the worker: a page file that
// cannot load (chunkReload.ts) and a page change after a newer build was seen
// (MainLayout, buildVersion.ts). Both come here: a plain reload would only
// bring the old build back from the worker, so a waiting worker is told to
// take over first, and the page reloads once it has.

/** True when a service worker controls this page. */
export function swControlled(): boolean {
  return typeof navigator !== 'undefined' && 'serviceWorker' in navigator && !!navigator.serviceWorker.controller;
}

async function waitingWorker(timeoutMs: number): Promise<ServiceWorker | null> {
  if (!('serviceWorker' in navigator)) return null;
  const reg = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  if (!reg) return null;
  if (reg.waiting) return reg.waiting;
  try { await reg.update(); } catch { /* offline: no newer worker to find */ }
  if (reg.waiting) return reg.waiting;
  const installing = reg.installing;
  if (!installing) return null;
  return new Promise((resolve) => {
    const t = window.setTimeout(() => resolve(reg.waiting ?? null), timeoutMs);
    installing.addEventListener('statechange', () => {
      if (installing.state === 'installed') { window.clearTimeout(t); resolve(reg.waiting ?? installing); }
      if (installing.state === 'redundant') { window.clearTimeout(t); resolve(null); }
    });
  });
}

let reloading = false;

/**
 * Loads the newest build: a waiting worker takes over and the page reloads.
 * With no worker it is a plain reload. With a worker but nothing newer found
 * it does nothing and returns false (a reload would bring the same build back);
 * the "New version ready" prompt comes once the newer worker is installed.
 */
export async function reloadToNewBuild(): Promise<boolean> {
  if (reloading) return true;
  if (!swControlled()) { reloading = true; window.location.reload(); return true; }
  const waiting = await waitingWorker(15_000);
  if (!waiting) return false;
  reloading = true;
  navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
  waiting.postMessage({ type: 'SKIP_WAITING' });
  // The worker did not take over (an old browser): reload anyway.
  window.setTimeout(() => window.location.reload(), 4_000);
  return true;
}
