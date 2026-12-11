// "Counsel brief" on a case's header (11 December 2026): the case laid out for
// the counsel who will take it to the High Court or the Supreme Court, as a
// PDF, an Excel working paper or a Word file, all from one model
// (src/lib/counselBrief). On the Appeal side the picked appeal's drafts go in.
// Needs the Export data permission, like every other export.
import React, { useState } from 'react';
import { ChevronDown, FileSpreadsheet, FileText, FileType2, Loader2, Scale } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { WS_BTN } from '@/components/workspace/theme';
import { useAuth } from '@/contexts/AuthContext';

type Format = 'pdf' | 'xlsx' | 'docx';

export const CounselBriefButton: React.FC<{ clientId: string; caseKey: string; appealKey?: string | null }> = ({ clientId, caseKey, appealKey }) => {
  const { canExportData, user } = useAuth();
  const [busy, setBusy] = useState<Format | null>(null);
  if (!canExportData()) return null;

  const make = async (f: Format) => {
    setBusy(f);
    try {
      const { buildCounselBrief } = await import('@/lib/counselBrief/load');
      const brief = await buildCounselBrief(clientId, caseKey, { appealKey: appealKey ?? null, preparedBy: user?.firstName ?? null });
      if (f === 'pdf') await (await import('@/lib/counselBrief/pdf')).downloadCounselBriefPdf(brief);
      else if (f === 'xlsx') await (await import('@/lib/counselBrief/excel')).downloadCounselBriefXlsx(brief);
      else await (await import('@/lib/counselBrief/docx')).downloadCounselBriefDocx(brief);
      toast.success('Counsel brief downloaded.');
    } catch (e) {
      toast.error(`Could not make the counsel brief: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" className={WS_BTN} disabled={!!busy} aria-label="Counsel brief">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Scale className="h-3.5 w-3.5" aria-hidden />}
          {busy ? 'Preparing…' : 'Counsel brief'}
          <ChevronDown className="h-3 w-3 opacity-60" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          {appealKey ? 'The case, with the appeal\'s drafts' : 'The case, for High Court / Supreme Court counsel'}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => make('pdf')}><FileText className="mr-2 h-4 w-4" /> PDF</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => make('xlsx')}><FileSpreadsheet className="mr-2 h-4 w-4" /> Excel</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => make('docx')}><FileType2 className="mr-2 h-4 w-4" /> Word</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
