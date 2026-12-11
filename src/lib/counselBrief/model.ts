// Counsel brief (the firm, 11 December 2026): one notice case laid out for the
// counsel who will take it to the High Court or the Supreme Court. One plain
// model, assembled here from what the case page already loads (load.ts reads
// it from the database); the PDF, the Excel and the Word file all render this
// model and nothing else, so the three never disagree.
//
// Pure: no Supabase, no DOM, no '@/' imports at run time (type imports are
// erased), so scripts/verify-counsel-brief.mjs runs it under node.
//
// Two rules hold throughout:
//   - A stored file is never named by its storage address. Every annexure link
//     goes through the caller's `linkOf` (docHrefAbsolute: the /d/<id> short
//     link), and anything that still looks like a storage address is dropped
//     and the paper marked "Not on file".
//   - Nothing is guessed. A date not on the paper is listed under "Undated
//     papers", a paper not downloaded or not read is listed under the gaps,
//     and a point for counsel is shown only when the record supports it.
import { demandHeads, HEADS, HEAD_LABEL, type Head } from '../noticePayToClose.ts';
import type { CaseItemFacts, KeyDate, OverviewKey, OverviewValue } from '@/lib/noticeCases';

// ── Input: what the loader gathers ─────────────────────────────────────────

/** A paper of the case (notice_case_items). `kind` is open: new kinds (reply, payment, hearing) are listed as they come. */
export interface BriefItem {
  kind: string;
  id: string;
  from: string | null;
  date: string | null;
  label: string;
  reference: string | null;
  section: string | null;
  own_key?: string | null;
  pdf_url: string | null;
  attachments: { label?: string; url?: string }[] | null;
  ai: { title?: string | null; summary: string | null; status?: string | null; reason_class?: string | null } | null;
  notice_read?: { status: string; summary: string | null } | null;
  facts?: CaseItemFacts | null;
}

/** A notice of the case as gst_notices holds it (the demand per head lives there). */
export interface BriefNotice {
  id: string;
  form_code: string | null;
  reference_number: string | null;
  issue_date: string | null;
  section_of_law: string | null;
  financial_year: string | null;
  period_from: string | null;
  period_to: string | null;
  demand: unknown;
  amount_of_demand: number | null;
  hearing_date: string | null;
  reply_date: string | null;
  order_date: string | null;
  order_number: string | null;
}

export interface BriefPayment { kind: string; drc03_arn: string | null; amount: number; paid_on: string | null; note?: string | null }

export interface BriefChainMember {
  case_key: string;
  case_id: string | null;
  /** "Appeal · APL-01", from caseLabel. */
  label: string;
  /** "Appeal against the DRC-07 order ZD… of 12 Mar 2025", from describeLink; null for the root. */
  relation: string | null;
  stage: string | null;
  is_open: boolean;
  first_date: string | null;
  last_date: string | null;
  financial_year: string | null;
  amount: number | null;
  this_case: boolean;
}

export interface BriefAppeal {
  appeal_key: string;
  status: string;
  arn?: string;
  filed_on?: string;
  order_ref?: string;
  order_date?: string;
  order_form?: string;
  last_day?: string;
  forum?: string;
  disputed_tax?: number;
  predeposit?: number;
  predeposit_pct?: number;
}

export interface BriefOrderCheck { status: string; title: string; detail: string; law: string; ground: string | null }
export interface BriefAppealDraft { appeal_key: string; doc_type: string; label: string; version: number; status: string; body: string }
export interface BriefUnread { title: string; reason: string }

export interface BriefInput {
  /** Today in IST (YYYY-MM-DD): statuses are judged against it. */
  today: string;
  /** When the brief was made (shown as is). */
  preparedOn: string;
  preparedBy: string | null;
  client: { name: string; gstin: string | null };
  case: {
    case_key: string; case_id: string | null; form_code: string | null; title: string | null;
    stage_label: string | null; financial_years: string | null; waiting_on: string | null; is_open: boolean;
    next_due: string | null; next_hearing: string | null; exposure: number | null; amount_of_demand: number | null;
  };
  items: BriefItem[];
  keyDates: KeyDate[];
  overview: { fields: Partial<Record<OverviewKey, OverviewValue>>; forms: string[]; summaries: { title: string | null; summary: string; date: string | null; from: string }[] };
  notices: BriefNotice[];
  payments: BriefPayment[];
  chain: BriefChainMember[];
  appeals: BriefAppeal[];
  /** The appeal the Appeal side shows (its drafts are included), else null. */
  selectedAppeal: string | null;
  orderChecks: BriefOrderCheck[];
  appealDrafts: BriefAppealDraft[];
  unread: BriefUnread[];
  /** A stored file's address → its absolute /d/<id> short link (docHrefAbsolute). */
  linkOf: (url: string) => string;
}

