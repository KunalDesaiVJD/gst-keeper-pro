// The database, through the same PostgREST door and publishable key the app
// and the extension use. Every call has a timeout; network errors are retried
// a few times with backoff.
import type { AgentConfig } from './config.js';

export class DbError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export interface Db {
  rpc<T = unknown>(fn: string, args?: Record<string, unknown>): Promise<T>;
  get<T = unknown>(pathAndQuery: string): Promise<T>;
  post(table: string, rows: unknown): Promise<void>;
}

export function makeDb(cfg: Pick<AgentConfig, 'supabaseUrl' | 'anonKey'> & { deviceKey?: string | null }, fetchImpl: typeof fetch = fetch): Db {
  const base = cfg.supabaseUrl + '/rest/v1/';
  // x-gst-source: the database's change log (gst_change_log, migration
  // 20261021150000) records what this agent writes as the office agent.
  // x-gst-device: this agent's device key (AGENT_DEVICE_KEY), which the
  // database takes as the staff member who paired it; none without one.
  const headers: Record<string, string> = {
    apikey: cfg.anonKey, Authorization: 'Bearer ' + cfg.anonKey, 'Content-Type': 'application/json',
    'x-gst-source': 'agent',
    ...(cfg.deviceKey ? { 'x-gst-device': cfg.deviceKey } : {}),
  };

  async function call(method: string, url: string, body?: unknown, prefer?: string): Promise<unknown> {
    let last: unknown;
    for (let attempt = 0; attempt < 4; attempt++) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 30_000);
      try {
        const r = await fetchImpl(url, {
          method, signal: ctl.signal,
          headers: { ...headers, 'x-gst-request': 'agent ' + Math.random().toString(16).slice(2, 10), ...(prefer ? { Prefer: prefer } : {}) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await r.text();
        if (!r.ok) {
          const err = new DbError(
            (r.status === 401 || r.status === 403) && !cfg.deviceKey
              ? `${method} ${url.slice(base.length).split('?')[0]} -> ${r.status}: the database refused the agent, which has no device key. Set AGENT_DEVICE_KEY in agent/.env (README.md, "Device key").`
              : `${method} ${url.slice(base.length).split('?')[0]} -> ${r.status} ${text.slice(0, 300)}`,
            r.status);
          if (r.status >= 500 && attempt < 3) { last = err; await sleep(1000 * 2 ** attempt); continue; }
          throw err;
        }
        return text ? JSON.parse(text) : null;
      } catch (e) {
        if (e instanceof DbError) throw e;
        last = e;
        if (attempt < 3) await sleep(1000 * 2 ** attempt);
      } finally {
        clearTimeout(timer);
      }
    }
    throw last instanceof Error ? last : new Error(String(last));
  }

  return {
    rpc: <T>(fn: string, args: Record<string, unknown> = {}) => call('POST', base + 'rpc/' + fn, args) as Promise<T>,
    get: <T>(q: string) => call('GET', base + q) as Promise<T>,
    post: async (table: string, rows: unknown) => { await call('POST', base + table, rows, 'return=minimal'); },
  };
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
