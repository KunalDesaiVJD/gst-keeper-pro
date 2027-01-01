// Reads last year's GSTR-9 / 9C for lastYear.ts: the filed figures pulled from the portal, the filed 9C's PDF (read in
// this browser, no AI), and our own locked working. Nothing is filled in here. docs/GSTR9_9C_WORKINGS.md §90.
import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import { fetchStoredFile } from '@/lib/docLinks';
import { previousFY } from '@/components/gstr9/annexures/taxRows';
import { reasonSideLegacyFor } from './bvpRule';
import { carpetBooksLegacyFor } from './builderCarpet';
import { loadBuilderChain } from './builderAdvancesData';
import { computeWorkings, taxOf, type Workings } from './engine';
import { loadAnnualFilings } from './filedStatusLoad';
import type { PortalFiling } from './filedStatus';
import { readFiled9c, type C9Reading } from './filed9cPdf';
import { itcStopLegacyFor } from './itcStop';
import { figuresOf9c, figuresOfG9, type LastYearFigures, type LastYearKey, type LastYearRow, type LastYearSource, type LastYearValue } from './lastYear';
import { noItcLegacyFor } from './noItcBuilder';
import { gstr9Fp } from './portalParser';
import { r42BaseLegacyFor } from './r42BaseRule';
import { rcmPaidLegacyFor, rcmPortalLegacyFor } from './rcmPaid';
import { loadFiledGstr9, loadPeriod, loadPreviousYear, type AnnualReturnPeriod } from './store';
import { t12LegacyFor } from './t12Rule';
import type { AnnualReturnDocs } from './types';
import { yearTotalLegacyFor } from './yearTotal';

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const noTable = (e: { code?: string; message: string }) => e.code === 'PGRST205' || e.code === '42P01' || /does not exist|schema cache/i.test(e.message);

/** Last year's working worked out by the rules it was signed off under. */
export const previousWorkings = (docs: AnnualReturnDocs, period: AnnualReturnPeriod | null, ctx: Workings['ctx'], pfy: string) => computeWorkings(docs, {
  ...ctx, financialYear: pfy, t12Legacy: t12LegacyFor(period), r42BaseLegacy: r42BaseLegacyFor(period), rcmPaidLegacy: rcmPaidLegacyFor(period),
  rcmPortalLegacy: rcmPortalLegacyFor(period), itcStopLegacy: itcStopLegacyFor(period), yearTotalLegacy: yearTotalLegacyFor(period),
  reasonSideLegacy: reasonSideLegacyFor(period), carpetBooksLegacy: carpetBooksLegacyFor(period), noItcLegacy: noItcLegacyFor(period), rowsLegacy: true, rowSrc: null,
});

/** One reading per file: a stored file never changes under its address. */
const read = new Map<string, Promise<C9Reading>>();
async function readPdf(url: string): Promise<C9Reading> {
  const res = await fetchStoredFile(url);
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `The PDF did not open (${res.status})`);
  const { readPaper } = await import('./papers/readPaper');
  const r = await readPaper('gstr9c.pdf', new Uint8Array(await res.arrayBuffer()));
  return readFiled9c(r.parts.map((p) => p.text ?? ''));
}
export function readFiled9cPdf(url: string): Promise<C9Reading> {
  let p = read.get(url);
  if (!p) { p = readPdf(url); read.set(url, p); p.catch(() => read.delete(url)); }
  return p;
}

export interface LastYearSources {
  lastFy: string;
  g9Summary: unknown | null;
  g9: { figures: LastYearFigures; arn: string | null } | null;
  g9Why: string;
  c9Reading: C9Reading | null;
  c9PdfUrl: string | null;
  c9: { figures: LastYearFigures; arn: string | null } | null;
  c9Why: string;
  /** Only when last year's working is locked. */
  working: LastYearFigures | null;
  builderCarries: boolean;
}

const whyNot = (name: string, f: PortalFiling | null): string => {
  if (f?.state === 'not_filed') return `${name} of last year is not filed on the portal.`;
  if (f?.state === 'filed') return `${name} of last year is filed, but not read yet: use Pull everything for 9/9C.`;
  return `${name} of last year is not pulled: use Pull everything for 9/9C.`;
};