// ── Output: the brief ──────────────────────────────────────────────────────

export interface DateRow {
  date: string | null;
  form: string;
  reference: string;
  from: string;
  particulars: string;
  annexure: string;
}
export type LimitStatus = 'Met' | 'Open' | 'Overdue' | 'Passed';
export interface LimitRow { date: string; title: string; law: string; status: LimitStatus; ground: boolean; detail: string }
export interface Provision { provision: string; kind: 'Section' | 'Rule' | 'Form'; where: string }
export interface DemandCompareRow { head: string; component: string; scn: number | null; order: number | null }
export interface DemandRow { source: string; head: string; tax: number; interest: number; penalty: number; total: number }
export interface MoneyRow { date: string | null; kind: string; reference: string; amount: number; note: string }
export interface GroundRow { source: string; ground: string; law: string }
export interface GapRow { paper: string; date: string | null; problem: string }
export interface AnnexureRow { no: string; date: string | null; description: string; link: string | null }
export interface CounselPoint { key: 'limitation_extension' | 's75_4_hearing' | 's128a_waiver'; title: string; text: string }

export interface CounselBrief {
  title: string;
  fileBase: string;
  preparedOn: string;
  preparedBy: string;
  /** The identification strip and the cover (label, value). */
  identification: { label: string; value: string }[];
  kpis: { label: string; value: string | number; note?: string; tone?: 'good' | 'warn' | 'bad' | 'info' | 'muted' }[];
  synopsis: { subject: string; summaries: { date: string | null; title: string; text: string }[] };
  provisions: Provision[];
  demandCompare: { scnRef: string | null; orderRef: string | null; rows: DemandCompareRow[] };
  dates: DateRow[];
  undated: DateRow[];
  limits: LimitRow[];
  demand: DemandRow[];
  money: MoneyRow[];
  chain: BriefChainMember[];
  grounds: GroundRow[];
  gaps: GapRow[];
  annexures: AnnexureRow[];
  points: CounselPoint[];
  appealDrafts: BriefAppealDraft[];
}

// ── Helpers ────────────────────────────────────────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const iso = (v: string | null | undefined): string | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? ''));
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
};
/** "05 Oct 2026". */
export const fmtD = (v: string | null | undefined): string => {
  const d = iso(v);
  if (!d) return '';
  const [y, m, day] = d.split('-');
  return `${day} ${MONTHS[Number(m) - 1]} ${y}`;
};
const inr = (n: number) => `Rs. ${Math.round(n).toLocaleString('en-IN')}`;
const clean = (s: string | null | undefined) => String(s ?? '').replace(/\s+/g, ' ').trim();
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(/[^0-9.-]/g, '')) : 0;
  return Number.isFinite(n) ? n : 0;
};

/** A storage address (or anything naming the backend): never printed. */
export const STORAGE_RE = /supabase\.co|\/storage\/v1\//i;

/** "2019-20" from "2019-20", "2019-2020", "FY 2019-20". */
export function fyKey(fy: string | null | undefined): string | null {
  const m = /(\d{4})\D{1,3}(\d{2,4})/.exec(String(fy ?? ''));
  if (!m) return null;
  return `${m[1]}-${m[2].slice(-2)}`;
}

const FORM_RE = /\b(DRC|ASMT|ADT|APL|RFD|REG|PMT|GSTR|SPL|MOV|CMP|ITC|INS)[\s-]?(\d{1,2}[A-C]?)\b/gi;
/** Every form code a text names, as "DRC-01". */
export function formsIn(text: string | null | undefined): string[] {
  const out: string[] = [];
  for (const m of String(text ?? '').matchAll(FORM_RE)) {
    const code = `${m[1].toUpperCase()}-${m[2].length === 1 ? `0${m[2]}` : m[2].toUpperCase()}`;
    if (!out.includes(code)) out.push(code);
  }
  return out;
}

const ORDER_FORMS = new Set(['DRC-07', 'DRC-08', 'APL-04', 'APL-05', 'RFD-06', 'RFD-08', 'REG-19', 'ASMT-13', 'ASMT-14', 'ASMT-15', 'ASMT-16', 'ASMT-17']);
const SCN_FORMS = new Set(['DRC-01', 'DRC-01A', 'ASMT-10', 'ADT-02', 'RFD-08', 'REG-17', 'REG-31']);

