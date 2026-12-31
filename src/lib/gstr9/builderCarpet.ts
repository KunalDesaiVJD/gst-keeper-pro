// Builder clients on Partial ITC: Rules 42 and 43 by carpet area, project by project, as the
// Annual Return checks what each GSTR-3B reversed (docs/GSTR9_9C_WORKINGS.md §6 position 45,
// docs/BUILDER_GST_POSITIONS.md §7). Pure: the store (builderCarpetStore.ts) loads the
// projects and their dated areas, the engine (engine.ts) feeds the Rule 42 / 43 periods in.
//
// Law: for construction of a complex (Schedule II para 5(b)) E ÷ F is per project (Rule 42(1)
// and 43(1) provisos): E = carpet area of exempt apartments (residential taxed at the 1% / 5%
// rates without credit counts, Explanation 2) + taxable apartments the promoter keeps to sell
// after completion; F = carpet area of all apartments. Rule 42(2)'s yearly true-up does not
// apply ("Except in case of supply of services covered by clause (b) of paragraph 5"): the
// only final figure is at completion (Rule 42(3) / 43(2), Builder › ITC Reversal).
//
// Per tax period, per head:
//   due 42 = E ÷ F × C2 + T2          (C2 from the Rule 42 chain: T − T1 − T2 − T3 − T4)
//   due 43 = Te at E ÷ F               (the Rule 43 register, run at the carpet ratio)
//   reversed = 4(B)(1) as filed − typed other reversals (T3) − the completion working posted then
//   reversed 43 = typed, else E ÷ F × the capital goods credit (ITC Summary reverses it upfront),
//                 never more than the period's carpet reversal (nil reversed = nil in both parts)
//   reversed 42 = typed, else reversed − reversed 43
// Capital goods leave C2 only when they are on the capital goods register, in the month of their
// invoice (carpetCgByMonth): Rule 43 then takes them. Credit not on the register stays in C2 and is
// reversed at E ÷ F in its month, as the GSTR-3B does; it is never spread over the year, because
// this working has no yearly true-up to put a wrong month right (26 Dec 2026).
// Positions (Kunal, 18 Dec 2026, plan A1, A3, A11): an excess reversed in a period covers a
// later period's short in the same FY, never across a year. Since 26 Dec 2026 (Kunal) it first
// settles the year's earlier shorts, oldest first: a catch-up reversal in a later GSTR-3B is that
// tax paid, so only interest is left on it, to the day that GSTR-3B was filed. What is short after
// that is payable with interest u/s 50 from the period's due date (Rule 88B: none when marked not utilised); what is left over is held for the completion working, never re-credited
// in a year before completion. GSTR-9 7C = reversed 42 + payable 42, 7D = reversed 43 + payable 43.

import { FY_MONTHS, type MonthKey, type Tax } from './types';
import type { CapitalGoodsAsset } from './capitalGoods';
import { periodOf } from './rule42';
import { useClassOn } from './rule43';
import { hasTax, interestLine, isoDate, resolveInterestTo, type InterestLine } from './interest50';
import { shareOfYear } from './lateReversal';

export type CarpetScheme = 'NEW_REP' | 'TRANSITIONED_REP' | 'OLD_RATES' | 'RREP' | 'COMMERCIAL';

export const CARPET_SCHEME_LABEL: Record<CarpetScheme, string> = {
  NEW_REP: 'REP, new rates (started on or after 1 Apr 2019)',
  TRANSITIONED_REP: 'REP ongoing on 1 Apr 2019, moved to the new rates',
  OLD_RATES: 'Ongoing on 1 Apr 2019, kept the old rates (with credit)',
  RREP: 'RREP (commercial 15% or less), no credit',
  COMMERCIAL: 'Commercial only',
};

export interface CarpetAreas {
  residential: number;
  commercial: number;
  /** Commercial carpet the promoter keeps to sell after completion (in E from the start). */
  retained: number;
}

export interface CarpetAreaVersion extends CarpetAreas {
  /** First day of the month the areas take effect from, YYYY-MM-01. */
  from: string;
  reason?: string;
}

export interface CarpetProject {
  id: string;
  name: string;
  scheme: CarpetScheme | null;
  status: string | null;
  /** Areas of the project master now (units, or the manual areas). */
  current: CarpetAreas;
  /** Dated areas; the one in force on a period's last day wins over `current`. */
  versions: CarpetAreaVersion[];
}

