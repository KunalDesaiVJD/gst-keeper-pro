// "Case file (PDF)" on a case's header (the firm, 11 December 2026): the case
// laid out as the firm's own Big4-style working paper, built fresh from the
// live data at each click (src/lib/caseFile). On the Appeal side the picked
// appeal's grounds are listed. Needs the Export data permission, like every
// other export.
import React, { useState } from 'react';
import { FileText, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { WS_BTN } from '@/components/workspace/theme';
import { useAuth } from '@/contexts/AuthContext';

export const CaseFilePdfButton: React.FC<{ clientId: string; caseKey: string; appealKey?: string | null }> = ({ clientId, caseKey, appealKey }) => {
  const { canExportData, user } = useAuth();
  const [busy, setBusy] = useState(false);
  if (!canExportData()) return null;

  const make = async () => {
    setBusy(true);
    try {
      const { buildCaseFile } = await import('@/lib/caseFile/load');
      const file = await buildCaseFile(clientId, caseKey, { appealKey: appealKey ?? null, preparedBy: user?.firstName ?? null });
      await (await import('@/lib/caseFile/pdf')).downloadCaseFilePdf(file);
      toast.success('Case file downloaded.');
    } catch (e) {
      toast.error(`Could not make the case file: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Button size="sm" variant="outline" className={WS_BTN} disabled={busy} onClick={make}
      title="Download case file (PDF): built from the live data now">
      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <FileText className="h-3.5 w-3.5" aria-hidden />}
      {busy ? 'Preparing…' : 'Case file (PDF)'}
    </Button>
  );
};
