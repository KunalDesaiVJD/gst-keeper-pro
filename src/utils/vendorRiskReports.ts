// Reports Hub: Vendor GSTIN Risk Report. One client, one FY: every supplier
// GSTIN with the conclusion the evidence reaches (Act now, Your decision, Pull
// needed, Monitor, Cleared), the work lists grouped by question, how each
// vendor was checked, and the invoices to open, laid out for the Big4 Excel /
// PDF (src/lib/reportExport). Reads only (src/lib/vendorRisk/load.ts); the
// engine is src/lib/vendorRisk/engine.ts. Positions: docs/VENDOR_GSTIN_RISK.md.
import { fyOfPeriod } from '@/lib/reply/periods';
import { assessVendors, COLUMNS, LATER_NOTE, dmy, dmyTime, rupees, type Finding, type VendorCoverage, type VendorRiskResult, type VendorRow } from '@/lib/vendorRisk/engine';
import { ANSWERS, pointLabel, pointOf } from '@/lib/vendorRisk/decisions';
import { loadVendorRiskInput, reloadAnswers } from '@/lib/vendorRisk/load';
import { EINVOICE_ERAS, EXEMPTION_LABEL, IRP_30_DAY_RULE } from '@/lib/vendorRisk/einvoice';
import { CHECKS, CONCLUSION_MEANING, CONCLUSION_ORDER, FINDINGS, LIMITATIONS, PRACTICAL, type Conclusion, type FindingCode } from '@/lib/vendorRisk/rules';
import type { ReportSheet, ReportTable, RowKind, RowTone, VendorAnswerItem } from './allClientsReports';

const TONE: Record<Conclusion, RowTone> = { 'Act now': 'bad', 'Your decision': 'warn', 'Pull needed': 'info', Monitor: 'muted', Cleared: 'good' };
const CONCLUSION_COL = COLUMNS.indexOf('Conclusion');
const fileSafe = (s: string) => s.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
/** Whole rupees, short enough for a tile. */
const inr = (n: number) => `ITC ₹${Math.round(n).toLocaleString('en-IN')}`;
const r2 = (n: number) => Math.round(n * 100) / 100;
const nVendors = (n: number) => `${n} vendor${n === 1 ? '' : 's'}`;

/** The PDF prints these (the Excel has all 29). */
const PDF_COLUMNS = ['Vendor Name', 'GSTIN', 'Conclusion', 'ITC for the Year', 'ITC in Question', 'What Was Found', 'What to Do', 'What the Checks Settled']
  .map((h) => COLUMNS.indexOf(h as (typeof COLUMNS)[number]));

const WIDTHS: Record<string, number> = {
  'Vendor Name': 30, GSTIN: 17, Conclusion: 14, 'ITC for the Year': 16, 'ITC in Question': 16, 'What Was Found': 64, 'What to Do': 64, 'What the Checks Settled': 64, State: 16,
  'Relevant GST Section/Rule/Notification': 36, 'GSTR-2B Availability/Matching Status': 40, 'ITC Eligibility Status': 36,
  'GSTR-1 Filing Status': 34, 'GSTR-3B Filing Status': 34, 'Data Source': 40, Remarks: 40, 'E-Invoice Applicable (Yes/No)': 44, 'E-Invoice Enablement Status': 36, 'Invoices without IRN': 24,
};

/**
 * One work list: the findings at a level, grouped by the question they ask
 * (the largest group first, each vendor once in a group), so that a person
 * reads the question once and then goes down the vendors.
 */
