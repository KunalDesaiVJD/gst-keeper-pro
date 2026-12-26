// The 4 PAN-Based reports: a GSTIN's PAN is embedded in the GSTIN itself
// (characters 3-12 of the standard 15-char format — state code, then PAN,
// then entity number, 'Z', checksum), so grouping every client under the
// same firm-PAN needs no portal call and no new schema. The rollup ITSELF
// makes no new portal call, but the per-GSTIN figures it rolls up are now
// the as-filed portal data (gst_filed_returns) instead of this app's
// computed draft or the Excel-imported 2A/2B — any GSTIN not yet pulled for
// the period shows NOT PULLED rather than a silent zero.

import { supabase } from '@/integrations/supabase/client';
import type { ReportTable } from './allClientsReports';
import { formatMonthLabel } from './allClientsReports';
import { fetchFiledReturn, hasSummary, type Gstr3bSummary, type TypedAmt } from './filedReturnReports';
import { loadGstr3bSide, loadOutwardSide } from './gstr1Outward';
import { loadTwoA } from './gstr2aLines';
import { twoBLines, type TwoBLine } from './gstr2bLines';
import { stateWords, withNotes } from './pullState';
import { docsFrom2B } from '@/lib/itcReco/sources';

interface ClientLite { id: string; name: string; gstin: string; }

const fileSafe = (s: string) => s.replace(/\s+/g, '_');
const r2 = (n: number) => Math.round(n * 100) / 100 || 0;
const num = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

export const derivePan = (gstin: string): string => (gstin || '').toUpperCase().trim().slice(2, 12);

export const fetchPanGroup = async (clientId: string): Promise<{ pan: string; group: ClientLite[] }> => {
  const { data: clientRow } = await supabase.from('clients').select('id, name, gstin').eq('id', clientId).maybeSingle();
  const client = (clientRow || { id: clientId, name: 'Unknown', gstin: '' }) as ClientLite;
  const pan = derivePan(client.gstin);
  if (pan.length !== 10) throw new Error(`${client.name}'s GSTIN (${client.gstin || '—'}) doesn't look like a valid 15-character GSTIN — can't derive a PAN to group by.`);
  const { data: allClients } = await supabase.from('clients').select('id, name, gstin').order('name');
  const group = ((allClients || []) as ClientLite[]).filter((c) => derivePan(c.gstin) === pan);
  return { pan, group };
};

const findItc = (arr: TypedAmt[] | undefined, ty: string) => (Array.isArray(arr) ? arr.find((x) => x.ty === ty) : undefined) || {};
const itcAvailGross = (s: Gstr3bSummary) => ['IMPG', 'IMPS', 'ISRC', 'ISD', 'OTH']
  .map((ty) => findItc(s.itc_elg?.itc_avl, ty))
  .reduce((a, r) => a + num(r.iamt) + num(r.camt) + num(r.samt), 0);
const taxOf = (h: { iamt?: number; camt?: number; samt?: number } | undefined) => num(h?.iamt) + num(h?.camt) + num(h?.samt);
// Output tax, 3.1(a) + 3.1(b): what GSTR-1's TTL_LIAB states. 3.1(b) carries
// the IGST on exports and SEZ supplies with payment, which TTL_LIAB counts
// too. 3.1(d) (reverse charge on inward supplies) is not in GSTR-1 at all.
const outputTax = (s: Gstr3bSummary) => taxOf(s.sup_details?.osup_det) + taxOf(s.sup_details?.osup_zero);
// Total liability, 3.1(a) + 3.1(b) + 3.1(d).
const totalLiability = (s: Gstr3bSummary) => outputTax(s) + taxOf(s.sup_details?.isup_rev);

/** One entity's return. A file of another GSTIN is noted and left out; it never stops the whole group. */
const readOwn = async (c: ClientLite, month: string, type: 'GSTR2B' | 'GSTR3B', notes: string[]) => {
  try {
    return await fetchFiledReturn(c.id, month, type);
  } catch (e) {
    if (!/is of another GSTIN/.test(e instanceof Error ? e.message : '')) throw e;
    notes.push((e as Error).message.replace(/\.$/, ''));
    return null;
  }
};

