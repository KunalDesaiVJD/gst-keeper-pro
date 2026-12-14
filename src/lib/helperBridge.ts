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
// It stays quiet unless a page asks for the extension (__gstkAppReady) and no
// extension answers within DETECT_MS; with the extension installed it never
// connects. Read helper/README.md.
import { toast } from 'sonner';

const PORTS = [47815, 47816, 47817, 47818, 47819];
const DETECT_MS = 1500;
const RETRY_MS = 30_000;
const SEEN_KEY = 'gstk_helper_seen';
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

export function helperState(): HelperState { return state; }

/** What links this page to the GST portal: the Helper, the browser extension, or nothing yet. */
export interface PortalLink { kind: 'helper' | 'extension' | 'none'; version: string | null }
let link: PortalLink = { kind: 'none', version: null };
const linkListeners = new Set<() => void>();
function setLink(next: PortalLink) {
  if (next.kind === link.kind && next.version === link.version) return;
  link = next;
  for (const l of linkListeners) { try { l(); } catch { /* a listener failed */ } }
}
export function portalLink(): PortalLink { return link; }
export function subscribePortalLink(cb: () => void): () => void {
  linkListeners.add(cb);
  return () => { linkListeners.delete(cb); };
}

function isGstkMessage(d: unknown): d is Record<string, unknown> {
  return !!d && typeof d === 'object' && !Array.isArray(d) && Object.keys(d as object).some((k) => k.startsWith('__gstk'));
}

/** A request the app makes of the extension (not an answer). */
const ANSWER_KEY = /^__gstk(ExtensionReady|HelperHello|.*(Result|Done|Progress|Started|Alive|Excel))$/;
function isRequest(d: Record<string, unknown>): boolean {
  const k = Object.keys(d).find((x) => x.startsWith('__gstk'));
  return !!k && !ANSWER_KEY.test(k);
}

function hintUnreachable() {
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
  if (extensionAnswered || (ws && ws.readyState <= WebSocket.OPEN)) return;
  if (i >= PORTS.length) {
    state = 'unreachable';
    if (buffer.some((b) => isRequest(b.data as Record<string, unknown>) && !(b.data as Record<string, unknown>).__gstkAppReady)) hintUnreachable();
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => connect(0), RETRY_MS);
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
    try { localStorage.setItem(SEEN_KEY, '1'); } catch { /* storage off */ }
    const fresh = buffer.filter((b) => Date.now() - b.at < 60_000);
    buffer = [];
    for (const b of fresh) send(b.data);
    // A fresh "are you there?" so every listener hears the Helper's version.
    send({ __gstkAppReady: true });
  };
  sock.onmessage = (ev) => {
    let d: unknown;
    try { d = JSON.parse(String(ev.data)); } catch { return; }
    if (!isGstkMessage(d) || (d as Record<string, unknown>).__gstkHelperHello) return;
    window.postMessage({ ...(d as Record<string, unknown>), [VIA]: true }, window.location.origin);
  };
  sock.onclose = () => {
    if (ws === sock) ws = null;
    if (!opened) { connect(i + 1); return; }
    state = 'unreachable';
    if (link.kind === 'helper') setLink({ kind: 'none', version: null });
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => connect(0), 3_000); // the Helper restarted (an update): come back by itself
  };
  sock.onerror = () => { /* onclose follows */ };
}

/** Call once at start. */
export function startHelperBridge() {
  if (started || typeof window === 'undefined' || typeof WebSocket === 'undefined') return;
  started = true;
  // Who answered "are you there?": the extension itself, or the Helper (re-posted here, marked).
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.source !== window) return;
    const d = e.data as Record<string, unknown> | null;
    if (!d || typeof d !== 'object' || !d.__gstkExtensionReady) return;
    const version = typeof d.version === 'string' ? d.version : null;
    setLink({ kind: d[VIA] ? 'helper' : 'extension', version });
  });
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.source !== window) return;
    const d = e.data as unknown;
    if (!isGstkMessage(d) || d[VIA]) return;
    // The real extension answered: it wins, and the Helper link closes.
    if (d.__gstkExtensionReady) {
      extensionAnswered = true;
      buffer = [];
      if (detectTimer) { clearTimeout(detectTimer); detectTimer = null; }
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
      if (ws) { try { ws.close(); } catch { /* ignore */ } ws = null; }
      state = 'idle';
      return;
    }
    if (extensionAnswered || !isRequest(d)) return;
    if (ws && ws.readyState === WebSocket.OPEN) { send(d); return; }
    buffer.push({ at: Date.now(), data: d });
    if (buffer.length > 200) buffer.shift();
    if (state === 'unreachable' && !d.__gstkAppReady) { hintUnreachable(); connect(0); return; }
    if (state === 'idle' && !detectTimer) {
      detectTimer = setTimeout(() => { detectTimer = null; if (!extensionAnswered) connect(0); }, DETECT_MS);
    }
  });
}
