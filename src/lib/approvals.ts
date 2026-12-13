// The approvals engine (maker-checker), Phase 2 of the roles, duties,
// approvals and policies plan: docs/ROLES_DUTIES_CONTRACT.md, migration
// 20261216120000_approvals.sql.
//
// A person asks (requestApproval, reason required); someone else who holds the
// step's duty decides on /approvals. On approval the database runs the
// action's registered function in the same transaction, under the approver's
// session: the existing function (client_approval_decide, manual_source_allow,
// reco_override_opening, twob_reopen_filed, ...) does the work and keeps its
// own checks and logs. A failure marks the request failed with the message and
// keeps nothing it did.
//
// Items already waiting on their own screens (a client pending, an advance
// set-off override, an FSI instruction received, a reply draft in review, a
// Builder ITC reversal submitted) come in the same inbox with request_id null
// and are decided through decideApprovalItem.

import { supabase } from '@/integrations/supabase/client';

export type ApprovalBox = 'to_decide' | 'mine' | 'decided';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'cancelled' | 'failed';

/** The registered actions (approval_actions.key). */
export type ApprovalActionKey =
  | 'client_approval'
  | 'manual_source_allow'
  | 'reco_override_opening'
  | 'twob_reopen_filed'
  | 'advance_setoff_override'
  | 'builder_fsi_consent'
  | 'notice_reply_approval'
  | 'builder_itc_reversal';

export interface ApprovalItem {
  box: ApprovalBox;
  /** Null for an item still waiting on its own screen (decided by action + ref_id). */
  request_id: string | null;
  action: ApprovalActionKey | string;
  action_label: string;
  module: string;
  ref_id: string | null;
  client_id: string | null;
  client_name: string | null;
  title: string;
  reason: string | null;
  amount: number | null;
  payload: Record<string, unknown> | null;
  requested_by: string | null;
  requested_by_name: string | null;
  requested_at: string;
  status: ApprovalStatus;
  step: number;
  due_at: string | null;
  decided_by: string | null;
  decided_by_name: string | null;
  decided_at: string | null;
  decision_note: string | null;
  result: Record<string, unknown> | null;
  can_decide: boolean;
  blocked_reason: string | null;
  link: string | null;
}

export interface ApprovalHistoryRow {
  event: 'requested' | 'approved' | 'rejected' | 'cancelled' | 'failed' | 'escalated';
  by_name: string | null;
  step: number | null;
  note: string | null;
  detail: Record<string, unknown> | null;
  at: string;
}

export interface DecisionResult {
  id: string;
  status: ApprovalStatus;
  error?: string;
  result?: Record<string, unknown> | null;
}

export const MODULE_LABEL: Record<string, string> = {
  clients: 'Clients',
  returns: 'Returns & filing',
  reco: 'Reconciliation',
  annual: 'Annual return',
  notices: 'Notices',
  builder: 'Builder',
};

export const STATUS_LABEL: Record<ApprovalStatus, string> = {
  pending: 'Waiting',
  approved: 'Approved',
  rejected: 'Rejected',
  cancelled: 'Taken back',
  failed: 'Failed',
};

/** A stable key for one inbox row (requests by id, waiting items by action and ref). */
export const approvalItemKey = (i: Pick<ApprovalItem, 'request_id' | 'action' | 'ref_id'>): string =>
  i.request_id ?? `${i.action}:${i.ref_id}`;

export const isOverdue = (i: Pick<ApprovalItem, 'status' | 'due_at'>, now = Date.now()): boolean =>
  i.status === 'pending' && !!i.due_at && new Date(i.due_at).getTime() < now;

const rpcError = (e: { message: string } | null) => { if (e) throw new Error(e.message); };

/** What I may decide, what I asked for, and what was decided (last 90 days). */
export async function loadApprovalInbox(): Promise<ApprovalItem[]> {
  const { data, error } = await supabase.rpc('approval_inbox' as never);
  rpcError(error);
  return ((data ?? []) as unknown as ApprovalItem[]).map((r) => ({
    ...r,
    amount: r.amount === null || r.amount === undefined ? null : Number(r.amount),
  }));
}

/** Ask for an approval. Returns the request's id (an identical request still waiting is returned as is). */
export async function requestApproval(params: {
  action: ApprovalActionKey;
  clientId?: string | null;
  payload: Record<string, unknown>;
  amount?: number | null;
  reason: string;
}): Promise<string> {
  const { data, error } = await supabase.rpc('approval_request' as never, {
    p_action: params.action,
    p_client: params.clientId ?? null,
    p_payload: params.payload,
    p_amount: params.amount ?? null,
    p_reason: params.reason,
  } as never);
  rpcError(error);
  return data as unknown as string;
}

/** Decide one inbox row: a request by its id, an item waiting on its own screen by its action and ref. */
export async function decideApproval(item: Pick<ApprovalItem, 'request_id' | 'action' | 'ref_id'>, approve: boolean, note?: string): Promise<DecisionResult> {
  const { data, error } = item.request_id
    ? await supabase.rpc('approval_decide' as never, { p_id: item.request_id, p_approve: approve, p_note: note ?? null } as never)
    : await supabase.rpc('approval_decide_item' as never, { p_action: item.action, p_ref: item.ref_id, p_approve: approve, p_note: note ?? null } as never);
  rpcError(error);
  return data as unknown as DecisionResult;
}

export async function cancelApproval(requestId: string, note?: string): Promise<void> {
  const { error } = await supabase.rpc('approval_cancel' as never, { p_id: requestId, p_note: note ?? null } as never);
  rpcError(error);
}

export async function loadApprovalHistory(requestId: string): Promise<ApprovalHistoryRow[]> {
  const { data, error } = await supabase.rpc('approval_history' as never, { p_id: requestId } as never);
  rpcError(error);
  return (data ?? []) as unknown as ApprovalHistoryRow[];
}

/**
 * Approve (or reject) several rows with one note, one call each, so one that
 * fails never stops the rest. Returns how each went.
 */
export async function decideMany(items: ApprovalItem[], approve: boolean, note?: string): Promise<{ item: ApprovalItem; ok: boolean; message?: string }[]> {
  const out: { item: ApprovalItem; ok: boolean; message?: string }[] = [];
  for (const item of items) {
    try {
      const r = await decideApproval(item, approve, note);
      out.push({ item, ok: r.status !== 'failed', message: r.error });
    } catch (e) {
      out.push({ item, ok: false, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

/** How many rows wait for the signed-in person (Dashboard tile, sidebar). */
export function countToDecide(items: ApprovalItem[]): { toDecide: number; overdue: number; mineWaiting: number } {
  const now = Date.now();
  const toDecide = items.filter((i) => i.box === 'to_decide' && i.status === 'pending');
  return {
    toDecide: toDecide.length,
    overdue: toDecide.filter((i) => isOverdue(i, now)).length,
    mineWaiting: items.filter((i) => i.box === 'mine' && i.status === 'pending').length,
  };
}
