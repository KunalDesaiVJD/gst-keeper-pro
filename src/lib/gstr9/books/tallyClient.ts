// The tab's side of reading Tally (docs/GSTR9_9C_WORKINGS.md §82). The GST Keeper Helper on this PC asks Tally
// and hands over one batch at a time; each is saved under this person's own sign-in and answered "saved"
// before the next comes. Only the Helper can answer, and never on a phone (requirePortalDevice).
import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import { helperReadsTally, helperState, portalAllowed, requirePortalDevice } from '@/lib/helperBridge';
import { monthWords } from './books';
import { booksError } from './booksStore';

export interface TallyCompany { guid: string; name: string; booksFrom: string; lastEntry: string; pan: string; gstins: string[] }

let count = 0;
const newId = () => `${Date.now().toString(36)}-${++count}`;
const post = (m: Record<string, unknown>) => window.postMessage(m, window.location.origin);

/** Why Tally cannot be read from here, or null. */
export function tallyProblem(): string | null {
  if (!portalAllowed()) return 'Tally is read on a desktop, where it is installed.';
  if (helperState() !== 'connected') return 'The GST Keeper Helper is not running on this PC. Start it from the Windows tray.';
  if (!helperReadsTally()) return 'This GST Keeper Helper is too old to read Tally. Update it from its tray icon, then reload this page.';
  return null;
}

function listen(id: string, on: (key: string, v: Record<string, unknown>) => void): () => void {
  const f = (e: MessageEvent) => {
    if (e.source !== window || !e.data || typeof e.data !== 'object') return;
    const d = e.data as Record<string, unknown>;
    // Only what the Helper sent (re-posted by helperBridge.ts), never a page's own message.
    if (!d.__gstkViaHelper) return;
    const key = Object.keys(d).find((k) => k.startsWith('__gstkTally'));
    const v = key ? (d[key] as Record<string, unknown> | null) : null;
    if (key && v && v.id === id) on(key, v);
  };
  window.addEventListener('message', f);
  return () => window.removeEventListener('message', f);
}

export function listTallyCompanies(): Promise<TallyCompany[]> {
  const why = tallyProblem();
  if (why) return Promise.reject(new Error(why));
  const id = newId();
  return new Promise((resolve, reject) => {
    const end = (e: Error | null, v?: TallyCompany[]) => { clearTimeout(t); off(); if (e) reject(e); else resolve(v ?? []); };
    const t = setTimeout(() => end(new Error('Tally did not answer. Check that no message or form is open in Tally, then try again.')), 180_000);
    const off = listen(id, (key, v) => {
      if (key !== '__gstkTallyListResult') return;
      if (v.ok) end(null, v.companies as TallyCompany[]); else end(new Error(String(v.error)));
    });
    post({ __gstkTallyList: { id } });
  });
}

export interface ReadProgress { text: string; months: number }

/** Reads the matched company's books for the year. Resolves with the read's id once the database has judged it. */
export async function readTally(clientId: string, fy: string, o: { fresh?: boolean; signal: AbortSignal; on: (p: ReadProgress) => void }): Promise<'complete' | 'untied'> {
  if (!requirePortalDevice('pull')) throw new Error('Tally is read on a desktop.');
  const why = tallyProblem();
  if (why) throw new Error(why);
  const s = await supabase.rpc('annual_books_read_start', { p_client_id: clientId, p_financial_year: fy, p_fresh: !!o.fresh });
  if (s.error) throw booksError(s.error);
  const { read_id: readId, ticket, months_done: done } = s.data as unknown as { read_id: string; ticket: string; months_done: string[] };
  let months = done.length;
  let entries = 0;
  const id = newId();
  const save = async (v: Record<string, unknown>) => {
    if (v.kind === 'masters') {
      o.on({ text: 'Saving the ledgers', months });
      return supabase.rpc('annual_books_save_masters', { p_read_id: readId, p_groups: v.groups as Json, p_ledgers: v.ledgers as Json });
    }
    const month = String(v.month);
    if (v.kind === 'entries') {
      const vs = v.vouchers as Json[];
      const r = await supabase.rpc('annual_books_save_entries', { p_read_id: readId, p_month: month, p_seq: Number(v.seq), p_vouchers: vs, p_company: v.company as Json, p_meta: v.meta as Json });
      entries += vs.length;
      o.on({ text: `${monthWords(month)}: ${entries.toLocaleString('en-IN')} entries read`, months });
      return r;
    }
    const r = await supabase.rpc('annual_books_month_done', { p_read_id: readId, p_month: month, p_entries: Number(v.entries) });
    if (!r.error) { months += 1; entries = 0; o.on({ text: `${monthWords(month)} done`, months }); }
    return r;
  };
  try {
    o.on({ text: 'Asking Tally for the ledgers', months });
    await new Promise<void>((resolve, reject) => {
      let quiet: ReturnType<typeof setTimeout>;
      const end = (e?: Error) => { clearTimeout(quiet); off(); o.signal.removeEventListener('abort', stop); if (e) { post({ __gstkTallyStop: { id } }); reject(e); } else resolve(); };
      // Tally may take minutes over a busy month; ten without a word means the Helper is gone.
      const wait = () => { clearTimeout(quiet); quiet = setTimeout(() => end(new Error('The Helper stopped answering. The months already read are kept.')), 600_000); };
      const stop = () => end(new Error('Stopped. The months already read are kept for a day.'));
      const off = listen(id, (key, v) => {
        wait();
        if (key === '__gstkTallyReadDone') { end(v.ok ? undefined : new Error(String(v.error))); return; }
        if (key !== '__gstkTallyReadProgress') return;
        Promise.resolve(save(v)).then(({ error }) => {
          if (error) end(booksError(error)); else post({ __gstkTallyAck: { id, n: v.n } });
        }, (e: Error) => end(e));
      });
      o.signal.addEventListener('abort', stop);
      wait();
      post({ __gstkTallyRead: { id, ticket, monthsDone: done } });
    });
  } catch (e) {
    await supabase.rpc('annual_books_read_note', { p_read_id: readId, p_note: (e as Error).message });
    throw e;
  }
  o.on({ text: 'Checking that the trial balance ties', months: 12 });
  const f = await supabase.rpc('annual_books_read_finish', { p_read_id: readId });
  if (f.error) throw booksError(f.error);
  return (f.data as unknown as { status: 'complete' | 'untied' }).status;
}

/** Each company name against the client's: its own name, one another client has too, or another name. Decided in the database. */
export type NameFit = 'same' | 'shared' | 'other';
export async function companyNameFits(clientId: string, names: string[]): Promise<Record<string, NameFit>> {
  const { data, error } = await supabase.rpc('tally_company_names', { p_client_id: clientId, p_names: names });
  if (error) throw booksError(error);
  return (data ?? {}) as unknown as Record<string, NameFit>;
}

export async function matchCompany(clientId: string, c: TallyCompany, reason: string): Promise<void> {
  const { error } = await supabase.rpc('tally_company_match', { p_client_id: clientId, p_company_guid: c.guid, p_company_name: c.name, p_gstins: c.gstins, p_pan: c.pan, p_reason: reason || null });
  if (error) throw booksError(error);
}
export async function unmatchCompany(clientId: string): Promise<void> {
  const { error } = await supabase.rpc('tally_company_unmatch', { p_client_id: clientId });
  if (error) throw booksError(error);
}
