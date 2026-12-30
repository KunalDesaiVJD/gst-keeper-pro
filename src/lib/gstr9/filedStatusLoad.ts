import { supabase } from '@/integrations/supabase/client';
import {
  annualPeriodOf, G9_FIGURE_ROWS, PDF_ROW, pickFiling, readPdfRow, STATUS_ROW,
  type AnnualPdf, type FilingRow, type PdfRow, type PortalFiling,
} from './filedStatus';
import type { LockMark } from './filingLock';
import { loadLockMarks } from './filingLockApi';

/** One client's year: what the portal said about each return, and its filed PDF (2 Dec 2026). */
export interface AnnualFilings {
  g9: PortalFiling | null;
  g9c: PortalFiling | null;
  p9?: AnnualPdf | null;
  p9c?: AnnualPdf | null;
  /** Filed while the working was not locked, or open again since (§61). */
  m9?: LockMark | null;
  m9c?: LockMark | null;
}

/** Every client's (or one client's) GSTR-9 / 9C filings for the year. */
export async function loadAnnualFilings(financialYear: string, clientId?: string): Promise<Map<string, AnnualFilings>> {
  const period = annualPeriodOf(financialYear);
  const out = new Map<string, AnnualFilings>();
  if (!period) return out;
  const marksRead = loadLockMarks(financialYear);
  const rows: FilingRow[] = [];
  for (let from = 0; ; from += 1000) {
    let q = supabase
      .from('gst_filed_returns')
      .select('client_id, return_type, status, arn, filed_date, pulled_at, updated_at')
      .eq('period_month', period);
    if (clientId) q = q.eq('client_id', clientId);
    const { data, error } = await q
      .in('return_type', [STATUS_ROW['GSTR-9'], STATUS_ROW['GSTR-9C'], ...G9_FIGURE_ROWS])
      .order('id')
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as unknown as FilingRow[]));
    if (!data || data.length < 1000) break;
  }
  // The filed PDFs (extension 0.20.3): the address and the reason only, never the whole summary.
  const pdfs = new Map<string, PdfRow & { client_id: string; return_type: string }>();
  for (let from = 0; ; from += 1000) {
    // Untyped select (a JSON path), so the generated types do not have to expand it.
    const sel: string = 'client_id, return_type, status, arn, pulled_at, updated_at, pdf_url:summary->>pdf_url, note:summary->>note';
    let q = supabase.from('gst_filed_returns').select(sel).eq('period_month', period);
    if (clientId) q = q.eq('client_id', clientId);
    const { data, error } = await q.in('return_type', [PDF_ROW['GSTR-9'], PDF_ROW['GSTR-9C']]).order('id').range(from, from + 999);
    if (error) break; // the status still shows without the PDFs
    ((data ?? []) as unknown as Array<Record<string, string | null>>).forEach((r) => {
      if (r.client_id && r.return_type) {
        pdfs.set(`${r.client_id}|${r.return_type}`, {
          client_id: r.client_id, return_type: r.return_type, status: r.status, arn: r.arn, pulled_at: r.pulled_at, updated_at: r.updated_at,
          summary: { pdf_url: r.pdf_url, note: r.note },
        });
      }
    });
    if (!data || data.length < 1000) break;
  }
  const marks = await marksRead;
  const byClient = new Map<string, FilingRow[]>();
  rows.forEach((r) => { if (r.client_id) byClient.set(r.client_id, [...(byClient.get(r.client_id) ?? []), r]); });
  const ids = new Set([...byClient.keys(), ...[...pdfs.values()].map((p) => p.client_id)]);
  ids.forEach((id) => {
    const list = byClient.get(id) ?? [];
    out.set(id, {
      g9: pickFiling(list, 'GSTR-9'),
      g9c: pickFiling(list, 'GSTR-9C'),
      p9: readPdfRow(pdfs.get(`${id}|${PDF_ROW['GSTR-9']}`)),
      p9c: readPdfRow(pdfs.get(`${id}|${PDF_ROW['GSTR-9C']}`)),
      m9: marks.get(`${id}|GSTR-9`) ?? null,
      m9c: marks.get(`${id}|GSTR-9C`) ?? null,
    });
  });
  return out;
}
