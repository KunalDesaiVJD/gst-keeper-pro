// A screen that loads itself through many setState calls, spread over several
// reads, refreshing quietly (docs/LIVE_UPDATES.md). holdSetters gives the
// load its own copies of the setters:
//  - an ordinary load applies each at once, but only while it is still the
//    latest load (a slow answer for the client or month shown before never
//    lands on the one shown now);
//  - a quiet load holds them all and `commit()` applies them together, so
//    nothing flickers through zero; a load that fails or is overtaken
//    commits nothing.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Setters = Record<string, (v: any) => void>;

export function holdSetters<S extends Setters>(setters: S, o: { quiet: boolean; isCurrent: () => boolean }): { set: S; commit: () => boolean } {
  const held: (() => void)[] = [];
  const set = Object.fromEntries(Object.entries(setters).map(([k, fn]) => [k, (v: unknown) => {
    if (o.quiet) held.push(() => fn(v));
    else if (o.isCurrent()) fn(v);
  }])) as unknown as S;
  return {
    set,
    commit: () => {
      if (!o.isCurrent()) return false;
      held.splice(0).forEach((f) => f());
      return true;
    },
  };
}
