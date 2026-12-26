// The 7 GSTR-3B family reports on the Reports Hub. Previously these read
// this app's own DRAFT GSTR-3B (buildGstr3bJson.ts, via fetchGstr3b) and the
// Excel-imported GSTR-1/2A/2B data — re-derived here to read gst_filed_returns
// instead: the portal's own as-filed JSON, pulled directly by content.js's
// handleGstr3bPull/handleGstr1Pull/handleGstr2aPull/handleGstr2bPull. Where
// the portal's summary API genuinely doesn't split a figure the same way the
// old computed report did (e.g. Rule 88A's per-head cash/ITC allocation),
// that's said outright in the subtitle rather than silently kept from the
// old, non-portal computation.

import { supabase } from '@/integrations/supabase/client';
import type { ReportTable } from './allClientsReports';
import { formatMonthLabel, fyMonthsForKey } from './allClientsReports';
import {
  fetchFiledReturn, FILED_ROW_OPTIONAL, hasSummary, notPulledMsg,
  type FiledReturnRow, type Gstr3bSummary, type HeadAmt, type TypedAmt,
} from './filedReturnReports';
import {
  addFig, isNilFig, loadGstr3bSide, loadOutwardSide, taxOfFig, zeroFig,
  TABLE14, TABLE15, type Fig, type OutwardSide, type Sections,
} from './gstr1Outward';
import { loadTwoA } from './gstr2aLines';
import { stateWords, withNotes } from './pullState';
import { mergeTables } from '@/lib/reportPeriodMerge';
import { selectOptional } from '@/lib/optionalColumns';
import { docsFrom2B } from '@/lib/itcReco/sources';
import { twoBLines } from './gstr2bLines';

interface ClientLite { id: string; name: string; gstin: string; }

const num = (v: unknown): number => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? ''));
  return Number.isFinite(n) ? n : 0;
};
const fileSafe = (s: string) => s.replace(/\s+/g, '_');

const fetchClient = async (clientId: string): Promise<ClientLite> => {
  const { data } = await supabase.from('clients').select('id, name, gstin').eq('id', clientId).maybeSingle();
  return (data || { id: clientId, name: 'Unknown', gstin: '' }) as ClientLite;
};

const fetchFiledGstr3b = async (clientId: string, client: ClientLite, month: string) => {
  const row = await fetchFiledReturn(clientId, month, 'GSTR3B');
  if (!row || !hasSummary(row)) throw new Error(notPulledMsg(client, month, 'GSTR-3B'));
  return { row, s: row.summary as Gstr3bSummary, note: stateWords(row, `GSTR-3B of ${formatMonthLabel(month)}`) };
};
/** The returns of one tax period: the month, or the quarter for a quarterly filer (gstr1Outward.ts). */
const fetchOutwardPair = async (clientId: string, client: ClientLite, month: string) => {
  const g1 = await loadOutwardSide(clientId, month);
  const g3 = await loadGstr3bSide(clientId, g1.scope);
  const wrong = [...g1.notes, ...g3.notes].find((n) => /is of another GSTIN/.test(n));
  if (wrong && (!hasSummary(g3.row) || g1.months.every((m) => m.basis === 'missing'))) throw new Error(`${wrong[0].toUpperCase()}${wrong.slice(1)}.`);
  if (g1.months.every((m) => m.basis === 'missing')) throw new Error(notPulledMsg(client, month, 'GSTR-1'));
  if (!hasSummary(g3.row)) throw new Error(notPulledMsg(client, g1.scope.period3b, 'GSTR-3B'));
  return { g1, s3: g3.row!.summary as Gstr3bSummary, row3: g3.row!, notes: [...g1.notes, ...g3.notes] };
};
const r2 = (n: number) => Math.round(n * 100) / 100 || 0;
const missingWords = (g1: OutwardSide) => (g1.missing.length
  ? `GSTR-1 / IFF of ${g1.missing.map(formatMonthLabel).join(', ')} is not pulled, so no variance is shown for the quarter: pull it first` : null);
const arnsOf = (g1: OutwardSide) => g1.months.map((m) => m.arn).filter(Boolean).join(', ') || '—';

/** A table that stands for a whole quarter is printed once, however many of its months are picked. */
interface ScopedTable extends ReportTable { scopeKey?: string; scopeLabel?: string }
const mergeByScope = (tables: ReportTable[], periods: string[]): ReportTable => {
  const kept: { t: ReportTable; p: string }[] = [];
  const seen = new Set<string>();
  tables.forEach((t, i) => {
    const { scopeKey, scopeLabel } = t as ScopedTable;
    if (scopeKey && seen.has(scopeKey)) return;
    if (scopeKey) seen.add(scopeKey);
    kept.push({ t: { ...t, merge: undefined }, p: scopeLabel ?? periods[i] });
  });
  return kept.length === 1 && !kept[0].t.failedReason ? kept[0].t : mergeTables(kept.map((k) => k.t), kept.map((k) => k.p));
};
const scoped = (g1: OutwardSide, table: ReportTable): ReportTable => (g1.scope.quarterly
  ? { ...table, merge: mergeByScope, scopeKey: g1.scope.period3b, scopeLabel: `${g1.scope.months[0]} to ${g1.scope.period3b}` } as ScopedTable
  : { ...table, merge: mergeByScope });

