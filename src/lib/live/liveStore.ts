// Live updates, the engine (docs/LIVE_UPDATES.md). Pure: what it needs of the
// browser and Supabase is passed in (liveClient.ts), so
// scripts/verify-live-updates.mjs can drive it.
//
//  - a bell (the area of work only) or the slow poll makes it ask the
//    database what changed since its cursor; the database answers under the
//    person's own sign-in and client allotment;
//  - each subscriber hears only the changes to its tables, client and period,
//    several at once, never while its last refresh is still running;
//  - a hidden tab asks nothing; it asks at once when it is back in view;
//  - this tab's own saves are not news to it (unless a subscriber wants them);
//  - an answer of "too much to list", or a cursor older than half a day,
//    tells every subscriber to read again (reset).

export interface LiveChange {
  id: number;
  at: string;
  table: string;
  client: string | null;
  /** The row's month (MM/YYYY) or financial year, where the table has one. */
  period: string | null;
  /** First name of who changed it; null when not told. */
  by: string | null;
  tab: string | null;
}
export interface LiveAnswer { enabled: boolean; cursor: string | null; reset: boolean; changes: LiveChange[] }
export interface LiveEvent { changes: LiveChange[]; reset: boolean }

export interface LiveInterest {
  tables: readonly string[];
  /** Only this client's changes (a change whose client is not known is heard too). */
  clientId?: string | null;
  /** Only this month (MM/YYYY). */
  period?: string | null;
  /** Only this financial year (2025-26). */
  fy?: string | null;
  /** Hear this tab's own saves too. */
  own?: boolean;
  /** At most one refresh this often, for a screen that is slow to read. */
  minGapMs?: number;
}

export interface LiveDeps {
  ask: (cursor: string | null) => Promise<LiveAnswer>;
  /** Opens the bell; returns the close function. */
  openBell: (onRing: (area: string | null) => void) => () => void;
  areaOf: (table: string) => string | undefined;
  tab: string;
  isHidden: () => boolean;
  /** Calls back when the tab is looked at again; returns the stop function. */
  onReturn: (cb: () => void) => () => void;
  now: () => number;
  random: () => number;
}

export const LIVE = {
  pollMs: 25_000, minAskGapMs: 2_000, jitterMs: 500, settleMs: 250, maxBackoffMs: 300_000,
  staleMs: 12 * 3_600_000, retryMs: 30_000, seenMs: 600_000,
} as const;

const MONTH = /^\d{2}\/\d{4}$/;
const YEAR = /^\d{4}-\d{2,4}$/;
const fyOfMonth = (m: string): string => {
  const [mm, yyyy] = m.split('/').map(Number);
  const y = mm >= 4 ? yyyy : yyyy - 1;
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
};

/** Whether a change matters to a subscriber. What cannot be compared counts as mattering. */
export function matches(c: LiveChange, want: LiveInterest, tab: string): boolean {
  if (!want.tables.includes(c.table)) return false;
  if (!want.own && c.tab !== null && c.tab === tab) return false;
  if (want.clientId && c.client && c.client !== want.clientId) return false;
  if (c.period) {
    const month = MONTH.test(c.period);
    const year = YEAR.test(c.period);
    if (want.period && month && MONTH.test(want.period) && c.period !== want.period) return false;
    if (want.fy && year && c.period.slice(0, 4) !== want.fy.slice(0, 4)) return false;
    if (want.fy && !want.period && month && fyOfMonth(c.period).slice(0, 4) !== want.fy.slice(0, 4)) return false;
    if (want.period && !want.fy && year && MONTH.test(want.period) && fyOfMonth(want.period).slice(0, 4) !== c.period.slice(0, 4)) return false;
  }
  return true;
}

interface Sub {
  want: () => LiveInterest;
  handler: (e: LiveEvent) => unknown;
  pending: LiveChange[];
  reset: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
  lastRun: number;
  gone: boolean;
}

export class LiveStore {
  private subs = new Set<Sub>();
  private cursor: string | null = null;
  private lastOk = 0;
  private lastAsk = -Infinity;
  private asking = false;
  private askAgain = false;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerAt = Infinity;
  private seen = new Map<number, number>();
  private closers: (() => void)[] = [];
  private epoch = 0;
  private enabled = true;

  constructor(private deps: LiveDeps) {}

  /** Starts listening for the signed-in person; returns stop. */
  start(): () => void {
    this.stop();
    const epoch = this.epoch;
    this.closers.push(this.deps.openBell((area) => {
      if (epoch !== this.epoch || !this.enabled) return;
      if (area !== null && !this.wantsArea(area)) return;
      this.schedule(this.deps.random() * LIVE.jitterMs);
    }));
    this.closers.push(this.deps.onReturn(() => {
      if (epoch !== this.epoch) return;
      if (!this.enabled) this.deliver({ enabled: false, cursor: null, reset: true, changes: [] });
      this.schedule(0);
    }));
    this.schedule(0);
    return () => { if (epoch === this.epoch) this.stop(); };
  }

