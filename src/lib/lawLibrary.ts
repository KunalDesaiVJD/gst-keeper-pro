// The GST law library (Notices · Reply Factory → Law library;
// docs/GST_LAW_LIBRARY.md, migration 20261216110000_gst_law_library.sql).
//
// One row per authority a reply or an appeal may cite: a section or rule, a
// circular, notification or instruction, or a judgment. The drafting
// functions (notice-ai, notice-appeal-ai) read it through gst_law_lookup and
// may cite only what it holds; checkCitations (supabase/functions/_shared/
// lawLibrary.ts) flags any other citation. Every seeded row starts
// unverified; a Firm Admin, a GST Manager or a holder of the key
// `sign_off_law_library` signs one off against its source through
// gst_law_signoff (session token), and a change to what the row says takes
// the sign-off off again (trigger a_gst_law_authorities_guard).
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { getSessionToken } from '@/lib/authSession';
import { saveIfUnchanged } from '@/lib/live/guardedSave';
import type { ReportTable, RowTone } from '@/utils/allClientsReports';

export type LawKind = 'section' | 'rule' | 'circular' | 'notification' | 'instruction' | 'judgment';
export type LawStatus = 'in_force' | 'superseded' | 'stayed' | 'overruled';

export const LAW_KINDS: { key: LawKind; label: string; plural: string }[] = [
  { key: 'section', label: 'Section', plural: 'Sections' },
  { key: 'rule', label: 'Rule', plural: 'Rules' },
  { key: 'circular', label: 'Circular', plural: 'Circulars' },
  { key: 'notification', label: 'Notification', plural: 'Notifications' },
  { key: 'instruction', label: 'Instruction', plural: 'Instructions' },
  { key: 'judgment', label: 'Judgment', plural: 'Judgments' },
];

export const LAW_STATUS: Record<LawStatus, { label: string; tone: 'success' | 'warning' | 'destructive' | 'secondary' }> = {
  in_force: { label: 'In force', tone: 'success' },
  superseded: { label: 'Superseded', tone: 'secondary' },
  stayed: { label: 'Stayed', tone: 'warning' },
  overruled: { label: 'Overruled', tone: 'destructive' },
};

export const lawKindLabel = (k: string) => LAW_KINDS.find((x) => x.key === k)?.label ?? k;
export const lawStatusLabel = (s: string) => LAW_STATUS[s as LawStatus]?.label ?? s;

export interface LawAuthority {
  id: string;
  kind: LawKind;
  citation: string;
  title: string;
  date: string | null;
  court: string | null;
  bench: string | null;
  holding: string;
  paragraph_text: string | null;
  source_url: string | null;
  issue_codes: string[];
  sections: string[];
  fy_from: string | null;
  fy_to: string | null;
  status: LawStatus;
  verified: boolean;
  verified_by_name: string | null;
  verified_at: string | null;
  verify_note: string | null;
  signoff_note: string | null;
  updated_by_name: string | null;
  updated_at: string;
}

const COLUMNS = 'id, kind, citation, title, date, court, bench, holding, paragraph_text, source_url, issue_codes, sections, fy_from, fy_to, status, verified, verified_by_name, verified_at, verify_note, signoff_note, updated_by_name, updated_at';

const KIND_ORDER: Record<string, number> = Object.fromEntries(LAW_KINDS.map((k, i) => [k.key, i]));

/** Sorted by kind, then newest first, then citation. */
export function sortAuthorities(rows: LawAuthority[]): LawAuthority[] {
  return [...rows].sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9)
    || (b.date ?? '').localeCompare(a.date ?? '')
    || a.citation.localeCompare(b.citation));
}

export function useLawAuthorities() {
  return useQuery({
    queryKey: ['law-library'],
    staleTime: 30_000,
    queryFn: async (): Promise<LawAuthority[]> => {
      const { data, error } = await supabase.from('gst_law_authorities' as never).select(COLUMNS).limit(2000);
      if (error) throw error;
      const rows = ((data ?? []) as unknown as LawAuthority[]).map((r) => ({
        ...r, issue_codes: r.issue_codes ?? [], sections: r.sections ?? [],
      }));
      return sortAuthorities(rows);
    },
  });
}