const findItc = (arr: TypedAmt[] | undefined, ty: string): HeadAmt =>
  (Array.isArray(arr) ? arr.find((x) => x.ty === ty) : undefined) || {};
const headSum = (...heads: (HeadAmt | undefined)[]) => ({
  txval: heads.reduce((a, h) => a + num(h?.txval), 0),
  igst: heads.reduce((a, h) => a + num(h?.iamt), 0),
  cgst: heads.reduce((a, h) => a + num(h?.camt), 0),
  sgst: heads.reduce((a, h) => a + num(h?.samt), 0),
  cess: heads.reduce((a, h) => a + num(h?.csamt), 0),
});
const ITC_AVL_TYPES = ['IMPG', 'IMPS', 'ISRC', 'ISD', 'OTH'];

// ─────────────────── REPORT 1: Liability Report ───────────────────────────

export const buildGstr3bLiabilityReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const { row, s, note } = await fetchFiledGstr3b(clientId, client, month);
  const sup = s.sup_details || {};
  const outward = headSum(sup.osup_det);
  const zeroRated = headSum(sup.osup_zero);
  const nilExempt = headSum(sup.osup_nil_exmp);
  const rcm = headSum(sup.isup_rev);
  const nonGst = headSum(sup.osup_nongst);
  // 3.1(b) carries the IGST on exports and SEZ supplies with payment.
  const total = headSum(sup.osup_det, sup.osup_zero, sup.isup_rev);
  const itcAvail = headSum(...ITC_AVL_TYPES.map((ty) => findItc(s.itc_elg?.itc_avl, ty)));
  const itcRev = headSum(...(s.itc_elg?.itc_rev || []));
  const itcInelg = headSum(...(s.itc_elg?.itc_inelg || []));
  const itcNet = { igst: num(s.itc_elg?.itc_net?.iamt), cgst: num(s.itc_elg?.itc_net?.camt), sgst: num(s.itc_elg?.itc_net?.samt) };
  const tt = s.tt_val || {};

  const rows: (string | number)[][] = [
    ['3.1(a)', 'Outward taxable supplies (other than zero rated, nil rated and exempted)', outward.txval, outward.igst, outward.cgst, outward.sgst],
    ['3.1(b)', 'Outward taxable supplies — zero rated (exports and SEZ)', zeroRated.txval, zeroRated.igst, zeroRated.cgst, zeroRated.sgst],
    ['3.1(c)', 'Other outward supplies (Nil rated, exempted)', nilExempt.txval, 0, 0, 0],
    ['3.1(d)', 'Inward supplies liable to reverse charge', rcm.txval, rcm.igst, rcm.cgst, rcm.sgst],
    ['3.1(e)', 'Non-GST outward supplies', nonGst.txval, 0, 0, 0],
    ['', 'Total Output Tax Liability (3.1(a) + 3.1(b) + 3.1(d))', '', total.igst, total.cgst, total.sgst],
    ['', '', '', '', '', ''],
    ['4(A)', 'ITC Available (gross)', '', itcAvail.igst, itcAvail.cgst, itcAvail.sgst],
    ['4(B)', 'ITC Reversed', '', itcRev.igst, itcRev.cgst, itcRev.sgst],
    ['4(C)', 'Net ITC Available (4A − 4B)', '', itcNet.igst, itcNet.cgst, itcNet.sgst],
    ['4(D)', 'Ineligible ITC', '', itcInelg.igst, itcInelg.cgst, itcInelg.sgst],
    ['', '', '', '', '', ''],
    ['', 'As-filed cash paid (aggregate — portal doesn\'t split by head)', num(tt.tt_csh_pd), '', '', ''],
    ['', 'As-filed total payable (aggregate)', num(tt.tt_pay), '', '', ''],
  ];

  return {
    title: 'GSTR-3B Liability Report',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Period: ${formatMonthLabel(month)}   |   ARN: ${row.arn || '—'}   |   As filed on the portal — not a computed draft.`, [note]),
    headers: ['Table', 'Description', 'Taxable Value', 'IGST', 'CGST', 'SGST'],
    rows,
    fileNameBase: `GSTR3B_Liability_${fileSafe(client.name)}_${month.replace('/', '-')}`,
    columnWidths: [10, 55, 16, 14, 14, 14],
  };
};

// ────────────── REPORT 2: GSTR-3B vs GSTR-1 Tax Report ───────────────────

export const buildGstr3bVsGstr1TaxReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const { g1, s3, row3, notes } = await fetchOutwardPair(clientId, client, month);
  const sup = s3.sup_details;
  const outward = headSum(sup?.osup_det, sup?.osup_zero);
  const g3: Fig = { value: outward.txval, igst: outward.igst, cgst: outward.cgst, sgst: outward.sgst, cess: outward.cess, count: 0 };
  const whole = !g1.missing.length;
  const row = (label: string, a: number, b: number): (string | number)[] => [label, r2(a), r2(b), whole ? r2(b - a) : ''];

  const rows: (string | number)[][] = [
    row('Taxable Value', g1.out.value, g3.value),
    row('IGST', g1.out.igst, g3.igst),
    row('CGST', g1.out.cgst, g3.cgst),
    row('SGST', g1.out.sgst, g3.sgst),
    row('Cess', g1.out.cess, g3.cess),
    row('Total Tax', taxOfFig(g1.out), taxOfFig(g3)),
    // Table 8 is not in the figures above: GSTR-3B puts it in 3.1(c) and 3.1(e).
    row('Nil rated, exempt and non-GST value (Table 8 vs 3.1(c) + 3.1(e))', g1.sections.get('NIL')?.value ?? 0, num(sup?.osup_nil_exmp?.txval) + num(sup?.osup_nongst?.txval)),
  ];
  // Table 15A comes net only in the portal's summary; the filed JSON gives its revised value.
  const eco = TABLE15.slice(0, g1.months.some((m) => m.basis === 'json') ? 1 : 2).reduce((t, n) => addFig(t, g1.sections.get(n)), zeroFig());
  const eco3 = s3.eco_dtls?.eco_sup;
  if (!isNilFig(eco) || num(eco3?.txval)) {
    rows.push(row('Operator\'s supplies u/s 9(5), taxable value (Table 15 vs 3.1.1(i))', eco.value, num(eco3?.txval)));
    rows.push(row('Operator\'s supplies u/s 9(5), tax (Table 15 vs 3.1.1(i))', taxOfFig(eco), num(eco3?.iamt) + num(eco3?.camt) + num(eco3?.samt) + num(eco3?.csamt)));
  }
  if (g1.scope.quarterly) {
    rows.push(['', '', '', '']);
    for (const m of g1.months) {
      const name = formatMonthLabel(m.period);
      if (m.basis === 'missing') { rows.push([`${name}: GSTR-1 / IFF`, 'NOT PULLED', '', '']); continue; }
      rows.push([`${name}: taxable value in ${m.period === g1.scope.period3b ? 'GSTR-1' : 'IFF'}`, m.out.value, '', '']);
      rows.push([`${name}: tax`, taxOfFig(m.out), '', '']);
    }
  }

  return scoped(g1, {
    title: 'GSTR 3B vs GSTR 1 Tax Report',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Period: ${g1.scope.label}   |   GSTR-1 ARN: ${arnsOf(g1)}   |   GSTR-3B ARN: ${row3.arn || '—'}   |   Both sides as on the portal: every GSTR-1 table that feeds GSTR-3B 3.1(a) + 3.1(b), notes net and each amendment at what it changes, against those rows. Nil rated, exempt and non-GST supplies are compared on their own row. The taxable value is the value before tax, not the invoice value the portal's summary also shows.`, [missingWords(g1), ...notes]),
    headers: ['Component', 'As per GSTR-1 (outward supplies, net of amendments)', 'As per GSTR-3B (Table 3.1(a) + 3.1(b))', 'Variance'],
    rows,
    fileNameBase: `GSTR3B_vs_GSTR1_Tax_${fileSafe(client.name)}_${month.replace('/', '-')}`,
    columnWidths: [44, 28, 28, 16],
  });
};

