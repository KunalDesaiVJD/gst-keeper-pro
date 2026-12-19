// The GST Assistant's reading of the client's kind of body for Rule 86B exception (e) (Edge Function
// gst-assistant, mode rule86b_entity; 18 Dec 2026). Asked only when the PAN cannot tell and a month would
// otherwise owe cash; the working keeps the reading and shows its reason (rule86b.ts).
import { supabase } from '@/integrations/supabase/client';
import { currentActorId, currentSessionToken } from '@/lib/changeLogHeaders';
import { sessionsEndedAt } from '@/lib/assistant/api';
import { R86B_ENTITY_LABEL, type R86bEntityKind, type R86bEntityReading } from './rule86b';

export async function readRule86bEntityWithAi(clientId: string, financialYear: string): Promise<{ ok: true; reading: R86bEntityReading } | { ok: false; error: string }> {
  const { data, error } = await supabase.functions.invoke('gst-assistant', {
    body: {
      actorId: currentActorId(),
      sessionToken: currentSessionToken(),
      sessionsEndedAt: sessionsEndedAt(),
      mode: 'rule86b_entity',
      clientId,
      financialYear,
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
  const d = data as { ok?: boolean; error?: string; reading?: Partial<R86bEntityReading> } | null;
  const r = d?.reading;
  if (!d?.ok || !r || !r.kind || !(r.kind in R86B_ENTITY_LABEL)) return { ok: false, error: d?.error || 'The assistant gave no reading.' };
  return {
    ok: true,
    reading: {
      kind: r.kind as R86bEntityKind,
      reason: String(r.reason ?? ''),
      confidence: r.confidence === 'high' || r.confidence === 'medium' ? r.confidence : 'low',
      name: String(r.name ?? ''),
      at: new Date().toISOString(),
    },
  };
}
