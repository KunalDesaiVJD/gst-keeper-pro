// GST Keeper Helper (beta) as the extension: the Windows tray app (helper/ in
// the repository) runs the GST Keeper extension, unchanged, on this PC. When
// this browser has no extension, the page reaches the Helper's local bridge
// (ws://127.0.0.1:47815, only on this PC; the Helper accepts only GST Keeper's
// own addresses) and acts as the page end of appbridge.js: every window
// message the app posts for the extension (__gstkAppReady, __gstkPortalLogin,
// __gstkPairDevice, ...) goes to the Helper, and every answer comes back as
// the same window message the extension would post. No other code changes:
// to the app, the Helper is the extension.
//
// Helper first (Kunal, 14 Dec 2026): once this browser has reached the Helper
// (gstk_helper_seen), it connects at start and, while connected, the app's
// requests go only to the Helper (window.postMessage is wrapped so the Chrome
// extension, if also installed, never hears them). If the Helper is not
// running or drops, requests go to the extension exactly as before. A browser
// that never reached a Helper keeps today's behaviour: it tries the Helper
// only when no extension answers within DETECT_MS, so extension-only users
// see no change and no local-network prompt. Read helper/README.md.
import { toast } from 'sonner';
import { portalAllowed } from '@/lib/device';
import { deskOnlyKindFor, deskOnlyToast, requirePortalDevice } from '@/lib/phone/deskOnly';

// Phone app (19 Dec 2026): portal pulls and pushes never start on a phone.
export { portalAllowed, requirePortalDevice };

const PORTS = [47815, 47816, 47817, 47818, 47819];
const DETECT_MS = 1500;
const RETRY_MS = 30_000;
const SEEN_KEY = 'gstk_helper_seen';
/**
 * Portal operations (sync, pull, login) work only through the Helper.
 * The Chrome extension alone is not enough: its __gstkExtensionReady is
 * suppressed from reaching pages, so their extReady stays false and every
 * dispatch site stays gated. The extension's code is kept (standing rule)
 * but only runs when it is loaded inside the Helper.
 */
const HELPER_REQUIRED = true;
/** Marks the answers this file re-posts, so they are not sent back to the Helper. */
const VIA = '__gstkViaHelper';

export type HelperState = 'idle' | 'connecting' | 'connected' | 'unreachable';
let state: HelperState = 'idle';
let ws: WebSocket | null = null;
let extensionAnswered = false;
let detectTimer: ReturnType<typeof setTimeout> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let buffer: { at: number; data: unknown }[] = [];
let lastHint = 0;
let started = false;
/** The Helper answered on the open socket (its own "ready"), so requests go to it. */
let helperReady = false;
/** When the Helper was last connected — suppresses the toast during brief reconnection gaps (idle wake, update). */
let lastConnectedAt = 0;
const RECONNECT_GRACE_MS = 8_000;
let extensionVersion: string | null = null;
let helperAppVersion: string | null = null;
/** The connected Helper can read Tally on this PC (it says so in its hello). */
let helperTally = false;
export function helperReadsTally(): boolean { return helperTally; }
/** The Helper version we saw before the WebSocket dropped (to detect updates on reconnect). */
let previousHelperVersion: string | null = null;
let rawPost: ((message: unknown, targetOrigin: string, transfer?: Transferable[]) => void) | null = null;
function postRaw(d: unknown) {
  if (rawPost) rawPost(d, window.location.origin); else window.postMessage(d, window.location.origin);
}

export function helperState(): HelperState { return state; }
export function isHelperRequired(): boolean { return HELPER_REQUIRED; }
/** True when portal operations can proceed: Helper connected, or Helper not required. */
export function portalReady(): boolean { return portalAllowed() && (!HELPER_REQUIRED || link.kind === 'helper'); }

/** What links this page to the GST portal: the Helper, the browser extension, or nothing yet. */
export interface PortalLink { kind: 'helper' | 'extension' | 'none'; version: string | null; helperVersion: string | null }
let link: PortalLink = { kind: 'none', version: null, helperVersion: null };
const linkListeners = new Set<() => void>();
function setLink(next: PortalLink) {
  if (next.kind === link.kind && next.version === link.version && next.helperVersion === link.helperVersion) return;
  link = next;
  for (const l of linkListeners) { try { l(); } catch { /* a listener failed */ } }
}
export function portalLink(): PortalLink { return link; }
export function subscribePortalLink(cb: () => void): () => void {
  linkListeners.add(cb);
  return () => { linkListeners.delete(cb); };
}

