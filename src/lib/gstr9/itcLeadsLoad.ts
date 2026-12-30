// The bills a difference may come from (itcLeads.ts, docs §52): the year's bills not in 2B and not in books, and the
// documents of the pulled GSTR-2Bs of the year and of the next year up to October. Read only, for pointers: no figure
// of the working comes from here.
import { supabase } from '@/integrations/supabase/client';
import { docSign, docsFrom2B } from '@/lib/itcReco/sources';
import { nextFyItcPeriods } from './itcCase';
import type { LeadDoc } from './itcLeads';

const PAGE = 1000;
const n = (v: unknown) => Number(v) || 0;
const fyPeriods = (fy: string): string[] => {
  const y = Number(fy.slice(0, 4));
  return [4, 5, 6, 7, 8, 9, 10, 11, 12, 1, 2, 3].map((m) => `${String(m).padStart(2, '0')}/${m > 3 ? y : y + 1}`);
};
type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;
async function pages<T>(build: (from: number, to: number) => Page<T>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if ((data ?? []).length < PAGE) return out;
  }
}

async function read(clientId: string, fy: string): Promise<LeadDoc[]> {
  const months = fyPeriods(fy);
  const bill = 'id, date, supplier_name, supplier_invoice_number, input_igst, input_cgst, input_sgst, period_month';
  const [books, notBooked, twob] = await Promise.all([
    pages((a, b) => supabase.from('bills_not_in_2b').select(`${bill}, reversal_month, reclaim_month`)
      .eq('client_id', clientId).eq('is_carried_forward', false).in('period_month', months).order('id').range(a, b)),
    pages((a, b) => supabase.from('bills_not_in_books').select(`${bill}, book_entry_month`)
      .eq('client_id', clientId).eq('is_carried_forward', false).in('period_month', months).order('id').range(a, b)),
    // A 2B can be large: a few months a call, so no call runs long.
    Promise.all([months.slice(0, 4), months.slice(4, 8), months.slice(8), nextFyItcPeriods(fy)].map(async (ps) => {
      const { data, error } = await supabase.from('gst_filed_returns').select('period_month, summary')
        .eq('client_id', clientId).eq('return_type', 'GSTR2B').in('period_month', ps);
      if (error) throw new Error(error.message);
      return data ?? [];
    })).then((x) => x.flat()),
  ]);
  const tax = (r: { input_igst: unknown; input_cgst: unknown; input_sgst: unknown }) => ({ i: n(r.input_igst), c: n(r.input_cgst), s: n(r.input_sgst), x: 0 });
  const minus = (r: { input_igst: unknown; input_cgst: unknown }) => (n(r.input_igst) + n(r.input_cgst) < 0 ? { note: 'credit' as const } : {});
  return [
    ...books.map((r): LeadDoc => ({ src: 'books', period: r.period_month, number: r.supplier_invoice_number ?? '', supplier: r.supplier_name ?? '', date: r.date, tax: tax(r), reversedIn: r.reversal_month, reclaimedIn: r.reclaim_month, ...minus(r) })),
    ...notBooked.map((r): LeadDoc => ({ src: 'not_booked', period: r.period_month, number: r.supplier_invoice_number ?? '', supplier: r.supplier_name ?? '', date: r.date, tax: tax(r), bookedIn: r.book_entry_month, ...minus(r) })),
    ...twob.flatMap((r) => (docsFrom2B(r.summary, r.period_month)?.docs ?? []).filter((d) => !d.isAmendment).map((d): LeadDoc => {
      const k = docSign(d);
      return {
        src: '2b', period: r.period_month, number: d.number, supplier: d.supplierName ?? d.ctin, date: d.date,
        ...(d.family === 'CN' ? { note: 'credit' as const } : d.family === 'DN' ? { note: 'debit' as const } : {}),
        tax: { i: k * d.igst, c: k * d.cgst, s: k * d.sgst, x: k * d.cess },
      };
    })),
  ];
}

/** The same read serves the ITC tab, Review and the export for a few minutes. */
const KEEP_MS = 3 * 60_000;
const kept = new Map<string, { at: number; docs: Promise<LeadDoc[]> }>();
export function loadLeadDocs(clientId: string, fy: string): Promise<LeadDoc[]> {
  const key = `${clientId}|${fy}`;
  const k = kept.get(key);
  if (k && Date.now() - k.at < KEEP_MS) return k.docs;
  const docs = read(clientId, fy);
  kept.clear();
  kept.set(key, { at: Date.now(), docs });
  docs.catch(() => { if (kept.get(key)?.docs === docs) kept.delete(key); });
  return docs;
}
