// The GST Assistant's reading of a write-off ledger (Edge Function gst-assistant, mode
// writeoff_effect; 18 Dec 2026). It only suggests: nothing is written until a person
// presses Apply on ITC reco › Write-offs & discounts (writeOffItc.ts).
import { supabase } from '@/integrations/supabase/client';
import { currentActorId, currentSessionToken } from '@/lib/changeLogHeaders';
import { sessionsEndedAt } from '@/lib/assistant/api';
import { KINDS, TREATMENTS, type WriteOffAiReading, type WriteOffKind, type WriteOffRow, type WriteOffTreatment } from './writeOffItc';

export interface WriteOffAiRequest {
  clientId: string;
  financialYear: string;
  row: WriteOffRow;
  /** Where the ledger sits in the books, in words. */
  where: string;
  /** Context: GSTR-9 7A, Table 12, books ITC, as plain figures. */
  figures: Record<string, unknown>;
}

export async function readWriteOffWithAi(req: WriteOffAiRequest): Promise<{ ok: true; reading: WriteOffAiReading } | { ok: false; error: string }> {
  const r = req.row;
  const { data, error } = await supabase.functions.invoke('gst-assistant', {
    body: {
      actorId: currentActorId(),
      sessionToken: currentSessionToken(),
      sessionsEndedAt: sessionsEndedAt(),
      mode: 'writeoff_effect',
      clientId: req.clientId,
      financialYear: req.financialYear,
      ledger: {
        name: r.ledger, where: req.where, amount: r.amount, kind: r.kind, treatment: r.treatment,
        rate: r.rate, inter: r.inter, taxIncl: r.taxIncl, itc: r.itc,
      },
      remark: r.remark.slice(0, 4000),
      figures: req.figures,
    },
  });
  if (error) {
    let msg = error.message;
    try {
      const ctx = (error as { context?: Response }).context;
      if (ctx) msg = ((await ctx.json()) as { error?: string }).error || msg;
    } catch { /* keep the message */ }
    return { ok: false, error: msg };
  }
  const d = data as { ok?: boolean; error?: string; reading?: Partial<WriteOffAiReading> } | null;
  const e = d?.reading;
  if (!d?.ok || !e || !KINDS.includes(e.kind as WriteOffKind) || !TREATMENTS.includes(e.treatment as WriteOffTreatment)) {
    return { ok: false, error: d?.error || 'The assistant gave no reading.' };
  }
  return {
    ok: true,
    reading: {
      kind: e.kind as WriteOffKind,
      treatment: e.treatment as WriteOffTreatment,
      rate: typeof e.rate === 'number' && Number.isFinite(e.rate) ? e.rate : null,
      taxIncl: typeof e.taxIncl === 'boolean' ? e.taxIncl : null,
      summary: String(e.summary ?? ''),
      reasoning: String(e.reasoning ?? ''),
      gstr9: String(e.gstr9 ?? ''),
      confidence: e.confidence === 'high' || e.confidence === 'medium' ? e.confidence : 'low',
      ...(e.question ? { question: String(e.question) } : {}),
      at: new Date().toISOString(),
    },
  };
}