export interface BuilderCarpetData {
  projects: CarpetProject[];
  /** The client profile's Commercial / Residential Area: used only when no project has an area. */
  profile: { residential: number; commercial: number } | null;
}

export type CarpetRatioSource = 'versions' | 'master' | 'profile' | 'none';

export interface CarpetRatio {
  ratio: number;
  e: number;
  f: number;
  source: CarpetRatioSource;
  /** The areas behind E and F, all projects added up (retained is part of commercial). */
  areas: CarpetAreas;
  projects: Array<{ id: string; name: string; e: number; f: number; areas: CarpetAreas; source: 'version' | 'master' }>;
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const T = (i = 0, c = 0, s = 0, x = 0): Tax => ({ i, c, s, x });
const HEADS = ['i', 'c', 's', 'x'] as const;
type Head = (typeof HEADS)[number];
const map = (a: Tax, f: (v: number, h: Head) => number): Tax => T(f(a.i, 'i'), f(a.c, 'c'), f(a.s, 's'), f(a.x, 'x'));
const add = (...xs: Tax[]): Tax => xs.reduce((a, b) => T(a.i + b.i, a.c + b.c, a.s + b.s, a.x + b.x), T());
const sub = (a: Tax, ...bs: Tax[]): Tax => bs.reduce((p, b) => T(p.i - b.i, p.c - b.c, p.s - b.s, p.x - b.x), a);
const scale = (a: Tax, k: number): Tax => map(a, (v) => v * k);
const pos = (a: Tax): Tax => map(a, (v) => Math.max(v, 0));
const round = (a: Tax): Tax => map(a, r2);
const n0 = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/** E and F of one project's areas under its scheme. */
export const projectEF = (scheme: CarpetScheme | null, a: CarpetAreas): { e: number; f: number } => {
  const res = Math.max(0, n0(a.residential));
  const com = Math.max(0, n0(a.commercial));
  const kept = Math.min(com, Math.max(0, n0(a.retained)));
  const f = res + com;
  switch (scheme) {
    case 'RREP': return { e: f, f };
    case 'OLD_RATES':
    case 'COMMERCIAL': return { e: kept, f };
    default: return { e: res + kept, f }; // NEW_REP, TRANSITIONED_REP, not set (a Partial-ITC client's REP)
  }
};

const cleanAreas = (a: CarpetAreas): CarpetAreas => {
  const commercial = r2(Math.max(0, n0(a.commercial)));
  return { residential: r2(Math.max(0, n0(a.residential))), commercial, retained: Math.min(commercial, r2(Math.max(0, n0(a.retained)))) };
};
const sumAreas = (xs: CarpetAreas[]): CarpetAreas => xs.reduce((a, b) => ({
  residential: r2(a.residential + b.residential), commercial: r2(a.commercial + b.commercial), retained: r2(a.retained + b.retained),
}), { residential: 0, commercial: 0, retained: 0 });

/**
 * E ÷ F on a day (a period's last day, YYYY-MM-DD). Several projects: each project's E and F are
 * added up, which is the same as weighting each project's E ÷ F by its carpet (credit common to
 * several projects shared by carpet area, Rule 42(6) / 43(4), plan A8).
 */
export function carpetRatioOn(data: BuilderCarpetData | null | undefined, day: string): CarpetRatio {
  const projects: CarpetRatio['projects'] = [];
  let usedVersion = false;
  for (const p of data?.projects ?? []) {
    const v = p.versions.filter((x) => x.from <= day).sort((a, b) => b.from.localeCompare(a.from))[0];
    const areas = v ?? p.current;
    const { e, f } = projectEF(p.scheme, areas);
    if (!(f > 0)) continue;
    if (v) usedVersion = true;
    projects.push({ id: p.id, name: p.name, e: r2(e), f: r2(f), areas: cleanAreas(areas), source: v ? 'version' : 'master' });
  }
  if (projects.length) {
    const e = projects.reduce((s, p) => s + p.e, 0);
    const f = projects.reduce((s, p) => s + p.f, 0);
    return { ratio: f > 0 ? Math.min(1, e / f) : 0, e: r2(e), f: r2(f), source: usedVersion ? 'versions' : 'master', areas: sumAreas(projects.map((p) => p.areas)), projects };
  }
  const pr = data?.profile;
  const f = pr ? Math.max(0, n0(pr.residential)) + Math.max(0, n0(pr.commercial)) : 0;
  if (pr && f > 0) {
    const e = Math.max(0, n0(pr.residential));
    return { ratio: e / f, e: r2(e), f: r2(f), source: 'profile', areas: cleanAreas({ ...pr, retained: 0 }), projects: [] };
  }
  return { ratio: 0, e: 0, f: 0, source: 'none', areas: { residential: 0, commercial: 0, retained: 0 }, projects: [] };
}

/** The carpet area split in force over consecutive periods: one entry unless a dated area changed it in the year. */
export interface CarpetSplit {
  /** "Apr to Sep", or the one period's label. */
  label: string;
  ratio: CarpetRatio;
}

export function carpetSplits(periods: Array<{ label: string }>, ratios: CarpetRatio[]): CarpetSplit[] {
  const same = (a: CarpetRatio, b: CarpetRatio) =>
    a.ratio === b.ratio && JSON.stringify([a.areas, a.projects.map((p) => [p.id, p.areas])]) === JSON.stringify([b.areas, b.projects.map((p) => [p.id, p.areas])]);
  const runs: Array<{ first: string; last: string; ratio: CarpetRatio }> = [];
  periods.forEach((p, k) => {
    const r = ratios[k];
    if (!r) return;
    const last = runs[runs.length - 1];
    if (last && same(last.ratio, r)) last.last = p.label;
    else runs.push({ first: p.label, last: p.label, ratio: r });
  });
  return runs.map((x) => ({ label: x.first === x.last ? x.first : `${x.first} to ${x.last}`, ratio: x.ratio }));
}

export interface CarpetSplitRow {
  key: string;
  label: string;
  kind: 'data' | 'of' | 'total' | 'project';
  /** sq m and share of the total carpet, one per split; null on a project's heading. */
  cells: Array<{ area: number; share: number } | null>;
}

/** The residential / commercial / total lines of the splits, project by project when there are several. */
export function carpetSplitRows(splits: CarpetSplit[]): CarpetSplitRow[] {
  const lines = (key: string, get: (r: CarpetRatio) => CarpetAreas | null): CarpetSplitRow[] => {
    const cell = (f: (a: CarpetAreas) => number) => splits.map((s) => {
      const a = get(s.ratio) ?? { residential: 0, commercial: 0, retained: 0 };
      const all = a.residential + a.commercial;
      return { area: r2(f(a)), share: all > 0 ? f(a) / all : 0 };
    });
    const kept = cell((a) => a.retained);
    return [
      { key: `${key}.res`, label: 'Residential', kind: 'data', cells: cell((a) => a.residential) },
      { key: `${key}.com`, label: 'Commercial', kind: 'data', cells: cell((a) => a.commercial) },
      ...(kept.some((c) => c.area > 0) ? [{ key: `${key}.kept`, label: 'of it, kept to sell after completion', kind: 'of' as const, cells: kept }] : []),
      { key: `${key}.total`, label: 'Total', kind: 'total', cells: cell((a) => a.residential + a.commercial) },
    ];
  };
  const projects = new Map<string, string>();
  splits.forEach((s) => s.ratio.projects.forEach((p) => projects.set(p.id, p.name)));
  if (projects.size < 2) return lines('all', (r) => r.areas);
  return [
    ...[...projects].flatMap(([id, name]) => [
      { key: id, label: name, kind: 'project' as const, cells: splits.map(() => null) },
      ...lines(id, (r) => r.projects.find((p) => p.id === id)?.areas ?? null),
    ]),
    { key: 'all', label: 'All projects', kind: 'project', cells: splits.map(() => null) },
    ...lines('all', (r) => r.areas),
  ];
}

export const CARPET_SOURCE_LABEL: Record<CarpetRatioSource, string> = {
  versions: 'dated project areas', master: 'project master', profile: 'client profile (one ratio for the GSTIN)', none: 'no carpet area',
};

export const carpetPct = (r: number): string => `${(r * 100).toFixed(4)}%`;

/** Last day of a MM/YYYY period. */
export const lastDayOf = (period: string): string => {
  const [m, y] = period.split('/').map(Number);
  const d = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

/**
 * The capital goods credit Rule 43 takes out of the common credit, by month: the register's assets
 * with credit taken, in the month of their invoice. An asset for the residential units only stays in C2
 * (tag its credit T2 to reverse it in full); one for the commercial units only comes out and has no Te.
 */
export function carpetCgByMonth(assets: CapitalGoodsAsset[], financialYear: string): Record<MonthKey, Tax> {
  return Object.fromEntries(FY_MONTHS.map((m) => {
    const [mm, yyyy] = periodOf(financialYear, m).split('/');
    const inMonth = assets.filter((a) => a.itcRoute === 'normal' && (a.invoiceDate ?? '').startsWith(`${yyyy}-${mm}`)
      && useClassOn(a, lastDayOf(`${mm}/${yyyy}`)) !== 'exempt_or_non_business');
    return [m, round(add(...inMonth.map((a) => T(n0(a.itc.i), n0(a.itc.c), n0(a.itc.s), n0(a.itc.x)))))];
  })) as Record<MonthKey, Tax>;
}

// ─── The year ───────────────────────────────────────────────────────────────

export interface CarpetPeriodIn {
  key: string;
  label: string;
  months: MonthKey[];
  /** MM/YYYY of the GSTR-3B (the quarter's last month for QRMP). */
  period: string;
  ratio: number;
  /** Rule 42 chain of the period (rule42.ts). */
  c2: Tax;
  t2: Tax;
  cg: Tax;
  /** Rule 43 Te of the period at the carpet ratio (rule43.ts). */
  te: Tax;
  /** The carpet reversal inside the period's 4(B)(1): 4(B)(1) less typed T3 and the completion working posted then. */
  reversed: Tax;
  /** Typed parts (ITC reco › Rule 42/43): the Rule 42 and Rule 43 parts actually reversed, else derived. */
  reversed42Typed: Tax | null;
  reversed43Typed: Tax | null;
  notUtilised: boolean;
  /** Day the period's GSTR-3B was filed (YYYY-MM-DD); its due date when not known. */
  filedOn?: string | null;
}

export interface CarpetPeriod extends CarpetPeriodIn {
  /** To reverse: worked by carpet area, or the period's share of the year's figure typed over (§72). */
  due42: Tax;
  due43: Tax;
  reversed42: Tax;
  reversed43: Tax;
  /** due − reversed (positive = short), per rule. */
  diff42: Tax;
  diff43: Tax;
  /** Short covered by an earlier period's excess in the year. */
  covered42: Tax;
  covered43: Tax;
  /** Short settled by a later GSTR-3B's excess of the year: interest only, to that return's filing. */
  settled42: Tax;
  settled43: Tax;
  /** Short left after that: payable. */
  payable42: Tax;
  payable43: Tax;
  interestDays: number;
  interest: Tax;
}

export interface CarpetYear {
  on: true;
  /** The year's reversal worked by carpet area, before any figure typed over it (§72), and whether one is typed. */
  computed42: Tax; computed43: Tax;
  typed42: boolean; typed43: boolean;
  /** Per period: due less what the carpet area gives (nil when nothing is typed over). */
  typedLess: Tax[];
  periods: CarpetPeriod[];
  due42: Tax; due43: Tax;
  reversed42: Tax; reversed43: Tax;
  payable42: Tax; payable43: Tax;
  /** Excess left at the year end: held for the completion working (never re-credited before it). */
  held42: Tax; held43: Tax;
  interest: Tax;
  interestTo: string;
  interestToEntered: boolean;
  /** The working behind `interest`, line by line. */
  interestLines: InterestLine[];
  /** GSTR-9 7C / 7D parts of the carpet working (before the completion working and overrides). */
  t7C: Tax;
  t7D: Tax;
  postingPeriod: string;
  warnings: string[];
}

export const CARPET_INTEREST_RATE = 0.18;

const dueOf = (period: string, quarterly: boolean): number => {
  const [m, y] = period.split('/').map(Number);
  return Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, quarterly ? 22 : 20);
};

export function computeCarpetYear(input: { periods: CarpetPeriodIn[]; postingPeriod: string; ratioSource?: CarpetRatioSource; interestTo?: string | null; cgNotOnRegister?: Tax; typed42?: Tax | null; typed43?: Tax | null }): CarpetYear {
  const warnings: string[] = [];
  const offReg = pos(input.cgNotOnRegister ?? T());
  if (HEADS.some((h) => offReg[h] > 0.5)) {
    warnings.push(`Capital goods credit on Purchases that is not on the capital goods register (IGST ${offReg.i.toFixed(2)}, CGST ${offReg.c.toFixed(2)}, SGST ${offReg.s.toFixed(2)}): it stays in the common credit, so it is reversed at the carpet ratio in full in its month, as the GSTR-3B does. Add the assets to the register to work them under Rule 43 over 60 months.`);
  }
  if (input.ratioSource === 'none') warnings.push('No carpet area: add the project areas (Builder › Projects) or the client profile areas; nothing is reversed by carpet until then.');
  if (input.ratioSource === 'profile') warnings.push('Carpet ratio taken from the client profile (one ratio for the whole GSTIN). Add the projects on Builder › Projects so each is apportioned on its own areas.');
  const to = resolveInterestTo(input.interestTo, dueOf(input.postingPeriod, false));
  const interestLines: InterestLine[] = [];
  let held42 = T();
  let held43 = T();
  const done: CarpetPeriod[] = [];
  const settles = new Map<string, { of: CarpetPeriod; by: CarpetPeriodIn; base: Tax }>();
  // POSITION (31 Dec 2026, §72): a year's figure typed by the firm is shared over the periods by what the carpet area
  // gives each (evenly on a head with none); shorts, excess and interest then run as always.
  const worked42 = input.periods.map((p) => round(add(scale(pos(p.c2), p.ratio), pos(p.t2))));
  const worked43 = input.periods.map((p) => round(pos(p.te)));
  const dues42 = input.typed42 ? shareOfYear(worked42, input.typed42, true) : worked42;
  const dues43 = input.typed43 ? shareOfYear(worked43, input.typed43, true) : worked43;
  input.periods.forEach((p, n) => {
    const due42 = dues42[n];
    const due43 = dues43[n];
    const reversed43 = round(p.reversed43Typed ?? map(scale(pos(p.cg), p.ratio), (v, h) => Math.min(v, Math.max(0, p.reversed[h]))));
    const reversed42 = round(p.reversed42Typed ?? sub(p.reversed, reversed43));
    const diff42 = round(sub(due42, reversed42));
    const diff43 = round(sub(due43, reversed43));
    const covered42 = T(); const covered43 = T();
    const settled42 = T(); const settled43 = T();
    const payable42 = T(); const payable43 = T();
    for (const h of HEADS) {
      const run = (rule: 42 | 43, diff: number, held: Tax, covered: Tax, payable: Tax) => {
        if (diff >= 0) {
          const c = Math.min(diff, held[h]);
          covered[h] = r2(c);
          held[h] = r2(held[h] - c);
          payable[h] = r2(diff - c);
          return;
        }
        // An excess settles the year's earlier shorts first, oldest first; the rest is held.
        let left = -diff;
        for (const e of done) {
          const open = rule === 42 ? e.payable42 : e.payable43;
          const settled = rule === 42 ? e.settled42 : e.settled43;
          const c = r2(Math.min(open[h], left));
          if (!(c > 0)) continue;
          open[h] = r2(open[h] - c);
          settled[h] = r2(settled[h] + c);
          left = r2(left - c);
          const k = `${e.key}|${p.key}`;
          const s = settles.get(k) ?? { of: e, by: p, base: T() };
          s.base[h] = r2(s.base[h] + c);
          settles.set(k, s);
        }
        held[h] = r2(held[h] + left);
      };
      run(42, diff42[h], held42, covered42, payable42);
      run(43, diff43[h], held43, covered43, payable43);
    }
    done.push({ ...p, due42, due43, reversed42, reversed43, diff42, diff43, covered42, covered43, settled42, settled43, payable42, payable43, interestDays: 0, interest: T() });
  });
  // Interest: a settled short to the day the settling GSTR-3B was filed, a short left to the interest date.
  const periods: CarpetPeriod[] = done.map((p) => {
    const fromMs = dueOf(p.period, p.months.length > 1);
    const lines: InterestLine[] = [];
    [...settles.values()].filter((s) => s.of.key === p.key).forEach((s) => {
      const filed = isoDate(s.by.filedOn);
      const end = resolveInterestTo(filed ? s.by.filedOn : null, dueOf(s.by.period, s.by.months.length > 1));
      lines.push({
        ...interestLine({
          key: `carpet-${p.key}-${s.by.key}`, label: `${p.label} (${p.period}): carpet-area short, reversed in the ${s.by.period} GSTR-3B${filed ? '' : ' (filing date not known: its due date)'}`,
          base: s.base, fromMs, fromNote: `${p.period} GSTR-3B due date`, to: end, notUtilised: p.notUtilised,
        }),
        settled: true,
      });
    });
    const payable = add(p.payable42, p.payable43);
    if (hasTax(payable)) {
      lines.push(interestLine({
        key: `carpet-${p.key}`, label: `${p.label} (${p.period}): carpet-area reversal short`, base: payable, fromMs,
        fromNote: `${p.period} GSTR-3B due date`, to, notUtilised: p.notUtilised,
      }));
    }
    interestLines.push(...lines);
    return { ...p, interestDays: Math.max(0, ...lines.map((l) => l.days)), interest: round(add(...lines.map((l) => l.interest))) };
  });
  const sum = (f: (x: CarpetPeriod) => Tax) => round(add(...periods.map(f)));
  const reversed42 = sum((x) => x.reversed42);
  const reversed43 = sum((x) => x.reversed43);
  const payable42 = sum((x) => x.payable42);
  const payable43 = sum((x) => x.payable43);
  if (HEADS.some((h) => reversed42[h] < -0.005)) warnings.push('The Rule 42 part reversed comes out below nil in some period: the capital goods share taken upfront is more than that period\'s carpet reversal. Type the Rule 42 / 43 parts reversed for that period.');
  return {
    on: true,
    computed42: round(add(...worked42)),
    computed43: round(add(...worked43)),
    typed42: !!input.typed42,
    typed43: !!input.typed43,
    typedLess: input.periods.map((_, n) => round(sub(add(dues42[n], dues43[n]), add(worked42[n], worked43[n])))),
    periods,
    due42: sum((x) => x.due42),
    due43: sum((x) => x.due43),
    reversed42,
    reversed43,
    payable42,
    payable43,
    held42: round(held42),
    held43: round(held43),
    interest: sum((x) => x.interest),
    interestTo: to.iso,
    interestToEntered: to.entered,
    interestLines,
    t7C: input.typed42 ?? round(add(reversed42, payable42)),
    t7D: input.typed43 ?? round(add(reversed43, payable43)),
    postingPeriod: input.postingPeriod,
    warnings,
  };
}

/** When the carpet working took effect: workings locked before it keep 7C / 7D / 7E as reviewed. */
export const CARPET_FROM = '2026-12-18T14:00:00Z';

export function carpetLegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(CARPET_FROM).getTime();
}

