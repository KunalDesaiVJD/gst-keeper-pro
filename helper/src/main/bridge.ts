/* eslint-disable @typescript-eslint/no-explicit-any -- the app's window messages are untyped */
// The local bridge: GST Keeper, open in the person's own Chrome (no extension
// there), talks to the extension inside the Helper.
//
//   GST Keeper page (src/lib/helperBridge.ts)
//     ⇅ WebSocket ws://127.0.0.1:47815 (only this PC; only GST Keeper's own addresses)
//   Helper main process (this file)
//     ⇅ IPC
//   hidden relay window at GST Keeper's address, served by the Helper itself,
//   where the extension's own appbridge.js runs unchanged (preload/tab.ts)
//
// Every window message GST Keeper posts (__gstkAppReady, __gstkPortalLogin,
// __gstkPairDevice, ...) is re-posted in the relay window; every message
// appbridge.js posts back (__gstkExtensionReady, ...Result, ...Done) is sent to
// the page, which re-posts it in its own window. The app's code is unchanged:
// to it, the Helper is the extension. One relay window per GST Keeper tab, as
// Chrome has one appbridge per tab.
import { app, ipcMain, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import log from 'electron-log/main';
import http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { ExtHost } from './extHost';
import { TallyDesk } from './tallyDesk';

export const BRIDGE_PORTS = [47815, 47816, 47817, 47818, 47819];
export const RELAY_PARTITION = 'gstk-relay';
export const RELAY_PATH = '/__gstk_helper_relay';
/** GST Keeper run locally (npm run dev) may use the Helper too. */
const DEV_ORIGINS = ['http://localhost:8080', 'http://127.0.0.1:8080'];
const MAX_CONNECTIONS = 12;

interface Conn { ws: WebSocket; origin: string; relayId: number | null; ready: boolean; queue: any[] }

function splitList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  return String(v || '').split(',').map((x) => x.trim()).filter(Boolean);
}

/** The extra addresses (see allowedOrigins), read each time so a changed file counts at once. */
export function extraOrigins(): string[] {
  const out: string[] = [];
  out.push(...splitList(process.env.GSTK_HELPER_EXTRA_ORIGINS));
  try {
    const info = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'build-info.json'), 'utf8'));
    out.push(...splitList(info.extraOrigins));
  } catch { /* no build info */ }
  try {
    out.push(...splitList(JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'allowed-origins.json'), 'utf8'))));
  } catch { /* no file */ }
  // Only https addresses, or http on this PC; never a bare *.
  return out.map((o) => o.replace(/\/+$/, '')).filter((o) => /^https:\/\/[^/]+$/i.test(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(o))
    .filter((o) => !/^https:\/\/\*?$/i.test(o) && !/^https:\/\/\*\./.test(o));
}