/**
 * The two returns of one entity for the period `month` is in: the month, or
 * for a quarterly filer the quarter's GSTR-1 / IFF months against its one
 * GSTR-3B (gstr1Outward.ts).
 */
const entityReturns = async (c: ClientLite, month: string) => {
  const g1 = await loadOutwardSide(c.id, month);
  const g3 = await loadGstr3bSide(c.id, g1.scope);
  const missing = [
    g1.missing.length ? `GSTR-1 of ${g1.missing.map(formatMonthLabel).join(', ')}` : '',
    hasSummary(g3.row) ? '' : `GSTR-3B of ${formatMonthLabel(g1.scope.period3b)}`,
  ].filter(Boolean);
  const notes = [...g1.notes, ...g3.notes].map((n) => `${c.gstin || c.name}: ${n}`);
  return { period: g1.scope.label, missing, notes, g1: g1.out, g3: missing.length ? null : g3.row!.summary as Gstr3bSummary };
};

// ────── REPORT 1: Output Liability as per GSTR 1 and GSTR 3B (PAN) ───────

export const buildPanOutputLiabilityReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const { pan, group } = await fetchPanGroup(clientId);

  let totG1 = 0, totG3b = 0, pulled = 0;
  const rows: (string | number)[][] = [];
  const notes: string[] = [];
  for (const c of group) {
    const e = await entityReturns(c, month);
    if (!e.g3) {
      rows.push([c.name, c.gstin || '—', e.period, 'NOT PULLED', '', '']);
      notes.push(`${c.gstin || c.name}: not pulled: ${e.missing.join(' and ')}`);
      continue;
    }
    pulled++;
    notes.push(...e.notes);
    const g1Tax = r2(e.g1.igst + e.g1.cgst + e.g1.sgst);
    const g3bTax = r2(outputTax(e.g3));
    totG1 += g1Tax; totG3b += g3bTax;
    rows.push([c.name, c.gstin || '—', e.period, g1Tax, g3bTax, r2(g3bTax - g1Tax)]);
  }
  rows.push(['TOTAL — PAN ' + pan, '', '', r2(totG1), r2(totG3b), r2(totG3b - totG1)]);

  return {
    title: 'Output Liability as per GSTR 1 and GSTR 3B (PAN-Based)',
    subtitle: withNotes(`PAN: ${pan}   |   ${group.length} GSTIN(s), ${pulled} pulled for this period   |   Period: ${formatMonthLabel(month)}   |   Both sides as filed on the portal for each entity — GSTINs not yet pulled show NOT PULLED. GSTR-1 is net of notes and amendments. GSTR-3B's output liability is the tax of 3.1(a) and 3.1(b) (exports and SEZ supplies with payment), the supplies GSTR-1 reports; reverse charge on inward supplies (3.1(d)) is not in GSTR-1. A GSTIN filing GSTR-3B quarterly is compared for the quarter.`, notes),
    headers: ['Entity (GSTIN)', 'GSTIN', 'Return Period', 'GSTR-1 Output Tax', 'GSTR-3B Output Liability (3.1a + 3.1b)', 'Variance'],
    rows,
    fileNameBase: `PAN_Output_Liability_${pan}_${month.replace('/', '-')}`,
    columnWidths: [30, 18, 24, 18, 20, 14],
  };
};

// ──── REPORT 2: Liability per GSTR 1 and ITC Claimed per GSTR 3B (PAN) ───

export const buildPanLiabilityVsItcClaimedReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const { pan, group } = await fetchPanGroup(clientId);

  let totLiab = 0, totItc = 0, pulled = 0;
  const rows: (string | number)[][] = [];
  const notes: string[] = [];
  for (const c of group) {
    const e = await entityReturns(c, month);
    if (!e.g3) {
      rows.push([c.name, c.gstin || '—', e.period, 'NOT PULLED', '', '']);
      notes.push(`${c.gstin || c.name}: not pulled: ${e.missing.join(' and ')}`);
      continue;
    }
    pulled++;
    notes.push(...e.notes);
    const liab = r2(e.g1.igst + e.g1.cgst + e.g1.sgst);
    const itc = r2(itcAvailGross(e.g3));
    totLiab += liab; totItc += itc;
    rows.push([c.name, c.gstin || '—', e.period, liab, itc, r2(liab - itc)]);
  }
  rows.push(['TOTAL — PAN ' + pan, '', '', r2(totLiab), r2(totItc), r2(totLiab - totItc)]);

  return {
    title: 'Liability as per GSTR 1 and ITC Claimed as per GSTR 3B (PAN-Based)',
    subtitle: withNotes(`PAN: ${pan}   |   ${group.length} GSTIN(s), ${pulled} pulled for this period   |   Period: ${formatMonthLabel(month)}   |   Both sides as filed on the portal for each entity — GSTINs not yet pulled show NOT PULLED. GSTR-1 is net of notes and amendments. A GSTIN filing GSTR-3B quarterly is shown for the quarter.`, notes),
    headers: ['Entity (GSTIN)', 'GSTIN', 'Return Period', 'GSTR-1 Output Liability', 'GSTR-3B ITC Claimed (Table 4A)', 'Liability − ITC'],
    rows,
    fileNameBase: `PAN_Liability_vs_ITC_Claimed_${pan}_${month.replace('/', '-')}`,
    columnWidths: [30, 18, 24, 20, 24, 16],
  };
};

// ────── REPORT 3: GSTR 2A/2B Multiple Company Report (PAN) ───────────────
// Rolls up the portal-pulled GSTR-2A and GSTR-2B (gst_filed_returns) across
// every GSTIN sharing a PAN, NOT the Excel-imported tables 2B Reconciliation
// uses. Both net of credit notes and amendments. The two are compared only
// over what the 2A holds (invoices, and the notes and amendments its pull
// read); ISD credits and imports are in the 2B alone and shown apart.

/** Whether a 2B line is of a section this 2A read, so the two can be compared. */
const comparable = (l: TwoBLine, read2a: string[]): boolean => read2a.includes(l.doc.section);

export const buildPanMultipleCompany2A2BReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const { pan, group } = await fetchPanGroup(clientId);

  const sum = (ls: TwoBLine[], k: 'txval' | 'tax') => r2(ls.reduce((a, l) => a + l[k], 0));
  const docs = (ls: TwoBLine[]) => ls.filter((l) => !l.doc.offsetOf).length;
  const rows: (string | number)[][] = [];
  const notes: string[] = [];
  const tot = new Array<number>(9).fill(0);
  for (const c of group) {
    const [a, bRow] = await Promise.all([loadTwoA(c.id, month), readOwn(c, month, 'GSTR2B', notes)]);
    const st = hasSummary(bRow) ? docsFrom2B(bRow!.summary, month) : null;
    // A 2B saved as its summary only holds no documents to add up.
    const b = st && !(st.meta.summaryOnly && !st.docs.length) ? twoBLines(st) : null;
    const who = c.gstin || c.name;
    if (a) notes.push(...a.notes.map((n) => `${who}: ${n}`));
    if (st && !b) notes.push(`${who}: the GSTR-2B is held as its summary only, pull it again to read its documents`);
    const w = stateWords(bRow, `${who}: GSTR-2B of ${formatMonthLabel(month)}`);
    if (b && w) notes.push(w);

    const two = a ? [docs(a.lines), sum(a.lines, 'txval'), sum(a.lines, 'tax')] : null;
    const supplies = (b ?? []).filter((l) => /^(B2B|CDNR|ECO)A?$/.test(l.doc.section));
    const other = (b ?? []).filter((l) => !/^(B2B|CDNR|ECO)A?$/.test(l.doc.section));
    const yes = supplies.filter((l) => l.doc.bucket === 'available'), no = supplies.filter((l) => l.doc.bucket !== 'available');
    const twoB = b ? [docs(supplies), sum(supplies, 'txval'), sum(yes, 'tax'), sum(no, 'tax'), sum(other, 'tax')] : null;
    const diff = a && b ? r2(sum(b.filter((l) => comparable(l, a.sectionsRead)), 'tax') - sum(a.lines, 'tax')) : null;
    [...(two ?? [0, 0, 0]), ...(twoB ?? [0, 0, 0, 0, 0]), diff ?? 0].forEach((v, i) => { tot[i] = r2(tot[i] + v); });
    rows.push([c.name, c.gstin || '—', ...(two ?? ['NOT PULLED', '', '']), ...(twoB ?? ['NOT PULLED', '', '', '', '']), diff ?? '']);
  }
  rows.push(['TOTAL — PAN ' + pan, '', ...tot]);

  return {
    title: 'GSTR 2A/2B Multiple Company Report',
    subtitle: withNotes(`PAN: ${pan}   |   ${group.length} GSTIN(s)   |   Period: ${formatMonthLabel(month)}   |   Both sides pulled directly from the portal for each entity — not the Excel-imported 2A/2B. Net figures: credit notes reduce, an amendment counts only by what it changes. "2B − 2A" compares the tax of the sections the 2A pull read, whether or not the 2B gives the credit; ISD credits and imports are never in the 2A pull and stand apart. NOT PULLED means that GSTIN hasn't been pulled for this period yet.`, notes),
    headers: ['Entity (GSTIN)', 'GSTIN', '2A Documents', '2A Taxable Value', '2A Tax', '2B Documents', '2B Taxable Value', '2B Tax, ITC Available', '2B Tax, ITC Not Available', '2B Tax, ISD and Imports', '2B − 2A (Tax)'],
    rows,
    fileNameBase: `PAN_Multiple_Company_2A2B_${pan}_${month.replace('/', '-')}`,
    columnWidths: [28, 18, 12, 16, 14, 12, 16, 16, 16, 16, 14],
  };
};

