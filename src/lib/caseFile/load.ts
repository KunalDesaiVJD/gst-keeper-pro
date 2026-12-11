// Gathers a case's data for the case file (model.ts assembles it), live at the
// click: nothing is cached or stored. Every
// read is one the case page already makes, or a plain read of the case's own
// notices, payments and unread documents; nothing is written. No select('*')
// on clients or profiles: the client's name and GSTIN come from notice_cases.
import { supabase } from '@/integrations/supabase/client';
import {
  caseLabel, describeLink, loadCase, type CaseChain, loadCaseChain, loadCaseItems, loadCaseOverview, loadKeyDates,
} from '@/lib/noticeCases';
import { fmtDate } from '@/lib/noticeFormat';
import { loadAppealDrafts, type CaseAppeal } from '@/lib/noticeAppeals';
import { checkOrder } from '@/lib/noticeOrderCheck';
import { docHrefAbsolute } from '@/lib/docLinks';
import { loadOrderCheck } from '@/components/notices/cases/OrderCheckPanel';
import {
  assembleCaseFile, type CaseFileAppealDraft, type CaseFileChainMember, type CaseFileInput, type CaseFileItem, type CaseFileNotice,
  type CaseFileOrderCheck, type CaseFilePayment, type CaseFileUnread, type CaseFile,
} from './model';

const NOTICE_COLS = 'id, form_code, reference_number, issue_date, section_of_law, financial_year, period_from, period_to, demand, amount_of_demand, hearing_date, reply_date, order_date, order_number';
const REASON: Record<string, string> = { needs_vision: 'a scan', too_long: 'too long to read whole', not_pdf: 'not a PDF' };

const istToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const istNow = () => {
  const d = new Date();
  const date = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const time = d.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
  return `${fmtDate(date)} ${time} IST`;
};

export interface CaseFileOptions {
  /** The appeal picked on the Appeal side: its grounds of appeal are listed. Null on the Case side. */
  appealKey?: string | null;
  preparedBy?: string | null;
}

