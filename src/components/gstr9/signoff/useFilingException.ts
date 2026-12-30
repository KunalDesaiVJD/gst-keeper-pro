import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useLiveChanges } from '@/lib/live/useLive';
import { filingHold, lockRuleApplies, type FilingException } from '@/lib/gstr9/filingLock';
import { giveException, loadLiveException, takeBackException } from '@/lib/gstr9/filingLockApi';
import { useWorkspace } from '../WorkspaceContext';

/** "Allow filing without the lock" for the open working (§61): the exception standing now, and giving or taking it back. */
export function useFilingException() {
  const { client, financialYear, isStaff, locked } = useWorkspace();
  const { can } = useAuth();
  const [exception, setException] = useState<FilingException | null>(null);
  const on = isStaff && lockRuleApplies(financialYear);
  const reload = useCallback(async () => {
    if (!on) { setException(null); return; }
    try { setException(await loadLiveException(client.id, financialYear)); } catch { setException(null); }
  }, [on, client.id, financialYear]);
  useEffect(() => { setException(null); void reload(); }, [reload]);
  useLiveChanges(['annual_filing_exceptions'], { clientId: client.id, own: true, enabled: on }, reload);
  return {
    exception,
    /** Why a file for the portal is held; null = open. */
    hold: filingHold(financialYear, locked, exception),
    /** The rule covers this working and it is open now. */
    applies: on && !locked,
    mayAllow: on && !locked && can('allow_annual_filing_unlocked', client.id),
    give: async (reason: string) => { await giveException(client.id, financialYear, reason); await reload(); },
    takeBack: async () => { await takeBackException(client.id, financialYear); await reload(); },
  };
}