// ── Legal provisions ───────────────────────────────────────────────────────

/**
 * The provisions a section_of_law text names, normalised: "73(1)" →
 * "Section 73(1) CGST Act"; "Rule 142(1)(a)" → "Rule 142(1)(a) CGST Rules";
 * "s.16(2)(c) r/w 74" → two sections. IGST named in the text makes it the IGST Act.
 */
export function parseProvisions(text: string | null | undefined): { provision: string; kind: 'Section' | 'Rule' }[] {
  const raw = clean(text);
  if (!raw) return [];
  const igst = /\bIGST\b/i.test(raw);
  const act = igst ? 'IGST Act' : 'CGST Act';
  const out: { provision: string; kind: 'Section' | 'Rule' }[] = [];
  const push = (p: { provision: string; kind: 'Section' | 'Rule' }) => { if (!out.some((x) => x.provision === p.provision)) out.push(p); };
  // Rules first, then take them out so their numbers are not read as sections.
  let rest = raw.replace(/\brules?\s*(\d{1,3}[A-Z]?)((?:\s*\(\s*[0-9a-z]{1,4}\s*\))*)/gi, (_, n: string, sub: string) => {
    push({ provision: `Rule ${n.toUpperCase()}${sub.replace(/\s+/g, '')} CGST Rules`, kind: 'Rule' });
    return ' ';
  });
  // Years, amounts and act names are not sections.
  rest = rest.replace(/\b(19|20)\d{2}\b/g, ' ').replace(/\b(CGST|SGST|IGST|UTGST|GST)\b/gi, ' ');
  for (const m of rest.matchAll(/(?:^|[^\w.])(?:sections?|secs?\.?|u\/s\.?|s\.)?\s*(\d{1,3}[A-Z]?)((?:\s*\(\s*[0-9a-z]{1,4}\s*\))*)/gi)) {
    const n = Number.parseInt(m[1], 10);
    if (!(n >= 1 && n <= 174)) continue;
    push({ provision: `Section ${m[1].toUpperCase()}${m[2].replace(/\s+/g, '')} ${act}`, kind: 'Section' });
  }
  return out;
}

const provisionOrder = (p: Provision) => {
  const kind = p.kind === 'Section' ? 0 : p.kind === 'Rule' ? 1 : 2;
  const m = /(\d+)([A-Z]?)/.exec(p.provision);
  return [kind, m ? Number(m[1]) : 999, m?.[2] ?? '', p.provision] as const;
};

/** Every provision and form the case's papers name, each once; a bare section is dropped when a sub-section of it is listed. */
export function gatherProvisions(sources: { text: string | null | undefined; where: string }[], forms: string[]): Provision[] {
  const map = new Map<string, Provision>();
  const add = (provision: string, kind: Provision['kind'], where: string) => {
    const key = provision.toUpperCase();
    const hit = map.get(key);
    if (!hit) map.set(key, { provision, kind, where });
    else if (where && !hit.where.split('; ').includes(where)) hit.where = `${hit.where}; ${where}`;
  };
  for (const s of sources) for (const p of parseProvisions(s.text)) add(p.provision, p.kind, s.where);
  for (const f of forms) add(`Form GST ${f}`, 'Form', '');
  // "Section 73 CGST Act" is implied by "Section 73(1) CGST Act".
  for (const [k, p] of [...map]) {
    if (p.kind === 'Form' || /\(/.test(p.provision)) continue;
    const base = p.provision.replace(/ (CGST|IGST) (Act|Rules)$/, '');
    if ([...map.values()].some((o) => o !== p && o.provision.startsWith(`${base}(`) && o.provision.endsWith(p.provision.slice(base.length)))) map.delete(k);
  }
  return [...map.values()].sort((a, b) => {
    const x = provisionOrder(a); const y = provisionOrder(b);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
    return 0;
  });
}

// ── Points for counsel ─────────────────────────────────────────────────────

/**
 * s.73(10) as it stood before Notifications 9/2023 and 56/2023 extended it:
 * the last day for an order (13/2022 for FY 2017-18; three years from the
 * annual return's due date for 2018-19 and 2019-20). A show cause notice was
 * due three months earlier (s.73(2)).
 */
export const ORIGINAL_S73_10: Record<string, string> = {
  '2017-18': '2023-09-30',
  '2018-19': '2023-12-31',
  '2019-20': '2024-03-31',
};
const minusMonths = (d: string, n: number) => {
  const [y, m, day] = d.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 - n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 - n, Math.min(day, last))).toISOString().slice(0, 10);
};