/** What the Helper last said about its own update (__gstkHelperUpdateStatus). */
export interface HelperUpdateStatus { state: 'checking' | 'downloading' | 'ready' | 'current' | 'failed'; version?: string | null; percent?: number; reason?: string; at: number }
let updateStatusValue: HelperUpdateStatus | null = null;
const updateListeners = new Set<() => void>();
export function helperUpdateStatus(): HelperUpdateStatus | null { return updateStatusValue; }
export function subscribeHelperUpdateStatus(cb: () => void): () => void {
  updateListeners.add(cb);
  return () => { updateListeners.delete(cb); };
}
function setUpdateStatus(next: HelperUpdateStatus) {
  updateStatusValue = next;
  for (const l of updateListeners) { try { l(); } catch { /* a listener failed */ } }
}
/** Ask the connected Helper to download its update and restart into it now (Helper 0.4.16 on). */
export function requestHelperUpdate(): boolean {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  send({ __gstkHelperUpdateNow: true });
  return true;
}

function isGstkMessage(d: unknown): d is Record<string, unknown> {
  return !!d && typeof d === 'object' && !Array.isArray(d) && Object.keys(d as object).some((k) => k.startsWith('__gstk'));
}

/** A request the app makes of the extension (not an answer). */
const ANSWER_KEY = /^__gstk(ExtensionReady|HelperHello|.*(Result|Done|Progress|Started|Alive|Excel|Status))$/;
function isRequest(d: Record<string, unknown>): boolean {
  const k = Object.keys(d).find((x) => x.startsWith('__gstk'));
  return !!k && !ANSWER_KEY.test(k);
}

export function helperSeen(): boolean {
  try { return localStorage.getItem(SEEN_KEY) === '1'; } catch { return false; }
}

function hintUnreachable() {
  // With the extension as the fallback, nothing is lost — unless HELPER_REQUIRED.
  if (!HELPER_REQUIRED && extensionAnswered) return;
  // Only for a browser that has used the Helper before: anyone else simply has no Helper.
  let seen = false;
  try { seen = localStorage.getItem(SEEN_KEY) === '1'; } catch { /* storage off */ }
  if (!seen || Date.now() - lastHint < 60_000) return;
  lastHint = Date.now();
  toast.error('GST Keeper Helper is not reachable on this PC.', {
    id: 'gstk-helper-unreachable',
    description: 'Check that the Helper is running (its icon in the Windows tray). If Chrome asked whether this site may "access other apps and services on this device", allow it: click the icon left of the address, Site settings, Local network access, Allow. Then reload this page.',
    duration: 15_000,
  });
}

function send(data: unknown) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try { ws.send(JSON.stringify(data)); } catch { /* the socket closed meanwhile */ }
  }
}