// ────────────── REPORT 3: GSTR-3B vs GSTR-1 Comparison Report ────────────

// Each GSTR-1 section and the GSTR-3B Table 3.1 row it feeds. B2B, CDNR and
// CDNUR hold both kinds of row, so their parts are listed under them (B2B's
// sections B2B_4A … B2B_SEZWOP, CDNR's and CDNUR's sub_sections): SEZ supplies
// and export notes are zero rated, 3.1(b); the rest 3.1(a). A part is listed
// when the pull has it and it is not nil. src/lib/gstr1/supplyKind.ts is the
// same rule for the draft.
const GSTR1_SECTION_LABELS: [string, string, string][] = [
  ['B2B', 'B2B, SEZ and deemed export invoices (all)', '3.1(a); SEZ 3.1(b) (parts below)'],
  ['B2B_4A', '  of which regular B2B (4A)', '3.1(a)'],
  ['B2B_4B', '  of which reverse charge (4B)', '3.1(a) value; tax is the recipient\'s'],
  ['B2B_6C', '  of which deemed exports (6C)', '3.1(a)'],
  ['B2B_SEZWP', '  of which SEZ with payment (6B)', '3.1(b)'],
  ['B2B_SEZWOP', '  of which SEZ without payment (6B)', '3.1(b)'],
  ['B2CL', 'B2C (Large)', '3.1(a)'],
  ['B2CS', 'B2C (Small)', '3.1(a)'],
  ['CDNR', 'Credit/Debit Notes (Registered)', '3.1(a) (net); SEZ notes 3.1(b) (parts below)'],
  ['CDNR_4A', '  of which regular B2B', '3.1(a) (net)'],
  ['CDNR_4B', '  of which reverse charge', '3.1(a) value (net)'],
  ['CDNR_6C', '  of which deemed exports', '3.1(a) (net)'],
  ['CDNR_SEZWP', '  of which SEZ with payment', '3.1(b) (net)'],
  ['CDNR_SEZWOP', '  of which SEZ without payment', '3.1(b) (net)'],
  ['CDNUR', 'Credit/Debit Notes (Unregistered)', '3.1(a) (net); export notes 3.1(b) (parts below)'],
  ['CDNUR_B2CL', '  of which B2C (Large)', '3.1(a) (net)'],
  ['CDNUR_EXPWP', '  of which exports with payment', '3.1(b) (net)'],
  ['CDNUR_EXPWOP', '  of which exports without payment', '3.1(b) (net)'],
  ['EXP', 'Exports', '3.1(b)'],
  ['B2BA', 'Amended B2B invoices (9A), net change', '3.1(a); SEZ 3.1(b)'],
  ['B2CLA', 'Amended B2C (Large) invoices (9A), net change', '3.1(a)'],
  ['EXPA', 'Amended exports (9A), net change', '3.1(b)'],
  ['CDNRA', 'Amended registered notes (9C), net change', '3.1(a); SEZ 3.1(b)'],
  ['CDNURA', 'Amended unregistered notes (9C), net change', '3.1(a); exports 3.1(b)'],
  ['B2CSA', 'Amended B2C (Small) (Table 10), net change', '3.1(a)'],
  // NIL's value is its nil rated, exempt and non-GST amounts together; GSTR-3B
  // puts the first two in 3.1(c) and non-GST in 3.1(e), so both are listed below.
  ['NIL', 'Nil Rated / Exempt / Non-GST', '3.1(c) and 3.1(e)'],
  ['AT', 'Advances Received', '3.1(a)'],
  ['TXPD', 'Advances Adjusted', '3.1(a) (reduces)'],
  ['ATA', 'Amended advances received (11(2)), net change', '3.1(a)'],
  ['TXPDA', 'Amended advances adjusted (11(2)), net change', '3.1(a) (reduces)'],
];
const AMENDED = new Set(['B2BA', 'B2CLA', 'EXPA', 'CDNRA', 'CDNURA', 'B2CSA', 'ATA', 'TXPDA']);
// Tables 14 and 15 on rows of their own, below the total: Table 14 repeats
// supplies already in the tables above, and the tax of Table 15 is the
// operator's, in GSTR-3B 3.1.1(i), never 3.1(a).
const ECO_LABELS: [string, string, string][] = [
  [TABLE14[0], 'Table 14: supplies made through e-commerce operators (already in the tables above)', 'Not added; 14(b) value is 3.1.1(ii)'],
  [TABLE14[1], 'Table 14A: amended (already above)', 'Not added'],
  [TABLE15[0], 'Table 15: supplies on which the operator pays tax u/s 9(5)', '3.1.1(i)'],
  [TABLE15[1], 'Table 15A: amended', '3.1.1(i)'],
];
const isPart = (code: string) => code.startsWith('B2B_') || code.startsWith('CDNR_') || code.startsWith('CDNUR_');
const figCells = (f: Fig): number[] => [f.value, f.igst, f.cgst, f.sgst, f.cess];
/** The section rows of a GSTR-1, a part or an amendment only when it is not nil. */
const sectionRows = (sections: Sections, labels: [string, string, string][], always: (code: string) => boolean): (string | number)[][] =>
  labels.filter(([code]) => sections.has(code) && (always(code) || !isNilFig(sections.get(code))))
    .map(([code, label, mapsTo]) => [code, label, mapsTo, ...figCells(sections.get(code)!)]);

