// A pulled GSTR-2A as the figures the Reports Hub adds up: invoices and debit
// notes plus, credit notes minus, an amended document only by what it changes.
//
// The 2A lists an amendment (B2BA, CDNA) at its REVISED value and, unlike the
// 2B, states nowhere what it was first reported at. So the earlier document is
// looked for in the client's GSTR-2A of the earlier months held (its latest
// earlier amendment first, else the document itself) and taken off. Where none
// is held the amendment is listed but left out of every total, and the report
// says so: counting it in full would count the document twice. A section a pull
// could not read is said, never taken as nil. Positions:
// docs/GSTR2A_2B_RECO_POSITIONS.md.
import { supabase } from '@/integrations/supabase/client';
import { selectOptional } from '@/lib/optionalColumns';
import { docSign, docsFrom2A, sectionLabel } from '@/lib/itcReco/sources';
import type { RecoDoc, Statement } from '@/lib/itcReco/types';
import { FILED_ROW_OPTIONAL, type FiledReturnRow } from './filedReturnReports';
import type { TwoBLine } from './gstr2bLines';
import { stateWords } from './pullState';
import { formatMonthLabel } from './allClientsReports';

const r2 = (n: number) => Math.round(n * 100) / 100;
const norm = (v: string | null | undefined) => String(v ?? '').trim().toUpperCase();
const order = (period: string) => { const [m, y] = period.split('/').map(Number); return (y || 0) * 12 + (m || 0); };
const isNote = (d: RecoDoc) => d.family === 'CN' || d.family === 'DN';

export interface TwoALines {
  /** What the totals add up: documents, and for each amendment counted a line taking off what was reported earlier. */
  lines: TwoBLine[];
  /** Amendments whose earlier document is in no GSTR-2A held: listed, never counted. */
  uncounted: TwoBLine[];
}

const lineOf = (doc: RecoDoc, sign: number): TwoBLine => {
  const v = (n: number) => r2(sign * n) || 0; // never a negative zero
  return { doc, txval: v(doc.taxable), igst: v(doc.igst), cgst: v(doc.cgst), sgst: v(doc.sgst), cess: v(doc.cess), tax: v(doc.igst + doc.cgst + doc.sgst + doc.cess) };
};

/** What was last reported for the document `d` amends, in the earlier statements. */
function lastReported(d: RecoDoc, earlier: Statement[]): RecoDoc | null {
  const number = norm(d.original?.number ?? d.number);
  const date = d.original?.date ?? null;
  if (!number) return null;
  const same = (x: RecoDoc, n: string | null | undefined, dt: string | null | undefined) =>
    x.ctin === d.ctin && isNote(x) === isNote(d) && norm(n) === number && (!date || !dt || dt === date);
  for (const st of earlier) {
    const amended = st.docs.find((x) => x.isAmendment && same(x, x.original?.number, x.original?.date));
    if (amended) return amended;
    const own = st.docs.find((x) => !x.isAmendment && same(x, x.number, x.date));
    if (own) return own;
  }
  return null;
}

/** `earlier`: the client's other GSTR-2A statements, in any order; those of a later month are not looked at. */
export function twoALines(st: Statement, earlier: Statement[] = []): TwoALines {
  const before = earlier.filter((e) => order(e.meta.period) < order(st.meta.period)).sort((a, b) => order(b.meta.period) - order(a.meta.period));
  const rank = (s: string) => { const i = ['B2B', 'CDNR', 'B2BA', 'CDNRA'].indexOf(s); return i < 0 ? 9 : i; };
  const lines: TwoBLine[] = [];
  const uncounted: TwoBLine[] = [];
  for (const d of [...st.docs].sort((a, b) => rank(a.section) - rank(b.section) || a.ctin.localeCompare(b.ctin))) {
    const line = lineOf(d, docSign(d));
    if (!d.isAmendment) { lines.push(line); continue; }
    const prev = lastReported(d, before);
    if (!prev) { uncounted.push(line); continue; }
    lines.push(line, lineOf({
      ...prev, ref: `${d.ref}|offset`, section: d.section, isAmendment: true, offsetOf: 1, statementPeriod: st.meta.period, reverseCharge: d.reverseCharge,
      original: { number: d.original?.number ?? prev.number, date: d.original?.date ?? prev.date },
    }, -docSign(prev)));
  }
  return { lines, uncounted };
}