/** Reads the case and returns its case file. Throws when the case is not on record. */
export async function buildCaseFile(clientId: string, caseKey: string, opts: CaseFileOptions = {}): Promise<CaseFile> {
  const c = await loadCase(clientId, caseKey);
  if (!c) throw new Error('The case is not on record.');
  const key = c.case_key as string;
  const [items, keyDates, overview, chain, appealsRes] = await Promise.all([
    loadCaseItems(clientId, key),
    loadKeyDates(clientId, key),
    loadCaseOverview(clientId, key),
    loadCaseChain(clientId, key).catch((): CaseChain => ({ root_key: key, members: [], unlinked: [] })),
    supabase.rpc('notice_case_appeals', { p_client_id: clientId, p_case_key: key }),
  ]);
  const appeals = (appealsRes.error ? [] : Array.isArray(appealsRes.data) ? appealsRes.data : []) as unknown as CaseAppeal[];

  // The case's notices (the demand per head lives on them) and the payments linked to them.
  const noticeIds = [...new Set([...items.filter((i) => i.kind === 'notice').map((i) => i.id), ...(c.lead_notice_id ? [c.lead_notice_id] : [])])];
  const caseIds = [...new Set([c.case_id, ...chain.members.map((m) => m.case_id)].filter((v): v is string => !!v))];
  const [notices, payments, unread] = await Promise.all([
    noticeIds.length
      ? supabase.from('gst_notices').select(NOTICE_COLS).in('id', noticeIds)
      : Promise.resolve({ data: [], error: null }),
    noticeIds.length
      ? supabase.from('notice_payments').select('kind, drc03_arn, amount, paid_on, note').in('notice_id', noticeIds)
      : Promise.resolve({ data: [], error: null }),
    caseIds.length
      ? supabase.from('ai_documents').select('title, label, source_ref, reason_class').eq('client_id', clientId).in('case_id', caseIds).in('status', ['failed', 'skipped'])
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (notices.error) throw notices.error;
  if (payments.error) throw payments.error;

  // The appeal: the one picked, else none (its drafts belong to the Appeal side only).
  const pick = opts.appealKey ? appeals.find((a) => a.appeal_key.toUpperCase() === opts.appealKey!.toUpperCase()) ?? appeals[0] ?? null : null;
  let drafts: CaseFileAppealDraft[] = [];
  if (pick) {
    const all = await loadAppealDrafts(clientId, pick.appeal_key);
    const latest = new Map<string, (typeof all)[number]>();
    for (const d of all) if (!latest.has(d.doc_type)) latest.set(d.doc_type, d); // newest first
    const label: Record<string, string> = { facts: 'Statement of facts', grounds: 'Grounds of appeal', submission: 'Written submission' };
    drafts = ['facts', 'grounds', 'submission'].flatMap((t) => {
      const d = latest.get(t);
      return d && d.body?.trim() ? [{ appeal_key: pick.appeal_key, doc_type: t, label: label[t], version: d.version, status: d.status, body: d.body }] : [];
    });
  }

  // The order check: the order the picked appeal is against, else the case's latest order on record.
  let orderChecks: CaseFileOrderCheck[] = [];
  const noticeRows = (notices.data ?? []) as unknown as CaseFileNotice[];
  const orderId = pick?.order_notice_id
    ?? appeals.find((a) => a.order_notice_id)?.order_notice_id
    ?? noticeRows.filter((n) => n.form_code === 'DRC-07').sort((a, b) => (a.issue_date ?? '').localeCompare(b.issue_date ?? '')).pop()?.id
    ?? null;
  if (orderId) {
    try {
      const input = await loadOrderCheck(clientId, orderId);
      if (input) orderChecks = checkOrder({ ...input, din: overview.fields.din?.value ?? null });
    } catch {
      // The case file still prints without the order check; its grounds section says what it holds.
    }
  }

  const parentOf = new Map(chain.members.map((m) => [m.case_key, m]));
  const chainRows: CaseFileChainMember[] = chain.members.map((m) => ({
    case_key: m.case_key, case_id: m.case_id, label: caseLabel(m),
    relation: m.parent_key ? describeLink(m, parentOf.get(m.parent_key), fmtDate) : null,
    stage: m.stage, is_open: m.is_open, first_date: m.first_date, last_date: m.last_date,
    financial_year: m.financial_year, amount: m.amount, this_case: m.case_key === key,
  }));

  const input: CaseFileInput = {
    today: istToday(),
    preparedOn: istNow(),
    preparedBy: opts.preparedBy ?? null,
    client: { name: c.client_name ?? 'Client', gstin: c.client_gstin ?? null },
    case: {
      case_key: key, case_id: c.case_id ?? null, form_code: c.form_code ?? null, title: c.title ?? null,
      stage_label: c.stage_label ?? null, financial_years: c.financial_years ?? c.financial_year ?? null, waiting_on: c.waiting_on ?? null,
      is_open: !!c.is_open, next_due: c.next_due ?? null, next_hearing: c.next_hearing ?? null,
      exposure: c.exposure != null ? Number(c.exposure) : null, amount_of_demand: c.amount_of_demand != null ? Number(c.amount_of_demand) : null,
    },
    items: items as unknown as CaseFileItem[],
    keyDates,
    overview,
    notices: noticeRows,
    payments: (payments.data ?? []) as CaseFilePayment[],
    chain: chainRows,
    appeals,
    selectedAppeal: pick?.appeal_key ?? null,
    orderChecks,
    appealDrafts: drafts,
    unread: ((unread.error ? [] : unread.data) ?? [])
      .filter((u) => REASON[u.reason_class ?? ''])
      .map((u): CaseFileUnread => ({ title: u.title ?? u.label ?? u.source_ref ?? 'Document', reason: REASON[u.reason_class ?? ''] })),
    linkOf: docHrefAbsolute,
  };
  return assembleCaseFile(input);
}
