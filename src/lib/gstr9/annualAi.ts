// The one way the GSTR-9 / 9C tabs reach the AI (Kunal, 30 Dec 2026; docs/GSTR9_9C_WORKINGS.md §54): a person's
// button, or once by itself at Mark prepared. Never from opening a tab, a refresh, typing or a save. The Edge
// Function gst-assistant (annualGate.ts) gives the kept answer when nothing changed and makes one call when two people
// ask together. scripts/verify-annual-ai-gate.mjs holds every caller to it.
import { supabase } from '@/integrations/supabase/client';
import { currentActorId, currentSessionToken } from '@/lib/changeLogHeaders';
import { sessionsEndedAt } from '@/lib/assistant/api';

export type AnnualAiMode = 'itc_case' | 'remark_effect' | 'variance_summary' | 'writeoff_effect' | 'rule86b_entity' | 'help_review' | 'books_case' | 'paper_total';
/** What started it. `again`: the person asks afresh although nothing changed. */
export type AnnualAiStart = { trigger: 'button'; again?: boolean } | { trigger: 'prepared' };

export async function askAnnualAi<T extends object>(mode: AnnualAiMode, start: AnnualAiStart, body: Record<string, unknown>):
Promise<{ ok: true; data: Partial<T> } | { ok: false; error: string }> {
  return await send<T>({ ...body, mode, ...start });
}

/** Set a finding of 14 Help aside as not a mistake, or put it back (`reason` null). The function calls no AI for it (§58). */
export const markAnnualHelp = <T extends object>(body: { clientId: string; financialYear: string; id: string; sig: string; reason: string | null }) =>
  send<T>({ ...body, mode: 'help_mark' });

async function send<T extends object>(body: Record<string, unknown>): Promise<{ ok: true; data: Partial<T> } | { ok: false; error: string }> {
  const { data, error } = await supabase.functions.invoke('gst-assistant', {
    body: { actorId: currentActorId(), sessionToken: currentSessionToken(), sessionsEndedAt: sessionsEndedAt(), ...body },
  });
  if (error) {
    let msg = error.message;
    try {
      const ctx = (error as { context?: Response }).context;
      if (ctx) msg = ((await ctx.json()) as { error?: string }).error || msg;
    } catch { /* keep the message */ }
    return { ok: false, error: msg };
  }
  const d = data as (Partial<T> & { ok?: boolean; error?: string }) | null;
  return d?.ok ? { ok: true, data: d } : { ok: false, error: d?.error || 'The assistant gave no answer.' };
}