/** What the pull could not read or count, in words (empty when all is read). */
export function twoAGaps(summary: unknown, st: Statement, uncounted: TwoBLine[]): string[] {
  const root = (summary && typeof summary === 'object' ? summary : {}) as Record<string, unknown>;
  const meta = (root._meta && typeof root._meta === 'object' ? root._meta : {}) as Record<string, unknown>;
  const read = new Set(st.meta.sectionsRead);
  const why = (v: unknown, older: string) => (typeof v === 'string' && v.trim() ? v.trim() : older);
  const out: string[] = [];
  if (!read.has('CDNR')) out.push(`credit and debit notes are not read (${why(meta.cdnProblem, 'pull made before they were asked for')}): not in these figures, which is not the same as nil`);
  for (const [section, key] of [['B2BA', 'b2ba'], ['CDNRA', 'cdna']] as const) {
    if (read.has(section) || meta[`${key}NoData`]) continue;
    out.push(`${sectionLabel(section)} are not read (${why(meta[`${key}Problem`], 'pull made before they were asked for')})`);
  }
  if (st.meta.failedSuppliers) out.push(`the invoices of ${st.meta.failedSuppliers} supplier${st.meta.failedSuppliers === 1 ? '' : 's'} could not be read`);
  if (st.meta.cdnFailedSuppliers) out.push(`the notes of ${st.meta.cdnFailedSuppliers} supplier${st.meta.cdnFailedSuppliers === 1 ? '' : 's'} could not be read`);
  for (const [key, what] of [['b2baFailed', 'amended invoices'], ['cdnaFailed', 'amended notes']] as const) {
    const n = Number(meta[key]);
    if (n > 0) out.push(`the ${what} of ${n} supplier${n === 1 ? '' : 's'} could not be read`);
  }
  if (uncounted.length) {
    out.push(`${uncounted.length} amended document${uncounted.length === 1 ? ' is' : 's are'} left out of the totals, the document first reported being in no GSTR-2A held (pull the earlier months to count ${uncounted.length === 1 ? 'it' : 'them'})`);
  }
  return out;
}

export interface TwoARead extends TwoALines {
  row: FiledReturnRow;
  statement: Statement;
  /** The sections the 2A of this pull holds. */
  sectionsRead: string[];
  gaps: string[];
  /** The gaps and the row's own state, for the report's subtitle. */
  notes: string[];
}

/** One month's GSTR-2A with its amendments netted; null when it is not pulled. */
export async function loadTwoA(clientId: string, month: string): Promise<TwoARead | null> {
  const { data, error } = await selectOptional('gst_filed_returns', 'arn, filed_date, status, summary, updated_at', FILED_ROW_OPTIONAL, (cols) => supabase
    .from('gst_filed_returns').select(cols)
    .eq('client_id', clientId).eq('period_month', month).eq('return_type', 'GSTR2A').maybeSingle());
  if (error) throw error;
  const row = data as unknown as FiledReturnRow | null;
  const statement = row ? docsFrom2A(row.summary, month) : null;
  if (!row || !statement) return null;
  // The earlier months are read only for a month that amends something.
  let earlier: Statement[] = [];
  if (statement.docs.some((d) => d.isAmendment)) {
    const { data: all, error: e } = await supabase.from('gst_filed_returns').select('period_month, summary').eq('client_id', clientId).eq('return_type', 'GSTR2A');
    if (e) throw e;
    earlier = (all ?? []).filter((r) => order(r.period_month) < order(month))
      .map((r) => docsFrom2A(r.summary, r.period_month)).filter((s): s is Statement => !!s);
  }
  const read = twoALines(statement, earlier);
  const gaps = twoAGaps(row.summary, statement, read.uncounted);
  const label = `GSTR-2A of ${formatMonthLabel(month)}`;
  return {
    ...read, row, statement, gaps, sectionsRead: statement.meta.sectionsRead,
    notes: [stateWords(row, label), gaps.length ? `${label}: ${gaps.join('; ')}` : null].filter((x): x is string => !!x),
  };
}