function workList(rows: VendorRow[], level: Exclude<Conclusion, 'Cleared'>, title: string, notes: string[], empty: string, pdf: boolean): ReportSheet & { items: (VendorAnswerItem | null)[] } {
  const groups = new Map<FindingCode, { r: VendorRow; f: Finding }[]>();
  for (const r of rows) for (const f of r.findings) if (f.level === level) groups.set(f.code, [...(groups.get(f.code) ?? []), { r, f }]);
  const sum = (xs: { f: Finding }[]) => r2(xs.reduce((s, x) => s + x.f.tax, 0));
  const headers = ['Vendor Name', 'GSTIN', 'What Was Found', 'ITC in Question', 'What to Do', 'Provision', 'Source'];
  const out: (string | number)[][] = [];
  const kinds: RowKind[] = [];
  const tones: (RowTone | null)[] = [];
  const items: (VendorAnswerItem | null)[] = [];
  for (const [code, xs] of [...groups].sort((a, b) => sum(b[1]) - sum(a[1]))) {
    out.push([`${FINDINGS[code].label}: ${nVendors(xs.length)}, ITC ${rupees(sum(xs))}`, '', '', '', '', '', '']);
    kinds.push('section'); tones.push(null); items.push(null);
    for (const { r, f } of xs.sort((a, b) => b.f.tax - a.f.tax)) {
      out.push([r.name, r.gstin, f.detail, f.tax, f.action, FINDINGS[code].provision.replace('(data)', '—'), f.source && f.source !== '-' ? f.source : '—']);
      kinds.push('data'); tones.push(TONE[level]);
      // Under Monitor only what waits for an answer can be answered: nothing else there asks for work.
      items.push(level === 'Monitor' && f.decision?.answer !== 'waiting' ? null : { gstin: r.gstin, name: r.name, point: pointOf(f.code), amount: f.tax, seen: f.decision?.id ?? null, found: `${FINDINGS[code].label}: ${f.detail}` });
    }
  }
  if (!out.length) { out.push([empty, '', '', '', '', '', '']); kinds.push('data'); tones.push('good'); }
  return { items: items.length ? items : [null], name: level, title, headers, rows: out, rowKinds: kinds, rowTones: tones, toneColumn: 0, columnWidths: [30, 17, 62, 16, 62, 34, 34], freezeColumns: 2, notes, pdfColumns: [0, 1, 2, 3, 4], pdf };
}

export const ENDED_SHEET = 'Cancelled and suspended';
/**
 * Every vendor whose registration is cancelled or suspended, whatever its
 * conclusion: one with purchases only before the date is Cleared, and would
 * otherwise stand nowhere a person looks for it.
 */
function endedSheet(rows: VendorRow[]): ReportSheet {
  const xs = rows.filter((r) => r.ended).sort((a, b) => (b.ended!.after?.tax ?? 0) - (a.ended!.after?.tax ?? 0) || b.itc - a.itc || a.name.localeCompare(b.name));
  const unknown = rows.filter((r) => r.regState === 'unknown').length;
  const hit = (r: VendorRow) => (r.ended!.after?.tax ?? 0) >= 1;
  return {
    name: ENDED_SHEET, title: 'Cancelled and suspended vendors: every one, whether or not ITC turns on it',
    headers: ['Vendor Name', 'GSTIN', 'Status', 'With Effect From', 'ITC for the Year', 'Last Purchase of the Year', 'Documents On / After It', 'Tax On / After It', 'What It Means', 'What to Do', 'Reason on the Portal', 'Source'],
    rows: xs.length ? xs.map((r) => {
      const e = r.ended!;
      const f = r.findings.find((x) => FINDINGS[x.code].check === 'Registration');
      const said = r.checks.find((c) => c.name === 'Registration')?.text ?? '';
      return [r.name, r.gstin, e.status, e.from ? dmy(e.from) : 'Not shown', r.itc, e.lastDoc ? dmy(e.lastDoc) : 'None', e.after?.count ?? '—', e.after?.tax ?? '—',
        `${said.charAt(0).toUpperCase()}${said.slice(1)}`, f && f.level !== 'Monitor' ? f.action : 'Nothing for this year. Book no new purchase with tax from this GSTIN', e.reason ?? '—', e.source];
    }) : [['No vendor of the year is known to be cancelled or suspended.', ...Array(11).fill('')]],
    rowKinds: xs.length ? xs.map(() => 'data') : ['section'],
    rowTones: xs.length ? xs.map((r) => (hit(r) ? 'bad' : r.ended!.from ? 'info' : 'warn')) : [null],
    toneColumn: 2, freezeColumns: 2, columnWidths: [30, 17, 26, 16, 16, 18, 12, 16, 60, 54, 30, 44], pdf: true,
    notes: [
      'ITC on invoices dated before the cancellation or suspension stands, so such a vendor may be Cleared or stand elsewhere for another point; it is still listed here.',
      ...(unknown ? [`${nVendors(unknown)} ${unknown === 1 ? 'is' : 'are'} not looked up on the portal and ${unknown === 1 ? 'carries' : 'carry'} no cancellation date in GSTR-2A, so ${unknown === 1 ? "its" : "their"} status is not known (GSTR-2A does not show a suspension). Pull looks them up on the portal.`] : []),
    ],
  };
}

