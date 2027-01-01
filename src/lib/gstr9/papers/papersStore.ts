// The supporting papers, kept and loaded (docs/GSTR9_9C_WORKINGS.md §83). Read here in the browser (readPaper.ts),
// then the file goes to private storage and what was read of it to the database.
import { supabase } from '@/integrations/supabase/client';
import type { Json } from '@/integrations/supabase/types';
import type { Paper, PaperPart, PaperStatus, PaperType, ReadResult } from './papers';

const BUCKET = 'annual-return-papers';
const notThere = (e: { code?: string; message: string }) => e.code === 'PGRST205' || e.code === '42P01' || /does not exist|schema cache/i.test(e.message);
const said = (e: { message: string }): Error => new Error(e.message.replace(/^ANNUAL_PAPERS:\s*/, '').replace(/^./, (c) => c.toUpperCase()));

/** null: the database does not hold the papers yet. */
export async function loadPapers(clientId: string, fy: string): Promise<Paper[] | null> {
  const { data, error } = await supabase.from('annual_papers')
    .select('id, name, path, size, from_zip, status, reason, missed, scan_pages, gstins, paper_type, type_by, parts, parts_saved, uploaded_by_name, uploaded_at')
    .eq('client_id', clientId).eq('financial_year', fy).is('removed_at', null).order('uploaded_at', { ascending: false }).order('name').limit(1000);
  if (error) { if (notThere(error)) return null; throw error; }
  return (data ?? []).map((x): Paper => {
    const cut = x.parts_saved < x.parts;
    return {
      id: x.id, name: x.name, path: x.path, size: Number(x.size), fromZip: x.from_zip,
      status: cut ? 'part' : x.status as PaperStatus, reason: cut ? 'Saving it was cut short. Remove it and upload it again' : x.reason,
      missed: x.missed ?? [], scanPages: x.scan_pages ?? [], gstins: x.gstins ?? [], type: x.paper_type as PaperType | null, typeByPerson: !!x.type_by,
      parts: x.parts_saved, by: x.uploaded_by_name, at: x.uploaded_at,
    };
  });
}

/** Where a paper is stored; shown only as its short link (docHref), which checks who opens it. */
export const paperUrl = (path: string): string => supabase.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;

export async function loadPaperParts(paperId: string): Promise<PaperPart[]> {
  const out: PaperPart[] = [];
  for (let from = 0; ; from += 50) {
    const { data, error } = await supabase.from('annual_paper_parts').select('part').eq('paper_id', paperId).order('seq').range(from, from + 49);
    if (error) throw error;
    out.push(...(data ?? []).map((x) => x.part as unknown as PaperPart));
    if ((data ?? []).length < 50) return out;
  }
}

/** A long sheet goes in pieces, so no one save is too large. */
function pieces(parts: PaperPart[], rows = 2000): PaperPart[] {
  return parts.flatMap((p) => {
    if (!p.rows || p.rows.length <= rows) return [p];
    return Array.from({ length: Math.ceil(p.rows.length / rows) }, (_, i) => ({ ...p, title: i ? `${p.title} (from row ${i * rows + 1})` : p.title, rows: p.rows!.slice(i * rows, (i + 1) * rows) }));
  });
}

// Only what a browser shows safely keeps its kind; anything else is downloaded, never run.
const TYPES: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', txt: 'text/plain', csv: 'text/plain' };

async function keep(clientId: string, fy: string, name: string, bytes: Uint8Array, r: ReadResult, fromZip: string | null): Promise<void> {
  const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice()))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const safe = name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80) || 'paper';
  const path = `${clientId}/${fy}/${crypto.randomUUID()}-${safe}`;
  const type = TYPES[name.toLowerCase().split('.').pop() ?? ''] ?? 'application/octet-stream';
  const up = await supabase.storage.from(BUCKET).upload(path, new Blob([bytes.slice()], { type }), { contentType: type, upsert: false });
  if (up.error) throw new Error(/bucket not found/i.test(up.error.message) ? 'Supporting papers are not switched on in this database yet.' : up.error.message);
  const parts = pieces(r.parts);
  const { data: id, error } = await supabase.rpc('annual_paper_add', {
    p_client_id: clientId, p_financial_year: fy,
    p_paper: { name, path, size: bytes.length, sha256: sha, from_zip: fromZip, status: r.status, reason: r.reason, missed: r.missed, scan_pages: r.scanPages, gstins: r.gstins, type: r.type, parts: parts.length },
  });
  if (error) throw said(error);
  for (let at = 0; at < parts.length;) {
    const batch: PaperPart[] = [];
    for (let size = 0; at + batch.length < parts.length && (size < 700_000 || !batch.length);) {
      const p = parts[at + batch.length];
      batch.push(p);
      size += JSON.stringify(p).length;
    }
    // A NUL cannot be stored, and some PDFs carry it.
    const clean = JSON.parse(JSON.stringify(batch).replace(/\\u0000/g, '')) as unknown as Json;
    const s = await supabase.rpc('annual_paper_add_parts', { p_paper_id: id as string, p_from: at, p_parts: clean });
    if (s.error) throw said(s.error);
    at += batch.length;
  }
}

export interface PaperProblem { name: string; why: string }
/** Reads and keeps the files one by one; a file that fails is named and the rest go on. */
export async function addPapers(clientId: string, fy: string, files: File[], on: (at: number, of: number, name: string) => void): Promise<{ added: number; problems: PaperProblem[] }> {
  const { MAX_FILE_BYTES, openZip, readPaper } = await import('./readPaper');
  const problems: PaperProblem[] = [];
  let added = 0;
  const one = async (name: string, bytes: Uint8Array, zip: string | null, r?: ReadResult) => {
    try { await keep(clientId, fy, name, bytes, r ?? await readPaper(name, bytes), zip); added++; } catch (e) { problems.push({ name, why: (e as Error).message }); }
  };
  for (const [i, f] of files.entries()) {
    on(i + 1, files.length, f.name);
    if (f.size > MAX_FILE_BYTES) { problems.push({ name: f.name, why: 'Over 50 MB. Split it, or save it smaller' }); continue; }
    let bytes: Uint8Array;
    try { bytes = new Uint8Array(await f.arrayBuffer()); } catch { problems.push({ name: f.name, why: 'The file could not be opened on this device' }); continue; }
    if (!/\.zip$/i.test(f.name)) { await one(f.name, bytes, null); continue; }
    const z = await openZip(bytes);
    const whole = (reason: string, missed: string[]): ReadResult => ({ status: missed.length ? 'part' : 'not_read', reason, missed, scanPages: [], parts: [], type: 'other', gstins: [] });
    if ('error' in z) { await one(f.name, bytes, null, whole(z.error, [])); continue; }
    for (const [n, x] of z.files.entries()) { on(i + 1, files.length, `${f.name}: ${x.name} (${n + 1} of ${z.files.length})`); await one(x.name, x.bytes, f.name); }
    // The ZIP itself is listed only to name what was left out of it.
    if (z.missed.length || !z.files.length) await one(f.name, bytes, null, whole(z.files.length ? 'Its other files are listed by themselves' : 'The ZIP holds no file that can be taken', z.missed));
  }
  return { added, problems };
}

export async function setPaperType(id: string, type: PaperType): Promise<void> {
  const { error } = await supabase.rpc('annual_paper_set_type', { p_paper_id: id, p_type: type });
  if (error) throw said(error);
}
export async function removePaper(id: string): Promise<void> {
  const { error } = await supabase.rpc('annual_paper_remove', { p_paper_id: id });
  if (error) throw said(error);
}
