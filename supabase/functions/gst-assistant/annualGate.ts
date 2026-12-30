// The one gate every GSTR-9 / 9C AI call goes through (Kunal, 30 Dec 2026; docs/GSTR9_9C_WORKINGS.md §54).
//
// - A call names what started it: a person's button, or Mark prepared. Anything else is refused, so no screen can ask
//   by opening, refreshing or typing.
// - The answer is kept under a fingerprint of what was asked. Asked again with nothing changed, the kept answer is given
//   and Claude is not called; only `again` (the person pressed Prepare again) asks afresh.
// - Two people pressing together make one call: the first holds a claim, the other waits for that answer.
//
// Kept in annual_return_ai_tables, one row per client, year and key; a claim is a row beside it (`<key>#asking`).
// Pure but for the store it is given, so scripts/verify-annual-ai-gate.mjs runs it on Node.

export const TRIGGERS = ['button', 'prepared'] as const;
export type Trigger = (typeof TRIGGERS)[number];

export interface Kept<T> { digest: string; answer: T; by: string | null; at: string }
export interface AnnualStore {
  read(key: string): Promise<Kept<unknown> | null>;
  keep(key: string, row: Kept<unknown>): Promise<void>;
  /** Takes the claim, or false when somebody holds it. */
  claim(key: string, digest: string, at: string): Promise<boolean>;
  /** Drops the claim taken at `at` (nobody else's). */
  release(key: string, at: string): Promise<void>;
}
export interface AnnualAsk { key: string; digest: string; again: boolean; by: string }
export type AnnualAnswer<T> = { value: T; by: string | null; at: string; kept: boolean } | { error: string };

/** A claim older than this was left by a request that died. */
export const CLAIM_MS = 170_000;
const WAIT_MS = 120_000;
const LOOK_MS = 2_000;
export const claimKey = (key: string) => `${key}#asking`;

/** What the app must say about a call: who pressed what. Null = refuse. */
export function triggerOf(body: Record<string, unknown>): { trigger: Trigger; again: boolean } | null {
  const t = body.trigger as Trigger;
  if (!TRIGGERS.includes(t)) return null;
  // Mark prepared never asks afresh for an unchanged case.
  return { trigger: t, again: t === 'button' && body.again === true };
}
export const OLD_PAGE = 'This page is from before the last update. Reload it, then press the button again.';

export async function sha256(text: string): Promise<string> {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export async function askOnce<T>(
  store: AnnualStore,
  ask: AnnualAsk,
  run: () => Promise<{ value: T } | { error: string }>,
  clock: { now: () => number; sleep: (ms: number) => Promise<unknown> } = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) },
): Promise<AnnualAnswer<T>> {
  const start = clock.now();
  const fits = (k: Kept<unknown> | null, sinceStart: boolean) =>
    !!k && k.digest === ask.digest && (!sinceStart || Date.parse(k.at) >= start);
  const give = (k: Kept<unknown>): AnnualAnswer<T> => ({ value: k.answer as T, by: k.by, at: k.at, kept: true });

  const first = await store.read(ask.key);
  if (first && !ask.again && fits(first, false)) return give(first);

  let mine = '';
  for (;;) {
    mine = new Date(clock.now()).toISOString();
    if (await store.claim(ask.key, ask.digest, mine)) break;
    if (clock.now() - start >= WAIT_MS) return { error: 'someone else asked a moment ago and it is still being prepared. It shows here when it is ready.' };
    await clock.sleep(LOOK_MS);
  }
  try {
    // The one who held the claim may have just answered the same question.
    const now = await store.read(ask.key);
    if (now && fits(now, ask.again)) return give(now);
    const r = await run();
    if ('error' in r) return r;
    const row = { digest: ask.digest, answer: r.value, by: ask.by, at: new Date(clock.now()).toISOString() };
    await store.keep(ask.key, row);
    return { value: r.value, by: row.by, at: row.at, kept: false };
  } finally {
    await store.release(ask.key, mine);
  }
}