function connect(i = 0) {
  if ((extensionAnswered && !helperSeen() && !HELPER_REQUIRED) || (ws && ws.readyState <= WebSocket.OPEN)) return;
  if (i >= PORTS.length) {
    state = 'unreachable';
    if (buffer.some((b) => isRequest(b.data as Record<string, unknown>) && !(b.data as Record<string, unknown>).__gstkAppReady)) hintUnreachable();
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => connect(0), HELPER_REQUIRED ? 5_000 : RETRY_MS);
    return;
  }
  state = 'connecting';
  let opened = false;
  let sock: WebSocket;
  try { sock = new WebSocket(`ws://127.0.0.1:${PORTS[i]}`); } catch { connect(i + 1); return; }
  ws = sock;
  sock.onopen = () => {
    opened = true;
    state = 'connected';
    lastConnectedAt = Date.now();
    try { localStorage.setItem(SEEN_KEY, '1'); } catch { /* storage off */ }
    const fresh = buffer.filter((b) => Date.now() - b.at < 60_000);
    buffer = [];
    for (const b of fresh) send(b.data);
    // A fresh "are you there?" so every listener hears the Helper's version.
    send({ __gstkAppReady: true });
  };
  sock.onmessage = (ev) => {
    lastConnectedAt = Date.now();
    let d: unknown;
    try { d = JSON.parse(String(ev.data)); } catch { return; }
    if (!isGstkMessage(d)) return;
    const rec = d as Record<string, unknown>;
    if (rec.__gstkHelperHello) {
      const hello = rec.__gstkHelperHello as Record<string, unknown>;
      const newVer = typeof hello.helperVersion === 'string' ? hello.helperVersion : null;
      if (previousHelperVersion && newVer && previousHelperVersion !== newVer) {
        toast.success(`GST Keeper Helper updated to v${newVer}`, {
          id: 'gstk-helper-updated',
          description: 'Refresh the page for the latest features.',
          duration: 30_000,
          action: { label: 'Refresh now', onClick: () => window.location.reload() },
        });
      }
      if (newVer) previousHelperVersion = newVer;
      helperAppVersion = newVer;
      helperTally = !!hello.tally;
      return;
    }
    if (rec.__gstkHelperUpdateStatus) {
      const st = rec.__gstkHelperUpdateStatus as Record<string, unknown>;
      const ok = ['checking', 'downloading', 'ready', 'current', 'failed'];
      if (ok.includes(String(st.state))) {
        setUpdateStatus({
          state: st.state as HelperUpdateStatus['state'],
          version: typeof st.version === 'string' ? st.version : updateStatusValue?.version ?? null,
          percent: typeof st.percent === 'number' ? st.percent : undefined,
          reason: typeof st.reason === 'string' ? st.reason : undefined,
          at: Date.now(),
        });
      }
      return;
    }
    if (rec.__gstkHelperUpdateReady) {
      const info = rec.__gstkHelperUpdateReady as Record<string, unknown>;
      const ver = typeof info.version === 'string' ? info.version : '';
      toast.info(`Helper update v${ver} downloaded — restarting shortly`, {
        id: 'gstk-helper-update-downloading',
        duration: 10_000,
      });
      return;
    }
    if (rec.__gstkExtensionReady) helperReady = true;
    postRaw({ ...(d as Record<string, unknown>), [VIA]: true });
  };
  sock.onclose = () => {
    if (ws === sock) ws = null;
    if (!opened) { connect(i + 1); return; }
    state = 'unreachable';
    helperReady = false;
    helperAppVersion = null;
    helperTally = false;
    if (link.kind === 'helper') {
      // Back to the extension, if this browser has one: ask it again so the app hears its version.
      setLink(extensionVersion ? { kind: 'extension', version: extensionVersion, helperVersion: null } : { kind: 'none', version: null, helperVersion: null });
      if (extensionAnswered) postRaw({ __gstkAppReady: true });
    }
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => connect(0), 3_000); // the Helper restarted (an update): come back by itself
  };
  sock.onerror = () => { /* onclose follows */ };
}

/**
 * Requests a page may post on a phone without a word: "are you there?",
 * a running pull's status question, pairing. Nothing answers them there.
 */
const PHONE_SILENT = /^__gstk(AppReady|ReturnPullAsk|PairDevice)$/;

/**
 * On a phone the bridge never connects (no Helper there, and no local-network
 * prompt), and this is the one chokepoint for every request a page posts for
 * the extension or the Helper (__gstkPull…, __gstkPushGstr3b, __gstkUploadGstr1,
 * __gstkPortalLogin, …): it is dropped and the standard desktop-only note shown.
 * scripts/verify-phone-portal.mjs keeps every sender going through here.
 */
function installPhoneGuard() {
  rawPost = window.postMessage.bind(window) as typeof rawPost;
  const guarded = function (this: Window, message: unknown, ...rest: unknown[]) {
    if (isGstkMessage(message) && !message[VIA] && isRequest(message)) {
      const key = Object.keys(message).find((k) => k.startsWith('__gstk')) ?? '';
      if (!PHONE_SILENT.test(key)) deskOnlyToast(deskOnlyKindFor(key.replace(/^__gstk/, '')));
      return;
    }
    return (rawPost as (...a: unknown[]) => void)(message, ...rest);
  };
  try { window.postMessage = guarded as typeof window.postMessage; } catch { /* left as it is */ }
}

