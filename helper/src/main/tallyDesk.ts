/* eslint-disable @typescript-eslint/no-explicit-any -- the app's window messages are untyped */
// Between a GST Keeper tab and Tally (docs/GSTR9_9C_WORKINGS.md §82). The tab asks for the open companies
// (__gstkTallyList) or to read one client's books (__gstkTallyRead with a ticket). What may be read is never
// taken from the tab: the Helper asks the database, as this paired PC, which company, GSTIN and year the
// ticket is for. Every batch waits for the tab's "saved" (__gstkTallyAck) before the next, so nothing piles up
// and a closed tab stops the read. One read at a time: Tally answers one question at a time.
import fs from 'node:fs';
import path from 'node:path';
import type { ExtHost } from './extHost';
import { balanced, listCompanies, readMasters, readVouchers, TallyError, voucherGstins, type TallyVoucher } from './tally';

type Say = (m: Record<string, unknown>) => void;
interface Job { id: string; owner: unknown; stop: AbortController; acked: Map<number, () => void> }

const BATCH = 400;
const BATCH_CHARS = 900_000;
const GST_TYPES = new Set(['sales', 'purchase', 'credit note', 'debit note', 'journal']);
const r2 = (n: number) => Math.round(n * 100) / 100 || 0;

const monthsOf = (fy: string): string[] => {
  const y = Number(fy.slice(0, 4));
  return Array.from({ length: 12 }, (_, i) => `${y + (i > 8 ? 1 : 0)}-${String(((i + 3) % 12) + 1).padStart(2, '0')}`);
};
const lastDay = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 0)).toISOString().slice(0, 10);

export class TallyDesk {
  private job: Job | null = null;
  constructor(private ext: Pick<ExtHost, 'extDir' | 'getLocal'> & { ses: { fetch: (u: string, o: any) => Promise<Response> } },
    private opts: { ports?: number[]; ackMs?: number; waitMs?: number } = {}) {}

  get reading() { return !!this.job; }

  /** True when the message was for Tally (it is then never relayed to the extension). */
  handle(owner: unknown, key: string, data: any, say: Say): boolean {
    if (!key.startsWith('__gstkTally')) return false;
    const m = data[key] && typeof data[key] === 'object' ? data[key] : {};
    const id = String(m.id ?? '').slice(0, 80);
    if (key === '__gstkTallyAck') { const k = this.job; if (k && k.id === id && k.owner === owner) { k.acked.get(Number(m.n))?.(); k.acked.delete(Number(m.n)); } return true; }
    if (key === '__gstkTallyStop') { const k = this.job; if (k && k.id === id && k.owner === owner) k.stop.abort(); return true; }
    if (key === '__gstkTallyList') { void this.list(id, say); return true; }
    if (key === '__gstkTallyRead') { void this.read(owner, id, m, say); return true; }
    return true;
  }

  /** The tab closed or reloaded. */
  left(owner: unknown) { const k = this.job; if (k && k.owner === owner) k.stop.abort(); }

  private async list(id: string, say: Say) {
    try {
      if (this.job) throw new TallyError('busy', 'Tally is being read just now. Wait for it to finish.');
      const companies = await listCompanies({ ports: this.opts.ports });
      for (const c of companies) {
        if (c.gstins.length || !c.lastEntry) continue;
        // Tally names no GSTIN for the company: ask the last month's entries.
        try { c.gstins = await voucherGstins(c, c.lastEntry.slice(0, 8) + '01', c.lastEntry, { timeoutMs: 30_000 }); } catch { /* the person is told none was found */ }
      }
      say({ __gstkTallyListResult: { id, ok: true, companies: companies.map(({ port: _p, ...c }) => c) } });
    } catch (e) { say({ __gstkTallyListResult: { id, ok: false, code: (e as any).code ?? 'reply', error: (e as Error).message } }); }
  }

