// Loaders for the Refunds and DRC-03 ledgers (audit U-75-2, U-77-2, U-77-3).
// Rows are public.refund_facts / public.drc03_facts (each case once: the
// application or filing, plus the portal cases no record covers), joined in
// the browser with what the page needs beside them: the refund's case folder
// (dates, and whether there is a folder to open), the case on the notices
// side (our stage) and, for a DRC-03, the notice or matter it was paid
// against, or the one it most likely settles.
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { fetchAllRows } from '@/lib/fetchAllRows';
import { istToday, type Drc03Fact, type RefundFact } from '@/lib/noticeFacts';
import { fmtFy } from '@/lib/noticeFormat';
import { loadChainLinks, type ChainLink } from '@/lib/noticeCases';
import { appealStanding, matchRefundAppeals, parseAppeal, type AppealStanding, type FollowOn, type RefundAppeal } from '@/lib/refundAppeal';
import {
  drc03State, folderSignals, refundState,
  type Drc03State, type FolderItemLite, type FolderSignals, type LinkedCase, type RefundState,
} from './ledgerStatus';

const chunks = <T,>(xs: T[], n = 100): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};
const uniq = <T,>(xs: (T | null | undefined)[]): T[] => [...new Set(xs.filter((x): x is T => x !== null && x !== undefined && x !== ''))];
const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Q = any;
const byClient = (clientId?: string) => (q: Q) => (clientId ? q.eq('client_id', clientId) : q);

async function folderItems(arns: string[]): Promise<FolderItemLite[]> {
  const out: FolderItemLite[] = [];
  for (const part of chunks(arns)) {
    const { data, error } = await supabase.from('gst_case_folder_items')
      .select('client_id, case_id, folder_section, reference_number, raw_json').in('case_id', part).is('deleted_at', null);
    if (error) throw error;
    out.push(...(data ?? []));
  }
  return out;
}

interface CaseLink extends LinkedCase { client_id: string | null; case_id: string | null; stage_changed_at: string | null; stage_changed_by: string | null; pdf_url: string | null }

// ── Refunds ─────────────────────────────────────────────────────────────────
export interface RefundDoc { label: string; url: string; tab: string | null }

/** An amount the AI read in one of the refund's documents, and which one. */
export interface ReadAmount { value: number; from: string }

/**
 * What the AI read in the refund's own documents (ai_documents of the ARN): the
 * portal leaves sanctioned_amount empty, so the amounts come from the orders
 * (RFD-04 / RFD-06 / RFD-05), never from a notice, whose "rejected" is only the
 * amount proposed for rejection. A figure above the claim is a misreading and
 * is dropped, as is a "rejected" that is the whole claim beside a sanction.
 */
export interface RefundRead {
  claimed: ReadAmount | null;
  provisional: ReadAmount | null;
  sanctioned: ReadAmount | null;
  rejected: ReadAmount | null;
  paid: ReadAmount | null;
  periodFrom: string | null;
  periodTo: string | null;
  documents: number;
}

/** A case linked to the refund (notice_case_links, migration 20261024100000; PR #197). */
export interface RefundLink {
  key: string;
  /** appeal, waiver, rectification, reapplication, related. */
  kind: string;
  /** "child": the other case is filed against this refund (an appeal); "parent": this refund is filed after it. */
  dir: 'child' | 'parent';
  source: string;
  title: string | null;
  isOpen: boolean | null;
  stage: string | null;
  /** The other case is itself a refund in this ledger. */
  refund: { status: string | null; filed: string | null } | null;
  /** The other case has a page of its own (notice_cases). */
  hasPage: boolean;
}

export interface RefundRow {
  key: string;
  fact: RefundFact;
  state: RefundState;
  /** The case on the notices side (stage, workspace link). */
  caseLink: CaseLink | null;
  hasFolder: boolean;
  docs: RefundDoc[];
  /** What the case folder says, with its dates (undefined: not fetched). */
  signals?: FolderSignals;
  read: RefundRead | null;
  links: RefundLink[];
  /** The refund's case has a page (/notices-case): only when a notice carries it. */
  hasCasePage: boolean;
  /** Claimed and sanctioned as used everywhere: the portal's figure, else what was read. */
  claimed: number | null;
  sanctioned: number | null;
  /** Rejected: read from the order, else claimed less sanctioned once a sanction is known. */
  rejected: number | null;
  /** The tax period claimed, as YYYY-MM: the application's own (case folder), else what the AI read. */
  period: { from: string; to: string; source: 'portal' | 'ai' } | null;
  /**
   * An appeal against this refund's order and what came of it (10 Dec 2026):
   * the APL-01 that names the order, its APL-04, and the refund filed on it.
   */
  appeal?: { list: RefundAppeal[]; standing: AppealStanding; followOn: { arn: string; filed: string | null; paid: string | null } | null } | null;
  /** This refund was filed on an appeal order against another refund's order (RFD-01 naming the APL-04). */
  onAppeal?: { appealArn: string; originalArn: string | null; orderNo: string } | null;
}