// ────── REPORT 4: Net Output Liability Report (PAN) ───────────────────────
// Distinct from "Output Liability as per GSTR 1 and GSTR 3B" above: that
// report compares two independent as-filed figures for the same GROSS
// liability; this one rolls up the return's own as-filed total payable
// (aggregate, after ITC set-off) per GSTIN under a PAN.

export const buildPanNetOutputLiabilityReport = async (clientId: string, month: string): Promise<ReportTable> => {
  const { pan, group } = await fetchPanGroup(clientId);

  let totLiab = 0, totItcNet = 0, totPayable = 0, pulled = 0;
  const rows: (string | number)[][] = [];
  const notes: string[] = [];
  for (const c of group) {
    const g3row = await readOwn(c, month, 'GSTR3B', notes);
    if (!g3row?.summary || Object.keys(g3row.summary).length === 0) {
      rows.push([c.name, c.gstin || '—', 'NOT PULLED', '', '']);
      continue;
    }
    pulled++;
    const w = stateWords(g3row, `${c.gstin || c.name}: GSTR-3B of ${formatMonthLabel(month)}`);
    if (w) notes.push(w);
    const s = g3row.summary as Gstr3bSummary;
    const liab = totalLiability(s);
    const itcNet = num(s.itc_elg?.itc_net?.iamt) + num(s.itc_elg?.itc_net?.camt) + num(s.itc_elg?.itc_net?.samt);
    const payable = num(s.tt_val?.tt_pay);
    totLiab += liab; totItcNet += itcNet; totPayable += payable;
    rows.push([c.name, c.gstin || '—', liab, itcNet, payable]);
  }
  rows.push(['TOTAL — PAN ' + pan, '', totLiab, totItcNet, totPayable]);

  return {
    title: 'Net Output Liability Report (PAN-Based)',
    subtitle: withNotes(`PAN: ${pan}   |   ${group.length} GSTIN(s), ${pulled} pulled for this period   |   Period: ${formatMonthLabel(month)}   |   As filed on the portal's GSTR-3B for each entity — "Indicative Net Payable" is the return's own as-filed total payable (aggregate).`, notes),
    headers: ['Entity (GSTIN)', 'GSTIN', 'Total Liability', 'Net ITC Available', 'Total Payable (as filed)'],
    rows,
    fileNameBase: `PAN_Net_Output_Liability_${pan}_${month.replace('/', '-')}`,
    columnWidths: [30, 18, 18, 18, 20],
  };
};
