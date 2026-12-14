// Computed grounds for an appeal (Phase 5 of the drafting redesign, 16 December
// 2026; §43 of docs/NOTICES_LITIGATION_POSITIONS.md). Worked out in code and
// handed to the model as facts, so a draft never guesses a date:
//
//  * limitation: the last day for the order under section 73(10) or 74(10)
//    for the financial year (with the extensions of notifications 13/2022,
//    9/2023 and 56/2023 under section 168A for section 73, FY 2017-18 to
//    2019-20), the last day for the show cause notice (three months before
//    under 73(2), six under 74(2)), and section 74A from FY 2024-25 (notice
//    within 42 months of the annual return's due date, order within 12 months
//    of the notice, six more on extension), each tested against the notice's
//    and the order's own dates; under 74 the 73 limits too (section 75(2));
//  * section 75(7) (the order above the notice) and 75(4) (no hearing on record);
//  * for a disallowance of input tax credit, the burden of section 155 and the
//    documents that discharge it, against the evidence the case holds.
//
// The table below is the same as gst_limitation_years (20261026100000, signed
// off under Notices · Settings → Law rules); a row the database gives wins.

import { addMonths } from '../_shared/appealStage.ts';

// deno-lint-ignore no-explicit-any
type J = any;

export interface LimitationYear {
  fy: string;
  annual_return_due: string;
  annual_return_note?: string | null;
  s73_order_by: string | null;
  s73_basis: string | null;
  s74_order_by: string | null;
  s74a_scn_by: string | null;
}

export const LIMITATION_YEARS: LimitationYear[] = [
  { fy: '2017-18', annual_return_due: '2020-02-05', annual_return_note: 'GSTR 9 due 3, 5 or 7 February 2020 by State group (notification 6/2020)', s73_order_by: '2023-12-31', s73_basis: 'section 168A, notifications 13/2022 and 9/2023', s74_order_by: '2025-02-05', s74a_scn_by: null },
  { fy: '2018-19', annual_return_due: '2020-12-31', s73_order_by: '2024-04-30', s73_basis: 'section 168A, notifications 9/2023 and 56/2023', s74_order_by: '2025-12-31', s74a_scn_by: null },
  { fy: '2019-20', annual_return_due: '2021-03-31', s73_order_by: '2024-08-31', s73_basis: 'section 168A, notifications 9/2023 and 56/2023', s74_order_by: '2026-03-31', s74a_scn_by: null },
  { fy: '2020-21', annual_return_due: '2022-02-28', s73_order_by: '2025-02-28', s73_basis: 'section 73(10)', s74_order_by: '2027-02-28', s74a_scn_by: null },
  { fy: '2021-22', annual_return_due: '2022-12-31', s73_order_by: '2025-12-31', s73_basis: 'section 73(10)', s74_order_by: '2027-12-31', s74a_scn_by: null },
  { fy: '2022-23', annual_return_due: '2023-12-31', s73_order_by: '2026-12-31', s73_basis: 'section 73(10)', s74_order_by: '2028-12-31', s74a_scn_by: null },
  { fy: '2023-24', annual_return_due: '2024-12-31', s73_order_by: '2027-12-31', s73_basis: 'section 73(10)', s74_order_by: '2029-12-31', s74a_scn_by: null },
];

const ISO = /^\d{4}-\d{2}-\d{2}/;
const isoOf = (v: unknown): string | null => (typeof v === 'string' && ISO.test(v) ? v.slice(0, 10) : null);
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** n months on (or back); the last day of a month stays the last day (30 April − 3 months = 31 January). */
export function shiftMonths(iso: string, n: number): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  if (d === lastDay(y, m)) {
    const t = new Date(Date.UTC(y, m - 1 + n, 1));
    return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), lastDay(t.getUTCFullYear(), t.getUTCMonth() + 1))).toISOString().slice(0, 10);
  }
  return addMonths(iso, n);
}