// ─── The books' own reversal (Kunal, 30 Dec 2026; docs/GSTR9_9C_WORKINGS.md §48) ─────────────────

/** Workings locked before this compare the books with the GSTR-3B before the residential-area reversal, as reviewed. */
export const CARPET_BOOKS_FROM = '2026-12-30T14:00:00Z';

export function carpetBooksLegacyFor(period: { status?: string | null; locked_at?: string | null } | null | undefined): boolean {
  if (!period || period.status !== 'locked') return false;
  if (!period.locked_at) return true;
  return new Date(period.locked_at).getTime() < new Date(CARPET_BOOKS_FROM).getTime();
}

/**
 * The part of a period's books reversal that does not follow its months' ITC: the engine adds E ÷ F × each month's own
 * books ITC. Same rule as `due` (E ÷ F × C2 + T2 + Te): credit out of C2 is taken back out at E ÷ F, T2 is reversed in
 * full and Rule 43 adds Te. `posted` is the completion working's reversal posted in the period's GSTR-3B.
 */
export function carpetBooksReversal(p: { ratio: number; te: Tax }, chain: { cg: Tax; t1: Tax; t2: Tax; t3: Tax; t4: Tax }, posted: Tax): Tax {
  return sub(add(chain.t2, pos(p.te), posted), scale(add(chain.cg, chain.t1, chain.t2, chain.t3, chain.t4), p.ratio));
}

const WORD = { i: 'IGST', c: 'CGST', s: 'SGST', x: 'Cess' } as const;
/** GSTR-9C Table 13: the part of 12F that is the residential-area reversal, in the characters the utility takes. */
export function reasonCarpetBooks(t: Tax, financialYear: string, [books, row]: readonly [string, string] = ['Table 12A', 'Table 12F']): string | null {
  const heads = HEADS.filter((h) => Math.abs(t[h]) >= 0.005)
    .map((h) => `${WORD[h]} ${t[h].toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`).join(', ');
  if (!heads) return null;
  return `ITC attributable to the residential carpet area for FY ${financialYear} (${heads}) is reversed under rules 42 and 43 and reported in Table 7 of GSTR-9. The books in ${books} show ITC before this reversal, so it appears in ${row}.`;
}
