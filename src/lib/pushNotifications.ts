// Phone notifications (Web Push; the phone app Phase 6, 19 Dec 2026; Edge
// Function push-notify, migration 20261220060000; docs/LOGIN_SECURITY.md §12).
//
// The service worker (vite-plugin-pwa's, which imports public/push-sw.js)
// shows each notification and opens its link when tapped. The browser's
// subscription is kept server-side per person (push_subscriptions); a pg_cron
// job every 15 minutes sends: notices assigned to the person due within 2
// days or overdue, approvals waiting on them, annual return workings returned
// to them, each item once a day. On iPhone it works only for the app added to
// the Home Screen (iOS 16.4 or later).
import { sessionHeaders } from '@/lib/changeLogHeaders';
import { isStandalone } from '@/lib/device';

const ENV = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};
const FN_URL = `${ENV.VITE_SUPABASE_URL ?? ''}/functions/v1/push-notify`;
const ANON = ENV.VITE_SUPABASE_PUBLISHABLE_KEY ?? '';

export type PushState =
  | 'unsupported'      // this browser has no Web Push
  | 'needs-install'    // iPhone / iPad in Safari: add to Home Screen first
  | 'old-ios'          // iOS before 16.4
  | 'not-configured'   // the firm has no VAPID keys yet
  | 'no-worker'        // the app's service worker is not running (development, or blocked)
  | 'denied'           // the person blocked notifications for the app
  | 'off'
  | 'on';

async function call<T>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(FN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: `Bearer ${ANON}`, ...sessionHeaders() },
      body: JSON.stringify({ action, ...body }),
    });
  } catch {
    throw new Error('The notification service could not be reached. Check the internet connection.');
  }
  let json: Record<string, unknown> = {};
  try { json = await res.json(); } catch { /* empty */ }
  if (!res.ok) throw new Error(typeof json.error === 'string' ? json.error : 'Notifications failed. Try again.');
  return json as T;
}

const ua = () => (typeof navigator === 'undefined' ? '' : navigator.userAgent);
const isIos = () => /iPhone|iPad|iPod/.test(ua()) || (/Macintosh/.test(ua()) && (navigator.maxTouchPoints ?? 0) > 1);
function iosVersion(): number | null {
  const m = ua().match(/OS (\d+)_(\d+)/);
  return m ? Number(m[1]) + Number(m[2]) / 100 : null;
}

function base64UrlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const b = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b + '='.repeat((4 - (b.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The app's service worker registration, or null (within 4 s). */
async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  const found = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  if (found?.active) return found;
  return Promise.race([
    navigator.serviceWorker.ready.catch(() => null),
    new Promise<null>((r) => window.setTimeout(() => r(null), 4000)),
  ]);
}

let keyCache: Promise<{ enabled: boolean; publicKey?: string }> | null = null;
/** Whether the firm has notifications set up (VAPID keys), and its public key. */
export function pushConfig(): Promise<{ enabled: boolean; publicKey?: string }> {
  if (!keyCache) keyCache = call<{ enabled: boolean; publicKey?: string }>('public_key').catch((e) => { keyCache = null; throw e; });
  return keyCache;
}

/** Where this device stands: can it get notifications, and are they on? */
export async function pushState(): Promise<PushState> {
  if (typeof window === 'undefined') return 'unsupported';
  if (isIos()) {
    const v = iosVersion();
    if (v !== null && v < 16.4) return 'old-ios';
    if (!isStandalone()) return 'needs-install';
  }
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return 'unsupported';
  const cfg = await pushConfig();
  if (!cfg.enabled) return 'not-configured';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await registration();
  if (!reg) return 'no-worker';
  const sub = await reg.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

/** Turns notifications on for this device (asks the browser's permission first). */
export async function enablePush(): Promise<PushState> {
  const cfg = await pushConfig();
  if (!cfg.enabled || !cfg.publicKey) return 'not-configured';
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return perm === 'denied' ? 'denied' : 'off';
  const reg = await registration();
  if (!reg) return 'no-worker';
  let sub = await reg.pushManager.getSubscription();
  const key = base64UrlToBytes(cfg.publicKey);
  // A subscription made with another key (keys changed) is replaced.
  const old = sub?.options?.applicationServerKey;
  if (sub && old && new Uint8Array(old).join(',') !== key.join(',')) {
    await sub.unsubscribe().catch(() => undefined);
    sub = null;
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await call('subscribe', { subscription: sub.toJSON() });
  return 'on';
}

/** Turns notifications off for this device. */
export async function disablePush(): Promise<PushState> {
  // No waiting for a worker that is not there (sign-out calls this).
  const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration().catch(() => undefined) : undefined;
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (sub) {
    await call('unsubscribe', { endpoint: sub.endpoint }).catch(() => undefined);
    await sub.unsubscribe().catch(() => undefined);
  }
  return 'off';
}

/** Sends one test notification to every device of the person that has them on. */
export const sendTestPush = () => call<{ sent: number }>('test');