export async function loadLastYear(client: { id: string; gstin: string | null }, financialYear: string, ctx: Workings['ctx'], o: { isBuilder: boolean; no9c: boolean }): Promise<LastYearSources> {
  const pfy = previousFY(financialYear);
  const fp = gstr9Fp(pfy);
  const period = `${fp.slice(0, 2)}/${fp.slice(2)}`;
  const pdfRow = async (): Promise<{ url: string | null; arn: string | null }> => {
    const { data, error } = await supabase.from('gst_filed_returns').select('summary, arn').eq('client_id', client.id).eq('return_type', 'GSTR9C_PDF').eq('period_month', period).maybeSingle();
    if (error) throw new Error(error.message);
    const s = data?.summary as { pdf_url?: unknown } | null | undefined;
    return { url: typeof s?.pdf_url === 'string' ? s.pdf_url : null, arn: data?.arn ?? null };
  };
  const [g9Row, filings, pdf, prev, prevPeriod, chain] = await Promise.all([
    loadFiledGstr9(client.id, pfy),
    loadAnnualFilings(pfy, client.id).then((m) => m.get(client.id) ?? null),
    pdfRow(),
    loadPreviousYear(client.id, financialYear),
    loadPeriod(client.id, pfy),
    o.isBuilder ? loadBuilderChain(client.id) : Promise.resolve([]),
  ]);

  const g9Figures = g9Row ? figuresOfG9(g9Row.summary) : {};
  const g9 = g9Row && Object.keys(g9Figures).length ? { figures: g9Figures, arn: g9Row.arn ?? filings?.g9?.arn ?? null } : null;

  let c9Reading: C9Reading | null = null;
  let c9Why = whyNot('GSTR-9C', filings?.g9c ?? null);
  const url = pdf.url;
  if (url && !o.no9c) {
    try {
      const r = await readFiled9cPdf(url);
      if (r.refused) c9Why = r.refused;
      else if (r.financialYear !== pfy) c9Why = `The PDF saved is for FY ${r.financialYear ?? 'not read'}, not FY ${pfy}.`;
      else if (!client.gstin || r.gstin !== client.gstin) c9Why = 'The PDF saved is not of this GSTIN.';
      else c9Reading = r;
    } catch (e) {
      c9Why = `The filed GSTR-9C could not be opened: ${errMsg(e)}`;
    }
  }
  const c9Figures = c9Reading ? figuresOf9c(c9Reading) : {};
  if (c9Reading && !Object.keys(c9Figures).length) c9Why = 'The filed GSTR-9C was read, but its own totals do not add up, so no figure is taken from it.';

  let working: LastYearFigures | null = null;
  if (prev && prevPeriod?.status === 'locked') {
    const w = previousWorkings(prev.docs, prevPeriod, ctx, pfy);
    const t5 = w.gstr9c.t5.rows;
    working = {
      c8: w.g9.t8.C, c10: taxOf(w.g9.t10), c11: taxOf(w.g9.t11), c12: w.g9.t12, c13: w.g9.t13, t14: w.notice.outward.r9,
      ...(o.no9c ? {} : { C: t5.C ?? 0, H: t5.H ?? 0, O: t5.O ?? 0 }),
    };
  }
  return {
    lastFy: pfy, g9Summary: g9Row?.summary ?? null, g9, g9Why: whyNot('GSTR-9', filings?.g9 ?? null),
    c9Reading, c9PdfUrl: url, c9: Object.keys(c9Figures).length ? { figures: c9Figures, arn: c9Reading!.arn ?? pdf.arn } : null, c9Why,
    working, builderCarries: chain.some((y) => y.fy < financialYear),
  };
}

// ── What the database holds as filled ───────────────────────────────────────
export async function loadLastYearRows(clientId: string, financialYear: string): Promise<LastYearRow[]> {
  const { data, error } = await supabase.from('annual_return_last_year').select('*').eq('client_id', clientId).eq('financial_year', financialYear);
  // Before 20270104100000 is applied the table is not there: nothing is filled or frozen.
  if (error && noTable(error)) return [];
  if (error) throw error;
  return (data ?? []).map((r): LastYearRow => ({
    key: r.place as LastYearKey, value: r.value as unknown as LastYearValue, source: r.source as LastYearSource, arn: r.arn, filledAt: r.filled_at, filledBy: r.filled_by_name,
    changed: r.changed_value !== null ? { value: r.changed_value as unknown as LastYearValue, reason: r.change_reason ?? '', by: r.changed_by_name, at: r.changed_at ?? r.filled_at } : null,
  }));
}
const say = (m: string) => new Error(m.replace(/^ANNUAL_[A-Z_]+:\s*/, ''));
/** Records the figures as filled and frozen; the sheets are saved by the caller after. False before the SQL is applied. */
export async function fillLastYear(clientId: string, financialYear: string, rows: Array<{ place: LastYearKey; value: LastYearValue; source: LastYearSource; arn: string | null }>): Promise<boolean> {
  const { error } = await supabase.rpc('annual_last_year_fill', { p_client_id: clientId, p_financial_year: financialYear, p_rows: rows as unknown as Json });
  if (error?.code === 'PGRST202') return false;
  if (error) throw say(error.message);
  return true;
}
/** Another figure with a reason, or (null) last year's figure back. By duty. */
export async function changeLastYear(clientId: string, financialYear: string, place: LastYearKey, value: LastYearValue | null, reason: string): Promise<void> {
  const { error } = await supabase.rpc('annual_last_year_change', { p_client_id: clientId, p_financial_year: financialYear, p_place: place, p_value: value as unknown as Json, p_reason: reason });
  if (error) throw say(error.message);
}