/** The portal's return period (YYYYMM or MMYYYY) as YYYY-MM. */
export function portalPeriod(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim() : '';
  let m = /^(20\d{2})(0[1-9]|1[0-2])$/.exec(s);
  if (m) return `${m[1]}-${m[2]}`;
  m = /^(0[1-9]|1[0-2])(20\d{2})$/.exec(s);
  return m ? `${m[2]}-${m[1]}` : null;
}

/** The period on the refund application in its case folder (fromRetPrd / toRetPrd of the RFD-01 item). */
function applicationPeriod(items: FolderItemLite[] | undefined): { from: string; to: string } | null {
  for (const it of items ?? []) {
    if ((it.folder_section ?? '').toUpperCase() !== 'APLCN') continue;
    const j = (it.raw_json && typeof it.raw_json === 'object' && !Array.isArray(it.raw_json) ? it.raw_json : {}) as Record<string, unknown>;
    const from = portalPeriod(j.fromRetPrd);
    if (from) return { from, to: portalPeriod(j.toRetPrd) ?? from };
  }
  return null;
}

function refundDocs(f: RefundFact, c: CaseLink | null): RefundDoc[] {
  const list = Array.isArray(f.documents) ? (f.documents as { label?: string; url?: string; tab?: string }[]) : [];
  const docs = list.filter((d) => typeof d?.url === 'string' && /^https?:\/\//.test(d.url))
    .map((d, i) => ({ label: d.label || d.tab || `Document ${i + 1}`, url: d.url as string, tab: d.tab ?? null }));
  if (!docs.length && c?.pdf_url) docs.push({ label: 'Case PDF', url: c.pdf_url, tab: null });
  return docs;
}

interface AiRefundDoc {
  client_id: string; case_id: string | null; doc_kind: string | null; outcome: string | null; title: string | null; label: string | null;
  claimed: string | null; provisional: string | null; sanctioned: string | null; rejected: string | null; net: string | null; paid: string | null;
  period_from: string | null; period_to: string | null;
}

async function aiRefundDocs(arns: string[]): Promise<AiRefundDoc[]> {
  const out: AiRefundDoc[] = [];
  for (const part of chunks(arns)) {
    const query: Q = supabase.from('ai_documents' as never).select('client_id, case_id, doc_kind, outcome, title, label, '
      + 'claimed:overview->>refund_claimed, provisional:overview->>refund_provisional, sanctioned:overview->>refund_sanctioned, '
      + 'rejected:overview->>refund_rejected, net:overview->>refund_net_payable, paid:overview->>refund_paid, '
      + 'period_from:overview->>period_from, period_to:overview->>period_to');
    const { data, error } = await query.in('case_id', part).eq('status', 'done');
    if (error) throw error;
    out.push(...((data ?? []) as AiRefundDoc[]));
  }
  return out;
}

const amountOf = (v: string | null): number | null => (v && /^\d+(\.\d+)?$/.test(v.trim()) && Number(v) > 0 ? Number(v) : null);
const isoDate = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

/** The largest reading of one figure among these documents, with the document it came from. */
function largest(docs: AiRefundDoc[], pick: (d: AiRefundDoc) => string | null, cap: number | null): ReadAmount | null {
  let best: ReadAmount | null = null;
  for (const d of docs) {
    const v = amountOf(pick(d));
    // Above the claim (with a rupee or two of rounding) is a misreading.
    if (v === null || (cap !== null && v > cap + 10)) continue;
    if (!best || v > best.value) best = { value: v, from: d.title || d.label || 'a refund order' };
  }
  return best;
}

export function readRefund(docs: AiRefundDoc[], portalClaimed: number | null): RefundRead | null {
  if (!docs.length) return null;
  const claimed = portalClaimed === null ? largest(docs.filter((d) => d.doc_kind !== 'notice'), (d) => d.claimed, null) : null;
  const cap = portalClaimed ?? claimed?.value ?? null;
  const orders = docs.filter((d) => d.doc_kind === 'order');
  const sanctioned = largest(orders, (d) => d.sanctioned, cap);
  let rejected = largest(orders, (d) => d.rejected, cap);
  // Live, 24 October 2026: the AI often reads the amount claimed as the amount rejected.
  if (rejected && sanctioned && cap !== null && rejected.value + sanctioned.value > cap + 10) rejected = null;
  const paid = largest(orders, (d) => (amountOf(d.paid) !== null ? d.paid : d.net), cap);
  const provisional = largest(orders, (d) => d.provisional, cap);
  // The period most of the documents name.
  const periods = new Map<string, number>();
  docs.forEach((d) => {
    const a = isoDate(d.period_from);
    if (a) { const k = `${a}|${isoDate(d.period_to) ?? ''}`; periods.set(k, (periods.get(k) ?? 0) + 1); }
  });
  const period = [...periods.entries()].sort((a, b) => b[1] - a[1])[0]?.[0].split('|') ?? [];
  return { claimed, provisional, sanctioned, rejected, paid, periodFrom: period[0] ?? null, periodTo: period[1] || null, documents: docs.length };
}

export async function loadRefundLedger(clientId?: string): Promise<RefundRow[]> {
  const today = istToday();
  const [facts, cases] = await Promise.all([
    fetchAllRows<RefundFact>('refund_facts', '*', (q: Q) => byClient(clientId)(q).order('filed_date', { ascending: false }).order('id')),
    fetchAllRows<CaseLink>('notice_facts', 'id, client_id, case_id, is_open, close_reason, stage, stage_changed_at, stage_changed_by, pdf_url',
      (q: Q) => byClient(clientId)(q).eq('is_refund_case', true).order('id')),
  ]);
  const arns = uniq(facts.map((f) => f.arn));
  const clientIds = uniq(facts.map((f) => f.client_id));
  const [items, ai, links] = await Promise.all([
    folderItems(arns),
    aiRefundDocs(arns),
    // Linked cases need 20261024100000; without it the page still loads, unlinked.
    loadChainLinks(clientIds).catch(() => [] as ChainLink[]),
  ]);
  const appealFolders = await refundAppealFolders(clientId, links, new Set(arns.map((a) => a.toUpperCase())));
  const mine = links.filter((l) => facts.some((f) => f.client_id === l.client_id && f.arn && (f.arn === l.child_key || f.arn === l.parent_key)));
  // The linked cases, and the refunds' own (whether each has a case page).
  const otherKeys = uniq([...mine.flatMap((l) => [l.child_key, l.parent_key]), ...arns]);
  const others = otherKeys.length
    ? await selectIn<{ client_id: string; case_key: string; title: string | null; is_open: boolean | null; stage: string | null }>(
      'notice_cases_flat', 'client_id, case_key, title, is_open, stage', 'case_key', otherKeys)
    : [];
  const caseByKey = new Map(others.map((c) => [`${c.client_id}|${c.case_key}`, c]));
  const factByArn = new Map(facts.filter((f) => f.arn).map((f) => [`${f.client_id}|${f.arn}`, f]));
  const aiByArn = new Map<string, AiRefundDoc[]>();
  ai.forEach((d) => { const k = `${d.client_id}|${d.case_id}`; aiByArn.set(k, [...(aiByArn.get(k) ?? []), d]); });
  const folder = new Map<string, FolderItemLite[]>();
  items.forEach((it) => { const k = `${it.client_id}|${it.case_id}`; folder.set(k, [...(folder.get(k) ?? []), it]); });
  const caseById = new Map(cases.map((c) => [c.id, c]));
  const caseByArn = new Map(cases.filter((c) => c.case_id).map((c) => [`${c.client_id}|${c.case_id}`, c]));
  return markAppeals(markRefiled(facts.map((f, i) => {
    const k = `${f.client_id}|${f.arn}`;
    const signals: FolderSignals | undefined = f.arn && folder.has(k) ? folderSignals(folder.get(k) as FolderItemLite[]) : undefined;
    const caseLink = (f.origin === 'case' && f.notice_id ? caseById.get(f.notice_id) : caseByArn.get(k)) ?? null;
    const portalClaimed = f.claimed_amount === null ? null : Number(f.claimed_amount);
    const read = f.arn ? readRefund(aiByArn.get(k) ?? [], portalClaimed) : null;
    // The RFD-06's own figures (case folder) before what the AI read: they are the portal's.
    const fig = signals?.order?.figures && signals.order.figures.claimed > 0 ? signals.order.figures : null;
    const claimed = portalClaimed ?? fig?.claimed ?? read?.claimed?.value ?? null;
    const sanctioned = f.sanctioned_amount !== null ? Number(f.sanctioned_amount) : fig ? fig.sanctioned : read?.sanctioned?.value ?? null;
    const rejected = fig ? (fig.rejected > 0 ? fig.rejected : null) : read?.rejected?.value
      ?? (claimed !== null && sanctioned !== null && sanctioned > 0 && claimed - sanctioned > 10 ? claimed - sanctioned : null);
    const refundLinks: RefundLink[] = !f.arn ? [] : mine.filter((l) => l.client_id === f.client_id && (l.parent_key === f.arn || l.child_key === f.arn))
      .map((l) => {
        const dir = l.parent_key === f.arn ? 'child' as const : 'parent' as const;
        const key = dir === 'child' ? l.child_key : l.parent_key;
        const c = caseByKey.get(`${f.client_id}|${key}`);
        const other = factByArn.get(`${f.client_id}|${key}`);
        return {
          key, kind: l.kind, dir, source: l.source, title: c?.title ?? null, isOpen: c?.is_open ?? null, stage: c?.stage ?? null,
          refund: other ? { status: other.status, filed: other.filed_date } : null, hasPage: !!c,
        };
      });
    return {
      key: `${f.origin}-${f.id ?? i}`,
      fact: f,
      // The sanction read from the order counts, so a part rejected gets its appeal clock;
      // once an appeal against it is linked, the decision is made and it waits on the appeal.
      state: (() => {
        const st = refundState({ ...f, claimed_amount: claimed, sanctioned_amount: sanctioned }, signals, caseLink ?? undefined, today);
        const appealed = refundLinks.some((l) => l.kind === 'appeal' && l.dir === 'child');
        return appealed && st.group === 'action' && /appeal/i.test(st.next ?? '')
          ? { ...st, group: 'process' as const, tone: 'info' as const, next: 'Appeal filed: await the appellate authority', due: null, basis: null }
          : st;
      })(),
      caseLink,
      hasFolder: !!signals && signals.items > 0,
      docs: refundDocs(f, caseLink),
      signals, read, links: refundLinks,
      hasCasePage: !!f.arn && caseByKey.has(k),
      claimed, sanctioned, rejected,
      period: (() => {
        const own = applicationPeriod(folder.get(k));
        if (own) return { ...own, source: 'portal' as const };
        const a = read?.periodFrom?.slice(0, 7);
        return a ? { from: a, to: read?.periodTo?.slice(0, 7) ?? a, source: 'ai' as const } : null;
      })(),
    };
  })), folder, appealFolders, links);
}

/**
 * The case folders of the appeals against refund orders (10 Dec 2026): every
 * APL-01 whose order is a refund order (ordtyp RFDOR), and every appeal linked
 * to a refund, with the rest of each appeal's folder (its APL-02 / APL-04).
 */
async function refundAppealFolders(clientId: string | undefined, links: ChainLink[], refundArns: Set<string>): Promise<Map<string, FolderItemLite[]>> {
  const query: Q = supabase.from('gst_case_folder_items').select('client_id, case_id')
    .eq('folder_section', 'APLCN').eq('raw_json->orddtl->>ordtyp', 'RFDOR').is('deleted_at', null);
  const { data, error } = await byClient(clientId)(query);
  // Without the folder the ledger still loads, as before.
  if (error) return new Map();
  const ids = uniq([
    ...((data ?? []) as { case_id: string }[]).map((x) => x.case_id),
    ...links.filter((l) => l.kind === 'appeal' && refundArns.has(l.parent_key.toUpperCase())).map((l) => l.child_key),
  ]);
  const items = ids.length ? await folderItems(ids).catch(() => [] as FolderItemLite[]) : [];
  const out = new Map<string, FolderItemLite[]>();
  items.forEach((it) => { const k = `${it.client_id}|${it.case_id}`; out.set(k, [...(out.get(k) ?? []), it]); });
  return out;
}

/**
 * Each refund with the appeal against its order, and what came of it: the
 * appeal still with the appellate authority, decided with a refund to file,
 * the refund filed on it with the officer, or refunded (10 Dec 2026, M J
 * Surgical AA240725124515C: rejected in part, won on appeal, refunded under
 * AA241126085983Y, and the page still said "rejected, the rest sanctioned").
 * Read from the portal's records only (src/lib/refundAppeal.ts).
 */
export function markAppeals(rows: RefundRow[], folder: Map<string, FolderItemLite[]>, appealFolders: Map<string, FolderItemLite[]>, links: ChainLink[]): RefundRow[] {
  if (!appealFolders.size) return rows;
  const perClient = new Map<string, RefundRow[]>();
  rows.forEach((r) => { if (r.fact.arn && r.fact.client_id) perClient.set(r.fact.client_id, [...(perClient.get(r.fact.client_id) ?? []), r]); });
  const appealsOf = new Map<string, RefundAppeal[]>();
  appealFolders.forEach((items, k) => {
    const [client, arn] = [k.slice(0, k.indexOf('|')), k.slice(k.indexOf('|') + 1)];
    const a = parseAppeal(arn, items);
    if (a) appealsOf.set(client, [...(appealsOf.get(client) ?? []), a]);
  });
  const attach = new Map<RefundRow, Pick<RefundRow, 'appeal' | 'onAppeal'>>();
  perClient.forEach((list, client) => {
    const appeals = appealsOf.get(client);
    if (!appeals?.length) return;
    const parentOf = new Map(links.filter((l) => l.client_id === client && l.kind === 'appeal').map((l) => [l.child_key.toUpperCase(), l.parent_key]));
    const m = matchRefundAppeals(list.map((r) => ({ arn: r.fact.arn as string, items: folder.get(`${client}|${r.fact.arn}`) ?? [] })), appeals,
      (a) => parentOf.get(a.toUpperCase()) ?? null);
    const rowOf = new Map(list.map((r) => [(r.fact.arn as string).toUpperCase(), r]));
    m.byRefund.forEach((as, arn) => {
      const r = rowOf.get(arn);
      if (!r) return;
      const foArn = m.followOn.get(as[0].arn) ?? null;
      const fo = foArn ? rowOf.get(foArn) : undefined;
      const followOn: FollowOn | null = fo ? {
        arn: foArn as string, filed: fo.fact.filed_date, status: fo.fact.status, open: fo.state.open && fo.state.group !== 'paid',
        sanctioned: fo.sanctioned, paid: !!fo.signals?.paid || !!fo.read?.paid || fo.state.group === 'paid',
      } : null;
      attach.set(r, { ...attach.get(r), appeal: {
        list: as, standing: appealStanding(as[0], r.rejected, followOn),
        followOn: fo && foArn ? { arn: foArn, filed: fo.fact.filed_date, paid: fo.signals?.paid ?? null } : null,
      } });
    });
    m.onAppeal.forEach((v, arn) => { const r = rowOf.get(arn); if (r) attach.set(r, { ...attach.get(r), onAppeal: v }); });
  });
  return rows.map((r) => {
    const x = attach.get(r);
    if (!x) return r;
    const out: RefundRow = { ...r, ...x };
    const st = x.appeal?.standing;
    if (st) {
      const action = st.stage === 'refund_due' || st.stage === 'rejected';
      out.state = st.open
        ? { ...r.state, group: action ? 'action' : 'process', open: true, tone: action ? 'warning' : 'info', label: st.text, next: st.next, due: st.due, basis: st.basis }
        : { ...r.state, group: (st.recovered ?? 0) > 0 ? 'paid' : r.state.group, open: false, tone: (st.recovered ?? 0) > 0 ? 'success' : r.state.tone, label: st.text, next: null, due: null, basis: null };
    }
    return out;
  });
}

/**
 * A deficiency memo (RFD-03) closes its application (rule 90(3)); the firm files
 * a fresh RFD-01. Once that fresh application is on record (same client, same
 * type, filed later, for the same period, or with the same claim when a period
 * is not known), the memo's application needs nothing more and leaves "Needs
 * action" (Crownglobe, 27 Oct 2026: AA240425075630E re-filed as AA2405250095693).
 */
export function markRefiled(rows: RefundRow[]): RefundRow[] {
  const samePeriod = (a: RefundRow, b: RefundRow) => (a.period && b.period
    ? a.period.from === b.period.from && a.period.to === b.period.to
    : a.claimed !== null && a.claimed > 0 && a.claimed === b.claimed);
  return rows.map((r) => {
    if (r.state.group !== 'action' || !/deficien|rfd-?03/i.test(`${r.fact.status ?? ''} ${r.state.label}`)) return r;
    const fresh = rows.find((o) => o !== r && o.fact.client_id === r.fact.client_id && !!o.fact.arn
      && (o.fact.refund_type ?? '').toUpperCase() === (r.fact.refund_type ?? '').toUpperCase()
      && (o.fact.filed_date ?? '') > (r.fact.filed_date ?? '') && !/withdraw/i.test(o.fact.status ?? '')
      && o.state.group !== 'nil' && samePeriod(r, o));
    if (!fresh) return r;
    return {
      ...r,
      state: {
        ...r.state, group: 'nil', open: false, tone: 'secondary', next: null, due: null, basis: null,
        label: `Deficiency memo (RFD-03) · re-filed as ${fresh.fact.arn}`, refiledAs: fresh.fact.arn,
      },
    };
  });
}

// ── DRC-03 ──────────────────────────────────────────────────────────────────
interface FilingDetail {
  id: string;
  financial_year: string | null;
  section: string | null;
  period_from: string | null;
  period_to: string | null;
  igst_amount: number | null;
  cgst_amount: number | null;
  sgst_amount: number | null;
  cess_amount: number | null;
  interest_amount: number | null;
  late_fee_amount: number | null;
  penalty_amount: number | null;
  cash_amount: number | null;
  credit_amount: number | null;
}

export interface NoticeRef {
  id: string;
  client_id: string | null;
  form_code: string | null;
  form_label: string | null;
  notice_type: string | null;
  description: string | null;
  financial_year: string | null;
  reference_number: string | null;
  case_id: string | null;
  issue_date: string | null;
  is_open: boolean | null;
  stage: string | null;
}

export interface MatterRef { id: string; client_id: string; matter_no: string; title: string | null; stage: string; status: string; financial_years: string[] | null }

export type Heads = { igst: number | null; cgst: number | null; sgst: number | null; cess: number | null; interest: number | null; lateFee: number | null; penalty: number | null };

export interface Drc03Row {
  key: string;
  fact: Drc03Fact;
  state: Drc03State;
  section: string | null;
  fy: string | null;
  periodFrom: string | null;
  periodTo: string | null;
  heads: Heads | null;
  cash: number | null;
  credit: number | null;
  /** Tax + interest + penalty + late fee; null when no figure was captured. */
  total: number | null;
  /** The case on the notices side for a case-only row. */
  caseNotice: NoticeRef | null;
  /** The portal case folder for this ARN has been captured. */
  hasFolder: boolean;
  against: { notices: NoticeRef[]; matters: MatterRef[] };
  suggestion: { kind: 'notice'; notice: NoticeRef } | { kind: 'matter'; matter: MatterRef } | null;
}

const NOTICE_COLS = 'id, client_id, form_code, form_label, notice_type, description, financial_year, reference_number, case_id, issue_date, is_open, stage';

/** The forms a DRC-03 of this cause usually settles, most likely first (finding R-21). */
export function formsForCause(cause: string | null, section: string | null): string[] {
  const c = `${cause ?? ''} ${section ?? ''}`.toLowerCase();
  if (/107\s*\(6\)|pre-?deposit/.test(c)) return ['DRC-07', 'APL-04'];
  if (/drc-?01a|intimation/.test(c)) return ['DRC-01A'];
  if (/liability mismatch|gstr-1 to gstr-3b|drc-?01b/.test(c)) return ['DRC-01B'];
  if (/itc mismatch|2b|drc-?01c/.test(c)) return ['DRC-01C'];
  if (/\bscn\b|show cause/.test(c)) return ['DRC-01', 'DRC-01A', 'ASMT-14'];
  if (/audit/.test(c)) return ['ADT-02', 'ADT-01'];
  if (/scrutiny|asmt/.test(c)) return ['ASMT-10'];
  if (/voluntary/.test(c)) return ['ASMT-10', 'DRC-01A', 'DRC-01B', 'DRC-01C', 'DRC-01'];
  return [];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const month = (iso: string | null) => (iso && /^\d{4}-\d{2}/.test(iso) ? `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}` : null);

/** "Apr 2021 – Mar 2022" for the tax period a DRC-03 covers. */
export function periodText(r: Pick<Drc03Row, 'periodFrom' | 'periodTo'>): string | null {
  const a = month(r.periodFrom);
  const b = month(r.periodTo);
  return a && b ? (a === b ? a : `${a} – ${b}`) : a ?? b ?? null;
}

async function selectIn<T>(table: 'notice_facts' | 'notice_cases_flat' | 'litigation_matters' | 'notice_payments' | 'matter_payments' | 'gst_drc03_filings',
  cols: string, column: string, values: string[], extra: (q: Q) => Q = (q) => q): Promise<T[]> {
  const out: T[] = [];
  for (const part of chunks(values)) {
    const query: Q = supabase.from(table as never).select(cols);
    const { data, error } = await extra(query.in(column, part));
    if (error) throw error;
    out.push(...((data ?? []) as T[]));
  }
  return out;
}

export async function loadDrc03Ledger(clientId?: string): Promise<Drc03Row[]> {
  const facts = await fetchAllRows<Drc03Fact>('drc03_facts', '*', (q: Q) => byClient(clientId)(q).order('filed_date', { ascending: false }).order('id'));
  const filingIds = uniq(facts.filter((f) => f.origin === 'filing').map((f) => f.id));
  const arns = uniq(facts.map((f) => f.arn));
  const caseNoticeIds = uniq(facts.filter((f) => f.origin === 'case').map((f) => f.notice_id));
  const [details, noticePays, matterPays, folders] = await Promise.all([
    selectIn<FilingDetail>('gst_drc03_filings', 'id, financial_year, section, period_from, period_to, igst_amount, cgst_amount, sgst_amount, cess_amount, '
      + 'interest_amount, late_fee_amount, penalty_amount, cash_amount, credit_amount', 'id', filingIds),
    selectIn<{ notice_id: string; drc03_arn: string | null }>('notice_payments', 'notice_id, drc03_arn', 'drc03_arn', arns, (q) => q.eq('kind', 'drc03')),
    selectIn<{ matter_id: string; drc03_arn: string | null }>('matter_payments', 'matter_id, drc03_arn', 'drc03_arn', arns),
    folderItems(arns),
  ]);
  const withFolder = new Set(folders.map((f) => `${f.client_id}|${f.case_id}`));
  const detailById = new Map(details.map((d) => [d.id, d]));

  // Unlinked filings: the open notices / matters of those clients that could be what they settle.
  const linkedArns = new Set([...noticePays, ...matterPays].map((p) => p.drc03_arn));
  const looseClients = uniq(facts.filter((f) => f.origin === 'filing' && !linkedArns.has(f.arn)).map((f) => f.client_id));
  const forms = uniq(facts.flatMap((f) => formsForCause(f.cause_of_payment, f.id ? detailById.get(f.id)?.section ?? null : null)));
  const [linkedNotices, linkedMatters, candidates, openMatters] = await Promise.all([
    selectIn<NoticeRef>('notice_facts', NOTICE_COLS, 'id', uniq([...noticePays.map((p) => p.notice_id), ...caseNoticeIds])),
    selectIn<MatterRef>('litigation_matters', 'id, client_id, matter_no, title, stage, status, financial_years', 'id', uniq(matterPays.map((p) => p.matter_id))),
    forms.length ? selectIn<NoticeRef>('notice_facts', NOTICE_COLS, 'client_id', looseClients, (q) => q.eq('is_open', true).in('form_code', forms)) : Promise.resolve([]),
    selectIn<MatterRef>('litigation_matters', 'id, client_id, matter_no, title, stage, status, financial_years', 'client_id', looseClients, (q) => q.neq('status', 'Closed')),
  ]);
  const noticeById = new Map(linkedNotices.map((n) => [n.id, n]));
  const matterById = new Map(linkedMatters.map((m) => [m.id, m]));

  return facts.map((f, i) => {
    const d = f.origin === 'filing' && f.id ? detailById.get(f.id) : undefined;
    const heads: Heads | null = d ? {
      igst: num(d.igst_amount), cgst: num(d.cgst_amount), sgst: num(d.sgst_amount), cess: num(d.cess_amount),
      interest: num(d.interest_amount), lateFee: num(d.late_fee_amount), penalty: num(d.penalty_amount),
    } : null;
    const headValues = heads ? Object.values(heads).filter((v): v is number => v !== null) : [];
    const cash = d ? num(d.cash_amount) : null;
    const credit = d ? num(d.credit_amount) : null;
    const total = headValues.length ? headValues.reduce((a, b) => a + b, 0)
      : cash !== null || credit !== null ? (cash ?? 0) + (credit ?? 0) : null;
    const caseNotice = f.origin === 'case' && f.notice_id ? noticeById.get(f.notice_id) ?? null : null;
    const against = {
      notices: noticePays.filter((p) => p.drc03_arn === f.arn).map((p) => noticeById.get(p.notice_id)).filter((n): n is NoticeRef => !!n && n.client_id === f.client_id),
      matters: matterPays.filter((p) => p.drc03_arn === f.arn).map((p) => matterById.get(p.matter_id)).filter((m): m is MatterRef => !!m && m.client_id === f.client_id),
    };
    let suggestion: Drc03Row['suggestion'] = null;
    if (f.origin === 'filing' && !against.notices.length && !against.matters.length) {
      const section = d?.section ?? null;
      const fy = fmtFy(d?.financial_year ?? null);
      if (/107\s*\(6\)|pre-?deposit/i.test(`${f.cause_of_payment ?? ''} ${section ?? ''}`)) {
        const m = openMatters.filter((x) => x.client_id === f.client_id && ['appeal', 'order'].includes(x.stage))
          .sort((a, b) => Number((b.financial_years ?? []).map(fmtFy).includes(fy)) - Number((a.financial_years ?? []).map(fmtFy).includes(fy)))[0];
        if (m) suggestion = { kind: 'matter', matter: m };
      }
      if (!suggestion) {
        const want = formsForCause(f.cause_of_payment, section);
        const pick = candidates
          // Same client, a form that fits the cause, and the same year: without a year there is no suggestion.
          .filter((n) => n.client_id === f.client_id && want.includes(n.form_code ?? '') && !!fy && fmtFy(n.financial_year) === fy)
          .sort((a, b) => {
            const byForm = want.indexOf(a.form_code ?? '') - want.indexOf(b.form_code ?? '');
            if (byForm) return byForm;
            const before = (n: NoticeRef) => (n.issue_date && f.filed_date && n.issue_date <= f.filed_date ? 0 : 1);
            return before(a) - before(b) || (b.issue_date ?? '').localeCompare(a.issue_date ?? '');
          })[0];
        if (pick) suggestion = { kind: 'notice', notice: pick };
      }
    }
    return {
      key: `${f.origin}-${f.id ?? i}`,
      fact: f,
      state: drc03State(f.origin, f.status, caseNotice?.is_open ?? null),
      section: d?.section ?? null,
      fy: d?.financial_year ?? caseNotice?.financial_year ?? null,
      periodFrom: d?.period_from ?? null,
      periodTo: d?.period_to ?? null,
      heads, cash, credit, total, caseNotice, against, suggestion,
      hasFolder: withFolder.has(`${f.client_id}|${f.arn}`),
    };
  });
}

// ── Queries (one cache for the ledgers and the Notice summary's ledger card) ─
export const useRefundLedger = (clientId?: string, enabled = true) =>
  useQuery({ queryKey: ['refund-ledger', clientId ?? 'all'], queryFn: () => loadRefundLedger(clientId), staleTime: 30_000, enabled });

/** The refunds by `${client_id}|${ARN}`, for pages that show a refund by its case (Cases, the case page, the case folder). */
export function useRefundIndex(clientId?: string, enabled = true): Map<string, RefundRow> {
  const q = useRefundLedger(clientId, enabled);
  return useMemo(() => new Map((q.data ?? []).filter((r) => r.fact.arn && r.fact.client_id)
    .map((r) => [`${r.fact.client_id}|${(r.fact.arn as string).toUpperCase()}`, r])), [q.data]);
}
export const refundIndexKey = (clientId: string | null | undefined, arn: string | null | undefined) => `${clientId ?? ''}|${(arn ?? '').toUpperCase()}`;

export const useDrc03Ledger = (clientId?: string) =>
  useQuery({ queryKey: ['drc03-ledger', clientId ?? 'all'], queryFn: () => loadDrc03Ledger(clientId), staleTime: 30_000 });