/** "2019-20", "2019-2020", "FY 2019-20", "2019/20" → "2019-20"; a date → its financial year. */
export function fyOf(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const d = isoOf(v.trim());
  if (d) {
    const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7));
    const s = m >= 4 ? y : y - 1;
    return `${s}-${String((s + 1) % 100).padStart(2, '0')}`;
  }
  const m = v.match(/(20\d{2})\s*[-/–]\s*(\d{2,4})/) ?? v.match(/(20\d{2})(\d{2})\b/);
  if (!m) return null;
  const s = Number(m[1]);
  const e = Number(m[2].slice(-2));
  return e === (s + 1) % 100 ? `${s}-${String(e).padStart(2, '0')}` : null;
}

/** Every financial year named in a string such as "2018-19, 2019-20". */
export function fysIn(v: unknown): string[] {
  if (typeof v !== 'string') return [];
  return [...new Set([...v.matchAll(/20\d{2}\s*[-/–]\s*\d{2,4}/g)].map((m) => fyOf(m[0])).filter((x): x is string => !!x))];
}

/** The year's row: the database's when given, else the table, else the statutory rule from the annual return's usual due date. */
export function limitationYear(fy: string, rows: J[] = []): LimitationYear | null {
  const db = rows.find((r) => r?.fy === fy && isoOf(r?.annual_return_due));
  if (db) {
    return {
      fy, annual_return_due: isoOf(db.annual_return_due) as string, annual_return_note: db.annual_return_note ?? null,
      s73_order_by: isoOf(db.s73_order_by), s73_basis: db.s73_basis ?? null, s74_order_by: isoOf(db.s74_order_by), s74a_scn_by: isoOf(db.s74a_scn_by),
    };
  }
  const t = LIMITATION_YEARS.find((r) => r.fy === fy);
  if (t) return t;
  const s = Number(fy.slice(0, 4));
  if (!Number.isFinite(s) || s < 2017) return null;
  const due = `${s + 1}-12-31`;
  if (s >= 2024) return { fy, annual_return_due: due, s73_order_by: null, s73_basis: null, s74_order_by: null, s74a_scn_by: shiftMonths(due, 42) };
  return { fy, annual_return_due: due, s73_order_by: shiftMonths(due, 36), s73_basis: 'section 73(10)', s74_order_by: shiftMonths(due, 60), s74a_scn_by: null };
}

export type Section = '73' | '74' | '74A';

/** The section a proceeding runs under, from "73(9)", "Section 74", "74A(5)"…; FY 2024-25 on is always 74A. */
export function sectionOf(texts: unknown[], fy: string | null): Section | null {
  if (fy && Number(fy.slice(0, 4)) >= 2024) return '74A';
  for (const t of texts) {
    const s = typeof t === 'string' ? t.toUpperCase() : '';
    if (/\b74\s*A\b/.test(s)) return '74A';
    if (/\b74\b/.test(s)) return '74';
    if (/\b73\b/.test(s)) return '73';
  }
  return null;
}

export interface LimitationTest {
  fy: string;
  section: Section | null;
  annual_return_due: string;
  scn_date: string | null;
  order_date: string | null;
  scn_by: string | null;
  order_by: string | null;
  /** Without the section 168A extensions (section 73 only). */
  statutory_order_by: string | null;
  scn_in_time: boolean | null;
  order_in_time: boolean | null;
  findings: string[];
}