export function counselPoints(x: {
  fys: string[]; scnDate: string | null; orderDate: string | null; hasOrder: boolean; hearingBeforeOrder: boolean;
  s73: boolean; spl: string[];
}): CounselPoint[] {
  const out: CounselPoint[] = [];
  const early = x.fys.filter((f) => ORIGINAL_S73_10[f]);
  const late = early.filter((f) => {
    const orderBy = ORIGINAL_S73_10[f];
    return (x.orderDate && x.orderDate > orderBy) || (x.scnDate && x.scnDate > minusMonths(orderBy, 3));
  });
  if (late.length) {
    const f = late[0];
    out.push({
      key: 'limitation_extension',
      title: 'Limitation extended by Notifications 9/2023 and 56/2023',
      text: `For FY ${f} the order was due by ${fmtD(ORIGINAL_S73_10[f])} under s.73(10) as it stood before Notifications 9/2023-CT and 56/2023-CT `
        + `(the show cause notice three months earlier). ${x.scnDate ? `The show cause notice is dated ${fmtD(x.scnDate)}` : 'No show cause notice date is on record'}`
        + `${x.orderDate ? ` and the order ${fmtD(x.orderDate)}` : ''}, so the proceeding rests on the extension. The validity of those notifications is pending before `
        + 'the Supreme Court (HCC-SEW-MEIL-AAG JV, SLP(C) 4240/2025), after the High Courts differed. Consider taking the ground and seeking that the matter be tagged or kept pending.',
    });
  }
  if (x.hasOrder && !x.hearingBeforeOrder) {
    out.push({
      key: 's75_4_hearing',
      title: 'No personal hearing on record before the order (s.75(4))',
      text: 'No hearing or adjournment before the order is on record. s.75(4) requires an opportunity of hearing where a request is made in writing or an adverse decision is '
        + 'contemplated; the Gujarat High Court (Komal Jayeshbhai Hemavat v STO) set aside an order passed without one. Confirm from the client and the portal that no hearing '
        + 'notice was issued before relying on it.',
    });
  }
  const waiverYears = x.fys.filter((f) => ORIGINAL_S73_10[f]);
  if (x.s73 && waiverYears.length) {
    out.push({
      key: 's128a_waiver',
      title: 'Waiver of interest and penalty under s.128A',
      text: `A demand under s.73 for FY ${waiverYears.join(', ')} could have its interest and penalty waived on payment of the tax under s.128A; the window to pay closed on `
        + `30 Jun 2025 (Notification 21/2024-CT, Rule 164). Check the SPL-01 / SPL-02 status before advising.`
        + (x.spl.length ? ` On record: ${x.spl.join(', ')}.` : ' No SPL-01 or SPL-02 is on record in this case.'),
    });
  }
  return out;
}

// ── Assembly ───────────────────────────────────────────────────────────────

const WAITING_LABEL: Record<string, string> = { us: 'With us', department: 'With the department', closed: 'Closed' };
const FROM_LABEL = (f: string | null | undefined) => (f === 'department' ? 'Department' : f === 'taxpayer' ? 'Taxpayer' : f ? f.charAt(0).toUpperCase() + f.slice(1) : '');

