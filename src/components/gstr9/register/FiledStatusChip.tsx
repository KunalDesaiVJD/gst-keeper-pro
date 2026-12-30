import React, { useCallback, useEffect, useState } from 'react';
import { useLiveChanges } from '@/lib/live/useLive';
import { CloudDownload, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { filingVerdict } from '@/lib/gstr9/filedStatus';
import { loadAnnualFilings, type AnnualFilings } from '@/lib/gstr9/filedStatusLoad';
import { useWorkspace } from '../WorkspaceContext';
import { useApplicability } from './useApplicability';
import { FiledPdfLink, FilingStatusCell, filingTitle, LockMarkBadge } from './FilingStatusCell';
import { FilingPullDialog } from './FilingPullDialog';
import { useAnnualStatusPull } from './useAnnualStatusPull';

type Filings = Map<string, AnnualFilings>;

/**
 * Inside a client's working: what the GST portal last said about this year's
 * GSTR-9 / 9C (same colours as the Annual Return home) and a Pull button for
 * this client alone, through the same confirmation and extension run.
 */
export const FiledStatusChip: React.FC = () => {
  const { client, financialYear, isStaff, locked } = useWorkspace();
  const { result } = useApplicability(client, financialYear);
  const [filings, setFilings] = useState<Filings>(new Map());
  const reload = useCallback(async () => {
    try { setFilings(await loadAnnualFilings(financialYear, client.id)); } catch { /* the chip stays as it was */ }
  }, [financialYear, client.id]);
  useEffect(() => { setFilings(new Map()); void reload(); }, [reload]);
  useLiveChanges(['gst_filed_returns', 'annual_return_periods'], { clientId: client.id, own: true, minGapMs: 10_000 }, reload);
  const pull = useAnnualStatusPull(financialYear, filings, reload);

  if (!result) return null;
  const fl = filings.get(client.id);
  const f9 = fl?.g9 ?? null;
  const f9c = fl?.g9c ?? null;
  const v9 = filingVerdict('GSTR-9', result, f9, financialYear);
  const v9c = filingVerdict('GSTR-9C', result, f9c, financialYear);
  const show9c = result.file9c || f9c?.state === 'filed';
  const busy = !!pull.pulling;

  return (
    <span className="inline-flex items-center gap-1.5 rounded-md border bg-card px-1.5 py-0.5">
      <span className="text-[10px] font-medium text-muted-foreground">Portal</span>
      <span className="inline-flex items-center gap-1" title={`GSTR-9: ${filingTitle(v9, f9, fl?.p9, fl?.m9)}`}>
        <span className="text-[10px] text-muted-foreground">9</span><FilingStatusCell v={v9} f={f9} /><LockMarkBadge m={fl?.m9} /><FiledPdfLink pdf={fl?.p9} label="GSTR-9" />
      </span>
      {show9c && (
        <span className="inline-flex items-center gap-1" title={`GSTR-9C: ${filingTitle(v9c, f9c, fl?.p9c, fl?.m9c)}`}>
          <span className="text-[10px] text-muted-foreground">9C</span><FilingStatusCell v={v9c} f={f9c} /><LockMarkBadge m={fl?.m9c} /><FiledPdfLink pdf={fl?.p9c} label="GSTR-9C" />
        </span>
      )}
      {isStaff && (
        <Button
          type="button" variant="ghost" size="icon" className="h-6 w-6 text-primary" disabled={busy}
          onClick={() => void pull.open([{ id: client.id, name: client.name, gstin: client.gstin, g9: f9, g9c: f9c, v9, v9c, files9c: result.file9c, blocked: null }])}
          title={locked ? "Pull this client's GSTR-9 / 9C filed status and filed PDF from the GST portal" : "Pull this client's GSTR-9 / 9C filed status from the GST portal (the filed PDF waits for the lock)"} aria-label="Pull this client's GSTR-9 / 9C filed status and filed PDF from the GST portal"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CloudDownload className="h-3.5 w-3.5" />}
        </Button>
      )}
      <FilingPullDialog {...pull.dialogProps} />
    </span>
  );
};

export default FiledStatusChip;