const ANSWERS_SHEET = 'Answers';
/** What the team answered: who, when, on what ITC, and whether it still holds. Null when nothing was answered. */
function answersSheet(res: VendorRiskResult): (ReportSheet & { items: (VendorAnswerItem | null)[] }) | null {
  if (!res.answers.length) return null;
  const tone: Record<string, RowTone> = { settled: 'good', waiting: 'info', asked_again: 'warn', gone: 'muted' };
  return {
    name: ANSWERS_SHEET, title: "Your team's answers",
    headers: ['Vendor Name', 'GSTIN', 'Point', 'Answer', 'ITC When Answered', 'Answered By', 'Answered On', 'Note', 'Now'],
    rows: res.answers.map(({ d, name, words }) => [name, d.gstin, pointLabel(d.point),
      d.answer === 'withdrawn' ? '' : `${ANSWERS[d.answer].label}${d.exemption ? `: ${EXEMPTION_LABEL[d.exemption as keyof typeof EXEMPTION_LABEL] ?? d.exemption}` : ''}${d.lookAgainOn ? ` until ${dmy(d.lookAgainOn)}` : ''}`,
      d.amount, d.by ?? '—', dmyTime(d.at), d.note ?? '—', words]),
    rowKinds: res.answers.map(() => 'data'), rowTones: res.answers.map((a) => tone[a.state]), toneColumn: 8, freezeColumns: 2, columnWidths: [30, 17, 40, 40, 18, 18, 22, 44, 50], pdf: true,
    notes: ['An answer holds for its own year. The point is asked again when more ITC comes under it than was there when it was answered, or on the day given. An exempt vendor holds for every client and year.', 'The ITC is what the point turned on, not a finding that the ITC was wrong.'],
    items: res.answers.map(({ d, name }) => ({ gstin: d.gstin, name, point: d.point, amount: d.amount, seen: d.id || null, found: '' })),
  };
}

/** Every vendor against the seven checks, each with its evidence: why it was cleared, or what stopped it. */
function checksSheet(rows: VendorRow[]): ReportSheet {
  return {
    name: 'How each was checked', title: 'How each vendor was checked',
    headers: ['Vendor Name', 'GSTIN', 'Conclusion', ...CHECKS],
    rows: rows.map((r) => [r.name, r.gstin, r.conclusion, ...r.checks.map((c) => `${c.outcome === 'Cleared' ? '' : `${c.outcome}. `}${c.text.charAt(0).toUpperCase()}${c.text.slice(1)}`)]),
    rowTones: rows.map((r) => TONE[r.conclusion]), toneColumn: 2, freezeColumns: 2, columnWidths: [30, 17, 14, 36, 40, 34, 34, 46, 46, 46], pdf: false,
    notes: ['A check with no word in front of it passed on the evidence written there. The others open with their conclusion.'],
  };
}