  stop(): void {
    this.epoch += 1;
    this.closers.forEach((c) => c());
    this.closers = [];
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.timerAt = Infinity;
    this.cursor = null;
    this.lastOk = 0;
    this.lastAsk = -Infinity;
    this.asking = false;
    this.askAgain = false;
    this.failures = 0;
    this.enabled = true;
    this.seen.clear();
  }

  subscribe(want: () => LiveInterest, handler: (e: LiveEvent) => unknown): () => void {
    const s: Sub = { want, handler, pending: [], reset: false, timer: null, running: false, lastRun: -Infinity, gone: false };
    this.subs.add(s);
    return () => {
      s.gone = true;
      if (s.timer) clearTimeout(s.timer);
      this.subs.delete(s);
    };
  }

  private wantsArea(area: string): boolean {
    for (const s of this.subs) if (s.want().tables.some((t) => this.deps.areaOf(t) === area)) return true;
    return false;
  }

  /** Asks after waitMs, or sooner when already due sooner; never closer than minAskGapMs to the last ask. */
  private schedule(waitMs: number): void {
    const now = this.deps.now();
    const at = Math.max(now + waitMs, this.lastAsk + LIVE.minAskGapMs);
    if (this.timer && this.timerAt <= at) return;
    if (this.timer) clearTimeout(this.timer);
    this.timerAt = at;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.timerAt = Infinity;
      void this.askNow();
    }, Math.max(0, at - now));
  }

  private async askNow(): Promise<void> {
    if (this.deps.isHidden()) return; // onReturn asks
    if (this.asking) { this.askAgain = true; return; }
    this.asking = true;
    const epoch = this.epoch;
    const now = this.deps.now();
    this.lastAsk = now;
    const stale = this.cursor !== null && now - this.lastOk > LIVE.staleMs;
    try {
      const a = await this.deps.ask(stale ? null : this.cursor);
      if (epoch !== this.epoch) return;
      this.failures = 0;
      this.lastOk = this.deps.now();
      // Switched on again: what happened meanwhile was not recorded.
      const back = !this.enabled && a.enabled;
      this.enabled = a.enabled;
      this.cursor = a.cursor;
      this.deliver(stale || back ? { ...a, reset: true, changes: [] } : a);
    } catch (e) {
      if (epoch !== this.epoch) return;
      this.failures = Math.min(this.failures + 1, 10);
      console.warn('Live updates: could not ask what changed; trying again later', e);
    } finally {
      if (epoch === this.epoch) {
        this.asking = false;
        const again = this.askAgain && this.failures === 0;
        this.askAgain = false;
        this.schedule(again ? 0 : Math.min(LIVE.pollMs * 2 ** this.failures, LIVE.maxBackoffMs));
      }
    }
  }

  private deliver(a: LiveAnswer): void {
    const now = this.deps.now();
    for (const [id, at] of this.seen) if (now - at > LIVE.seenMs) this.seen.delete(id);
    // The cursor may give a change twice, never skip one.
    const fresh = a.changes.filter((c) => !this.seen.has(c.id));
    a.changes.forEach((c) => this.seen.set(c.id, now));
    if (!a.reset && !fresh.length) return;
    for (const s of this.subs) {
      const mine = fresh.filter((c) => matches(c, s.want(), this.deps.tab));
      if (!a.reset && !mine.length) continue;
      s.pending.push(...mine);
      s.reset = s.reset || a.reset;
      this.wake(s, LIVE.settleMs);
    }
  }

  private wake(s: Sub, waitMs: number): void {
    if (s.gone || s.timer || s.running) return;
    const gap = s.want().minGapMs ?? 0;
    const wait = Math.max(waitMs, s.lastRun + gap - this.deps.now());
    s.timer = setTimeout(() => { s.timer = null; void this.run(s); }, wait);
  }

  private async run(s: Sub): Promise<void> {
    if (s.gone) return;
    // The screen may have moved to another client or month meanwhile.
    const want = s.want();
    const e: LiveEvent = { changes: s.pending.filter((c) => matches(c, want, this.deps.tab)), reset: s.reset };
    s.pending = [];
    s.reset = false;
    if (!e.reset && !e.changes.length) return;
    s.running = true;
    s.lastRun = this.deps.now();
    let failed = false;
    try {
      await s.handler(e);
    } catch (err) {
      failed = true;
      console.warn('Live updates: a screen could not refresh; trying again', err);
    }
    s.running = false;
    if (failed) { s.pending.unshift(...e.changes); s.reset = s.reset || e.reset; }
    if (s.pending.length || s.reset) this.wake(s, failed ? LIVE.retryMs : LIVE.settleMs);
  }
}
