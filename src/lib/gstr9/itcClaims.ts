/**
 * What an ITC remark says happened, sentence by sentence (Kunal, 1 Jan 2027: "Everywhere it is different … it must be
 * prevented while writing this only"; docs/GSTR9_9C_WORKINGS.md §87).
 *
 * The reason on ITC reco is two things: words, and the amounts picked under each reason. This module reads the words
 * into the same terms (given up, claimed next FY, reversed next FY, claimed in excess, paid by DRC-03, last year's ITC),
 * with the tax head and the amount each sentence names, so the two can be compared, and GSTR-9C 12F / 14T with them.
 * It is careful, not clever: a sentence it cannot place says nothing, and only what is said in so many words is compared.
 * Pure; no I/O.
 */
import type { BvpDisposition, BvpSplitPart, Justification, ValTax } from './types';
import { BVP_LABEL, isItcLine, itcAbove, itcPartShown, itcSideOf, namesDrc03, partDiffs } from './bvpRule';
import { figuresIn } from './remarkTally';

export type ClaimKind =
  /** Not claimed and given up. */
  | 'lapsed'
  /** This FY's ITC claimed in the next FY. */
  | 'next'
  /** Reversed in the next FY's GSTR-3B. */
  | 'reversed'
  /** Claimed above the books and to be given back; how is not said. */
  | 'excess'
  /** Paid, or to be paid, through DRC-03. */
  | 'drc03'
  /** The previous FY's ITC. */
  | 'prev'
  /** Reversed in this FY's own GSTR-3B (Rules 38 / 42 / 43, s.17(5)). */
  | 'rule';

type Head = 'i' | 'c' | 's' | 'x';
const HEADS: Head[] = ['i', 'c', 's', 'x'];

export interface ItcClaim {
  kind: ClaimKind;
  /** The heads the sentence speaks of; empty = it does not say. */
  heads: Head[];
  /** The one amount it names, per head; null = none, or more than one. */
  amount: number | null;
  words: string;
}

/** The reasons that say the same thing. */
export const CLAIM_FITS: Record<ClaimKind, BvpDisposition[]> = {
  lapsed: ['lapsed'], next: ['t13'], reversed: ['t12'], excess: ['t12', 'drc03'], drc03: ['drc03'], prev: ['prev6a1'], rule: ['rev3b'],
};