const words = (iso: string | null) => {
  if (!iso) return 'not known';
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m - 1]} ${y}`;
};

/** Tests one financial year's limitation against the notice's and the order's dates. */
export function limitationTest(q: { fy: string; section: Section | null; scnDate?: string | null; orderDate?: string | null; rows?: J[] }): LimitationTest | null {
  const y = limitationYear(q.fy, q.rows ?? []);
  if (!y) return null;
  const scn = isoOf(q.scnDate ?? null), ord = isoOf(q.orderDate ?? null);
  const section: Section | null = q.section ?? (Number(q.fy.slice(0, 4)) >= 2024 ? '74A' : null);
  const f: string[] = [];
  let scnBy: string | null = null, orderBy: string | null = null, statutory: string | null = null;
  if (section === '74A') {
    scnBy = y.s74a_scn_by ?? shiftMonths(y.annual_return_due, 42);
    orderBy = scn ? shiftMonths(scn, 12) : null;
    f.push(`FY ${q.fy}: section 74A applies. The annual return was due on ${words(y.annual_return_due)}; the show cause notice had to issue by ${words(scnBy)} (42 months, section 74A(2)); the order within 12 months of the notice${orderBy ? `, by ${words(orderBy)}` : ''}, extendable by up to 6 months by a higher officer (proviso to section 74A(7)): check whether an extension was recorded.`);
  } else if (section === '74') {
    orderBy = y.s74_order_by ?? shiftMonths(y.annual_return_due, 60);
    scnBy = shiftMonths(orderBy, -6);
    f.push(`FY ${q.fy}: section 74. The annual return was due on ${words(y.annual_return_due)}; the order had to issue by ${words(orderBy)} (five years, section 74(10)) and the show cause notice at least six months earlier, by ${words(scnBy)} (section 74(2)). The section 168A notifications extended only section 73.`);
  } else {
    orderBy = y.s73_order_by ?? shiftMonths(y.annual_return_due, 36);
    statutory = shiftMonths(y.annual_return_due, 36);
    scnBy = shiftMonths(orderBy, -3);
    const ext = statutory !== orderBy;
    f.push(`FY ${q.fy}: ${section ? 'section 73' : 'section not recorded, tested under section 73'}. The annual return was due on ${words(y.annual_return_due)}${y.annual_return_note ? ` (${y.annual_return_note})` : ''}; three years under section 73(10) end on ${words(statutory)}${ext ? `, extended to ${words(orderBy)} by ${y.s73_basis}` : ''}. The show cause notice had to issue at least three months before, by ${words(scnBy)} (section 73(2)).`);
  }
  const scnOk = scn && scnBy ? scn <= scnBy : null;
  const ordOk = ord && orderBy ? ord <= orderBy : null;
  if (scn) f.push(`The show cause notice is dated ${words(scn)}: ${scnOk === false ? `after the last day, ${words(scnBy)}. A ground: the notice is time barred and the proceedings without jurisdiction.` : scnOk ? 'within time.' : 'its last day is not known.'}`);
  else f.push('The date of the show cause notice is not on record: get it before taking or leaving a limitation ground.');
  if (ord) {
    f.push(`The order is dated ${words(ord)}: ${ordOk === false ? `after the last day, ${words(orderBy)}. A ground: the order is time barred${section === '74A' ? '' : ' and the proceedings are deemed concluded (section 75(10))'}.` : ordOk ? 'within time.' : 'its last day is not known.'}`);
  }
  if (section === '73' || section === null) {
    if (statutory && orderBy && statutory !== orderBy) {
      const scnLate = !!(scn && scn > shiftMonths(statutory, -3));
      const ordLate = !!(ord && ord > statutory);
      if (scnLate || ordLate) {
        f.push(`The ${ordLate ? 'order' : 'notice'} is beyond the three years of section 73(10) itself and stands only by the extension of ${y.s73_basis}. Consider a ground that the extension under section 168A is not valid for this purpose (force majeure, the recommendation of the Council); the partner confirms the current position of the High Courts and the Supreme Court before it is pleaded.`);
      }
    }
  }
  if (section === '74') {
    const y73 = y.s73_order_by ?? shiftMonths(y.annual_return_due, 36);
    const s73 = shiftMonths(y73, -3);
    const barred73 = (scn && scn > s73) || (ord && ord > y73);
    f.push(`Under section 74 the department must prove fraud, wilful misstatement or suppression to evade tax. If it is not established, the demand falls to section 73 (section 75(2)), whose limits for FY ${q.fy} are a notice by ${words(s73)} and an order by ${words(y73)}${barred73 ? ': on those limits this demand is time barred, a ground to plead' : ''}.`);
  }
  return { fy: q.fy, section, annual_return_due: y.annual_return_due, scn_date: scn, order_date: ord, scn_by: scnBy, order_by: orderBy, statutory_order_by: statutory, scn_in_time: scnOk, order_in_time: ordOk, findings: f };
}

const normForm = (s: unknown) => String(s ?? '').toUpperCase().replace(/[\s_–-]+/g, '');

/** The show cause notice of the case: the earliest DRC 01 (never 01A, 01B or 01C). */
export function scnOf(ctx: J): J | null {
  const list = (Array.isArray(ctx?.notices) ? ctx.notices : []).filter((n: J) => normForm(n?.form_code) === 'DRC01' && isoOf(n?.issue_date));
  list.sort((a: J, b: J) => String(a.issue_date).localeCompare(String(b.issue_date)));
  return list[0] ?? null;
}

export const ITC_HINT = /\b(input tax credit|ITC)\b/i;

/** Whether the order disallows input tax credit: an ITC issue code, or the order says so. */
export function isItcCase(ctx: J): boolean {
  const codes = (Array.isArray(ctx?.issues) ? ctx.issues : []).map((i: J) => String(i?.issue_code ?? ''));
  if (codes.some((c: string) => c.startsWith('ITC_'))) return true;
  return ITC_HINT.test(`${ctx?.order?.reading ?? ''} ${ctx?.order?.description ?? ''} ${(ctx?.appeal?.issues ?? []).join(' ')}`);
}

const ITC_PROOF: { key: string; doc: string; law: string; match: RegExp }[] = [
  { key: 'invoice', doc: 'tax invoices or debit notes of the supplier', law: 'section 16(2)(a), rule 36(1)', match: /invoice|bill/i },
  { key: 'receipt', doc: 'proof of receipt of the goods or services (e way bills, lorry receipts, goods received notes, delivery challans, stock register)', law: 'section 16(2)(b)', match: /e ?way|lorry|transport|delivery|grn|receipt of goods|stock/i },
  { key: 'payment', doc: 'payment of the value and tax to the supplier within 180 days (bank statements, ledger of the supplier)', law: 'second proviso to section 16(2), rule 37', match: /bank|payment|paid|ledger/i },
  { key: 'books', doc: 'the purchase register and the books of account recording the credit', law: 'section 16(1), section 35', match: /register|books|ledger|tally/i },
  { key: 'twob', doc: 'GSTR 2A or GSTR 2B showing the invoices', law: 'section 16(2)(aa) (from 1 January 2022), rule 36(4) before it', match: /2a|2b|gstr ?2/i },
  { key: 'supplier', doc: "the supplier's GSTR 1 and GSTR 3B filed and its registration active on the invoice date (portal search), or an affidavit or certificate of the supplier", law: 'section 16(2)(c)', match: /supplier|gstr ?1|gstr ?3b|affidavit|certificate|registration/i },
];

const CODE_WORDS: Record<string, string> = {
  ITC_CANCELLED_SUPPLIER: 'the supplier\'s registration was cancelled: show it was active on the invoice date, or that the cancellation was later and not retrospective as against a bona fide recipient',
  ITC_NONFILER: 'the supplier did not file or pay: show genuine purchase, payment and receipt; the recipient cannot control the supplier\'s compliance, and the department\'s remedy is first against the supplier',
  ITC_2A_V_3B: 'credit above GSTR 2A: for periods before 1 January 2022 section 16(2)(aa) did not apply; the documents of section 16(2) prove the claim',
  ITC_2B_V_3B: 'credit above GSTR 2B: reconcile invoice by invoice; a later reflection, an amendment or a missed upload by the supplier explains the difference',
  ITC_16_4: 'credit after the time of section 16(4): consider section 16(5) and 16(6) (inserted with effect from 1 July 2017) for FY 2017-18 to 2020-21',
  ITC_17_5: 'blocked credit under section 17(5): show the supply falls outside the clause or is in the course of furtherance of business as the clause allows',
};

/** The burden of section 155 and what discharges it, against the case's evidence. */
export function itcBurden(ctx: J): string[] {
  if (!isItcCase(ctx)) return [];
  const evidence = (Array.isArray(ctx?.documents) ? ctx.documents : []).filter((d: J) => d?.evidence)
    .map((d: J) => `${d.title ?? ''} ${d.evidence ?? ''} ${d.doc_kind ?? ''}`);
  const out = ['Section 155 of the CGST Act, 2017 puts on the person claiming input tax credit the burden of proving the eligibility. Write a reasoned section showing the burden is discharged, document by document, and that once discharged the onus moves to the department to show why the credit is not admissible.'];
  for (const p of ITC_PROOF) {
    const held = evidence.filter((e: string) => p.match.test(e));
    out.push(`${p.doc} (${p.law}): ${held.length ? `on record (${held.slice(0, 3).map((h: string) => h.trim().slice(0, 80)).join('; ')})` : 'not on record: list it as information needed from the client'}.`);
  }
  const codes = [...new Set((Array.isArray(ctx?.issues) ? ctx.issues : []).map((i: J) => String(i?.issue_code ?? '')))];
  for (const c of codes) if (CODE_WORDS[c as string]) out.push(`Issue ${c}: ${CODE_WORDS[c as string]}.`);
  return out;
}

/** Section 75(7) and 75(4) against the record. */
export function s75Checks(ctx: J): string[] {
  const out: string[] = [];
  const scn = scnOf(ctx);
  const orderAmt = Number(ctx?.order?.amount_of_demand ?? ctx?.appeal?.disputed_total ?? 0);
  const scnAmt = Number(scn?.amount_of_demand ?? 0);
  if (scn && scnAmt > 0 && orderAmt > scnAmt) {
    out.push(`Section 75(7): the order confirms Rs. ${orderAmt.toLocaleString('en-IN')} against Rs. ${scnAmt.toLocaleString('en-IN')} in the show cause notice of ${words(isoOf(scn.issue_date))}. The amount of tax, interest and penalty demanded in the order cannot exceed the notice, nor rest on grounds other than those in it: a ground, to be checked head by head.`);
  }
  const checks = Array.isArray(ctx?.order_checks) ? ctx.order_checks : [];
  const hearingKnown = (Array.isArray(ctx?.notices) ? ctx.notices : []).some((n: J) => n?.hearing_date)
    || (Array.isArray(ctx?.documents) ? ctx.documents : []).some((d: J) => /hearing/i.test(`${d?.doc_kind ?? ''} ${d?.title ?? ''}`))
    || (Array.isArray(ctx?.hearings) ? ctx.hearings : []).length > 0;
  if (!hearingKnown && !checks.some((k: J) => String(k?.law ?? '').includes('75(4)'))) {
    out.push('Section 75(4): no personal hearing is on record before the order. An opportunity of hearing must be granted where requested in writing or where an adverse decision is contemplated, and up to three adjournments (section 75(5)): if none was granted, a ground of natural justice; confirm with the client.');
  }
  return out;
}

/** Every computed fact for the model, with the limitation tests for the record. */
export function computedGrounds(ctx: J): { limitation: LimitationTest[]; s75: string[]; itc: string[]; lines: string[] } {
  const o = ctx?.order ?? {}, a = ctx?.appeal ?? {};
  const scn = scnOf(ctx);
  let fys = [fyOf(o.financial_year), ...fysIn(o.financial_year)].filter((x): x is string => !!x);
  if (!fys.length && o.period_from) fys = [fyOf(o.period_from)].filter((x): x is string => !!x);
  if (!fys.length && scn) fys = [fyOf(scn.financial_year), ...fysIn(scn.financial_year)].filter((x): x is string => !!x);
  if (!fys.length) fys = fysIn(ctx?.case?.financial_years);
  fys = [...new Set(fys)].slice(0, 6);
  const refund = a.subject === 'refund';
  const orderDate = isoOf(a.order_date) ?? isoOf(o.issue_date);
  const limitation = refund ? [] : fys.map((fy) => limitationTest({
    fy, section: sectionOf([o.section_of_law, scn?.section_of_law, o.description], fy),
    scnDate: scn?.issue_date ?? null, orderDate, rows: Array.isArray(ctx?.limitation_years) ? ctx.limitation_years : [],
  })).filter((x): x is LimitationTest => !!x);
  const s75 = refund ? [] : s75Checks(ctx);
  const itc = refund ? [] : itcBurden(ctx);
  const lines: string[] = [];
  if (limitation.length) lines.push('Limitation, computed from the record (dates are facts; plead a ground only where a date fails):', ...limitation.flatMap((l) => l.findings.map((x) => `- ${x}`)));
  else if (!refund) lines.push('Limitation: the financial year of the demand is not on record, so it could not be tested. Ask for it, and test section 73(10) or 74(10) before the grounds are settled.');
  if (s75.length) lines.push('Section 75 checks:', ...s75.map((x) => `- ${x}`));
  if (itc.length) lines.push('Input tax credit, the burden of proof:', ...itc.map((x) => `- ${x}`));
  return { limitation, s75, itc, lines };
}
