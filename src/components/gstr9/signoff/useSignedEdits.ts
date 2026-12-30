import { useEffect, useMemo, useState } from 'react';
import { anySignedEdit, filedHsnSince, signedEditsOf, type HsnChange, type SignedEdits } from '@/lib/gstr9/afterSignoff';
import { hsnCheck } from '@/lib/gstr9/hsnCheck';
import type { ChangeLogEntry } from '@/lib/gstr9/audit';
import { loadAnnualFilings } from '@/lib/gstr9/filedStatusLoad';
import type { PortalFiling } from '@/lib/gstr9/filedStatus';
import { loadSignedEditLog } from '@/lib/gstr9/store';
import { useLiveChanges } from '@/lib/live/useLive';
import { sumTax } from '../overview/steps';
import { useWorkspace } from '../WorkspaceContext';

export interface SignedEditsView {
  stage: 'prepared' | 'verified' | 'locked';
  edits: SignedEdits;
  /** The filed GSTR-9, once the portal has said it is filed. */
  filed: PortalFiling | null;
  /** HSN lines that no longer read as when it was filed. */
  filedHsn: HsnChange[];
  /** Differences open now, and what is payable and not set off now. */
  openLines: number;
  /** Table 17 no longer ties to 5N less 5F (hsnCheck.ts). */
  hsnGap: boolean;
  balance: number;
}

/**
 * HSN, reasons and DRC-03 set-offs changed since this working was signed off (docs/GSTR9_9C_WORKINGS.md §53), and
 * what they leave open: read again after each save here and whenever someone else saves. Null while there is nothing to say.
 */
export function useSignedEdits(): SignedEditsView | null {
  const { client, financialYear, period, docs, workings: w, isStaff, lastSavedAt, setOffs } = useWorkspace();
  // Returned for changes: it is being corrected, so nothing is "changed since" yet.
  const stage = period?.returned_at ? null : period?.status === 'locked' ? 'locked' as const : period?.verified_at ? 'verified' as const : period?.prepared_at ? 'prepared' as const : null;
  const since = stage === 'locked' ? period?.locked_at ?? null : stage === 'verified' ? period?.verified_at ?? null : period?.prepared_at ?? null;
  const [filed, setFiled] = useState<PortalFiling | null>(null);
  const [log, setLog] = useState<{ since: string; entries: ChangeLogEntry[] } | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    setFiled(null);
    if (stage !== 'locked' || !isStaff) return;
    loadAnnualFilings(financialYear, client.id)
      .then((m) => { const f = m.get(client.id)?.g9; if (live && f?.state === 'filed' && f.filedOn) setFiled(f); })
      .catch(() => { /* the filed status chip says so */ });
    return () => { live = false; };
  }, [client.id, financialYear, stage, isStaff, tick]);

  const from = useMemo(() => {
    if (!since) return null;
    const f = filed?.filedOn ? filedHsnSince(filed.filedOn, period?.locked_at ?? null) : since;
    return Date.parse(f) < Date.parse(since) ? f : since;
  }, [since, filed, period?.locked_at]);

  useEffect(() => {
    if (!from || !isStaff) { setLog(null); return; }
    let live = true;
    // A moment after a save, so the log it wrote is read; a failed read shows nothing rather than a wrong count.
    const t = setTimeout(() => {
      loadSignedEditLog(client.id, financialYear, from)
        .then((entries) => { if (live) setLog({ since: from, entries }); })
        .catch(() => { if (live) setLog(null); });
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [client.id, financialYear, from, isStaff, lastSavedAt, setOffs, tick]);

  useLiveChanges(['annual_return_docs', 'annual_return_payable_setoffs', 'gst_filed_returns'],
    { clientId: client.id, fy: financialYear, enabled: !!since, minGapMs: 3_000 }, async () => setTick((x) => x + 1));

  return useMemo(() => {
    if (!stage || !since || !log || log.since !== from) return null;
    const rows = { t17: docs.gstr9.t17 ?? [], t18: docs.gstr9.t18 ?? [] };
    const after = (iso: string) => log.entries.filter((e) => Date.parse(e.changedAt) > Date.parse(iso));
    const edits = signedEditsOf(after(since), rows);
    const filedHsn = filed?.filedOn ? signedEditsOf(after(filedHsnSince(filed.filedOn, period?.locked_at ?? null)), rows).hsn : [];
    if (!anySignedEdit(edits) && !filedHsn.length) return null;
    return { stage, edits, filed, filedHsn, openLines: w.openCount, hsnGap: !hsnCheck(w, docs.sales.partB).ok, balance: sumTax(w.payables.totals.balance) };
  }, [stage, since, log, from, docs.gstr9.t17, docs.gstr9.t18, docs.sales.partB, filed, period?.locked_at, w]);
}
