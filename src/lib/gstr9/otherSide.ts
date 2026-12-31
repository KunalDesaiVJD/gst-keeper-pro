/**
 * The other side of a move is filled by itself (Kunal, 31 Dec 2026: "when there is 1 remarks reported in another row - the
 * other row should be automatically updated"; docs/GSTR9_9C_WORKINGS.md §66).
 *
 * A reason that says an amount sits elsewhere has two sides: "Reported in another row" on Tables 4 / 5, "Timing, evens
 * out in the year" on the months of one comparison. Once a person gives it on one side, the side with no remark of its
 * own reads it. Nothing is stored, so a reason changed or taken off is changed or gone on the other side too.
 *
 * Only the clear match fills: the two differences cancel on the value and every tax head, and neither has a second line
 * it could cancel with. Several lines marked by a person may together have one blank line as their other side (eleven
 * months paid in March). Anything else asks. No runtime imports.
 */
type V = { t: number; i: number; c: number; s: number; x: number };
const HEADS = ['t', 'i', 'c', 's', 'x'] as const;

export interface SideLine {
  key: string;
  /** What is left of the line's difference, all lines read the same way round. */
  left: V;
  /** A person's remark says the amount is on the other side, and stands for the figures as they are. */
  marked: boolean;
  /** No remark of its own. */
  blank: boolean;
}

export interface OtherSides {
  /** Lines whose move is complete, so nothing of it is left to ask on either side. */
  matched: Set<string>;
  /** A blank line and the marked line (or lines) it is the other side of. */
  fills: Map<string, string[]>;
  /** A blank line and the blank line it would cancel with: nothing is filled, the box says so. */
  mate: Map<string, string>;
}

export function otherSides(lines: SideLine[], tolerance: number): OtherSides {
  const tol = tolerance + 1e-9;
  const live = lines.filter((l) => HEADS.some((h) => Math.abs(l.left[h]) > tol));
  const cancels = (a: V, b: V) => HEADS.every((h) => Math.abs(a[h] + b[h]) <= tol);
  const out: OtherSides = { matched: new Set(), fills: new Map(), mate: new Map() };
  const only = (l: SideLine): SideLine | null => {
    const o = live.filter((x) => x !== l && cancels(l.left, x.left));
    return o.length === 1 ? o[0] : null;
  };
  live.forEach((l) => {
    const o = only(l);
    if (!o || only(o) !== l) return;
    if (l.blank && o.blank) out.mate.set(l.key, o.key);
    if (!l.marked || !(o.marked || o.blank)) return;
    out.matched.add(l.key).add(o.key);
    if (o.blank) out.fills.set(o.key, [l.key]);
  });
  // Several lines a person marked, one line that takes them all.
  const rest = live.filter((l) => l.marked && !out.matched.has(l.key));
  if (rest.length > 1) {
    const sum = rest.reduce<V>((a, l) => ({ t: a.t + l.left.t, i: a.i + l.left.i, c: a.c + l.left.c, s: a.s + l.left.s, x: a.x + l.left.x }), { t: 0, i: 0, c: 0, s: 0, x: 0 });
    const takes = live.filter((l) => !l.marked && !out.matched.has(l.key) && cancels(sum, l.left));
    if (takes.length === 1 && takes[0].blank) {
      rest.forEach((l) => out.matched.add(l.key));
      out.matched.add(takes[0].key);
      out.fills.set(takes[0].key, rest.map((l) => l.key));
    }
  }
  return out;
}