export const buildGstr3bVsGstr1ComparisonReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const { g1, s3, row3, notes } = await fetchOutwardPair(clientId, client, month);

  const rows = sectionRows(g1.sections, GSTR1_SECTION_LABELS, (code) => !isPart(code) && !AMENDED.has(code));
  rows.push(['', 'GSTR-1 outward supplies for 3.1(a) + 3.1(b), net of notes and amendments', '3.1(a) + 3.1(b)', ...figCells(g1.out)]);
  rows.push(...sectionRows(g1.sections, ECO_LABELS, () => false));

  const sup = s3.sup_details;
  const h = (x: HeadAmt | undefined): (string | number)[] => [num(x?.txval), num(x?.iamt), num(x?.camt), num(x?.samt), num(x?.csamt)];
  const both = headSum(sup?.osup_det, sup?.osup_zero);
  const eco = s3.eco_dtls;
  rows.push(['', '', '', '', '', '', '', '']);
  rows.push(['', 'GSTR-3B Table 3.1(a) — Outward taxable supplies, as filed', '', ...h(sup?.osup_det)]);
  rows.push(['', 'GSTR-3B Table 3.1(b) — Zero rated supplies, as filed', '', ...h(sup?.osup_zero)]);
  rows.push(['', 'GSTR-3B Table 3.1(c) — Nil rated / exempted, as filed', '', num(sup?.osup_nil_exmp?.txval), 0, 0, 0, 0]);
  rows.push(['', 'GSTR-3B Table 3.1(e) — Non-GST outward supplies, as filed', '', num(sup?.osup_nongst?.txval), 0, 0, 0, 0]);
  if (num(eco?.eco_sup?.txval)) rows.push(['', 'GSTR-3B Table 3.1.1(i) — Supplies on which the operator pays tax u/s 9(5)', '', ...h(eco?.eco_sup)]);
  if (num(eco?.eco_reg_sup?.txval)) rows.push(['', 'GSTR-3B Table 3.1.1(ii) — Supplies through an operator who pays the tax', '', num(eco?.eco_reg_sup?.txval), 0, 0, 0, 0]);
  if (!g1.missing.length) {
    rows.push(['', 'Difference: GSTR-3B 3.1(a) + 3.1(b) less GSTR-1', '',
      r2(both.txval - g1.out.value), r2(both.igst - g1.out.igst), r2(both.cgst - g1.out.cgst), r2(both.sgst - g1.out.sgst), r2(both.cess - g1.out.cess)]);
  }

  return scoped(g1, {
    title: 'GSTR 3B vs GSTR 1 Comparison Report',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Period: ${g1.scope.label}   |   GSTR-1 ARN: ${arnsOf(g1)}   |   GSTR-3B ARN: ${row3.arn || '—'}   |   Every GSTR-1 section and which GSTR-3B Table 3.1 row it feeds, both as on the portal. Supplies to an SEZ, exports and their notes are zero rated, 3.1(b); the "of which" rows split B2B and the notes where the pull has the parts and they are not nil. Notes are net, credit notes reducing; an amendment is shown at what it changes, not at its revised value.`, [missingWords(g1), ...notes]),
    headers: ['GSTR-1 Section', 'Description', 'Maps to GSTR-3B Table', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'Cess'],
    rows,
    fileNameBase: `GSTR3B_vs_GSTR1_Comparison_${fileSafe(client.name)}_${month.replace('/', '-')}`,
    columnWidths: [10, 40, 20, 16, 14, 14, 14, 12],
  });
};

// ────────────── REPORT 4: GSTR-3B vs GSTR-2B ITC Report ──────────────────

export const buildGstr3bVsGstr2bItcReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const [{ s: g3, note: note3 }, g2bRow] = await Promise.all([
    fetchFiledGstr3b(clientId, client, month),
    fetchFiledReturn(clientId, month, 'GSTR2B'),
  ]);
  if (!g2bRow || !g2bRow.summary || Object.keys(g2bRow.summary).length === 0) throw new Error(notPulledMsg(client, month, 'GSTR-2B'));
  const statement = docsFrom2B(g2bRow.summary, month);
  // The 2B's own ITC-available figures; its documents only where the pull has no summary.
  const lines = statement ? twoBLines(statement) : [];
  const avail = lines.filter((l) => l.doc.bucket === 'available');
  const notAvail = lines.filter((l) => l.doc.bucket !== 'available');
  const sumOf = (k: 'igst' | 'cgst' | 'sgst') => avail.reduce((a, l) => a + l[k], 0);
  const { igst: eIgst, cgst: eCgst, sgst: eSgst } = statement?.meta.portalItc ?? { igst: sumOf('igst'), cgst: sumOf('cgst'), sgst: sumOf('sgst') };
  const g2bTotal = eIgst + eCgst + eSgst;
  const itcAvail = headSum(...ITC_AVL_TYPES.map((ty) => findItc(g3.itc_elg?.itc_avl, ty)));
  const g3bTotal = itcAvail.igst + itcAvail.cgst + itcAvail.sgst;

  const rows: (string | number)[][] = [
    ['IGST', eIgst, itcAvail.igst, itcAvail.igst - eIgst],
    ['CGST', eCgst, itcAvail.cgst, itcAvail.cgst - eCgst],
    ['SGST', eSgst, itcAvail.sgst, itcAvail.sgst - eSgst],
    ['Total', g2bTotal, g3bTotal, g3bTotal - g2bTotal],
  ];
  if (notAvail.length) {
    const na = (k: 'igst' | 'cgst' | 'sgst') => r2(notAvail.reduce((a, l) => a + l[k], 0));
    rows.push(['', '', '', '']);
    rows.push([`In the GSTR-2B with ITC NOT available (${notAvail.filter((l) => !l.doc.offsetOf).length} documents), not in the figures above`, r2(na('igst') + na('cgst') + na('sgst')), '', '']);
  }

  return {
    title: 'GSTR 3B vs GSTR 2B ITC Report',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Period: ${formatMonthLabel(month)}   |   Both sides pulled directly from the portal — not the Excel-imported 2B used by 2B Reconciliation. "As per GSTR-2B" is the 2B's own ITC available: invoices, notes, ISD, imports and reverse charge, less credit notes, and amendments by what they change. "As per GSTR-3B" is Table 4(A) ITC Available (gross), which also includes import of services and reverse charge on unregistered suppliers, and earlier months' credit reclaimed, so it can run higher by those.`, [note3, stateWords(g2bRow, `GSTR-2B of ${formatMonthLabel(month)}`)]),
    headers: ['Tax Head', 'As per GSTR-2B (ITC available, net)', 'As per GSTR-3B (Table 4A, gross ITC available)', 'Variance'],
    rows,
    fileNameBase: `GSTR3B_vs_GSTR2B_ITC_${fileSafe(client.name)}_${month.replace('/', '-')}`,
    columnWidths: [30, 26, 32, 14],
  };
};