/** The invoices and bills the Act now and Your decision points turn on: those to open first, then those behind them. */
function documentsSheet(rows: VendorRow[]): ReportSheet {
  const all = rows.flatMap((r) => r.toCheck.filter((d) => d.level === 'Act now' || d.level === 'Your decision').map((d) => ({ r, d })));
  const first = all.filter((x) => x.d.note !== LATER_NOTE);
  const later = all.filter((x) => x.d.note === LATER_NOTE);
  const headers = ['Vendor Name', 'GSTIN', 'Conclusion', 'Point', 'Number', 'Date', 'Tax Amount', 'What to Look For'];
  const heading = (t: string): (string | number)[] => [t, '', '', '', '', '', '', ''];
  const line = ({ r, d }: (typeof all)[number]) => [r.name, r.gstin, d.level, FINDINGS[d.code].label, d.number || '(no number)', dmy(d.date) || '—', d.tax, d.note];
  const kinds: RowKind[] = []; const tones: (RowTone | null)[] = []; const out: (string | number)[][] = [];
  const put = (title: string, xs: typeof all) => {
    if (!xs.length) return;
    out.push(heading(`${title}: ${xs.length}`)); kinds.push('section'); tones.push(null);
    for (const x of xs) { out.push(line(x)); kinds.push('data'); tones.push(TONE[x.d.level]); }
  };
  put('Open these first', first);
  put('Only if the first ones of the vendor carry no IRN', later);
  if (!out.length) { out.push(heading('No invoice has to be opened.')); kinds.push('data'); tones.push('good'); }
  return {
    name: 'Invoices to open', title: 'Invoices and bills to open', headers, rows: out, rowKinds: kinds, rowTones: tones,
    toneColumn: 2, freezeColumns: 2, columnWidths: [30, 17, 14, 40, 22, 13, 16, 60], pdf: false,
    notes: ['For the IRN check, at most five of a vendor\'s largest invoices are asked for at first: if they carry an IRN, the vendor issues e-invoices and the rest need not be opened.'],
  };
}

const sheet = (name: string, title: string, headers: string[], rows: (string | number)[][], columnWidths: number[], notes: string[], empty: string): ReportSheet => ({
  name, title, headers,
  rows: rows.length ? rows : [[empty, ...headers.slice(1).map(() => '')]],
  columnWidths, notes,
});

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const months = (ps: string[]) => (ps.length ? ps.map((p) => `${MON[+p.slice(0, 2) - 1]} ${p.slice(3)}`).join(', ') : '');
const RUN_BAD = ['stalled', 'refused', 'failed', 'stopped'];

/** The Data coverage sheet: what each column could be filled from, the months pulled, the lookup runs. */
export function coverageSheet(c: VendorCoverage, fy: string): ReportSheet {
  const n = c.vendors;
  const rows: (string | number)[][] = [
    [`Vendors of FY ${fy}`, '', '', ''],
    ['With registration status', c.regStatus, n, 'Portal Search Taxpayer or the uploaded lookup sheet (a GSTIN not found counts: the answer is known)'],
    ['With registration date', c.regDate, n, ''],
    ['With taxpayer type', c.taxpayerType, n, 'Composition is read from it'],
    ['With filing data (portal or GSTR-2A)', c.filing, n, `Portal filing table or sheet: ${c.filingPortal}; GSTR-2A / 2B filing flags: ${c.filing2A}`],
    ['With e-invoice evidence', c.einvoice, n, 'The portal flag or turnover slab, or an IRN on a document'],
    ['Looked up on the portal', c.lookedUpPortal, n, ''],
    ['From the uploaded lookup sheet', c.lookedUpUpload, n, ''],
    ['Last lookup failed, no answer since', c.lookupFailed, n, 'Pull asks these first; each row names the failure'],
    ['No lookup at all', c.notLookedUp, n, 'Each row says why in its cells ("Not retrieved — …")'],
    [`Statements of FY ${fy}`, '', '', ''],
    ['GSTR-2A months pulled', c.months2A.pulled.length, c.months2A.due.length, c.months2A.missing.length ? `Not pulled: ${months(c.months2A.missing)}. Pull fetches them first.` : 'Every month due is pulled'],
    ['GSTR-2B months pulled', c.months2B.pulled.length, c.months2B.due.length, c.months2B.missing.length ? `Not pulled: ${months(c.months2B.missing)}. Pull fetches them first.` : 'Every month due is pulled'],
    ['IRP e-invoice status', '', '', ''],
    ['With IRP e-invoice status', c.irpChecked, n, 'The IRP e-invoice status check, or the firm\'s record in the lookup sheet'],
    ['Last IRP check failed, no answer since', c.irpFailed, n, 'Each row names the failure'],
    ['No IRP e-invoice status', c.irpNotChecked, n, 'Pull → Check e-invoice on IRP (extension 0.19.9), or the lookup sheet\'s "E-invoice enabled from" / "E-invoice exemption" columns'],
    ['Lookup runs (newest first)', '', '', ''],
  ];
  if (!c.recentRuns.length) rows.push(['No lookup run recorded', '', '', 'Pull records every run (vendor_lookup_runs), even one that did not start']);
  for (const r of c.recentRuns) rows.push([`${dmyTime(r.run.requestedAt)}: ${r.shown}`, r.run.found + r.run.notFound, r.run.planned, r.words]);
  rows.push(['IRP e-invoice check runs (newest first)', '', '', '']);
  if (!c.einvRecentRuns.length) rows.push(['No IRP check run recorded', '', '', 'Pull → Check e-invoice on IRP records every run']);
  for (const r of c.einvRecentRuns) rows.push([`IRP ${dmyTime(r.run.requestedAt)}: ${r.shown}`, r.run.found + r.run.notFound, r.run.planned, r.words]);
  const kinds = rows.map((r) => (r[1] === '' && r[2] === '' && r[3] === '' ? 'section' as const : 'data' as const));
  const tones: (RowTone | null)[] = rows.map((r) => {
    if (typeof r[1] !== 'number' || typeof r[2] !== 'number') return null;
    if (/: (stalled|refused|failed|stopped)$/.test(String(r[0]))) return 'bad';
    if (/failed|No lookup|No IRP/.test(String(r[0]))) return r[1] > 0 ? 'warn' : 'good';
    return r[2] > 0 && r[1] < r[2] ? 'warn' : 'good';
  });
  return {
    name: 'Data coverage', title: 'Data coverage', headers: ['Item', 'Covered', 'Of', 'Notes'], rows, columnWidths: [44, 10, 8, 100],
    rowKinds: kinds, rowTones: tones,
    notes: ['A cell the report could not fill reads "Not retrieved — <reason>" (the lookup not run, failed, the portal page not showing the field, a statement not pulled); "Verification required" is kept for a legal judgement the data cannot settle.'],
  };
}