  private async ticket(t: string): Promise<{ company_guid: string; company_name: string; gstin: string; financial_year: string }> {
    const key = this.ext.getLocal('gstk_device_key');
    const src = fs.readFileSync(path.join(this.ext.extDir, 'config.js'), 'utf8');
    const url = /SUPABASE_URL\s*:\s*'([^']+)'/.exec(src)?.[1];
    const anon = /SUPABASE_ANON_KEY\s*:\s*'([^']+)'/.exec(src)?.[1];
    if (!key || !url || !anon) throw new TallyError('refused', 'This PC is not paired with GST Keeper yet. Reload GST Keeper and sign in, then try again.');
    const r = await this.ext.ses.fetch(`${url.replace(/\/+$/, '')}/rest/v1/rpc/annual_books_ticket`, {
      method: 'POST', body: JSON.stringify({ p_ticket: t }),
      headers: { apikey: anon, authorization: `Bearer ${anon}`, 'content-type': 'application/json', 'x-gst-device': String(key) },
    });
    const j: any = await r.json().catch(() => null);
    if (!r.ok || !j?.company_guid) throw new TallyError('refused', j?.message || `GST Keeper answered ${r.status}.`);
    return j;
  }

  private async read(owner: unknown, id: string, m: any, say: Say) {
    const fail = (e: any) => say({ __gstkTallyReadDone: { id, ok: false, code: e?.code ?? 'reply', error: e?.message ?? String(e) } });
    if (this.job) { fail(new TallyError('busy', 'Tally is already being read from another tab.')); return; }
    const job: Job = { id, owner, stop: new AbortController(), acked: new Map() };
    this.job = job;
    let n = 0;
    const stopped = () => { if (job.stop.signal.aborted) throw new TallyError('stopped', 'Stopped.'); };
    /** Hand over one batch and wait until the tab has saved it. */
    const give = async (o: Record<string, unknown>) => {
      stopped();
      const no = ++n;
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => end(new TallyError('stopped', 'GST Keeper stopped answering.')), this.opts.ackMs ?? 180_000);
        const end = (e?: Error) => { clearTimeout(t); job.stop.signal.removeEventListener('abort', onStop); job.acked.delete(no); if (e) reject(e); else resolve(); };
        const onStop = () => end(new TallyError('stopped', 'Stopped.'));
        job.stop.signal.addEventListener('abort', onStop);
        job.acked.set(no, () => end());
        say({ __gstkTallyReadProgress: { id, n: no, ...o } });
      });
    };
    try {
      const want = await this.ticket(String(m.ticket ?? ''));
      const found = (await listCompanies({ ports: this.opts.ports, signal: job.stop.signal })).find((c) => c.guid === want.company_guid);
      if (!found) throw new TallyError('company', `"${want.company_name}" is not open in Tally on this PC. Open it, then press Read Tally again.`);
      const months = monthsOf(want.financial_year);
      const opt = { signal: job.stop.signal, waitMs: this.opts.waitMs };
      const masters = await readMasters(found, `${months[0]}-01`, lastDay(months[11]), opt);
      await give({ kind: 'masters', ...masters });
      const done = new Set(Array.isArray(m.monthsDone) ? m.monthsDone.map(String) : []);
      for (const month of months) {
        if (done.has(month)) continue;
        let seq = 0; let entries = 0; let chars = 0;
        let keep: TallyVoucher[] = [];
        let company: Record<string, number> = {};
        const fresh = () => ({ unbalanced: 0, unbalanced_list: [] as unknown[], no_gstin: 0, others: {} as Record<string, number>, left_out: {} as Record<string, number> });
        let meta = fresh();
        const flush = async () => {
          for (const k of Object.keys(company)) company[k] = r2(company[k]);
          await give({ kind: 'entries', month, seq: seq++, vouchers: keep, company, meta });
          entries += keep.length; keep = []; company = {}; meta = fresh(); chars = 0;
        };
        const { leftOut } = await readVouchers(found, `${month}-01`, lastDay(month), async (vs) => {
          for (const v of vs) {
            for (const [l, a] of v.e) company[l] = (company[l] ?? 0) + a;
            if (!balanced(v)) { meta.unbalanced++; if (meta.unbalanced_list.length < 20) meta.unbalanced_list.push({ d: v.d, t: v.t, n: v.n }); }
            if (v.cg && v.cg !== want.gstin) { meta.others[v.cg] = (meta.others[v.cg] ?? 0) + 1; continue; }
            if (!v.cg && GST_TYPES.has(v.b.toLowerCase())) meta.no_gstin++;
            keep.push(v);
            chars += 200 + v.x.length + v.e.length * 40;
            if (keep.length >= BATCH || chars > BATCH_CHARS) await flush();
          }
        }, opt);
        meta.left_out = leftOut;
        await flush();
        await give({ kind: 'month', month, entries });
      }
      say({ __gstkTallyReadDone: { id, ok: true } });
    } catch (e) { fail(e); } finally { if (this.job === job) this.job = null; }
  }
}