/** What the edit dialog sends. Verification is never part of it (gst_law_signoff alone sets it). */
export interface LawAuthorityInput {
  kind: LawKind;
  citation: string;
  title: string;
  date: string | null;
  court: string | null;
  bench: string | null;
  holding: string;
  paragraph_text: string | null;
  source_url: string | null;
  issue_codes: string[];
  sections: string[];
  fy_from: string | null;
  fy_to: string | null;
  status: LawStatus;
  verify_note: string | null;
}

const FY_RE = /^\d{4}-\d{2}$/;

/** The words a save is refused with, or null. Mirrors the table's CHECKs. */
export function validateAuthority(v: LawAuthorityInput): string | null {
  if (!v.citation.trim()) return 'Give the citation.';
  if (!v.title.trim()) return 'Give the title.';
  if (v.holding.trim().length < 40) return 'Write what it holds, in your own words (at least a sentence).';
  if (v.source_url && !/^https:\/\//i.test(v.source_url.trim())) return 'The source must be an https:// address.';
  if (v.fy_from && !FY_RE.test(v.fy_from)) return 'Write the first year as 2019-20.';
  if (v.fy_to && !FY_RE.test(v.fy_to)) return 'Write the last year as 2023-24.';
  if (v.fy_from && v.fy_to && v.fy_from > v.fy_to) return 'The first year comes after the last.';
  if (v.kind === 'judgment' && !v.court?.trim()) return 'A judgment needs its court.';
  return null;
}

const clean = (s: string | null | undefined) => (s ?? '').trim() || null;
const list = (a: string[]) => Array.from(new Set(a.map((x) => x.trim()).filter(Boolean)));

/**
 * Adds or changes one authority. A change to what a signed-off row says
 * takes its sign-off off (the database does it); the caller says so. `loaded`
 * is the row the form started from: a change someone else made meanwhile to the
 * same fields stops the save (ChangedMeanwhile).
 */
export async function saveLawAuthority(loaded: LawAuthority | null, v: LawAuthorityInput, actorName: string | null): Promise<{ id: string; unverified: boolean }> {
  const problem = validateAuthority(v);
  if (problem) throw new Error(problem);
  const row = {
    kind: v.kind,
    citation: v.citation.trim(),
    title: v.title.trim(),
    date: v.date || null,
    court: clean(v.court),
    bench: clean(v.bench),
    holding: v.holding.trim(),
    paragraph_text: clean(v.paragraph_text),
    source_url: clean(v.source_url),
    issue_codes: list(v.issue_codes),
    sections: list(v.sections),
    fy_from: clean(v.fy_from),
    fy_to: clean(v.fy_to),
    status: v.status,
    verify_note: clean(v.verify_note),
  };
  if (loaded) {
    try {
      await saveIfUnchanged('gst_law_authorities', 'id', loaded.id, { ...loaded }, row, {
        also: { updated_by_name: actorName }, byColumn: 'updated_by_name', stamped: true,
      });
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw new Error(`"${row.citation}" is already in the library.`);
      throw e;
    }
  }
  const table = supabase.from('gst_law_authorities' as never);
  const { data, error } = loaded
    ? await table.select('id, verified').eq('id', loaded.id).single()
    : await table.insert({ ...row, updated_by_name: actorName } as never).select('id, verified').single();
  if (error) {
    if ((error as { code?: string }).code === '23505') throw new Error(`"${row.citation}" is already in the library.`);
    throw error;
  }
  const saved = data as unknown as { id: string; verified: boolean };
  return { id: saved.id, unverified: !saved.verified };
}

/** Signs one authority off against its source, or (withdraw) takes the sign-off off with a reason. */
export async function signOffLawAuthority(id: string, note: string | null, withdraw = false): Promise<void> {
  const token = getSessionToken();
  if (!token) throw new Error('Your session has ended. Sign in again.');
  const { error } = await supabase.rpc('gst_law_signoff' as never, {
    p_token: token, p_id: id, p_note: note?.trim() || null, p_withdraw: withdraw,
  } as never);
  if (error) throw error;
}

export interface LawFilters { kind: string; issue: string; verified: string; search: string }

/** True when the row passes the tab's filters (search over citation, title, holding, sections, codes). */
export function matchesLawFilters(r: LawAuthority, f: LawFilters): boolean {
  if (f.kind !== 'all' && r.kind !== f.kind) return false;
  if (f.issue !== 'all' && !r.issue_codes.includes(f.issue)) return false;
  if (f.verified === 'yes' && !r.verified) return false;
  if (f.verified === 'no' && r.verified) return false;
  const s = f.search.trim().toLowerCase();
  if (!s) return true;
  const hay = `${r.citation} ${r.title} ${r.holding} ${r.court ?? ''} ${r.sections.join(' ')} ${r.issue_codes.join(' ')}`.toLowerCase();
  return s.split(/\s+/).every((w) => hay.includes(w));
}

const istDay = (ts: string | null) => (ts ? new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) : '');
const fyRange = (r: LawAuthority) => (r.fy_from || r.fy_to ? `${r.fy_from ?? 'start'} to ${r.fy_to ?? 'date'}` : 'All years');