// ────────────── REPORT 5: GSTR-3B vs GSTR-2A ITC Report ──────────────────

export const buildGstr3bVsGstr2aItcReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const [{ s: g3, note: note3 }, g2a] = await Promise.all([
    fetchFiledGstr3b(clientId, client, month),
    loadTwoA(clientId, month),
  ]);
  if (!g2a) throw new Error(notPulledMsg(client, month, 'GSTR-2A'));
  // Reverse charge is left out of the 2A side: its ITC goes to 4(A)(3) on payment, not on the supplier's reporting.
  const lines = g2a.lines.filter((l) => !l.doc.reverseCharge);
  const rcm = g2a.lines.filter((l) => l.doc.reverseCharge);
  const sum = (ls: typeof lines, k: 'igst' | 'cgst' | 'sgst') => r2(ls.reduce((a, l) => a + l[k], 0));
  const tax = (ls: typeof lines) => r2(sum(ls, 'igst') + sum(ls, 'cgst') + sum(ls, 'sgst'));
  const aIgst = sum(lines, 'igst'), aCgst = sum(lines, 'cgst'), aSgst = sum(lines, 'sgst');
  const g2aTotal = r2(aIgst + aCgst + aSgst);
  const itcAvail = headSum(...ITC_AVL_TYPES.map((ty) => findItc(g3.itc_elg?.itc_avl, ty)));
  const g3bTotal = itcAvail.igst + itcAvail.cgst + itcAvail.sgst;

  const rows: (string | number)[][] = [
    ['IGST', aIgst, itcAvail.igst, r2(itcAvail.igst - aIgst)],
    ['CGST', aCgst, itcAvail.cgst, r2(itcAvail.cgst - aCgst)],
    ['SGST', aSgst, itcAvail.sgst, r2(itcAvail.sgst - aSgst)],
    ['Total', g2aTotal, r2(g3bTotal), r2(g3bTotal - g2aTotal)],
    ['', '', '', ''],
    ['How the GSTR-2A figure is made up (tax)', '', '', ''],
    ['Invoices', tax(lines.filter((l) => !l.doc.isAmendment && l.doc.family === 'INV')), '', ''],
    ['Debit notes', g2a.sectionsRead.includes('CDNR') ? tax(lines.filter((l) => !l.doc.isAmendment && l.doc.family === 'DN')) : 'Not read', '', ''],
    ['Less: credit notes', g2a.sectionsRead.includes('CDNR') ? tax(lines.filter((l) => !l.doc.isAmendment && l.doc.family === 'CN')) : 'Not read', '', ''],
    ['Amendments, what they change', tax(lines.filter((l) => l.doc.isAmendment)), '', ''],
  ];
  if (rcm.length) rows.push(['Reverse charge documents, left out above', tax(rcm), '', '']);

  return {
    title: 'GSTR 3B vs GSTR 2A ITC Report',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Period: ${formatMonthLabel(month)}   |   Both sides pulled directly from the portal — not the Excel-imported 2A used elsewhere. "As per GSTR-2A" is every document of the 2A without reverse charge, less credit notes, each amendment at what it changes. The 2A does not say whether credit is available (the 2B does), so this is a broader, rougher figure than the GSTR-2B report's. "As per GSTR-3B" is Table 4(A) ITC Available (gross).`, [note3, ...g2a.notes]),
    headers: ['Tax Head', 'As per GSTR-2A (net of notes, non-RCM)', 'As per GSTR-3B (Table 4A, gross ITC available)', 'Variance'],
    rows,
    fileNameBase: `GSTR3B_vs_GSTR2A_ITC_${fileSafe(client.name)}_${month.replace('/', '-')}`,
    columnWidths: [40, 28, 32, 14],
  };
};

