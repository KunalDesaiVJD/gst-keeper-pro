// Which rate each ledger of one Tally entry bears (docs/GSTR9_9C_WORKINGS.md §85). Only what the figures themselves prove:
// one rate that gives the tax, or one way alone of giving it. Anything else is undecided, never shared out by guess.
export interface Heads { i: number; c: number; s: number; x: number }
export interface Share extends Heads { ledger: string; base: number; rate: number | null }

const RATES = [0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];
export const r2 = (n: number): number => Math.round((n + Number.EPSILON * Math.sign(n)) * 100) / 100 || 0;
const fits = (base: number, tax: number, rate: number) => Math.abs(tax - (base * rate) / 100) <= Math.max(1, Math.abs(base) * 0.0005);
/** The one GST rate that gives this tax on this value, or null. */
export const rateOf = (base: number, tax: number): number | null => {
  if (!base || Math.abs(tax) < 0.005) return null;
  const near = RATES.filter((r) => fits(base, tax, r));
  return near.length ? near.sort((a, b) => Math.abs(tax - (base * a) / 100) - Math.abs(tax - (base * b) / 100))[0] : null;
};

/** Tax shared over the taxed ledgers by value × rate, the last taking the paise left. */
function share(rows: Array<{ ledger: string; base: number; rate: number | null }>, tax: Heads): Share[] {
  const w = rows.map((r) => r.base * (r.rate ?? 1));
  const W = w.reduce((a, b) => a + b, 0);
  const last = w.reduce((at, x, i) => (x ? i : at), 0);
  const out = rows.map((r) => ({ ...r, i: 0, c: 0, s: 0, x: 0 }));
  for (const h of ['i', 'c', 's', 'x'] as const) {
    let left = tax[h];
    out.forEach((o, i) => { if (i !== last && w[i]) { o[h] = r2((tax[h] * w[i]) / W); left -= o[h]; } });
    out[last][h] = r2(left);
  }
  return out;
}

/** base: value per ledger. named: tax per rate read off the tax ledgers' own names. known: rates the year's single-ledger entries proved. */
export function splitEntry(base: Map<string, number>, tax: Heads, named: Map<number, number>, known: Map<string, number>): Share[] | null {
  const legs = [...base].filter(([, b]) => Math.abs(b) >= 0.005).map(([ledger, b]) => ({ ledger, base: b }));
  const T = tax.i + tax.c + tax.s;
  const B = legs.reduce((a, l) => a + l.base, 0);
  if (!legs.length) return null;
  const all = rateOf(B, T);
  if (all !== null) return share(legs.map((l) => ({ ...l, rate: all })), tax);
  if (legs.length === 1) {
    // One ledger at several rates: the tax ledgers' names carry them.
    const parts = [...named].filter(([r]) => r > 0).map(([rate, t]) => ({ ledger: legs[0].ledger, base: r2((t * 100) / rate), rate }));
    if (parts.length > 1 && Math.abs(parts.reduce((a, p) => a + p.base, 0) - B) <= Math.max(2, Math.abs(B) * 0.001)) {
      parts[parts.length - 1].base = r2(B - parts.slice(0, -1).reduce((a, p) => a + p.base, 0));
      return share(parts, tax);
    }
    return [{ ...legs[0], rate: null, ...tax }];
  }
  if (legs.every((l) => known.has(l.ledger)) && Math.abs(legs.reduce((a, l) => a + (l.base * known.get(l.ledger)!) / 100, 0) - T) <= Math.max(1, Math.abs(B) * 0.0005)) {
    return share(legs.map((l) => ({ ...l, rate: known.get(l.ledger)! })), tax);
  }
  if (legs.length > 10) return null;
  // Some ledgers taxed at one rate, the rest untaxed: taken only when a single way fits.
  const ways: Array<{ mask: number; rate: number }> = [];
  for (let mask = 1; mask < (1 << legs.length) - 1; mask++) {
    const b = legs.reduce((a, l, i) => a + (mask & (1 << i) ? l.base : 0), 0);
    const rate = rateOf(b, T);
    if (rate === null || (named.size === 1 && !named.has(rate))) continue;
    if (legs.some((l, i) => mask & (1 << i) && known.has(l.ledger) && known.get(l.ledger) !== rate)) continue;
    ways.push({ mask, rate });
    if (ways.length > 1) return null;
  }
  if (ways.length !== 1) return null;
  return share(legs.map((l, i) => ({ ...l, rate: ways[0].mask & (1 << i) ? ways[0].rate : 0 })), tax);
}