/** The library as a working paper (Excel / PDF through src/lib/reportExport). */
export function lawLibraryReportTable(rows: LawAuthority[], f: LawFilters, issueLabel: (code: string) => string): ReportTable {
  const verified = rows.filter((r) => r.verified).length;
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const parts = [
    `Kind: ${f.kind === 'all' ? 'Every kind' : lawKindLabel(f.kind)}`,
    `Issue: ${f.issue === 'all' ? 'Every issue' : `${f.issue} ${issueLabel(f.issue)}`.trim()}`,
    `Verified: ${f.verified === 'yes' ? 'Signed off only' : f.verified === 'no' ? 'Not signed off only' : 'All'}`,
    ...(f.search.trim() ? [`Search: ${f.search.trim()}`] : []),
    `As on: ${today}`,
  ];
  const tones: (RowTone | null)[] = rows.map((r) => (r.status === 'overruled' ? 'bad'
    : r.status !== 'in_force' ? 'muted' : r.verified ? 'good' : 'warn'));
  return {
    title: 'GST law library',
    subtitle: parts.join(' | '),
    headers: ['Kind', 'Citation', 'Title', 'Date', 'Court / issuer', 'Holding (summary)', 'Quoted paragraph', 'Sections', 'Issue codes', 'Years', 'Status', 'Verified', 'Signed off by', 'Signed off on', 'Note for the verifier', 'Source'],
    rows: rows.map((r) => [
      lawKindLabel(r.kind), r.citation, r.title, r.date ?? '', [r.court, r.bench].filter(Boolean).join(', '),
      r.holding, r.paragraph_text ?? '', r.sections.join(', '), r.issue_codes.join(', '), fyRange(r),
      lawStatusLabel(r.status), r.verified ? 'Signed off' : 'Not verified', r.verified_by_name ?? '', istDay(r.verified_at),
      r.verify_note ?? '', r.source_url ?? '',
    ]),
    rowTones: tones,
    toneColumn: 11,
    pdfColumns: [0, 1, 3, 4, 5, 10, 11],
    sheetName: 'Authorities',
    fileNameBase: `GST law library ${today}`,
    columnWidths: [12, 40, 40, 11, 24, 70, 50, 18, 26, 16, 11, 12, 16, 12, 50, 50],
    kpis: [
      { label: 'Authorities', value: rows.length },
      { label: 'Signed off', value: `${verified} / ${rows.length}`, tone: verified === rows.length && rows.length ? 'good' : 'warn' },
      { label: 'Judgments', value: rows.filter((r) => r.kind === 'judgment').length },
      { label: 'Not in force', value: rows.filter((r) => r.status !== 'in_force').length, tone: 'muted' },
    ],
    extraSheets: [{
      name: 'Notes',
      title: 'How to read this library',
      headers: ['Note'],
      rows: [
        ['A row not signed off is a starting point only: check it against its source before relying on it.'],
        ['The holding is a summary in the firm\'s own words; only "Quoted paragraph" is the source\'s text.'],
        ['Replies and appeals drafted by the AI may cite only authorities in this library; any other citation is flagged for review.'],
        ['Changing what a signed-off row says takes its sign-off off until it is signed off again.'],
      ],
      columnWidths: [120],
    }],
  };
}