// ────────────── REPORT 6: GSTR-3B Annual Summary Report ──────────────────

export const buildGstr3bAnnualSummaryReport = async (clientId: string, anyMonthInFy: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const { fyLabel, months } = fyMonthsForKey(anyMonthInFy);
  const { data: filedRows, error } = await selectOptional('gst_filed_returns', 'period_month, summary, status, arn, filed_date, updated_at', FILED_ROW_OPTIONAL, (cols) => supabase
    .from('gst_filed_returns').select(cols).eq('client_id', clientId).eq('return_type', 'GSTR3B').in('period_month', months));
  if (error) throw error;
  const held = (filedRows || []) as unknown as (FiledReturnRow & { period_month: string })[];
  const byMonth = new Map(held.map((r) => [r.period_month, r.summary as Gstr3bSummary]));
  const notes = months.map((m) => stateWords(held.find((r) => r.period_month === m) ?? null, formatMonthLabel(m)));

  let totOut = 0, totRcm = 0, totLiab = 0, totItcAvail = 0, totItcNet = 0, totPayable = 0, pulled = 0;
  const rows: (string | number)[][] = months.map((m) => {
    const s = byMonth.get(m);
    if (!s || Object.keys(s).length === 0) return [formatMonthLabel(m), 'NOT PULLED', '', '', '', '', ''];
    pulled++;
    // Outward = 3.1(a) + 3.1(b): the IGST on exports and SEZ supplies with payment is payable too.
    const outward = headSum(s.sup_details?.osup_det, s.sup_details?.osup_zero);
    const rcm = headSum(s.sup_details?.isup_rev);
    const liab = outward.igst + outward.cgst + outward.sgst + rcm.igst + rcm.cgst + rcm.sgst;
    const itcAvail = headSum(...ITC_AVL_TYPES.map((ty) => findItc(s.itc_elg?.itc_avl, ty)));
    const itcNetVal = num(s.itc_elg?.itc_net?.iamt) + num(s.itc_elg?.itc_net?.camt) + num(s.itc_elg?.itc_net?.samt);
    const payable = num(s.tt_val?.tt_pay);
    const outwardTot = outward.igst + outward.cgst + outward.sgst, rcmTot = rcm.igst + rcm.cgst + rcm.sgst, itcAvailTot = itcAvail.igst + itcAvail.cgst + itcAvail.sgst;
    totOut += outwardTot; totRcm += rcmTot; totLiab += liab; totItcAvail += itcAvailTot; totItcNet += itcNetVal; totPayable += payable;
    return [formatMonthLabel(m), outwardTot, rcmTot, liab, itcAvailTot, itcNetVal, payable];
  });
  rows.push(['TOTAL — ' + fyLabel, totOut, totRcm, totLiab, totItcAvail, totItcNet, totPayable]);

  return {
    title: 'GSTR 3B Annual Summary Report',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   ${fyLabel}   |   As filed on the portal for each month (${pulled}/${months.length} months pulled — the rest show NOT PULLED; use GSTR-3B (Filed on Portal)'s Pull button for each missing month). A quarterly filer's GSTR-3B stands in the last month of its quarter.`, notes),
    headers: ['Month', 'Outward Liability (3.1a + 3.1b)', 'RCM Liability', 'Total Liability', 'ITC Available', 'Net ITC', 'Total Payable (as filed)'],
    rows,
    fileNameBase: `GSTR3B_Annual_Summary_${fileSafe(client.name)}_${fyLabel.replace(/\s+/g, '_')}`,
    columnWidths: [14, 18, 16, 16, 16, 14, 20],
  };
};

// ────────────── ITC cross-utilization (Rule 88A) ──────────────────────────
// Kept here (unused by this file's own reports now — see REPORT 7 below,
// which uses the portal's own as-filed aggregate instead of this estimate)
// because interestScrutinyReports.ts still uses it against the computed
// draft GSTR-3B for interest working — a genuine, separate need from this
// file's own "as filed" reports, out of scope for this pass.

export interface TaxHeadAmounts { igst: number; cgst: number; sgst: number }

// Standard IGST-first cross-utilization order under Rule 88A (inserted 2019):
// IGST ITC must be fully exhausted (against IGST, then CGST, then SGST
// liability) before CGST/SGST ITC can be used at all; CGST ITC then covers
// CGST liability first with any remainder going to IGST liability, and SGST
// ITC mirrors that for SGST — CGST ITC can never offset SGST liability or
// vice versa. This is the common practical ordering GST software uses within
// the law's permitted flexibility — the portal's actual filing-time
// allocation can differ if the filer chose a different order.
export function computeItcOffset(liability: TaxHeadAmounts, itcAvailable: TaxHeadAmounts) {
  let igstItc = itcAvailable.igst, cgstItc = itcAvailable.cgst, sgstItc = itcAvailable.sgst;
  let igstLiab = liability.igst, cgstLiab = liability.cgst, sgstLiab = liability.sgst;

  const igstFromIgst = Math.min(igstItc, igstLiab); igstItc -= igstFromIgst; igstLiab -= igstFromIgst;
  const cgstFromIgst = Math.min(igstItc, cgstLiab); igstItc -= cgstFromIgst; cgstLiab -= cgstFromIgst;
  const sgstFromIgst = Math.min(igstItc, sgstLiab); igstItc -= sgstFromIgst; sgstLiab -= sgstFromIgst;
  const cgstFromCgst = Math.min(cgstItc, cgstLiab); cgstItc -= cgstFromCgst; cgstLiab -= cgstFromCgst;
  const igstFromCgst = Math.min(cgstItc, igstLiab); cgstItc -= igstFromCgst; igstLiab -= igstFromCgst;
  const sgstFromSgst = Math.min(sgstItc, sgstLiab); sgstItc -= sgstFromSgst; sgstLiab -= sgstFromSgst;
  const igstFromSgst = Math.min(sgstItc, igstLiab); sgstItc -= igstFromSgst; igstLiab -= igstFromSgst;

  return {
    offset: { igstFromIgst, cgstFromIgst, sgstFromIgst, cgstFromCgst, igstFromCgst, sgstFromSgst, igstFromSgst },
    cashPayable: { igst: igstLiab, cgst: cgstLiab, sgst: sgstLiab },
    itcCarriedForward: { igst: igstItc, cgst: cgstItc, sgst: sgstItc },
  };
}

// ────────────── REPORT 7: GSTR-3B Offset Summary ──────────────────────────

export const buildGstr3bOffsetSummaryReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const client = await fetchClient(clientId);
  const { row, s, note } = await fetchFiledGstr3b(clientId, client, month);
  // 3.1(a) + 3.1(b) + 3.1(d): 3.1(b) carries the IGST on exports and SEZ supplies with payment.
  const total = headSum(s.sup_details?.osup_det, s.sup_details?.osup_zero, s.sup_details?.isup_rev);
  const tt = s.tt_val || {};

  const rows: (string | number)[][] = [
    ['IGST Liability (as filed)', total.igst],
    ['CGST Liability (as filed)', total.cgst],
    ['SGST Liability (as filed)', total.sgst],
    ['Total Liability', total.igst + total.cgst + total.sgst],
    ['', ''],
    ['ITC Utilised (as filed, aggregate)', num(tt.tt_itc_pd)],
    ['Cash Paid (as filed, aggregate)', num(tt.tt_csh_pd)],
    ['Total Payable (as filed)', num(tt.tt_pay)],
  ];

  return {
    title: 'GSTR 3B Offset Summary',
    subtitle: withNotes(`Client: ${client.name}   |   GSTIN: ${client.gstin || '—'}   |   Period: ${formatMonthLabel(month)}   |   ARN: ${row.arn || '—'}   |   As filed on the portal. The portal's own GSTR-3B summary API states total liability per head but ITC utilisation and cash paid only in aggregate — it doesn't expose which ITC head funded which liability head, so the earlier computed-draft version's per-head Rule 88A allocation (an assumption about cross-utilization order) has been dropped rather than guessed at.`, [note]),
    headers: ['Component', 'Amount'],
    rows,
    fileNameBase: `GSTR3B_Offset_Summary_${fileSafe(client.name)}_${month.replace('/', '-')}`,
    columnWidths: [40, 20],
  };
};