/** An allowed address, exact or with * standing for part of one host label. */
export function originMatches(pattern: string, origin: string): boolean {
  if (!pattern.includes('*')) return pattern === origin;
  const re = new RegExp('^' + pattern.split('*').map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[a-z0-9-]*') + '$', 'i');
  return re.test(origin);
}

export class LocalBridge {
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private conns = new Set<Conn>();
  port: number | null = null;
  error: string | null = null;
  /** Tally on this PC, read only (tallyDesk.ts). */
  readonly tally: TallyDesk;
  /** GST Keeper tabs connected now. */
  get connected() { return this.conns.size; }

  constructor(private ext: ExtHost, private onChange?: () => void) { this.tally = new TallyDesk(ext); }

  /**
   * GST Keeper's own addresses (the extension's config.js APP_ORIGINS), GST Keeper run
   * locally, and any extra addresses: set when the Helper was built (HELPER_EXTRA_ORIGINS,
   * e.g. the firm's Vercel preview addresses, in dist/build-info.json), in the Helper's data
   * folder (allowed-origins.json: ["https://…"]) or, for tests, GSTK_HELPER_EXTRA_ORIGINS.
   * An extra address may hold one or more * (letters, digits and dashes of one host label).
   */
  allowedOrigins(): string[] {
    return [...new Set([...this.ext.appOrigins, ...DEV_ORIGINS, ...extraOrigins()])];
  }

  originAllowed(origin: string): boolean {
    if (!origin) return false;
    return this.allowedOrigins().some((o) => originMatches(o, origin));
  }

  async start() {
    this.serveRelayPage();
    this.wireIpc();
    for (const port of BRIDGE_PORTS) {
      try {
        await this.listen(port);
        this.port = port;
        this.error = null;
        log.info(`local bridge listening on 127.0.0.1:${port} for ${this.allowedOrigins().join(', ')}`);
        return;
      } catch (e) {
        log.warn(`local bridge: port ${port} busy (${(e as Error).message})`);
      }
    }
    this.error = `ports ${BRIDGE_PORTS[0]}–${BRIDGE_PORTS[BRIDGE_PORTS.length - 1]} are all in use`;
    log.error('local bridge not started: ' + this.error);
  }

  private listen(port: number) {
    return new Promise<void>((resolve, reject) => {
      const server = http.createServer((req, res) => {
        // A plain GET answers who is here (for a person checking it in a browser); nothing else.
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end(`GST Keeper Helper — extension ${this.ext.version}\n`);
        void req;
      });
      const wss = new WebSocketServer({
        server,
        maxPayload: 256 * 1024 * 1024,
        verifyClient: (info: { origin: string; req: http.IncomingMessage }, cb: (ok: boolean, code?: number, msg?: string) => void) => {
          const origin = String(info.origin || info.req.headers.origin || '');
          if (!this.originAllowed(origin)) {
            log.warn('local bridge: refused a connection from ' + (origin || '(no origin)'));
            cb(false, 403, 'Only GST Keeper may use the Helper');
            return;
          }
          if (this.conns.size >= MAX_CONNECTIONS) { cb(false, 503, 'Too many GST Keeper tabs'); return; }
          cb(true);
        },
      });
      wss.on('connection', (ws, req) => this.onConnection(ws, String(req.headers.origin || '')));
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', reject);
        server.on('error', (e) => log.error('local bridge:', e));
        this.server = server;
        this.wss = wss;
        resolve();
      });
    });
  }

  private relayUrl() {
    const origin = this.ext.appOrigins[0];
    return origin ? origin + RELAY_PATH : null;
  }

  /** The relay page lives at GST Keeper's own address, in a session of its own, served by the Helper (never fetched). */
  private serveRelayPage() {
    const ses = session.fromPartition(RELAY_PARTITION);
    ses.protocol.handle('https', (req) => {
      const u = new URL(req.url);
      if (this.ext.appOrigins.includes(u.origin) && u.pathname === RELAY_PATH) {
        return new Response('<!doctype html><meta charset="utf-8"><title>GST Keeper (Helper relay)</title><body></body>',
          { headers: { 'content-type': 'text/html; charset=utf-8' } });
      }
      return new Response('', { status: 404 });
    });
    ses.protocol.handle('http', () => new Response('', { status: 404 }));
  }

  private wireIpc() {
    ipcMain.on('relay:ready', (e) => {
      const c = [...this.conns].find((x) => x.relayId === e.sender.id);
      if (!c) return;
      c.ready = true;
      for (const m of c.queue.splice(0)) this.toRelay(c, m);
    });
    ipcMain.on('relay:out', (e, data: any) => {
      const c = [...this.conns].find((x) => x.relayId === e.sender.id);
      if (!c || c.ws.readyState !== WebSocket.OPEN) return;
      try { c.ws.send(JSON.stringify(data)); } catch (err) { log.warn('local bridge send:', (err as Error).message); }
    });
  }

  private toRelay(c: Conn, data: any) {
    const t = c.relayId != null ? this.ext.tabs.get(c.relayId) : null;
    if (!t || t.wc.isDestroyed()) return;
    t.wc.send('relay:in', { ...data, __gstkHelperIn: true });
  }

  private onConnection(ws: WebSocket, origin: string) {
    const url = this.relayUrl();
    const c: Conn = { ws, origin, relayId: null, ready: false, queue: [] };
    this.conns.add(c);
    log.info(`local bridge: GST Keeper connected from ${origin} (${this.conns.size} open)`);
    if (url) {
      const win = this.ext.openTab(url, { show: false, partition: RELAY_PARTITION, relay: true });
      c.relayId = win.webContents.id;
      win.on('closed', () => { if (ws.readyState === WebSocket.OPEN) ws.close(1011, 'relay closed'); });
    }
    try {
      ws.send(JSON.stringify({ __gstkHelperHello: { helperVersion: app.getVersion(), extVersion: this.ext.version, relay: !!url, tally: 1 } }));
    } catch { /* closed already */ }
    ws.on('message', (raw) => {
      let data: any;
      try { data = JSON.parse(String(raw)); } catch { return; }
      if (!data || typeof data !== 'object' || Array.isArray(data)) return;
      const key = Object.keys(data).find((k) => k.startsWith('__gstk'));
      if (!key || key === '__gstkHelperIn') return;
      // Controls for the Helper itself, never relayed to the extension.
      if (key === '__gstkHelperUpdateNow') { this.onUpdateNow?.(); return; }
      if (this.tally.handle(ws, key, data, (m) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); })) return;
      if (!c.ready) { if (c.queue.length < 200) c.queue.push(data); return; }
      this.toRelay(c, data);
    });
    ws.on('close', () => {
      this.conns.delete(c);
      this.tally.left(ws);
      const t = c.relayId != null ? this.ext.tabs.get(c.relayId) : null;
      if (t && !t.win.isDestroyed()) t.win.destroy();
      log.info(`local bridge: GST Keeper tab left (${this.conns.size} open)`);
      this.onChange?.();
    });
    ws.on('error', (e) => log.warn('local bridge socket:', e.message));
    this.onChange?.();
  }

  /** GST Keeper asked the Helper to update now (its update prompt's Update now button). */
  onUpdateNow?: () => void;

  /** Send a message to every connected GST Keeper tab (update notifications, etc.). */
  broadcast(data: Record<string, unknown>) {
    const msg = JSON.stringify(data);
    for (const c of this.conns) {
      if (c.ws.readyState === WebSocket.OPEN) {
        try { c.ws.send(msg); } catch { /* closed meanwhile */ }
      }
    }
  }

  stop() {
    for (const c of this.conns) { try { c.ws.close(); } catch { /* ignore */ } }
    try { this.wss?.close(); } catch { /* ignore */ }
    try { this.server?.close(); } catch { /* ignore */ }
  }
}