/** The first link a paper has, as a short link; null when it has none or only a storage address would print. */
function paperLink(it: BriefItem, linkOf: (u: string) => string): string | null {
  const urls = [it.pdf_url, ...(it.attachments ?? []).map((a) => a.url ?? null)].filter((u): u is string => !!u && /^https?:\/\//i.test(u));
  for (const u of urls) {
    const l = linkOf(u);
    if (l && !STORAGE_RE.test(l)) return l;
  }
  return null;
}

/** "DRC-01 Show cause notice · Ref. ZD…": the form once, then the label, then the reference. */
function describePaper(it: BriefItem): string {
  const form = itemForm(it);
  const label = paperLabel(it);
  const head = form && !label.toUpperCase().startsWith(form) ? `${form} ${label}` : label;
  return [head, it.reference ? `Ref. ${it.reference}` : ''].filter(Boolean).join(' · ');
}
const itemForm = (it: BriefItem): string => it.facts?.form || formsIn(it.label)[0] || formsIn(it.reference)[0] || '';
const paperLabel = (it: BriefItem): string => clean(it.label) || clean(it.ai?.title) || (it.kind ? it.kind.charAt(0).toUpperCase() + it.kind.slice(1) : 'Paper');

function particulars(it: BriefItem): string {
  const parts: string[] = [paperLabel(it)];
  const sec = clean(it.section ?? it.facts?.section_of_law);
  if (sec) parts.push(`Section ${sec.replace(/^(section|sec\.?|s\.)\s*/i, '')}`);
  if (it.facts?.hearing?.date) parts.push(`Hearing fixed ${fmtD(it.facts.hearing.date)}${it.facts.hearing.time ? ` at ${it.facts.hearing.time}` : ''}`);
  if (it.facts?.disputed_tax) parts.push(`Disputed tax ${inr(it.facts.disputed_tax)}`);
  if (it.facts?.predeposit) parts.push(`Pre-deposit ${inr(it.facts.predeposit)}`);
  const sum = clean(it.ai?.summary ?? it.notice_read?.summary);
  if (sum) parts.push(cut(sum, 320));
  return parts.join('. ');
}

function limitStatus(k: KeyDate, today: string): LimitStatus {
  if (k.tone === 'ok' || k.kind === 'appeal_filed') return 'Met';
  const d = iso(k.date) ?? '';
  if (d >= today) return 'Open';
  if (k.tone === 'danger' || k.tone === 'warn' || k.time_barred) return 'Overdue';
  return 'Passed';
}

/** The brief, from the case's data. Pure. */
export function assembleCounselBrief(x: BriefInput): CounselBrief {
  const today = x.today;
  const c = x.case;
  const caseIds = [...new Set([c.case_id, ...x.chain.map((m) => m.case_id)].filter((v): v is string => !!v))];
  const fyList = [...new Set([
    ...String(c.financial_years ?? '').split(/,\s*/),
    ...x.notices.map((n) => n.financial_year ?? ''),
    x.overview.fields.financial_year?.value ?? '',
  ].map(fyKey).filter((v): v is string => !!v))].sort();

  // Papers: dated ascending (ties by form, then label), undated at the end.
  const papers = [...x.items].sort((a, b) => {
    const da = iso(a.date) ?? '9999'; const db = iso(b.date) ?? '9999';
    return da < db ? -1 : da > db ? 1 : paperLabel(a).localeCompare(paperLabel(b));
  });
  const annexures: AnnexureRow[] = [];
  const annexOf = new Map<string, string>();
  papers.forEach((it, i) => {
    const no = `A-${i + 1}`;
    annexOf.set(`${it.kind}:${it.id}`, no);
    const link = paperLink(it, x.linkOf);
    annexures.push({
      no, date: iso(it.date),
      description: describePaper(it),
      link,
    });
  });
  const rowOf = (it: BriefItem): DateRow => ({
    date: iso(it.date), form: itemForm(it), reference: clean(it.reference), from: FROM_LABEL(it.from), particulars: particulars(it),
    annexure: annexOf.get(`${it.kind}:${it.id}`) ?? '',
  });
  const dates: DateRow[] = papers.filter((it) => iso(it.date)).map(rowOf);
  const undated: DateRow[] = papers.filter((it) => !iso(it.date)).map(rowOf);
  // Payments linked to the case's notices, when the papers do not carry them already.
  if (!x.items.some((it) => it.kind === 'payment')) {
    for (const p of x.payments) {
      const row: DateRow = {
        date: iso(p.paid_on), form: p.kind === 'drc03' ? 'DRC-03' : '', reference: clean(p.drc03_arn), from: 'Taxpayer',
        particulars: `${p.kind === 'pre_deposit' ? 'Pre-deposit paid' : p.kind === 'drc03' ? 'Paid by DRC-03' : 'Payment'} ${inr(p.amount)}${p.note ? `. ${clean(p.note)}` : ''}`,
        annexure: '',
      };
      (row.date ? dates : undated).push(row);
    }
    dates.sort((a, b) => ((a.date ?? '') < (b.date ?? '') ? -1 : (a.date ?? '') > (b.date ?? '') ? 1 : 0));
  }

  // Provisions from every notice and paper.
  const provSources = [
    ...x.notices.map((n) => ({ text: n.section_of_law, where: [n.form_code, n.reference_number].filter(Boolean).join(' ') })),
    ...x.items.map((it) => ({ text: it.section ?? it.facts?.section_of_law ?? null, where: [itemForm(it), it.reference].filter(Boolean).join(' ') })),
    { text: x.overview.fields.section_of_law?.value ?? null, where: x.overview.fields.section_of_law?.label ?? 'Case overview' },
  ];
  const forms = [...new Set([...x.overview.forms.flatMap(formsIn), ...x.items.map(itemForm).filter(Boolean), ...x.notices.map((n) => n.form_code ?? '').flatMap(formsIn)])];
  const provisions = gatherProvisions(provSources, forms);

  // The show cause notice and the order (latest of each).
  const byDate = (a: BriefNotice, b: BriefNotice) => (a.issue_date ?? '').localeCompare(b.issue_date ?? '');
  const scn = x.notices.filter((n) => n.form_code === 'DRC-01').sort(byDate).pop() ?? x.notices.filter((n) => SCN_FORMS.has(n.form_code ?? '')).sort(byDate).pop() ?? null;
  const order = x.notices.filter((n) => n.form_code === 'DRC-07').sort(byDate).pop() ?? x.notices.filter((n) => ORDER_FORMS.has(n.form_code ?? '')).sort(byDate).pop() ?? null;
  const orderItem = [...dates].reverse().find((d) => ORDER_FORMS.has(d.form));
  const orderDate = iso(order?.order_date ?? order?.issue_date) ?? orderItem?.date ?? null;
  const scnDate = iso(scn?.issue_date) ?? dates.find((d) => SCN_FORMS.has(d.form))?.date ?? null;

  const compareRows: DemandCompareRow[] = [];
  const sh = demandHeads(scn?.demand); const oh = demandHeads(order?.demand);
  for (const h of HEADS) {
    for (const comp of ['tax', 'interest', 'penalty'] as const) {
      const s = sh[h]?.[comp] ?? null; const o = oh[h]?.[comp] ?? null;
      if (s || o) compareRows.push({ head: HEAD_LABEL[h], component: comp.charAt(0).toUpperCase() + comp.slice(1), scn: s, order: o });
    }
  }
  if (!compareRows.length && (scn?.amount_of_demand || order?.amount_of_demand)) {
    compareRows.push({ head: 'All heads', component: 'Total', scn: scn?.amount_of_demand ?? null, order: order?.amount_of_demand ?? null });
  }

  // Demand by head: the order's, else the show cause notice's.
  const demand: DemandRow[] = [];
  const headRows = (src: string, heads: Partial<Record<Head, { tax: number; interest: number; penalty: number }>>) => {
    for (const h of HEADS) {
      const v = heads[h];
      if (v) demand.push({ source: src, head: HEAD_LABEL[h], tax: v.tax, interest: v.interest, penalty: v.penalty, total: v.tax + v.interest + v.penalty });
    }
  };
  if (order && Object.keys(oh).length) headRows(`Order ${[order.form_code, order.order_number ?? order.reference_number].filter(Boolean).join(' ')}`, oh);
  else if (scn && Object.keys(sh).length) headRows(`SCN ${[scn.form_code, scn.reference_number].filter(Boolean).join(' ')}`, sh);
  // What an APL-01 disputes, per Act.
  for (const it of x.items) {
    const a = it.facts?.amounts?.disputed;
    if (!a) continue;
    for (const [act, v] of Object.entries(a)) {
      if (!v) continue;
      const tax = num(v.tx); const pen = num(v.pen); const tot = num(v.tot) || tax + pen;
      if (tot) demand.push({ source: `Disputed in ${itemForm(it) || 'appeal'} ${clean(it.reference)}`.trim(), head: act.toUpperCase(), tax, interest: Math.max(0, tot - tax - pen), penalty: pen, total: tot });
    }
  }

  const money: MoneyRow[] = x.payments.map((p) => ({
    date: iso(p.paid_on), kind: p.kind === 'pre_deposit' ? 'Pre-deposit' : p.kind === 'drc03' ? 'DRC-03' : 'Payment',
    reference: clean(p.drc03_arn), amount: num(p.amount), note: clean(p.note),
  }));
  for (const it of x.items) {
    if (!it.facts?.predeposit) continue;
    const ref = clean(it.facts.predeposit_prn);
    if (ref && money.some((m) => m.kind === 'Pre-deposit' && m.reference === ref)) continue;
    money.push({ date: iso(it.facts.filed_on ?? it.date), kind: 'Pre-deposit', reference: ref, amount: num(it.facts.predeposit),
      note: `With ${itemForm(it) || 'the appeal'} ${clean(it.reference)}${it.facts.predeposit_pct ? ` (${it.facts.predeposit_pct}% of the disputed tax)` : ''}`.trim() });
  }
  for (const a of x.appeals) {
    if (!a.predeposit || money.some((m) => m.kind === 'Pre-deposit' && Math.round(m.amount) === Math.round(a.predeposit ?? 0))) continue;
    money.push({ date: iso(a.filed_on), kind: 'Pre-deposit', reference: clean(a.arn), amount: num(a.predeposit),
      note: `Appeal against ${[a.order_form, a.order_ref].filter(Boolean).join(' ')}${a.status === 'filed' ? '' : ' (to file)'}` });
  }
  money.sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999'));

  const limits: LimitRow[] = [...x.keyDates]
    .sort((a, b) => (iso(a.date) ?? '').localeCompare(iso(b.date) ?? ''))
    .map((k) => ({ date: iso(k.date) ?? '', title: clean(k.title), law: clean(k.law), status: limitStatus(k, today), ground: !!k.ground, detail: clean(k.detail) }));

  // Grounds and issues.
  const grounds: GroundRow[] = [];
  for (const k of x.keyDates) if (k.ground) grounds.push({ source: 'Time limits', ground: [clean(k.title), clean(k.detail)].filter(Boolean).join('. '), law: clean(k.law) });
  for (const o of x.orderChecks) if (o.status === 'issue' && o.ground) grounds.push({ source: 'Order check', ground: clean(o.ground), law: clean(o.law) });
  const drafts = x.selectedAppeal ? x.appealDrafts.filter((d) => d.appeal_key === x.selectedAppeal) : [];
  const groundsDraft = drafts.find((d) => d.doc_type === 'grounds');
  if (groundsDraft) {
    const paras = groundsDraft.body.replace(/\r\n/g, '\n').split(/\n{2,}/).map(clean).filter((p) => p.length > 30).slice(0, 40);
    for (const p of paras) grounds.push({ source: `Grounds of appeal, version ${groundsDraft.version}${groundsDraft.status === 'final' ? ' (final)' : ' (draft)'}`, ground: p, law: '' });
  }

  // Gaps: papers not downloaded, not read.
  const gaps: GapRow[] = [];
  for (const it of papers) {
    const name = describePaper(it);
    if (!paperLink(it, x.linkOf)) gaps.push({ paper: name, date: iso(it.date), problem: 'Not downloaded: no copy of the paper is on file' });
    const listed = it.facts?.portal_docs?.length ?? 0;
    const have = (it.attachments ?? []).filter((a) => a.url).length + (it.pdf_url ? 1 : 0);
    if (listed > have) gaps.push({ paper: name, date: iso(it.date), problem: `${listed - have} of ${listed} documents the portal lists are not downloaded` });
    const st = it.ai?.status ?? null;
    if (st === 'failed' || st === 'skipped' || it.notice_read?.status === 'failed') {
      const why = it.ai?.reason_class === 'needs_vision' ? 'a scan' : it.ai?.reason_class === 'too_long' ? 'too long to read whole' : it.ai?.reason_class === 'not_pdf' ? 'not a PDF' : 'could not be read';
      gaps.push({ paper: name, date: iso(it.date), problem: `Not read by the AI (${why}): read it before relying on the summaries` });
    }
  }
  for (const u of x.unread) {
    if (gaps.some((g) => g.paper.includes(u.title) && g.problem.startsWith('Not read'))) continue;
    gaps.push({ paper: clean(u.title), date: null, problem: `Not read by the AI (${u.reason})` });
  }

  // Hearings on record before the order.
  const hearingDates = [
    ...x.notices.map((n) => n.hearing_date),
    ...x.items.map((it) => it.facts?.hearing?.date ?? null),
    ...x.items.filter((it) => it.kind === 'hearing' || /hearing|adjourn/i.test(it.label) || formsIn(it.label).includes('ADJOURNMENT')).map((it) => it.date),
    ...x.keyDates.filter((k) => k.kind === 'hearing' || k.kind === 'adjournment').map((k) => k.date),
  ].map(iso).filter((d): d is string => !!d);
  const hasOrder = !!orderDate || !!order;
  const hearingBeforeOrder = hearingDates.some((d) => !orderDate || d <= orderDate);
  const s73 = provisions.some((p) => /^Section 73\b/.test(p.provision)) || x.notices.some((n) => /^\s*(s\.?|sec\.?|section)?\s*73(?!\d|A)/i.test(n.section_of_law ?? ''));
  const spl = forms.filter((f) => f === 'SPL-01' || f === 'SPL-02');
  const points = counselPoints({ fys: fyList, scnDate, orderDate, hasOrder, hearingBeforeOrder, s73, spl });

  // Stage and forum.
  const appeal = x.appeals.find((a) => a.appeal_key === x.selectedAppeal) ?? x.appeals.find((a) => a.status === 'filed') ?? null;
  const forum = appeal?.forum === 'tribunal' ? 'GST Appellate Tribunal (s.112)'
    : appeal?.status === 'filed' ? 'Appellate Authority (s.107)'
    : hasOrder ? 'Adjudicating authority: order passed' : 'Adjudicating authority (proper officer)';
  const nextClock = limits.find((l) => l.status === 'Open');
  const fyText = fyList.join(', ');
  const pf = x.overview.fields.period_from?.value ?? x.notices.find((n) => n.period_from)?.period_from ?? null;
  const pt = x.overview.fields.period_to?.value ?? x.notices.find((n) => n.period_to)?.period_to ?? null;
  const identification = [
    { label: 'Client', value: x.client.name },
    { label: 'GSTIN', value: x.client.gstin ?? '' },
    { label: 'Case ID', value: caseIds.join(', ') || c.case_key },
    { label: 'Forum', value: forum },
    { label: 'Stage', value: c.stage_label ?? '' },
    { label: 'Financial year', value: fyText },
    { label: 'Period', value: pf || pt ? `${fmtD(pf) || '?'} to ${fmtD(pt) || '?'}` : '' },
    { label: 'Waiting on', value: WAITING_LABEL[c.waiting_on ?? ''] ?? (c.is_open ? 'With us' : 'Closed') },
    { label: 'Prepared by', value: x.preparedBy ?? '' },
    { label: 'Prepared on', value: x.preparedOn },
  ].filter((f) => f.value);

  const demandTotal = order?.amount_of_demand ?? scn?.amount_of_demand ?? c.amount_of_demand ?? null;
  const predeposit = money.filter((m) => m.kind === 'Pre-deposit').reduce((s, m) => s + m.amount, 0);
  const kpis: CounselBrief['kpis'] = [
    { label: order ? 'Demand as ordered' : 'Demand proposed', value: demandTotal ? Math.round(num(demandTotal)) : 'Not on record', tone: demandTotal ? 'info' : 'muted' },
    { label: 'Pre-deposit paid', value: predeposit ? Math.round(predeposit) : 'None on record', tone: predeposit ? 'good' : 'muted' },
    { label: 'Next clock', value: nextClock ? fmtD(nextClock.date) : 'None open', note: nextClock ? cut(nextClock.title, 40) : undefined, tone: nextClock ? 'warn' : 'muted' },
    { label: 'Papers', value: papers.length, note: `${annexures.filter((a) => !a.link).length} not on file` },
  ];

  const subject = [
    clean(c.title) && `${c.form_code ? `${c.form_code}: ` : ''}${clean(c.title)}`,
    x.overview.fields.section_of_law ? `Section of law: ${clean(x.overview.fields.section_of_law.value)}` : '',
    demandTotal ? `${order ? 'Demand confirmed' : 'Demand proposed'}: ${inr(num(demandTotal))}` : '',
    x.overview.fields.officer ? `Officer: ${clean(x.overview.fields.officer.value)}` : '',
    x.overview.fields.din ? `DIN: ${clean(x.overview.fields.din.value)}` : '',
  ].filter(Boolean).join('. ');
  const summaries = [...x.overview.summaries]
    .sort((a, b) => (iso(a.date) ?? '9999').localeCompare(iso(b.date) ?? '9999'))
    .map((s) => ({ date: iso(s.date), title: clean(s.title) || 'Document', text: clean(s.summary) }));

  const title = `Counsel brief: ${x.client.name}`;
  return {
    title,
    fileBase: `Counsel_brief_${x.client.name}_${caseIds[0] ?? c.case_key}`,
    preparedOn: x.preparedOn,
    preparedBy: x.preparedBy ?? '',
    identification, kpis,
    synopsis: { subject, summaries },
    provisions,
    demandCompare: { scnRef: scn ? [scn.form_code, scn.reference_number].filter(Boolean).join(' ') : null, orderRef: order ? [order.form_code, order.order_number ?? order.reference_number].filter(Boolean).join(' ') : null, rows: compareRows },
    dates, undated, limits, demand, money,
    chain: x.chain,
    grounds, gaps, annexures, points,
    appealDrafts: drafts,
  };
}

/** The section headings, in order, as every format prints them. */
export const BRIEF_SECTIONS = [
  'Cover and identification',
  'Brief and synopsis',
  'List of dates',
  'Statutory time limits',
  'Demand, payments and pre-deposit',
  'Linked proceedings',
  'Grounds and issues',
  'Papers not read or not downloaded',
  'Annexure index',
] as const;