const EINV_TONE = (r: VendorRow): RowTone => {
  const f = r.findings.find((x) => FINDINGS[x.code].check === 'E-invoice');
  return f ? TONE[f.level] : r.einv.applicability === 'required' ? 'good' : 'muted';
};

/** The E-Invoice Assessment sheet: one row per vendor GSTIN. */
export function einvoiceSheet(res: VendorRiskResult): ReportSheet {
  const headers = ['Vendor Name', 'GSTIN', 'Applicability', 'Basis', 'Liable From', 'Threshold in Force', 'IRP Enablement (checked on)', 'Exemption',
    'Approaching / Next FY', 'Invoices without IRN (tax)', 'Tax on Them', 'What to Do', 'Source'];
  const order = [...res.rows].sort((a, b) => b.einv.atRiskTax - a.einv.atRiskTax || +b.einv.notEnabled - +a.einv.notEnabled || a.name.localeCompare(b.name));
  const rows = order.map((r) => {
    const e = r.einv;
    const actions = r.findings.filter((f) => FINDINGS[f.code].check === 'E-invoice').map((f) => f.action);
    return [
      r.name, r.gstin, e.applicabilityText, e.basis || '—', e.liableFromText || '—', e.eraText, e.irp.text, e.exemptionText, e.watchText,
      e.atRiskText, e.atRiskTax, actions.join(' ') || 'Nothing',
      [e.basisSource, e.irp.source].filter(Boolean).join('; ') || '—',
    ];
  });
  return {
    name: 'E-Invoice Assessment', title: 'E-invoice assessment', pdf: false, headers, rows,
    columnWidths: [30, 17, 30, 60, 30, 40, 44, 44, 40, 24, 14, 60, 40], rowTones: order.map(EINV_TONE), toneColumn: 2, freezeColumns: 2,
    notes: [
      'E-invoicing applies to an invoice dated D when the supplier\'s aggregate turnover in ANY preceding FY from 2017-18 exceeded the limit in force on D (rule 48(4)): '
        + EINVOICE_ERAS.map((x) => `above ${x.limitText} from ${dmy(x.from)} (${x.notification})`).join('; ') + '.',
      'Turnover evidence: the portal Search Taxpayer slab (one year) and the client\'s own purchases from the vendor (taxable value in 2A / 2B, a floor of its AATO). "Not required by the evidence held" is never a clearance: an earlier year may have crossed.',
      'Exempt classes whatever the turnover (Notification 13/2020-CT para 2, as amended): SEZ unit (not developer), insurer / banking company / financial institution incl. NBFC, GTA, passenger transportation, multiplex cinema admission, government department and local authority (13/2022-CT). Taken from the firm\'s record or the portal\'s taxpayer type / constitution; a name is only "Verify: possibly exempt". A PSU is not exempt.',
      'Enabled on the IRP without proven liability is "voluntary or auto-enabled", not proof of liability. Credit notes without an IRN are not an ITC risk for the client.',
      'Tax at risk: B2B invoices and debit notes in 2A / 2B without an IRN dated on or after the date the evidence makes the vendor liable: not a valid invoice (rule 48(5)), so the ITC is at risk (s.16(2)(a), rule 36(1)).',
      `${IRP_30_DAY_RULE.text}.`,
    ],
  };
}

