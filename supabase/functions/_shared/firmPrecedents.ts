// The firm's own replies as precedents for drafting (Phase 3 of the drafting
// redesign, 16 December 2026; §18 of docs/REPLY_FACTORY_POSITIONS.md).
//
// By default a draft learns from what the firm actually filed or a partner
// approved, not only from the pairs an admin ticked under Reply Factory →
// Learning: the replies filed on the portal (notice_drafts 'filed', or the
// version gst_notices.filed_draft_id names), the drafts approved, and the
// verified learning pairs. The same client's material is always eligible;
// another client's only while that client teaches the assistant
// (clients.ai_learning) and never a client that opted out of AI
// (clients.ai_opt_out). A pair someone left out stays out. The switch
// ai_settings.precedents_by_default (on) can narrow it back to ticked pairs.
//
// The database ranks (notice_precedents_for, migration 20261216120000): the
// issue code first, then the form, the words shared with the matter, and how
// recent the precedent is. Every learning pair handed to a draft is counted
// (ai_learning_pairs.uses, through notice_precedents_mark_used). Never throws:
// a draft goes ahead without precedents rather than fail.

export interface Precedent {
  source: 'filed_reply' | 'approved_draft' | 'learning_pair';
  notice_form: string | null;
  issue_code: string | null;
  title: string;
  excerpt: string;
  client_id: string;
  same_client: boolean;
}

const SOURCES = new Set(['filed_reply', 'approved_draft', 'learning_pair']);
const EXCERPT = 2500;

// deno-lint-ignore no-explicit-any
type J = any;

/**
 * Calls a database function through either a supabase-js client ({data, error})
 * or the Edge Functions' own wrapper (returns the data, throws on error).
 */
// deno-lint-ignore no-explicit-any
async function call(sb: any, fn: string, args: Record<string, unknown>): Promise<unknown> {
  const r = await sb.rpc(fn, args);
  if (r && typeof r === 'object' && !Array.isArray(r) && ('error' in r || 'data' in r) && !('source' in r)) {
    if (r.error) throw new Error(String(r.error?.message ?? r.error));
    return r.data;
  }
  return r;
}

const clip = (s: unknown, n: number) => {
  const t = typeof s === 'string' ? s.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim() : '';
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

/** The firm's closest precedents for a matter, best first; [] when there are none or the read fails. */
// deno-lint-ignore no-explicit-any
export async function loadPrecedents(sb: any, q: { clientId: string; issueCodes: string[]; formCode?: string | null; text?: string; limit?: number }): Promise<Precedent[]> {
  try {
    if (!sb || !q?.clientId) return [];
    const limit = Math.max(1, Math.min(Number(q.limit) || 6, 12));
    const codes = [...new Set((q.issueCodes ?? []).map((c) => String(c ?? '').trim().toUpperCase()).filter((c) => c && c !== 'OTHER'))];
    const raw = await call(sb, 'notice_precedents_for', {
      p_client_id: q.clientId,
      p_issue_codes: codes,
      p_form: q.formCode ? String(q.formCode) : null,
      p_text: q.text ? String(q.text).slice(0, 8000) : null,
      p_limit: limit,
    });
    const rows = (Array.isArray(raw) ? raw : []) as J[];
    const list: Precedent[] = [];
    const pairIds: string[] = [];
    for (const r of rows) {
      if (!r || !SOURCES.has(r.source) || typeof r.client_id !== 'string') continue;
      const excerpt = clip(r.excerpt, EXCERPT);
      if (!excerpt) continue;
      list.push({
        source: r.source,
        notice_form: typeof r.notice_form === 'string' && r.notice_form ? r.notice_form : null,
        issue_code: typeof r.issue_code === 'string' && r.issue_code ? r.issue_code : null,
        title: clip(r.title, 200) || 'Untitled',
        excerpt,
        client_id: r.client_id,
        same_client: r.client_id === q.clientId,
      });
      if (r.source === 'learning_pair' && typeof r.id === 'string') pairIds.push(r.id);
      if (list.length >= limit) break;
    }
    if (pairIds.length) {
      try { await call(sb, 'notice_precedents_mark_used', { p_pair_ids: pairIds }); } catch { /* counting never stops a draft */ }
    }
    return list;
  } catch {
    return [];
  }
}

const SOURCE_WORDS: Record<Precedent['source'], string> = {
  filed_reply: 'a reply the firm filed',
  approved_draft: 'a reply a partner approved',
  learning_pair: 'a paragraph pair the firm verified (what the notice alleged, how the firm answered)',
};

/**
 * The precedents as the model reads them, labelled F1, F2, … Another client's
 * precedent is marked so: its reasoning and wording only, never its facts.
 */
export function precedentsForPrompt(list: Precedent[]): string {
  if (!list?.length) return '';
  const out = [
    "The firm's own precedents (F1, F2, …), closest first. Reuse their reasoning, structure and wording where they fit. Those marked \"another client\" are another client's: never carry their names, GSTINs, invoice numbers, amounts, dates or facts.",
  ];
  list.forEach((p, k) => {
    const tags = [SOURCE_WORDS[p.source] ?? p.source, p.same_client ? 'the same client' : 'another client',
      p.notice_form && `form ${p.notice_form}`, p.issue_code && `issue ${p.issue_code}`].filter(Boolean).join('; ');
    out.push(`F${k + 1} (${tags}): ${p.title}\n${p.excerpt}`);
  });
  return out.join('\n\n');
}