/** Call once at start. */
export function startHelperBridge() {
  if (started || typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
  started = true;
  if (!portalAllowed()) { installPhoneGuard(); return; }
  // Helper first: while the Helper is connected, the app's requests go only to it.
  rawPost = window.postMessage.bind(window) as typeof rawPost;
  const wrapped = function (this: Window, message: unknown, ...rest: unknown[]) {
    if (helperReady && ws && ws.readyState === WebSocket.OPEN && isGstkMessage(message) && !message[VIA] && isRequest(message)) {
      send(message);
      return;
    }
    if (HELPER_REQUIRED && isGstkMessage(message) && isRequest(message) && !(message as Record<string, unknown>)[VIA]) {
      // Grace period: the Helper was connected recently (idle wake, update restart) — buffer the request
      // and let the reconnection loop deliver it, instead of showing the toast immediately.
      if (lastConnectedAt && Date.now() - lastConnectedAt < RECONNECT_GRACE_MS) {
        buffer.push({ at: Date.now(), data: message });
        if (buffer.length > 200) buffer.shift();
        if (state !== 'connecting') connect(0);
        return;
      }
      toast.error('GST Keeper Helper is not connected. Start it or install it to use the portal.', {
        id: 'gstk-helper-required',
        duration: 10_000,
      });
      return;
    }
    return (rawPost as (...a: unknown[]) => void)(message, ...rest);
  };
  try { window.postMessage = wrapped as typeof window.postMessage; } catch { /* left as it is: extension-first */ }
  if (helperSeen() || HELPER_REQUIRED) connect(0);
  // Who answered "are you there?": the extension itself, or the Helper (re-posted here, marked).
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.source !== window) return;
    const d = e.data as Record<string, unknown> | null;
    if (!d || typeof d !== 'object' || !d.__gstkExtensionReady) return;
    const version = typeof d.version === 'string' ? d.version : null;
    if (!d[VIA]) {
      extensionVersion = version;
      if (HELPER_REQUIRED) {
        // The extension answered directly (not via Helper). Merge the second
        // listener's bookkeeping here and suppress the event from reaching
        // pages: their extReady stays false, so every portal dispatch site
        // stays gated. The badge still shows "Extension connected" so the
        // user knows what is happening.
        extensionAnswered = true;
        if (detectTimer) { clearTimeout(detectTimer); detectTimer = null; }
        if (!helperSeen()) {
          buffer = [];
          if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
          if (ws) { try { ws.close(); } catch { /* ignore */ } ws = null; }
          state = 'idle';
          // Helper mandatory but never seen: start looking for it now
          if (HELPER_REQUIRED) connect(0);
        } else if (!helperReady) {
          buffer = [];
        }
        e.stopImmediatePropagation();
        if (!helperReady) setLink({ kind: 'extension', version, helperVersion: null });
        return;
      }
    }
    // Both present: the Helper is shown (it is the one used) while it is connected.
    if (!d[VIA] && helperReady) return;
    setLink({ kind: d[VIA] ? 'helper' : 'extension', version, helperVersion: d[VIA] ? helperAppVersion : null });
  });
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.source !== window) return;
    const d = e.data as unknown;
    if (!isGstkMessage(d) || d[VIA]) return;
    // The real extension answered. A browser that has used the Helper keeps
    // the Helper first (the extension is the fallback); any other browser
    // keeps the extension and never tries the Helper.
    if (d.__gstkExtensionReady) {
      extensionAnswered = true;
      if (detectTimer) { clearTimeout(detectTimer); detectTimer = null; }
      if (!helperSeen()) {
        buffer = [];
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        if (ws) { try { ws.close(); } catch { /* ignore */ } ws = null; }
        state = 'idle';
      } else if (!helperReady) {
        buffer = []; // the extension heard them; never send them twice
      }
      return;
    }
    if (!isRequest(d)) return;
    // Posted to the window: the extension (if any) has it. Hold it for the Helper only when there is no extension.
    if (extensionAnswered) return;
    if (ws && ws.readyState === WebSocket.OPEN) { send(d); return; }
    buffer.push({ at: Date.now(), data: d });
    if (buffer.length > 200) buffer.shift();
    if (state === 'unreachable' && !d.__gstkAppReady) { hintUnreachable(); connect(0); return; }
    if (state === 'idle' && !detectTimer) {
      detectTimer = setTimeout(() => { detectTimer = null; if (!extensionAnswered) connect(0); }, DETECT_MS);
    }
  });
}