export function vendorRiskTable(res: VendorRiskResult, info: { client: { name: string; gstin: string | null }; fy: string; today: string; answers?: { clientId: string; rebuild: () => Promise<ReportTable> } }): ReportTable {
  const { rows, counts } = res;
  const cov = res.coverage;
  const run = cov.run;
  const at = (c: Conclusion) => rows.filter((r) => r.conclusion === c);
  const question = (c: Conclusion) => r2(at(c).reduce((s, r) => s + r.inQuestion, 0));
  const itcOf = (xs: VendorRow[]) => r2(xs.reduce((s, r) => s + r.itc, 0));

  const given = answersSheet(res);
  const built: (ReportSheet & { items?: (VendorAnswerItem | null)[] })[] = [
    workList(rows, 'Act now', 'Act now: the evidence is in hand', ['The step and the amount are named on each row. The amount is the ITC involved, not what was claimed or already reversed: compare it with the GSTR-3B first.'], 'Nothing to act on now.', true),
    workList(rows, 'Your decision', 'Your decision: one question each, grouped by question', ['The app looked for the answer in everything it holds (2A, 2B, Import 2B, the books, later months, the portal lookup) and could not settle these. A vendor can stand under more than one question.'], 'No question is left for you.', true),
    workList(rows, 'Pull needed', 'Pull needed: data the app can fetch', ['Run Pull on this report. This is missing data, not a finding against the vendor, and nothing has to be asked of anyone.'], 'No data has to be pulled.', false),
    endedSheet(rows),
    ...(given ? [given] : []),
    documentsSheet(rows),
    checksSheet(rows),
    workList(rows, 'Monitor', 'Monitor: known and small, or no longer open to action', ['No work is asked. Listed so that nothing found is left out.'], 'Nothing to monitor.', false),
    einvoiceSheet(res),
    coverageSheet(cov, info.fy),
    sheet('Recommendations', 'Practical recommendations and limitations', ['Kind', 'Point'],
      [...PRACTICAL.map((p) => ['Recommendation', p]), ...LIMITATIONS.map((l) => ['Limitation', l]), ...res.notes.map((n) => ['This report', n])],
      [18, 120], [], 'None.'),
  ];
  // The rows a person can answer go beside the table: the sheets stay plain for the files.
  const items: Record<string, (VendorAnswerItem | null)[]> = {};
  const extraSheets: ReportSheet[] = built.map(({ items: xs, ...s }) => { if (xs && ['Act now', 'Your decision', 'Monitor', ANSWERS_SHEET].includes(s.name)) items[s.name] = xs; return s; });
  const settledBy = new Set(res.answers.filter((a) => a.state === 'settled').map((a) => a.d.gstin)).size;

  // Management summary: the conclusions first, then what was found, by type.
  const summaryRows: (string | number)[][] = CONCLUSION_ORDER.map((c) => [c, counts[c], itcOf(at(c)), c === 'Cleared' ? 0 : question(c), CONCLUSION_MEANING[c]]);
  summaryRows.push(['All vendor GSTINs', rows.length, itcOf(rows), r2(CONCLUSION_ORDER.reduce((s, c) => s + question(c), 0)), '']);
  summaryRows.push(['What was found', '', '', '', '']);
  for (const s of res.summary) summaryRows.push([s.label, s.count, '', s.itc ?? 0, s.note]);
  const summaryKinds: RowKind[] = summaryRows.map((r) => (r[0] === 'What was found' ? 'section' : r[0] === 'All vendor GSTINs' ? 'total' : 'data'));
  const summaryTones = summaryRows.map((r, i) => (i < CONCLUSION_ORDER.length ? TONE[CONCLUSION_ORDER[i]] : null));

  const alerts: { tone: RowTone; text: string }[] = [];
  const todo = counts['Act now'] + counts['Your decision'];
  alerts.push({
    tone: counts['Act now'] ? 'bad' : todo ? 'warn' : 'good',
    text: todo
      ? `${todo} of ${rows.length} vendors need a person: ${counts['Act now']} to act on now (ITC ${rupees(question('Act now'))}), ${counts['Your decision']} with one question left (ITC ${rupees(question('Your decision'))}). The other ${rows.length - todo} need nothing from you${counts['Pull needed'] ? ` (${counts['Pull needed']} need a Pull)` : ''}.${settledBy ? ` ${nVendors(settledBy)} ${settledBy === 1 ? 'stands' : 'stand'} on an answer your team gave (Answers).` : ''}`
      : `None of the ${rows.length} vendors needs a person${counts['Pull needed'] ? `; ${counts['Pull needed']} need a Pull` : ''}.`,
  });
  const ended = rows.filter((r) => r.ended);
  const endedHit = ended.filter((r) => r.ended!.after && r.ended!.after.tax >= 1);
  if (ended.length) alerts.push({
    tone: endedHit.length ? 'warn' : 'info',
    text: `${nVendors(ended.length)} ${ended.length === 1 ? 'is' : 'are'} cancelled or suspended: ${endedHit.length} with invoices dated on or after it (tax ${rupees(r2(endedHit.reduce((s, r) => s + r.ended!.after!.tax, 0)))}). All are listed under ${ENDED_SHEET}.`,
  });
  if (run && RUN_BAD.includes(run.shown)) alerts.push({ tone: 'bad', text: `Latest vendor lookup ${run.shown}. ${run.words}` });
  if (res.pullGstins.length) alerts.push({ tone: 'info', text: `A Pull (Search Taxpayer) of ${res.pullGstins.length} GSTIN${res.pullGstins.length === 1 ? '' : 's'} would settle the points still open for want of data. Pull only what is needed asks just those.` });
  if (cov.months2A.missing.length) alerts.push({ tone: 'warn', text: `GSTR-2A not pulled for ${months(cov.months2A.missing)}: vendors' filing and cancellation dates come from it. Pull fetches it first.` });
  if (cov.months2B.missing.length) alerts.push({ tone: 'warn', text: `GSTR-2B not pulled for ${months(cov.months2B.missing)}. Pull fetches it first.` });
  if (cov.einvRun && RUN_BAD.includes(cov.einvRun.shown)) alerts.push({ tone: 'bad', text: `Latest IRP e-invoice check ${cov.einvRun.shown}. ${cov.einvRun.words}` });

  const tone = (covered: number, of: number): RowTone => (covered < of ? 'warn' : 'good');
  return {
    title: 'Vendor GSTIN Risk Report',
    subtitle: `Client: ${info.client.name} | GSTIN: ${info.client.gstin || '—'} | FY ${info.fy} | As on: ${dmy(info.today)}`,
    meta: [
      { label: 'Client', value: info.client.name },
      { label: 'GSTIN', value: info.client.gstin || '—' },
      { label: 'Financial year', value: `FY ${info.fy}` },
      { label: 'As on', value: dmy(info.today) },
      { label: 'Verified on portal', value: `${cov.lookedUpPortal} of ${rows.length} GSTINs${cov.lookedUpUpload ? ` (+${cov.lookedUpUpload} by sheet)` : ''}` },
      { label: 'Latest lookup run', value: run ? `${run.shown}, ${dmyTime(run.run.requestedAt)}` : 'none recorded' },
    ],
    kpis: [
      { label: 'Vendor GSTINs', value: rows.length, note: inr(itcOf(rows)) },
      ...CONCLUSION_ORDER.map((c) => ({ label: c, value: counts[c], tone: counts[c] || c === 'Cleared' ? TONE[c] : 'good' as RowTone, note: inr(c === 'Cleared' ? itcOf(at(c)) : question(c)) })),
      { label: 'Cancelled, susp.', value: ended.length, tone: endedHit.length ? 'warn' : 'info', note: inr(itcOf(ended)) },
      { label: 'Registration known', value: `${cov.regStatus} of ${cov.vendors}`, tone: tone(cov.regStatus, cov.vendors), note: 'portal lookup or sheet' },
      { label: 'Filing data', value: `${cov.filing} of ${cov.vendors}`, tone: tone(cov.filing, cov.vendors), note: 'portal or GSTR-2A' },
      { label: 'GSTR-2A months', value: `${cov.months2A.pulled.length} of ${cov.months2A.due.length}`, tone: tone(cov.months2A.pulled.length, cov.months2A.due.length) },
      { label: 'GSTR-2B months', value: `${cov.months2B.pulled.length} of ${cov.months2B.due.length}`, tone: tone(cov.months2B.pulled.length, cov.months2B.due.length) },
    ],
    alerts,
    headers: [...COLUMNS],
    rows: rows.map((r) => COLUMNS.map((c) => r.cells[c])),
    rowTones: rows.map((r) => TONE[r.conclusion]),
    rowKinds: rows.map(() => 'data'),
    toneColumn: CONCLUSION_COL,
    freezeColumns: 2,
    sheetName: 'Vendors',
    pdfColumns: PDF_COLUMNS,
    columnWidths: COLUMNS.map((c) => WIDTHS[c] ?? 20),
    columnGroups: [
      { label: 'Vendor', span: 2 },
      { label: 'Conclusion', span: 6, tone: 'info' },
      { label: 'Registration', span: 9 },
      { label: 'E-invoice', span: 3 },
      { label: 'Returns and 2B', span: 4 },
      { label: 'ITC', span: 2 },
      { label: 'Verification', span: 3 },
    ],
    summary: {
      title: 'Management summary',
      headers: ['Particulars', 'Vendors', 'ITC for the Year', 'ITC in Question', 'Notes'],
      rows: summaryRows,
      columnWidths: [48, 10, 18, 18, 70],
      rowKinds: summaryKinds,
      rowTones: summaryTones,
      notes: [
        `Sources: ${res.sources.join('; ')}.`,
        "ITC for the year is the vendor's ITC available in the year's GSTR-2B less credit notes, else its ITC in the books. ITC in question is what the open point turns on. It is not a finding that the ITC is wrong.",
        'Under "What was found" a vendor counts once for each type, so those lines do not add up to the vendors.',
        ...res.notes,
      ],
    },
    extraSheets,
    ...(info.answers ? { vendorAnswers: { clientId: info.answers.clientId, fy: info.fy, items, givenSheet: ANSWERS_SHEET, rebuild: info.answers.rebuild } } : {}),
    fileNameBase: `Vendor_GSTIN_Risk_${fileSafe(info.client.name)}_FY_${info.fy}`,
  };
}

export const buildVendorRiskReport = async (clientId: string, month: string): Promise<ReportTable> => {
  if (!/^\d{2}\/\d{4}$/.test(month || '')) throw new Error('Pick a month of the financial year first.');
  const fy = fyOfPeriod(month);
  const input = await loadVendorRiskInput(clientId, fy);
  const res = assessVendors(input);
  if (!res.rows.length) {
    const last = res.coverage.run ? ` Latest lookup run: ${res.coverage.run.words}` : '';
    throw new Error(`No vendor GSTIN found for ${input.client.name} in FY ${fy}: pull the year's GSTR-2A / 2B (Pull fetches the months missing), import 2B or upload the vendor master first.${last}`);
  }
  // After an answer is saved only the answers are read again: the rest of the data is what the report shows.
  const make = (x: typeof input, r: VendorRiskResult): ReportTable => vendorRiskTable(r, {
    client: x.client, fy, today: x.today,
    answers: x.decisions ? { clientId, rebuild: async () => { const y = await reloadAnswers(clientId, x); return make(y, assessVendors(y)); } } : undefined,
  });
  return make(input, res);
};
