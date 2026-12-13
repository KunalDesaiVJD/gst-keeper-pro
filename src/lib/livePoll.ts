// Polling that stands in for Supabase Realtime.
//
// Since 20261216100000_trusted_identity.sql a row is readable only when the
// request carries x-gst-session (src/lib/changeLogHeaders.ts). Realtime's
// postgres_changes checks RLS without the request's headers, so its events
// no longer arrive. Each screen keeps its realtime subscription (harmless,
// and live again should a later change restore it) and also polls here:
//  - every intervalMs while the tab is visible; nothing while it is hidden;
//  - at once when the tab comes back into view or the window regains focus;
//  - never two runs of one poller at a time;
//  - after a run that throws (or rejects), the next waits twice as long, up
//    to maxBackoffMs; a run that succeeds returns to intervalMs.
// It does not run on start: the screen has just loaded its data itself.

import { useEffect, useRef } from 'react';

/** Intervals by kind of screen. */
export const LIVE_POLL = {
  chat: 5_000,
  list: 30_000,
  working: 20_000,
} as const;

export interface LivePollOptions {
  /** The longest wait after failures (default 5 minutes). */
  maxBackoffMs?: number;
}

const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/**
 * Calls fn every intervalMs while the tab is visible (see above). Returns
 * the stop function (call it in the effect's cleanup).
 */
export function startLivePoll(
  fn: () => unknown,
  intervalMs: number,
  opts: LivePollOptions = {},
): () => void {
  const maxBackoff = Math.max(intervalMs, opts.maxBackoffMs ?? 300_000);
  let stopped = false;
  let running = false;
  let failures = 0;
  let lastStart = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const delay = () => Math.min(intervalMs * 2 ** failures, maxBackoff);

  const schedule = () => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(tick, delay());
  };

  const run = async () => {
    if (stopped || running || isHidden()) return;
    running = true;
    lastStart = Date.now();
    try {
      await fn();
      failures = 0;
    } catch (err) {
      failures = Math.min(failures + 1, 16);
      console.warn('Live poll failed; backing off', err);
    } finally {
      running = false;
    }
  };

  async function tick() {
    timer = null;
    await run();
    schedule();
  }

  // Back in view (or focus): read at once, unless a read has just started.
  const onReturn = () => {
    if (stopped || isHidden()) return;
    if (running || Date.now() - lastStart < 1_000) return;
    if (timer) clearTimeout(timer);
    timer = null;
    void tick();
  };

  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onReturn);
  if (typeof window !== 'undefined') window.addEventListener('focus', onReturn);
  schedule();

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    timer = null;
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onReturn);
    if (typeof window !== 'undefined') window.removeEventListener('focus', onReturn);
  };
}

/**
 * The hook form: polls the latest fn (no restart when fn changes) every
 * intervalMs while enabled.
 */
export function useLivePoll(fn: () => unknown, intervalMs: number, enabled = true, opts: LivePollOptions = {}): void {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const maxBackoffMs = opts.maxBackoffMs;
  useEffect(() => {
    if (!enabled) return;
    return startLivePoll(() => fnRef.current(), intervalMs, { maxBackoffMs });
  }, [intervalMs, enabled, maxBackoffMs]);
}