export const CLAIM_WORDS: Record<ClaimKind, string> = {
  lapsed: 'not claimed and lapsed', next: 'claimed next FY', reversed: 'reversed in the next FY', excess: 'claimed in excess, to be given back',
  drc03: 'paid through DRC-03', prev: "the previous FY's ITC", rule: 'reversed under Rule 42 / 43',
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Every date or FY the words name, against the FY. */
function when(t: string, fy: string): Set<'next' | 'prev' | 'this'> {
  const out = new Set<'next' | 'prev' | 'this'>();
  const start = Number(fy.slice(0, 4));
  const at = (m: number, y: number) => { const k = ((y < 100 ? 2000 + y : y) - start) * 12 + m - 4; out.add(k < 0 ? 'prev' : k > 11 ? 'next' : 'this'); };
  if (/\b(next|following|subsequent|succeeding)\s+(f\.?\s?y\b|financial|year)/.test(t)) out.add('next');
  if (/\b(previous|last|preceding|earlier|prior)\s+(f\.?\s?y\b|financial|year)|\bp\.?y\.?\b|\blye\b/.test(t)) out.add('prev');
  for (const m of t.matchAll(/(?<![\d/])(?:20)?(\d{2})\s*[-–/]\s*(?:20)?(\d{2})(?![\d/])/g)) {
    if (Number(m[2]) === Number(m[1]) + 1) out.add(2000 + Number(m[1]) > start ? 'next' : 2000 + Number(m[1]) < start ? 'prev' : 'this');
  }
  for (const m of t.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?[\s'’,.-]*(\d{4}|\d{2})\b(?![.,]\d)/g)) at(MONTHS.indexOf(m[1]) + 1, Number(m[2]));
  for (const m of t.matchAll(/(?<![\d./-])\d{1,2}[./-](\d{1,2})[./-](\d{4}|\d{2})(?!\d)/g)) if (Number(m[1]) <= 12) at(Number(m[1]), Number(m[2]));
  return out;
}

function kindOf(words: string, fy: string): ClaimKind | null {
  const t = words.toLowerCase();
  // A reading of the words alone: a sentence it cannot place is left out.
  const on = when(t, fy);
  // RCM paid by DRC-03 is a payment of output tax: it says nothing about ITC.
  if (/\bdrc[\s-]*0?3\b|\bdrc\b(?![\s-]*0?\d)/.test(t)) return /\brcm\b|\breverse\s+charge/.test(t) ? null : 'drc03';
  if (/\brule\s*(38|42|43)|\b17\s*\(?5\)?/.test(t)) return 'rule';
  if (/\blaps(e|ed|es|ing)?\b|\bgiven\s+up\b|\bforgone\b/.test(t)) return 'lapsed';
  const back = /\brevers(ed|e|al)\b|\bgiven\s+back\b|\bpaid\s+back\b/.test(t);
  const took = /\b(?:re)?claim(ed|s)?\b|\btaken\b|\bavail(ed)?\b|\btook\b/.test(t);
  const not = /\bnot\s+(?:yet\s+|been\s+|to\s+be\s+)*(?:claim|taken|avail)/.test(t);
  if (on.has('prev') && (back || (took && !not)) && !on.has('next')) return 'prev';
  if (back && on.has('next')) return 'reversed';
  if (/\b(excess|extra|wrongly|twice|double)\b/.test(t) && (took || back)) return not ? null : 'excess';
  if (on.has('next') && took) return not && /\bnot\s+(?:to\s+be\s+)?claim\w*\s+(?:till|in\s+(?:the\s+)?next|later)/.test(t) ? null : 'next';
  if (back && /\bto\s+be\s+revers/.test(t)) return 'excess';
  return null;
}

const headsIn = (t: string): Head[] => {
  const on = (re: RegExp) => re.test(t);
  return [...(on(/\bigst\b/i) ? ['i' as const] : []), ...(on(/\bcgst\b/i) ? ['c' as const] : []), ...(on(/\b(sgst|utgst)\b/i) || on(/\bcgst\b/i) ? ['s' as const] : []), ...(on(/\bcess\b/i) ? ['x' as const] : [])];
};

/** The remark as sentences: breaks, full stops, and an "and" / "but" that starts another matter. */
function sentences(text: string): string[] {
  const t = text
    .replace(/\b(igst|cgst|sgst|utgst|cess)\s*(?:and|&|\+|,|\/)\s*(igst|cgst|sgst|utgst|cess)\b/gi, '$1/$2')
    .replace(/\b(rs|no|nos|inv|ltd|pvt|amt|dt)\.\s*/gi, (_m, w: string) => `${w} `);
  const strong = t.split(/\n+|[•;]|\.\s+(?=[A-Z0-9₹"(])|\.$/).map((x) => x.trim()).filter(Boolean);
  return strong.flatMap((s) => s.split(/\s+(?:and|but|while|whereas)\s+/i));
}

/** What the remark says, in order. */
export function itcClaims(text: string, fy: string): ItcClaim[] {
  const out: ItcClaim[] = [];
  let wait = '';
  let heads: Head[] = [];
  for (const part of sentences(text)) {
    const words = wait ? `${wait} and ${part}` : part;
    const kind = kindOf(words, fy);
    if (!kind) { wait = words; continue; }
    wait = '';
    const own = headsIn(words);
    if (own.length) heads = own;
    const figs = figuresIn(words).filter((f) => !f.total && !f.aside);
    const last = out[out.length - 1];
    // "CLAIMED IN NEXT FY and to be paid …": a second word for the sentence before, with nothing new in it.
    if (last && !own.length && !figs.length && last.kind === kind) continue;
    out.push({ kind, heads: own.length ? own : figs.length ? heads : [], amount: figs.length === 1 ? figs[0].amount : null, words: words.trim() });
  }
  return out;
}

/** A reason's part: what happened, and its amount per head, plain. */
export interface ReasonPart { disposition: BvpDisposition; amount: Pick<ValTax, Head> }

export interface ClaimProblem {
  claim: ItcClaim;
  /** missing: no part says this; amount: a part says it with another amount; head: on another head. */
  what: 'missing' | 'amount' | 'head';
  /** What the parts hold for it, on the head compared. */
  held?: number;
  head?: Head;
}

/** What the remark says that the reason does not, or says differently. `also`: parts held on other lines, which answer for a claim too. */
export function claimsAgainst(claims: ItcClaim[], parts: ReasonPart[], tolerance: number, also: ReasonPart[] = []): ClaimProblem[] {
  const out: ClaimProblem[] = [];
  const some = (p: ReasonPart) => HEADS.some((h) => Math.abs(p.amount[h]) > 0.004);
  for (const claim of claims) {
    // Last year's ITC has its own rows and its own checks.
    if (claim.kind === 'prev') continue;
    if (also.some((p) => CLAIM_FITS[claim.kind].includes(p.disposition) && some(p))) continue;
    const fit = parts.filter((p) => CLAIM_FITS[claim.kind].includes(p.disposition) && some(p));
    if (!fit.length) { out.push({ claim, what: 'missing' }); continue; }
    const heads = claim.heads.filter((h) => h !== 's' || !claim.heads.includes('c'));
    if (!heads.length) continue;
    const held = (h: Head) => fit.reduce((a, p) => a + Math.abs(p.amount[h]), 0);
    if (heads.every((h) => held(h) <= tolerance)) { out.push({ claim, what: 'head', head: heads[0] }); continue; }
    if (claim.amount === null || heads.length > 1) continue;
    const said = claims.filter((c) => c.amount !== null && c.heads.includes(heads[0]) && CLAIM_FITS[c.kind].some((k) => CLAIM_FITS[claim.kind].includes(k))).reduce((a, c) => a + c.amount!, 0);
    const have = held(heads[0]);
    if (Math.abs(said - have) > Math.max(tolerance, 1) && Math.abs(said - 2 * have) > Math.max(tolerance, 1)) out.push({ claim, what: 'amount', head: heads[0], held: have });
  }
  return out;
}

// ───────────────────────── One reason, wherever the ITC shows ─────────────────────────

/** Workings locked before this keep their remarks as signed. */
export const ITC_WORDS_FROM = '2027-01-01T15:00:00Z';
export const itcWordsLegacyFor = (period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean =>
  period?.status === 'locked' && (!period.locked_at || new Date(period.locked_at).getTime() < new Date(ITC_WORDS_FROM).getTime());

/** The two lines that ask what happened to the year's ITC; GSTR-9C 12F and 14T only show it again. */
export const isItcSource = (key: string): boolean => key === 'itc.books' || key === 'dti.year';
export const isItcShown = (key: string): boolean => key === 'gstr9c.12F' || key === 'gstr9c.14T';

/** What the engine puts on those four lines, so the words are judged the same while they are typed and once saved. */
export interface ItcReason {
  /** 12F / 14T: where the reason was given, and its parts. */
  from?: { key: string; label: string; parts: ReasonPart[] };
  /** Parts held on other lines. */
  also: ReasonPart[];
}

export type ReasonPick = Pick<Justification, 'disposition' | 'split'>;
interface Line { key: string; label: string; diff: ValTax; explained?: { residual: ValTax }; bvp?: { residual: ValTax; box?: ValTax }; itcReason?: ItcReason }

export const reasonParts = (pick: ReasonPick | null | undefined, diff: ValTax): ReasonPart[] =>
  partDiffs(pick, diff).flatMap((p) => (p.disposition ? [{ disposition: p.disposition, amount: p.diff }] : []));

const HEAD_NAME = { i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' } as const;
const money = (v: number) => Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const partWords = (p: ReasonPart) => `${BVP_LABEL[p.disposition]} ${HEADS.filter((h) => Math.abs(p.amount[h]) > 0.004).map((h) => `${HEAD_NAME[h]} ${money(p.amount[h])}`).join(', ')}`;
const claimWords = (c: ItcClaim) => `${c.amount !== null ? `${c.heads.length ? `${c.heads.map((h) => HEAD_NAME[h]).join(' / ')} ` : ''}${money(c.amount)}` : 'ITC'} ${CLAIM_WORDS[c.kind]}`;

export interface WordsProblem {
  /** stop: it is not accepted; look: an amount to check. */
  level: 'stop' | 'look';
  text: string;
  more?: string;
  /** ITC reco: the reason as the remark tells it, adding up to the difference, for a person to press. */
  fix?: BvpSplitPart[];
}

/** The remark says the ITC is given up, or paid back, and the difference runs the other way. */
export function remarkSideProblem(d: Pick<Line, 'key' | 'diff' | 'explained'>, text: string, tolerance: number): string | null {
  if (!isItcShown(d.key)) return null;
  const v = d.explained?.residual ?? d.diff;
  const heads = HEADS.filter((h) => Math.abs(v[h]) > tolerance + 1e-9);
  if (!heads.length) return null;
  const lapsed = /\blaps|\bgiven up\b/i.test(text);
  const drc = namesDrc03(text);
  if (lapsed && !drc && heads.every((h) => v[h] > 0)) return 'The remark says ITC lapsed, but here more ITC was claimed than the books hold. ITC claimed cannot lapse: say how it is paid back.';
  if (drc && !lapsed && !/\brcm\b|reverse charge/i.test(text) && heads.every((h) => v[h] < 0)) return 'The remark says DRC-03, but here less ITC was claimed than the books hold, so there is nothing to pay back.';
  return null;
}

/** What the words say that the reason does not (docs §87). `pick`: the reason as it stands in the box; 12F / 14T read ITC reco's. */
export function itcWordsProblem(d: Line, text: string, pick: ReasonPick | null | undefined, opts: { financialYear: string; tolerance: number }): WordsProblem | null {
  const shown = isItcShown(d.key);
  if (!text.trim() || (!shown && !isItcSource(d.key))) return null;
  const from = shown ? d.itcReason?.from : undefined;
  const diff = d.bvp?.box ?? d.bvp?.residual ?? d.diff;
  const parts = shown ? from?.parts ?? [] : reasonParts(pick, diff);
  const found = parts.length ? claimsAgainst(itcClaims(text, opts.financialYear), parts, opts.tolerance, d.itcReason?.also) : [];
  const hard = found.find((f) => f.what !== 'amount');
  if (hard) {
    const held = parts.map(partWords).join('; ');
    const said = claimWords(hard.claim);
    if (shown) return { level: 'stop', text: `Not accepted: this says ${said}, but the reason on ITC is different.`, more: `${from!.label} says: ${held}. One difference has one reason. Use that reason here, or correct it there first.` };
    const fix = splitAsSaid(d.key, diff, parts, found.filter((f) => f.what === 'missing').map((f) => f.claim));
    return { level: 'stop', text: `The remark says ${said}, but the reason picked does not hold it.`, more: `Picked: ${held}. Give that amount its own reason, or take the words out.`, ...(fix ? { fix } : {}) };
  }
  const side = remarkSideProblem(d, text, opts.tolerance);
  if (side) return { level: 'stop', text: side };
  const soft = found[0];
  return soft ? { level: 'look', text: `The remark says ${claimWords(soft.claim)}; the reason${shown ? ' on ITC' : ' picked'} holds ${HEAD_NAME[soft.head!]} ${money(soft.held!)}.` } : null;
}

const AS_SAID: Partial<Record<ClaimKind, BvpDisposition>> = { lapsed: 'lapsed', next: 't13', reversed: 't12', excess: 'drc03', drc03: 'drc03' };

/**
 * The parts with what the remark names added on its head, the largest part there making room, so they still come to the
 * difference: 1,080 claimed in excess beside a lapse shown net is a lapse 1,080 larger. Null when it is not clear.
 */
function splitAsSaid(key: string, diff: ValTax, parts: ReasonPart[], claims: ItcClaim[]): BvpSplitPart[] | null {
  if (!isItcLine(key)) return null;
  const plain = new Map<BvpDisposition, ValTax>();
  const along = (h: Head, v: number) => v * (diff[h] < 0 ? -1 : 1);
  for (const p of parts) plain.set(p.disposition, { t: 0, ...Object.fromEntries(HEADS.map((h) => [h, itcPartShown(key, p.disposition, diff[h], along(h, p.amount[h]))])) } as ValTax);
  for (const c of claims) {
    const to = AS_SAID[c.kind];
    const side = to ? itcSideOf(key, to) : null;
    const heads = c.heads;
    if (!to || !side || c.amount === null || !heads.length || (heads.length > 1 && !(heads.length === 2 && heads.includes('c') && /\beach\b/i.test(c.words)))) return null;
    for (const h of heads) {
      const room = [...plain].filter(([k]) => k !== to && itcSideOf(key, k)).sort((a, b) => Math.abs(b[1][h]) - Math.abs(a[1][h]))[0];
      if (!room) return null;
      const now = room[1][h] - itcSideOf(key, room[0])! * side * c.amount;
      if (now < -0.004) return null;
      room[1][h] = Math.round(now * 100) / 100;
      const add = plain.get(to) ?? { t: 0, i: 0, c: 0, s: 0, x: 0 };
      add[h] = Math.round((add[h] + c.amount) * 100) / 100;
      plain.set(to, add);
    }
  }
  const out = [...plain].filter(([, v]) => HEADS.some((h) => Math.abs(v[h]) > 0.004)).map(([disposition, v]) => ({
    disposition, amount: { t: 0, ...Object.fromEntries(HEADS.map((h) => [h, v[h] ? itcPartShown(key, disposition, diff[h], v[h]) : 0])) } as ValTax,
  }));
  return out.length > 1 ? out : null;
}

/** Judged by the engine: what each of the four lines is compared with, then the lines whose saved words say something else. */
export function judgeItcWords<D extends Line & { open: boolean; stale: boolean; optional?: boolean; requiresReason: boolean; stopped?: string; saysOther?: WordsProblem; untied?: boolean; justification: Justification | null; bvp?: { problem: string | null; residual: ValTax; box?: ValTax } }>(
  diffs: D[], opts: { financialYear: string; tolerance: number; legacy: boolean; t12: Omit<ValTax, 't'>; t13: Omit<ValTax, 't'> },
): void {
  const own = (d: D) => d.justification?.text?.trim() ?? '';
  const holds = (d: D) => !!own(d) && !d.open && !d.stale && !!d.bvp && !(d.optional && !!d.bvp.problem);
  const partsOn = (d: D) => reasonParts(d.justification, d.bvp!.box ?? d.bvp!.residual);
  const itc = diffs.filter((d) => isItcLine(d.key) && holds(d));
  diffs.filter((d) => isItcSource(d.key)).forEach((d) => {
    d.itcReason = { also: itc.filter((x) => x.key !== d.key).flatMap(partsOn) };
    if (opts.legacy || !d.requiresReason || d.open || !own(d)) return;
    const p = itcWordsProblem(d, own(d), d.justification, opts);
    if (p?.level !== 'stop') return;
    d.saysOther = p;
    d.open = true;
    d.untied = true;
    d.bvp!.problem = [p.text, p.more].filter(Boolean).join(' ');
  });
  const source = ['itc.books', 'dti.year'].map((k) => diffs.find((d) => d.key === k)).find((d) => d && d.requiresReason && holds(d));
  diffs.filter((d) => isItcShown(d.key)).forEach((d) => {
    d.itcReason = {
      ...(source ? { from: { key: source.key, label: source.label, parts: partsOn(source) } } : {}),
      also: [{ disposition: 't12', amount: { ...opts.t12 } }, { disposition: 't13', amount: { ...opts.t13 } }, ...itc.filter((x) => x !== source).flatMap(partsOn)],
    };
    if (opts.legacy || d.stopped || !d.requiresReason || !own(d)) return;
    const p = itcWordsProblem(d, own(d), null, opts);
    if (p?.level !== 'stop') return;
    d.saysOther = p;
    d.stopped = [p.text, p.more].filter(Boolean).join(' ');
    d.open = true;
  });
}
